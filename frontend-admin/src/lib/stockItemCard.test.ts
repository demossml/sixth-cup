import { describe, expect, it } from 'vitest'
import {
  manualNormWarning,
  normSourceBadge,
  movementKindLabel,
  movementSign,
  movementSummary,
  sortedBatches,
  storeBalance,
  usagePerUnit,
} from './stockItemCard'
import type { StockMovementRow, StockUsageRow } from './stockItemCard'

const mv = (qty: number, kind = 'sale_out'): StockMovementRow => ({
  id: 1, at: 1000, qty, kind, docType: 'evotor_sell', docId: 'd', note: null, storeUuid: 's',
})

describe('P07: движения позиции', () => {
  it('человеческие названия типов, неизвестный тип не теряется', () => {
    expect(movementKindLabel('purchase_in')).toBe('Приход')
    expect(movementKindLabel('sale_out')).toBe('Продажа')
    expect(movementKindLabel('write_off')).toBe('Списание')
    expect(movementKindLabel('strange_kind')).toBe('strange_kind')
  })

  it('знак движения и итог входа/выхода', () => {
    expect(movementSign(2)).toBe('+')
    expect(movementSign(-0.4)).toBe('−')
    expect(movementSign(0)).toBe('')
    const s = movementSummary([mv(10, 'purchase_in'), mv(-0.4), mv(-1.2, 'write_off')])
    expect(s.count).toBe(3)
    expect(s.inQty).toBe(10)
    expect(s.outQty).toBeCloseTo(1.6, 6)
  })

  it('пустой список — нулевой итог, не падает', () => {
    expect(movementSummary([])).toEqual({ count: 0, inQty: 0, outQty: 0 })
  })
})

describe('P07: остатки и партии', () => {
  it('остаток по точке: неизвестная точка — null (UI покажет «—»)', () => {
    const item = { id: 1, name: 'Молоко', unit: 'l', total: 5, byStore: { a: 5 } }
    expect(storeBalance(item, 'a')).toBe(5)
    expect(storeBalance(item, 'b')).toBeNull()
    expect(storeBalance(null, 'a')).toBeNull()
  })

  it('партии: только с остатком, по сроку, без срока — в конце', () => {
    const item = {
      id: 1, name: 'Молоко', unit: 'l', total: 10,
      batches: [
        { id: 3, lotCode: null, qtyLeft: 2, unitCostKop: 9000, expiresAt: null, storeUuid: 'a' },
        { id: 1, lotCode: 'L1', qtyLeft: 3, unitCostKop: 9000, expiresAt: 2000, storeUuid: 'a' },
        { id: 2, lotCode: null, qtyLeft: 0, unitCostKop: 9000, expiresAt: 1000, storeUuid: 'a' },
      ],
    }
    expect(sortedBatches(item).map((b) => b.id)).toEqual([1, 3])
    expect(sortedBatches(null)).toEqual([])
  })
})

describe('P07: где используется', () => {
  it('количество на единицу карты', () => {
    const row: StockUsageRow = {
      cardId: 1, cardName: 'Латте', cardKind: 'dish', productId: 10, productName: 'Латте',
      qtyBrutto: 0.6, outputQty: 3, outputUnit: 'pcs',
    }
    expect(usagePerUnit(row)).toBe('0,2')
  })

  it('нулевой выход не делит на ноль', () => {
    const row: StockUsageRow = {
      cardId: 1, cardName: 'X', cardKind: 'dish', productId: null, productName: null,
      qtyBrutto: 0.5, outputQty: 0, outputUnit: null,
    }
    expect(usagePerUnit(row)).toBe('0,5')
  })
})

describe('P10: источник нормы', () => {
  it('бейдж «из техкарты» с именем карты', () => {
    const b = normSourceBadge('techcard', 'Латте')
    expect(b.label).toBe('из техкарты')
    expect(b.tone).toBe('brand')
    expect(b.title).toContain('Латте')
  })

  it('ручная норма предупреждает о перезаписи, если есть карта', () => {
    const b = normSourceBadge('manual', 'Латте')
    expect(b.label).toBe('ручная')
    expect(b.title).toContain('перезаписана')
  })

  it('неизвестный источник — нейтрально, без ошибки', () => {
    expect(normSourceBadge(null).label).toBe('источник неизвестен')
    expect(normSourceBadge(null).tone).toBe('neutral')
  })

  it('предупреждение только при наличии техкарты', () => {
    expect(manualNormWarning('Латте')).toContain('перезаписана')
    expect(manualNormWarning(null)).toBeNull()
    expect(manualNormWarning('   ')).toBeNull()
  })
})
