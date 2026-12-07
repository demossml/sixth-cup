/**
 * STEP B6: готовность комбо в списке товаров админки и outbox-выгрузка.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-ready-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()
const STORE = `store-combo-ready-${T}`
const link = (productId: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid,last_error) VALUES(?,?,?,NULL)').run(productId, STORE, uuid)

describe('готовность комбо', () => {
  it('комбо не готово, пока компонент не выгружен', async () => {
    db.prepare('INSERT OR IGNORE INTO evotor_stores(store_uuid,name,sync_enabled) VALUES(?,?,1)').run(STORE, 'Точка готовности')
    const a = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Готов A-${T}`, 100, 'Coffee').lastInsertRowid)
    const b = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Готов B-${T}`, 100, 'Coffee').lastInsertRowid)
    const created = await adm('POST', '/combos', { name: `Комбо готово ${T}`, priceRub: 180, items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }] })
    const comboId = Number(created.j.combo.productId)

    link(comboId, `u-combo-${T}`)
    link(a, `u-a-${T}`)
    // b без выгрузки

    const list = await adm('GET', '/products')
    const combo = (list.j.products as any[]).find((p) => p.id === comboId)
    expect(combo.isCombo).toBe(1)
    expect(combo.evotorReady).toBe(false)
    expect(combo.evotorReadyReason).toBe('combo_component_not_ready')

    link(b, `u-b-${T}`)
    const list2 = await adm('GET', '/products')
    const combo2 = (list2.j.products as any[]).find((p) => p.id === comboId)
    expect(combo2.evotorReady).toBe(true)
    expect(combo2.comboComponentIds).toEqual([a, b])
  })

  it('сохранение комбо ставит товар в outbox выгрузки', async () => {
    const a = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Outbox A-${T}`, 100, 'Coffee').lastInsertRowid)
    const b = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Outbox B-${T}`, 100, 'Coffee').lastInsertRowid)
    const created = await adm('POST', '/combos', { name: `Комбо outbox ${T}`, priceRub: 150, items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }] })
    expect(created.s).toBe(200)
    const comboId = Number(created.j.combo.productId)

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%outbox%'").all() as { name: string }[]
    expect(tables.length).toBeGreaterThan(0)
    const pending = db
      .prepare(`SELECT entity_key AS key FROM evotor_outbox WHERE entity='PRODUCT' AND entity_key=?`)
      .all(String(comboId)) as { key: string }[]
    expect(pending.length).toBeGreaterThan(0)
  })
})
