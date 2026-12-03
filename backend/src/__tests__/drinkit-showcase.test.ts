/**
 * Drinkit-витрина: кофеин/декаф, подкатегории, секции главной, Кофепасс,
 * апселл «вместе вкуснее» и способы оплаты. Все поля — аддитивные к /api/directory.
 */
import { describe, expect, it, beforeAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-drinkit-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const directory = async () => {
  const r = await app.request('/api/directory')
  expect(r.status).toBe(200)
  return (await r.json()) as any
}

let productId = 0
let categoryId = 0

beforeAll(async () => {
  const cat = await adm('POST', '/categories', { name: 'Кофе', sortOrder: 1, available: true, decafFilter: true })
  expect(cat.s).toBe(200)
  categoryId = Number(cat.j.id)
  const sub = await adm('POST', '/categories', { name: 'Кофе с молоком', sortOrder: 2, available: true, parentId: categoryId })
  expect(sub.s).toBe(200)

  const p = await adm('POST', '/products', {
    name: 'Капучино', price: 335, icon: 'Coffee', available: true, categoryId,
    caffeineMg: 258, isDecaf: false, recipeSeconds: 240,
    calories: 192, proteinG: 9.4, fatG: 9.9, carbsG: 14.8,
  })
  expect(p.s).toBe(200)
  productId = Number(p.j.id)
})

describe('каталог Drinkit', () => {
  it('отдаёт кофеин, декаф, время приготовления и подкатегории', async () => {
    const d = await directory()
    const p = d.products.find((x: any) => x.id === productId)
    expect(p).toMatchObject({ caffeineMg: 258, isDecaf: false, prepMinutes: 4 })
    const cat = d.categories.find((c: any) => c.id === categoryId)
    expect(cat).toMatchObject({ decafFilter: true })
    expect(d.categories.some((c: any) => c.parentId === categoryId)).toBe(true)
  })

  it('конфиг товара считает БЖУ и время', async () => {
    const r = await app.request(`/api/directory/config/${productId}`)
    expect(r.status).toBe(200)
    const cfg = (await r.json()) as any
    expect(cfg.caffeineMg).toBe(258)
    expect(cfg.prepMinutes).toBe(4)
    expect(cfg.calories).toBe(192)
  })
})

describe('секции главной', () => {
  it('секция и её позиции доезжают до гостя', async () => {
    const sec = await adm('POST', '/home-sections', {
      key: 'kitbox', title: 'китбокс', kind: 'rail', sortOrder: 1, active: true,
      items: [{ productId, sortOrder: 0 }],
    })
    expect(sec.s).toBe(200)
    const d = await directory()
    const found = d.homeSections.find((s: any) => s.key === 'kitbox')
    expect(found?.title).toBe('китбокс')
    expect(found?.items[0]?.productId).toBe(productId)
  })
})

describe('кофепасс', () => {
  it('создаёт скрытый SKU и отдаёт оффер гостю', async () => {
    const r = await adm('POST', '/coffee-pass', {
      title: '10 напитков', subtitle: 'Любые напитки', price: 3690, drinksCount: 10, active: true,
    })
    expect(r.s).toBe(200)
    expect(r.j.productId).toBeGreaterThan(0)
    const d = await directory()
    expect(d.coffeePass[0]).toMatchObject({ title: '10 напитков', price: 3690, drinksCount: 10 })
    // Скрытый SKU не попадает в меню.
    expect(d.products.some((p: any) => p.id === r.j.productId)).toBe(false)
  })
})

describe('апселл и оплата', () => {
  it('включённый апселл отдаётся в каталоге и конфиге', async () => {
    const save = await adm('PUT', '/cashier/upsell', {
      enabled: true, defaultProductIds: [productId], byProductId: {},
    })
    expect(save.s).toBe(200)
    const d = await directory()
    expect(d.upsell.default).toContain(productId)
    const cfg = await app.request(`/api/directory/config/${productId}`)
    const body = (await cfg.json()) as any
    expect(body.upsellProductIds).toContain(productId)
  })

  it('способы оплаты управляются и доезжают до гостя', async () => {
    const put = await adm('PUT', '/payment-methods', { card: true, sbp: false })
    expect(put.s).toBe(200)
    const d = await directory()
    expect(d.paymentMethods).toEqual({ card: true, sbp: false })
    // Оба способа выключить нельзя.
    const bad = await adm('PUT', '/payment-methods', { card: false, sbp: false })
    expect(bad.s).toBe(400)
    await adm('PUT', '/payment-methods', { card: true, sbp: true })
  })
})

describe('топпинги', () => {
  it('группа «Посыпки» и цена топпинга видны в конфиге', async () => {
    const mod = await adm('POST', '/modifiers', { name: 'Посыпка Мандарин', price: 25, groupKey: 'sprinkle', available: true })
    expect(mod.s).toBe(200)
    const scheme = await adm('POST', '/modifier-schemes', {
      name: 'Топпинги капучино',
      options: [{ kind: 'modifier', modifierId: mod.j.id, groupKey: 'sprinkle', sortOrder: 0 }],
    })
    expect(scheme.s).toBe(200)
    const upd = await adm('POST', '/products', {
      id: productId, name: 'Капучино', price: 335, icon: 'Coffee', available: true, categoryId,
      modifierSchemeId: scheme.j.id, caffeineMg: 258,
    })
    expect(upd.s).toBe(200)
    const r = await app.request(`/api/directory/config/${productId}`)
    const cfg = (await r.json()) as any
    const group = cfg.addons.find((g: any) => g.key === 'sprinkle')
    expect(group.label).toBe('Посыпки')
    expect(group.options[0]).toMatchObject({ name: 'Посыпка Мандарин', priceRub: 25 })
  })
})
