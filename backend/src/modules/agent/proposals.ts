import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { bad } from '../../lib/errors'
import { buildTimesheet, deleteActualShift, deletePlan, replaceDayActual, saveOverride, upsertTimesheet, validDay, validMonth } from '../staff/timesheet'

type Change = Record<string, unknown>
type ProposalRow = {
  id: number; token_id: number; store_uuid: string; month: string; title: string; summary: string | null; reason: string | null
  changes_json: string; diff_json: string; base_state_hash: string; status: string; created_at: number; updated_at: number
  expires_at: number | null; decided_by: string | null; decided_at: number | null; decision_note: string | null; applied_at: number | null; error_text: string | null
}

export function timesheetStateHash(db: Database.Database, storeUuid: string, month: string): string {
  const ts = buildTimesheet(db, { storeUuid, month })
  const payload = {
    planned: ts.planned, rawActual: ts.rawActual, actual: ts.actual, reconciliation: ts.reconciliation,
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

function staffName(db: Database.Database, staffId: number): string | null {
  const r = db.prepare(`SELECT name FROM staff_members WHERE id=?`).get(staffId) as { name: string } | undefined
  return r?.name ?? null
}
function planBefore(db: Database.Database, storeUuid: string, staffId: number, day: string) {
  return db.prepare(`SELECT status, start_hm AS start, end_hm AS end, label FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day=?`).get(storeUuid, staffId, day) ?? null
}

function normalizeChange(db: Database.Database, storeUuid: string, month: string, input: Change) {
  const type = String(input.type ?? '')
  const day = input.day == null ? null : String(input.day)
  if (day && (!validDay(day) || !day.startsWith(`${month}-`))) throw bad('day outside month or invalid', 400)
  const staffId = input.staffId == null ? null : Number(input.staffId)
  const employeeName = staffId != null ? staffName(db, staffId) : null
  if ((type === 'plan.cell.set' || type === 'plan.cell.delete' || type === 'actual.override' || type === 'actual.replace' || type === 'actual.manual_fact' || type === 'actual.delete') && (!day || !staffId || !Number.isInteger(staffId))) {
    throw bad(`${type}: day and staffId required`, 400)
  }
  if (type === 'plan.cell.set') {
    const status = String(input.status ?? 'work')
    const after = { status, start: input.start ?? null, end: input.end ?? null, label: input.label ?? null }
    return { type, day, staffId, employeeName, before: planBefore(db, storeUuid, staffId!, day!), after, change: { ...input, staffId, day } }
  }
  if (type === 'plan.cell.delete') {
    return { type, day, staffId, employeeName, before: planBefore(db, storeUuid, staffId!, day!), after: null, change: { ...input, staffId, day } }
  }
  if (type === 'actual.override') {
    const effectiveStaffId = input.effectiveStaffId == null ? staffId! : Number(input.effectiveStaffId)
    const minutes = Math.round(Number(input.hours ?? 0) * 60 + Number(input.minutes ?? 0))
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) throw bad('duration must be 0..1440 minutes', 400)
    if (Number(input.minutes ?? 0) < 0 || Number(input.minutes ?? 0) > 59) throw bad('minutes must be 0..59', 400)
    return { type, day, staffId, employeeName, before: null, after: { effectiveStaffId, minutes, reason: input.reason ?? null }, change: { ...input, staffId, effectiveStaffId, minutesOverride: minutes, day } }
  }
  if (type === 'actual.replace') {
    const effectiveStaffId = Number(input.effectiveStaffId)
    if (!Number.isInteger(effectiveStaffId) || effectiveStaffId <= 0) throw bad('effectiveStaffId required', 400)
    const minutes = input.hours != null || input.minutes != null ? Math.round(Number(input.hours ?? 0) * 60 + Number(input.minutes ?? 0)) : null
    return { type, day, staffId, employeeName, before: null, after: { effectiveStaffId, effectiveName: staffName(db, effectiveStaffId), minutes }, change: { ...input, staffId, effectiveStaffId, minutesOverride: minutes, day } }
  }
  if (type === 'actual.manual_fact') {
    const minutes = Math.round(Number(input.hours ?? 0) * 60 + Number(input.minutes ?? 0))
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440) throw bad('duration must be 0..1440 minutes', 400)
    return { type, day, staffId, employeeName, before: null, after: { staffId, minutes, reason: input.reason ?? null }, change: { ...input, staffId, minutesOverride: minutes, day } }
  }
  if (type === 'actual.delete') {
    return { type, day, staffId, employeeName, before: null, after: { deleted: true, alsoPlan: Boolean(input.alsoPlan), reason: input.reason ?? null }, change: { ...input, staffId, day } }
  }
  throw bad(`unsupported change type: ${type}`, 400)
}

export function createProposal(db: Database.Database, input: {
  tokenId: number; storeUuid: string; month: string; title: string; summary?: string | null; reason?: string | null
  baseStateHash?: string | null; changes: Change[]
}) {
  if (!validMonth(input.month)) throw bad('month must be YYYY-MM', 400)
  if (!Array.isArray(input.changes) || input.changes.length === 0 || input.changes.length > 200) throw bad('changes must contain 1..200 items', 400)
  if (!input.title.trim()) throw bad('title required', 400)
  const currentHash = timesheetStateHash(db, input.storeUuid, input.month)
  if (input.baseStateHash && input.baseStateHash !== currentHash) {
    return { stale: true as const, currentHash }
  }
  const diff = input.changes.map((ch) => {
    const n = normalizeChange(db, input.storeUuid, input.month, ch)
    return { type: n.type, day: n.day, staffId: n.staffId, employeeName: n.employeeName, before: n.before, after: n.after }
  })
  const normalized = input.changes.map((ch) => normalizeChange(db, input.storeUuid, input.month, ch).change)
  const now = Date.now()
  const expiresAt = now + 7 * 86400_000
  const info = db.prepare(
    `INSERT INTO agent_change_proposals(token_id, store_uuid, month, title, summary, reason, changes_json, diff_json, base_state_hash, status, created_at, updated_at, expires_at)
     VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,
  ).run(input.tokenId, input.storeUuid, input.month, input.title.trim(), input.summary?.trim() || null, input.reason?.trim() || null, JSON.stringify(normalized), JSON.stringify(diff), currentHash, now, now, expiresAt)
  return { stale: false as const, id: Number(info.lastInsertRowid), status: 'pending', diff, baseStateHash: currentHash, expiresAt }
}

export function getProposal(db: Database.Database, id: number, tokenId?: number) {
  const row = db.prepare(`SELECT * FROM agent_change_proposals WHERE id=?`).get(id) as ProposalRow | undefined
  if (!row || (tokenId != null && Number(row.token_id) !== tokenId)) return null
  return {
    id: row.id, tokenId: row.token_id, storeUuid: row.store_uuid, month: row.month, title: row.title,
    summary: row.summary, reason: row.reason, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
    expiresAt: row.expires_at, decidedBy: row.decided_by, decidedAt: row.decided_at, decisionNote: row.decision_note,
    appliedAt: row.applied_at, errorText: row.error_text, baseStateHash: row.base_state_hash,
    changes: JSON.parse(row.changes_json), diff: JSON.parse(row.diff_json),
  }
}

export function listProposals(db: Database.Database, opts: { tokenId?: number; status?: string | null; storeUuid?: string | null; month?: string | null; limit?: number } = {}) {
  const where: string[] = []; const args: unknown[] = []
  if (opts.tokenId != null) { where.push('token_id=?'); args.push(opts.tokenId) }
  if (opts.status) { where.push('status=?'); args.push(opts.status) }
  if (opts.storeUuid) { where.push('store_uuid=?'); args.push(opts.storeUuid) }
  if (opts.month) { where.push('month=?'); args.push(opts.month) }
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 50))
  const rows = db.prepare(`SELECT id FROM agent_change_proposals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...args, limit) as { id: number }[]
  return rows.map((r) => getProposal(db, Number(r.id))).filter(Boolean)
}

export function withdrawProposal(db: Database.Database, id: number, tokenId: number): boolean {
  const r = db.prepare(`UPDATE agent_change_proposals SET status='withdrawn', updated_at=? WHERE id=? AND token_id=? AND status='pending'`).run(Date.now(), id, tokenId)
  return r.changes > 0
}

function applyChange(db: Database.Database, storeUuid: string, month: string, ch: Change, actor: string) {
  const type = String(ch.type)
  const day = String(ch.day)
  const staffId = Number(ch.staffId)
  if (type === 'plan.cell.set') {
    return upsertTimesheet(db, {
      storeUuid, updatedBy: actor,
      updates: [{ staffId, day, status: String(ch.status ?? 'work'), start: ch.start == null ? null : String(ch.start), end: ch.end == null ? null : String(ch.end), label: ch.label == null ? null : String(ch.label), source: 'agent' }],
    })
  }
  if (type === 'plan.cell.delete') {
    return deletePlan(db, { storeUuid, month, scope: 'cell', staffId, day, reason: ch.reason == null ? 'Предложение агента' : String(ch.reason), includeOverrides: false, by: actor })
  }
  if (type === 'actual.override' || type === 'actual.replace') {
    return replaceDayActual(db, {
      storeUuid, day, staffId, effectiveStaffId: Number(ch.effectiveStaffId ?? staffId),
      minutesOverride: ch.minutesOverride == null ? null : Number(ch.minutesOverride),
      mode: 'all_day', reason: ch.reason == null ? 'Предложение агента' : String(ch.reason),
      reasonCode: ch.reasonCode == null ? null : String(ch.reasonCode),
      reasonDetail: ch.reasonDetail == null ? null : String(ch.reasonDetail),
      createdBy: actor,
    })
  }
  if (type === 'actual.manual_fact') {
    return saveOverride(db, {
      storeUuid, day, sourceKind: 'manual_fact', sourceRef: null, effectiveStaffId: staffId,
      minutesOverride: Number(ch.minutesOverride ?? 0), payrollInclude: true,
      reason: ch.reason == null ? 'Ручной факт (предложение агента)' : String(ch.reason), createdBy: actor,
    })
  }
  if (type === 'actual.delete') {
    return deleteActualShift(db, {
      storeUuid, day, staffId, employeeUuid: ch.employeeUuid == null ? null : String(ch.employeeUuid),
      alsoPlan: Boolean(ch.alsoPlan), reason: ch.reason == null ? 'Удаление смены (предложение агента)' : String(ch.reason), by: actor,
    })
  }
  throw bad(`unsupported change type: ${type}`, 400)
}

export function approveProposal(db: Database.Database, id: number, by: string) {
  const row = db.prepare(`SELECT * FROM agent_change_proposals WHERE id=?`).get(id) as ProposalRow | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  if (row.expires_at != null && row.expires_at <= now) {
    db.prepare(`UPDATE agent_change_proposals SET status='expired', updated_at=? WHERE id=?`).run(now, id)
    throw bad('proposal expired', 409)
  }
  const current = timesheetStateHash(db, row.store_uuid, row.month)
  if (current !== row.base_state_hash) {
    db.prepare(`UPDATE agent_change_proposals SET status='stale', updated_at=? WHERE id=?`).run(now, id)
    throw bad('timesheet changed after proposal was created (stale)', 409)
  }
  const changes = JSON.parse(row.changes_json) as Change[]
  try {
    db.transaction(() => {
      for (const ch of changes) applyChange(db, row.store_uuid, row.month, ch, by)
      db.prepare(`UPDATE agent_change_proposals SET status='approved', decided_by=?, decided_at=?, applied_at=?, updated_at=?, error_text=NULL WHERE id=?`).run(by, now, now, now, id)
    })()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    try { db.prepare(`UPDATE agent_change_proposals SET status='failed', decided_by=?, decided_at=?, updated_at=?, error_text=? WHERE id=?`).run(by, now, now, msg.slice(0, 500), id) } catch { /* ignore */ }
    throw e
  }
  return getProposal(db, id)
}

export function rejectProposal(db: Database.Database, id: number, by: string, note?: string | null) {
  const row = db.prepare(`SELECT * FROM agent_change_proposals WHERE id=?`).get(id) as ProposalRow | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  db.prepare(`UPDATE agent_change_proposals SET status='rejected', decided_by=?, decided_at=?, decision_note=?, updated_at=? WHERE id=?`).run(by, now, note?.trim() || null, now, id)
  return getProposal(db, id)
}
