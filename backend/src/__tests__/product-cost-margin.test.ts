import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-product-cost-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')

const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const admin = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api/admin${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}
const now = Date.now()

function product(name: string): number {
  return Number(db.prepare(`INSERT INTO products(name, price, available, created_at, updated_at) VALUES(?,?,1,?,?)`).run(name, 300, now, now).lastInsertRowid)
}
function sale(id: string, name: string, qty = 2, price = 300) {
  return {
    uuid: id, type: 'SELL', closeDate: now - 60_000, closeSum: `${(qty * price).toFixed(2)}`,
    transactions: [{ type: 'REGISTER_POSITION', commodityUuid: `u-${id}`, commodityName: name, quantity: qty, price, sum: qty * price, resultSum: qty * price }],
  }
}

describe('product cost resolver and manual cost in margin', () => {
  it('uses invoices when no tech card, manual cost when missing, and updates margin immediately', async () => {
    const manualId = product('Ручной товар')
    const invoiceName = 'Товар по накладной'
    product(invoiceName)
    const supplier = Number(db.prepare(`INSERT INTO suppliers(name, created_at, updated_at) VALUES('Поставщик',?,?)`).run(now, now).lastInsertRowid)
    const itemId = Number(db.prepare(`INSERT INTO stock_items(name,kind,unit,active,created_at,updated_at) VALUES('Товар по накладной','unit','pcs',1,?,?)`).run(now, now).lastInsertRowid)
    const inv = Number(db.prepare(`INSERT INTO purchase_invoices(supplier_id,store_uuid,number,status,total_kop,posted_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`).run(supplier, 'S1', 'INV-1', 'posted', 20000, now - 5000, now, now).lastInsertRowid)
    db.prepare(`INSERT INTO purchase_invoice_lines(invoice_id,stock_item_id,qty,unit_cost_kop) VALUES(?,?,?,?)`).run(inv, itemId, 10, 2000)

    expect(ingestSalesDocument(db, 'S1', sale('d1', 'Ручной товар')).ok).toBe(true)
    expect(ingestSalesDocument(db, 'S1', sale('d2', invoiceName)).ok).toBe(true)

    let r = await admin('GET', '/analytics/v2/margin?preset=7d')
    expect(r.status).toBe(200)
    expect(r.body.totals.complete).toBe(false)
    expect(r.body.rowsWithoutCost.some((x: any) => x.name === 'Ручной товар')).toBe(true)
    const invRow = r.body.rows.find((x: any) => x.name === invoiceName)
    expect(invRow?.costSource).toBe('invoice')
    expect(invRow?.unitCost).toBe(2000)
    expect(invRow?.cost).toBe(4000)

    const put = await admin('PUT', `/cost/products/${manualId}/manual-cost`, { costRub: 36.5, storeUuid: '' })
    expect(put.status).toBe(200)
    expect(put.body.source).toBe('manual')
    expect(put.body.unitCostKop).toBe(3650)
    expect((db.prepare(`SELECT cost_price_kopecks AS c FROM products WHERE id=?`).get(manualId) as any)?.c).toBe(3650)
    expect((db.prepare(`SELECT COUNT(*) AS n FROM product_cost_audit WHERE product_id=?`).get(manualId) as any)?.n).toBe(1)

    r = await admin('GET', '/analytics/v2/margin?preset=7d')
    expect(r.status).toBe(200)
    expect(r.body.totals.complete).toBe(true)
    const row = r.body.rows.find((x: any) => x.name === 'Ручной товар')
    expect(row?.costSource).toBe('manual')
    expect(row?.unitCost).toBe(3650)
    expect(row?.cost).toBe(7300)
    expect(row?.revenue).toBe(60000)
    expect(row?.profit).toBe(52700)
  })
})
