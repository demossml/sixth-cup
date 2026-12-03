import { describe, expect, it } from 'vitest'
import { checkedCount, isGroupChecked, parseVisibleGroups, toggleGroup } from './visibleGroups'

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
