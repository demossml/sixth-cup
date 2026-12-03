import { describe, expect, it } from 'vitest'
import { buildGroupChoices, checkedCount, collectSchemeGroupKeys, isGroupChecked, parseVisibleGroups, toggleGroup } from './visibleGroups'

const ALL = ['milk', 'syrup', 'sprinkle']

describe('галки групп опций', () => {
  it('null (не настроено) — отмечены все группы', () => {
    expect(parseVisibleGroups(null)).toBeNull()
    expect(parseVisibleGroups('')).toBeNull()
    expect(isGroupChecked(null, 'syrup')).toBe(true)
    expect(checkedCount(null, ALL)).toBe(3)
  })

  it('JSON из БД разбирается, битое значение = «не настроено»', () => {
    expect(parseVisibleGroups('["milk","syrup"]')).toEqual(['milk', 'syrup'])
    expect(parseVisibleGroups(['sprinkle'])).toEqual(['sprinkle'])
    expect(parseVisibleGroups('{oops')).toBeNull()
  })

  it('снятие галки превращает «все» в явный список', () => {
    expect(toggleGroup(null, 'milk', ALL)).toEqual(['syrup', 'sprinkle'])
    expect(toggleGroup(['syrup'], 'sprinkle', ALL)).toEqual(['syrup', 'sprinkle'])
    expect(toggleGroup(['syrup', 'sprinkle'], 'sprinkle', ALL)).toEqual(['syrup'])
  })

  it('возврат всех галок снова даёт null и порядок ключей стабилен', () => {
    expect(toggleGroup(['syrup', 'sprinkle'], 'milk', ALL)).toBeNull()
    expect(toggleGroup(null, 'syrup', ALL)).toEqual(['milk', 'sprinkle'])
  })
})

describe('список галок = справочник addon_groups', () => {
  it('показывает только реальные группы владельца + отдельное молоко', () => {
    const choices = buildGroupChoices([
      { key: 'penka', label: 'Пенки', active: true },
      { key: 'syrup', label: 'Сиропы', active: false },
    ])
    expect(choices.map((c) => c.key)).toEqual(['milk', 'penka', 'syrup'])
    expect(choices[0]).toMatchObject({ kind: 'milk', label: 'Молоко (схема молока)' })
    expect(choices[2]).toMatchObject({ kind: 'addon', active: false })
  })

  it('пустой справочник не выдумывает группы (fallback запрещён)', () => {
    expect(buildGroupChoices([]).map((c) => c.key)).toEqual(['milk'])
    expect(buildGroupChoices(null).map((c) => c.key)).toEqual(['milk'])
    // без молока — пусто, никаких syrup/sprinkle из констант
    expect(buildGroupChoices([], { includeMilk: false })).toEqual([])
  })

  it('дубли ключей и пустые строки отбрасываются', () => {
    const choices = buildGroupChoices([
      { key: 'milk', label: 'Псевдо-молоко', active: true },
      { key: 'syrup', label: 'Сиропы', active: true },
      { key: 'syrup', label: 'Сиропы 2', active: true },
      { key: '', label: 'Пусто', active: true },
    ])
    expect(choices.map((c) => c.key)).toEqual(['milk', 'syrup'])
    expect(choices[0].label).toBe('Молоко (схема молока)')
  })
})

describe('галки только по группам схемы товара', () => {
  const dict = [
    { key: 'sprinkle', label: 'Посыпки', active: true },
    { key: 'foam', label: 'Пенки и муссы', active: true },
    { key: 'protein_milk', label: 'Молоко протеиновое', active: true },
    { key: 'butter', label: 'Масло', active: true },
    { key: 'syrup', label: 'Сиропы', active: true },
    { key: 'sugar', label: 'Сахар', active: true },
    { key: 'extra', label: 'Добавки', active: true },
  ]

  it('берёт ключи из канона схемы и игнорирует легаси-молоко', () => {
    expect([...collectSchemeGroupKeys({ options: [
      { groupKey: 'sprinkle' },
      { groupKey: 'foam' },
      { groupKey: null },
      { groupKey: 'milk' },
    ] })]).toEqual(['sprinkle', 'foam'])
    // легаси-схема (items), если канона нет
    expect([...collectSchemeGroupKeys({ options: [], items: [{ groupKey: 'syrup' }] })]).toEqual(['syrup'])
    expect([...collectSchemeGroupKeys(null)]).toEqual([])
  })

  it('в карточке остаются только группы схемы (Молоко + Пенки), а не весь справочник', () => {
    const only = new Set(['foam'])
    const choices = buildGroupChoices(dict, { includeMilk: true, onlyKeys: only })
    expect(choices.map((c) => c.key)).toEqual(['milk', 'foam'])
  })

  it('без схемы — только молоко, никаких групп из справочника', () => {
    expect(buildGroupChoices(dict, { includeMilk: true, onlyKeys: new Set() }).map((c) => c.key)).toEqual(['milk'])
    expect(buildGroupChoices(dict, { includeMilk: false, onlyKeys: new Set() })).toEqual([])
  })
})
