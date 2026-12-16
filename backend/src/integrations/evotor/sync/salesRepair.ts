import type Database from 'better-sqlite3'
import { log, shortId } from '../../../lib/logBuffer'
import { backfillCashDocuments } from '../cash/cashBackfill'
import { anyTokenConfigured, clientForStore } from '../tokenStore'
import { SALES_PARSER_VERSION } from '../../../modules/admin/analyticsV2/ingest'
import { tzForEvotorStore } from '../../../modules/admin/analyticsV2/settings'
import { localMinute } from '../../../modules/admin/analyticsV2/time'

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function diffDays(a: string, b: string): number {
  const x = Date.parse(`${a}T00:00:00Z`)
  const y = Date.parse(`${b}T00:00:00Z`)
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 86400000) : 0
}

/**
 * Одноразовое фоновое восстановление старых продаж/касс после обновления парсера.
 * Ищет строки с parser_version < текущей и перезагружает диапазоны из Evotor Cloud.
 */
export async function repairStaleSales(db: Database.Database): Promise<{ stores: number; runs: number; seen: number; salesIngested: number; errors: number }> {
  if (!anyTokenConfigured(db)) return { stores: 0, runs: 0, seen: 0, salesIngested: 0, errors: 0 }
  let rows: { storeUuid: string; minDay: string | null; maxDay: string | null }[] = []
  try {
    rows = db
      .prepare(
        `SELECT store_uuid AS storeUuid, MIN(local_day) AS minDay, MAX(local_day) AS maxDay
           FROM sales_receipts
          WHERE parser_version < ? AND local_day IS NOT NULL
          GROUP BY store_uuid`,
      )
      .all(SALES_PARSER_VERSION) as typeof rows
  } catch {
    return { stores: 0, runs: 0, seen: 0, salesIngested: 0, errors: 0 }
  }
  let runs = 0, seen = 0, salesIngested = 0, errors = 0
  for (const row of rows) {
    if (!row.minDay || !row.maxDay) continue
    let client
    try { client = clientForStore(db, row.storeUuid) } catch (e) {
      log.warn('sales repair skipped: no token', { store: shortId(row.storeUuid), error: String(e).slice(0, 120) })
      continue
    }
    let cursorDay = row.minDay
    while (cursorDay <= row.maxDay) {
      const total = diffDays(cursorDay, row.maxDay)
      const days = Math.min(90, Math.max(1, total + 1))
      const toExclusive = addDays(cursorDay, days)
      try {
        const r = await backfillCashDocuments(db, row.storeUuid, cursorDay, toExclusive, client, {
          actor: 'auto-repair', includeSales: true,
        })
        runs++
        seen += r.seen
        salesIngested += r.salesIngested
        errors += r.errors
        log.info('sales repair chunk', { store: shortId(row.storeUuid), from: cursorDay, to: toExclusive, seen: r.seen, sales: r.salesIngested, errors: r.errors })
      } catch (e) {
        errors++
        log.warn('sales repair chunk failed', { store: shortId(row.storeUuid), from: cursorDay, to: toExclusive, error: String(e).slice(0, 160) })
      }
      cursorDay = toExclusive
    }
  }
  if (runs) log.info('sales repair finished', { stores: rows.length, runs, seen, salesIngested, errors })
  return { stores: rows.length, runs, seen, salesIngested, errors }
}

/** Backfill local_minute для старых строк sales_receipts (30-минутные пики). */
export function backfillLocalMinute(db: Database.Database): { rows: number } {
  try {
    const rows = db.prepare(`SELECT store_uuid storeUuid, doc_id docId, closed_at closedAt FROM sales_receipts WHERE local_minute=0 AND closed_at IS NOT NULL`).all() as { storeUuid: string; docId: string; closedAt: number }[]
    if (!rows.length) return { rows: 0 }
    const upd = db.prepare(`UPDATE sales_receipts SET local_minute=? WHERE store_uuid=? AND doc_id=?`)
    let changed = 0
    const tx = db.transaction(() => {
      for (const r of rows) {
        const m = localMinute(Number(r.closedAt), tzForEvotorStore(db, r.storeUuid))
        if (m !== 0) { upd.run(m, r.storeUuid, r.docId); changed++ }
      }
    })
    tx()
    if (changed) log.info('local_minute backfill finished', { rows: changed })
    return { rows: changed }
  } catch (e) {
    log.warn('local_minute backfill failed', { error: String(e).slice(0, 160) })
    return { rows: 0 }
  }
}
