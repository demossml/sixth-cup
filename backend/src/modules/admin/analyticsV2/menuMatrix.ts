import type Database from 'better-sqlite3'
import { margin } from './margin'
import { products } from './reports'
import type { Ctx } from './query'

function median(values: number[]): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function menuMatrix(db: Database.Database, ctx: Ctx) {
  const p = products(db, { ...ctx, limit: 5000 })
  const m = margin(db, { ...ctx, limit: 5000 })
  const marginByKey = new Map(m.rows.map((r) => [r.key, r]))
  const withCost = p.rows.filter((r) => marginByKey.get(r.key)?.cost != null)
  const qtyMedian = median(withCost.map((r) => r.qty))
  const revenueMedian = median(withCost.map((r) => r.revenue))
  const marginMedian = median(withCost.map((r) => marginByKey.get(r.key)?.marginPct ?? 0).filter((x) => Number.isFinite(x)))
  const totalQty = p.rows.reduce((s, r) => s + Math.max(0, r.qty), 0)
  const rows = p.rows.map((r) => {
    const mr = marginByKey.get(r.key)
    const cost = mr?.cost ?? null
    const profit = cost == null ? null : r.revenue - cost
    const marginPct = cost == null || r.revenue === 0 ? null : Math.round((profit! / r.revenue) * 1000) / 10
    const quadrant = marginPct == null
      ? null
      : r.qty >= qtyMedian && marginPct >= marginMedian ? 'star'
      : r.qty >= qtyMedian ? 'plowhorse'
      : marginPct >= marginMedian ? 'puzzle'
      : 'dog'
    return {
      key: r.key, name: r.name, category: r.category, qty: r.qty, revenueKop: r.revenue,
      costKop: cost, profitKop: profit, marginPct,
      popularityPct: totalQty > 0 ? Math.round((Math.max(0, r.qty) / totalQty) * 1000) / 10 : 0,
      quadrant,
    }
  })
  return {
    thresholds: { qtyMedian, marginMedian, revenueMedian },
    rows,
    rowsWithoutCost: m.rowsWithoutCost.map((r) => ({
      key: r.key, name: r.name, category: r.category, qty: r.qty, revenueKop: r.revenue,
    })),
  }
}
