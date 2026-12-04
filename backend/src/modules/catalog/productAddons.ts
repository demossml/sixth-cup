/**
 * Связь «товар ↔ дополнительные группы».
 *
 * Товар ссылается на группы (`product_addon_groups`), а не копирует их состав:
 * поэтому добавление позиции в группу сразу видно во всех товарах, где группа отмечена.
 * Групповые опции имеют приоритет над легаси-схемой добавок; схема используется,
 * только пока у товара нет ни одной отмеченной группы.
 */
import type Database from 'better-sqlite3'
import { buildCatalogToppings, type CatalogTopping } from './addonScheme'
import { groupCatalogToppings } from './groupOptions'
import { addonCategoryDefaultsForProduct, addonCategoryIdsForProduct, categoryAddonToppings } from './categoryAddons'
import { cardProductIds } from './privateScheme'

/** Ключи групп товара в порядке отображения (только существующие и включённые группы). */
export function addonGroupKeysForProduct(db: Database.Database, productId: number): string[] {
  try {
    const rows = db
      .prepare(
        `SELECT l.group_key AS key
           FROM product_addon_groups l
           JOIN addon_groups g ON g.key = l.group_key
          WHERE l.product_id = ?
            AND COALESCE(g.active, 1) = 1
            AND COALESCE(g.is_addon, 1) = 1
          ORDER BY l.sort_order, g.sort_order, g.key`,
      )
      .all(productId) as { key: string }[]
    return rows.map((r) => String(r.key))
  } catch {
    // Таблицы ещё нет (старая БД) — работаем по легаси-схеме.
    return []
  }
}

/**
 * Сохранить галки групп для карточки: связи пишутся на все размеры (SKU) этой карточки.
 * JSON `visible_addon_groups` остаётся легаси-полем (его читают старые сборки) и пишется вызывающим кодом.
 */
export function setAddonGroupKeys(db: Database.Database, productId: number, keys: string[]): string[] {
  const row = db.prepare('SELECT group_id AS groupId FROM products WHERE id=?').get(productId) as
    | { groupId: number | null }
    | undefined
  const ids = cardProductIds(db, productId, row?.groupId ?? null)
  const now = Date.now()
  const unique = [...new Set(keys.map((k) => String(k).trim()).filter(Boolean))]
  const ins = db.prepare(
    `INSERT INTO product_addon_groups(product_id, group_key, sort_order, created_at)
     VALUES(?,?,?,?)
     ON CONFLICT(product_id, group_key) DO UPDATE SET sort_order=excluded.sort_order`,
  )
  const del = db.prepare('DELETE FROM product_addon_groups WHERE product_id=?')
  db.transaction(() => {
    for (const id of ids) {
      del.run(id)
      unique.forEach((key, idx) => ins.run(id, key, idx, now))
    }
  })()
  return unique
}

/** Есть ли у товара отмеченные группы (тогда схема добавок не используется). */
export function hasAddonGroups(db: Database.Database, productId: number): boolean {
  return addonGroupKeysForProduct(db, productId).length > 0
}

/**
 * Опции позиции: из отмеченных групп, иначе из легаси-схемы добавок.
 * Один вход для каталога кассы, configuration, PWA, готовности кассы и валидации заказа.
 */
export function addonOptionsForProduct(
  db: Database.Database,
  productId: number,
  schemeId: number | null,
  uuidByProduct: Map<number, string> = new Map(),
  /** PWA: товары, продаваемые на точке (используется вместо глобального `available`). */
  availableProductIds?: ReadonlySet<number>,
): CatalogTopping[] {
  // 1) Галки «настоящих» групп каталога: опции = товары этих групп.
  const categoryIds = addonCategoryIdsForProduct(db, productId)
  if (categoryIds.length) {
    return categoryAddonToppings(
      db,
      categoryIds,
      uuidByProduct,
      availableProductIds,
      addonCategoryDefaultsForProduct(db, productId),
    )
  }
  // 2) Совместимость: старые галки справочника добавок.
  const keys = addonGroupKeysForProduct(db, productId)
  if (keys.length) return groupCatalogToppings(db, keys, uuidByProduct, availableProductIds)
  // 3) Легаси-схемы старых карточек.
  if (schemeId == null) return []
  return buildCatalogToppings(db, schemeId, uuidByProduct, undefined, availableProductIds)
}
