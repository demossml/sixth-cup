/**
 * ФАЗА 2: роли товара — «монопродукт» (техкарта не нужна) и «ингрединт склада».
 * Касса эти поля не читает: контракт `devices` не меняется.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-roles-'))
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
const STORE = `store-roles-${T}`

const mkItem = () => Number(db.prepare(
  `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
).run(`Молоко роль ${T}`, 'raw', 'ml', T, T).lastInsertRowid)

describe('роли товара', () => {
  it('флаг группы включает монопродукт, флаг товара переопределяет', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Ингредиенты-${T}`, sortOrder: 1, defaultIsMono: true })).j.id)
    const milk = Number((await adm('POST', '/products', { name: `Молоко-роль-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    const syrup = Number((await adm('POST', '/products', { name: `Сироп-роль-${T}`, price: 40, icon: 'Coffee', available: true, categoryId: cat })).j.id)

    const report = (await adm('GET', '/reports/techcard-coverage')).j
    const byId = (id: number) => report.items.find((i: any) => i.productId === id)
    expect(byId(milk).isMono).toBe(true)
    expect(byId(milk).reasons).not.toContain('no_tech_card')

    // переопределение на товаре: сиропу техкарта всё-таки нужна
    expect((await adm('PATCH', `/products/${syrup}`, { isMono: false })).s).toBe(200)
    const after = (await adm('GET', '/reports/techcard-coverage')).j
    const row = after.items.find((i: any) => i.productId === syrup)
    expect(row.isMono).toBe(false)
    expect(row.reasons).toContain('no_tech_card')
  })

  it('ингредиент склада сохраняется и снимает неоднозначность', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Молоко-ид-${T}`, sortOrder: 2 })).j.id)
    const prod = Number((await adm('POST', '/products', { name: `Молоко-ид-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    const itemId = mkItem()

    expect((await adm('PATCH', `/products/${prod}`, { stockItemId: itemId })).s).toBe(200)
    const row = (await adm('GET', '/products')).j.products.find((p: any) => p.id === prod)
    expect(row.stockItemId).toBe(itemId)
    expect(row.stockItemName).toContain('Молоко роль')

    // снять связь тоже можно
    expect((await adm('PATCH', `/products/${prod}`, { stockItemId: null })).s).toBe(200)
    const cleared = (await adm('GET', '/products')).j.products.find((p: any) => p.id === prod)
    expect(cleared.stockItemId).toBeNull()
  })

  it('поля ролей не попадают в ответ кассы', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Кофе-роль-${T}`, sortOrder: 3 })).j.id)
    const drink = Number((await adm('POST', '/products', { name: `Латте-роль-${T}`, price: 300, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(drink, STORE, `u-role-${T}`)
    await adm('PATCH', `/products/${drink}`, { isMono: false, stockItemId: mkItem() })

    const cfg = await (await app.request(`/api/devices/products/${drink}/configuration?storeUuid=${STORE}`)).json() as any
    const cat2 = await (await app.request(`/api/devices/catalog?storeUuid=${STORE}`)).json() as any
    const product = (cat2.products as any[]).find((p) => p.id === drink)
    expect(product).toBeTruthy()
    for (const json of [cfg, product]) {
      const text = JSON.stringify(json)
      expect(text).not.toContain('isMono')
      expect(text).not.toContain('stockItemId')
      expect(text).not.toContain('stockItemName')
    }
  })
})
