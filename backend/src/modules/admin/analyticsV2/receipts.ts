/** Чеки периода для разбора: список и карточка чека с позициями. Только чтение. */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'

export function receiptList(
  db: Database.Database,
  ctx: Ctx,
  opts: { day?: string; hour?: number | null; type?: 'SELL' | 'PAYBACK' | null; limit?: number } = {},
) {
  const sc = storeClause(ctx, 'r.store_uuid')
  const day = opts.day && /^\d{4}-\d{2}-\d{2}$/.test(opts.day) ? opts.day : null
  const hour = Number.isInteger(opts.hour) ? opts.hour! : null
  const type = opts.type ?? null
  const rows = db
    .prepare(
      `SELECT r.store_uuid storeUuid, COALESCE(s.name, r.store_uuid) storeName, r.doc_id docId, r.type,
              r.closed_at closedAt, r.net_kop netKop, r.discount_kop discountKop, r.qty, r.lines,
              r.card_id cardId, r.local_hour localHour, r.local_day localDay
         FROM sales_receipts r
         LEFT JOIN evotor_stores e ON e.store_uuid=r.store_uuid
         LEFT JOIN stores s ON s.id=e.local_store_id
        WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
          ${day ? 'AND r.local_day=?' : ''}
          ${hour != null ? 'AND r.local_hour=?' : ''}
          ${type ? 'AND r.type=?' : ''}
        ORDER BY r.closed_at DESC
        LIMIT ?`,
    )
    .all(
      ...[
        ctx.range.fromMs,
        ctx.range.toMs,
        ...sc.args,
        ...(day ? [day] : []),
        ...(hour != null ? [hour] : []),
        ...(type ? [type] : []),
        Math.min(opts.limit ?? 50, 200),
      ],
    ) as {
    storeUuid: string
    storeName: string
    docId: string
    type: string
    closedAt: number
    netKop: number
    discountKop: number
    qty: number
    lines: number
    cardId: string | null
    localHour: number
    localDay: string
  }[]
  return { rows }
}

export function receiptDetail(db: Database.Database, storeUuid: string, docId: string) {
  const head = db
    .prepare(
      `SELECT r.store_uuid storeUuid, COALESCE(s.name, r.store_uuid) storeName, r.doc_id docId, r.type,
              r.closed_at closedAt, r.net_kop netKop, r.discount_kop discountKop, r.qty, r.lines,
              r.card_id cardId, r.local_hour localHour, r.local_day localDay, r.base_doc_id baseDocId, r.device_uuid deviceUuid
         FROM sales_receipts r
         LEFT JOIN evotor_stores e ON e.store_uuid=r.store_uuid
         LEFT JOIN stores s ON s.id=e.local_store_id
        WHERE r.store_uuid=? AND r.doc_id=?`,
    )
    .get(storeUuid, docId) as Record<string, unknown> | undefined
  if (!head) return null
  const lines = db
    .prepare(
      `SELECT l.evotor_product_uuid productUuid, COALESCE(p.name, l.name_snapshot, '—') name,
              l.qty, l.sum_kopecks sumKop, l.unit_price_kop unitPriceKop, l.discount_kop discountKop
         FROM sales_lines l
         LEFT JOIN products p ON p.id=l.product_id
        WHERE l.store_uuid=? AND l.doc_id=?
        ORDER BY l.sum_kopecks DESC`,
    )
    .all(storeUuid, docId) as {
    productUuid: string
    name: string
    qty: number
    sumKop: number
    unitPriceKop: number | null
    discountKop: number
  }[]
  return { receipt: head, lines }
}
