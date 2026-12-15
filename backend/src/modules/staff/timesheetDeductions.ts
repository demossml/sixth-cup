/** Взыскания/удержания из зарплаты: отдельные документы, не меняющие сырой табель. */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { addDays } from '../admin/analyticsV2/time'
import { auditTimesheet } from './timesheetAudit'
import { ensurePeriodRow, findLockingPeriod, periodBoundsFor } from './timesheetLocks'
import { validDay, validMonth } from './timesheet'

export type DeductionKind = 'fine' | 'depremirovanie' | 'material_damage' | 'other'
export const DEDUCTION_KINDS: DeductionKind[] = ['fine', 'depremirovanie', 'material_damage', 'other']

type Row = Record<string, any>

export function deductionKindLabel(kind: string): string {
  if (kind === 'fine') return 'Штраф'
  if (kind === 'depremirovanie') return 'Депремирование'
  if (kind === 'material_damage') return 'Материальный ущерб'
  return 'Иное удержание'
}

function mapRow(r: Row) {
  return {
    id: Number(r.id), storeUuid: r.store_uuid, staffId: Number(r.staff_id), evotorEmployeeUuid: r.evotor_employee_uuid ?? null,
    employeeName: r.employeeName ?? r.employee_name ?? null, amountKop: Number(r.amount_kop), kind: r.kind, reason: r.reason,
    basisDoc: r.basis_doc ?? null, businessDate: r.business_date, targetPeriodKey: r.target_period_key, status: r.status,
    employeeAckAt: r.employee_ack_at ?? null, createdBy: r.created_by, createdAt: Number(r.created_at),
    updatedBy: r.updated_by ?? null, updatedAt: r.updated_at ?? null, cancelledBy: r.cancelled_by ?? null,
    cancelledAt: r.cancelled_at ?? null, cancelReason: r.cancel_reason ?? null,
  }
}

function baseWarnings(input: { kind: string; basisDoc?: string | null; status?: string }): string[] {
  const w: string[] = []
  if (input.kind === 'fine') {
    w.push('fine_legal_warning')
    if (!input.basisDoc?.trim()) w.push('fine_without_basis')
  } else if ((input.kind === 'material_damage' || input.kind === 'other') && !input.basisDoc?.trim()) {
    w.push('deduction_without_basis')
  }
  return w
}

function staffForStore(db: Database.Database, staffId: number, storeUuid: string) {
  const s = db.prepare(`SELECT id, name, evotor_employee_uuid AS uuid, store_uuid AS storeUuid, active FROM staff_members WHERE id=?`).get(staffId) as
    { id: number; name: string; uuid: string | null; storeUuid: string | null; active: number } | undefined
  if (!s || !s.active) throw bad('Staff not found', 404)
  if (s.storeUuid && s.storeUuid !== storeUuid) {
    try {
      const linked = db.prepare(`SELECT 1 FROM staff_store_links WHERE staff_id=? AND store_uuid=?`).get(staffId, storeUuid)
      if (!linked) throw bad('Staff belongs to another store', 400)
    } catch { throw bad('Staff belongs to another store', 400) }
  }
  return s
}

function targetPeriod(db: Database.Database, storeUuid: string, businessDate: string, targetPeriodKey?: string | null) {
  if (!validDay(businessDate)) throw bad('businessDate must be YYYY-MM-DD', 400)
  let key = targetPeriodKey?.trim() || ''
  let month = businessDate.slice(0, 7)
  let kind: 'half_1' | 'half_2' | 'month'
  if (!key) {
    const dayNum = Number(businessDate.slice(8, 10))
    kind = dayNum <= 15 ? 'half_1' : 'half_2'
    key = `${month}-${kind === 'half_1' ? '1' : '2'}`
  } else if (key.endsWith('-all')) {
    month = key.slice(0, 7)
    kind = 'month'
    key = month
  } else if (/^\d{4}-\d{2}-1$/.test(key)) {
    month = key.slice(0, 7); kind = 'half_1'
  } else if (/^\d{4}-\d{2}-2$/.test(key)) {
    month = key.slice(0, 7); kind = 'half_2'
  } else if (/^\d{4}-\d{2}$/.test(key)) {
    month = key; kind = 'month'
  } else {
    throw bad('targetPeriodKey must be YYYY-MM-1, YYYY-MM-2 or YYYY-MM', 400)
  }
  if (!validMonth(month)) throw bad('targetPeriodKey has invalid month', 400)
  const period = ensurePeriodRow(db, storeUuid, month, kind)
  if (['closed', 'posted'].includes(period.status)) throw bad(`period_locked:${period.period_key}:${period.status}`, 423)
  return { key, month, kind, period }
}

export function listDeductions(db: Database.Database, input: { storeUuid: string; month?: string | null; staffId?: number | null; status?: string | null }) {
  const where = ['d.store_uuid=?']
  const params: unknown[] = [input.storeUuid]
  if (input.month) { where.push('d.target_period_key LIKE ?'); params.push(`${input.month}%`) }
  if (input.staffId) { where.push('d.staff_id=?'); params.push(input.staffId) }
  if (input.status) { where.push('d.status=?'); params.push(input.status) }
  const rows = db.prepare(`
    SELECT d.*, s.name AS employeeName
    FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id
    WHERE ${where.join(' AND ')}
    ORDER BY d.business_date DESC, d.id DESC
  `).all(...params) as Row[]
  const list = rows.map((r) => ({ ...mapRow(r), warnings: baseWarnings({ kind: r.kind, basisDoc: r.basis_doc, status: r.status }) }))
  return { deductions: list, totals: { amountKop: list.filter((d) => d.status === 'active').reduce((s, d) => s + d.amountKop, 0) } }
}

export function createDeduction(db: Database.Database, input: {
  storeUuid: string; staffId: number; amountKop: number; kind: DeductionKind; reason: string; basisDoc?: string | null;
  businessDate: string; targetPeriodKey?: string | null; employeeAckAt?: number | null; by: string
}) {
  if (!input.storeUuid) throw bad('storeUuid required', 400)
  if (!Number.isInteger(input.amountKop) || input.amountKop <= 0 || input.amountKop > 100_000_000) throw bad('amountKop must be positive integer (kopecks)', 400)
  if (!DEDUCTION_KINDS.includes(input.kind)) throw bad('invalid deduction kind', 400)
  if (!input.reason || input.reason.trim().length < 3) throw bad('reason required (min 3)', 400)
  const s = staffForStore(db, input.staffId, input.storeUuid)
  const tp = targetPeriod(db, input.storeUuid, input.businessDate, input.targetPeriodKey)
  const now = Date.now()
  const r = db.prepare(`
    INSERT INTO timesheet_deductions(store_uuid,staff_id,evotor_employee_uuid,amount_kop,kind,reason,basis_doc,business_date,target_period_key,status,employee_ack_at,created_by,created_at,updated_by,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(input.storeUuid, input.staffId, s.uuid, input.amountKop, input.kind, input.reason.trim(), input.basisDoc?.trim() || null,
    input.businessDate, tp.key, 'active', input.employeeAckAt ?? null, input.by, now, input.by, now)
  const id = Number(r.lastInsertRowid)
  const row = mapRow(db.prepare(`SELECT d.*, s.name AS employeeName FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id WHERE d.id=?`).get(id) as Row)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'deduction', entityId: id, action: 'deduction.create', after: row, actor: input.by })
  return { ok: true, deduction: { ...row, warnings: baseWarnings({ kind: row.kind, basisDoc: row.basisDoc }) } }
}

export function updateDeduction(db: Database.Database, id: number, input: {
  storeUuid: string; amountKop?: number; kind?: DeductionKind; reason?: string; basisDoc?: string | null;
  businessDate?: string; targetPeriodKey?: string | null; employeeAckAt?: number | null; by: string
}) {
  const beforeRaw = db.prepare(`SELECT d.*, s.name AS employeeName FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id WHERE d.id=?`).get(id) as Row | undefined
  if (!beforeRaw) throw bad('Deduction not found', 404)
  if (beforeRaw.store_uuid !== input.storeUuid) throw bad('Deduction belongs to another store', 400)
  if (beforeRaw.status !== 'active') throw bad('Deduction is cancelled', 409)
  const oldPeriod = ensurePeriodRow(db, input.storeUuid, String(beforeRaw.target_period_key).slice(0, 7), /-1$/.test(beforeRaw.target_period_key) ? 'half_1' : /-2$/.test(beforeRaw.target_period_key) ? 'half_2' : 'month')
  if (['closed', 'posted'].includes(oldPeriod.status)) throw bad(`period_locked:${oldPeriod.period_key}:${oldPeriod.status}`, 423)
  const amountKop = input.amountKop ?? Number(beforeRaw.amount_kop)
  if (!Number.isInteger(amountKop) || amountKop <= 0) throw bad('amountKop must be positive integer', 400)
  const kind = (input.kind ?? beforeRaw.kind) as DeductionKind
  if (!DEDUCTION_KINDS.includes(kind)) throw bad('invalid deduction kind', 400)
  const businessDate = input.businessDate ?? beforeRaw.business_date
  const targetKey = input.targetPeriodKey === undefined ? beforeRaw.target_period_key : input.targetPeriodKey
  const tp = targetPeriod(db, input.storeUuid, businessDate, targetKey)
  const reason = (input.reason ?? beforeRaw.reason)?.trim()
  if (!reason || reason.length < 3) throw bad('reason required (min 3)', 400)
  const basisDoc = input.basisDoc === undefined ? beforeRaw.basis_doc : (input.basisDoc?.trim() || null)
  const ack = input.employeeAckAt === undefined ? beforeRaw.employee_ack_at : input.employeeAckAt
  const now = Date.now()
  db.prepare(`UPDATE timesheet_deductions SET amount_kop=?,kind=?,reason=?,basis_doc=?,business_date=?,target_period_key=?,employee_ack_at=?,updated_by=?,updated_at=? WHERE id=?`)
    .run(amountKop, kind, reason, basisDoc, businessDate, tp.key, ack, input.by, now, id)
  const after = mapRow(db.prepare(`SELECT d.*, s.name AS employeeName FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id WHERE d.id=?`).get(id) as Row)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'deduction', entityId: id, action: 'deduction.update', before: mapRow(beforeRaw), after, actor: input.by })
  return { ok: true, deduction: { ...after, warnings: baseWarnings({ kind, basisDoc }) } }
}

export function cancelDeduction(db: Database.Database, id: number, input: { storeUuid: string; reason: string; by: string }) {
  const beforeRaw = db.prepare(`SELECT d.*, s.name AS employeeName FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id WHERE d.id=?`).get(id) as Row | undefined
  if (!beforeRaw) throw bad('Deduction not found', 404)
  if (beforeRaw.store_uuid !== input.storeUuid) throw bad('Deduction belongs to another store', 400)
  if (beforeRaw.status !== 'active') throw bad('Deduction already cancelled', 409)
  if (!input.reason || input.reason.trim().length < 3) throw bad('cancel reason required (min 3)', 400)
  const tp = ensurePeriodRow(db, input.storeUuid, String(beforeRaw.target_period_key).slice(0, 7), /-1$/.test(beforeRaw.target_period_key) ? 'half_1' : /-2$/.test(beforeRaw.target_period_key) ? 'half_2' : 'month')
  if (['closed', 'posted'].includes(tp.status)) throw bad(`period_locked:${tp.period_key}:${tp.status}`, 423)
  const now = Date.now()
  db.prepare(`UPDATE timesheet_deductions SET status='cancelled',cancelled_by=?,cancelled_at=?,cancel_reason=?,updated_by=?,updated_at=? WHERE id=?`)
    .run(input.by, now, input.reason.trim(), input.by, now, id)
  const after = mapRow(db.prepare(`SELECT d.*, s.name AS employeeName FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id WHERE d.id=?`).get(id) as Row)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'deduction', entityId: id, action: 'deduction.cancel', before: mapRow(beforeRaw), after, reason: input.reason.trim(), actor: input.by })
  return { ok: true, deduction: after }
}

export function deductionsForPeriod(db: Database.Database, storeUuid: string, periodKeys: string[], staffId?: number | null) {
  if (!periodKeys.length) return []
  const placeholders = periodKeys.map(() => '?').join(',')
  const params: unknown[] = [storeUuid, ...periodKeys]
  if (staffId) params.push(staffId)
  const rows = db.prepare(`
    SELECT d.*, s.name AS employeeName
    FROM timesheet_deductions d LEFT JOIN staff_members s ON s.id=d.staff_id
    WHERE d.store_uuid=? AND d.status='active' AND d.target_period_key IN (${placeholders})
    ${staffId ? 'AND d.staff_id=?' : ''}
    ORDER BY d.business_date, d.id
  `).all(...params) as Row[]
  return rows.map((r) => ({ ...mapRow(r), warnings: baseWarnings({ kind: r.kind, basisDoc: r.basis_doc }) }))
}

export function deductionWarningsForAmount(deductions: Array<{ amountKop: number; kind: string; basisDoc?: string | null; warnings?: string[] }>, grossAmountKop: number | null): string[] {
  const out = new Set<string>()
  for (const d of deductions) {
    for (const w of (d.warnings ?? baseWarnings({ kind: d.kind, basisDoc: d.basisDoc }))) out.add(w)
  }
  const total = deductions.reduce((s, d) => s + d.amountKop, 0)
  if (total > 0 && grossAmountKop != null && grossAmountKop > 0) {
    if (total > grossAmountKop) out.add('deductions_exceed_gross')
    else if (total / grossAmountKop > 0.2) out.add('deductions_exceed_20_percent')
  }
  return [...out]
}

export function periodKeysForPayroll(month: string, period: '1' | '2' | 'all'): string[] {
  if (period === '1') return [`${month}-1`]
  if (period === '2') return [`${month}-2`]
  return [month, `${month}-1`, `${month}-2`]
}

export function periodBoundsForDeduction(month: string, kind: 'half_1' | 'half_2' | 'month') {
  return periodBoundsFor(month, kind)
}

export { addDays }
