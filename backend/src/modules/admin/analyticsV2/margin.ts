/**
 * Маржа по позициям: выручка из sales_lines × себестоимость из единого resolver.
 * Приоритет: техкарта -> накладные/склад -> ручная цена товара -> missing.
 * Себестоимость считается на дату продажи (local_day), а не на конец периода.
 */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { addDays, dayStartMs } from './time'
import { resolveProductUnitCost, type ProductCostSource } from '../productCost'
import { fefoCogsForRange } from './fefoCogs'

type DayRow = {
  key: string
  name: string
  category: string
  day: string | null
  qty: number
  revenue: number
  productId: number | null
}

type Agg = {
  key: string
  name: string
  category: string
  productId: number | null
  qty: number
  revenue: number
  cogs: number
  missing: boolean
  sources: Set<ProductCostSource>
  details?: Record<string, unknown>
}

type Row = {
  key: string
  productId: number | null
  name: string
  category: string
  qty: number
  revenue: number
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

function dayEndMs(day: string | null, fallback: number, now: number, tz: string, dayStartHour: number): number {
  if (!day) return Math.min(now, fallback)
  const t = dayStartMs(addDays(day, 1), tz, dayStartHour) - 1
  return Math.min(now, Math.max(t, 0))
}

export function margin(db: Database.Database, ctx: Ctx) {
  const sc = storeClause(ctx, 'sl.store_uuid')
  const raw = db
    .prepare(
      `SELECT COALESCE(CAST(sl.product_id AS TEXT), sl.evotor_product_uuid, sl.name_snapshot) key,
              COALESCE(MAX(p.name), MAX(sl.name_snapshot), '—') name,
              COALESCE(MAX(c.name), 'Без группы') category,
              COALESCE(sl.local_day, date(sl.closed_at/1000, 'unixepoch')) day,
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
        GROUP BY key, day
        HAVING SUM(sl.qty) <> 0
        ORDER BY key, day`,
    )
    .all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as DayRow[]

  const storeUuid = ctx.stores.length === 1 ? ctx.stores[0] : ''
  const now = Date.now()
  const resolveCache = new Map<string, { pid: number | null; unit: number | null; source: ProductCostSource; details?: Record<string, unknown> }>()

  const resolveFor = (r: DayRow) => {
    let pid = r.productId ?? (/^\d+$/.test(r.key) ? Number(r.key) : null)
    if (pid == null) {
      const byProduct = db.prepare(`SELECT id FROM products WHERE lower(trim(name))=lower(trim(?)) LIMIT 1`).get(r.name) as { id: number } | undefined
      if (byProduct) pid = byProduct.id
    }
    if (pid == null) {
      const byCard = db
        .prepare(`SELECT product_id AS id FROM tech_cards WHERE lower(trim(name))=lower(trim(?)) AND product_id IS NOT NULL AND status='active' LIMIT 1`)
        .get(r.name) as { id: number | null } | undefined
      if (byCard?.id != null) pid = byCard.id
    }
    const at = dayEndMs(r.day, ctx.range.toMs, now, ctx.tz, ctx.dayStartHour)
    const cacheKey = `${pid ?? 'none'}|${storeUuid}|${at}`
    const cached = resolveCache.get(cacheKey)
    if (cached) return cached
    const res = pid == null
      ? { unitCostKop: null, source: 'missing' as ProductCostSource }
      : resolveProductUnitCost(db, { productId: pid, storeUuid, at })
    const out = { unit: res.unitCostKop, source: res.source, details: res.details }
    resolveCache.set(cacheKey, { pid, ...out })
    return { pid, ...out }
  }

  const byKey = new Map<string, Agg>()
  for (const r of raw) {
    const res = resolveFor(r)
    let agg = byKey.get(r.key)
    if (!agg) {
      agg = {
        key: r.key, name: r.name, category: r.category, productId: res.pid,
        qty: 0, revenue: 0, cogs: 0, missing: false, sources: new Set(),
      }
      byKey.set(r.key, agg)
    }
    agg.qty += Number(r.qty) || 0
    agg.revenue += Number(r.revenue) || 0
    agg.sources.add(res.source)
    if (res.unit == null) {
      agg.missing = true
    } else {
      agg.cogs += Math.round(res.unit * Number(r.qty))
      if (!agg.details && res.details) agg.details = res.details
    }
  }

  const base = [...byKey.values()].map((a) => {
    const missing = a.missing
    const cogs = missing ? null : a.cogs
    const source: ProductCostSource = missing
      ? 'missing'
      : a.sources.size > 1
        ? 'mixed'
        : ([...a.sources][0] ?? 'missing')
    return {
      key: a.key,
      productId: a.productId,
      name: a.name,
      category: a.category,
      qty: a.qty,
      revenue: a.revenue,
      unitCost: missing || a.qty === 0 ? null : Math.round(a.cogs / a.qty),
      avgSalePrice: a.qty ? Math.round(a.revenue / a.qty) : 0,
      cost: cogs,
      profit: cogs == null ? null : a.revenue - cogs,
      marginPct: cogs == null || a.revenue === 0 ? null : Math.round(((a.revenue - cogs) / a.revenue) * 1000) / 10,
      markupPct: cogs == null || cogs === 0 ? null : Math.round(((a.revenue - cogs) / cogs) * 1000) / 10,
      costSource: source,
      costDetails: a.details,
      missing,
    }
  })

  const totalRevenue = base.reduce((s, r) => s + r.revenue, 0)
  const pricedRevenue = base.filter((r) => !r.missing).reduce((s, r) => s + r.revenue, 0)
  const unpricedRevenue = totalRevenue - pricedRevenue
  const fefo = fefoCogsForRange(db, ctx)
  const useFefo = fefo.available && fefo.cogsKop != null && fefo.missingCostMovements === 0 && fefo.movements > 0
  const totalCost = useFefo
    ? Math.round(Number(fefo.cogsKop))
    : base.reduce((s, r) => s + (r.cost ?? 0), 0)
  const grossProfit = pricedRevenue - totalCost
  const complete = base.every((r) => !r.missing)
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
      marginPct: complete ? (pricedRevenue > 0 ? Math.round((grossProfit / pricedRevenue) * 1000) / 10 : null) : null,
      knownMarginPct: pricedRevenue > 0 ? Math.round((grossProfit / pricedRevenue) * 1000) / 10 : null,
      costCoveragePct: totalRevenue > 0 ? Math.round((pricedRevenue / totalRevenue) * 1000) / 10 : null,
      complete,
      cogsBasis: useFefo ? 'fefo' : 'product_resolver',
      cogsCoveragePct: useFefo ? 100 : null,
      rows: list.length,
      rowsWithoutCost: unknown.length,
    },
    rows: known.slice(0, ctx.limit),
    rowsWithoutCost: unknown.slice(0, ctx.limit),
  }
}
