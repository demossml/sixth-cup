/**
 * P07: карточка позиции учёта — только чтение.
 *
 * Закрывает две дырки контракта, которых не было в API (остальное уже отдают
 * `/stock/snapshot` и `/stock/consumption`):
 *   • журнал движений одной позиции (`stock_movements`);
 *   • «где используется» — техкарты, в версиях которых есть эта позиция.
 *
 * Ничего не пишет, ничего не пересчитывает: суммы и движения берутся как есть.
 */
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'

type ItemRow = { id: number; name: string; kind: string | null; unit: string | null; active: number }

function itemOf(id: number): ItemRow | null {
  const row = db
    .prepare('SELECT id, name, kind, unit, active FROM stock_items WHERE id=?')
    .get(id) as ItemRow | undefined
  return row ?? null
}

const querySchema = z
  .object({
    limit: z.string().optional(),
    storeUuid: z.string().max(64).optional(),
  })
  .passthrough()

export const adminStockItemCard = new Hono()
  /**
   * Движения позиции: новые сверху. `docType`/`docId` позволяют открыть документ,
   * `note` — человеческое пояснение, `qty` со знаком (+ приход, − расход).
   */
  .get('/stock/items/:id/movements', zValidator('query', querySchema), (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректная позиция', 400)
    const item = itemOf(id)
    if (!item) throw bad('Позиция не найдена', 404)
    const q = c.req.valid('query') as { limit?: string; storeUuid?: string }
    const limit = Math.min(500, Math.max(1, Number(q.limit) || 100))
    const store = (q.storeUuid ?? '').trim() || null
    const rows = db
      .prepare(
        `SELECT id, created_at AS at, qty, kind, doc_type AS docType, doc_id AS docId,
                ref_doc_id AS refDocId, note, store_uuid AS storeUuid, batch_id AS batchId
           FROM stock_movements
          WHERE stock_item_id = ? ${store ? 'AND store_uuid = ?' : ''}
          ORDER BY created_at DESC, id DESC
          LIMIT ?`,
      )
      .all(...([id] as unknown[]).concat(store ? [store] : []).concat([limit])) as Record<string, unknown>[]
    const total = Number(
      (db.prepare('SELECT COUNT(*) AS n FROM stock_movements WHERE stock_item_id = ?').get(id) as { n: number }).n,
    )
    return c.json({
      ok: true,
      item: { id: item.id, name: item.name, kind: item.kind, unit: item.unit },
      movements: rows.map((r) => ({
        id: Number(r.id),
        at: Number(r.at),
        qty: Number(r.qty),
        kind: String(r.kind),
        docType: r.docType == null ? null : String(r.docType),
        docId: r.docId == null ? null : String(r.docId),
        refDocId: r.refDocId == null ? null : String(r.refDocId),
        note: r.note == null ? null : String(r.note),
        storeUuid: r.storeUuid == null ? null : String(r.storeUuid),
        batchId: r.batchId == null ? null : Number(r.batchId),
      })),
      total,
      limit,
    })
  })

  /**
   * Где используется: строки техкарт в **актуальной** версии (как в расчёте себестоимости),
   * плюс товар меню, к которому привязана карта. Только чтение.
   */
  .get('/stock/items/:id/usage', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректная позиция', 400)
    const item = itemOf(id)
    if (!item) throw bad('Позиция не найдена', 404)
    // Актуальная версия = последняя с valid_from <= now (семантика activeVersion в costTechCards).
    const rows = db
      .prepare(
        `SELECT c.id AS cardId, c.name AS cardName, c.kind AS cardKind,
                c.product_id AS productId, p.name AS productName,
                l.qty_brutto AS qtyBrutto, l.qty_netto AS qtyNetto,
                c.output_qty AS outputQty, c.output_unit AS outputUnit,
                c.status AS cardStatus
           FROM tech_card_lines l
           JOIN tech_card_versions v ON v.id = l.version_id
           JOIN tech_cards c ON c.id = v.card_id
           LEFT JOIN products p ON p.id = c.product_id
          WHERE l.stock_item_id = ?
            AND v.id = (
              SELECT v2.id FROM tech_card_versions v2
               WHERE v2.card_id = c.id AND v2.valid_from <= ?
               ORDER BY v2.valid_from DESC, v2.id DESC LIMIT 1
            )
          ORDER BY c.name COLLATE NOCASE`,
      )
      .all(id, Date.now()) as Record<string, unknown>[]
    return c.json({
      ok: true,
      item: { id: item.id, name: item.name, kind: item.kind, unit: item.unit },
      cards: rows.map((r) => ({
        cardId: Number(r.cardId),
        cardName: String(r.cardName),
        cardKind: String(r.cardKind ?? 'dish'),
        cardStatus: String(r.cardStatus ?? ''),
        productId: r.productId == null ? null : Number(r.productId),
        productName: r.productName == null ? null : String(r.productName),
        qtyBrutto: Number(r.qtyBrutto) || 0,
        qtyNetto: r.qtyNetto == null ? null : Number(r.qtyNetto),
        outputQty: Number(r.outputQty) || 1,
        outputUnit: r.outputUnit == null ? null : String(r.outputUnit),
      })),
    })
  })
