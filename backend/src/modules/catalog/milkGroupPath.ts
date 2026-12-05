/**
 * Молочный путь «через группу каталога» (фаза 6 плана BOM-first).
 *
 * Группа = категория каталога, отмеченная на карточке; состав = её товары.
 * `product_addon_categories.base_pricing` фиксирует решение владельца:
 *   • `included` — база (default_product_id) бесплатна, остальные товары группы платные;
 *   • `extra`    — все варианты платные.
 *
 * Включается только флагом `MILK_GROUP_PATH=on`: до этого поведение прежнее (схема молока).
 * Имена и состав берутся из данных — ничего не хардкодится.
 */
import type Database from 'better-sqlite3'

export type BasePricing = 'included' | 'extra'

/** Включён ли групповой путь молока (по умолчанию выключен). */
export function milkGroupPathEnabled(): boolean {
  return String(process.env.MILK_GROUP_PATH ?? '').trim().toLowerCase() === 'on'
}

export type MilkGroupRow = {
  categoryId: number
  categoryName: string
  basePricing: BasePricing
  defaultProductId: number | null
  sortOrder: number
}

const isBasePricing = (v: unknown): v is BasePricing => v === 'included' || v === 'extra'

/** Отмеченные на карточке молочные группы с зафиксированным решением. */
export function milkGroupsOfCard(db: Database.Database, productId: number): MilkGroupRow[] {
  try {
    const rows = db
      .prepare(
        `SELECT l.category_id AS categoryId, c.name AS categoryName, l.base_pricing AS basePricing,
                l.default_product_id AS defaultProductId, l.sort_order AS sortOrder
           FROM product_addon_categories l
           JOIN categories c ON c.id = l.category_id
          WHERE l.product_id = ? AND l.base_pricing IS NOT NULL
          ORDER BY l.sort_order, c.sort_order, c.id`,
      )
      .all(productId) as { categoryId: number; categoryName: string; basePricing: string; defaultProductId: number | null; sortOrder: number }[]
    return rows
      .filter((r) => isBasePricing(r.basePricing))
      .map((r) => ({
        categoryId: Number(r.categoryId),
        categoryName: String(r.categoryName),
        basePricing: r.basePricing as BasePricing,
        defaultProductId: r.defaultProductId != null ? Number(r.defaultProductId) : null,
        sortOrder: Number(r.sortOrder) || 0,
      }))
  } catch {
    // Колонки нет в старой БД — групповой путь не активен.
    return []
  }
}

export type MilkGroupGood = {
  id: number
  name: string
  price: number
  available: boolean
}

/** Товары группы, которые могут быть вариантом молока. */
export function milkGroupGoods(db: Database.Database, categoryId: number): MilkGroupGood[] {
  const rows = db
    .prepare(
      `SELECT id, name, price, COALESCE(available,1) AS available
         FROM products
        WHERE category_id=? AND COALESCE(is_group,0)=0
        ORDER BY sort_order, id`,
    )
    .all(Number(categoryId)) as { id: number; name: string; price: number; available: number }[]
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    price: Number(r.price) || 0,
    available: Number(r.available) !== 0,
  }))
}

/**
 * Название базового молока = имя ингредиента склада привязанного товара.
 * Если связи нет — имя товара (и это видно в отчёте покрытия как дырка).
 */
export function baseMilkLabel(db: Database.Database, productId: number | null, fallback: string): string {
  if (productId == null) return fallback
  try {
    const row = db
      .prepare(
        `SELECT si.name AS itemName, p.name AS productName
           FROM products p LEFT JOIN stock_items si ON si.id = p.stock_item_id
          WHERE p.id=?`,
      )
      .get(Number(productId)) as { itemName: string | null; productName: string } | undefined
    if (!row) return fallback
    const label = (row.itemName ?? '').trim()
    return label || row.productName || fallback
  } catch {
    return fallback
  }
}

/** Стабильный id опции группового пути: не пересекается ни со схемами, ни с допами. */
export const GROUP_MILK_ID_BASE = 4_000_000
export const groupMilkOptionId = (productId: number) => GROUP_MILK_ID_BASE + Number(productId)
export const isGroupMilkOptionId = (id: number) => Number(id) >= GROUP_MILK_ID_BASE && Number(id) < 5_000_000
export const productIdFromGroupMilkOption = (id: number) => Number(id) - GROUP_MILK_ID_BASE
