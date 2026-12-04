/**
 * Молоко не идёт двумя путями: нельзя добавить в допы группу, в которой лежат товары
 * назначенной схемы молока. Исторические галки не блокируют обычное сохранение карточки.
 * Ничего не переименовывается и не выключается — только проверка.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-milk-guard-'))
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

const mkCategory = async (name: string) => Number((await adm('POST', '/categories', { name: `${name}-${T}`, sortOrder: 1 })).j.id)
const mkProduct = async (name: string, price: number, categoryId: number) =>
  Number((await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })).j.id)

/** Молочная схема на карточке: «бесплатная база + платный товар». */
const attachMilk = async (productId: number, milkProductId: number) => {
  const r = await adm('POST', `/products/${productId}/milk`, {
    variants: [
      { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
      { productId: milkProductId, label: 'Молоко овсяное', isDefault: false, isFree: false, sendToReceipt: true },
    ],
  })
  expect(r.s).toBe(200)
}

describe('конфликт «схема молока + группа молока»', () => {
  let coffeeCat = 0
  let milkCat = 0
  let oat = 0
  let cappuccino = 0

  it('новичок: добавление группы молока к карточке со схемой → 400', async () => {
    coffeeCat = await mkCategory('Кофе')
    milkCat = await mkCategory('Молоко')
    oat = await mkProduct('Молоко овсяное', 50, milkCat)
    cappuccino = await mkProduct('Капучино', 250, coffeeCat)
    await attachMilk(cappuccino, oat)

    const r = await adm('POST', `/products/${cappuccino}/addon-categories`, { categories: [milkCat] })
    expect(r.s).toBe(400)
    expect(String(r.j?.error ?? '')).toMatch(/Молоко уже из схемы/)
  })

  it('GET карточки помечает группу как конфликтную', async () => {
    const r = await adm('GET', `/products/${cappuccino}/addon-categories`)
    expect(r.s).toBe(200)
    const cat = (r.j.categories as any[]).find((c) => c.id === milkCat)
    expect(cat.milkConflict).toBe(true)
    expect(r.j.milkConflicts).toEqual([])
  })

  it('назначение схемы молока при отмеченной группе молока → 400', async () => {
    const americano = await mkProduct('Американо', 150, coffeeCat)
    const first = await adm('POST', `/products/${americano}/addon-categories`, { categories: [milkCat] })
    expect(first.s).toBe(200)
    const r = await adm('POST', '/products', {
      id: americano, name: `Американо-${T}`, price: 150, icon: 'Coffee', available: true,
      categoryId: coffeeCat, milkSchemeId: 1,
    })
    expect(r.s).toBe(400)
    expect(String(r.j?.error ?? '')).toMatch(/уберите группу/)
  })

  it('историческая галка не блокирует обычное сохранение карточки', async () => {
    // имитируем данные прода: схема есть, галка на молочную группу уже стоит
    db.prepare('INSERT OR IGNORE INTO product_addon_categories(product_id,category_id,sort_order,created_at) VALUES(?,?,0,1)')
      .run(cappuccino, milkCat)
    const row = db.prepare('SELECT name, price, category_id AS categoryId FROM products WHERE id=?').get(cappuccino) as any
    const save = await adm('POST', '/products', {
      id: cappuccino, name: row.name, price: row.price, icon: 'Coffee', available: true,
      categoryId: row.categoryId, milkSchemeId: 1,
    })
    expect(save.s).toBe(200)
    const after = await adm('GET', `/products/${cappuccino}/addon-categories`)
    expect(after.j.selected).toContain(milkCat)
    expect(after.j.milkConflicts.length).toBe(1)
  })

  it('без схемы молока группа молока — обычные допы', async () => {
    const drink = await mkProduct('Американо без схемы', 150, coffeeCat)
    const r = await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })
    expect(r.s).toBe(200)
    expect(r.j.warnings ?? []).toEqual([])
  })
})
