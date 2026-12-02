/**
 * Маржа по позициям: выручка из фактов чеков (sales_lines) × себестоимость из техкарт.
 * Себестоимость берётся из уже существующего расчёта склада (cardUnitCosts), без записи в БД.
 */
import type Database from 'better-sqlite3'
import { cardUnitCosts } from '../costTechCards'
import { storeClause, type Ctx } from './query'

type Row = {
  key: string
  name: string
  category: string
  qty: number
  revenue: number
  cost: number | null
}

export function margin(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx, 'sl.store_uuid')
  const raw = db
    .prepare(
      `SELECT COALESCE(CAST(sl.product_id AS TEXT), sl.name_snapshot, sl.evotor_product_uuid) key,
              COALESCE(MAX(p.name), MAX(sl.name_snapshot), '—') name,
              COALESCE(MAX(c.name), 'Без группы') category,
              SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue
         FROM sales_lines sl
         LEFT JOIN products p ON p.id=sl.product_id
         LEFT JOIN categories c ON c.id=p.category_id
        WHERE sl.closed_at>=? AND sl.closed_at<? ${sc.sql}
        GROUP BY key
        HAVING SUM(sl.qty) <> 0
        ORDER BY revenue DESC`,
    )
    .all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { key: string; name: string; category: string; qty: number; revenue: number }[]

  const costs = cardUnitCosts()
  const costOf = (key: string, name: string, productId: number | null): number | null => {
    if (productId != null && costs.byProduct.has(productId)) return costs.byProduct.get(productId)!
    const byName = costs.byName.get(name.trim().toLowerCase())
    return byName ?? null
  }

  const rows: Row[] = raw.map((r) => {
    const productId = /^\d+$/.test(r.key) ? Number(r.key) : null
    const unit = costOf(r.key, r.name, productId)
    return { ...r, cost: unit == null ? null : Math.round(unit * r.qty) }
  })

  const totalRevenue = rows.reduce((s, r) => s + r.revenue, 0)
  const pricedRevenue = rows.filter((r) => r.cost != null).reduce((s, r) => s + r.revenue, 0)
  const totalCost = rows.reduce((s, r) => s + (r.cost ?? 0), 0)
  const grossProfit = pricedRevenue - totalCost

  const norm = (r: Row) => ({
    ...r,
    profit: r.cost == null ? null : r.revenue - r.cost,
    marginPct:
      r.cost == null || r.revenue === 0 ? null : Math.round(((r.revenue - r.cost) / r.revenue) * 1000) / 10,
    markupPct: r.cost == null || r.cost === 0 ? null : Math.round(((r.revenue - r.cost) / r.cost) * 1000) / 10,
    share: totalRevenue > 0 ? Math.round((r.revenue / totalRevenue) * 1000) / 10 : 0,
  })

  const list = rows.map(norm)
  const known = list.filter((r) => r.cost != null).sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0))
  const unknown = list.filter((r) => r.cost == null).sort((a, b) => b.revenue - a.revenue)

  return {
    totals: {
      revenue: totalRevenue,
      pricedRevenue,
      cost: totalCost,
      grossProfit,
      marginPct: pricedRevenue > 0 ? Math.round((grossProfit / pricedRevenue) * 1000) / 10 : null,
      /** Доля выручки, для которой известна себестоимость — без неё маржа завышена. */
      costCoveragePct: totalRevenue > 0 ? Math.round((pricedRevenue / totalRevenue) * 1000) / 10 : null,
      rows: list.length,
      rowsWithoutCost: unknown.length,
    },
    rows: known.slice(0, ctx.limit),
    rowsWithoutCost: unknown.slice(0, ctx.limit),
  }
}
