/** Closed timesheet periods, immutable snapshots, postings and reopen workflow. */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { config } from '../../config'
import { bad } from '../../lib/errors'
import { auditTimesheet } from './timesheetAudit'
import { buildTimesheet, parseHM, validMonth } from './timesheet'
import { computePayroll, periodBounds, type PayrollPeriod } from './payroll'
import {
  ensurePeriodRow, periodBoundsFor, periodKindFromPayroll, type PeriodKind, type PeriodRow,
} from './timesheetLocks'
import { buildTimesheetExport, type ExportFormat, type PeriodSnapshotPayload } from './timesheetExport'
import { deductionWarningsForAmount } from './timesheetDeductions'

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex')
}

function payrollPeriodFor(kind: PeriodKind): PayrollPeriod {
  return kind === 'half_1' ? '1' : kind === 'half_2' ? '2' : 'all'
}

function periodMonth(period: PeriodRow): string {
  return String(period.period_key).slice(0, 7)
}

export function getPeriodById(db: Database.Database, id: number): PeriodRow | undefined {
  return db.prepare(`SELECT * FROM timesheet_periods WHERE id=?`).get(id) as PeriodRow | undefined
}

export function getPeriodByKey(db: Database.Database, storeUuid: string, month: string, kind: PeriodKind): PeriodRow {
  return ensurePeriodRow(db, storeUuid, month, kind)
}

export function ensurePeriodForPayrollInput(db: Database.Database, storeUuid: string, month: string, period: PayrollPeriod): PeriodRow {
  return ensurePeriodRow(db, storeUuid, month, periodKindFromPayroll(period))
}

export function listPeriods(db: Database.Database, storeUuid: string, year: number) {
  const from = `${year}-01-01`, to = `${year}-12-31`
  const rows = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_start<=? AND period_end>=? ORDER BY period_start, kind`).all(storeUuid, to, from) as PeriodRow[]
  return rows.map((p) => ({
    id: p.id, storeUuid: p.store_uuid, periodKey: p.period_key, kind: p.kind,
    periodStart: p.period_start, periodEnd: p.period_end, status: p.status, revision: p.revision,
    closedAt: p.closed_at, closedBy: p.closed_by, postedAt: p.posted_at, postedBy: p.posted_by,
    currentSnapshotId: p.current_snapshot_id,
  }))
}

export type PreflightItem = {
  code: string
  key: string
  message: string
  day?: string | null
  staffId?: number | null
  employeeName?: string | null
  blocksClose: boolean
}

export function preflightPeriod(db: Database.Database, period: PeriodRow) {
  const month = periodMonth(period)
  const ts = buildTimesheet(db, { storeUuid: period.store_uuid, month })
  const pp = payrollPeriodFor(period.kind as PeriodKind)
  const payroll = computePayroll(db, { storeUuid: period.store_uuid, month, period: pp })
  const inRange = (day: string) => day >= period.period_start && day <= period.period_end
  const today = new Date().toISOString().slice(0, 10)
  const blockers: PreflightItem[] = []
  const warnings: PreflightItem[] = []
  const add = (list: PreflightItem[], code: string, message: string, day?: string | null, staffId?: number | null, employeeName?: string | null) => {
    const key = `${code}:${day ?? ''}:${staffId ?? ''}`
    if (!list.some((x) => x.key === key)) list.push({ code, key, message, day: day ?? null, staffId: staffId ?? null, employeeName: employeeName ?? null, blocksClose: list === blockers })
  }
  for (const p of ts.planned) {
    if (!inRange(p.day)) continue
    if ((p.status === 'work' || p.status === 'approved') && (parseHM(p.start) == null || parseHM(p.end) == null || (parseHM(p.start) ?? 0) >= (parseHM(p.end) ?? 0))) {
      add(blockers, 'invalid_cell', `Некорректное время смены: ${p.start ?? '—'}–${p.end ?? '—'}`, p.day, p.staffId, p.employeeName)
    }
  }
  for (const rec of ts.reconciliation) {
    if (!inRange(rec.day)) continue
    if (rec.match === 'open_shift') {
      const list = rec.day < today ? blockers : warnings
      add(list, 'open_shift', 'Открытая смена без закрытия в Эвтор', rec.day, rec.staffId, rec.employeeName)
    } else if (['absent', 'replacement', 'unscheduled', 'off_but_worked', 'partial', 'unknown_employee', 'late', 'early'].includes(rec.match)) {
      add(warnings, `match_${rec.match}`, `Расхождение план/факт: ${rec.match}`, rec.day, rec.staffId, rec.employeeName)
    }
    if (rec.overrideMinutes !== 0) add(warnings, 'manual_override', `Ручная корректировка факта: ${rec.overrideMinutes} мин`, rec.day, rec.staffId, rec.employeeName)
  }
  for (const row of payroll.rows as Array<{ staffId: number; employeeName: string; days: Array<{ day: string; effectiveMinutes: number; hourlyRateKop: number | null }> }>) {
    for (const d of row.days ?? []) {
      if (!inRange(d.day)) continue
      if (d.effectiveMinutes > 0 && d.hourlyRateKop == null) add(blockers, 'rate_missing', 'Не задана ставка при наличии фактических часов', d.day, row.staffId, row.employeeName)
      if (d.effectiveMinutes > 1440) add(blockers, 'hours_over_24', 'Больше 24 часов в день', d.day, row.staffId, row.employeeName)
    }
  }
  for (const row of payroll.rows as Array<{ staffId: number; employeeName: string; grossAmountKop?: number | null; deductions?: Array<{ amountKop: number; kind: string; basisDoc?: string | null; warnings?: string[] }> }>) {
    const ded = row.deductions ?? []
    if (!ded.length) continue
    const codes = deductionWarningsForAmount(ded, row.grossAmountKop ?? null)
    for (const code of codes) {
      const strict = process.env.TIMESHEET_DEDUCTION_STRICT === '1'
      const blocking = strict && ['fine_without_basis', 'deduction_without_basis', 'deductions_exceed_20_percent', 'deductions_exceed_gross'].includes(code)
      const list = blocking ? blockers : warnings
      const msg = code === 'fine_legal_warning' ? 'Взыскание типа «штраф»: проверьте основание по ТК РФ'
        : code === 'fine_without_basis' ? 'Штраф без документа-основания'
        : code === 'deduction_without_basis' ? 'Взыскание без документа-основания'
        : code === 'deductions_exceed_20_percent' ? 'Удержания больше 20% начисленной суммы'
        : code === 'deductions_exceed_gross' ? 'Удержания больше начисленной суммы' : code
      add(list, `deduction_${code}`, msg, null, row.staffId, row.employeeName)
    }
  }
  try {
    const alerts = db.prepare(`SELECT * FROM timesheet_period_alerts WHERE period_id=? AND resolved_at IS NULL`).all(period.id) as Array<{ day: string | null; kind: string; employee_uuid: string | null; minutes: number | null }>
    for (const a of alerts) {
      add(a.kind === 'late_fact' ? blockers : warnings, a.kind, a.kind === 'late_fact' ? 'Есть факт Эвтора, пришедший после закрытия' : `Требует внимания: ${a.kind}`, a.day, null, a.employee_uuid)
    }
  } catch { /* alerts table optional until migration */ }
  return { blockers, warnings, acceptedWarningKeys: warnings.map((w) => w.key) }
}

export function closePeriod(
  db: Database.Database,
  input: {
    storeUuid: string
    month: string
    kind: PeriodKind
    actor: string
    actorRole?: string
    acceptWarnings?: string[]
    now?: number
  },
) {
  if (!validMonth(input.month)) throw bad('month must be YYYY-MM', 400)
  const period = ensurePeriodRow(db, input.storeUuid, input.month, input.kind)
  if (!['draft', 'reopened'].includes(period.status)) {
    if (period.status === 'closed' || period.status === 'posted') throw bad(`period_already_${period.status}`, 409)
  }
  const pf = preflightPeriod(db, period)
  if (pf.blockers.length) throw bad(`preflight_blocked:${pf.blockers.map((b) => b.code).join(',')}`, 409)
  const accepted = new Set(input.acceptWarnings ?? [])
  const unaccepted = pf.warnings.filter((w) => !accepted.has(w.key) && !accepted.has(w.code))
  if (unaccepted.length) throw bad(`warnings_require_confirmation:${unaccepted.map((w) => w.code).join(',')}`, 409)
  const now = input.now ?? Date.now()
  const month = input.month
  const pp = payrollPeriodFor(input.kind)
  const ts = buildTimesheet(db, { storeUuid: input.storeUuid, month })
  const payroll = computePayroll(db, { storeUuid: input.storeUuid, month, period: pp })
  const periodBoundsNow = periodBoundsFor(month, input.kind)
  const revision = period.status === 'reopened' ? Math.max(1, period.revision) : period.revision + 1
  const payload: PeriodSnapshotPayload = {
    period: {
      store_uuid: input.storeUuid, period_key: periodBoundsNow.key, kind: input.kind,
      period_start: periodBoundsNow.start, period_end: periodBoundsNow.end,
      status: 'closed', revision,
    },
    storeName: (ts as { storeName?: string | null }).storeName ?? null,
    timezone: ts.timezone,
    timesheet: ts,
    payroll,
    acceptedWarnings: [...accepted],
    generatedAt: now,
  }
  const hash = hashPayload(payload)
  const snapInsert = db.prepare(`INSERT INTO timesheet_period_snapshots(period_id, revision, payload_json, payload_hash, created_at, created_by) VALUES(?,?,?,?,?,?)`)
  const updatePeriod = db.prepare(`UPDATE timesheet_periods SET status='closed', revision=?, closed_at=?, closed_by=?, current_snapshot_id=?, updated_at=? WHERE id=?`)
  const tx = db.transaction(() => {
    const r = snapInsert.run(period.id, revision, JSON.stringify(payload), hash, now, input.actor)
    const snapshotId = Number(r.lastInsertRowid)
    updatePeriod.run(revision, now, input.actor, snapshotId, now, period.id)
    return snapshotId
  })
  const snapshotId = tx()
  auditTimesheet(db, {
    storeUuid: input.storeUuid, periodKey: periodBoundsNow.key, entityType: 'period', entityId: period.id,
    action: 'period.close', before: { status: period.status, revision: period.revision },
    after: { status: 'closed', revision, hash, warnings: pf.warnings.length }, actor: input.actor, actorRole: input.actorRole ?? null, revision, at: now,
  })
  return { ok: true, period: getPeriodById(db, period.id), snapshot: { id: snapshotId, revision, hash }, warnings: pf.warnings }
}

export function postPeriod(
  db: Database.Database,
  input: { periodId: number; actor: string; actorRole?: string; format?: ExportFormat; now?: number },
) {
  const period = getPeriodById(db, input.periodId)
  if (!period) throw bad('period not found', 404)
  if (!['closed', 'posted'].includes(period.status)) throw bad('period must be closed before posting', 409)
  if (!period.current_snapshot_id) throw bad('snapshot missing', 409)
  const existing = db.prepare(`SELECT * FROM payroll_postings WHERE period_id=? AND status IN ('posted','reversed') ORDER BY id DESC LIMIT 1`).get(period.id) as Record<string, unknown> | undefined
  if (period.status === 'posted' && existing) return { ok: true, posting: existing, alreadyPosted: true }
  const snap = db.prepare(`SELECT * FROM timesheet_period_snapshots WHERE id=?`).get(period.current_snapshot_id) as { id: number; revision: number; payload_json: string; payload_hash: string } | undefined
  if (!snap) throw bad('snapshot not found', 404)
  const payload = JSON.parse(snap.payload_json) as PeriodSnapshotPayload
  const format: ExportFormat = input.format ?? 'xlsx'
  const exported = buildTimesheetExport(payload, format)
  const outDir = join(config.uploadsDir, 'timesheet-exports')
  try { mkdirSync(outDir, { recursive: true }) } catch { /* */ }
  const storedName = `${Date.now()}-${exported.filename}`
  const storedPath = join(outDir, storedName)
  try { writeFileSync(storedPath, exported.buffer) } catch { /* export can still be regenerated on demand */ }
  const now = input.now ?? Date.now()
  const pt = (payload.payroll as { totals?: { amountKop?: number | null; grossAmountKop?: number | null; deductionsKop?: number | null; netAmountKop?: number | null } } | undefined)?.totals
  const gross = pt?.grossAmountKop ?? pt?.amountKop ?? null
  const deductions = pt?.deductionsKop ?? 0
  const net = pt?.netAmountKop ?? gross
  // amount_kop сохраняет прежнюю семантику (gross) для совместимости; выплата - net_amount_kop.
  const amount = gross
  const r = db.prepare(`
    INSERT INTO payroll_postings(period_id, snapshot_id, store_uuid, period_key, amount_kop, status, export_format, export_path, created_at, created_by, posted_at, gross_amount_kop, deductions_kop, net_amount_kop)
    VALUES(?,?,?,?,?, 'posted', ?,?,?,?,?,?,?,?)
  `).run(period.id, snap.id, period.store_uuid, period.period_key, amount, format, storedName, now, input.actor, now, gross, deductions, net)
  const postingId = Number(r.lastInsertRowid)
  db.prepare(`UPDATE timesheet_periods SET status='posted', posted_at=?, posted_by=?, updated_at=? WHERE id=?`).run(now, input.actor, now, period.id)
  auditTimesheet(db, {
    storeUuid: period.store_uuid, periodKey: period.period_key, entityType: 'posting', entityId: postingId,
    action: 'period.post', before: { status: period.status }, after: { status: 'posted', postingId, format, amountKop: amount, netAmountKop: net, deductionsKop: deductions },
    actor: input.actor, actorRole: input.actorRole ?? null, revision: period.revision, at: now,
  })
  return {
    ok: true,
    posting: db.prepare(`SELECT * FROM payroll_postings WHERE id=?`).get(postingId),
    period: getPeriodById(db, period.id),
  }
}

export function reopenPeriod(
  db: Database.Database,
  input: {
    periodId: number
    reason: string
    confirmation: string
    reopenSecret?: string
    actor: string
    actorRole?: string
    now?: number
  },
) {
  const period = getPeriodById(db, input.periodId)
  if (!period) throw bad('period not found', 404)
  if (!['closed', 'posted'].includes(period.status)) throw bad('period is not closed', 409)
  const role = input.actorRole || 'owner'
  if (!['owner', 'manager'].includes(role)) throw bad('reopen_forbidden', 403)
  if (period.status === 'posted' && role !== 'owner') throw bad('reopen_posted_owner_only', 403)
  const reason = (input.reason || '').trim()
  if (reason.length < 10) throw bad('reason_required', 400)
  if ((input.confirmation || '').trim().toUpperCase() !== 'ЗАКРЫТЬ') throw bad('confirmation_required', 400)
  if (config.timesheetReopenSecret && input.reopenSecret !== config.timesheetReopenSecret) throw bad('reopen_secret_required', 403)
  const now = input.now ?? Date.now()
  const revision = period.revision + 1
  if (period.status === 'posted') {
    const orig = db.prepare(`SELECT * FROM payroll_postings WHERE period_id=? AND status='posted' ORDER BY id DESC LIMIT 1`).get(period.id) as Record<string, unknown> | undefined
    const tx = db.transaction(() => {
      if (orig) {
        db.prepare(`UPDATE payroll_postings SET status='reversed' WHERE id=?`).run(orig.id)
        db.prepare(`
          INSERT INTO payroll_postings(period_id, snapshot_id, store_uuid, period_key, amount_kop, status, export_format, note, created_at, created_by, reversed_by)
          VALUES(?,?,?,?,?, 'reversed', ?, ?, ?, ?, ?)
        `).run(period.id, orig.snapshot_id, period.store_uuid, period.period_key, orig.amount_kop != null ? -Number(orig.amount_kop) : null, orig.export_format ?? null, `reversal for posting ${orig.id}: ${reason}`, now, input.actor, orig.id)
      }
      db.prepare(`UPDATE timesheet_periods SET status='reopened', revision=?, updated_at=? WHERE id=?`).run(revision, now, period.id)
    })
    tx()
  } else {
    db.prepare(`UPDATE timesheet_periods SET status='reopened', revision=?, updated_at=? WHERE id=?`).run(revision, now, period.id)
  }
  auditTimesheet(db, {
    storeUuid: period.store_uuid, periodKey: period.period_key, entityType: 'period', entityId: period.id,
    action: period.status === 'posted' ? 'period.reopen_posted' : 'period.reopen',
    before: { status: period.status, revision: period.revision }, after: { status: 'reopened', revision },
    reason, actor: input.actor, actorRole: role, revision, at: now,
  })
  return { ok: true, period: getPeriodById(db, period.id), revision, reversedPosting: period.status === 'posted' }
}

export function periodHistory(db: Database.Database, periodId: number) {
  const period = getPeriodById(db, periodId)
  if (!period) throw bad('period not found', 404)
  const snapshots = db.prepare(`SELECT id, revision, payload_hash AS hash, created_at AS createdAt, created_by AS createdBy FROM timesheet_period_snapshots WHERE period_id=? ORDER BY revision`).all(periodId)
  const postings = db.prepare(`SELECT * FROM payroll_postings WHERE period_id=? ORDER BY id`).all(periodId)
  const audit = db.prepare(`SELECT * FROM timesheet_audit_log WHERE store_uuid=? AND (period_key=? OR entity_type='period' AND entity_id=?) ORDER BY created_at DESC, id DESC LIMIT 500`).all(period.store_uuid, period.period_key, String(periodId))
  const alerts = db.prepare(`SELECT * FROM timesheet_period_alerts WHERE period_id=? ORDER BY detected_at DESC`).all(periodId)
  return { period, snapshots, postings, audit, alerts }
}

export function periodExport(db: Database.Database, periodId: number, format: ExportFormat = 'xlsx') {
  const period = getPeriodById(db, periodId)
  if (!period) throw bad('period not found', 404)
  if (!['closed', 'posted'].includes(period.status)) throw bad('period must be closed or posted', 409)
  if (!period.current_snapshot_id) throw bad('snapshot missing', 409)
  const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(period.current_snapshot_id) as { payload_json: string } | undefined
  if (!snap) throw bad('snapshot not found', 404)
  const payload = JSON.parse(snap.payload_json) as PeriodSnapshotPayload
  const audit = db.prepare(`SELECT * FROM timesheet_audit_log WHERE store_uuid=? AND period_key=? ORDER BY created_at DESC LIMIT 500`).all(period.store_uuid, period.period_key)
  return buildTimesheetExport({ ...payload, audit: audit as Array<Record<string, unknown>> }, format)
}

export function listSnapshots(db: Database.Database, periodId: number) {
  return db.prepare(`SELECT id, revision, payload_hash AS hash, created_at AS createdAt, created_by AS createdBy FROM timesheet_period_snapshots WHERE period_id=? ORDER BY revision`).all(periodId)
}

export function addPeriodAlert(db: Database.Database, input: {
  periodId: number; storeUuid: string; kind: string; day?: string | null; employeeUuid?: string | null;
  sourceKind?: string | null; sourceRef?: string | null; minutes?: number | null; payload?: unknown
}) {
  const r = db.prepare(`
    INSERT INTO timesheet_period_alerts(period_id, store_uuid, kind, day, employee_uuid, source_kind, source_ref, minutes, payload_json, detected_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(input.periodId, input.storeUuid, input.kind, input.day ?? null, input.employeeUuid ?? null, input.sourceKind ?? null, input.sourceRef ?? null, input.minutes ?? null, input.payload !== undefined ? JSON.stringify(input.payload) : null, Date.now())
  return Number(r.lastInsertRowid)
}

export function findPeriodForPayroll(db: Database.Database, storeUuid: string, month: string, period: PayrollPeriod): PeriodRow {
  return ensurePeriodForPayrollInput(db, storeUuid, month, period)
}

export function periodPayloadForMonth(db: Database.Database, storeUuid: string, month: string, kind: PeriodKind): PeriodSnapshotPayload | null {
  const p = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(storeUuid, periodBoundsFor(month, kind).key) as PeriodRow | undefined
  if (!p || !['closed', 'posted'].includes(p.status) || !p.current_snapshot_id) return null
  const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(p.current_snapshot_id) as { payload_json: string } | undefined
  if (!snap) return null
  try { return JSON.parse(snap.payload_json) as PeriodSnapshotPayload } catch { return null }
}

export { payrollPeriodFor, periodKindFromPayroll, periodBounds }
