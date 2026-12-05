/**
 * ФАЗА 7: одна карточка не может получать молоко двумя путями.
 * Новый конфликт отклоняется, исторические записи не ломают обычное сохранение.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-nodouble-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
delete process.env.MILK_GROUP_PATH

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()

describe('запрет двух путей молока', () => {
  let coffeeCat = 0
  let milkCat = 0
  let milk = 0
  let drink = 0

  const setup = async () => {
    coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-nd-${T}`, sortOrder: 1 })).j.id)
    milkCat = Number((await adm('POST', '/categories', { name: `Молоко-nd-${T}`, sortOrder: 2 })).j.id)
    milk = Number((await adm('POST', '/products', { name: `Молоко-nd-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    drink = Number((await adm('POST', '/products', { name: `Капучино-nd-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${drink}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: milk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
  }

  it('решение «входит» при назначенной схеме → 400', async () => {
    await setup()
    const r = await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [milkCat],
      defaults: [{ categoryId: milkCat, productId: milk }],
      basePricing: [{ categoryId: milkCat, basePricing: 'included' }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toMatch(/уберите группу|снимите схему/i)
  })

  it('обычная (не молочная) группа по-прежнему отмечается', async () => {
    const syrupCat = Number((await adm('POST', '/categories', { name: `Сиропы-nd-${T}`, sortOrder: 3 })).j.id)
    const r = await adm('POST', `/products/${drink}/addon-categories`, { categories: [syrupCat] })
    expect(r.s).toBe(200)
  })

  it('историческая запись (схема + группа) не ломает обычное сохранение карточки', async () => {
    const row = db.prepare('SELECT name, price, category_id AS categoryId FROM products WHERE id=?').get(drink) as any
    const save = await adm('POST', '/products', {
      id: drink, name: row.name, price: row.price, icon: 'Coffee', available: true, categoryId: row.categoryId,
      milkSchemeId: 1,
    })
    expect(save.s).toBe(200)
  })

  it('после снятия схемы решение сохраняется', async () => {
    // сначала убираем схему — дальше решение допустимо
    const row = db.prepare('SELECT name, price, category_id AS categoryId FROM products WHERE id=?').get(drink) as any
    expect((await adm('POST', '/products', {
      id: drink, name: row.name, price: row.price, icon: 'Coffee', available: true,
      categoryId: row.categoryId, milkSchemeId: null,
    })).s).toBe(200)
    const r = await adm('POST', `/products/${drink}/addon-categories`, {
      categories: [milkCat],
      defaults: [{ categoryId: milkCat, productId: milk }],
      basePricing: [{ categoryId: milkCat, basePricing: 'included' }],
    })
    expect(r.s).toBe(200)
    const after = (await adm('GET', `/products/${drink}/addon-categories`)).j
    expect(after.basePricing[String(milkCat)]).toBe('included')
  })
})

describe('отчёт «две дороги»', () => {
  it('историческую карточку показывает, ничего не меняя', async () => {
    // создаём состояние напрямую в БД: схема + решение (страхуемся от запрета в API)
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-rep-${T}`, sortOrder: 20 })).j.id)
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-rep-${T}`, sortOrder: 21 })).j.id)
    const milk = Number((await adm('POST', '/products', { name: `Молоко-rep-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    const drink = Number((await adm('POST', '/products', { name: `Латте-rep-${T}`, price: 300, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    const scheme = await adm('POST', `/products/${drink}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: milk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(scheme.s).toBe(200)
    const schemeId = Number((db.prepare('SELECT milk_scheme_id AS id FROM products WHERE id=?').get(drink) as { id: number }).id)
    db.prepare(
      `INSERT OR REPLACE INTO product_addon_categories(product_id, category_id, sort_order, created_at, default_product_id, base_pricing)
       VALUES(?,?,?,?,?,?)`,
    ).run(drink, milkCat, 0, Date.now(), milk, 'included')

    const r = await adm('GET', '/reports/double-milk')
    expect(r.s).toBe(200)
    expect(r.j.total).toBeGreaterThanOrEqual(1)
    const row = r.j.rows.find((x: any) => x.productId === drink)
    expect(row).toBeTruthy()
    expect(row.milkSchemeId).toBe(schemeId)
    expect(row.groups[0].basePricing).toBe('included')
  })
})
