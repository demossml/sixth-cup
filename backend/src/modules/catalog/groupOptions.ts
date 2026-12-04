/**
 * Группа — контейнер добавок: галка группы на карточке раскрывается в опции схемы.
 *
 * Состав группы задаётся не «схемой», а реальными данными: `modifiers.group_key`.
 * Поэтому «Сиропы» на карточке = все сиропы справочника, доступные на точке.
 * Опции пишутся в схему товара (после клонирования общей схемы), чтобы каталог,
 * касса, PWA и валидация заказа продолжали работать по одному контракту.
 */
import type Database from 'better-sqlite3'
import { normalizeAddonGroupKey, syncModifierProduct, type CatalogTopping } from './addonScheme'

export type GroupOptionRow = {
  kind: 'product' | 'zero'
  productId: number | null
  name: string | null
  groupKey: string
  maxCount: number
  sortOrder: number
  /** Группа с min_select > 0: кассир обязан закрыть выбор внутри группы. */
  required?: boolean
}

type ModifierRow = {
  id: number
  name: string
  price: number
  groupKey: string
  available: number
  linkedProductId: number | null
  sortOrder: number
}

/** Все добавки группы (join по `modifiers.group_key`), включая неактивные — фильтр ниже. */
export function modifiersOfGroup(db: Database.Database, groupKey: string): ModifierRow[] {
  const key = normalizeAddonGroupKey(groupKey)
  return db
    .prepare(
      `SELECT m.id, m.name, m.price, lower(m.group_key) AS groupKey, m.available,
              m.linked_product_id AS linkedProductId, m.sort_order AS sortOrder
         FROM modifiers m
        WHERE lower(m.group_key) = ?
        ORDER BY m.sort_order, m.id`,
    )
    .all(key) as ModifierRow[]
}

/** Сколько продаваемых добавок в группе — для подписи «Сиропы · 24». */
export function groupGoodsCount(db: Database.Database, groupKey: string): number {
  return modifiersOfGroup(db, groupKey).filter((m) => Number(m.available) !== 0).length
}

/**
 * Опции схемы из галок групп: все продаваемые добавки выбранных групп
 * + zero-option группы (подпись из `addon_groups.zero_label`), если она задана.
 */
export function optionsFromGroups(db: Database.Database, groupKeys: string[]): GroupOptionRow[] {
  const out: GroupOptionRow[] = []
  // Порядок секций — order группы (как владелец расставил слева направо), а не порядок галок.
  const wanted = [...new Set(groupKeys.map((k) => normalizeAddonGroupKey(k)))]
    .map((key) => ({
      key,
      meta: db
        .prepare(
          `SELECT label, zero_label AS zeroLabel, selection_mode AS selectionMode,
                  is_addon AS isAddon, min_select AS minSelect, max_select AS maxSelect,
                  sort_order AS sortOrder
             FROM addon_groups WHERE key=?`,
        )
        .get(key) as
        | { label: string; zeroLabel: string | null; selectionMode: string; isAddon: number; minSelect: number; maxSelect: number; sortOrder: number }
        | undefined,
    }))
    // Группы «не для добавок» в схему не попадают.
    .filter((g) => g.meta == null || Number(g.meta.isAddon) !== 0)
    .sort((a, b) => Number(a.meta?.sortOrder ?? 1000) - Number(b.meta?.sortOrder ?? 1000))
  let sort = 0
  for (const { key, meta } of wanted) {
    const single = meta?.selectionMode === 'single'
    const maxCount = Math.max(1, Number(meta?.maxSelect ?? (single ? 1 : 2)) || 1)
    const required = Number(meta?.minSelect ?? 0) > 0
    const zeroLabel = (meta?.zeroLabel || '').trim()
    if (zeroLabel && !required) {
      out.push({ kind: 'zero', productId: null, name: zeroLabel, groupKey: key, maxCount: 1, sortOrder: sort++ })
    }
    for (const m of modifiersOfGroup(db, key)) {
      if (Number(m.available) === 0) continue
      // Платная добавка должна существовать товаром: без него касса не получит uuid.
      const productId = m.linkedProductId ?? syncModifierProduct(db, m.id)
      out.push({
        kind: 'product',
        productId: productId != null ? Number(productId) : null,
        name: m.name,
        groupKey: key,
        maxCount,
        sortOrder: sort++,
        required,
      })
    }
  }
  return out
}

/** Стабильные id опций группы: корзина и чек ссылаются на них, поэтому они детерминированы. */
const GROUP_OPTION_ID_BASE = 1_000_000
const GROUP_ZERO_ID_BASE = 2_000_000

/**
 * Опции групп в формате каталога (`CatalogTopping`). Группы не копируются в товар:
 * список собирается из состава групп при каждом запросе, поэтому правка группы
 * сразу видна во всех товарах.
 */
export function groupCatalogToppings(
  db: Database.Database,
  groupKeys: string[],
  uuidByProduct: Map<number, string> = new Map(),
  /** PWA: товары, реально продаваемые на выбранной точке (as-is подмена глобального флага). */
  availableProductIds?: ReadonlySet<number>,
): CatalogTopping[] {
  const out: CatalogTopping[] = []
  let zeroIndex = 0
  for (const opt of optionsFromGroups(db, groupKeys)) {
    const zero = opt.kind === 'zero'
    const productId = zero ? null : opt.productId
    const product = productId != null
      ? (db.prepare('SELECT price, available FROM products WHERE id=?').get(productId) as
          | { price: number; available: number }
          | undefined)
      : undefined
    const price = Number(product?.price ?? 0) || 0
    const globallyAvailable = availableProductIds
      ? availableProductIds.has(Number(productId))
      : Number(product?.available ?? 1) !== 0
    const uuid = productId != null ? uuidByProduct.get(productId) ?? null : null
    const paid = !zero && price > 0
    const available = zero ? true : globallyAvailable && (paid ? uuid != null : true)
    out.push({
      id: zero ? -(GROUP_ZERO_ID_BASE + zeroIndex++) : -(GROUP_OPTION_ID_BASE + Number(productId ?? 0)),
      productId,
      name: String(opt.name ?? ''),
      price,
      priceRub: price,
      groupKey: opt.groupKey,
      evotorUuid: zero ? null : uuid,
      required: !!opt.required,
      maxCount: Math.max(1, Number(opt.maxCount) || 1),
      isDefault: false,
      zeroOption: zero,
      available,
      notReadyReason: zero || available ? null : paid && uuid == null ? 'no_evotor_uuid' : 'unavailable',
    })
  }
  return out
}
