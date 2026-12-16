import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { margin } from './margin'

export function stockSummary(db: Database.Database, ctx: Ctx) {
  try {
    const sc = storeClause(ctx, 'b.store_uuid')
    const items = db
      .prepare(
        `SELECT si.id, si.name, si.unit, si.min_qty AS minQty,
                COUNT(b.id) AS batchCount,
                COALESCE(SUM(b.qty_left),0) AS qty,
                COALESCE(SUM(b.qty_left * b.unit_cost_kop),0) AS valueKop
           FROM stock_items si
           LEFT JOIN stock_batches b ON b.stock_item_id=si.id ${sc.sql}
          WHERE si.active=1
          GROUP BY si.id ORDER BY valueKop DESC`,
      )
      .all(...sc.args) as { id: number; name: string; unit: string; minQty: number; batchCount: number; qty: number; valueKop: number }[]
    const now = ctx.now
    const soon = now + 3 * 86_400_000
    const expiring = db
      .prepare(
        `SELECT b.id, b.stock_item_id AS stockItemId, si.name, b.qty_left AS qty, b.qty_left AS qtyLeft, b.expires_at AS expiresAt
           FROM stock_batches b JOIN stock_items si ON si.id=b.stock_item_id
          WHERE b.qty_left>0 AND b.expires_at IS NOT NULL AND b.expires_at>=? AND b.expires_at<=? ${sc.sql}
          ORDER BY b.expires_at ASC LIMIT 20`,
      )
      .all(now, soon, ...sc.args) as { id: number; stockItemId: number; name: string; qty: number; qtyLeft: number; expiresAt: number }[]
    const expiringCount = Number((db
      .prepare(
        `SELECT COUNT(*) AS n FROM stock_batches b JOIN stock_items si ON si.id=b.stock_item_id
          WHERE b.qty_left>0 AND b.expires_at IS NOT NULL AND b.expires_at>=? AND b.expires_at<=? ${sc.sql}`,
      )
      .get(now, soon, ...sc.args) as { n: number } | undefined)?.n ?? 0) || 0
    const writeoffFailed24h = (() => {
      try {
        return Number((db.prepare(`SELECT COUNT(*) AS n FROM disputes WHERE kind='stock_writeoff_failed' AND created_at>=?`).get(now - 24 * 3_600_000) as { n: number }).n) || 0
      } catch { return 0 }
    })()
    const m = margin(db, ctx)
    const activeItems = items.filter((x) => Number(x.batchCount) > 0)
    const lowItems = activeItems.filter((x) => x.minQty > 0 && x.qty <= x.minQty).slice(0, 10)
    const negativeItems = activeItems.filter((x) => x.qty < 0).slice(0, 10)
    return {
      stockValueKop: items.reduce((s, x) => s + (Number(x.valueKop) || 0), 0),
      lowCount: activeItems.filter((x) => x.minQty > 0 && x.qty <= x.minQty).length,
      negativeCount: activeItems.filter((x) => x.qty < 0).length,
      expiringCount,
      writeoffFailed24h,
      lowItems,
      negativeItems,
      expiring,
      margin: {
        revenuePricedKop: m.totals.pricedRevenue,
        grossProfitKop: m.totals.grossProfit,
        marginPct: m.totals.marginPct,
        costCoveragePct: m.totals.costCoveragePct,
      },
    }
  } catch {
    return null
  }
}
