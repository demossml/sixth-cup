import { describe, expect, it } from 'vitest'
import { formatNutritionValue, nutritionRows, scaleNutrition } from './productTotals'

const cappuccino = {
  calories: 192,
  proteinG: 9.4,
  fatG: 9.9,
  carbsG: 14.8,
  caffeineMg: 258,
}

describe('scaleNutrition', () => {
  it('две порции удваивают ценность и кофеин', () => {
    const two = scaleNutrition(cappuccino, 2)
    expect(two).toEqual({
      calories: 384,
      proteinG: 18.8,
      fatG: 19.8,
      carbsG: 29.6,
      caffeineMg: 516,
    })
  })

  it('null не превращается в ноль', () => {
    const empty = scaleNutrition({ calories: null, proteinG: null, fatG: null, carbsG: null, caffeineMg: null }, 3)
    expect(Object.values(empty).every((v) => v === null)).toBe(true)
  })

  it('количество меньше единицы считаем как одну порцию', () => {
    expect(scaleNutrition(cappuccino, 0).calories).toBe(192)
  })
})

describe('nutritionRows', () => {
  it('порядок как в Drinkit: кофеин, ккал, белки, жиры, углеводы', () => {
    const rows = nutritionRows(scaleNutrition(cappuccino, 1))
    expect(rows.map((r) => r.label)).toEqual(['кофеин', 'ккал', 'белки', 'жиры', 'углеводы'])
  })

  it('формат: целые без дробей, граммы с одним знаком', () => {
    expect(formatNutritionValue(516, 0, 'мг')).toBe('516\u00A0мг')
    expect(formatNutritionValue(18.8, 1, 'г')).toBe('18,8\u00A0г')
  })
})
