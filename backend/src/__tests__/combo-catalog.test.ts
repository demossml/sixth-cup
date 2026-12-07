/**
 * STEP B4: комбо в каталоге кассы — одна позиция, uuid по точке, состав справочно.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-catalog-'))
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
const STORE = `store-combo-cat-${T}`
const STORE2 = `store-combo-cat2-${T}`
const link = (productId: number, store: string, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(productId, store, uuid)

const catalog = async (store?: string) => {
  const qs = store ? `?storeUuid=${encodeURIComponent(store)}` : ''
  return (await (await app.request(`/api/devices/catalog${qs}`)).json()) as any
}

describe('комбо в каталоге', () => {
  let comboId = 0
  let a = 0
  let b = 0

  it('без store: combos — массив', async () => {
    db.prepare('INSERT OR IGNORE INTO evotor_stores(store_uuid,name,sync_enabled) VALUES(?,?,1)').run(STORE, 'Точка комбо')
    a = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Комбо комп A-${T}`, 100, 'Coffee').lastInsertRowid)
    b = Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`Комбо комп B-${T}`, 120, 'Coffee').lastInsertRowid)
    const created = await adm('POST', '/combos', {
      name: `Комбо каталог ${T}`, priceRub: 200,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    expect(created.s).toBe(200)
    comboId = Number(created.j.combo.productId)

    const cat = await catalog()
    expect(Array.isArray(cat.combos)).toBe(true)
    expect(cat.combos.some((c: any) => c.id === comboId)).toBe(true)
  })

  it('с точкой: uuid комбо и компонентов берутся из связей этой точки', async () => {
    link(comboId, STORE, `uuid-combo-${T}`)
    link(a, STORE, `uuid-a-${T}`)
    link(b, STORE, `uuid-b-${T}`)
    link(comboId, STORE2, `uuid-combo-other-${T}`)

    const cat = await catalog(STORE)
    const combo = cat.combos.find((c: any) => c.id === comboId)
    expect(combo.evotorUuid).toBe(`uuid-combo-${T}`)
    expect(combo.sellAs).toBe('single_product')
    expect(combo.components).toHaveLength(2)
    expect(combo.components.map((c: any) => c.evotorUuid)).toEqual([`uuid-a-${T}`, `uuid-b-${T}`])

    const other = await catalog(STORE2)
    expect(other.combos.find((c: any) => c.id === comboId).evotorUuid).toBe(`uuid-combo-other-${T}`)
  })

  it('features.combos включён, когда комбо есть', async () => {
    const cat = await catalog(STORE)
    expect(cat.features.combos).toBe(true)
  })

  it('products[] не теряют обычные товары', async () => {
    const cat = await catalog(STORE)
    expect(cat.products.some((p: any) => p.id === a)).toBe(true)
    expect(cat.products.some((p: any) => p.id === comboId)).toBe(true)
  })
})
