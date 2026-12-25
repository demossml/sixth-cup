import { describe, expect, it } from 'vitest'
import { db } from '../db'
import { admin, balance, createSupplier, receive } from './wh-helpers'
import { restoreByPayback, writeOffSellByNorms } from '../modules/admin/stockWriteOff'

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
    const norm = db.prepare('SELECT stock_item_id AS itemId, qty FROM product_stock_norms WHERE product_id=?').get(productId) as { itemId: number; qty: number }
    expect(norm).toEqual({ itemId: stockItemId, qty: 1 })
    const mode = db.prepare('SELECT mode FROM product_recipe_modes WHERE product_id=?').get(productId) as { mode: string }
    expect(mode.mode).toBe('direct')
    const cost = db.prepare('SELECT cost_mode AS mode FROM product_cost_settings WHERE product_id=?').get(productId) as { mode: string }
    expect(cost.mode).toBe('purchase')
  })

  it('full catalog product sells and returns through its linked stock item', async () => {
    const t = Date.now()
    const productId = Number(db.prepare(
      `INSERT INTO products(name, price, available, is_group, measure, created_at, updated_at) VALUES(?,?,1,0,'шт',?,?)`,
    ).run('Печенье ' + t, 100, t, t).lastInsertRowid)
    const linked = await admin('POST', '/stock/items/from-product', { productId })
    expect(linked.status).toBe(201)
    const stockItemId = Number(linked.json.id)
    const supplierId = await createSupplier('Поставщик печенья ' + t)
    await receive(supplierId, [{ stockItemId, qty: 10, unitCostKop: 5000 }])
    db.prepare(`INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)`).run(productId, 'store-link', 'u-' + t)

    const sell = writeOffSellByNorms(db, 'store-link', 'sell-' + t, [{ productUuid: 'u-' + t, qty: 2 }])
    expect(sell.written).toBe(1)
    expect(balance(stockItemId)).toBe(8)
    const back = restoreByPayback(db, 'store-link', 'payback-' + t, 'sell-' + t, [{ productUuid: 'u-' + t, qty: 2 }])
    expect(back.restoredItems).toBe(1)
    expect(balance(stockItemId)).toBe(10)
  })

  it('rejects name-only binding when unit or kind differs', async () => {
    const t = Date.now()
    const name = 'Молоко конфликт ' + t
    await admin('POST', '/stock/items', { name, unit: 'kg', kind: 'raw' })
    const productId = Number(db.prepare(
      `INSERT INTO products(name, price, available, measure, created_at, updated_at) VALUES(?,?,1,'л',?,?)`,
    ).run(name, 100, t, t).lastInsertRowid)
    const linked = await admin('POST', '/stock/items/from-product', { productId })
    expect(linked.status).toBe(409)
  })
})
