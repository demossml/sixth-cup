/**
 * Запись фактов продаж из документа кассы (SELL / PAYBACK) в sales_receipts + sales_lines.
 * Не зависит от лояльности и склада; идемпотентна: повторный вызов даёт тот же результат.
 */
import type Database from 'better-sqlite3'
import { moneyScaleForStore, sellInternals } from '../../../integrations/evotor/processing/SellHandler'
import { getDayStartHour, tzForEvotorStore } from './settings'
import { localMinute, localParts } from './time'
import { effectiveSalesType } from '../../../integrations/evotor/documentTypes'
import { emitEvent } from '../../external/webhooks'

type Doc = Record<string, unknown>

export const SALES_PARSER_VERSION = 2

export type IngestResult = { ok: boolean; reason?: string; docId?: string; netKop?: number }

function closeMs(doc: Doc): number {
  const raw = doc.closeDate ?? doc.close_date
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000
  if (typeof raw === 'string') {
    const t = Date.parse(raw.replace(' ', 'T'))
    if (!Number.isNaN(t)) return t
  }
  return Date.now()
}

export function ingestSalesDocument(db: Database.Database, storeUuid: string, doc: Doc, opts: { now?: number } = {}): IngestResult {
  const type = effectiveSalesType(doc)
  if (!type) return { ok: false, reason: 'type' }
  const si = sellInternals
  const docId = si.documentIdOf(doc)
  if (!docId) return { ok: false, reason: 'no_id' }

  const txs = si.transactions(doc)
  const scale = moneyScaleForStore(db, storeUuid)
  const positions = si.positionsOf(txs)

  const sign = type === 'PAYBACK' ? -1 : 1
  const amount = si.amountKopecks(doc, txs, scale)
  const closedAt = closeMs(doc)
  const tz = tzForEvotorStore(db, storeUuid)
  const lp = localParts(closedAt, tz, getDayStartHour(db))
  const minute = localMinute(closedAt, tz)

  type Agg = { uuid: string; name: string; qty: number; sum: number; disc: number; unit: number }
  const byProduct = new Map<string, Agg>()
  let qtyTotal = 0
  let discTotal = 0
  for (const tx of positions) {
    const uuid = si.productUuid(tx)
    if (!uuid) continue
    const q = si.qty(tx)
    const gross = si.toKopecks(si.number(tx.sum), scale)
    const net = si.toKopecks(si.number(tx.resultSum ?? tx.result_sum ?? tx.sum), scale)
    const disc = Math.max(0, gross - net)
    const a = byProduct.get(uuid) ?? { uuid, name: si.positionName(tx) ?? String(tx.commodityName ?? tx.name ?? ''), qty: 0, sum: 0, disc: 0, unit: si.toKopecks(si.number(tx.price ?? tx.resultPrice ?? tx.result_price), scale) }
    a.qty += q
    a.sum += net
    a.disc += disc
    byProduct.set(uuid, a)
    qtyTotal += q
    discTotal += disc
  }

  const sc = si.getSc(doc)
  const cardId = sc ? sc.c : null
  const cups = si.cupsForDocument(db, storeUuid, txs)
  const base = type === 'PAYBACK' ? si.baseDocumentIdOf(doc) || null : null
  const now = opts.now ?? Date.now()

  const run = db.transaction(() => {
    db.prepare(
      `INSERT INTO sales_receipts(store_uuid,doc_id,type,sign,closed_at,local_day,local_hour,local_minute,local_dow,net_kop,discount_kop,qty,cups,lines,device_uuid,session_id,card_id,base_doc_id,channel,created_at,parser_version)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'kassa',?,?)
       ON CONFLICT(store_uuid,doc_id) DO UPDATE SET
         type=excluded.type, sign=excluded.sign, closed_at=excluded.closed_at, local_day=excluded.local_day,
         local_hour=excluded.local_hour, local_minute=excluded.local_minute, local_dow=excluded.local_dow, net_kop=excluded.net_kop,
         discount_kop=excluded.discount_kop, qty=excluded.qty, cups=excluded.cups, lines=excluded.lines,
         device_uuid=excluded.device_uuid, session_id=excluded.session_id, card_id=excluded.card_id,
         base_doc_id=excluded.base_doc_id, parser_version=excluded.parser_version`,
    ).run(
      storeUuid, docId, type, sign, closedAt, lp.day, lp.hour, minute, lp.dow,
      sign * amount, sign * discTotal, sign * qtyTotal, sign * cups, byProduct.size,
      (doc.deviceUuid ?? doc.device_id ?? null) as string | null,
      (doc.sessionUuid ?? doc.session_id ?? null) as string | null,
      cardId, base, now, SALES_PARSER_VERSION,
    )
    // A4: строки без UUID пишет P03 (salesLines.ts) под ключом `noid:<i>` — их не трогаем,
    // иначе отчёт по позициям потеряет такие чеки. Перезаписываем только свои ключи.
    db.prepare(
      `DELETE FROM sales_lines WHERE store_uuid=? AND doc_id=? AND evotor_product_uuid NOT LIKE 'noid:%'`,
    ).run(storeUuid, docId)
    const findProduct = db.prepare(
      `SELECT product_id AS id FROM evotor_products WHERE store_uuid=? AND evotor_uuid=?`,
    )
    const ins = db.prepare(
      `INSERT INTO sales_lines(store_uuid,doc_id,product_id,evotor_product_uuid,name_snapshot,qty,sum_kopecks,closed_at,unit_price_kop,discount_kop,local_day)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(store_uuid,doc_id,evotor_product_uuid) DO UPDATE SET
         product_id=excluded.product_id, name_snapshot=excluded.name_snapshot, qty=excluded.qty,
         sum_kopecks=excluded.sum_kopecks, closed_at=excluded.closed_at,
         unit_price_kop=excluded.unit_price_kop, discount_kop=excluded.discount_kop, local_day=excluded.local_day`,
    )
    for (const a of byProduct.values()) {
      const pid = (findProduct.get(storeUuid, a.uuid) as { id: number | null } | undefined)?.id ?? null
      ins.run(storeUuid, docId, pid, a.uuid, a.name, sign * a.qty, sign * a.sum, closedAt, a.unit, sign * a.disc, lp.day)
    }
  })
  run()
  try { emitEvent(db, { type: type === 'PAYBACK' ? 'receipt.refunded' : 'receipt.paid', storeUuid, data: { docId, type, netKop: sign * amount }, actor: { type: 'system' } }) } catch { /* webhook tables may not exist in old DB */ }
  return { ok: true, docId, netKop: sign * amount }
}
