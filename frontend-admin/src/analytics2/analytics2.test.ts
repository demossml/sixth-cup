import { describe, expect, it } from 'vitest'
import { axisLabel, hBarOption, heatmapOption, revenueOption, withGoalLine } from './charts'
import { DEFAULT_FILTERS, filtersFromSearch, filtersToQuery } from './types'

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

describe('analytics2: A-серия', () => {
  it('filtersFromSearch восстанавливает фильтры из ссылки и не падает на мусоре', () => {
    const f = filtersFromSearch('preset=custom&from=2026-03-01&to=2026-03-05&stores=A,B')
    expect(f.preset).toBe('custom')
    expect(f.from).toBe('2026-03-01')
    expect(f.stores).toEqual(['A', 'B'])
    const bad = filtersFromSearch('compare=nonsense')
    expect(bad.compare).toBe('none')
    expect(bad.preset).toBe('7d')
  })
  it('hBarOption: деньги в рублях, читаемые подписи', () => {
    const o = hBarOption([{ name: 'Латте', value: 58000 }], { money: true, label: 'Прибыль' }) as any
    expect(o.series[0].data).toEqual([580])
    expect(o.yAxis.data).toEqual(['Латте'])
  })
})

describe('analytics2: цель дня', () => {
  it('withGoalLine добавляет пунктирную серию и расширяет ось под цель', () => {
    const base = revenueOption({ meta: {} as never, grain: 'day', points: [{ t: '2026-03-11', revenue: 250000, checks: 1 }], compare: null }) as any
    const o = withGoalLine(base, 5000, [{ revenue: 250000 }]) as any
    const goal = o.series.find((s: any) => s.name === 'Цель дня')
    expect(goal.data).toEqual([5000])
    expect(goal.lineStyle.type).toBe('dashed')
    expect(o.yAxis.max).toBeGreaterThanOrEqual(5000)
    expect(o.legend.data).toContain('Цель дня')
  })
  it('без цели ничего не меняет', () => {
    const base = revenueOption({ meta: {} as never, grain: 'day', points: [{ t: '2026-03-11', revenue: 100, checks: 1 }], compare: null }) as any
    expect(withGoalLine(base, 0, [{ revenue: 100 }])).toBe(base)
  })
})
