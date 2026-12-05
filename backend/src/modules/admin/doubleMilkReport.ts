/**
 * Отчёт «две дороги у одного молока» (фаза 7, только чтение).
 *
 * Карточка одновременно имеет схему молока и зафиксированное решение по молочной группе.
 * Пока `MILK_GROUP_PATH=off` это безвредно, но при включении флага начнётся расхождение.
 */
import type Database from 'better-sqlite3'

export type DoubleMilkRow = {
  productId: number
  name: string
  milkSchemeId: number
  groups: { categoryId: number; name: string; basePricing: string }[]
}

export function doubleMilkReport(db: Database.Database): { total: number; rows: DoubleMilkRow[] } {
  let rows: DoubleMilkRow[] = []
  try {
    rows = (
      db
        .prepare(
          `SELECT p.id AS productId, p.name AS name, p.milk_scheme_id AS milkSchemeId,
                  l.category_id AS categoryId, c.name AS categoryName, l.base_pricing AS basePricing
             FROM products p
             JOIN product_addon_categories l ON l.product_id = p.id AND l.base_pricing IS NOT NULL
             JOIN categories c ON c.id = l.category_id
            WHERE p.milk_scheme_id IS NOT NULL AND COALESCE(p.is_group,0)=0
            ORDER BY p.name, p.id`,
        )
        .all() as { productId: number; name: string; milkSchemeId: number; categoryId: number; categoryName: string; basePricing: string }[]
    ).map((r) => ({
      productId: Number(r.productId),
      name: String(r.name),
      milkSchemeId: Number(r.milkSchemeId),
      groups: [{ categoryId: Number(r.categoryId), name: String(r.categoryName), basePricing: String(r.basePricing) }],
    }))
  } catch {
    // Колонки base_pricing ещё нет — конфликтов быть не может.
    rows = []
  }
  // Склеиваем строки одной карточки в одну запись.
  const byProduct = new Map<number, DoubleMilkRow>()
  for (const r of rows) {
    const existing = byProduct.get(r.productId)
    if (existing) existing.groups.push(...r.groups)
    else byProduct.set(r.productId, r)
  }
  const items = [...byProduct.values()]
  return { total: items.length, rows: items }
}
