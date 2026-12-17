import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-tclink-'))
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
const stockItem = (name: string) => Number(db.prepare(
  `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
).run(name, 'raw', 'pcs', T, T).lastInsertRowid)
const makeActiveCard = async (name: string, itemId: number) => {
  const c = await adm('POST', '/cost/tech-cards', { name, kind: 'semi', lines: [{ stockItemId: itemId, qtyBrutto: 2 }] })
  expect(c.s).toBe(200)
  const id = Number(c.j.card.id)
  expect((await adm('POST', `/cost/tech-cards/${id}/publish`, {})).s).toBe(200)
  return id
}

describe('tech card link/unlink', () => {
  it('links active card, blocks second active, unlink keeps manual norms and resolves fallback cost', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Link-${T}`, sortOrder: 1 })).j.id)
    const p1 = Number((await adm('POST', '/products', { name: `Латте-link-${T}`, price: 200, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    const item1 = stockItem(`Сырьё-link-${T}`)
    db.prepare(`UPDATE stock_items SET price_mode='manual', manual_cost_kop=500 WHERE id=?`).run(item1)
    const card1 = await makeActiveCard(`Карта-link-${T}`, item1)
    expect((await adm('POST', `/products/${p1}/tech-card`, { action: 'link', techCardId: card1 })).s).toBe(200)
    const norms1 = db.prepare(`SELECT qty, source FROM product_stock_norms WHERE product_id=?`).all(p1) as any[]
    expect(norms1).toHaveLength(1)
    expect(norms1[0].source).toBe('techcard')
    expect(norms1[0].qty).toBe(2)

    const card2 = await makeActiveCard(`Карта2-link-${T}`, item1)
    expect((await adm('POST', `/products/${p1}/tech-card`, { action: 'link', techCardId: card2 })).s).toBe(409)

    const manualItem = stockItem(`Ручная-link-${T}`)
    db.prepare(`INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'manual')`).run(p1, manualItem, 1)
    db.prepare(`INSERT INTO product_cost_overrides(product_id, store_uuid, cost_kop, reason, updated_by, updated_at) VALUES(?,?,?,?,?,?)`).run(p1, '', 777, 'manual test', 'test', T)

    expect((await adm('POST', `/products/${p1}/tech-card`, { action: 'unlink', techCardId: card1 })).s).toBe(200)
    const normRows = db.prepare(`SELECT stock_item_id, source FROM product_stock_norms WHERE product_id=?`).all(p1) as any[]
    expect(normRows).toEqual([{ stock_item_id: manualItem, source: 'manual' }])
    const prod = db.prepare(`SELECT cost_price_kopecks AS c FROM products WHERE id=?`).get(p1) as { c: number }
    expect(prod.c).toBe(777)
  })

  it('unlink removes derived mode when no manual norms remain', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Link2-${T}`, sortOrder: 2 })).j.id)
    const p2 = Number((await adm('POST', '/products', { name: `Капучино-link-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    const item = stockItem(`Сырьё2-link-${T}`)
    const card = await makeActiveCard(`Карта3-link-${T}`, item)
    expect((await adm('POST', `/products/${p2}/tech-card`, { action: 'link', techCardId: card })).s).toBe(200)
    expect(db.prepare(`SELECT mode FROM product_recipe_modes WHERE product_id=?`).get(p2)).toBeTruthy()
    expect((await adm('POST', `/products/${p2}/tech-card`, { action: 'unlink', techCardId: card })).s).toBe(200)
    expect(db.prepare(`SELECT COUNT(*) AS n FROM product_stock_norms WHERE product_id=?`).get(p2)).toEqual({ n: 0 })
    expect(db.prepare(`SELECT COUNT(*) AS n FROM product_recipe_modes WHERE product_id=?`).get(p2)).toEqual({ n: 0 })
  })
})
