/**
 * ФАЗА 5: предложение базы молока по техкарте — только чтение.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-bom-prop-'))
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

const mkItem = (name: string) => Number(db.prepare(
  `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
).run(name, 'raw', 'ml', T, T).lastInsertRowid)

describe('предложение базы молока', () => {
  let coffeeCat = 0
  let milkCat = 0
  let regularMilk = 0
  let oatMilk = 0
  let milkItem = 0

  it('одно молоко в составе → «входит», количество из техкарты', async () => {
    coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-prop-${T}`, sortOrder: 1 })).j.id)
    milkCat = Number((await adm('POST', '/categories', { name: `Молоко-prop-${T}`, sortOrder: 2 })).j.id)
    milkItem = mkItem(`Молоко склад prop ${T}`)

    regularMilk = Number((await adm('POST', '/products', { name: `Молоко-prop-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    oatMilk = Number((await adm('POST', '/products', { name: `Овсяное-prop-${T}`, price: 50, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    expect((await adm('PATCH', `/products/${regularMilk}`, { stockItemId: milkItem })).s).toBe(200)

    // Схема молока живёт на отдельном «эталоне»: категория становится молочной,
    // а рабочие карточки остаются без схемы и могут отмечать группу.
    const host = Number((await adm('POST', '/products', { name: `Эталон-prop-${T}`, price: 100, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${host}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: regularMilk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
        { productId: oatMilk, label: 'Овсяное', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })

    const drink = Number((await adm('POST', '/products', { name: `Капучино-prop-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    expect((await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })).s).toBe(200)

    const card = await adm('POST', '/cost/tech-cards', {
      name: `Капучино prop ${T}`, kind: 'dish', productId: drink,
      lines: [{ stockItemId: milkItem, qtyBrutto: 150 }],
    })
    expect(card.s).toBe(200)
    expect((await adm('POST', `/cost/tech-cards/${Number(card.j.card.id)}/publish`, {})).s).toBe(200)

    const proposal = (await adm('GET', `/products/${drink}/base-proposal?categoryId=${milkCat}`)).j.proposal
    expect(proposal.kind).toBe('included')
    expect(proposal.baseProductId).toBe(regularMilk)
    expect(proposal.baseQty).toBe(150)
    expect(proposal.reason).toMatch(/входит/i)
  })

  it('нет молока в составе → «за доплату»', async () => {
    const drink = Number((await adm('POST', '/products', { name: `Американо-prop-${T}`, price: 150, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })
    const bean = mkItem(`Зерно prop ${T}`)
    const card = await adm('POST', '/cost/tech-cards', {
      name: `Американо prop ${T}`, kind: 'dish', productId: drink,
      lines: [{ stockItemId: bean, qtyBrutto: 18 }],
    })
    await adm('POST', `/cost/tech-cards/${Number(card.j.card.id)}/publish`, {})

    const proposal = (await adm('GET', `/products/${drink}/base-proposal?categoryId=${milkCat}`)).j.proposal
    expect(proposal.kind).toBe('extra')
    expect(proposal.baseProductId).toBeNull()
  })

  it('нет техкарты → «нет данных», а не выдуманное решение', async () => {
    const drink = Number((await adm('POST', '/products', { name: `Флэт-prop-${T}`, price: 200, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [milkCat] })
    const proposal = (await adm('GET', `/products/${drink}/base-proposal?categoryId=${milkCat}`)).j.proposal
    expect(proposal.kind).toBe('no_data')
  })

  it('не молочная группа → null (правило другое)', async () => {
    const drink = Number((await adm('POST', '/products', { name: `Просто-prop-${T}`, price: 200, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    const proposal = (await adm('GET', `/products/${drink}/base-proposal?categoryId=${coffeeCat}`)).j.proposal
    expect(proposal).toBeNull()
  })

  it('сводный отчёт считает по типам и ничего не меняет', async () => {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n
    const r = await adm('GET', '/reports/milk-base-proposals')
    expect(r.s).toBe(200)
    expect(r.j.items.length).toBeGreaterThan(0)
    expect(r.j.totals.included).toBeGreaterThanOrEqual(1)
    expect(r.j.totals.extra).toBeGreaterThanOrEqual(1)
    expect(r.j.totals.no_data).toBeGreaterThanOrEqual(1)
    const after = (db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n
    expect(after).toBe(before)
  })
})

describe('подсказка в карточке', () => {
  it('GET addon-categories помечает молочную группу', async () => {
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-hint-${T}`, sortOrder: 10 })).j.id)
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-hint-${T}`, sortOrder: 11 })).j.id)
    const milk = Number((await adm('POST', '/products', { name: `Молоко-hint-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    const host = Number((await adm('POST', '/products', { name: `Эталон-hint-${T}`, price: 100, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    await adm('POST', `/products/${host}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: milk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    const drink = Number((await adm('POST', '/products', { name: `Латте-hint-${T}`, price: 300, icon: 'Coffee', available: true, categoryId: coffeeCat })).j.id)
    const r = await adm('GET', `/products/${drink}/addon-categories`)
    const row = (r.j.categories as any[]).find((c) => c.id === milkCat)
    expect(row.isMilkGroup).toBe(true)
    const other = (r.j.categories as any[]).find((c) => c.id !== milkCat)
    expect(other.isMilkGroup).toBe(false)
  })
})
