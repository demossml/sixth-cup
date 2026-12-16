/**
 * Маржа по позициям: выручка из sales_lines × себестоимость из единого resolver.
 * Приоритет: техкарта -> накладные/склад -> ручная цена товара -> missing.
 */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { resolveProductUnitCost, type ProductCostSource } from '../productCost'

type RawRow = {
  key: string
  name: string
  category: string
  qty: number
  revenue: number
  productId: number | null
}

type Row = RawRow & {
  unitCost: number | null
  avgSalePrice: number
  cost: number | null
  profit: number | null
  marginPct: number | null
  markupPct: number | null
  share: number
  costSource: ProductCostSource
  costDetails?: Record<string, unknown>
  missing: boolean
}

export function margin(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx, 'sl.store_uuid')
  const raw = db
    .prepare(
      `SELECT COALESCE(CAST(sl.product_id AS TEXT), sl.evotor_product_uuid, sl.name_snapshot) key,
              COALESCE(MAX(p.name), MAX(sl.name_snapshot), '—') name,
              COALESCE(MAX(c.name), 'Без группы') category,
              SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue,
              COALESCE(MAX(sl.product_id),
                MAX(COALESCE(
                  (SELECT ep.product_id FROM evotor_products ep
                    WHERE ep.store_uuid=sl.store_uuid AND ep.evotor_uuid=sl.evotor_product_uuid LIMIT 1),
                  (SELECT psl.product_id FROM product_store_links psl
                    WHERE psl.store_uuid=sl.store_uuid AND psl.evotor_uuid=sl.evotor_product_uuid LIMIT 1)
                ))) productId
         FROM sales_lines sl
         LEFT JOIN products p ON p.id=sl.product_id
         LEFT JOIN categories c ON c.id=p.category_id
        WHERE sl.closed_at>=? AND sl.closed_at<? ${sc.sql}
        GROUP BY key
        HAVING SUM(sl.qty) <> 0
        ORDER BY revenue DESC`,
    )
    .all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as RawRow[]

  const storeUuid = ctx.stores.length === 1 ? ctx.stores[0] : ''
  const at = Math.min(Date.now(), ctx.range.toMs)
  const resolved = raw.map((r) => {
    let pid = r.productId ?? (/^\d+$/.test(r.key) ? Number(r.key) : null)
    if (pid == null) {
      const byProduct = db.prepare(`SELECT id FROM products WHERE lower(trim(name))=lower(trim(?)) LIMIT 1`).get(r.name) as { id: number } | undefined
      if (byProduct) pid = byProduct.id
    }
    if (pid == null) {
      const byCard = db
        .prepare(`SELECT product_id AS id FROM tech_cards WHERE lower(trim(name))=lower(trim(?)) AND product_id IS NOT NULL AND status<>'archived' LIMIT 1`)
        .get(r.name) as { id: number | null } | undefined
      if (byCard?.id != null) pid = byCard.id
    }
    const res = pid == null ? { unitCostKop: null, source: 'missing' as ProductCostSource } : resolveProductUnitCost(db, { productId: pid, storeUuid, at })
    return { r, pid, res }
  })

  const base = resolved.map(({ r, pid, res }) => {
    const unit = res.unitCostKop
    const cogs = unit == null ? null : Math.round(unit * r.qty)
    return {
      ...r,
      productId: pid,
      unitCost: unit,
      avgSalePrice: r.qty ? Math.round(r.revenue / r.qty) : 0,
      cost: cogs,
      profit: cogs == null ? null : r.revenue - cogs,
      marginPct: cogs == null || r.revenue === 0 ? null : Math.round(((r.revenue - cogs) / r.revenue) * 1000) / 10,
      markupPct: cogs == null || cogs === 0 ? null : Math.round(((r.revenue - cogs) / cogs) * 1000) / 10,
      costSource: res.source,
      costDetails: res.details,
      missing: cogs == null,
    } satisfies Omit<Row, 'share'>
  })

  const totalRevenue = base.reduce((s, r) => s + r.revenue, 0)
  const pricedRevenue = base.filter((r) => !r.missing).reduce((s, r) => s + r.revenue, 0)
  const unpricedRevenue = totalRevenue - pricedRevenue
  const totalCost = base.reduce((s, r) => s + (r.cost ?? 0), 0)
  const grossProfit = pricedRevenue - totalCost
  const list: Row[] = base.map((r) => ({
    ...r,
    share: totalRevenue > 0 ? Math.round((r.revenue / totalRevenue) * 1000) / 10 : 0,
  }))

  const known = list.filter((r) => !r.missing).sort((a, b) => (b.profit ?? 0) - (a.profit ?? 0))
  const unknown = list.filter((r) => r.missing).sort((a, b) => b.revenue - a.revenue)
  return {
    totals: {
      revenue: totalRevenue,
      pricedRevenue,
      unpricedRevenue,
      cost: totalCost,
      grossProfit,
      marginPct: pricedRevenue > 0 ? Math.round((grossProfit / pricedRevenue) * 1000) / 10 : null,
      costCoveragePct: totalRevenue > 0 ? Math.round((pricedRevenue / totalRevenue) * 1000) / 10 : null,
      complete: unknown.length === 0,
      rows: list.length,
      rowsWithoutCost: unknown.length,
    },
    rows: known.slice(0, ctx.limit),
    rowsWithoutCost: unknown.slice(0, ctx.limit),
  }
}
