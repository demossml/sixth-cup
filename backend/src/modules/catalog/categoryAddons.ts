/**
 * Допы из «настоящих» групп каталога: группа = `categories`, товар в группе = `products.category_id`.
 *
 * Карточка хранит галки чужих групп (`product_addon_categories`), а состав секций читается
 * из самих групп в момент запроса: правка группы сразу видна всем товарам, копий нет.
 */
import type Database from 'better-sqlite3'
import type { CatalogTopping } from './addonScheme'
import { cardProductIds } from './privateScheme'

/** id групп, отмеченных у товара (только существующие группы). */
export function addonCategoryIdsForProduct(db: Database.Database, productId: number): number[] {
  try {
    const rows = db
      .prepare(
        `SELECT l.category_id AS id
           FROM product_addon_categories l
           JOIN categories c ON c.id = l.category_id
          WHERE l.product_id = ?
          ORDER BY l.sort_order, c.sort_order, c.id`,
      )
      .all(productId) as { id: number }[]
    return rows.map((r) => Number(r.id))
  } catch {
    return []
  }
}

/** Правила выбора группы допов: хранятся на категории каталога. */
export type CategoryOptionRules = {
  categoryId: number
  label: string
  selectionMode: 'single' | 'multiple'
  minSelect: number
  maxSelect: number
  zeroLabel: string | null
  /** Сколько разных опций можно взять: у single всегда 1. */
  maxCount: number
  required: boolean
}

/** Правила отмеченных групп в порядке галок. Таблица может отсутствовать в старой БД. */
export function categoryOptionRules(db: Database.Database, categoryIds: number[]): CategoryOptionRules[] {
  const ids = [...new Set(categoryIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (!ids.length) return []
  let rows: { id: number; name: string; selectionMode: string | null; minSelect: number | null; maxSelect: number | null; zeroLabel: string | null }[]
  try {
    rows = db
      .prepare(
        `SELECT id, name, selection_mode AS selectionMode, min_select AS minSelect,
                max_select AS maxSelect, zero_label AS zeroLabel
           FROM categories WHERE id IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids) as typeof rows
  } catch {
    rows = db
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as typeof rows
  }
  const byId = new Map(rows.map((r) => [Number(r.id), r]))
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => {
      const single = r.selectionMode === 'single'
      const maxSelect = Math.max(1, Number(r.maxSelect ?? (single ? 1 : 1)) || 1)
      const minSelect = Math.max(0, Number(r.minSelect ?? 0) || 0)
      return {
        categoryId: Number(r.id),
        label: String(r.name),
        selectionMode: single ? 'single' : 'multiple',
        minSelect,
        maxSelect: single ? 1 : maxSelect,
        zeroLabel: (r.zeroLabel ?? '').trim() || null,
        maxCount: single ? 1 : maxSelect,
        required: minSelect > 0,
      }
    })
}

/** Зафиксированное решение «входит / за доплату» по молочной группе: `categoryId → base_pricing`. */
export function addonCategoryBasePricing(db: Database.Database, productId: number): Map<number, 'included' | 'extra'> {
  const out = new Map<number, 'included' | 'extra'>()
  try {
    const rows = db
      .prepare(
        `SELECT category_id AS categoryId, base_pricing AS basePricing
           FROM product_addon_categories WHERE product_id=? AND base_pricing IS NOT NULL`,
      )
      .all(productId) as { categoryId: number; basePricing: string }[]
    for (const r of rows) {
      if (r.basePricing === 'included' || r.basePricing === 'extra') out.set(Number(r.categoryId), r.basePricing)
    }
  } catch {
    /* колонки ещё нет — решения не зафиксированы */
  }
  return out
}

/** Дефолтная опция каждой отмеченной группы: `categoryId → productId`. */
export function addonCategoryDefaultsForProduct(db: Database.Database, productId: number): Map<number, number> {
  try {
    const rows = db
      .prepare(
        `SELECT category_id AS categoryId, default_product_id AS productId
           FROM product_addon_categories
          WHERE product_id = ? AND default_product_id IS NOT NULL`,
      )
      .all(productId) as { categoryId: number; productId: number }[]
    return new Map(rows.map((r) => [Number(r.categoryId), Number(r.productId)]))
  } catch {
    // Колонки нет в старой БД — дефолтов не было.
    return new Map()
  }
}

/** Сохранить галки групп карточки: связи пишутся на все размеры (SKU) этой карточки. */
export function setAddonCategoryIds(
  db: Database.Database,
  productId: number,
  ids: number[],
  /**
   * Дефолтные опции. Ключ в мапе = «этим вызовом значение задано явно» (`null` — снять),
   * отсутствие ключа = «оставить как было» (иначе обычное сохранение карточки стирало дефолты).
   */
  defaults: Map<number, number | null> = new Map(),
  /** Решение «входит / за доплату»; ключ в мапе = «задано этим вызовом». */
  basePricing: Map<number, 'included' | 'extra' | null> = new Map(),
): number[] {
  const row = db.prepare('SELECT group_id AS groupId FROM products WHERE id=?').get(productId) as
    | { groupId: number | null }
    | undefined
  const targets = cardProductIds(db, productId, row?.groupId ?? null)
  const now = Date.now()
  const unique = [...new Set(ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
  let hasDefault = false
  try {
    db.prepare('SELECT default_product_id FROM product_addon_categories LIMIT 1').get()
    hasDefault = true
  } catch {
    hasDefault = false
  }
  // Существующие дефолты карточки — сохраняем у групп, про которые этот вызов ничего не сказал.
  const previous = hasDefault ? addonCategoryDefaultsForProduct(db, productId) : new Map<number, number>()
  let hasBasePricing = false
  try {
    db.prepare('SELECT base_pricing FROM product_addon_categories LIMIT 1').get()
    hasBasePricing = true
  } catch {
    hasBasePricing = false
  }
  const previousPricing = hasBasePricing ? addonCategoryBasePricing(db, productId) : new Map<number, 'included' | 'extra'>()
  const del = db.prepare('DELETE FROM product_addon_categories WHERE product_id=?')
  const ins = hasDefault && hasBasePricing
    ? db.prepare(
        `INSERT INTO product_addon_categories(product_id, category_id, sort_order, created_at, default_product_id, base_pricing)
         VALUES(?,?,?,?,?,?)`,
      )
    : hasDefault
      ? db.prepare(
          `INSERT INTO product_addon_categories(product_id, category_id, sort_order, created_at, default_product_id)
           VALUES(?,?,?,?,?)`,
        )
      : db.prepare(
          `INSERT INTO product_addon_categories(product_id, category_id, sort_order, created_at)
           VALUES(?,?,?,?)`,
        )
  db.transaction(() => {
    for (const id of targets) {
      del.run(id)
      unique.forEach((catId, idx) => {
        const def = defaults.has(catId) ? (defaults.get(catId) ?? null) : (previous.get(catId) ?? null)
        const pricing = basePricing.has(catId) ? (basePricing.get(catId) ?? null) : (previousPricing.get(catId) ?? null)
        if (hasDefault && hasBasePricing) ins.run(id, catId, idx, now, def, pricing)
        else if (hasDefault) ins.run(id, catId, idx, now, def)
        else ins.run(id, catId, idx, now)
      })
    }
  })()
  return unique
}

/** Сколько товаров в группе можно продать как допы (для подписи «12 товаров»). */
export function categoryGoodsCount(db: Database.Database, categoryId: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM products WHERE category_id=? AND COALESCE(is_group,0)=0 AND available=1')
    .get(categoryId) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/** Превью состава группы — имена товаров, которые попадут в допы. */
export function categoryGoodsList(db: Database.Database, categoryId: number, limit = 40): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM products
          WHERE category_id=? AND COALESCE(is_group,0)=0 AND available=1
          ORDER BY sort_order, id LIMIT ?`,
      )
      .all(categoryId, limit) as { name: string }[]
  ).map((r) => String(r.name))
}

/** Состав группы с id и ценой — для выбора дефолтной опции в карточке. */
export function categoryGoodsDetailed(
  db: Database.Database,
  categoryId: number,
  limit = 100,
): { id: number; name: string; price: number }[] {
  return (
    db
      .prepare(
        `SELECT id, name, price FROM products
          WHERE category_id=? AND COALESCE(is_group,0)=0 AND available=1
          ORDER BY sort_order, id LIMIT ?`,
      )
      .all(categoryId, limit) as { id: number; name: string; price: number }[]
  ).map((r) => ({ id: Number(r.id), name: String(r.name), price: Number(r.price) || 0 }))
}

/**
 * Опции из отмеченных групп: все товары этих групп, доступные к продаже.
 * `groupKey` = id группы (строка), id опции детерминирован — корзина и чек ссылаются стабильно.
 */
export function categoryAddonToppings(
  db: Database.Database,
  categoryIds: number[],
  uuidByProduct: Map<number, string> = new Map(),
  availableProductIds?: ReadonlySet<number>,
  /** Дефолт выбранной опции на группу: `categoryId → productId`. */
  defaults: Map<number, number> = new Map(),
): CatalogTopping[] {
  if (!categoryIds.length) return []
  const rulesById = new Map(categoryOptionRules(db, categoryIds).map((r) => [r.categoryId, r]))
  const placeholders = categoryIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT id, name, price, available, category_id AS categoryId
         FROM products
        WHERE category_id IN (${placeholders}) AND COALESCE(is_group,0)=0
        ORDER BY category_id, sort_order, id`,
    )
    .all(...categoryIds) as { id: number; name: string; price: number; available: number; categoryId: number }[]

  const out: CatalogTopping[] = []
  for (const p of rows) {
    const id = Number(p.id)
    const availability = availableProductIds
      ? availableProductIds.has(id)
      : Number(p.available) !== 0
    if (!availability) continue
    const price = Number(p.price) || 0
    const uuid = uuidByProduct.get(id) ?? null
    const paid = price > 0
    const available = paid ? uuid != null : true
    const rules = rulesById.get(Number(p.categoryId))
    const isDefault = defaults.get(Number(p.categoryId)) === id
    // Опция за 0 ₽ по умолчанию — «без сахара»: не требует uuid и не идёт в чек.
    const zeroOption = isDefault && price === 0
    out.push({
      id: -(3_000_000 + id),
      productId: id,
      name: String(p.name),
      price,
      priceRub: price,
      groupKey: String(p.categoryId),
      evotorUuid: uuid,
      required: rules?.required ?? false,
      maxCount: rules?.maxCount ?? 1,
      isDefault,
      zeroOption,
      available,
      notReadyReason: available ? null : paid && uuid == null ? 'no_evotor_uuid' : 'unavailable',
    })
  }
  return out
}
