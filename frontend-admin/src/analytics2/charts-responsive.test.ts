import { describe, expect, it } from 'vitest'
import { hBarOption, hourlyOption, menuMatrixOption, staffingOption } from './charts'
import type { HourlyResp, MenuMatrixResp, StaffingResp } from './types'

const meta = { asOf: 0, timezone: 'Europe/Moscow', dayStartHour: 0, range: { from: '2026-12-15', to: '2026-12-15', fromMs: 0, toMs: 1, days: 1 }, compare: { mode: 'same_weekday_avg4', windows: [{ from: '2026-12-08', to: '2026-12-08' }] }, grain: 'hour' as const, coverage: { receipts: 1, sourceDocs: 1, coveragePct: 100 }, definitions: {} }

describe('responsive analytics charts', () => {
  it('hourlyOption подсвечивает пик/простой и сохраняет comparison series', () => {
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, value: h === 9 ? 100 : 0, open: h >= 8 && h <= 20, revenueKop: h === 9 ? 10000 : 0, checks: h === 9 ? 2 : 0, cups: 0, avgCheckKop: 0 }))
    const h: HourlyResp = { meta, metric: 'revenue', hours, compareHours: hours, peakHours: [9], idleHours: [15], openHours: [8, 9, 10, 15, 20], closedHours: [0, 1], openHoursSource: 'store', coverageDays: 12, coverageReceipts: 2, staffing: null }
    const o = hourlyOption(h, { mobile: true }) as any
    expect(o.series[0].data[9].itemStyle.color).not.toBe(o.series[0].data[15].itemStyle.color)
    expect(o.series).toHaveLength(2)
    expect(o.xAxis.axisLabel.interval).toBe(3)
  })
  it('hourlyOption работает без meta (live.hourly)', () => {
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, value: 0, open: true, revenueKop: 0, checks: 0, cups: 0, avgCheckKop: 0 }))
    const h = { metric: 'revenue' as const, hours, compareHours: null, peakHours: [], idleHours: [], openHours: [], closedHours: [], openHoursSource: 'store', coverageDays: 1, coverageReceipts: 0, staffing: null }
    expect(() => hourlyOption(h as never, { mobile: true })).not.toThrow()
  })
  it('hBarOption на телефоне ограничивает топ-5', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ name: `N${i}`, value: (i + 1) * 100 }))
    expect((hBarOption(rows, { mobile: true }) as any).yAxis.data).toHaveLength(5)
  })
  it('menuMatrixOption содержит пороги и квадранты', () => {
    const m: MenuMatrixResp = { meta, thresholds: { qtyMedian: 10, marginMedian: 40 }, rows: [{ key: 'a', name: 'Латте', category: 'Кофе', qty: 20, revenueKop: 10000, costKop: 4000, profitKop: 6000, marginPct: 60, share: 50, quadrant: 'star' }], rowsWithoutCost: [] }
    const o = menuMatrixOption(m, true) as any
    expect(o.series[0].markLine.data).toHaveLength(2)
    expect(o.series[0].data[0][3]).toBe('star')
  })
  it('staffingOption строит график и рекомендацию', () => {
    const s: StaffingResp = { meta, capacityPerHour: 10, minStaffOpen: 1, coverageDays: 14, scheduleAvailable: true, openHoursSource: 'store', warnings: [], hours: [{ hour: 9, checks: 18, revenueKop: 50000, scheduled: 1, recommended: 2, gap: 1 }] }
    const o = staffingOption(s) as any
    expect(o.series[1].name).toBe('Рекомендуется')
    expect(o.series[0].data[0]).toBe(1)
  })
})
