import { describe, expect, it } from 'vitest'
import { filterAndSortPayrollRows, periodKeyOf, periodLabel, type PayrollRow } from './TimesheetPayrollTab'

const row = (staffId: number, employeeName: string, effectiveMinutes: number, grossAmountKop: number | null, warnings: string[] = []): PayrollRow => ({
  staffId, employeeName, role: 'Бариста', plannedMinutes: effectiveMinutes, rawActualMinutes: effectiveMinutes, overrideMinutes: 0,
  effectiveMinutes, hourlyRateKop: grossAmountKop == null ? null : 30000, amountKop: grossAmountKop,
  grossAmountKop, deductionsKop: 0, netAmountKop: grossAmountKop, warnings,
})

describe('payroll tab helpers', () => {
  it('maps periods to keys and labels', () => {
    expect(periodKeyOf('2026-12', '1')).toBe('2026-12-1')
    expect(periodKeyOf('2026-12', '2')).toBe('2026-12-2')
    expect(periodKeyOf('2026-12', 'all')).toBe('2026-12')
    expect(periodLabel('2026-12', '1')).toBe('1–15 декабря 2026')
    expect(periodLabel('2026-12', '2')).toBe('16–конец декабря 2026')
    expect(periodLabel('2026-12', 'all')).toBe('декабря 2026')
  })

  it('filters by amount and warnings, searches and sorts', () => {
    const rows = [
      row(1, 'Иван', 480, 240000),
      row(2, 'Владислав', 0, null, ['Ставка не задана']),
      row(3, 'Дарья', 240, 120000, ['Больше 24 часов в день']),
    ]
    expect(filterAndSortPayrollRows(rows, '', 'amount', 'name').map((r) => r.staffId)).toEqual([3, 1])
    expect(filterAndSortPayrollRows(rows, '', 'warn', 'name').map((r) => r.staffId)).toEqual([2, 3])
    expect(filterAndSortPayrollRows(rows, 'иван', 'all', 'name').map((r) => r.staffId)).toEqual([1])
    expect(filterAndSortPayrollRows(rows, '', 'all', 'gross').map((r) => r.staffId)).toEqual([1, 3, 2])
  })
})
