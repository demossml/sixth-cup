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

function pendingReplacementRows(db: Database.Database, period: PeriodRow) {
  const month = periodMonth(period)
  const ts = buildTimesheet(db, { storeUuid: period.store_uuid, month })
  let approved = new Set<string>()
  try {
    const rows = db.prepare(`SELECT day, plan_staff_id FROM timesheet_replacement_approvals WHERE store_uuid=? AND day>=? AND day<=? AND status='approved'`).all(period.store_uuid, period.period_start, period.period_end) as Array<{ day: string; plan_staff_id: number }>
    approved = new Set(rows.map((r) => `${r.day}|${Number(r.plan_staff_id)}`))
  } catch { /* table optional */ }
  return ts.reconciliation.filter((r) =>
    r.day >= period.period_start && r.day <= period.period_end &&
    r.match === 'replacement' && r.staffId != null && !approved.has(`${r.day}|${Number(r.staffId)}`),
  )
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
  for (const rec of pendingReplacementRows(db, period)) {
    add(blockers, 'replacement_pending', `Не утверждена замена: ${rec.employeeName}`, rec.day, rec.staffId, rec.employeeName)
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

function daysInRange(start: string, end: string): string[] {
  const out: string[] = []
  const cur = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${end}T00:00:00Z`)
  while (cur.getTime() <= last.getTime()) {
    out.push(cur.toISOString().slice(0, 10))
    cur.setUTCDate(cur.getUTCDate() + 1)
  }
  return out
}

function ensureNoPaidDays(db: Database.Database, storeUuid: string, start: string, end: string) {
  try {
    const row = db.prepare(`SELECT day FROM payroll_paid_days WHERE store_uuid=? AND day>=? AND day<=? LIMIT 1`).get(storeUuid, start, end) as { day?: string } | undefined
    if (row?.day) throw bad(`days_already_paid:${row.day}`, 409)
  } catch (e) {
    if (e instanceof Error && (e as { status?: number }).status === 409) throw e
    if (String(e).includes('days_already_paid')) throw e
  }
}

function markPaidDays(db: Database.Database, storeUuid: string, periodId: number, postingId: number, start: string, end: string, now: number) {
  const ins = db.prepare(`INSERT INTO payroll_paid_days(store_uuid, day, period_id, posting_id, created_at) VALUES(?,?,?,?,?)`)
  for (const day of daysInRange(start, end)) ins.run(storeUuid, day, periodId, postingId, now)
}

function mergeRollupPayload(h1p: PeriodSnapshotPayload, h2p: PeriodSnapshotPayload, input: { storeUuid: string; month: string; h1: PeriodRow; h2: PeriodRow; s1: { id: number; payload_hash?: string }; s2: { id: number; payload_hash?: string }; revision: number }): PeriodSnapshotPayload {
  const t1 = (h1p.timesheet ?? {}) as Record<string, any>
  const t2 = (h2p.timesheet ?? {}) as Record<string, any>
  const concat = (a: unknown, b: unknown) => [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]
  const timesheet: Record<string, any> = {
    ...t1,
    month: input.month,
    employees: t1.employees ?? t2.employees ?? [],
    days: concat(t1.days, t2.days),
    planned: concat(t1.planned, t2.planned),
    rawActual: concat(t1.rawActual, t2.rawActual),
    actual: concat(t1.actual, t2.actual),
    reconciliation: concat(t1.reconciliation, t2.reconciliation),
    mismatches: concat(t1.mismatches, t2.mismatches),
    summary: {
      plannedMinutes: Number(t1.summary?.plannedMinutes ?? 0) + Number(t2.summary?.plannedMinutes ?? 0),
      rawActualMinutes: Number(t1.summary?.rawActualMinutes ?? 0) + Number(t2.summary?.rawActualMinutes ?? 0),
      effectiveMinutes: Number(t1.summary?.effectiveMinutes ?? 0) + Number(t2.summary?.effectiveMinutes ?? 0),
      absent: Number(t1.summary?.absent ?? 0) + Number(t2.summary?.absent ?? 0),
      unscheduled: Number(t1.summary?.unscheduled ?? 0) + Number(t2.summary?.unscheduled ?? 0),
      replacement: Number(t1.summary?.replacement ?? 0) + Number(t2.summary?.replacement ?? 0),
      offButWorked: Number(t1.summary?.offButWorked ?? 0) + Number(t2.summary?.offButWorked ?? 0),
      corrected: Number(t1.summary?.corrected ?? 0) + Number(t2.summary?.corrected ?? 0),
      unknownEmployee: Number(t1.summary?.unknownEmployee ?? 0) + Number(t2.summary?.unknownEmployee ?? 0),
    },
  }
  const p1 = (h1p.payroll ?? {}) as Record<string, any>
  const p2 = (h2p.payroll ?? {}) as Record<string, any>
  const rowsBy = new Map<number, Record<string, any>>()
  for (const r of [...(Array.isArray(p1.rows) ? p1.rows : []), ...(Array.isArray(p2.rows) ? p2.rows : [])]) {
    const id = Number(r.staffId)
    const cur = rowsBy.get(id)
    if (!cur) {
      rowsBy.set(id, { ...r, plannedMinutes: Number(r.plannedMinutes ?? 0), rawActualMinutes: Number(r.rawActualMinutes ?? 0), overrideMinutes: Number(r.overrideMinutes ?? 0), effectiveMinutes: Number(r.effectiveMinutes ?? 0), amountKop: r.amountKop ?? null, grossAmountKop: r.grossAmountKop ?? r.amountKop ?? null, deductionsKop: Number(r.deductionsKop ?? 0), netAmountKop: r.netAmountKop ?? null, deductions: [...(Array.isArray(r.deductions) ? r.deductions : [])], warnings: [...(Array.isArray(r.warnings) ? r.warnings : [])] })
      continue
    }
    cur.plannedMinutes += Number(r.plannedMinutes ?? 0)
    cur.rawActualMinutes += Number(r.rawActualMinutes ?? 0)
    cur.overrideMinutes += Number(r.overrideMinutes ?? 0)
    cur.effectiveMinutes += Number(r.effectiveMinutes ?? 0)
    cur.deductionsKop += Number(r.deductionsKop ?? 0)
    cur.deductions.push(...(Array.isArray(r.deductions) ? r.deductions : []))
    for (const w of (Array.isArray(r.warnings) ? r.warnings : [])) if (!cur.warnings.includes(w)) cur.warnings.push(w)
    if (cur.amountKop != null || r.amountKop != null) cur.amountKop = Number(cur.amountKop ?? 0) + Number(r.amountKop ?? 0)
    if (cur.grossAmountKop != null || r.grossAmountKop != null) cur.grossAmountKop = Number(cur.grossAmountKop ?? 0) + Number(r.grossAmountKop ?? r.amountKop ?? 0)
    if (cur.netAmountKop != null || r.netAmountKop != null) cur.netAmountKop = Number(cur.netAmountKop ?? 0) + Number(r.netAmountKop ?? r.amountKop ?? 0)
  }
  const rows = [...rowsBy.values()]
  const sum = (key: string) => rows.reduce((acc, r) => acc + Number(r[key] ?? 0), 0)
  const payroll: Record<string, any> = {
    ...p1, month: input.month, period: 'all', periodKey: `${input.month}`, periodStart: `${input.month}-01`, periodEnd: input.h1.period_end,
    rows,
    totals: {
      plannedMinutes: sum('plannedMinutes'), rawActualMinutes: sum('rawActualMinutes'), effectiveMinutes: sum('effectiveMinutes'),
      amountKop: rows.reduce((a, r) => a + (r.amountKop == null ? 0 : Number(r.amountKop)), 0),
      grossAmountKop: rows.reduce((a, r) => a + (r.grossAmountKop == null ? 0 : Number(r.grossAmountKop)), 0),
      deductionsKop: sum('deductionsKop'),
      netAmountKop: rows.reduce((a, r) => a + (r.netAmountKop == null ? 0 : Number(r.netAmountKop)), 0),
    },
  }
  return {
    period: { store_uuid: input.storeUuid, period_key: `${input.month}`, kind: 'month', period_start: `${input.month}-01`, period_end: input.h2.period_end, status: 'closed', revision: input.revision },
    storeName: h1p.storeName ?? h2p.storeName ?? null,
    timezone: h1p.timezone ?? h2p.timezone,
    timesheet, payroll,
    rollupOf: {
      half_1: { periodId: input.h1.id, snapshotId: input.s1.id, hash: input.s1.payload_hash ?? null },
      half_2: { periodId: input.h2.id, snapshotId: input.s2.id, hash: input.s2.payload_hash ?? null },
    },
    generatedAt: Date.now(),
  }
}

export function closeMonthRollup(db: Database.Database, input: { storeUuid: string; month: string; actor: string; actorRole?: string; now?: number }) {
  if (!validMonth(input.month)) throw bad('month must be YYYY-MM', 400)
  const h1 = ensurePeriodRow(db, input.storeUuid, input.month, 'half_1')
  const h2 = ensurePeriodRow(db, input.storeUuid, input.month, 'half_2')
  const monthP = ensurePeriodRow(db, input.storeUuid, input.month, 'month')
  if (!['draft', 'reopened'].includes(monthP.status)) throw bad(`period_already_${monthP.status}`, 409)
  if (!['closed', 'posted'].includes(h1.status) || !['closed', 'posted'].includes(h2.status)) throw bad('half_periods_not_closed', 409)
  if (!h1.current_snapshot_id || !h2.current_snapshot_id) throw bad('half_snapshots_missing', 409)
  const s1 = db.prepare(`SELECT * FROM timesheet_period_snapshots WHERE id=?`).get(h1.current_snapshot_id) as { id: number; payload_json: string; payload_hash?: string } | undefined
  const s2 = db.prepare(`SELECT * FROM timesheet_period_snapshots WHERE id=?`).get(h2.current_snapshot_id) as { id: number; payload_json: string; payload_hash?: string } | undefined
  if (!s1 || !s2) throw bad('half_snapshots_missing', 409)
  const p1 = JSON.parse(s1.payload_json) as PeriodSnapshotPayload
  const p2 = JSON.parse(s2.payload_json) as PeriodSnapshotPayload
  const now = input.now ?? Date.now()
  const revision = monthP.status === 'reopened' ? Math.max(1, monthP.revision) : monthP.revision + 1
  const payload = mergeRollupPayload(p1, p2, { storeUuid: input.storeUuid, month: input.month, h1, h2, s1, s2, revision })
  const hash = hashPayload(payload)
  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO timesheet_period_snapshots(period_id, revision, payload_json, payload_hash, created_at, created_by) VALUES(?,?,?,?,?,?)`).run(monthP.id, revision, JSON.stringify(payload), hash, now, input.actor)
    const snapshotId = Number(r.lastInsertRowid)
    db.prepare(`UPDATE timesheet_periods SET status='closed', revision=?, closed_at=?, closed_by=?, current_snapshot_id=?, updated_at=? WHERE id=?`).run(revision, now, input.actor, snapshotId, now, monthP.id)
    return snapshotId
  })
  const snapshotId = tx()
  auditTimesheet(db, { storeUuid: input.storeUuid, periodKey: `${input.month}`, entityType: 'period', entityId: monthP.id, action: 'period.close_month_rollup', before: { status: monthP.status, revision: monthP.revision }, after: { status: 'closed', revision, hash, halves: [h1.id, h2.id] }, actor: input.actor, actorRole: input.actorRole ?? null, revision, at: now })
  return { ok: true, period: getPeriodById(db, monthP.id), snapshot: { id: snapshotId, revision, hash }, rollup: true }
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
  if (input.kind === 'month') {
    const h1 = ensurePeriodRow(db, input.storeUuid, input.month, 'half_1')
    const h2 = ensurePeriodRow(db, input.storeUuid, input.month, 'half_2')
    if (['closed', 'posted'].includes(h1.status) && ['closed', 'posted'].includes(h2.status) && h1.current_snapshot_id && h2.current_snapshot_id) {
      return closeMonthRollup(db, { storeUuid: input.storeUuid, month: input.month, actor: input.actor, actorRole: input.actorRole, now: input.now })
    }
    if (['closed', 'posted'].includes(h1.status) || ['closed', 'posted'].includes(h2.status)) throw bad('half_periods_not_closed', 409)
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
  if (pendingReplacementRows(db, period).length) throw bad('replacement_pending', 409)
  const existing = db.prepare(`SELECT * FROM payroll_postings WHERE period_id=? AND status IN ('posted','reversed') ORDER BY id DESC LIMIT 1`).get(period.id) as Record<string, unknown> | undefined
  if (period.status === 'posted' && existing && existing.status === 'posted') return { ok: true, posting: existing, alreadyPosted: true }
  const snap = db.prepare(`SELECT * FROM timesheet_period_snapshots WHERE id=?`).get(period.current_snapshot_id) as { id: number; revision: number; payload_json: string; payload_hash: string } | undefined
  if (!snap) throw bad('snapshot not found', 404)
  const payload = JSON.parse(snap.payload_json) as PeriodSnapshotPayload
  const now = input.now ?? Date.now()
  const format: ExportFormat = input.format ?? 'xlsx'
  const exported = buildTimesheetExport(payload, format)
  const outDir = join(config.uploadsDir, 'timesheet-exports')
  try { mkdirSync(outDir, { recursive: true }) } catch { /* */ }
  const storedName = `${Date.now()}-${exported.filename}`
  const storedPath = join(outDir, storedName)
  try { writeFileSync(storedPath, exported.buffer) } catch { /* export can still be regenerated on demand */ }
  const pt = (payload.payroll as { totals?: { amountKop?: number | null; grossAmountKop?: number | null; deductionsKop?: number | null; netAmountKop?: number | null } } | undefined)?.totals
  const gross = pt?.grossAmountKop ?? pt?.amountKop ?? null
  const deductions = pt?.deductionsKop ?? 0
  const net = pt?.netAmountKop ?? gross
  const isMonth = period.kind === 'month'
  const isSummary = isMonth && Boolean(payload.rollupOf)
  const postingKind = isSummary ? 'month_summary' : isMonth ? 'month_payment' : 'half_payment'
  if (!isSummary) ensureNoPaidDays(db, period.store_uuid, period.period_start, period.period_end)
  const paymentAmount = isSummary ? 0 : net
  const summaryAmount = isSummary ? net : null
  const rollupJson = payload.rollupOf ? JSON.stringify(payload.rollupOf) : null
  let postingId = 0
  const tx = db.transaction(() => {
    const r = db.prepare(`
      INSERT INTO payroll_postings(period_id, snapshot_id, store_uuid, period_key, amount_kop, status, export_format, export_path, created_at, created_by, posted_at, gross_amount_kop, deductions_kop, net_amount_kop, posting_kind, payment_amount_kop, summary_amount_kop, rollup_of_json)
      VALUES(?,?,?,?,?, 'posted', ?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(period.id, snap.id, period.store_uuid, period.period_key, gross, format, storedName, now, input.actor, now, gross, deductions, net, postingKind, paymentAmount, summaryAmount, rollupJson)
    postingId = Number(r.lastInsertRowid)
    if (!isSummary) markPaidDays(db, period.store_uuid, period.id, postingId, period.period_start, period.period_end, now)
    db.prepare(`UPDATE timesheet_periods SET status='posted', posted_at=?, posted_by=?, updated_at=? WHERE id=?`).run(now, input.actor, now, period.id)
  })
  tx()
  auditTimesheet(db, {
    storeUuid: period.store_uuid, periodKey: period.period_key, entityType: 'posting', entityId: postingId,
    action: 'period.post', before: { status: period.status }, after: { status: 'posted', postingId, format, postingKind, amountKop: gross, paymentAmountKop: paymentAmount, netAmountKop: net, deductionsKop: deductions },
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
    reason?: string
    confirmation?: string
    reopenSecret?: string
    actor: string
    actorRole?: string
    now?: number
  },
) {
  const period = getPeriodById(db, input.periodId)
  if (!period) throw bad('period not found', 404)
  const monthRepair = period.kind === 'month' && period.status === 'reopened'
  if (!['closed', 'posted'].includes(period.status) && !monthRepair) throw bad('period is not closed', 409)
  const role = input.actorRole || 'owner'
  if (!['owner', 'manager'].includes(role)) throw bad('reopen_forbidden', 403)
  if (period.status === 'posted' && role !== 'owner') throw bad('reopen_posted_owner_only', 403)
  const reason = (input.reason || 'Открытие периода для исправления').trim()
  if (reason.length < 3) throw bad('reason_required', 400)
  const confirmation = (input.confirmation || '').trim().toUpperCase()
  if (confirmation && !['ОТКРЫТЬ', 'ЗАКРЫТЬ'].includes(confirmation)) throw bad('confirmation_required', 400)
  const now = input.now ?? Date.now()
  const revision = period.revision + 1
  const monthKey = periodMonth(period)
  const reversePosting = (p: PeriodRow): boolean => {
    if (p.status !== 'posted') return false
    const orig = db.prepare(`SELECT * FROM payroll_postings WHERE period_id=? AND status='posted' ORDER BY id DESC LIMIT 1`).get(p.id) as Record<string, unknown> | undefined
    if (orig) {
      db.prepare(`UPDATE payroll_postings SET status='reversed' WHERE id=?`).run(orig.id)
      const net = orig.net_amount_kop != null ? Number(orig.net_amount_kop) : (orig.amount_kop != null ? Number(orig.amount_kop) : null)
      const gross = orig.gross_amount_kop != null ? Number(orig.gross_amount_kop) : (orig.amount_kop != null ? Number(orig.amount_kop) : null)
      db.prepare(`
        INSERT INTO payroll_postings(period_id, snapshot_id, store_uuid, period_key, amount_kop, status, export_format, note, created_at, created_by, reversed_by, gross_amount_kop, deductions_kop, net_amount_kop, posting_kind, payment_amount_kop, summary_amount_kop)
        VALUES(?,?,?,?,?, 'reversed', ?, ?, ?, ?, ?, ?, ?, ?, 'reversal', ?, ?)
      `).run(p.id, orig.snapshot_id, p.store_uuid, p.period_key, gross != null ? -gross : null, orig.export_format ?? null, `reversal for posting ${orig.id}: ${reason}`, now, input.actor, orig.id, gross != null ? -gross : null, orig.deductions_kop != null ? -Number(orig.deductions_kop) : null, net != null ? -net : null, net != null ? -net : null, net != null ? -net : null)
    }
    try { db.prepare(`DELETE FROM payroll_paid_days WHERE posting_id=? OR period_id=?`).run(orig?.id ?? -1, p.id) } catch { /* */ }
    return Boolean(orig)
  }
  const reopenRow = (p: PeriodRow, nextRevision: number, action: string, extra: Record<string, unknown> = {}) => {
    const reversedPosting = reversePosting(p)
    db.prepare(`UPDATE timesheet_periods SET status='reopened', revision=?, updated_at=? WHERE id=?`).run(nextRevision, now, p.id)
    auditTimesheet(db, {
      storeUuid: p.store_uuid, periodKey: p.period_key, entityType: 'period', entityId: p.id,
      action, before: { status: p.status, revision: p.revision },
      after: { status: 'reopened', revision: nextRevision, reversedPosting, ...extra },
      reason, actor: input.actor, actorRole: role, revision: nextRevision, at: now,
    })
    return reversedPosting
  }
  let reversedPosting = false
  const tx = db.transaction(() => {
    if (!monthRepair) reversedPosting = reopenRow(period, revision, period.status === 'posted' ? 'period.reopen_posted' : 'period.reopen')
    if (period.kind === 'month') {
      // Открытие месяца должно открыть и половины: findLockingPeriod проверяет half_1/half_2.
      const halves = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND substr(period_key,1,7)=? AND kind IN ('half_1','half_2')`).all(period.store_uuid, monthKey) as PeriodRow[]
      for (const h of halves) {
        if (!['closed', 'posted'].includes(h.status)) continue
        reopenRow(h, h.revision + 1, 'period.reopen_cascade', { cascadeFrom: period.id })
      }
    } else {
      try {
        const monthP = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(period.store_uuid, monthKey) as PeriodRow | undefined
        if (monthP && ['closed', 'posted'].includes(monthP.status)) {
          reopenRow(monthP, monthP.revision + 1, 'period.month_invalidated')
        }
      } catch { /* month rollup optional */ }
    }
  })
  tx()
  auditTimesheet(db, {
    storeUuid: period.store_uuid, periodKey: period.period_key, entityType: 'period', entityId: period.id,
    action: period.status === 'posted' ? 'period.reopen_posted' : 'period.reopen',
    before: { status: period.status, revision: period.revision }, after: { status: 'reopened', revision },
    reason, actor: input.actor, actorRole: role, revision, at: now,
  })
  return { ok: true, period: getPeriodById(db, period.id), revision: monthRepair ? period.revision : revision, reversedPosting, cascadeRepair: monthRepair }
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
