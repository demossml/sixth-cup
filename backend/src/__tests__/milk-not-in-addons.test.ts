/**
 * Молоко живёт отдельным блоком: если его товары попали в отмеченную группу каталога,
 * в добавках они не дублируются, а блок `milk` остаётся прежней формы.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-milk-dedup-'))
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
const STORE = `store-milk-${T}`
const link = (id: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(id, STORE, uuid)

const configuration = async (productId: number) =>
  (await (await app.request(`/api/devices/products/${productId}/configuration?storeUuid=${STORE}`)).json()) as any

describe('молоко не дублируется в добавках', () => {
  it('блок milk остаётся, товары молока из additions убраны', async () => {
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-${T}`, sortOrder: 1 })).j.id)
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-milk-${T}`, sortOrder: 2 })).j.id)
    const oat = Number((await adm('POST', '/products', { name: 'Овсяное-молоко', price: 50, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    const drink = Number((await adm('POST', '/products', { name: 'Латте-milk', price: 300, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    link(drink, `u-drink-${T}`)
    link(oat, `u-oat-${T}`)

    const milkSave = await adm('POST', `/products/${drink}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: oat, label: 'Овсяное молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(milkSave.s).toBe(200)
    // Галка на группу «Молоко» — молочные товары не должны попасть в допы
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })

    const cfg = await configuration(drink)
    expect(cfg.milk).not.toBeNull()
    expect(cfg.milk.byProductId[String(drink)].options.map((o: any) => o.label)).toEqual(['Обычное молоко', 'Овсяное молоко'])
    const opts = cfg.additions?.byProductId?.[String(drink)]?.options ?? []
    expect(opts.some((o: any) => Number(o.productId) === oat)).toBe(false)
  })

  it('без молочной схемы те же товары остаются допами', async () => {
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко2-${T}`, sortOrder: 1 })).j.id)
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе2-milk-${T}`, sortOrder: 2 })).j.id)
    const oat = Number((await adm('POST', '/products', { name: 'Овсяное2', price: 50, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    const drink = Number((await adm('POST', '/products', { name: 'Американо2-milk', price: 200, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    link(drink, `u-drink2-${T}`)
    link(oat, `u-oat2-${T}`)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })

    const cfg = await configuration(drink)
    expect(cfg.milk).toBeNull()
    const opts = cfg.additions.byProductId[String(drink)].options
    expect(opts.map((o: any) => Number(o.productId))).toContain(oat)
  })
})
