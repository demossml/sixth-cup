/**
 * Склад для документов Эвотора. Единственная точка входа склада на чеке:
 * вызывается из `PollService` после лояльности, поэтому сырьё списывается
 * и на чеках без карты (Q-01), а ошибки склада не откатывают лояльность (D-04).
 */
import type Database from 'better-sqlite3'
import { sellInternals as s } from './SellHandler'
import {
  restoreByPayback,
  writeOffSellByNorms,
  type RestoreResult,
  type WriteOffResult,
} from '../../../modules/admin/stockWriteOff'
import { recordSalesForDocument, type RecordSalesResult } from '../../../modules/admin/salesLines'
import { StockEngine } from '../../../modules/stock/engine'
import { log } from '../../../lib/logBuffer'

export type StockApplyResult =
  | ({ kind: 'sell' } & WriteOffResult)
  | ({ kind: 'payback' } & RestoreResult)
  | { kind: 'skipped'; reason: string }

/**
 * Запись отчётных продаж (`sales_lines`), изолированная от склада и лояльности.
 *
 * Продажа — факт чека, поэтому пишется до списания: если склад упадёт, выручка всё равно
 * попадёт в отчёты. Ошибка отчёта логируется и **не** пробрасывается наружу — ровно так же
 * `PollService` изолирует склад от лояльности (D-04).
 */
function recordSalesSafely(
  db: Database.Database,
  storeUuid: string,
  docId: string,
  doc: Record<string, unknown>,
  recordSales: (db: Database.Database, storeUuid: string, doc: Record<string, unknown>) => RecordSalesResult,
): void {
  try {
    const res = recordSales(db, storeUuid, doc)
    if (res.inserted > 0) {
      log.info('evotor sales recorded', { doc: s.documentIdOf(doc)?.slice(0, 8), inserted: res.inserted })
    }
  } catch (e) {
    log.warn('evotor sales report failed', { doc: docId.slice(0, 8), error: String(e).slice(0, 200) })
  }
}

export function applyStockForDocument(
  db: Database.Database,
  storeUuid: string,
  doc: Record<string, unknown>,
  deps: { recordSales?: (db: Database.Database, storeUuid: string, doc: Record<string, unknown>) => RecordSalesResult } = {},
): StockApplyResult {
  const type = String(doc.type ?? '')
  const docId = s.documentIdOf(doc)
  if (!docId) return { kind: 'skipped', reason: 'no_doc_id' }

  const positions = s
    .transactions(doc)
    .map((tx) => ({ productUuid: s.productUuid(tx), qty: s.qty(tx) }))
    .filter((p) => p.productUuid && p.qty > 0)

  if (type === 'SELL') {
    // P03: сначала факт продажи (отчёт), затем списание. Порядок важен: ошибка отчёта
    // не должна отменять склад, а падение склада не должно терять выручку.
    const recordSales = deps.recordSales
      ?? ((d: Database.Database, st: string, dc: Record<string, unknown>) => recordSalesForDocument(d as never, st, dc))
    recordSalesSafely(db, storeUuid, docId, doc, recordSales)
    const result = writeOffSellByNorms(db, storeUuid, docId, positions)
    if (result.skippedNoProduct > 0 || result.skippedNoNorms > 0 || result.skippedModeNone > 0) {
      const engine = new StockEngine(db)
      if (result.skippedNoProduct > 0) {
        engine.recordException({
          code: 'product_not_linked',
          docType: 'evotor_sell',
          docId,
          storeUuid,
          details: { count: result.skippedNoProduct },
        })
      }
      if (result.skippedNoNorms > 0) {
        engine.recordException({
          code: 'no_norms',
          docType: 'evotor_sell',
          docId,
          storeUuid,
          details: { count: result.skippedNoNorms },
        })
      }
      if (result.skippedModeNone > 0) {
        engine.recordException({
          code: 'evotor_stock_doc_external',
          docType: 'evotor_sell',
          docId,
          storeUuid,
          details: { count: result.skippedModeNone, reason: 'recipe_mode_none' },
        })
      }
    }
    if (result.skippedDirectInvalid > 0) {
      log.warn('evotor direct recipe invalid', { doc: docId.slice(0, 8), products: result.invalidDirectProductIds })
      try {
        db.prepare(`INSERT INTO disputes(kind, details, created_at) VALUES(?,?,?)`).run(
          'stock_writeoff_failed',
          `direct recipe invalid: doc ${docId.slice(0, 8)} products ${result.invalidDirectProductIds.join(',')}`,
          Date.now(),
        )
      } catch { /* minimal test DB may not have disputes */ }
    }
    return { kind: 'sell', ...result }
  }
  if (type === 'PAYBACK') {
    const baseId = s.baseDocumentIdOf(doc)
    if (!baseId) return { kind: 'skipped', reason: 'no_base_document' }
    return { kind: 'payback', ...restoreByPayback(db, storeUuid, docId, baseId, positions) }
  }
  return { kind: 'skipped', reason: `type_${type}` }
}
