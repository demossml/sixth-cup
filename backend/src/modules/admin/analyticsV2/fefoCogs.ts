import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'

export type FefoCogs = {
  available: boolean
  cogsKop: number | null
  movements: number
  missingCostMovements: number
  reason?: string
}

/** FEFO COGS из складских движений за период. Это авторитетный источник для маржи. */
export function fefoCogsForRange(db: Database.Database, ctx: Ctx): FefoCogs {
  const sc = storeClause(ctx, 'sm.store_uuid')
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
    return {
      available: true,
      cogsKop: missing > 0 ? null : -Math.round(Number(row?.cogs ?? 0)),
      movements: Number(row?.n ?? 0),
      missingCostMovements: missing,
    }
  } catch (e) {
    return {
      available: false,
      cogsKop: null,
      movements: 0,
      missingCostMovements: 0,
      reason: e instanceof Error ? e.message : String(e),
    }
  }
}
