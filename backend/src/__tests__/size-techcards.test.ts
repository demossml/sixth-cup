/**
 * ФАЗА 3a: размеры карточки и их техкарты — только чтение.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-sizes-'))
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

describe('размеры и техкарты карточки', () => {
  it('показывает размеры, техкарты, молоко и себестоимость, ничего не создавая', async () => {
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-sz-${T}`, sortOrder: 1 })).j.id)
    const coffeeCat = Number((await adm('POST', '/categories', { name: `Кофе-sz2-${T}`, sortOrder: 2 })).j.id)
    const milkItem = Number(db.prepare(
      `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
    ).run(`Молоко склад sz ${T}`, 'raw', 'ml', T, T).lastInsertRowid)
    // молочный товар с явной связью «товар = ингредиент»
    const milk = Number((await adm('POST', '/products', { name: `Молоко-tovar-${T}`, price: 30, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    await adm('PATCH', `/products/${milk}`, { stockItemId: milkItem, isMono: true })

    // капучино со схемой молока — категория становится «молочной»
    const card = await adm('POST', '/product-groups', {
      name: `Капучино-sz-${T}`, categoryId: coffeeCat, sortOrder: 1,
      variants: [
        { label: '200 мл', price: 250, sizeValue: 200, sizeUnit: 'ml', available: true },
        { label: '300 мл', price: 300, sizeValue: 300, sizeUnit: 'ml', available: true },
      ],
    })
    expect(card.s).toBe(200)
    const variants = (await adm('GET', '/product-groups')).j.groups.find((g: any) => g.id === Number(card.j.id)).variants as any[]
    const first = Number(variants[0].id)
    await adm('POST', `/products/${first}/milk`, {
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: milk, label: 'Молоко', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })

    // техкарта первого размера: 150 мл молока
    const tc = await adm('POST', '/cost/tech-cards', {
      name: `Капучино 200 карта ${T}`, kind: 'dish', productId: first,
      lines: [{ stockItemId: milkItem, qtyBrutto: 150 }],
    })
    expect(tc.s).toBe(200)
    expect((await adm('POST', `/cost/tech-cards/${Number(tc.j.card.id)}/publish`, {})).s).toBe(200)

    const before = db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }
    const report = (await adm('GET', `/products/${first}/size-techcards`)).j
    expect(report.groupId).toBe(Number(card.j.id))
    expect(report.rows).toHaveLength(2)
    const withCard = report.rows.find((r: any) => r.productId === first)
    const withoutCard = report.rows.find((r: any) => r.productId !== first)
    expect(withCard.techCardId).not.toBeNull()
    expect(withCard.lines).toBe(1)
    expect(withCard.baseMilkQty).toBe(150)
    expect(withCard.baseMilkItem).toContain('Молоко склад')
    expect('costRub' in withCard).toBe(true) // себестоимость может быть null, если у сырья нет цены
    expect(withoutCard.techCardId).toBeNull()
    expect(withoutCard.baseMilkQty).toBeNull()

    const created = await adm('POST', `/products/${withoutCard.productId}/tech-card`, { action: 'create', name: 'Капучино 300' })
    expect(created.s).toBe(200)
    expect(created.j.scaledFrom).toMatchObject({ sourceSize: 200, targetSize: 300, factor: 1.5 })
    const cloned = await adm('GET', `/cost/tech-cards/${Number(created.j.techCardId)}`)
    expect(cloned.s).toBe(200)
    expect(cloned.j.card.lines[0].qtyBrutto).toBe(225)

    const after = db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }
    expect(after.n).toBe(before.n)
  })

  it('без молочных данных отдаёт причину, а не выдуманное количество', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Одиночка-${T}`, sortOrder: 3 })).j.id)
    const drink = Number((await adm('POST', '/products', { name: `Флэт-sz-${T}`, price: 200, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    const report = (await adm('GET', `/products/${drink}/size-techcards`)).j
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0].techCardId).toBeNull()
    expect(report.rows[0].baseMilkQty).toBeNull()
  })
})
