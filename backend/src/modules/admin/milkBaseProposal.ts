/**
 * Предложение «молоко входит в цену / за доплату» по техкарте — только чтение (фаза 5).
 *
 * Правило владельца: что есть в техкарте напитка — бесплатно по умолчанию. Система лишь
 * предлагает решение; фиксирует его владелец (фаза 6, `base_pricing`). Здесь ничего не пишется.
 *
 * Идентичность товара-ингредиента — явное `products.stock_item_id` (фаза 2). Товар без связи
 * не участвует: молча угадывать по именам запрещено.
 */
import type Database from 'better-sqlite3'
import { milkCategoryIds } from './techcardCoverage'

export type BaseProposalKind =
  /** Молоко из группы найдено в составе — предлагаем «входит». */
  | 'included'
  /** Состав есть, но молока группы в нём нет — предлагаем «за доплату». */
  | 'extra'
  /** В составе несколько товаров этой группы — решает владелец. */
  | 'ambiguous'
  /** У размера нет техкарты или нет норм — предложить нечего. */
  | 'no_data'

export type BaseProposal = {
  productId: number
  productName: string
  categoryId: number
  categoryName: string
  kind: BaseProposalKind
  /** Товар-база (только при `included`). */
  baseProductId: number | null
  baseProductName: string | null
  /** Количество базы в составе, в единицах ингредиента. */
  baseQty: number | null
  baseItemName: string | null
  /** Все найденные кандидаты (для `ambiguous` и объяснения). */
  candidates: { productId: number; name: string; qty: number; itemName: string | null }[]
  /** Почему решение такое — текст для карточки. */
  reason: string
}

/** Нормы SKU как список «ингредиент → количество». */
function normsOf(db: Database.Database, skuId: number): { itemId: number; qty: number; itemName: string | null }[] {
  return (
    db
      .prepare(
        `SELECT n.stock_item_id AS itemId, n.qty AS qty, si.name AS itemName
           FROM product_stock_norms n LEFT JOIN stock_items si ON si.id = n.stock_item_id
          WHERE n.product_id=?`,
      )
      .all(skuId) as { itemId: number; qty: number; itemName: string | null }[]
  ).map((r) => ({ itemId: Number(r.itemId), qty: Number(r.qty) || 0, itemName: r.itemName != null ? String(r.itemName) : null }))
}

/**
 * Предложение для конкретной пары «размер × молочная группа».
 * Возвращает `null`, если группа не молочная (для остальных групп правило другое).
 */
export function proposeBasePricing(
  db: Database.Database,
  skuProductId: number,
  categoryId: number,
): BaseProposal | null {
  const milkCats = milkCategoryIds(db)
  if (!milkCats.has(Number(categoryId))) return null

  const sku = db
    .prepare('SELECT id, name FROM products WHERE id=?')
    .get(skuProductId) as { id: number; name: string } | undefined
  if (!sku) return null
  const category = db.prepare('SELECT name FROM categories WHERE id=?').get(categoryId) as { name: string } | undefined

  const norms = normsOf(db, skuProductId)
  const base = {
    productId: Number(sku.id),
    productName: String(sku.name),
    categoryId: Number(categoryId),
    categoryName: category ? String(category.name) : String(categoryId),
    candidates: [] as BaseProposal['candidates'],
    baseProductId: null,
    baseProductName: null,
    baseQty: null,
    baseItemName: null,
  }

  if (!norms.length) {
    return { ...base, kind: 'no_data', reason: 'У размера нет норм состава (нет техкарты или она не опубликована)' }
  }

  // Товары группы с явной связью «товар = ингредиент».
  const goods = db
    .prepare(
      `SELECT id, name, stock_item_id AS stockItemId
         FROM products WHERE category_id=? AND COALESCE(is_group,0)=0 ORDER BY sort_order, id`,
    )
    .all(Number(categoryId)) as { id: number; name: string; stockItemId: number | null }[]

  const normByItem = new Map(norms.map((n) => [n.itemId, n]))
  const candidates = goods
    .filter((g) => g.stockItemId != null && normByItem.has(Number(g.stockItemId)))
    .map((g) => {
      const norm = normByItem.get(Number(g.stockItemId))!
      return { productId: Number(g.id), name: String(g.name), qty: norm.qty, itemName: norm.itemName }
    })

  if (candidates.length === 1) {
    const [only] = candidates
    return {
      ...base,
      kind: 'included',
      candidates,
      baseProductId: only.productId,
      baseProductName: only.name,
      baseQty: only.qty,
      baseItemName: only.itemName,
      reason: `По техкарте молоко «${only.name}» входит: ${only.qty}${only.itemName ? ` (${only.itemName})` : ''}`,
    }
  }
  if (candidates.length > 1) {
    return {
      ...base,
      kind: 'ambiguous',
      candidates,
      reason: `В составе сразу несколько молочных позиций: ${candidates.map((c) => c.name).join(', ')} — решает владелец`,
    }
  }
  const missingLinks = goods.filter((g) => g.stockItemId == null).length
  return {
    ...base,
    kind: 'extra',
    reason: missingLinks
      ? `Молока этой группы в составе нет (у ${missingLinks} товаров группы не указан ингредиент склада)`
      : 'В составе напитка молока этой группы нет',
  }
}

/** Предложения по всем карточкам, у которых отмечена молочная группа. */
export function allBaseProposals(db: Database.Database): {
  totals: Record<BaseProposalKind, number>
  items: BaseProposal[]
} {
  const milkCats = milkCategoryIds(db)
  const totals: Record<BaseProposalKind, number> = { included: 0, extra: 0, ambiguous: 0, no_data: 0 }
  const items: BaseProposal[] = []
  if (!milkCats.size) return { totals, items }

  const rows = db
    .prepare(
      `SELECT l.product_id AS productId, l.category_id AS categoryId
         FROM product_addon_categories l
         JOIN products p ON p.id = l.product_id
        WHERE COALESCE(p.is_group,0)=0
        ORDER BY p.name, p.id, l.sort_order, l.category_id`,
    )
    .all() as { productId: number; categoryId: number }[]

  const seen = new Set<string>()
  for (const r of rows) {
    if (!milkCats.has(Number(r.categoryId))) continue
    const key = `${r.productId}:${r.categoryId}`
    if (seen.has(key)) continue
    seen.add(key)
    const proposal = proposeBasePricing(db, Number(r.productId), Number(r.categoryId))
    if (!proposal) continue
    totals[proposal.kind] += 1
    items.push(proposal)
  }
  return { totals, items }
}
