/** Часовые ставки, зарплата за 1–15 и 16–конец месяца. */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { addDays, diffDays } from '../admin/analyticsV2/time'
import { buildTimesheet, monthBounds, parseHM, validDay, validMonth } from './timesheet'
import { periodBoundsFor, periodKindFromPayroll } from './timesheetLocks'
import { auditTimesheet } from './timesheetAudit'
import { deductionWarningsForAmount, deductionsForPeriod, periodKeysForPayroll } from './timesheetDeductions'

export type PayrollPeriod = '1' | '2' | 'all'

export function periodBounds(month: string, period: PayrollPeriod) {
  const b = monthBounds(month)
  if (period === '1') return { key: `${month}-1`, start: `${month}-01`, end: `${month}-15` }
  if (period === '2') return { key: `${month}-2`, start: `${month}-16`, end: b.end }
  return { key: `${month}-all`, start: b.start, end: b.end }
}

function isoDay(ms: number): string { return new Date(ms).toISOString().slice(0, 10) }

export function listPayRates(db: Database.Database, storeUuid: string, staffId?: number | null) {
  const rows = db.prepare(`
    SELECT r.id, r.store_uuid AS storeUuid, r.staff_id AS staffId, r.evotor_employee_uuid AS evotorEmployeeUuid,
           r.hourly_rate_kop AS hourlyRateKop, r.effective_from AS effectiveFrom, r.effective_to AS effectiveTo,
           r.created_by AS createdBy, r.created_at AS createdAt, r.updated_at AS updatedAt,
           r.change_mode AS changeMode, r.reason,
           s.name AS employeeName
    FROM staff_pay_rates r LEFT JOIN staff_members s ON s.id=r.staff_id
    WHERE r.store_uuid=? ${staffId ? 'AND r.staff_id=?' : ''}
    ORDER BY r.staff_id, r.effective_from DESC
  `).all(...(staffId ? [storeUuid, staffId] : [storeUuid])) as Record<string, unknown>[]
  return rows
}

export function savePayRate(
  db: Database.Database,
  input: { storeUuid: string; staffId: number; hourlyRateKop: number; effectiveFrom: string; by: string },
) {
  if (!input.storeUuid) throw bad('storeUuid required', 400)
  if (!validDay(input.effectiveFrom)) throw bad('effectiveFrom must be YYYY-MM-DD', 400)
  if (!Number.isInteger(input.hourlyRateKop) || input.hourlyRateKop <= 0) throw bad('hourlyRateKop must be positive integer (kopecks)', 400)
  const s = db.prepare(`SELECT id, name, evotor_employee_uuid AS uuid, store_uuid AS storeUuid FROM staff_members WHERE id=?`).get(input.staffId) as { id: number; name: string; uuid: string | null; storeUuid: string | null } | undefined
  if (!s) throw bad('Staff not found', 404)
  if (s.storeUuid && s.storeUuid !== input.storeUuid) throw bad('Staff belongs to another store', 400)
  const locked = db.prepare(`SELECT period_key FROM timesheet_periods WHERE store_uuid=? AND status IN ('closed','posted') AND period_end>=? LIMIT 1`).get(input.storeUuid, input.effectiveFrom) as { period_key: string } | undefined
  if (locked) throw bad(`period_locked:${locked.period_key}`, 423)
  const now = Date.now()
  const existingSame = db.prepare(`SELECT id FROM staff_pay_rates WHERE store_uuid=? AND staff_id=? AND effective_from=?`).get(input.storeUuid, input.staffId, input.effectiveFrom) as { id: number } | undefined
  if (existingSame) {
    db.prepare(`UPDATE staff_pay_rates SET hourly_rate_kop=?, effective_to=NULL, updated_at=? WHERE id=?`).run(input.hourlyRateKop, now, existingSame.id)
    const row = db.prepare(`SELECT * FROM staff_pay_rates WHERE id=?`).get(existingSame.id)
    return { ok: true, rate: row }
  }
  const open = db.prepare(`SELECT id, effective_from AS effectiveFrom FROM staff_pay_rates WHERE store_uuid=? AND staff_id=? AND effective_to IS NULL ORDER BY effective_from DESC LIMIT 1`).get(input.storeUuid, input.staffId) as { id: number; effectiveFrom: string } | undefined
  const tx = db.transaction(() => {
    if (open && open.effectiveFrom < input.effectiveFrom) {
      db.prepare(`UPDATE staff_pay_rates SET effective_to=?, updated_at=? WHERE id=?`).run(addDays(input.effectiveFrom, -1), now, open.id)
    } else if (open && open.effectiveFrom > input.effectiveFrom) {
      throw bad('New rate starts before an existing open rate', 409)
    }
    const r = db.prepare(`
      INSERT INTO staff_pay_rates(store_uuid, staff_id, evotor_employee_uuid, hourly_rate_kop, effective_from, effective_to, created_by, created_at, updated_at)
      VALUES(?,?,?,?,?,NULL,?,?,?)
    `).run(input.storeUuid, input.staffId, s.uuid, input.hourlyRateKop, input.effectiveFrom, input.by, now, now)
    return Number(r.lastInsertRowid)
  })
  const id = tx()
  const rate = db.prepare(`SELECT * FROM staff_pay_rates WHERE id=?`).get(id)
  auditTimesheet(db, { storeUuid: input.storeUuid, entityType: 'rate', entityId: input.staffId, action: 'rate.set', after: rate, actor: input.by, at: now })
  return { ok: true, rate }
}

export function computePayroll(
  db: Database.Database,
  input: { storeUuid: string; month: string; period?: PayrollPeriod; now?: number },
) {
  const period = input.period ?? '1'
  if (!['1', '2', 'all'].includes(period)) throw bad('period must be 1, 2 or all', 400)
  if (!validMonth(input.month)) throw bad('month must be YYYY-MM', 400)
  const pb = periodBounds(input.month, period)
  const ts = buildTimesheet(db, { storeUuid: input.storeUuid, month: input.month, now: input.now })
  const inPeriod = (day: string) => day >= pb.start && day <= pb.end
  const rates = listPayRates(db, input.storeUuid) as Array<{ staffId: number; hourlyRateKop: number; effectiveFrom: string; effectiveTo: string | null }>
  const staffList = ts.employees
  const identityOf = (e: typeof staffList[number]) => e.evotorEmployeeUuid || `staff:${e.id}`
  const byIdentity = (uuid: string | null | undefined) => {
    if (!uuid) return undefined
    return staffList.find((e) => identityOf(e) === uuid)
  }
  const rows = staffList.map((e) => {
    const identity = identityOf(e)
    const staffRates = rates.filter((r) => Number(r.staffId) === e.id).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))
    const rateForDay = (day: string) => {
      const applicable = staffRates.filter((r) => r.effectiveFrom <= day && (!r.effectiveTo || r.effectiveTo >= day))
      return applicable.length ? applicable[applicable.length - 1].hourlyRateKop : null
    }
    const planDays = ts.planned.filter((p) => p.staffId === e.id && inPeriod(p.day))
    let plannedMinutes = 0
    for (const p of planDays) {
      if (p.status === 'work' || p.status === 'approved') {
        const a = parseHM(p.start), b = parseHM(p.end)
        if (a != null && b != null && b > a) plannedMinutes += b - a
      }
    }
    const rawRows = ts.rawActual.filter((a) => inPeriod(a.day) && a.employeeUuid === identity)
    const effRows = ts.actual.filter((a) => inPeriod(a.day) && a.employeeUuid === identity && a.payrollInclude !== false)
    const rawMinutes = rawRows.reduce((s, a) => s + (a.minutes || 0), 0)
    const effectiveMinutes = effRows.reduce((s, a) => s + (a.minutes || 0), 0)
    const daysMap = new Map<string, { day: string; plannedMinutes: number; rawMinutes: number; cashMinutes: number; effectiveMinutes: number; hourlyRateKop: number | null; amountKop: number | null; match: string; factSource: string; warnings: string[] }>()
    const dayKeys = new Set<string>([...planDays.map((p) => p.day), ...rawRows.map((a) => a.day), ...effRows.map((a) => a.day)])
    for (const day of [...dayKeys].sort()) {
      const pds = planDays.filter((p) => p.day === day)
      let pm = 0
      for (const p of pds) {
        if (p.status === 'work' || p.status === 'approved') {
          const a = parseHM(p.start), b = parseHM(p.end)
          if (a != null && b != null && b > a) pm += b - a
        }
      }
      const dayRaw = rawRows.filter((a) => a.day === day)
      const dayEff = effRows.filter((a) => a.day === day)
      const rm = dayRaw.reduce((s, a) => s + (a.minutes || 0), 0)
      const em = dayEff.reduce((s, a) => s + (a.minutes || 0), 0)
      const factSource = dayEff.length ? (dayEff.some((a) => a.sourceKind === 'plan' && a.overrideId == null) ? 'plan' : dayEff.some((a) => a.overrideId != null) ? 'plan_override' : dayEff.some((a) => a.sourceKind === 'manual_fact') ? 'manual_fact' : 'cash') : 'empty'
      const rate = rateForDay(day)
      const amount = rate != null ? Math.round(rate * em / 60) : null
      const rec = ts.reconciliation.find((r) => r.staffId === e.id && r.day === day)
      const warnings = [...(rec?.warnings ?? [])]
      if (em > 0 && rate == null) warnings.push('Ставка не задана')
      if (em > 1440) warnings.push('Больше 24 часов в день')
      daysMap.set(day, { day, plannedMinutes: pm, rawMinutes: rm, cashMinutes: rm, effectiveMinutes: em, hourlyRateKop: rate, amountKop: amount, match: rec?.match ?? 'no_plan', factSource, warnings })
    }
    const days = [...daysMap.values()]
    let amountKop: number | null = 0
    let amountComplete = true
    for (const d of days) {
      if (d.effectiveMinutes > 0 && d.amountKop == null) { amountComplete = false; break }
      amountKop = (amountKop ?? 0) + (d.amountKop ?? 0)
    }
    if (!amountComplete) amountKop = null
    if (!days.some((d) => d.effectiveMinutes > 0) && days.every((d) => d.amountKop != null)) amountKop = 0
    const warnings: string[] = []
    if (effectiveMinutes > 0 && days.some((d) => d.effectiveMinutes > 0 && d.hourlyRateKop == null)) warnings.push('Ставка не задана')
    if (days.some((d) => d.effectiveMinutes > 1440)) warnings.push('Больше 24 часов в день')
    if (days.some((d) => d.match === 'open_shift')) warnings.push('Есть открытая смена')
    const rateDays = days.filter((d) => d.effectiveMinutes > 0 && d.hourlyRateKop != null)
    const uniqueRates = [...new Set(rateDays.map((d) => d.hourlyRateKop!))]
    const segments: Array<{ from: string; to: string; hourlyRateKop: number }> = []
    for (const d of rateDays) {
      const last = segments[segments.length - 1]
      if (last && last.hourlyRateKop === d.hourlyRateKop && addDays(last.to, 1) === d.day) last.to = d.day
      else segments.push({ from: d.day, to: d.day, hourlyRateKop: d.hourlyRateKop! })
    }
    return {
      staffId: e.id, evotorEmployeeUuid: e.evotorEmployeeUuid, employeeName: e.name, role: e.role,
      plannedMinutes, rawActualMinutes: rawMinutes, overrideMinutes: effectiveMinutes - rawMinutes,
      effectiveMinutes, hourlyRateKop: uniqueRates.length === 1 ? uniqueRates[0] : null,
      rateSegments: segments, amountKop, days, warnings,
    }
  })
  const periodKeyNew = periodBoundsFor(input.month, periodKindFromPayroll(period)).key
  const statusRow = db.prepare(`SELECT status, closed_by AS approvedBy, closed_at AS approvedAt, updated_at AS updatedAt, revision FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(input.storeUuid, periodKeyNew) as { status: string; approvedBy: string | null; approvedAt: number | null; updatedAt: number; revision: number } | undefined
  const periodKeys = periodKeysForPayroll(input.month, period)
  const allDeductions = deductionsForPeriod(db, input.storeUuid, periodKeys)
  const rowsWithDeductions = rows.map((r) => {
    const deductions = allDeductions.filter((d) => d.staffId === r.staffId)
    const deductionsKop = deductions.reduce((s, d) => s + d.amountKop, 0)
    const grossAmountKop = r.amountKop
    const netAmountKop = grossAmountKop == null ? null : grossAmountKop - deductionsKop
    const dedCodes = deductionWarningsForAmount(deductions, grossAmountKop)
    const dedLabels = dedCodes.map((code) => {
      if (code === 'fine_legal_warning') return 'Взыскание типа «штраф»: проверьте основание по ТК РФ'
      if (code === 'fine_without_basis') return 'Штраф без документа-основания'
      if (code === 'deduction_without_basis') return 'Взыскание без документа-основания'
      if (code === 'deductions_exceed_20_percent') return 'Удержания больше 20% начисленной суммы'
      if (code === 'deductions_exceed_gross') return 'Удержания больше начисленной суммы'
      return code
    })
    const warnings = [...new Set([...r.warnings, ...dedLabels])]
    return { ...r, grossAmountKop, deductionsKop, netAmountKop, deductions, warnings }
  })
  if (period === 'all') {
    // В месячном итоге одно удержание может относиться к half1/half2; не считаем его дважды в сумме.
    // Список оставляем полным для прозрачности, суммы считаем по строкам (у каждого deduction один target key).
    // rowsWithDeductions уже содержит ровно один экземпляр каждого deduction.
  }
  const totalPlanned = rowsWithDeductions.reduce((s, r) => s + r.plannedMinutes, 0)
  const totalRaw = rowsWithDeductions.reduce((s, r) => s + r.rawActualMinutes, 0)
  const totalEffective = rowsWithDeductions.reduce((s, r) => s + r.effectiveMinutes, 0)
  const totalAmount = rowsWithDeductions.some((r) => r.amountKop == null) ? null : rowsWithDeductions.reduce((s, r) => s + (r.amountKop ?? 0), 0)
  const totalDeductions = rowsWithDeductions.reduce((s, r) => s + r.deductionsKop, 0)
  const totalNet = rowsWithDeductions.some((r) => r.netAmountKop == null) ? null : rowsWithDeductions.reduce((s, r) => s + (r.netAmountKop ?? 0), 0)
  return {
    storeUuid: input.storeUuid, month: input.month, period, periodKey: pb.key, periodStart: pb.start, periodEnd: pb.end,
    status: statusRow?.status ?? 'draft',
    revision: statusRow?.revision ?? 0,
    approvedBy: statusRow?.approvedBy ?? null, approvedAt: statusRow?.approvedAt ?? null,
    computedAt: input.now ?? Date.now(),
    rows: rowsWithDeductions,
    totals: {
      plannedMinutes: totalPlanned, rawActualMinutes: totalRaw, effectiveMinutes: totalEffective,
      amountKop: totalAmount, grossAmountKop: totalAmount, deductionsKop: totalDeductions, netAmountKop: totalNet,
    },
  }
}

export function getPayroll(db: Database.Database, input: { storeUuid: string; month: string; period?: PayrollPeriod; now?: number }) {
  const period = input.period ?? '1'
  const pb = periodBounds(input.month, period)
  const key = periodBoundsFor(input.month, periodKindFromPayroll(period)).key
  const statusRow = db.prepare(`SELECT status, revision, current_snapshot_id AS snapshotId FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(input.storeUuid, key) as { status: string; revision: number; snapshotId: number | null } | undefined
  if (statusRow && ['closed', 'posted'].includes(statusRow.status) && statusRow.snapshotId) {
    const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(statusRow.snapshotId) as { payload_json: string } | undefined
    if (snap) {
      try {
        const parsed = JSON.parse(snap.payload_json) as { payroll?: Record<string, unknown> }
        if (parsed.payroll) return { ...(parsed.payroll as ReturnType<typeof computePayroll>), status: statusRow.status, revision: statusRow.revision, fromSnapshot: true }
      } catch { /* пересчитаем */ }
    }
  }
  const computed = computePayroll(db, input)
  if (statusRow) return { ...computed, status: statusRow.status, revision: statusRow.revision }
  return computed
}

export function approvePayroll(db: Database.Database, input: { storeUuid: string; month: string; period: PayrollPeriod; by: string }) {
  const payload = computePayroll(db, input)
  const now = Date.now()
  const pb = periodBounds(input.month, input.period)
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO payroll_periods(store_uuid, period_key, period_start, period_end, status, approved_by, approved_at, updated_at)
      VALUES(?,?,?,?, 'approved', ?, ?, ?)
      ON CONFLICT(store_uuid, period_key) DO UPDATE SET
        period_start=excluded.period_start, period_end=excluded.period_end, status='approved',
        approved_by=excluded.approved_by, approved_at=excluded.approved_at, updated_at=excluded.updated_at
    `).run(input.storeUuid, pb.key, pb.start, pb.end, input.by, now, now)
    db.prepare(`INSERT INTO payroll_snapshots(store_uuid, period_key, payload_json, created_by, created_at) VALUES(?,?,?,?,?)`)
      .run(input.storeUuid, pb.key, JSON.stringify({ ...payload, status: 'approved', approvedBy: input.by, approvedAt: now }), input.by, now)
  })
  tx()
  return getPayroll(db, input)
}

export function reopenPayroll(db: Database.Database, input: { storeUuid: string; month: string; period: PayrollPeriod; by: string }) {
  const pb = periodBounds(input.month, input.period)
  db.prepare(`UPDATE payroll_periods SET status='draft', approved_by=NULL, approved_at=NULL, updated_at=? WHERE store_uuid=? AND period_key=?`)
    .run(Date.now(), input.storeUuid, pb.key)
  return computePayroll(db, input)
}

export function payRateDay(db: Database.Database, storeUuid: string, staffId: number, day: string): number | null {
  const r = db.prepare(`SELECT hourly_rate_kop AS r FROM staff_pay_rates WHERE store_uuid=? AND staff_id=? AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY effective_from DESC LIMIT 1`).get(storeUuid, staffId, day, day) as { r: number } | undefined
  return r ? Number(r.r) : null
}

export { isoDay, diffDays }
