import type Database from 'better-sqlite3'
import { log, shortId } from '../../../lib/logBuffer'
import { ingestCashDocument } from './cashIngest'
import { ingestSalesDocument } from '../../../modules/admin/analyticsV2/ingest'

type Doc = Record<string, unknown>
type CashClient = {
  getDocuments: (storeId: string, since: string, until: string, types?: string, cursor?: string) => Promise<unknown>
}

const BACKFILL_TYPES = ['OPEN_SESSION','CLOSE_SESSION','CASH_INCOME','CASH_OUTCOME','SELL','PAYBACK'].join(',')

function asArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object') {
    const o = raw as { items?: unknown; data?: unknown }
    if (Array.isArray(o.items)) return o.items
    if (Array.isArray(o.data)) return o.data
  }
  return []
}

function pagingCursor(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const p = (raw as { paging?: { next_cursor?: unknown } }).paging
  return typeof p?.next_cursor === 'string' && p.next_cursor ? p.next_cursor : undefined
}

export async function backfillCashDocuments(
  db: Database.Database,
  storeUuid: string,
  from: string,
  to: string,
  client: CashClient,
  opts: { actor?: string; now?: number; includeSales?: boolean } = {},
): Promise<{ ok: boolean; runId: number; seen: number; ingested: number; errors: number; reason?: string }> {
  const startedAt = opts.now ?? Date.now()
  const run = db.prepare(`
    INSERT INTO cash_backfill_runs(store_uuid,from_day,to_day,started_at,actor)
    VALUES(?,?,?,?,?)
  `).run(storeUuid, from, to, startedAt, opts.actor ?? 'admin')
  const runId = Number(run.lastInsertRowid)
  let seen = 0
  let ingested = 0
  let errors = 0
  let cursor: string | undefined
  try {
    for (let page = 0; page < 100; page++) {
      const raw = await client.getDocuments(storeUuid, from, to, BACKFILL_TYPES, cursor)
      const items = asArray(raw).map((x) => x as Doc)
      seen += items.length
      for (const doc of items) {
        try {
          const r = ingestCashDocument(db, storeUuid, doc, { now: opts.now ?? Date.now(), source: 'backfill' })
          if (r.ok) ingested++
          else if (r.reason !== 'unsupported_or_invalid_document') errors++
          if (opts.includeSales && (doc.type === 'SELL' || doc.type === 'PAYBACK')) {
            try { ingestSalesDocument(db, storeUuid, doc, { now: opts.now }) } catch { /* analytics/sales must not fail cash backfill */ }
          }
        } catch (e) {
          errors++
          log.warn('cash backfill doc failed', {
            store: shortId(storeUuid), doc: shortId(String(doc.uuid ?? doc.id ?? '?'), 8), error: String(e).slice(0, 160),
          })
        }
      }
      cursor = pagingCursor(raw)
      if (!cursor) break
    }
  } catch (e) {
    errors++
    db.prepare(`UPDATE cash_backfill_runs SET docs_seen=?,docs_ingested=?,errors=?,finished_at=? WHERE id=?`)
      .run(seen, ingested, errors, Date.now(), runId)
    log.error('cash backfill failed', { store: shortId(storeUuid), error: String(e).slice(0, 240) })
    return { ok: false, runId, seen, ingested, errors, reason: String(e) }
  }
  db.prepare(`UPDATE cash_backfill_runs SET docs_seen=?,docs_ingested=?,errors=?,finished_at=? WHERE id=?`)
    .run(seen, ingested, errors, Date.now(), runId)
  return { ok: errors === 0, runId, seen, ingested, errors }
}
