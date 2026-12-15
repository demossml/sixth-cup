/** Preview and apply changes of hourly pay rates with effective-day semantics and period locks. */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { addDays } from '../admin/analyticsV2/time'
import { buildTimesheet, parseHM, validDay, validMonth } from './timesheet'
import { findLockingPeriod, periodBoundsFor, periodKindFromPayroll, ensurePeriodRow } from './timesheetLocks'
import { auditTimesheet } from './timesheetAudit'
import { listPayRates } from './payroll'

type Row = Record<string, any>
export type RateChangeMode = 'from_date' | 'from_period_start' | 'from_open_payroll_start'

function storeTimezone(db: Database.Database, storeUuid: string): string {
  try {
    const r = db.prepare(`SELECT s.timezone FROM stores s JOIN evotor_stores e ON e.local_store_id=s.id WHERE e.store_uuid=? LIMIT 1`).get(storeUuid) as { timezone: string | null } | undefined
    if (r?.timezone) { new Intl.DateTimeFormat('en-CA', { timeZone: r.timezone }); return r.timezone }
  } catch { /* ignore */ }
  return 'Europe/Moscow'
}

function todayInTz(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  } catch { return new Date().toISOString().slice(0, 10) }
}

function storeEmployees(db: Database.Database, storeUuid: string) {
  const strict = db.prepare(`
    SELECT DISTINCT sm.id, sm.name, sm.role, sm.position, sm.evotor_role AS evotorRole, sm.evotor_employee_uuid AS evotorEmployeeUuid, sm.store_uuid AS storeUuid
    FROM staff_members sm
    LEFT JOIN staff_store_links l ON l.staff_id=sm.id
    WHERE sm.active=1 AND (l.store_uuid=? OR sm.store_uuid=?)
    ORDER BY sm.name, sm.id
  `).all(storeUuid, storeUuid) as Row[]
  if (strict.length) return strict
  return db.prepare(`
    SELECT id, name, role, position, evotor_role AS evotorRole, evotor_employee_uuid AS evotorEmployeeUuid, store_uuid AS storeUuid
    FROM staff_members WHERE active=1 AND (store_uuid IS NULL OR store_uuid='') ORDER BY name, id
  `).all() as Row[]
}

function staffRow(db: Database.Database, staffId: number, storeUuid: string) {
  const s = db.prepare(`SELECT id, name, evotor_employee_uuid AS uuid, store_uuid AS storeUuid FROM staff_members WHERE id=? AND active=1`).get(staffId) as
    { id: number; name: string; uuid: string | null; storeUuid: string | null } | undefined
  if (!s) throw bad('Staff not found', 404)
  if (s.storeUuid && s.storeUuid !== storeUuid) {
    const linked = db.prepare(`SELECT 1 FROM staff_store_links WHERE staff_id=? AND store_uuid=?`).get(staffId, storeUuid)
    if (!linked) throw bad('Staff belongs to another store', 400)
  }
  return s
}

export function listPaySettings(db: Database.Database, storeUuid: string) {
  const employees = storeEmployees(db, storeUuid)
  const rates = listPayRates(db, storeUuid) as Row[]
  const def = db.prepare(`SELECT default_hourly_rate_kop AS defaultHourlyRateKop, updated_by AS updatedBy, updated_at AS updatedAt FROM store_pay_settings WHERE store_uuid=?`).get(storeUuid) as Row | undefined
  const today = todayInTz(storeTimezone(db, storeUuid))
  const byStaff = new Map<number, Row[]>()
  for (const r of rates) {
    const sid = Number(r.staffId)
    if (!byStaff.has(sid)) byStaff.set(sid, [])
    byStaff.get(sid)!.push(r)
  }
  return {
    storeUuid,
    defaultHourlyRateKop: def?.defaultHourlyRateKop ?? null,
    today,
    employees: employees.map((e) => {
      const list = (byStaff.get(Number(e.id)) ?? []).map((r) => ({
        id: Number(r.id), hourlyRateKop: Number(r.hourlyRateKop), effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo ?? null,
        changeMode: r.changeMode ?? 'from_date', reason: r.reason ?? null, createdBy: r.createdBy ?? null, createdAt: r.createdAt ?? null, updatedAt: r.updatedAt ?? null,
      })).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))
      const current = list.find((r) => r.effectiveFrom <= today && (!r.effectiveTo || r.effectiveTo >= today)) ?? null
      const future = list.filter((r) => r.effectiveFrom > today).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0] ?? null
      return {
        staffId: Number(e.id), name: e.name, role: e.role, position: e.position ?? null, evotorRole: e.evotorRole ?? null,
        evotorEmployeeUuid: e.evotorEmployeeUuid ?? null, currentRate: current, nextRate: future, history: list,
      }
    }),
  }
}

export function setDefaultPayRate(db: Database.Database, input: { storeUuid: string; defaultHourlyRateKop: number | null; by: string }) {
  if (input.defaultHourlyRateKop != null && (!Number.isInteger(input.defaultHourlyRateKop) || input.defaultHourlyRateKop <= 0)) throw bad('defaultHourlyRateKop must be positive integer', 400)
  const now = Date.now()
  db.prepare(`INSERT INTO store_pay_settings(store_uuid,default_hourly_rate_kop,updated_by,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(store_uuid) DO UPDATE SET default_hourly_rate_kop=excluded.default_hourly_rate_kop,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .run(input.storeUuid, input.defaultHourlyRateKop, input.by, now)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'pay_settings', entityId: input.storeUuid, action: 'pay_settings.default_rate', after: { defaultHourlyRateKop: input.defaultHourlyRateKop }, actor: input.by })
  return { ok: true, defaultHourlyRateKop: input.defaultHourlyRateKop }
}

function normalizeTimeline(rates: Array<{ id?: number; from: string; to: string | null; rate: number }>) {
  const sorted = [...rates].sort((a, b) => a.from.localeCompare(b.from))
  for (let i = 0; i < sorted.length; i++) {
    sorted[i].to = i + 1 < sorted.length ? addDays(sorted[i + 1].from, -1) : null
  }
  return sorted
}

function rateAt(timeline: Array<{ from: string; to: string | null; rate: number }>, day: string): number | null {
  const hit = timeline.filter((r) => r.from <= day && (!r.to || r.to >= day))
  return hit.length ? hit[hit.length - 1].rate : null
}

function modeResolution(db: Database.Database, input: { storeUuid: string; effectiveDate: string; mode: RateChangeMode; periodStartKind?: string | null }) {
  const date = input.effectiveDate
  const month = date.slice(0, 7)
  let effectiveFrom = date
  let label = 'from_date'
  if (input.mode === 'from_period_start') {
    const row = db.prepare(`SELECT status, period_key FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(input.storeUuid, month) as { status: string; period_key: string } | undefined
    const blockedRow = db.prepare(`SELECT period_key,status FROM timesheet_periods WHERE store_uuid=? AND status IN ('closed','posted') AND period_end>=? LIMIT 1`).get(input.storeUuid, `${month}-01`) as { period_key: string; status: string } | undefined
    effectiveFrom = `${month}-01`
    label = 'from_period_start'
    if ((row && ['closed', 'posted'].includes(row.status)) || blockedRow) {
      return { effectiveFrom, label, locked: row?.period_key ?? blockedRow?.period_key, lockedStatus: row?.status ?? blockedRow?.status }
    }
  } else if (input.mode === 'from_open_payroll_start') {
    const dayNum = Number(date.slice(8, 10))
    const kind = dayNum <= 15 ? 'half_1' : 'half_2'
    const key = `${month}-${kind === 'half_1' ? '1' : '2'}`
    effectiveFrom = kind === 'half_1' ? `${month}-01` : `${month}-16`
    label = 'from_open_payroll_start'
    const row = db.prepare(`SELECT status, period_key FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(input.storeUuid, key) as { status: string; period_key: string } | undefined
    const blockedRow = db.prepare(`SELECT period_key,status FROM timesheet_periods WHERE store_uuid=? AND status IN ('closed','posted') AND period_end>=? LIMIT 1`).get(input.storeUuid, effectiveFrom) as { period_key: string; status: string } | undefined
    if ((row && ['closed', 'posted'].includes(row.status)) || blockedRow) {
      return { effectiveFrom, label, locked: row?.period_key ?? blockedRow?.period_key, lockedStatus: row?.status ?? blockedRow?.status }
    }
  }
  const locked = db.prepare(`SELECT period_key,status FROM timesheet_periods WHERE store_uuid=? AND status IN ('closed','posted') AND period_end>=? LIMIT 1`).get(input.storeUuid, effectiveFrom) as { period_key: string; status: string } | undefined
  return { effectiveFrom, label, locked: locked?.period_key, lockedStatus: locked?.status }
}

export function previewPayRateChange(db: Database.Database, input: {
  storeUuid: string; staffId: number; hourlyRateKop: number; effectiveDate?: string; effectiveFrom?: string;
  mode?: RateChangeMode; periodStartKind?: string | null
}) {
  if (!input.storeUuid) throw bad('storeUuid required', 400)
  const effectiveDate = input.effectiveDate || input.effectiveFrom || ''
  if (!validDay(effectiveDate)) throw bad('effectiveDate must be YYYY-MM-DD', 400)
  if (!Number.isInteger(input.hourlyRateKop) || input.hourlyRateKop <= 0) throw bad('hourlyRateKop must be positive integer (kopecks)', 400)
  const mode: RateChangeMode = input.mode === 'from_period_start' || input.mode === 'from_open_payroll_start' ? input.mode : 'from_date'
  const s = staffRow(db, input.staffId, input.storeUuid)
  const tz = storeTimezone(db, input.storeUuid)
  const today = todayInTz(tz)
  const res = modeResolution(db, { storeUuid: input.storeUuid, effectiveDate, mode, periodStartKind: input.periodStartKind })
  const blockers: Array<{ code: string; message: string; periodKey?: string; status?: string }> = []
  if (res.locked) blockers.push({ code: 'period_locked', message: `Период ${res.locked} (${res.lockedStatus}) уже закрыт/проведён: ретроактивное изменение невозможно`, periodKey: res.locked, status: res.lockedStatus })
  const effectiveFrom = res.effectiveFrom
  const existing = (listPayRates(db, input.storeUuid, input.staffId) as Row[]).map((r) => ({ id: Number(r.id), from: String(r.effectiveFrom), to: r.effectiveTo ? String(r.effectiveTo) : null, rate: Number(r.hourlyRateKop), raw: r }))
  const sortedExisting = existing.sort((a, b) => a.from.localeCompare(b.from))
  const currentRateAtDate = rateAt(normalizeTimeline(sortedExisting.map((r) => ({ from: r.from, to: r.to, rate: r.rate }))), effectiveDate)
  const currentRow = sortedExisting.filter((r) => r.from <= effectiveDate && (!r.to || r.to >= effectiveDate)).slice(-1)[0] ?? null
  const future = sortedExisting.filter((r) => r.from > effectiveFrom).sort((a, b) => a.from.localeCompare(b.from))[0] ?? null
  if (sortedExisting.some((r) => r.from === effectiveFrom) && sortedExisting.find((r) => r.from === effectiveFrom)!.rate === input.hourlyRateKop) {
    blockers.push({ code: 'rate_same', message: 'Такая ставка уже действует с этой даты' })
  }
  const simulated = normalizeTimeline([
    ...sortedExisting.filter((r) => r.from !== effectiveFrom).map((r) => ({ from: r.from, to: r.to, rate: r.rate })),
    { from: effectiveFrom, to: null, rate: input.hourlyRateKop },
  ])
  // Determine months to evaluate: current month + months of open periods touching effectiveFrom.
  const months = new Set<string>([effectiveDate.slice(0, 7)])
  try {
    const rows = db.prepare(`SELECT period_start, period_end, status FROM timesheet_periods WHERE store_uuid=? AND period_end>=? ORDER BY period_start LIMIT 6`)
      .all(input.storeUuid, effectiveFrom) as Array<{ period_start: string; period_end: string; status: string }>
    for (const r of rows) { if (r.period_start) months.add(r.period_start.slice(0, 7)); if (r.period_end) months.add(r.period_end.slice(0, 7)) }
  } catch { /* ok */ }
  let oldGross = 0
  let newGross = 0
  let hasAmount = true
  const days: Array<{ day: string; minutes: number; basis: 'actual' | 'planned'; oldRateKop: number | null; newRateKop: number | null; oldAmountKop: number | null; newAmountKop: number | null; deltaKop: number | null; warnings: string[] }> = []
  const affectedMap = new Map<string, { periodKey: string; status: string; from: string; to: string; amountDeltaKop: number }>()
  const identity = s.uuid || `staff:${s.id}`
  for (const month of [...months].sort()) {
    if (!validMonth(month)) continue
    let ts: ReturnType<typeof buildTimesheet>
    try { ts = buildTimesheet(db, { storeUuid: input.storeUuid, month }) } catch { continue }
    const byDay = new Map<string, { minutes: number; basis: 'actual' | 'planned' }>()
    for (const a of ts.actual) {
      if (a.employeeUuid !== identity || a.payrollInclude === false) continue
      if (a.day < effectiveFrom) continue
      const cur = byDay.get(a.day)
      byDay.set(a.day, { minutes: (cur?.minutes ?? 0) + (a.minutes || 0), basis: 'actual' })
    }
    // Future/empty days: preview should also show planned impact, clearly marked as basis=planned.
    for (const p of ts.planned) {
      if (p.staffId !== s.id) continue
      if (!(p.status === 'work' || p.status === 'approved')) continue
      if (p.day < effectiveFrom) continue
      if (byDay.get(p.day)?.basis === 'actual') continue
      const a = parseHM(p.start), b = parseHM(p.end)
      if (a == null || b == null || b <= a) continue
      const cur = byDay.get(p.day)
      byDay.set(p.day, { minutes: (cur?.minutes ?? 0) + (b - a), basis: 'planned' })
    }
    for (const [day, info] of byDay) {
      const minutes = info.minutes
      if (minutes <= 0) continue
      const oldRate = rateAt(normalizeTimeline(sortedExisting.map((r) => ({ from: r.from, to: r.to, rate: r.rate }))), day)
      const newRate = rateAt(simulated, day)
      const oldAmt = oldRate != null ? Math.round(oldRate * minutes / 60) : null
      const newAmt = newRate != null ? Math.round(newRate * minutes / 60) : null
      if (oldAmt == null || newAmt == null) hasAmount = false
      const delta = oldAmt != null && newAmt != null ? newAmt - oldAmt : null
      if (oldAmt != null) oldGross += oldAmt
      if (newAmt != null) newGross += newAmt
      const dayWarnings: string[] = []
      if (oldRate == null || newRate == null) dayWarnings.push('rate_missing')
      if (info.basis === 'planned') dayWarnings.push('planned_only')
      days.push({ day, minutes, basis: info.basis, oldRateKop: oldRate, newRateKop: newRate, oldAmountKop: oldAmt, newAmountKop: newAmt, deltaKop: delta, warnings: dayWarnings })
      const periods = db.prepare(`SELECT period_key,status,kind,period_start,period_end FROM timesheet_periods WHERE store_uuid=? AND period_start<=? AND period_end>=? ORDER BY CASE kind WHEN 'month' THEN 1 WHEN 'half_1' THEN 2 ELSE 3 END`).all(input.storeUuid, day, day) as Array<{ period_key: string; status: string; kind: string; period_start: string; period_end: string }>
      const chosen = periods.find((p) => p.kind !== 'month' && p.status !== 'closed' && p.status !== 'posted') ?? periods.find((p) => p.status !== 'closed' && p.status !== 'posted') ?? periods[0]
      if (chosen) {
        const cur = affectedMap.get(chosen.period_key) ?? { periodKey: chosen.period_key, status: chosen.status, from: chosen.period_start, to: chosen.period_end, amountDeltaKop: 0 }
        cur.amountDeltaKop += delta ?? 0
        affectedMap.set(chosen.period_key, cur)
      }
    }
  }
  const requiresConfirmation = mode !== 'from_date' || effectiveFrom < today || days.some((d) => d.day < today)
  const warnings: string[] = []
  if (sortedExisting.some((r) => r.from === effectiveFrom)) warnings.push('rate_replaced_at_same_date')
  if (future) warnings.push(`next_rate_from:${future.from}`)
  if (!days.some((d) => d.minutes > 0)) warnings.push('no_hours_for_impact')
  return {
    ok: true,
    allowed: blockers.length === 0,
    mode, effectiveFrom, requiresConfirmation, blockers, warnings,
    currentRate: currentRow ? { hourlyRateKop: currentRow.rate, effectiveFrom: currentRow.from, effectiveTo: currentRow.to } : (currentRateAtDate != null ? { hourlyRateKop: currentRateAtDate, effectiveFrom: null, effectiveTo: null } : null),
    newRate: { hourlyRateKop: input.hourlyRateKop },
    affectedPeriods: [...affectedMap.values()],
    days,
    summary: { oldGrossKop: oldGross, newGrossKop: newGross, deltaKop: hasAmount ? newGross - oldGross : null },
  }
}

export function applyPayRateChange(db: Database.Database, input: {
  storeUuid: string; staffId: number; hourlyRateKop: number; effectiveDate?: string; effectiveFrom?: string;
  mode?: RateChangeMode; periodStartKind?: string | null; confirm?: boolean; reason?: string | null; by: string
}) {
  const preview = previewPayRateChange(db, input)
  if (!preview.allowed) {
    const isLocked = preview.blockers.some((b) => b.code === 'period_locked')
    throw bad(preview.blockers[0]?.message || 'rate_change_blocked', isLocked ? 423 : 409)
  }
  if (preview.requiresConfirmation && !input.confirm) throw bad('confirmation_required', 409)
  if (preview.requiresConfirmation && (!input.reason || input.reason.trim().length < 3)) throw bad('reason required for retroactive rate change', 400)
  const s = staffRow(db, input.staffId, input.storeUuid)
  const now = Date.now()
  const effectiveFrom = preview.effectiveFrom
  const existing = (listPayRates(db, input.storeUuid, input.staffId) as Row[]).map((r) => ({
    id: Number(r.id), from: String(r.effectiveFrom), to: r.effectiveTo ? String(r.effectiveTo) : null, rate: Number(r.hourlyRateKop),
  })).sort((a, b) => a.from.localeCompare(b.from))
  const same = existing.find((r) => r.from === effectiveFrom) ?? null
  const future = existing.filter((r) => r.from > effectiveFrom).sort((a, b) => a.from.localeCompare(b.from))[0] ?? null
  const effectiveTo = future ? addDays(future.from, -1) : null
  const tx = db.transaction(() => {
    // Cut previous intervals that would overlap the new effective date.
    for (const r of existing) {
      if (r.from < effectiveFrom && (!r.to || r.to >= effectiveFrom)) {
        db.prepare(`UPDATE staff_pay_rates SET effective_to=?, updated_at=? WHERE id=?`).run(addDays(effectiveFrom, -1), now, r.id)
      }
    }
    if (same) {
      db.prepare(`UPDATE staff_pay_rates SET hourly_rate_kop=?, effective_to=?, change_mode=?, reason=?, updated_at=? WHERE id=?`)
        .run(input.hourlyRateKop, effectiveTo, input.mode ?? 'from_date', input.reason?.trim() || null, now, same.id)
      return same.id
    }
    const r = db.prepare(`INSERT INTO staff_pay_rates(store_uuid,staff_id,evotor_employee_uuid,hourly_rate_kop,effective_from,effective_to,created_by,created_at,updated_at,change_mode,reason)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(input.storeUuid, input.staffId, s.uuid, input.hourlyRateKop, effectiveFrom, effectiveTo, input.by, now, now, input.mode ?? 'from_date', input.reason?.trim() || null)
    return Number(r.lastInsertRowid)
  })
  const id = tx()
  const rate = db.prepare(`SELECT * FROM staff_pay_rates WHERE id=?`).get(id)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'rate', entityId: input.staffId, action: 'rate.create', before: existing, after: { rate, preview }, reason: input.reason?.trim() || null, actor: input.by, at: now })
  return { ok: true, rate, preview }
}

export function payRateFromDb(db: Database.Database, storeUuid: string, staffId: number, day: string): number | null {
  const r = db.prepare(`SELECT hourly_rate_kop AS r FROM staff_pay_rates WHERE store_uuid=? AND staff_id=? AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY effective_from DESC LIMIT 1`).get(storeUuid, staffId, day, day)
  return r ? Number((r as { r: number }).r) : null
}
