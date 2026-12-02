import { describe, expect, it } from 'vitest'
import { axisLabel, heatmapOption, revenueOption } from './charts'
import { DEFAULT_FILTERS, filtersToQuery } from './types'

describe('analytics2', () => {
  it('filtersToQuery: пресет, сравнение, точка', () => {
    expect(filtersToQuery({ ...DEFAULT_FILTERS, stores: ['A'] })).toBe('preset=7d&compare=prev_period&stores=A')
    expect(filtersToQuery({ ...DEFAULT_FILTERS, preset: 'custom', from: '2026-03-01', to: '2026-03-05', compare: 'none' })).toBe('preset=custom&from=2026-03-01&to=2026-03-05')
  })
  it('axisLabel по гранулярности', () => {
    expect(axisLabel('2026-03-11 09', 'hour')).toBe('09:00')
    expect(axisLabel('2026-03-11', 'day')).toBe('11.03')
  })
  it('revenueOption: копейки → рубли, линия сравнения', () => {
    const o = revenueOption({ meta: {} as never, grain: 'day', points: [{ t: '2026-03-11', revenue: 12345, checks: 1 }], compare: [{ t: '2026-03-11', revenue: 100, checks: 1 }] }) as any
    expect(o.series[0].data).toEqual([123.45])
    expect(o.series).toHaveLength(2)
  })
  it('heatmapOption: ячейки [час, день, значение]', () => {
    const o = heatmapOption({ meta: {} as never, cells: [{ d: 2, h: 9, revenue: 5000, checks: 3 }] }) as any
    expect(o.series[0].data).toEqual([[9, 2, 50]])
  })
})
