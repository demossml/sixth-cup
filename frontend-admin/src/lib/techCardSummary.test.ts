import { describe, expect, it } from 'vitest'
import { formatPct, formatRub, techCardBadge, techCardConflictProducts, techCardsByProduct } from './techCardSummary'

const published = (over: Partial<Parameters<typeof techCardBadge>[0]> = {}) => ({
  id: 1,
  name: 'Латте',
  productId: 10,
  version: { id: 5, validFrom: '2026-11-01' },
  foodCostPct: 24.3,
  marginRub: 137.4,
  costPerUnitRub: 82.6,
  retailRub: 220,
  ...over,
})

describe('P05: бейдж «техкарта / фудкост / маржа»', () => {
  it('карты нет — нейтральное «—», без ошибки', () => {
    const b = techCardBadge(null)
    expect(b.label).toBe('—')
    expect(b.hasCard).toBe(false)
    expect(b.tone).toBe('neutral')
  })

  it('опубликованная карта: фудкост и маржа из полей сервера', () => {
    const b = techCardBadge(published())
    expect(b.label).toBe('фудкост 24,3\u00A0% · маржа 137\u00A0₽')
    expect(b.tone).toBe('ok')
    expect(b.hasCard).toBe(true)
  })

  it('черновик без опубликованной версии помечается отдельно', () => {
    const b = techCardBadge(published({ version: null }))
    expect(b.label).toBe('черновик')
    expect(b.tone).toBe('warn')
    expect(b.hasCard).toBe(true)
  })

  it('опубликованная карта без цены закупки — «нет цены», а не 0 %', () => {
    const b = techCardBadge(published({ foodCostPct: null, marginRub: null }))
    expect(b.label).toBe('нет цены')
    expect(b.tone).toBe('warn')
  })

  it('высокий фудкост даёт предупреждающий тон', () => {
    const b = techCardBadge(published({ foodCostPct: 48 }))
    expect(b.tone).toBe('warn')
    expect(b.label).toContain('48')
  })

  it('нечисловые значения сервера трактуются как «нет цены», без падения', () => {
    expect(techCardBadge(published({ foodCostPct: Number.NaN })).label).toBe('нет цены')
  })
})

describe('P05: связь карт с товарами', () => {
  it('товары без productId игнорируются', () => {
    const m = techCardsByProduct([
      { id: 1, name: 'Заготовка', productId: null },
      { id: 2, name: 'Латте', productId: 10 },
    ])
    expect([...m.keys()]).toEqual([10])
  })

  it('несколько карт на товар: побеждает опубликованная', () => {
    const draft = { id: 1, name: 'Латте (новый)', productId: 10, version: null, foodCostPct: null }
    const live = published()
    expect(techCardsByProduct([draft, live]).get(10)!.id).toBe(live.id)
    expect(techCardsByProduct([live, draft]).get(10)!.id).toBe(live.id)
  })

  it('пустой/отсутствующий список — пустая карта, не ошибка', () => {
    expect(techCardsByProduct(undefined).size).toBe(0)
    expect(techCardsByProduct([]).size).toBe(0)
  })
})

describe('P05: форматы', () => {
  it('процент и рубли в русской локали', () => {
    expect(formatPct(24.34)).toBe('24,3\u00A0%')
    expect(formatPct(25)).toBe('25\u00A0%')
    expect(formatRub(137.4)).toBe('137\u00A0₽')
    expect(formatRub(1250)).toMatch(/1\s?250\u00A0₽/)
  })
})

describe('tech card status helpers', () => {
  it('draft with a version row is still shown as draft', () => {
    const b = techCardBadge({
      id: 1, name: 'Латте', status: 'draft', productId: 10,
      version: { id: 1, validFrom: '2026-12-17' },
      foodCostPct: 20, marginRub: 150,
    })
    expect(b.status).toBe('draft')
    expect(b.label).toBe('черновик')
  })

  it('detects two active cards for one product', () => {
    const set = techCardConflictProducts([
      { id: 1, name: 'A', status: 'active', productId: 10, version: { id: 1, validFrom: '2026-12-17' } },
      { id: 2, name: 'B', status: 'active', productId: 10, version: { id: 2, validFrom: '2026-12-17' } },
      { id: 3, name: 'C', status: 'draft', productId: 10, version: { id: 3, validFrom: '2026-12-17' } },
    ])
    expect(set.has(10)).toBe(true)
  })
})
