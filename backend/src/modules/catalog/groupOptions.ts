/**
 * Группа — контейнер добавок: галка группы на карточке раскрывается в опции схемы.
 *
 * Состав группы задаётся не «схемой», а реальными данными: `modifiers.group_key`.
 * Поэтому «Сиропы» на карточке = все сиропы справочника, доступные на точке.
 * Опции пишутся в схему товара (после клонирования общей схемы), чтобы каталог,
 * касса, PWA и валидация заказа продолжали работать по одному контракту.
 */
import type Database from 'better-sqlite3'
import { normalizeAddonGroupKey, syncModifierProduct } from './addonScheme'

export type GroupOptionRow = {
  kind: 'product' | 'zero'
  productId: number | null
  name: string | null
  groupKey: string
  maxCount: number
  sortOrder: number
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
  const wanted = [...new Set(groupKeys.map((k) => normalizeAddonGroupKey(k)))]
  let sort = 0
  for (const key of wanted) {
    const meta = db
      .prepare('SELECT label, zero_label AS zeroLabel, selection_mode AS selectionMode FROM addon_groups WHERE key=?')
      .get(key) as { label: string; zeroLabel: string | null; selectionMode: string } | undefined
    const maxCount = meta?.selectionMode === 'single' ? 1 : 2
    const zeroLabel = (meta?.zeroLabel || '').trim()
    if (zeroLabel) {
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
      })
    }
  }
  return out
}
