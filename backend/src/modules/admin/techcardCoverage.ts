/**
 * Отчёт покрытия техкартами (только чтение).
 *
 * Нужен, чтобы владелец видел дырки до того, как мы начнём опираться на техкарты:
 *  • у товара нет техкарты и он не помечен монопродуктом (флага ещё нет — фаза 2);
 *  • техкарта есть, но строк нет;
 *  • у размера карточки нет своей техкарты (а размеры для списания важны);
 *  • отмечена молочная группа, а молока в нормах напитка нет;
 *  • у товара есть ручные нормы — публикация техкарты их затрёт.
 *
 * Идентичность «товар = ингредиент» на этом шаге выводится консервативно:
 * ровно одна норма у товара → её `stock_item_id`; иначе считаем неизвестной.
 */
import type Database from 'better-sqlite3'

export type CoverageReason =
  | 'no_tech_card'
  | 'tech_card_empty'
  | 'size_without_tech_card'
  | 'milk_group_without_milk'
  | 'manual_norms'
  | 'ingredient_identity_ambiguous'

export type CoverageRow = {
  productId: number
  name: string
  categoryId: number | null
  categoryName: string | null
  groupId: number | null
  available: boolean
  techCardId: number | null
  techCardStatus: string | null
  reasons: CoverageReason[]
  /** Размеры без техкарты (для карточек с размерами). */
  sizesWithoutCard: { productId: number; label: string }[]
  /** Конфликтующие молочные группы, если молока в нормах нет. */
  milkGroupsWithoutMilk: { categoryId: number; name: string }[]
}

export type CoverageReport = {
  totals: {
    products: number
    withTechCard: number
    withoutTechCard: number
    withManualNorms: number
    withEmptyCard: number
    withMilkGroupGap: number
    withSizeGaps: number
  }
  reasons: Record<CoverageReason, number>
  items: CoverageRow[]
}

const REASONS: CoverageReason[] = [
  'no_tech_card',
  'tech_card_empty',
  'size_without_tech_card',
  'milk_group_without_milk',
  'manual_norms',
  'ingredient_identity_ambiguous',
]

/** Активная техкарта товара (последняя по id) и число строк в её активной версии. */
function activeCard(db: Database.Database, productId: number) {
  const card = db
    .prepare(
      `SELECT id, status FROM tech_cards
        WHERE product_id=? AND status <> 'archived'
        ORDER BY (status='active') DESC, id DESC LIMIT 1`,
    )
    .get(productId) as { id: number; status: string } | undefined
  if (!card) return { card: null, lines: 0 }
  const version = db
    .prepare(`SELECT id FROM tech_card_versions WHERE card_id=? ORDER BY valid_from DESC, id DESC LIMIT 1`)
    .get(card.id) as { id: number } | undefined
  const lines = version
    ? (db.prepare('SELECT COUNT(*) AS n FROM tech_card_lines WHERE version_id=?').get(version.id) as { n: number }).n
    : 0
  return { card, lines: Number(lines) }
}

/** Категории, в которых лежат товары активных вариантов молочных схем. */
function milkCategoryIds(db: Database.Database): Map<number, string> {
  const out = new Map<number, string>()
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT p.category_id AS id, c.name AS name
           FROM milk_scheme_variants v
           JOIN products p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
          WHERE v.active = 1 AND p.category_id IS NOT NULL`,
      )
      .all() as { id: number; name: string }[]
    for (const r of rows) out.set(Number(r.id), String(r.name))
  } catch {
    /* старые БД без схем молока */
  }
  return out
}

/** Идентичность товара как ингредиента: ровно одна норма → её stock_item_id. */
function identityStockItem(db: Database.Database, productId: number): { id: number | null; ambiguous: boolean } {
  const rows = db
    .prepare('SELECT stock_item_id AS id FROM product_stock_norms WHERE product_id=?')
    .all(productId) as { id: number }[]
  if (rows.length === 1) return { id: Number(rows[0].id), ambiguous: false }
  return { id: null, ambiguous: rows.length > 1 }
}

export function techcardCoverage(db: Database.Database): CoverageReport {
  const products = db
    .prepare(
      `SELECT p.id, p.name, p.category_id AS categoryId, c.name AS categoryName,
              p.group_id AS groupId, COALESCE(p.available,1) AS available
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE COALESCE(p.is_group,0)=0 AND COALESCE(p.available,1)=1
        ORDER BY p.name, p.id`,
    )
    .all() as {
      id: number; name: string; categoryId: number | null; categoryName: string | null
      groupId: number | null; available: number
    }[]

  const milkCats = milkCategoryIds(db)
  const items: CoverageRow[] = []
  const reasons = Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<CoverageReason, number>

  for (const p of products) {
    const productId = Number(p.id)
    const { card, lines } = activeCard(db, productId)
    const rowReasons: CoverageReason[] = []

    if (!card) rowReasons.push('no_tech_card')
    else if (lines === 0) rowReasons.push('tech_card_empty')

    const manual = db
      .prepare(
        `SELECT COUNT(*) AS n FROM product_stock_norms
          WHERE product_id=? AND (source IS NULL OR source <> 'techcard')`,
      )
      .get(productId) as { n: number }
    if (Number(manual.n) > 0) rowReasons.push('manual_norms')

    // Размеры карточки: у каждого свой SKU и своя техкарта.
    const sizesWithoutCard: { productId: number; label: string }[] = []
    if (p.groupId != null) {
      const siblings = db
        .prepare(
          `SELECT id, COALESCE(variant_label, name) AS label FROM products
            WHERE group_id=? AND COALESCE(is_group,0)=0 ORDER BY COALESCE(variant_sort,0), id`,
        )
        .all(Number(p.groupId)) as { id: number; label: string }[]
      for (const s of siblings) {
        const sib = activeCard(db, Number(s.id))
        if (!sib.card) sizesWithoutCard.push({ productId: Number(s.id), label: String(s.label) })
      }
      if (sizesWithoutCard.length) rowReasons.push('size_without_tech_card')
    }

    // Молочная группа отмечена, а ингредиента её товаров в нормах нет.
    const ticked = db
      .prepare('SELECT category_id AS id FROM product_addon_categories WHERE product_id=?')
      .all(productId) as { id: number }[]
    const normItems = new Set(
      (db.prepare('SELECT stock_item_id AS id FROM product_stock_norms WHERE product_id=?').all(productId) as { id: number }[])
        .map((r) => Number(r.id)),
    )
    const milkGroupsWithoutMilk: { categoryId: number; name: string }[] = []
    for (const t of ticked) {
      const catId = Number(t.id)
      if (!milkCats.has(catId)) continue
      const goods = db
        .prepare(
          `SELECT id FROM products WHERE category_id=? AND COALESCE(is_group,0)=0`,
        )
        .all(catId) as { id: number }[]
      const covered = goods.some((g) => {
        const identity = identityStockItem(db, Number(g.id))
        return identity.id != null && normItems.has(identity.id)
      })
      if (!covered) milkGroupsWithoutMilk.push({ categoryId: catId, name: milkCats.get(catId) ?? String(catId) })
    }
    if (milkGroupsWithoutMilk.length) rowReasons.push('milk_group_without_milk')

    // Ингредиент-товар без однозначной связи (нужно для будущего group-пути молока).
    if (milkCats.has(Number(p.categoryId))) {
      const identity = identityStockItem(db, productId)
      if (identity.id == null) rowReasons.push('ingredient_identity_ambiguous')
    }

    for (const r of rowReasons) reasons[r] += 1
    items.push({
      productId,
      name: String(p.name),
      categoryId: p.categoryId != null ? Number(p.categoryId) : null,
      categoryName: p.categoryName != null ? String(p.categoryName) : null,
      groupId: p.groupId != null ? Number(p.groupId) : null,
      available: Number(p.available) !== 0,
      techCardId: card ? Number(card.id) : null,
      techCardStatus: card ? String(card.status) : null,
      reasons: rowReasons,
      sizesWithoutCard,
      milkGroupsWithoutMilk,
    })
  }

  return {
    totals: {
      products: items.length,
      withTechCard: items.filter((i) => i.techCardId != null).length,
      withoutTechCard: items.filter((i) => i.techCardId == null).length,
      withManualNorms: items.filter((i) => i.reasons.includes('manual_norms')).length,
      withEmptyCard: items.filter((i) => i.reasons.includes('tech_card_empty')).length,
      withMilkGroupGap: items.filter((i) => i.reasons.includes('milk_group_without_milk')).length,
      withSizeGaps: items.filter((i) => i.reasons.includes('size_without_tech_card')).length,
    },
    reasons,
    items,
  }
}
