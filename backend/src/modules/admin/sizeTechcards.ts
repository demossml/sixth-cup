/**
 * Размеры карточки и их техкарты — только чтение (фаза 3a плана BOM-first).
 *
 * Владелец видит по каждому размеру: есть ли техкарта, сколько в ней базового молока
 * и сколько размер стоит по себестоимости. Ничего не меняет и не создаёт.
 */
import type Database from 'better-sqlite3'
import { cardUnitCosts } from './costTechCards'
import { activeCard, identityStockItem, milkCategoryIds } from './techcardCoverage'

export type SizeTechcardRow = {
  productId: number
  label: string
  price: number
  available: boolean
  techCardId: number | null
  techCardStatus: string | null
  lines: number
  /** Количество базового молока в нормах этого размера (в единицах ингредиента). */
  baseMilkQty: number | null
  baseMilkItem: string | null
  /** Себестоимость размера по его техкарте, ₽. */
  costRub: number | null
}

export type SizeTechcardsReport = {
  productId: number
  groupId: number | null
  /** Чего не хватает данным, чтобы посчитать молоко. */
  notes: string[]
  rows: SizeTechcardRow[]
}

export function sizeTechcards(db: Database.Database, productId: number): SizeTechcardsReport | null {
  const product = db
    .prepare('SELECT id, name, price, available, group_id AS groupId FROM products WHERE id=?')
    .get(productId) as { id: number; name: string; price: number; available: number; groupId: number | null } | undefined
  if (!product) return null

  const skus = product.groupId != null
    ? (db
        .prepare(
          `SELECT id, name, price, COALESCE(variant_label, name) AS label, COALESCE(available,1) AS available
             FROM products WHERE group_id=? AND COALESCE(is_group,0)=0
            ORDER BY COALESCE(variant_sort,0), id`,
        )
        .all(Number(product.groupId)) as { id: number; name: string; price: number; label: string; available: number }[])
    : [{ id: Number(product.id), name: String(product.name), price: Number(product.price), label: String(product.name), available: Number(product.available) }]

  const milkCats = milkCategoryIds(db)
  // Ингредиенты, которые считаем «молоком»: товары молочных групп с известной идентичностью.
  const milkItems = new Map<number, string>()
  if (milkCats.size) {
    const goods = db
      .prepare(
        `SELECT id, name, category_id AS categoryId, stock_item_id AS stockItemId
           FROM products WHERE COALESCE(is_group,0)=0`,
      )
      .all() as { id: number; name: string; categoryId: number | null; stockItemId: number | null }[]
    for (const g of goods) {
      if (g.categoryId == null || !milkCats.has(Number(g.categoryId))) continue
      const identity = identityStockItem(db, Number(g.id), g.stockItemId)
      if (identity.id != null) milkItems.set(identity.id, String(g.name))
    }
  }

  const costs = cardUnitCosts().byProduct
  const notes: string[] = []
  if (!milkCats.size) notes.push('Нет молочных схем: молочная группа ещё не определена по данным')
  else if (!milkItems.size) notes.push('У молочных товаров не заполнен «ингредиент склада» — количество молока не посчитать')

  const rows: SizeTechcardRow[] = skus.map((s) => {
    const { card, lines } = activeCard(db, Number(s.id))
    const norms = db
      .prepare(
        `SELECT n.qty AS qty, n.stock_item_id AS stockItemId, si.name AS itemName
           FROM product_stock_norms n LEFT JOIN stock_items si ON si.id = n.stock_item_id
          WHERE n.product_id=?`,
      )
      .all(Number(s.id)) as { qty: number; stockItemId: number; itemName: string | null }[]
    const milkNorms = norms.filter((n) => milkItems.has(Number(n.stockItemId)))
    const baseMilkQty = milkNorms.length ? milkNorms.reduce((sum, n) => sum + (Number(n.qty) || 0), 0) : null
    const costKop = costs.get(Number(s.id)) ?? null
    return {
      productId: Number(s.id),
      label: String(s.label),
      price: Number(s.price) || 0,
      available: Number(s.available) !== 0,
      techCardId: card ? Number(card.id) : null,
      techCardStatus: card ? String(card.status) : null,
      lines,
      baseMilkQty,
      baseMilkItem: milkNorms[0]?.itemName ?? (milkNorms.length ? milkItems.get(Number(milkNorms[0].stockItemId)) ?? null : null),
      costRub: costKop != null ? Math.round(costKop) / 100 : null,
    }
  })

  return { productId: Number(product.id), groupId: product.groupId != null ? Number(product.groupId) : null, notes, rows }
}
