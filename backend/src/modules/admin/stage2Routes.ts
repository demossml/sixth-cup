import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { featureFlagEnabled } from '../../lib/featureFlags'
import { consumeFefo, consumeFefoDetailed, hasMovementCostColumns } from './stockFefo'
import { extractDocumentText } from '../ai/documents'
import { assertPeriodOpen } from './periodLocks'
import { localDayString } from '../../lib/businessDay'

const now = () => Date.now()
const requireFlag = (key: Parameters<typeof featureFlagEnabled>[1]) => {
  if (!featureFlagEnabled(db, key)) throw bad(`feature disabled: ${key}`, 403)
}
const strip = <T extends Record<string, unknown>>(r: T) => {
  const o: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) o[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v
  return o
}

function stage2InvoiceDate(raw: unknown, text: string, fallbackTs: number): string {
  const explicit = typeof raw === 'string' ? raw.trim() : ''
  let value = explicit
  if (!value) {
    const iso = /(?:дата|date)[^\d]{0,20}(\d{4})-(\d{2})-(\d{2})/i.exec(text)
    const dmY = /(?:дата|date)[^\d]{0,20}(\d{2})[./](\d{2})[./](\d{4})/i.exec(text)
    if (iso) value = `${iso[1]}-${iso[2]}-${iso[3]}`
    else if (dmY) value = `${dmY[3]}-${dmY[2]}-${dmY[1]}`
  }
  if (!value) return localDayString(fallbackTs)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad('invoice_date_invalid', 400)
  const d = new Date(`${value}T12:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw bad('invoice_date_invalid', 400)
  return value
}
const periodGuard = (storeUuid: string | null | undefined, at = now()) => {
  if (featureFlagEnabled(db, 'FEATURE_PERIOD_LOCKS')) assertPeriodOpen(db, storeUuid, localDayString(at))
}

export const adminStage2Routes = new Hono()
  .get('/supplier-price-lists', (c) => {
    requireFlag('FEATURE_PROCUREMENT_PRICE_LISTS')
    return c.json({ lists: (db.prepare(`SELECT * FROM supplier_price_lists ORDER BY id DESC LIMIT 100`).all() as Record<string, unknown>[]).map(strip) })
  })
  .post('/supplier-price-lists', zValidator('json', z.object({
    supplierId: z.number().int().positive(), storeUuid: z.string().max(80).nullable().optional(),
    validFrom: z.string().max(20).nullable().optional(), validTo: z.string().max(20).nullable().optional(),
    createdBy: z.string().max(80).optional(),
    items: z.array(z.object({
      stockItemId: z.number().int().positive().nullable().optional(), supplierSku: z.string().max(120).nullable().optional(),
      itemName: z.string().trim().min(1).max(200), unit: z.string().max(20).nullable().optional(),
      priceKop: z.number().int().min(0), minQty: z.number().positive().optional(),
    })).min(1).max(2000),
  })), (c) => {
    requireFlag('FEATURE_PROCUREMENT_PRICE_LISTS')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
    const t = now()
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO supplier_price_lists(supplier_id,store_uuid,valid_from,valid_to,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`).run(p.supplierId, p.storeUuid ?? null, p.validFrom ?? null, p.validTo ?? null, p.createdBy ?? 'admin', t, t)
      const listId = Number(info.lastInsertRowid)
      const ins = db.prepare(`INSERT INTO supplier_price_items(price_list_id,stock_item_id,supplier_sku,item_name,unit,price_kop,min_qty,created_at) VALUES(?,?,?,?,?,?,?,?)`)
      for (const it of p.items) {
        if (it.stockItemId && !db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(it.stockItemId)) throw bad(`Позиция склада ${it.stockItemId} не найдена`, 404)
        ins.run(listId, it.stockItemId ?? null, it.supplierSku ?? null, it.itemName, it.unit ?? null, it.priceKop, it.minQty ?? 1, t)
      }
      return listId
    })()
    const list = strip(db.prepare(`SELECT * FROM supplier_price_lists WHERE id=?`).get(id) as Record<string, unknown>)
    const items = (db.prepare(`SELECT * FROM supplier_price_items WHERE price_list_id=? ORDER BY id`).all(id) as Record<string, unknown>[]).map(strip)
    return c.json({ ok: true, list: { ...list, items } }, 201)
  })
  .get('/stop-list', (c) => {
    requireFlag('FEATURE_STOP_LIST')
    return c.json({ rows: (db.prepare(`SELECT * FROM product_stop_list WHERE cancelled_at IS NULL AND (active_to IS NULL OR active_to > ?) ORDER BY id DESC LIMIT 500`).all(now()) as Record<string, unknown>[]).map(strip) })
  })
  .post('/stop-list', zValidator('json', z.object({
    productId: z.number().int().positive(), storeUuid: z.string().max(80).nullable().optional(),
    reason: z.string().trim().min(1).max(300), activeFrom: z.number().int().optional(),
    activeTo: z.number().int().nullable().optional(), createdBy: z.string().max(80).optional(),
  })), (c) => {
    requireFlag('FEATURE_STOP_LIST')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM products WHERE id=?`).get(p.productId)) throw bad('Товар не найден', 404)
    const info = db.prepare(`INSERT INTO product_stop_list(product_id,store_uuid,reason,source,active_from,active_to,created_by,created_at) VALUES(?,?,?,'admin',?,?,?,?)`).run(p.productId, p.storeUuid ?? null, p.reason, p.activeFrom ?? now(), p.activeTo ?? null, p.createdBy ?? 'admin', now())
    return c.json({ ok: true, id: Number(info.lastInsertRowid) }, 201)
  })
  .post('/stop-list/:id/cancel', (c) => {
    requireFlag('FEATURE_STOP_LIST')
    const r = db.prepare(`UPDATE product_stop_list SET cancelled_at=? WHERE id=? AND cancelled_at IS NULL`).run(now(), Number(c.req.param('id')))
    if (!r.changes) throw bad('Запись стоп-листа не найдена', 404)
    return c.json({ ok: true })
  })
  .get('/inventory/:id/mobile', (c) => {
    const id = Number(c.req.param('id'))
    const doc = db.prepare(`SELECT * FROM inventory_docs WHERE id=?`).get(id) as Record<string, unknown> | undefined
    if (!doc) throw bad('Инвентаризация не найдена', 404)
    const lines = db.prepare(`SELECT l.*, si.name AS item_name, si.unit FROM inventory_lines l JOIN stock_items si ON si.id=l.stock_item_id WHERE l.doc_id=? ORDER BY si.name COLLATE NOCASE`).all(id) as Record<string, unknown>[]
    return c.json({ doc: strip(doc), lines: lines.map(strip) })
  })
  .post('/inventory/:id/mobile/fact', zValidator('json', z.object({ stockItemId: z.number().int().positive(), factQty: z.number().nonnegative() })), (c) => {
    requireFlag('FEATURE_INVENTORY_MOBILE')
    const id = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const doc = db.prepare(`SELECT status FROM inventory_docs WHERE id=?`).get(id) as { status: string } | undefined
    if (!doc) throw bad('Инвентаризация не найдена', 404)
    if (doc.status === 'posted' || doc.status === 'cancelled') throw bad('Документ закрыт', 400)
    const r = db.prepare(`UPDATE inventory_lines SET fact_qty=?, recount=0 WHERE doc_id=? AND stock_item_id=?`).run(p.factQty, id, p.stockItemId)
    if (!r.changes) throw bad('Строка инвентаризации не найдена', 404)
    db.prepare(`UPDATE inventory_docs SET status='counting', updated_at=? WHERE id=?`).run(now(), id)
    return c.json({ ok: true })
  })
  .get('/purchases/orders/:id/remaining', (c) => {
    requireFlag('FEATURE_PROCUREMENT_ORDERS_V2')
    const id = Number(c.req.param('id'))
    const order = db.prepare(`SELECT * FROM purchase_orders WHERE id=?`).get(id) as Record<string, unknown> | undefined
    if (!order) throw bad('Заказ не найден', 404)
    const lines = db.prepare(`SELECT l.*, i.name AS item_name, MAX(0, l.qty - l.received_qty) AS remaining FROM purchase_order_lines l JOIN stock_items i ON i.id=l.stock_item_id WHERE l.order_id=? ORDER BY l.id`).all(id) as Record<string, unknown>[]
    return c.json({ order: strip(order), lines: lines.map(strip) })
  })
  .post('/purchases/invoices/:id/acceptances', zValidator('json', z.object({
    notes: z.string().max(2000).nullable().optional(),
    lines: z.array(z.object({
      invoiceLineId: z.number().int().positive(), qty: z.number().positive(), unitCostKop: z.number().int().min(0).optional(),
      expiresAt: z.number().int().nullable().optional(), lotCode: z.string().max(120).nullable().optional(),
    })).min(1).max(500),
  })), (c) => {
    requireFlag('FEATURE_PROCUREMENT_PARTIAL_RECEIPT')
    const id = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const inv = db.prepare(`SELECT id, status, supplier_id AS supplierId, store_uuid AS storeUuid, order_id AS orderId,
      COALESCE(invoice_date, date(created_at / 1000, 'unixepoch', '+3 hours')) AS invoiceDate, created_at AS createdAt
      FROM purchase_invoices WHERE id=?`).get(id) as { id: number; status: string; supplierId: number; storeUuid: string | null; orderId: number | null; invoiceDate: string | null; createdAt: number } | undefined
    if (!inv) throw bad('Накладная не найдена', 404)
    if (inv.status === 'cancelled') throw bad('Накладная отменена', 400)
    if (inv.status !== 'draft') throw bad('Приёмка доступна только для черновика накладной', 409)
    const invDate = /^\d{4}-\d{2}-\d{2}$/.test(String(inv.invoiceDate ?? '')) ? String(inv.invoiceDate) : localDayString(Number(inv.createdAt))
    if (featureFlagEnabled(db, 'FEATURE_PERIOD_LOCKS')) assertPeriodOpen(db, inv.storeUuid, invDate)
    const t = now()
    const movementCost = hasMovementCostColumns(db)
    const acceptanceId = db.transaction(() => {
      const info = db.prepare(`INSERT INTO purchase_acceptances(invoice_id,store_uuid,notes,accepted_by,accepted_at,created_at) VALUES(?,?,?,?,?,?)`).run(id, inv.storeUuid, p.notes ?? null, 'admin', t, t)
      const accId = Number(info.lastInsertRowid)
      const byLine = new Map<number, { invoiceLineId: number; qty: number; unitCostKop?: number; expiresAt?: number | null; lotCode?: string | null }>()
      for (const l of p.lines) {
        const cur = byLine.get(l.invoiceLineId)
        if (cur) {
          if ((cur.unitCostKop ?? null) !== (l.unitCostKop ?? null) || (cur.expiresAt ?? null) !== (l.expiresAt ?? null) || (cur.lotCode ?? null) !== (l.lotCode ?? null)) {
            throw bad(`Дублирующаяся строка приёмки ${l.invoiceLineId} с разными параметрами`, 400)
          }
          cur.qty += l.qty
        } else {
          byLine.set(l.invoiceLineId, { invoiceLineId: l.invoiceLineId, qty: l.qty, unitCostKop: l.unitCostKop, expiresAt: l.expiresAt, lotCode: l.lotCode })
        }
      }
      for (const l of byLine.values()) {
        const row = db.prepare(`SELECT id, stock_item_id AS stockItemId, qty, unit_cost_kop AS unitCostKop, expires_at AS expiresAt, lot_code AS lotCode, order_line_id AS orderLineId FROM purchase_invoice_lines WHERE id=? AND invoice_id=?`).get(l.invoiceLineId, id) as { id: number; stockItemId: number; qty: number; unitCostKop: number; expiresAt: number | null; lotCode: string | null; orderLineId: number | null } | undefined
        if (!row) throw bad(`Строка накладной ${l.invoiceLineId} не найдена`, 404)
        const accepted = Number((db.prepare(`SELECT COALESCE(SUM(qty),0) AS q FROM purchase_acceptance_lines l JOIN purchase_acceptances a ON a.id=l.acceptance_id WHERE l.invoice_line_id=? AND a.status='posted'`).get(row.id) as { q: number }).q) || 0
        if (accepted + l.qty > row.qty + 1e-9) throw bad(`Приёмка больше остатка по строке ${row.id}`, 400)
        const qty = l.qty
        const unitCost = l.unitCostKop ?? row.unitCostKop
        const expiresAt = l.expiresAt ?? row.expiresAt
        const lotCode = l.lotCode ?? row.lotCode
        const b = db.prepare(`INSERT INTO stock_batches(stock_item_id,store_uuid,lot_code,qty_in,qty_left,unit_cost_kop,expires_at,supplier_id,source_type,source_id,created_at) VALUES(?,?,?,?,?,?,?,?,'purchase_acceptance',?,?)`).run(row.stockItemId, inv.storeUuid, lotCode, qty, qty, unitCost, expiresAt, inv.supplierId, accId, t)
        const batchId = Number(b.lastInsertRowid)
        db.prepare(`INSERT INTO purchase_acceptance_lines(acceptance_id,invoice_line_id,qty,unit_cost_kop,expires_at,lot_code,batch_id) VALUES(?,?,?,?,?,?,?)`).run(accId, row.id, qty, unitCost, expiresAt, lotCode, batchId)
        if (movementCost) db.prepare(`INSERT INTO stock_movements(stock_item_id,batch_id,store_uuid,qty,kind,doc_type,doc_id,note,created_at,unit_cost_kop,cogs_kop) VALUES(?,?,?,?,'purchase_in','purchase_acceptance',?,?,?,?,?)`).run(row.stockItemId, batchId, inv.storeUuid, qty, accId, 'Приход по приёмке', t, Math.round(unitCost), Math.round(unitCost * qty))
        else db.prepare(`INSERT INTO stock_movements(stock_item_id,batch_id,store_uuid,qty,kind,doc_type,doc_id,note,created_at) VALUES(?,?,?,?,'purchase_in','purchase_acceptance',?,?,?)`).run(row.stockItemId, batchId, inv.storeUuid, qty, accId, 'Приход по приёмке', t)
        db.prepare(`INSERT INTO stock_item_cost_history(stock_item_id,at,cost_kop,source,ref_id) VALUES(?,?,?,'invoice',?)`).run(row.stockItemId, t, unitCost, id)
        if (row.orderLineId) db.prepare(`UPDATE purchase_order_lines SET received_qty = received_qty + ? WHERE id=?`).run(qty, row.orderLineId)
      }
      const total = db.prepare(`SELECT COUNT(*) AS n FROM purchase_invoice_lines WHERE invoice_id=?`).get(id) as { n: number }
      const done = db.prepare(`SELECT COUNT(*) AS n FROM purchase_invoice_lines l WHERE l.invoice_id=? AND l.qty <= COALESCE((SELECT SUM(a.qty) FROM purchase_acceptance_lines a JOIN purchase_acceptances ac ON ac.id=a.acceptance_id WHERE a.invoice_line_id=l.id AND ac.status='posted'),0) + 1e-9`).get(id) as { n: number }
      if (total.n > 0 && done.n >= total.n) db.prepare(`UPDATE purchase_invoices SET status='posted', posted_at=?, updated_at=? WHERE id=?`).run(t, t, id)
      return accId
    })()
    return c.json({ ok: true, acceptanceId }, 201)
  })
  .get('/purchases/invoices/:id/acceptances', (c) => {
    requireFlag('FEATURE_PROCUREMENT_PARTIAL_RECEIPT')
    const id = Number(c.req.param('id'))
    const rows = db.prepare(`SELECT * FROM purchase_acceptances WHERE invoice_id=? ORDER BY id DESC`).all(id) as Record<string, unknown>[]
    return c.json({ rows: rows.map(strip) })
  })
  .post('/stock/transfers', zValidator('json', z.object({ fromStoreUuid: z.string().max(80), toStoreUuid: z.string().max(80), notes: z.string().max(2000).nullable().optional(), lines: z.array(z.object({ stockItemId: z.number().int().positive(), qty: z.number().positive() })).min(1).max(200) })), (c) => {
    requireFlag('FEATURE_STOCK_TRANSFERS')
    const p = c.req.valid('json')
    if (p.fromStoreUuid === p.toStoreUuid) throw bad('Точки отправки и получения совпадают', 400)
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO stock_transfers(from_store_uuid,to_store_uuid,status,notes,created_by,created_at) VALUES(?,?,'draft',?,'admin',?)`).run(p.fromStoreUuid, p.toStoreUuid, p.notes ?? null, now())
      const tid = Number(info.lastInsertRowid)
      const ins = db.prepare(`INSERT INTO stock_transfer_lines(transfer_id,stock_item_id,qty) VALUES(?,?,?)`)
      for (const l of p.lines) ins.run(tid, l.stockItemId, l.qty)
      return tid
    })()
    return c.json({ ok: true, transferId: id }, 201)
  })
  .post('/stock/transfers/:id/post', (c) => {
    requireFlag('FEATURE_STOCK_TRANSFERS')
    const id = Number(c.req.param('id'))
    const tr = db.prepare(`SELECT * FROM stock_transfers WHERE id=?`).get(id) as { id: number; from_store_uuid: string; to_store_uuid: string; status: string } | undefined
    if (!tr) throw bad('Перемещение не найдено', 404)
    if (tr.status !== 'draft') throw bad('Перемещение уже проведено/отменено', 400)
    periodGuard(tr.from_store_uuid); periodGuard(tr.to_store_uuid)
    const lines = db.prepare(`SELECT stock_item_id AS stockItemId, qty FROM stock_transfer_lines WHERE transfer_id=?`).all(id) as { stockItemId: number; qty: number }[]
    if (!lines.length) throw bad('Нет строк перемещения', 400)
    const movementCost = hasMovementCostColumns(db)
    const t = now()
    db.transaction(() => {
      for (const l of lines) {
        const src = db.prepare(`SELECT COALESCE(SUM(qty_left),0) AS q FROM stock_batches WHERE stock_item_id=? AND (store_uuid=? OR store_uuid IS NULL)`).get(l.stockItemId, tr.from_store_uuid) as { q: number }
        if (src.q + 1e-9 < l.qty) throw bad(`Недостаточно остатка для перемещения позиции ${l.stockItemId}`, 400)
        const consumed = consumeFefoDetailed(db, { stockItemId: l.stockItemId, need: l.qty, storeUuid: tr.from_store_uuid, kind: 'transfer_out', docType: 'stock_transfer', docId: id, note: 'Перемещение со склада', noBatchNote: 'Перемещение со склада (без партии)', now: t })
        if (consumed.shortage > 1e-9) throw bad(`Недостаточно остатка для перемещения позиции ${l.stockItemId}`, 400)
        for (const a of consumed.allocations) {
          const unit = a.unitCostKop != null && Number.isFinite(Number(a.unitCostKop)) ? Math.round(Number(a.unitCostKop)) : 0
          const b = db.prepare(`INSERT INTO stock_batches(stock_item_id,store_uuid,lot_code,qty_in,qty_left,unit_cost_kop,expires_at,supplier_id,source_type,source_id,created_at) VALUES(?,?,?,?,?,?,?,?,'stock_transfer',?,?)`)
            .run(l.stockItemId, tr.to_store_uuid, a.lotCode, a.qty, a.qty, unit, a.expiresAt, a.supplierId, id, t)
          const bid = Number(b.lastInsertRowid)
          if (movementCost) db.prepare(`INSERT INTO stock_movements(stock_item_id,batch_id,store_uuid,qty,kind,doc_type,doc_id,note,created_at,unit_cost_kop,cogs_kop) VALUES(?,?,?,?,'transfer_in','stock_transfer',?,?,?,?,?)`).run(l.stockItemId, bid, tr.to_store_uuid, a.qty, id, 'Перемещение на склад', t, unit, Math.round(unit * a.qty))
          else db.prepare(`INSERT INTO stock_movements(stock_item_id,batch_id,store_uuid,qty,kind,doc_type,doc_id,note,created_at) VALUES(?,?,?,?,'transfer_in','stock_transfer',?,?,?)`).run(l.stockItemId, bid, tr.to_store_uuid, a.qty, id, 'Перемещение на склад', t)
        }
      }
      db.prepare(`UPDATE stock_transfers SET status='posted', posted_at=? WHERE id=?`).run(t, id)
    })()
    return c.json({ ok: true })
  })
  .get('/stock/transfers', (c) => {
    requireFlag('FEATURE_STOCK_TRANSFERS')
    return c.json({ rows: (db.prepare(`SELECT * FROM stock_transfers ORDER BY id DESC LIMIT 100`).all() as Record<string, unknown>[]).map(strip) })
  })
  .post('/stock/writeoffs/draft', zValidator('json', z.object({ storeUuid: z.string().max(80).nullable().optional(), reason: z.string().trim().min(1).max(80), notes: z.string().max(2000).nullable().optional(), lines: z.array(z.object({ stockItemId: z.number().int().positive(), qty: z.number().positive() })).min(1).max(100) })), (c) => {
    requireFlag('FEATURE_STOCK_WRITEOFF_ACTS')
    const p = c.req.valid('json')
    periodGuard(p.storeUuid ?? null)
    const t = now()
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO stock_writeoffs(store_uuid,reason,notes,status,posted_at,created_at) VALUES(?,?,?,'draft',0,?)`).run(p.storeUuid ?? null, p.reason, p.notes ?? null, t)
      const wid = Number(info.lastInsertRowid)
      const ins = db.prepare(`INSERT INTO stock_writeoff_lines(writeoff_id,stock_item_id,qty) VALUES(?,?,?)`)
      for (const l of p.lines) ins.run(wid, l.stockItemId, l.qty)
      return wid
    })()
    return c.json({ ok: true, writeoffId: id }, 201)
  })
  .post('/stock/writeoffs/:id/post', (c) => {
    requireFlag('FEATURE_STOCK_WRITEOFF_ACTS')
    const id = Number(c.req.param('id'))
    const d = db.prepare(`SELECT * FROM stock_writeoffs WHERE id=?`).get(id) as { status: string; store_uuid: string | null; reason: string } | undefined
    if (!d) throw bad('Списание не найдено', 404)
    if (d.status !== 'draft') throw bad('Списание уже проведено/отменено', 400)
    periodGuard(d.store_uuid)
    const lines = db.prepare(`SELECT stock_item_id AS stockItemId, qty FROM stock_writeoff_lines WHERE writeoff_id=?`).all(id) as { stockItemId: number; qty: number }[]
    const t = now()
    db.transaction(() => {
      const byItem = new Map<number, number>()
      for (const l of lines) byItem.set(l.stockItemId, (byItem.get(l.stockItemId) ?? 0) + l.qty)
      const availableStmt = db.prepare(`SELECT COALESCE(SUM(qty_left),0) AS q FROM stock_batches WHERE stock_item_id=? AND (? IS NULL OR store_uuid=? OR store_uuid IS NULL)`)
      for (const [itemId, qty] of byItem) {
        const have = Number((availableStmt.get(itemId, d.store_uuid, d.store_uuid) as { q: number }).q) || 0
        if (qty > have + 1e-9) throw bad(`Недостаточно остатка для списания позиции ${itemId}: есть ${have}, нужно ${qty}`, 400)
      }
      for (const [itemId, qty] of byItem) {
        consumeFefo(db, { stockItemId: itemId, need: qty, storeUuid: d.store_uuid, kind: 'write_off', docType: 'stock_writeoff', docId: id, note: `Списание: ${d.reason}`, noBatchNote: `Списание: ${d.reason} (без партии)`, now: t })
      }
      db.prepare(`UPDATE stock_writeoffs SET status='posted', posted_at=? WHERE id=?`).run(t, id)
    })()
    return c.json({ ok: true })
  })
  .post('/purchases/invoices/import-document', zValidator('json', z.object({
    supplierId: z.number().int().positive(), storeUuid: z.string().max(80).nullable().optional(),
    number: z.string().max(80).nullable().optional(), invoiceDate: z.string().max(10).nullable().optional(), text: z.string().max(200000).optional(),
    fileBase64: z.string().max(30_000_000).optional(), filename: z.string().max(255).optional(),
  })), async (c) => {
    requireFlag('FEATURE_INVOICE_OCR')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
    let text = (p.text ?? '').trim()
    if (!text && p.fileBase64) {
      const blob = new Blob([Buffer.from(p.fileBase64, 'base64')])
      const extracted = await extractDocumentText(blob, p.filename || 'document.pdf')
      text = extracted.text.trim()
    }
    if (!text) throw bad('Нет текста документа', 400)
    if (p.number) {
      const dup = db.prepare(`SELECT id FROM purchase_invoices WHERE supplier_id=? AND number=? AND status<>'cancelled' LIMIT 1`).get(p.supplierId, p.number) as { id: number } | undefined
      if (dup) throw bad(`Дубликат накладной: уже есть №${p.number}`, 409)
    }
    const rows: { stockItemId: number; qty: number; unitCostKop: number }[] = []
    for (const raw of text.split(/\r?\n/).slice(0, 2000)) {
      const line = raw.trim(); if (!line) continue
      const parts = line.split(/[;\t,]/).map((x) => x.trim())
      if (parts.length < 3) continue
      const qty = Number(parts[1].replace(',', '.')); const priceRub = Number(parts[2].replace(',', '.'))
      if (!(qty > 0) || !Number.isFinite(priceRub) || priceRub < 0) throw bad('Документ: некорректное количество или цена', 400)
      const item = /^\d+$/.test(parts[0]) ? db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(Number(parts[0])) : db.prepare(`SELECT id FROM stock_items WHERE name=? COLLATE NOCASE`).get(parts[0])
      if (!item) throw bad(`Документ: складская позиция не найдена: ${parts[0]}`, 400)
      rows.push({ stockItemId: Number((item as { id: number }).id), qty, unitCostKop: Math.round(priceRub * 100) })
    }
    if (!rows.length) throw bad('В документе не найдено строк накладной', 400)
    const total = rows.reduce((s, r) => s + Math.round(r.qty * r.unitCostKop), 0)
    const t = now()
    const invoiceDate = stage2InvoiceDate(p.invoiceDate, text, t)
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO purchase_invoices(supplier_id,store_uuid,number,status,total_kop,invoice_date,created_at,updated_at) VALUES(?,?,?,'draft',?,?,?,?)`).run(p.supplierId, p.storeUuid ?? null, p.number ?? null, total, invoiceDate, t, t)
      const iid = Number(info.lastInsertRowid)
      const ins = db.prepare(`INSERT INTO purchase_invoice_lines(invoice_id,stock_item_id,qty,unit_cost_kop) VALUES(?,?,?,?)`)
      for (const r of rows) ins.run(iid, r.stockItemId, r.qty, r.unitCostKop)
      return iid
    })()
    return c.json({ ok: true, invoiceId: id, lines: rows.length, totalKop: total }, 201)
  })
  .post('/purchases/invoices/import-csv', zValidator('json', z.object({ supplierId: z.number().int().positive(), storeUuid: z.string().max(80).nullable().optional(), number: z.string().max(80).nullable().optional(), invoiceDate: z.string().max(10).nullable().optional(), text: z.string().min(1).max(200000) })), (c) => {
    requireFlag('FEATURE_INVOICE_OCR')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
    if (p.number) {
      const dup = db.prepare(`SELECT id FROM purchase_invoices WHERE supplier_id=? AND number=? AND status<>'cancelled' LIMIT 1`).get(p.supplierId, p.number) as { id: number } | undefined
      if (dup) throw bad(`Дубликат накладной: уже есть №${p.number}`, 409)
    }
    const rows: { stockItemId: number; qty: number; unitCostKop: number }[] = []
    for (const raw of p.text.split(/\r?\n/).slice(0, 2000)) {
      const line = raw.trim(); if (!line) continue
      const parts = line.split(/[;\t,]/).map((x) => x.trim())
      if (parts.length < 3) throw bad('CSV: нужна строка name;qty;price', 400)
      const qty = Number(parts[1].replace(',', '.')); const priceRub = Number(parts[2].replace(',', '.'))
      if (!(qty > 0) || !Number.isFinite(priceRub) || priceRub < 0) throw bad('CSV: некорректное количество или цена', 400)
      const item = /^\d+$/.test(parts[0]) ? db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(Number(parts[0])) : db.prepare(`SELECT id FROM stock_items WHERE name=? COLLATE NOCASE`).get(parts[0])
      if (!item) throw bad(`CSV: складская позиция не найдена: ${parts[0]}`, 400)
      rows.push({ stockItemId: Number((item as { id: number }).id), qty, unitCostKop: Math.round(priceRub * 100) })
    }
    if (!rows.length) throw bad('CSV пустой', 400)
    const total = rows.reduce((s, r) => s + Math.round(r.qty * r.unitCostKop), 0)
    const t = now()
    const invoiceDate = stage2InvoiceDate(p.invoiceDate, p.text, t)
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO purchase_invoices(supplier_id,store_uuid,number,status,total_kop,invoice_date,created_at,updated_at) VALUES(?,?,?,'draft',?,?,?,?)`).run(p.supplierId, p.storeUuid ?? null, p.number ?? null, total, invoiceDate, t, t)
      const iid = Number(info.lastInsertRowid)
      const ins = db.prepare(`INSERT INTO purchase_invoice_lines(invoice_id,stock_item_id,qty,unit_cost_kop) VALUES(?,?,?,?)`)
      for (const r of rows) ins.run(iid, r.stockItemId, r.qty, r.unitCostKop)
      return iid
    })()
    return c.json({ ok: true, invoiceId: id, lines: rows.length, totalKop: total }, 201)
  })
