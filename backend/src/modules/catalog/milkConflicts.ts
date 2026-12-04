/**
 * Конфликт «молоко двумя путями»: у карточки назначена схема молока, и одновременно отмечена
 * группа каталога, в которой лежат те же товары-молоко.
 *
 * Проверка опирается только на данные: товары вариантов схемы (`milk_scheme_variants.product_id`)
 * и их категории. Никаких имён групп и id не хардкодится.
 */
import type Database from 'better-sqlite3'

/** Категории, в которых лежат товары активных вариантов этой схемы. */
export function milkSchemeCategoryIds(db: Database.Database, schemeId: number | null): Set<number> {
  const out = new Set<number>()
  if (schemeId == null) return out
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT p.category_id AS categoryId
           FROM milk_scheme_variants v
           JOIN products p ON p.id = v.product_id
          WHERE v.scheme_id = ? AND v.active = 1 AND p.category_id IS NOT NULL`,
      )
      .all(schemeId) as { categoryId: number }[]
    for (const r of rows) out.add(Number(r.categoryId))
  } catch {
    /* старой БД без схем молока — конфликтов нет */
  }
  return out
}

/**
 * Конфликтующие категории карточки: пересечение её галок с категориями молока схемы.
 * `schemeId` — схема карточки, `categoryIds` — текущие галки.
 */
export function conflictingMilkCategories(
  db: Database.Database,
  schemeId: number | null,
  categoryIds: number[],
): number[] {
  const milkCats = milkSchemeCategoryIds(db, schemeId)
  if (!milkCats.size) return []
  return [...new Set(categoryIds.map(Number))].filter((id) => milkCats.has(id))
}

/** Имена конфликтующих групп — для текста ошибки/предупреждения. */
export function categoryNames(db: Database.Database, ids: number[]): string[] {
  if (!ids.length) return []
  const rows = db
    .prepare(`SELECT name FROM categories WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY sort_order, id`)
    .all(...ids) as { name: string }[]
  return rows.map((r) => String(r.name))
}
