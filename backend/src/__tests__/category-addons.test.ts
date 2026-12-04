/**
 * Допы из «настоящих» групп каталога: группа = categories, товар в группе = products.category_id.
 * Галка группы на карточке → все товары этой группы становятся допами на кассе и в PWA.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-cat-addons-'))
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
const STORE = `store-cat-${T}`

const mkCategory = async (name: string): Promise<number> => {
  const r = await adm('POST', '/categories', { name: `${name}-${T}`, sortOrder: 1 })
  return Number(r.j.id)
}
const mkProduct = async (name: string, price: number, categoryId: number): Promise<number> => {
  const r = await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })
  return Number(r.j.id)
}
const link = (productId: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(productId, STORE, `${uuid}-${T}`)

const configuration = async (productId: number) =>
  (await (await app.request(
    `/api/devices/products/${productId}/configuration?storeUuid=${encodeURIComponent(STORE)}`,
    { headers: { 'X-Evotor-Store-Uuid': STORE } },
  )).json()) as any

describe('допы из групп каталога', () => {
  let coffeeCat = 0
  let syrupCat = 0
  let drinkId = 0
  let syrupA = 0
  let syrupB = 0

  it('своя группа не предлагается, чужая — с составом', async () => {
    coffeeCat = await mkCategory('Кофе-группа')
    syrupCat = await mkCategory('Сиропы-группа')
    drinkId = await mkProduct('Капучино-группы', 250, coffeeCat)
    link(drinkId, `u-drink-${drinkId}`)
    syrupA = await mkProduct('Сироп-А', 40, syrupCat)
    syrupB = await mkProduct('Сироп-Б', 45, syrupCat)
    link(syrupA, `u-sa-${syrupA}`)
    link(syrupB, `u-sb-${syrupB}`)

    const r = await adm('GET', `/products/${drinkId}/addon-categories`)
    expect(r.s).toBe(200)
    expect(r.j.ownCategoryId).toBe(coffeeCat)
    const ids = (r.j.categories as any[]).map((c) => c.id)
    expect(ids).not.toContain(coffeeCat)
    const syrup = (r.j.categories as any[]).find((c) => c.id === syrupCat)
    expect(syrup.count).toBe(2)
    expect(syrup.goodsList).toEqual([`Сироп-А-${T}`, `Сироп-Б-${T}`])
  })

  it('галка группы даёт ≥2 опции в configuration с groupKey = id группы', async () => {
    const r = await adm('POST', `/products/${drinkId}/addon-categories`, { categories: [syrupCat] })
    expect(r.s).toBe(200)
    expect(r.j.categories).toEqual([syrupCat])

    const cfg = await configuration(drinkId)
    const opts = cfg.additions.byProductId[String(drinkId)].options as any[]
    expect(opts.length).toBeGreaterThanOrEqual(2)
    expect(opts.every((o) => o.groupKey === String(syrupCat))).toBe(true)
    expect(opts.map((o) => o.name).sort()).toEqual([`Сироп-А-${T}`, `Сироп-Б-${T}`].sort())
  })

  it('каталог кассы и PWA отдают те же допы', async () => {
    const cat = (await (await app.request(`/api/devices/catalog?storeUuid=${encodeURIComponent(STORE)}`)).json()) as any
    const row = (cat.products as any[]).find((p) => p.id === drinkId)
    expect((row.toppings as any[]).map((t) => t.name).sort()).toEqual([`Сироп-А-${T}`, `Сироп-Б-${T}`].sort())

    const pwa = (await (await app.request(`/api/directory/config/${drinkId}?storeUuid=${encodeURIComponent(STORE)}`)).json()) as any
    const group = (pwa.addons ?? []).find((g: any) => g.key === String(syrupCat))
    expect(group).toBeTruthy()
    expect(group.label).toBe(`Сиропы-группа-${T}`)
  })

  it('снятая галка убирает секцию', async () => {
    await adm('POST', `/products/${drinkId}/addon-categories`, { categories: [] })
    const cfg = await configuration(drinkId)
    expect(cfg.additions).toBeNull()
  })

  it('свою группу назначить нельзя', async () => {
    const r = await adm('POST', `/products/${drinkId}/addon-categories`, { categories: [coffeeCat] })
    expect(r.s).toBe(400)
    expect(String(r.j.error ?? '')).toMatch(/не может быть его допом/)
  })

  it('группы отправляются основной кнопкой сохранения товара', async () => {
    const r = await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      categoryId: coffeeCat, addonCategoryIds: [syrupCat],
    })
    expect(r.s).toBe(200)
    const cfg = await configuration(drinkId)
    expect(cfg.additions.byProductId[String(drinkId)].options.length).toBeGreaterThanOrEqual(2)
  })
})
