import { describe, expect, it } from 'vitest'
import { db } from '../db'
import { admin } from './wh-helpers'

describe('catalog products can be linked to stock items', () => {
  it('lists unlinked catalog products and creates a linked stock item idempotently', async () => {
    const t = Date.now()
    const groupId = Number(db.prepare(
      `INSERT INTO products(name, price, available, is_group, created_at, updated_at) VALUES(?,?,1,1,?,?)`,
    ).run('Группа каталога ' + t, 0, t, t).lastInsertRowid)
    const productId = Number(db.prepare(
      `INSERT INTO products(name, price, available, is_group, parent_product_id, category_id, measure, created_at, updated_at)
       VALUES(?,?,1,0,?,NULL,?,?,?)`,
    ).run('Кофе зерно ' + t, 500, groupId, 'шт', t, t).lastInsertRowid)

    const listed = await admin('GET', '/stock/catalog-products?q=' + encodeURIComponent('Кофе зерно ' + t))
    expect(listed.status).toBe(200)
    const before = listed.json.products.find((p: { id: number }) => p.id === productId)
    expect(before).toMatchObject({ name: 'Кофе зерно ' + t, sku: 'sc-' + productId, groupId, stockItemId: null })

    const first = await admin('POST', '/stock/items/from-product', { productId })
    expect(first.status).toBe(201)
    const stockItemId = Number(first.json.id)
    expect(stockItemId).toBeGreaterThan(0)
    expect(first.json.item.name).toBe('Кофе зерно ' + t)

    const second = await admin('POST', '/stock/items/from-product', { productId })
    expect(second.status).toBe(201)
    expect(Number(second.json.id)).toBe(stockItemId)

    const after = await admin('GET', '/stock/catalog-products?q=' + encodeURIComponent('Кофе зерно ' + t))
    const linked = after.json.products.find((p: { id: number }) => p.id === productId)
    expect(linked.stockItemId).toBe(stockItemId)
    const link = db.prepare('SELECT stock_item_id AS stockItemId FROM products WHERE id=?').get(productId) as { stockItemId: number }
    expect(link.stockItemId).toBe(stockItemId)
  })
})
