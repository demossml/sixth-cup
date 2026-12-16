/**
 * Дозаполнение sales_receipts из evotor_docs.raw_json (пока он хранится — до статуса PROCESSED).
 * Для старых чеков без raw_json нужен импорт из Эвотор Cloud (отдельный промпт).
 */
import type Database from 'better-sqlite3'
import { ingestSalesDocument } from './ingest'

export function backfillFromRaw(db: Database.Database, limit = 5000): { scanned: number; ingested: number; skippedNoRaw: number } {
  const rows = db
    .prepare(
      `SELECT d.store_uuid, d.raw_json FROM evotor_docs d
        WHERE d.type IN ('SELL','PAYBACK','CORRECTION')
          AND NOT EXISTS (SELECT 1 FROM sales_receipts s WHERE s.store_uuid=d.store_uuid AND s.doc_id=d.doc_id)
        LIMIT ?`,
    )
    .all(limit) as { store_uuid: string; raw_json: string | null }[]
  let ingested = 0
  let skippedNoRaw = 0
  for (const r of rows) {
    if (!r.raw_json) { skippedNoRaw++; continue }
    try {
      if (ingestSalesDocument(db, r.store_uuid, JSON.parse(r.raw_json)).ok) ingested++
    } catch { /* битый JSON пропускаем */ }
  }
  return { scanned: rows.length, ingested, skippedNoRaw }
}
