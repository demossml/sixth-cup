import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'sc-stage2-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
for (const k of ['FEATURE_PROCUREMENT_PRICE_LISTS','FEATURE_STOP_LIST','FEATURE_PROCUREMENT_PARTIAL_RECEIPT','FEATURE_STOCK_TRANSFERS','FEATURE_STOCK_WRITEOFF_ACTS','FEATURE_INVOICE_OCR','FEATURE_STOP_LIST_SYNC']) delete process.env[k]
const { app } = await import('../app')
const { db } = await import('../db')
const { setFeatureFlag } = await import('../lib/featureFlags')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b === undefined ? undefined : JSON.stringify(b) })
  return { s: r.status, j: await r.json().catch(() => ({})) as any }
}

const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
describe('этап 2: закупки и склад', () => {
  it('цена/стоп-лист/частичная приёмка/перемещение/акт/CSV', async () => {
    for (const k of ['FEATURE_PROCUREMENT_PRICE_LISTS','FEATURE_STOP_LIST','FEATURE_PROCUREMENT_PARTIAL_RECEIPT','FEATURE_STOCK_TRANSFERS','FEATURE_STOCK_WRITEOFF_ACTS','FEATURE_INVOICE_OCR','FEATURE_STOP_LIST_SYNC'] as const) setFeatureFlag(db, k, true, 'test')
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,address,local_store_id,updated_at) VALUES(?,?,?,?,?)`).run(S1,'Точка 1','a',1,Date.now())
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,address,local_store_id,updated_at) VALUES(?,?,?,?,?)`).run(S2,'Точка 2','b',2,Date.now())
    const sup = (await call('POST', '/suppliers', { name: 'Поставщик' })).j.id
    const item = (await call('POST', '/stock/items', { name: 'Мука', kind: 'raw', unit: 'kg' })).j.id
    const productId = Number(db.prepare(`INSERT INTO products(name,price,available,created_at,updated_at) VALUES('Хлеб',100,1,?,?)`).run(Date.now(), Date.now()).lastInsertRowid)
    const pl = await call('POST', '/supplier-price-lists', { supplierId: sup, items: [{ stockItemId: item, itemName: 'Мука', unit: 'kg', minQty: 1, priceKop: 10000 }] })
    expect(pl.s).toBe(201)
    expect((await call('GET', '/supplier-price-lists')).j.lists.length).toBe(1)
    const sl = await call('POST', '/stop-list', { productId, reason: 'нет' })
    expect(sl.s).toBe(201)
    expect((await call('GET', '/stop-list')).j.rows.length).toBe(1)
    const catalog = await app.request(`/api/devices/catalog?storeUuid=${S1}`)
    expect(catalog.status).toBe(200)
    const cat = await catalog.json() as { products: { id: number; stopped?: boolean }[] }
    expect(cat.products.find((p) => p.id === productId)?.stopped).toBe(true)
    expect((await call('POST', `/stop-list/${sl.j.id}/cancel`)).s).toBe(200)
    const inv = await call('POST', '/purchases/invoices', { supplierId: sup, storeUuid: S1, lines: [{ stockItemId: item, qty: 10, unitCostKop: 1000 }] })
    expect(inv.s).toBe(201)
    const lineId = Number((db.prepare(`SELECT id FROM purchase_invoice_lines WHERE invoice_id=?`).get(inv.j.id) as { id: number }).id)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 4 }] })).s).toBe(201)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/post`)).s).toBe(409)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 7 }] })).s).toBe(400)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 4 }, { invoiceLineId: lineId, qty: 4 }] })).s).toBe(400)
    expect((await call('POST', `/purchases/invoices/${inv.j.id}/acceptances`, { lines: [{ invoiceLineId: lineId, qty: 6 }] })).s).toBe(201)
    expect((db.prepare('SELECT status FROM purchase_invoices WHERE id=?').get(inv.j.id) as { status: string }).status).toBe('posted')
    const tr = await call('POST', '/stock/transfers', { fromStoreUuid: S1, toStoreUuid: S2, lines: [{ stockItemId: item, qty: 2 }] })
    expect(tr.s).toBe(201)
    expect((await call('POST', `/stock/transfers/${tr.j.transferId}/post`)).s).toBe(200)
    expect((db.prepare(`SELECT COALESCE(SUM(qty),0) q FROM stock_movements WHERE stock_item_id=? AND store_uuid=?`).get(item, S2) as { q: number }).q).toBe(2)
    const wo = await call('POST', '/stock/writeoffs/draft', { storeUuid: S1, reason: 'spoilage', lines: [{ stockItemId: item, qty: 1 }] })
    expect(wo.s).toBe(201)
    expect((await call('POST', `/stock/writeoffs/${wo.j.writeoffId}/post`)).s).toBe(200)
    const csv = await call('POST', '/purchases/invoices/import-csv', { supplierId: sup, storeUuid: S1, number: 'CSV-1', text: 'Мука;2;10' })
    expect(csv.s).toBe(201)
    expect(csv.j.lines).toBe(1)
    expect((await call('POST', '/purchases/invoices/import-csv', { supplierId: sup, storeUuid: S1, number: 'CSV-1', text: 'Мука;2;10' })).s).toBe(409)
    const doc = await call('POST', '/purchases/invoices/import-document', { supplierId: sup, storeUuid: S1, number: 'DOC-1', text: 'Мука;1;5' })
    expect(doc.s).toBe(201)
    expect(doc.j.lines).toBe(1)
    const dup = await call('POST', '/purchases/invoices/import-document', { supplierId: sup, storeUuid: S1, number: 'DOC-1', text: 'Мука;1;5' })
    expect(dup.s).toBe(409)
  })
})
