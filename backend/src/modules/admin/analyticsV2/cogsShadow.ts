/** Shadow-сравнение себестоимости: техкарточный resolver vs фактический FEFO-COGS. */
import type Database from 'better-sqlite3'
import { margin } from './margin'
import { storeClause, type Ctx } from './query'

export function cogsShadow(db: Database.Database, ctx: Ctx) {
  const m = margin(db, ctx)
  const sc = storeClause(ctx, 'sm.store_uuid')
  let fefo: { available: boolean; cogsKop: number | null; movements: number; missingCostMovements: number; reason?: string }
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n,
                COALESCE(SUM(CASE WHEN sm.cogs_kop IS NULL THEN 1 ELSE 0 END), 0) AS missing,
                COALESCE(SUM(sm.cogs_kop), 0) AS cogs
           FROM stock_movements sm
          WHERE sm.created_at >= ? AND sm.created_at < ?
            AND sm.doc_type IN ('evotor_sell', 'evotor_payback') ${sc.sql}`,
      )
      .get(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { n: number; missing: number; cogs: number }
    const missing = Number(row?.missing ?? 0)
    const cogsKop = missing > 0 ? null : -Math.round(Number(row?.cogs ?? 0))
    fefo = {
      available: true,
      cogsKop,
      movements: Number(row?.n ?? 0),
      missingCostMovements: missing,
    }
  } catch (e) {
    fefo = {
      available: false,
      cogsKop: null,
      movements: 0,
      missingCostMovements: 0,
      reason: e instanceof Error ? e.message : String(e),
    }
  }
  const techCogs = m.totals.complete ? m.totals.cost : null
  const diffKop = techCogs != null && fefo.cogsKop != null ? fefo.cogsKop - techCogs : null
  const diffPct = diffKop != null && techCogs && techCogs !== 0 ? Math.round((diffKop / techCogs) * 1000) / 10 : null
  return {
    techcard: {
      cogsKop: techCogs,
      complete: m.totals.complete,
      costCoveragePct: m.totals.costCoveragePct,
      rowsWithoutCost: m.totals.rowsWithoutCost,
    },
    fefo,
    diffKop,
    diffPct,
  }
}
