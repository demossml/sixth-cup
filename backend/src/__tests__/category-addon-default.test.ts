/**
 * Дефолтная опция группы допов на карточке: «без сахара» за 0 ₽ выбирается сразу,
 * не требует uuid точки и не идёт в чек; платный дефолт — обычная опция с uuid.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-addon-default-'))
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
const STORE = `store-def-${T}`

const mkCategory = async (body: Record<string, unknown>) => Number((await adm('POST', '/categories', { sortOrder: 1, ...body })).j.id)
const mkProduct = async (name: string, price: number, categoryId: number) =>
  Number((await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })).j.id)
const link = (productId: number) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(productId, STORE, `u-${productId}-${T}`)

const configuration = async (productId: number) =>
  (await (await app.request(
    `/api/devices/products/${productId}/configuration?storeUuid=${encodeURIComponent(STORE)}`,
    { headers: { 'X-Evotor-Store-Uuid': STORE } },
  )).json()) as any

const options = (cfg: any, productId: number) => cfg.additions.byProductId[String(productId)].options as any[]

describe('дефолтная опция группы', () => {
  let drink = 0
  let sugarCat = 0
  let withSugar = 0
  let noSugar = 0
  let paidCat = 0
  let paidDefault = 0

  it('дефолт 0 ₽ → isDefault + zeroOption, без uuid и без чека', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-def-${T}`, selectionMode: 'single', minSelect: 1 })
    sugarCat = await mkCategory({ name: `Сахар-def-${T}`, selectionMode: 'single', minSelect: 1 })
    drink = await mkProduct('Капучино-def', 250, coffeeCat)
    link(drink)
    withSugar = await mkProduct('С сахаром', 0, sugarCat)
    noSugar = await mkProduct('Без сахара', 0, sugarCat)
    // uuid есть только у «С сахаром» — дефолт всё равно должен быть доступен
    link(withSugar)

    const save = await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [sugarCat],
      defaults: [{ categoryId: sugarCat, productId: noSugar }],
    })
    expect(save.s).toBe(200)

    const cfg = await configuration(drink)
    const opts = options(cfg, drink)
    const def = opts.find((o) => o.productId === noSugar)
    const other = opts.find((o) => o.productId === withSugar)
    expect(def).toMatchObject({ isDefault: true, zeroOption: true, available: true, priceRub: 0, sendToReceipt: false })
    expect(other).toMatchObject({ isDefault: false, zeroOption: false, sendToReceipt: false })
    expect(cfg.configErrors).toEqual([])
  })

  it('дефолт с ценой > 0 — обычная опция, uuid нужен', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-paid-${T}` })
    paidCat = await mkCategory({ name: `Сиропы-paid-${T}`, selectionMode: 'multiple', maxSelect: 2 })
    const drink2 = await mkProduct('Латте-paid', 300, coffeeCat)
    link(drink2)
    paidDefault = await mkProduct('Ваниль-paid', 40, paidCat)
    const notDefault = await mkProduct('Карамель-paid', 40, paidCat)
    link(notDefault)
    // без uuid платная опция в кассу не уходит — дефолт это не «оживляет»
    await adm('POST', `/products/${drink2}/addon-categories`, {
      categories: [paidCat],
      defaults: [{ categoryId: paidCat, productId: paidDefault }],
    })
    expect(options(await configuration(drink2), drink2).some((o) => o.productId === paidDefault)).toBe(false)
    link(paidDefault)

    await adm('POST', `/products/${drink2}/addon-categories`, {
      categories: [paidCat],
      defaults: [{ categoryId: paidCat, productId: paidDefault }],
    })

    const opts = options(await configuration(drink2), drink2)
    const def = opts.find((o) => o.productId === paidDefault)
    expect(def).toMatchObject({ isDefault: true, zeroOption: false, available: true, sendToReceipt: true })
    expect(opts.find((o) => o.productId === notDefault)).toMatchObject({ isDefault: false, available: true })
  })

  it('дефолт чужой группы отклоняется', async () => {
    const r = await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [sugarCat],
      defaults: [{ categoryId: sugarCat, productId: paidDefault }],
    })
    expect(r.s).toBe(400)
  })

  it('явное снятие дефолта работает', async () => {
    await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [sugarCat],
      defaults: [{ categoryId: sugarCat, productId: null }],
    })
    const opts = options(await configuration(drink), drink)
    expect(opts.every((o) => o.isDefault === false)).toBe(true)
    // и вернули обратно для следующего теста
    await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [sugarCat],
      defaults: [{ categoryId: sugarCat, productId: noSugar }],
    })
  })

  it('обычное сохранение карточки не стирает дефолт', async () => {
    const current = (await adm('GET', `/products/${drink}/addon-categories`)).j
    expect(current.defaults[String(sugarCat)]).toBe(noSugar)
    const row = db.prepare('SELECT name, price, icon, available, category_id AS categoryId FROM products WHERE id=?').get(drink) as any
    const saved = await adm('POST', '/products', {
      id: drink, name: row.name, price: row.price, icon: row.icon, available: !!row.available,
      categoryId: row.categoryId, addonCategoryIds: [sugarCat],
    })
    expect(saved.s).toBe(200)
    const cfg = await configuration(drink)
    const def = options(cfg, drink).find((o) => o.productId === noSugar)
    expect(def.isDefault).toBe(true)
    expect(def.zeroOption).toBe(true)
  })
})
