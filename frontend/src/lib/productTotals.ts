/**
 * Пересчёт карточки товара Drinkit: цена и БЖУ умножаются на количество.
 * Чистые функции — их же проверяют unit-тесты.
 */
export type NutritionSource = {
  calories: number | null
  proteinG: number | null
  fatG: number | null
  carbsG: number | null
  caffeineMg?: number | null
}

export type NutritionValues = {
  calories: number | null
  proteinG: number | null
  fatG: number | null
  carbsG: number | null
  caffeineMg: number | null
}

const scale = (value: number | null | undefined, quantity: number): number | null => {
  if (value == null || !Number.isFinite(Number(value))) return null
  return Number(value) * Math.max(1, Math.floor(quantity))
}

/** БЖУ и кофеин на `quantity` порций. null остаётся null — «нет данных» не превращается в 0. */
export function scaleNutrition(src: NutritionSource, quantity: number): NutritionValues {
  return {
    calories: scale(src.calories, quantity),
    proteinG: scale(src.proteinG, quantity),
    fatG: scale(src.fatG, quantity),
    carbsG: scale(src.carbsG, quantity),
    caffeineMg: scale(src.caffeineMg, quantity),
  }
}

export type NutritionRow = {
  key: keyof NutritionValues
  label: string
  value: number
  unit: 'мг' | 'ккал' | 'г'
  digits: number
}

/** Строки БЖУ в порядке Drinkit: кофеин · ккал · белки · жиры · углеводы. */
export function nutritionRows(values: NutritionValues): NutritionRow[] {
  const rows: Array<NutritionRow | null> = [
    values.caffeineMg != null ? { key: 'caffeineMg', label: 'кофеин', value: values.caffeineMg, unit: 'мг', digits: 0 } : null,
    values.calories != null ? { key: 'calories', label: 'ккал', value: values.calories, unit: 'ккал', digits: 0 } : null,
    values.proteinG != null ? { key: 'proteinG', label: 'белки', value: values.proteinG, unit: 'г', digits: 1 } : null,
    values.fatG != null ? { key: 'fatG', label: 'жиры', value: values.fatG, unit: 'г', digits: 1 } : null,
    values.carbsG != null ? { key: 'carbsG', label: 'углеводы', value: values.carbsG, unit: 'г', digits: 1 } : null,
  ]
  return rows.filter((r): r is NutritionRow => r != null)
}

/** «258 мг», «9,4 г», «384 ккал». */
export function formatNutritionValue(value: number, digits: number, unit: string): string {
  const n = digits === 0 ? String(Math.round(value)) : value.toLocaleString('ru-RU', { maximumFractionDigits: digits })
  return `${n}\u00A0${unit}`
}
