import { describe, expect, it } from 'vitest'
import { alertRoute, goalProgressText, hourlyCsv, todayLabel } from '../pages/todayHelpers'
import { legacyQuery } from './LegacyAnalyticsRedirect'
import { paymentMixOption, productCompareOption } from './charts'

describe('gap fixes: Today helpers and redirects', () => {
  it('todayLabel uses store timezone, not browser timezone', () => {
    const meta = { timezone: 'Europe/Kaliningrad', asOf: Date.parse('2026-12-15T23:30:00Z') }
    expect(todayLabel(meta)).toContain('16')
  })
  it('goalProgressText shows no goal / progress / overfulfilment', () => {
    expect(goalProgressText(null, 1000)).toBe('цель не задана')
    expect(goalProgressText({ dayRevenueKop: 100000, progressPct: 50 }, 50000)).toContain('50%')
    expect(goalProgressText({ dayRevenueKop: 100000, progressPct: 120 }, 120000)).toContain('перевыполнено')
  })
  it('alertRoute sends stock/cash/queue to working screens', () => {
    expect(alertRoute({ code: 'payout_no_receiver', tab: 'cash' }, 'S')).toContain('tab=cash')
    expect(alertRoute({ code: 'low_stock', tab: 'stock' }, 'S')).toBe('/stock')
    expect(alertRoute({ code: 'queue_overdue', tab: 'overview' }, '')).toBe('/preorders')
  })
  it('legacyQuery preserves filters and maps tab aliases', () => {
    expect(legacyQuery('?preset=today&stores=A&tab=pulse', '')).toBe('preset=today&stores=A&tab=overview')
  })
  it('hourlyCsv builds headers and rows', () => {
    const c = hourlyCsv('2026-12-15', [{ hour: 9, revenueKop: 12000, checks: 2, cups: 2, avgCheckKop: 6000 }], [{ hour: 9, revenueKop: 10000 }])
    expect(c.filename).toContain('2026-12-15')
    expect(c.rows[0][0]).toBe('09:00')
    expect(c.headers).toContain('Сравнение ₽')
  })
  it('paymentMix/productCompare option builders return series', () => {
    const p = paymentMixOption([{ day: '2026-12-15', cashSalesKop: 100, cardSalesKop: 200, otherSalesKop: 0, unknownSalesKop: 0, cashRefundsKop: 0, cardRefundsKop: 0, cashIncomeKop: 0, cashOutcomeKop: 0 }], true) as any
    expect(p.series.length).toBe(4)
    const c = productCompareOption([{ key: 'a', name: 'Латте', hours: [{ hour: 9, value: 2 }] }], { metric: 'qty', mobile: true }) as any
    expect(c.series[0].name).toBe('Латте')
  })
})
