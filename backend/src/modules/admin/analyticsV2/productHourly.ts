import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { hourlyDemand } from './hourly'
import type { Range } from './time'

type Row = { hour: number; qty: number; revenueKop: number; checks: number }

function productRows(db: Database.Database, ctx: Ctx, productKey: string, r: Range): Map<number, Row> {
  const sc = storeClause(ctx, 'sr.store_uuid')
  const rows = db
    .prepare(
      `SELECT sr.local_hour AS hour,
              COALESCE(SUM(sl.qty),0) AS qty,
              COALESCE(SUM(sl.sum_kopecks),0) AS revenueKop,
              COUNT(DISTINCT sr.doc_id) AS checks
         FROM sales_lines sl JOIN sales_receipts sr ON sr.store_uuid=sl.store_uuid AND sr.doc_id=sl.doc_id
        WHERE (CAST(sl.product_id AS TEXT)=? OR sl.evotor_product_uuid=? OR LOWER(COALESCE(sl.name_snapshot,''))=LOWER(?))
          AND sr.closed_at>=? AND sr.closed_at<? ${sc.sql}
        GROUP BY sr.local_hour`,
    )
    .all(productKey, productKey, productKey, r.fromMs, r.toMs, ...sc.args) as Row[]
  return new Map(rows.map((x) => [Number(x.hour) || 0, {
    hour: Number(x.hour) || 0, qty: Number(x.qty) || 0,
    revenueKop: Number(x.revenueKop) || 0, checks: Number(x.checks) || 0,
  }]))
}

function productMeta(db: Database.Database, productKey: string): { id: string; name: string } {
  if (/^\d+$/.test(productKey)) {
    const row = db.prepare(`SELECT id, name FROM products WHERE id=?`).get(Number(productKey)) as { id: number; name: string } | undefined
    if (row) return { id: String(row.id), name: row.name }
  }
  const row = db.prepare(`SELECT name_snapshot AS name FROM sales_lines WHERE evotor_product_uuid=? OR LOWER(COALESCE(name_snapshot,''))=LOWER(?) ORDER BY id DESC LIMIT 1`).get(productKey, productKey) as { name: string | null } | undefined
  return { id: productKey, name: row?.name ?? productKey }
}

export function productHourly(db: Database.Database, ctx: Ctx, productKey: string, metric: 'qty' | 'revenue' | 'checks' = 'qty') {
  const cur = productRows(db, ctx, productKey, ctx.range)
  const make = (m: Map<number, Row>) => Array.from({ length: 24 }, (_, hour) => {
    const x = m.get(hour) ?? { hour, qty: 0, revenueKop: 0, checks: 0 }
    const value = metric === 'revenue' ? x.revenueKop : metric === 'checks' ? x.checks : x.qty
    return { ...x, value }
  })
  const hours = make(cur)
  let compareHours: Array<Row & { value: number }> | null = null
  if (ctx.compareRanges.length) {
    const maps = ctx.compareRanges.map((r) => productRows(db, ctx, productKey, r))
    const avg = new Map<number, Row>()
    for (let h = 0; h < 24; h++) {
      let qty = 0, revenueKop = 0, checks = 0
      for (const m of maps) {
        const x = m.get(h)
        if (x) { qty += x.qty; revenueKop += x.revenueKop; checks += x.checks }
      }
      const k = maps.length || 1
      avg.set(h, { hour: h, qty: Math.round(qty / k * 100) / 100, revenueKop: Math.round(revenueKop / k), checks: Math.round(checks / k) })
    }
    compareHours = make(avg)
  }
  const meta = productMeta(db, productKey)
  const openHours = hourlyDemand(db, ctx, 'checks').openHours
  const openSet = new Set(openHours)
  const openVals = hours.filter((h) => openSet.has(h.hour) && h.value > 0).map((h) => h.value)
  const avgOpen = openVals.length ? openVals.reduce((s, v) => s + v, 0) / openVals.length : 0
  const idleHours = hours
    .filter((h) => openSet.has(h.hour) && (h.value === 0 || (avgOpen > 0 && h.value <= avgOpen * 0.5)))
    .sort((a, b) => a.value - b.value || a.hour - b.hour)
    .slice(0, 3)
    .map((h) => h.hour)
  return {
    product: meta,
    metric,
    hours,
    compareHours,
    totalQty: hours.reduce((s, x) => s + x.qty, 0),
    totalRevenueKop: hours.reduce((s, x) => s + x.revenueKop, 0),
    peakHours: [...hours].filter((x) => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 3).map((x) => x.hour),
    idleHours,
  }
}

export function productsCompare(db: Database.Database, ctx: Ctx, keys: string[], metric: 'qty' | 'revenue' | 'checks' = 'qty') {
  const list = keys.slice(0, 3).map((key) => {
    const data = productHourly(db, ctx, key, metric)
    return { key, name: data.product.name, hours: data.hours.map((h) => ({ hour: h.hour, value: h.value })) }
  })
  return { metric, series: list }
}
