import { describe, expect, it } from 'vitest'
import { sellerMedian, sellerRankOption, type SellerRow } from './sellerCharts'

const row = (sellerKey: string, dessertQty: number): SellerRow => ({
  sellerKey,
  sellerName: sellerKey,
  salesCount: 1,
  shiftsCount: 1,
  itemsQtyPerShift: 0,
  positionsPerShift: 0,
  salesCountPerShift: 0,
  dessertQtyPerShift: dessertQty,
  newCardsPerShift: 0,
  sellRevenuePerShiftRub: 0,
  sellRevenueKop: 0,
  sellRevenueRub: 0,
  avgCheckRub: 0,
  itemsQty: 0,
  positionsCount: 0,
  itemsPerCheck: 0,
  dessertQty,
  dessertPositionsCount: 0,
  dessertAttachPct: 0,
  dessertQtySharePct: 0,
  cardSalesCount: 0,
  cardSalesSharePct: 0,
  newCardsCount: 0,
  newCardsAttributedCount: 0,
  newCardsUnattributedCount: 0,
  newCardsPer100Checks: 0,
  refundRatePct: 0,
})

describe('seller chart stats', () => {
  it('computes median excluding unattributed row', () => {
    expect(sellerMedian([row('a', 8), row('b', 10), row('unknown', 99)], 'dessertQty')).toBe(9)
    expect(sellerMedian([row('a', 8), row('b', 10), row('c', 20)], 'dessertQty')).toBe(10)
  })

  it('adds average and median marker lines to rank chart', () => {
    type Mark = { xAxis: number; label?: { formatter?: string } }
    const opt = sellerRankOption([row('a', 8), row('b', 10), row('c', 20)], 'dessertQty') as { series: Array<{ markLine?: { data: Mark[] } }> }
    const marks = opt.series[0].markLine?.data ?? []
    expect(marks).toHaveLength(2)
    expect(marks.map((m) => m.xAxis)).toEqual([12.67, 10])
    expect(String(marks[0].label?.formatter)).toContain('ср.')
    expect(String(marks[1].label?.formatter)).toContain('мед.')
  })
})
