/**
 * Нетто-списание молока при замене (фаза 8 плана BOM-first).
 *
 * Проблема: чек Эвотора плоский. Напиток списывается по своим нормам (включая базовое молоко),
 * а заменённое молоко приходит отдельной позицией со своими нормами. Итог — перерасход базы.
 *
 * Решение: по документу считаем, сколько базового молока реально не ушло, и уменьшаем списание.
 *
 * Режимы (`STOCK_NET_MILK_MODE`):
 *   • `off`    — выключено (по умолчанию), поведение прежнее;
 *   • `shadow` — ничего не меняем, только пишем в лог, что было бы изменено;
 *   • `on`     — уменьшаем списание.
 *
 * Точность: если у размера нет техкарты (нет норм), базу не вычитаем — чек попадает
 * в счётчик `ambiguous`, чтобы владелец видел масштаб и дозаполнял данные.
 */
import type Database from 'better-sqlite3'

export type NetMilkMode = 'off' | 'shadow' | 'on'

export function milkNettingMode(): NetMilkMode {
  const raw = String(process.env.STOCK_NET_MILK_MODE ?? '').trim().toLowerCase()
  if (raw === 'shadow' || raw === 'on') return raw
  return 'off'
}

/** Ингредиенты, которые считаем «молоком»: товары молочных групп с явной связью с сырьём. */
export function milkStockItemIds(db: Database.Database): Map<number, { productId: number; categoryId: number }> {
  const out = new Map<number, { productId: number; categoryId: number }>()
  try {
    const rows = db
      .prepare(
        `SELECT id, category_id AS categoryId, stock_item_id AS stockItemId
           FROM products
          WHERE stock_item_id IS NOT NULL AND category_id IS NOT NULL AND COALESCE(is_group,0)=0`,
      )
      .all() as { id: number; categoryId: number; stockItemId: number }[]
    for (const r of rows) out.set(Number(r.stockItemId), { productId: Number(r.id), categoryId: Number(r.categoryId) })
  } catch {
    /* старой БД без связи с ингредиентом — неттинга не будет */
    return new Map()
  }
  return out
}

export type NetMilkPlan = {
  /** `stockItemId → сколько уменьшить списание` (положительное число). */
  reduce: Map<number, number>
  /** Сколько замен найдено в документе. */
  replacements: number
  /** Чеки/позиции, где посчитать точно нельзя (нет техкарты/норм). */
  ambiguous: number
  notes: string[]
}

/**
 * План уменьшения списания по документу.
 *
 * `positions` — позиции чека в том же виде, что уходят в `writeOffSellByNorms`,
 * уже сопоставленные с нашими товарами (`productId`).
 */
export function planMilkNetting(
  db: Database.Database,
  positions: { productId: number; qty: number }[],
  milkCats: Set<number>,
): NetMilkPlan {
  const plan: NetMilkPlan = { reduce: new Map(), replacements: 0, ambiguous: 0, notes: [] }
  if (!positions.length || !milkCats.size) return plan

  const milkItems = milkStockItemIds(db)
  if (!milkItems.size) return plan

  const categoryOf = db.prepare('SELECT category_id AS categoryId FROM products WHERE id=?')
  const normsFor = db.prepare(
    `SELECT stock_item_id AS stockItemId, qty FROM product_stock_norms WHERE product_id=?`,
  )

  // Позиции-замены: товары, лежащие в молочных группах.
  let replacements = 0
  const drinks: { productId: number; qty: number }[] = []
  for (const p of positions) {
    const cat = Number((categoryOf.get(p.productId) as { categoryId: number | null } | undefined)?.categoryId ?? 0)
    if (cat && milkCats.has(cat)) replacements += Math.max(0, Math.floor(p.qty))
    else drinks.push(p)
  }
  plan.replacements = replacements
  if (!replacements) return plan

  // Сколько базового молока не ушло: по каждому напитку его норма базы.
  let left = replacements
  for (const drink of drinks) {
    if (left <= 0) break
    const norms = normsFor.all(drink.productId) as { stockItemId: number; qty: number }[]
    const baseNorms = norms.filter((n) => milkItems.has(Number(n.stockItemId)))
    if (!baseNorms.length) {
      // Норм нет — посчитать точно нельзя: отмечаем и не вычитаем.
      plan.ambiguous += Math.min(left, Math.max(0, Math.floor(drink.qty)))
      continue
    }
    for (let i = 0; i < Math.floor(drink.qty) && left > 0; i++) {
      for (const n of baseNorms) {
        const qty = Number(n.qty) || 0
        if (!(qty > 0)) continue
        plan.reduce.set(Number(n.stockItemId), (plan.reduce.get(Number(n.stockItemId)) ?? 0) + qty)
      }
      left--
    }
  }
  if (plan.ambiguous) {
    plan.notes.push(`Не удалось посчитать ${plan.ambiguous} замен(ы): у напитка нет норм базового молока`)
  }
  return plan
}
