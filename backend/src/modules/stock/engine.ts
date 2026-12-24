import type Database from 'better-sqlite3'
import { consumeFefo, type ConsumeFefoInput } from '../admin/stockFefo'
import {
  DOCUMENT_TYPES,
  documentSchema,
  type Document as EvotorDocument,
  type DocumentType,
} from '../../integrations/evotor/contracts'

export type StockExceptionCode =
  | 'product_not_linked'
  | 'no_norms'
  | 'negative_stock'
  | 'unknown_cost'
  | 'invalid_direct_recipe'
  | 'evotor_contract_mismatch'
  | 'evotor_stock_doc_external'

export type StockExceptionInput = {
  code: StockExceptionCode
  docType?: string | null
  docId?: string | number | null
  storeUuid?: string | null
  stockItemId?: number | null
  productUuid?: string | null
  details?: unknown
  now?: number
}

export type StockExceptionRow = {
  id: number
  code: StockExceptionCode
  docType: string | null
  docId: string | null
  storeUuid: string | null
  stockItemId: number | null
  productUuid: string | null
  details: unknown
  status: 'open' | 'resolved' | 'ignored'
  createdAt: number
  resolvedAt: number | null
  resolvedBy: string | null
  resolutionNote: string | null
}

export type StockReconciliation = {
  ok: boolean
  checkedItems: number
  discrepancies: Array<{
    stockItemId: number
    movementQty: number
    batchQty: number
    diff: number
  }>
  negativeBalances: Array<{ stockItemId: number; qty: number }>
}

const EXCEPTION_TABLE_SQL = `CREATE TABLE IF NOT EXISTS stock_exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  doc_type TEXT,
  doc_id TEXT,
  store_uuid TEXT,
  stock_item_id INTEGER,
  product_uuid TEXT,
  details_json TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  resolution_note TEXT
)`

/** Single transactional entry point for stock-side operations. */
export class StockEngine {
  constructor(private readonly db: Database.Database) {
    this.ensureExceptionTable()
  }

  private ensureExceptionTable(): void {
    try {
      this.db.exec(EXCEPTION_TABLE_SQL)
    } catch { /* minimal test DBs may be read-only */ }
  }

  /** FEFO consume + explicit negative-stock exception instead of silent loss. */
  consumeFefo(input: ConsumeFefoInput): { shortage: number } {
    const shortage = consumeFefo(this.db, input)
    if (shortage > 1e-9) {
      this.recordException({
        code: 'negative_stock',
        docType: input.docType,
        docId: input.docId,
        storeUuid: input.storeUuid,
        stockItemId: input.stockItemId,
        details: { shortage, kind: input.kind },
        now: input.now,
      })
    }
    return { shortage }
  }

  recordException(input: StockExceptionInput): number | null {
    this.ensureExceptionTable()
    const t = input.now ?? Date.now()
    try {
      const r = this.db.prepare(
        `INSERT INTO stock_exceptions(code, doc_type, doc_id, store_uuid, stock_item_id, product_uuid, details_json, status, created_at)
         VALUES(?,?,?,?,?,?,?, 'open', ?)`,
      ).run(
        input.code,
        input.docType ?? null,
        input.docId == null ? null : String(input.docId),
        input.storeUuid ?? null,
        input.stockItemId ?? null,
        input.productUuid ?? null,
        input.details == null ? null : JSON.stringify(input.details),
        t,
      )
      return Number(r.lastInsertRowid)
    } catch {
      return null
    }
  }

  listExceptions(status: 'open' | 'resolved' | 'ignored' = 'open'): StockExceptionRow[] {
    this.ensureExceptionTable()
    try {
      const rows = this.db.prepare(
        `SELECT id, code, doc_type AS docType, doc_id AS docId, store_uuid AS storeUuid,
                stock_item_id AS stockItemId, product_uuid AS productUuid, details_json AS detailsJson,
                status, created_at AS createdAt, resolved_at AS resolvedAt,
                resolved_by AS resolvedBy, resolution_note AS resolutionNote
         FROM stock_exceptions WHERE status=? ORDER BY created_at DESC, id DESC LIMIT 500`,
      ).all(status) as Array<Record<string, unknown>>
      return rows.map((r) => ({
        id: Number(r.id),
        code: String(r.code) as StockExceptionCode,
        docType: (r.docType as string | null) ?? null,
        docId: (r.docId as string | null) ?? null,
        storeUuid: (r.storeUuid as string | null) ?? null,
        stockItemId: r.stockItemId == null ? null : Number(r.stockItemId),
        productUuid: (r.productUuid as string | null) ?? null,
        details: parseDetails(r.detailsJson),
        status: r.status as StockExceptionRow['status'],
        createdAt: Number(r.createdAt),
        resolvedAt: r.resolvedAt == null ? null : Number(r.resolvedAt),
        resolvedBy: (r.resolvedBy as string | null) ?? null,
        resolutionNote: (r.resolutionNote as string | null) ?? null,
      }))
    } catch {
      return []
    }
  }

  resolveException(id: number, actor: string, status: 'resolved' | 'ignored' = 'resolved', note?: string): boolean {
    this.ensureExceptionTable()
    const r = this.db.prepare(
      `UPDATE stock_exceptions SET status=?, resolved_at=?, resolved_by=?, resolution_note=? WHERE id=? AND status='open'`,
    ).run(status, Date.now(), actor, note ?? null, id)
    return r.changes > 0
  }

  /** Compare immutable movement ledger with batch projections; never mutates history. */
  reconcile(storeUuid?: string | null): StockReconciliation {
    const storeSql = storeUuid == null ? '' : ' WHERE COALESCE(store_uuid, \'\') = ?'
    const args = storeUuid == null ? [] : [storeUuid]
    const movementRows = this.db.prepare(
      `SELECT stock_item_id AS stockItemId, COALESCE(SUM(qty), 0) AS qty FROM stock_movements${storeSql} GROUP BY stock_item_id`,
    ).all(...args) as Array<{ stockItemId: number; qty: number }>
    const batchRows = this.db.prepare(
      `SELECT stock_item_id AS stockItemId, COALESCE(SUM(qty_left), 0) AS qty FROM stock_batches${storeSql} GROUP BY stock_item_id`,
    ).all(...args) as Array<{ stockItemId: number; qty: number }>
    const byItem = new Map<number, { movementQty: number; batchQty: number }>()
    for (const row of movementRows) {
      const current = byItem.get(Number(row.stockItemId)) ?? { movementQty: 0, batchQty: 0 }
      current.movementQty = Number(row.qty) || 0
      byItem.set(Number(row.stockItemId), current)
    }
    for (const row of batchRows) {
      const current = byItem.get(Number(row.stockItemId)) ?? { movementQty: 0, batchQty: 0 }
      current.batchQty = Number(row.qty) || 0
      byItem.set(Number(row.stockItemId), current)
    }
    const discrepancies: StockReconciliation['discrepancies'] = []
    const negativeBalances: StockReconciliation['negativeBalances'] = []
    for (const [stockItemId, value] of byItem) {
      const diff = value.movementQty - value.batchQty
      if (Math.abs(diff) > 1e-6) discrepancies.push({ stockItemId, ...value, diff })
      if (value.movementQty < -1e-6) negativeBalances.push({ stockItemId, qty: value.movementQty })
    }
    return { ok: discrepancies.length === 0 && negativeBalances.length === 0, checkedItems: byItem.size, discrepancies, negativeBalances }
  }
}

function parseDetails(value: unknown): unknown {
  if (typeof value !== 'string' || !value) return null
  try { return JSON.parse(value) } catch { return null }
}

export type ParsedEvotorDocument =
  | { ok: true; document: EvotorDocument; raw: Record<string, unknown> }
  | { ok: false; error: string; raw: Record<string, unknown> }

/** Parse raw Cloud document with the canonical contract; raw stays available on failure. */
export function parseEvotorDocument(raw: unknown): ParsedEvotorDocument {
  const rawRecord = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), raw: rawRecord }
  }
  return { ok: true, document: parsed.data, raw: rawRecord }
}

/**
 * Policy for Evotor stock documents. `journal-only` documents are still persisted
 * and reconciled; they are never silently discarded.
 */
export type EvotorStockPolicy = 'ingest' | 'journal_only' | 'cash_only'
export function evotorStockPolicy(type: DocumentType): EvotorStockPolicy {
  if (type === 'SELL' || type === 'PAYBACK' || type === 'CORRECTION') return 'ingest'
  if (type === 'ACCEPT' || type === 'RETURN' || type === 'WRITE_OFF' || type === 'INVENTORY'
    || type === 'REVALUATION' || type === 'OPEN_TARE' || type === 'BUY' || type === 'BUYBACK') return 'journal_only'
  return 'cash_only'
}

export { DOCUMENT_TYPES }
export type { DocumentType }
