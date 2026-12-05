/**
 * ФАЗА 6: молоко из группы каталога за флагом MILK_GROUP_PATH.
 * При выключенном флаге поведение обязано остаться прежним (схема молока).
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-grouppath-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
delete process.env.MILK_GROUP_PATH

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')
const { resolveItemModifiers } = await import('../modules/orders/pricing')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()
const STORE = `store-gp-${T}`
const link = (id: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(id, STORE, uuid)

const configuration = async (id: number) =>
  (await (await app.request(`/api/devices/products/${id}/configuration?storeUuid=${STORE}`)).json()) as any

afterEach(() => { delete process.env.MILK_GROUP_PATH })

describe('молоко из группы каталога', () => {
  let coffeeCat = 0
  let milkCat = 0
  let regular = 0
  let oat = 0
  let drink = 0

  const setup = async () => {
    coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-gp-${T}`, sortOrder: 1 })).j.id)
    milkCat = Number((await adm('POST', '/categories', { name: `Молоко-gp-${T}`, sortOrder: 2, selectionMode: 'single' })).j.id)
    const milkItem = Number(db.prepare(
      `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
    ).run(`Молоко склад gp ${T}`, 'raw', 'ml', T, T).lastInsertRowid)
    regular = Number((await adm('POST', '/products', { name: `Молоко-gp-${T}`, price: 0, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    oat = Number((await adm('POST', '/products', { name: `Овсяное-gp-${T}`, price: 50, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    await adm('PATCH', `/products/${regular}`, { stockItemId: milkItem, isMono: true })
    drink = Number((await adm('POST', '/products', { name: `Капучино-gp-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    for (const [id, uuid] of [[drink, `u-d-${T}`], [regular, `u-r-${T}`], [oat, `u-o-${T}`]] as const) link(id, uuid)
    return { milkItem }
  }

  it('флаг выключен: группа не работает, поведение прежнее', async () => {
    await setup()
    const save = await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [milkCat],
      defaults: [{ categoryId: milkCat, productId: regular }],
      basePricing: [{ categoryId: milkCat, basePricing: 'included' }],
    })
    expect(save.s).toBe(200)

    const cfg = await configuration(drink)
    expect(cfg.milk).toBeNull() // схемы нет → блока нет, несмотря на base_pricing
  })

  it('флаг включён: база бесплатна, остальные платные, выбор обязателен', async () => {
    process.env.MILK_GROUP_PATH = 'on'
    const cfg = await configuration(drink)
    const block = cfg.milk.byProductId[String(drink)]
    expect(cfg.milk.required).toBe(true)
    expect(block.options).toHaveLength(2)
    const base = block.options.find((o: any) => o.isFree)
    expect(base).toMatchObject({ productId: null, isDefault: true, sendToReceipt: false, available: true })
    // имя базы = имя ингредиента склада
    expect(base.label).toContain('Молоко склад gp')
    const paid = block.options.find((o: any) => !o.isFree)
    expect(paid).toMatchObject({ productId: oat, sendToReceipt: true })
    expect(paid.id).toBe(4_000_000 + oat)
  })

  it('заказ из configuration проходит валидацию по цене', async () => {
    process.env.MILK_GROUP_PATH = 'on'
    const cfg = await configuration(drink)
    const opts = cfg.milk.byProductId[String(drink)].options as any[]
    const paid = opts.find((o) => !o.isFree)
    const res = resolveItemModifiers(db, drink, 250, [{ modifierId: String(paid.id), groupKey: 'milk' }])
    expect(res.unitPrice).toBe(300) // 250 + 50
    const base = opts.find((o) => o.isFree)
    const withBase = resolveItemModifiers(db, drink, 250, [{ modifierId: String(base.id), groupKey: 'milk' }])
    expect(withBase.unitPrice).toBe(250)
  })

  it('решение «за доплату»: все платные и выбор необязателен', async () => {
    await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [milkCat],
      defaults: [{ categoryId: milkCat, productId: oat }],
      basePricing: [{ categoryId: milkCat, basePricing: 'extra' }],
    })
    process.env.MILK_GROUP_PATH = 'on'
    const cfg = await configuration(drink)
    const block = cfg.milk.byProductId[String(drink)]
    expect(cfg.milk.required).toBe(false)
    expect(block.options.every((o: any) => o.isFree === false && o.sendToReceipt === true)).toBe(true)
    expect(block.options.find((o: any) => o.isDefault).productId).toBe(oat)
  })

  it('групповой путь главнее схемы, когда решение зафиксировано', async () => {
    // сначала назначим схему молока другому товару, чтобы схема существовала
    await adm('POST', `/products/${drink}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: oat, label: 'Овсяное', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    process.env.MILK_GROUP_PATH = 'off'
    const withScheme = await configuration(drink)
    expect(withScheme.milk.byProductId[String(drink)].schemeId).not.toBeNull()

    process.env.MILK_GROUP_PATH = 'on'
    await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [milkCat],
      defaults: [{ categoryId: milkCat, productId: regular }],
      basePricing: [{ categoryId: milkCat, basePricing: 'included' }],
    })
    const withGroup = await configuration(drink)
    const block = withGroup.milk.byProductId[String(drink)]
    expect(block.schemeId).toBeNull()
    expect(block.options.some((o: any) => o.id >= 4_000_000)).toBe(true)
  })
})
