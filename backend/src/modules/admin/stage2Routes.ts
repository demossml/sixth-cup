import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { featureFlagEnabled } from '../../lib/featureFlags'

const now = () => Date.now()
const requireFlag = (key: Parameters<typeof featureFlagEnabled>[1]) => {
  if (!featureFlagEnabled(db, key)) throw bad(`feature disabled: ${key}`, 403)
}
const strip = <T extends Record<string, unknown>>(r: T) => {
  const o: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r)) o[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v
  return o
}

export const adminStage2Routes = new Hono()
  .get('/supplier-price-lists', (c) => {
    requireFlag('FEATURE_PROCUREMENT_PRICE_LISTS')
    const rows = db.prepare(`SELECT * FROM supplier_price_lists ORDER BY id DESC LIMIT 100`).all() as Record<string, unknown>[]
    return c.json({ lists: rows.map(strip) })
  })
  .post('/supplier-price-lists', zValidator('json', z.object({
    supplierId: z.number().int().positive(),
    storeUuid: z.string().max(80).nullable().optional(),
    validFrom: z.string().max(20).nullable().optional(),
    validTo: z.string().max(20).nullable().optional(),
    createdBy: z.string().max(80).optional(),
    items: z.array(z.object({
      stockItemId: z.number().int().positive().nullable().optional(),
      supplierSku: z.string().max(120).nullable().optional(),
      itemName: z.string().trim().min(1).max(200),
      unit: z.string().max(20).nullable().optional(),
      priceKop: z.number().int().min(0),
      minQty: z.number().positive().optional(),
    })).min(1).max(2000),
  })), (c) => {
    requireFlag('FEATURE_PROCUREMENT_PRICE_LISTS')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
    const t = now()
    const id = db.transaction(() => {
      const info = db.prepare(`INSERT INTO supplier_price_lists(supplier_id,store_uuid,valid_from,valid_to,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
        .run(p.supplierId, p.storeUuid ?? null, p.validFrom ?? null, p.validTo ?? null, p.createdBy ?? 'admin', t, t)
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
    const t = now()
    const rows = db.prepare(`SELECT * FROM product_stop_list WHERE cancelled_at IS NULL AND (active_to IS NULL OR active_to > ?) ORDER BY id DESC LIMIT 500`).all(t) as Record<string, unknown>[]
    return c.json({ rows: rows.map(strip) })
  })
  .post('/stop-list', zValidator('json', z.object({
    productId: z.number().int().positive(),
    storeUuid: z.string().max(80).nullable().optional(),
    reason: z.string().trim().min(1).max(300),
    activeFrom: z.number().int().optional(),
    activeTo: z.number().int().nullable().optional(),
    createdBy: z.string().max(80).optional(),
  })), (c) => {
    requireFlag('FEATURE_STOP_LIST')
    const p = c.req.valid('json')
    if (!db.prepare(`SELECT id FROM products WHERE id=?`).get(p.productId)) throw bad('Товар не найден', 404)
    const t = now()
    const info = db.prepare(`INSERT INTO product_stop_list(product_id,store_uuid,reason,source,active_from,active_to,created_by,created_at) VALUES(?,?,?,'admin',?,?,?,?)`)
      .run(p.productId, p.storeUuid ?? null, p.reason, p.activeFrom ?? t, p.activeTo ?? null, p.createdBy ?? 'admin', t)
    return c.json({ ok: true, id: Number(info.lastInsertRowid) }, 201)
  })
  .post('/stop-list/:id/cancel', (c) => {
    requireFlag('FEATURE_STOP_LIST')
    const id = Number(c.req.param('id'))
    const r = db.prepare(`UPDATE product_stop_list SET cancelled_at=? WHERE id=? AND cancelled_at IS NULL`).run(now(), id)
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
