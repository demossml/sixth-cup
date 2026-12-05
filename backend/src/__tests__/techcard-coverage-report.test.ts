/**
 * ФАЗА 1: отчёт покрытия техкартами — только чтение, ничего не меняет.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-coverage-'))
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
const coverage = async () => {
  const r = await adm('GET', '/reports/techcard-coverage')
  if (r.s !== 200) throw new Error(`coverage ${r.s}: ${JSON.stringify(r.j).slice(0, 300)}`)
  return r.j
}
const item = (report: any, id: number) => report.items.find((i: any) => i.productId === id)

describe('отчёт покрытия техкарт', () => {
  it('находит товар без техкарты, пустую техкарту, ручные нормы и дырку по молоку', async () => {
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-cov-${T}`, sortOrder: 1 })).j.id)
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-cov-${T}`, sortOrder: 2 })).j.id)
    const milk = Number((await adm('POST', '/products', { name: `Молоко-cov-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    // капучино со схемой — делает категорию «молочной»
    const cap = Number((await adm('POST', '/products', { name: `Капучино-cov-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${cap}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: milk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    // американо: молочная группа отмечена, схемы нет, техкарта пустая
    const drink = Number((await adm('POST', '/products', { name: `Американо-cov-${T}`, price: 150, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    expect((await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })).s).toBe(200)
    const card = await adm('POST', '/cost/tech-cards', { name: `Американо карта ${T}`, kind: 'dish', productId: drink })
    expect(card.s).toBe(200)

    // ручная норма у отдельного товара
    const itemId = Number(db.prepare(
      `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
    ).run(`Сироп склад ${T}`, 'raw', 'ml', T, T).lastInsertRowid)
    const drinkNoCard = Number((await adm('POST', '/products', { name: `Флэт-cov-${T}`, price: 200, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    db.prepare('INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,NULL)')
      .run(drinkNoCard, itemId, 30)

    const report = await coverage()
    expect(report.totals.products).toBeGreaterThan(0)
    expect(item(report, drink)?.reasons).toContain('tech_card_empty')
    expect(item(report, drink)?.reasons).toContain('milk_group_without_milk')
    expect(item(report, drinkNoCard)?.reasons).toEqual(expect.arrayContaining(['manual_norms']))
  })

  it('размер без техкарты попадает в отчёт, ничего не создавая', async () => {
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-sz-${T}`, sortOrder: 3 })).j.id)
    const card = await adm('POST', '/product-groups', {
      name: `Капучино-размеры-${T}`, categoryId: coffeeCat, sortOrder: 1,
      variants: [
        { label: '200 мл', price: 250, sizeValue: 200, sizeUnit: 'ml', available: true },
        { label: '300 мл', price: 300, sizeValue: 300, sizeUnit: 'ml', available: true },
      ],
    })
    expect(card.s).toBe(200)
    const before = await coverage()
    const rows = before.items.filter((i: any) => i.groupId === Number(card.j.id) || i.name.startsWith(`Капучино-размеры-${T}`))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((r: any) => r.reasons.includes('size_without_tech_card'))).toBe(true)
    // отчёт только читает: количество товаров не изменилось
    const after = await coverage()
    expect(after.totals.products).toBe(before.totals.products)
  })
})
