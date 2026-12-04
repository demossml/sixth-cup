/**
 * Правила выбора на группе допов (категория каталога): режим, минимум, максимум.
 * Выдача кассе расширяется аддитивно: required/maxCount у опций + блок additionGroups.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-group-rules-'))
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
const STORE = `store-rules-${T}`

const mkCategory = async (body: Record<string, unknown>): Promise<number> => {
  const r = await adm('POST', '/categories', { sortOrder: 1, ...body })
  expect(r.s).toBe(200)
  return Number(r.j.id)
}
const mkProduct = async (name: string, price: number, categoryId: number): Promise<number> => {
  const r = await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })
  return Number(r.j.id)
}
const link = (productId: number) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(productId, STORE, `u-${productId}-${T}`)

const configuration = async (productId: number) =>
  (await (await app.request(
    `/api/devices/products/${productId}/configuration?storeUuid=${encodeURIComponent(STORE)}`,
    { headers: { 'X-Evotor-Store-Uuid': STORE } },
  )).json()) as any

const catalogProduct = async (productId: number) => {
  const json = (await (await app.request(`/api/devices/catalog?storeUuid=${encodeURIComponent(STORE)}`, {
    headers: { 'X-Evotor-Store-Uuid': STORE },
  })).json()) as any
  return (json.products as any[]).find((p) => Number(p.id) === productId)
}

describe('правила группы допов', () => {
  let drinkId = 0
  let syrupCat = 0
  let singleCat = 0

  it('single + min_select=1 → опции обязательные, максимум 1', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-${T}` })
    singleCat = await mkCategory({ name: `Сахар-${T}`, selectionMode: 'single', minSelect: 1, maxSelect: 5 })
    drinkId = await mkProduct('Капучино-правила', 250, coffeeCat)
    link(drinkId)
    const withSugar = await mkProduct('С сахаром', 0, singleCat)
    const noSugar = await mkProduct('Без сахара', 0, singleCat)
    link(withSugar)
    link(noSugar)

    const r = await adm('POST', `/products/${drinkId}/addon-categories`, { categories: [singleCat] })
    expect(r.s).toBe(200)

    const cfg = await configuration(drinkId)
    const opts = cfg.additions.byProductId[String(drinkId)].options as any[]
    expect(opts).toHaveLength(2)
    // HTTP-схема нормализует single → max 1, даже если в запросе был max 5.
    expect(opts.every((o) => o.required === true)).toBe(true)
    expect(opts.every((o) => o.maxCount === 1)).toBe(true)
    expect(cfg.additionGroups).toEqual([
      { key: String(singleCat), label: expect.stringContaining('Сахар'), selectionMode: 'single', minSelect: 1, maxSelect: 1, required: true },
    ])
  })

  it('multiple + max_select=2 → maxCount 2, необязательно', async () => {
    const coffeeCat2 = await mkCategory({ name: `Кофе-2-${T}` })
    syrupCat = await mkCategory({ name: `Сиропы-${T}`, selectionMode: 'multiple', minSelect: 0, maxSelect: 2 })
    const drink2 = await mkProduct('Латте-правила', 260, coffeeCat2)
    link(drink2)
    const s1 = await mkProduct('Ваниль', 40, syrupCat)
    const s2 = await mkProduct('Карамель', 40, syrupCat)
    const s3 = await mkProduct('Орех', 40, syrupCat)
    for (const id of [s1, s2, s3]) link(id)
    await adm('POST', `/products/${drink2}/addon-categories`, { categories: [syrupCat] })

    const cfg = await configuration(drink2)
    const opts = cfg.additions.byProductId[String(drink2)].options as any[]
    expect(opts).toHaveLength(3)
    expect(opts.every((o) => o.maxCount === 2)).toBe(true)
    expect(opts.every((o) => o.required === false)).toBe(true)
    const group = cfg.additionGroups.find((g: any) => g.key === String(syrupCat))
    expect(group).toMatchObject({ selectionMode: 'multiple', minSelect: 0, maxSelect: 2, required: false })
  })

  it('каталог отдаёт те же правила и не теряет toppings', async () => {
    const p = await catalogProduct(drinkId)
    expect(p.toppings).toHaveLength(2)
    expect(p.addonGroups).toEqual([
      { key: String(singleCat), label: expect.stringContaining('Сахар'), selectionMode: 'single', minSelect: 1, maxSelect: 1, required: true },
    ])
  })

  it('max < min не сохраняется', async () => {
    const r = await adm('PATCH', `/categories/${syrupCat}`, { minSelect: 3, maxSelect: 2 })
    expect(r.s).toBe(400)
  })

  it('контракт кассы не сузился: ключи опций и ответа на месте', async () => {
    const cfg = await configuration(drinkId)
    for (const key of ['ok', 'schemaVersion', 'storeUuid', 'productId', 'generatedAt', 'volumes', 'milk', 'choices', 'additions', 'configErrors', 'additionGroups']) {
      expect(cfg).toHaveProperty(key)
    }
    const opt = cfg.additions.byProductId[String(drinkId)].options[0]
    for (const key of ['id', 'productId', 'name', 'groupKey', 'evotorUuid', 'priceRub', 'required', 'maxCount', 'isDefault', 'zeroOption', 'available', 'sendToReceipt']) {
      expect(opt).toHaveProperty(key)
    }
    const p = await catalogProduct(drinkId)
    for (const key of ['id', 'productId', 'name', 'price', 'priceRub', 'groupKey', 'evotorUuid', 'required', 'maxCount', 'isDefault', 'zeroOption', 'available', 'notReadyReason']) {
      expect(p.toppings[0]).toHaveProperty(key)
    }
  })

  it('схема без галок остаётся легаси-путём', async () => {
    const schemeId = Number(db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)')
      .run(`Схема-rules-${T}`, T, T).lastInsertRowid)
    const coffeeCat3 = await mkCategory({ name: `Кофе-3-${T}` })
    const drink3 = await mkProduct('Американо-схема', 150, coffeeCat3)
    link(drink3)
    const addonCat = await mkCategory({ name: `Посыпки-${T}` })
    const sprinkle = await mkProduct('Корица', 20, addonCat)
    link(sprinkle)
    db.prepare(`INSERT INTO modifier_scheme_options(scheme_id,kind,product_id,modifier_id,name,group_key,is_default,required,max_count,sort_order)
                VALUES(?,'product',?,NULL,NULL,'sprinkle',0,0,1,0)`).run(schemeId, sprinkle)
    db.prepare('UPDATE products SET modifier_scheme_id=? WHERE id=?').run(schemeId, drink3)

    const cfg = await configuration(drink3)
    const opts = cfg.additions.byProductId[String(drink3)].options as any[]
    expect(opts).toHaveLength(1)
    expect(opts[0].groupKey).toBe('sprinkle')
    expect(cfg.additionGroups).toEqual([])
  })
})
