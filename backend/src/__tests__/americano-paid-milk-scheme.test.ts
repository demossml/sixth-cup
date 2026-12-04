/**
 * V1: у американо появляется блок молока со платными вариантами, а не добавки категории.
 * Данные не заводятся автоматически — тест проверяет, что админские действия владельца
 * (снять группу молока → назначить схему) дают нужную выдачу кассе.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-americano-milk-'))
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
const STORE = `store-am-${T}`
const link = (id: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(id, STORE, uuid)

const mkCategory = async (name: string, rules: Record<string, unknown> = {}) =>
  Number((await adm('POST', '/categories', { name: `${name}-${T}`, sortOrder: 1, ...rules })).j.id)
const mkProduct = async (name: string, price: number, categoryId: number) =>
  Number((await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })).j.id)

const configuration = async (productId: number) =>
  (await (await app.request(`/api/devices/products/${productId}/configuration?storeUuid=${STORE}`)).json()) as any
const catalogProduct = async (productId: number) => {
  const j = (await (await app.request(`/api/devices/catalog?storeUuid=${STORE}`)).json()) as any
  return (j.products as any[]).find((p) => p.id === productId)
}

describe('V1: платное молоко у американо', () => {
  let coffeeCat = 0
  let milkCat = 0
  let regular = 0
  let coconut = 0
  let americano = 0

  it('схема + снятая группа молока → milk не пустой, добавок молока нет', async () => {
    coffeeCat = await mkCategory('Кофе', { selectionMode: 'multiple' })
    milkCat = await mkCategory('Молоко', { selectionMode: 'single', minSelect: 0, maxSelect: 1 })
    regular = await mkProduct('Молоко', 30, milkCat)
    coconut = await mkProduct('Молоко кокосовое', 60, milkCat)
    americano = await mkProduct('Американо', 150, coffeeCat)
    link(americano, `u-am-${T}`)
    link(regular, `u-reg-${T}`)
    link(coconut, `u-coc-${T}`)

    // как на проде: молоко приходит добавками категории
    const initial = await adm('POST', `/products/${americano}/addon-categories`, { categories: [milkCat] })
    expect(initial.s).toBe(200)
    const before = await configuration(americano)
    expect(before.milk).toBeNull()
    expect(before.additions.byProductId[String(americano)].options.map((o: any) => Number(o.productId))).toContain(regular)

    // владелец снимает группу и назначает платную схему
    expect((await adm('POST', `/products/${americano}/addon-categories`, { categories: [] })).s).toBe(200)
    const milkSave = await adm('POST', `/products/${americano}/milk`, {
      name: `Молоко платно ${T}`,
      required: false,
      variants: [
        { productId: regular, label: 'Молоко', isDefault: true, isFree: false, sendToReceipt: true },
        { productId: coconut, label: 'Молоко кокосовое', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(milkSave.s).toBe(200)

    const cfg = await configuration(americano)
    const milk = cfg.milk.byProductId[String(americano)]
    expect(cfg.milk).not.toBeNull()
    // платное молоко необязательно: чёрный американо продаётся без выбора
    expect(cfg.milk.required).toBe(false)
    expect(milk.options.length).toBe(2)
    const byDefault = milk.options.find((o: any) => o.isDefault)
    expect(byDefault).toMatchObject({ productId: regular, isFree: false, sendToReceipt: true, available: true })
    expect(milk.options.every((o: any) => o.isFree === false && o.sendToReceipt === true)).toBe(true)
    // молока в добавках нет ни в каком виде
    const additions = cfg.additions
    const additionProductIds = additions
      ? Object.values(additions.byProductId).flatMap((v: any) => (v?.options ?? []).map((o: any) => Number(o.productId)))
      : []
    expect(additionProductIds).not.toContain(regular)
    expect(additionProductIds).not.toContain(coconut)
    expect(cfg.configErrors).toEqual([])
  })

  it('каталог отдаёт плоское молоко американо и не дублирует его в toppings', async () => {
    const p = await catalogProduct(americano)
    expect(Array.isArray(p.milk)).toBe(true)
    expect(p.milk.length).toBe(2)
    expect(p.milk.some((m: any) => m.isFree)).toBe(false)
    const toppingProductIds = (p.toppings as any[]).map((t) => Number(t.productId))
    expect(toppingProductIds).not.toContain(regular)
    expect(toppingProductIds).not.toContain(coconut)
  })

  it('капучино-подобная карточка сохраняет бесплатную базу', async () => {
    const cap = await mkProduct('Капучино', 250, coffeeCat)
    link(cap, `u-cap-${T}`)
    const save = await adm('POST', `/products/${cap}/milk`, {
      name: `Молоко для капучино ${T}`,
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: coconut, label: 'Молоко кокосовое', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(save.s).toBe(200)
    const cfg = await configuration(cap)
    expect(cfg.milk.required).toBe(true)
    const opts = cfg.milk.byProductId[String(cap)].options
    expect(opts.find((o: any) => o.isDefault)).toMatchObject({ productId: null, isFree: true, sendToReceipt: false })
    expect(opts.filter((o: any) => !o.isFree).length).toBe(1)
  })
})
