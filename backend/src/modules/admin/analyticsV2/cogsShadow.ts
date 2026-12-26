/** Диагностика себестоимости: FEFO COGS авторитетен, техкарточный resolver - диагностический. */
import type Database from 'better-sqlite3'
import { margin } from './margin'
import { fefoCogsForRange } from './fefoCogs'

export function cogsShadow(db: Database.Database, ctx: { range: { fromMs: number; toMs: number } } & Parameters<typeof margin>[1]) {
  const m = margin(db, ctx)
  const fefo = fefoCogsForRange(db, ctx)
  const techCogs = m.totals.complete ? m.totals.cost : null
  const diffKop = techCogs != null && fefo.cogsKop != null ? fefo.cogsKop - techCogs : null
  const diffPct = diffKop != null && techCogs && techCogs !== 0 ? Math.round((diffKop / techCogs) * 1000) / 10 : null
  return {
    cogsBasis: 'fefo' as const,
    authoritative: {
      source: 'fefo' as const,
      cogsKop: fefo.cogsKop,
      complete: fefo.available && fefo.cogsKop != null && fefo.missingCostMovements === 0 && fefo.movements > 0,
    },
    techcard: {
      cogsKop: techCogs,
      complete: m.totals.complete,
      costCoveragePct: m.totals.costCoveragePct,
      rowsWithoutCost: m.totals.rowsWithoutCost,
      diagnostic: true as const,
    },
    fefo: { ...fefo, authoritative: true as const },
    diffKop,
    diffPct,
  }
}
