import { describe, expect, it } from 'vitest'
import { db } from '../db'
import { admin, balance, createItem, createSupplier, receive } from './wh-helpers'
import { writeOffSellByNorms } from '../modules/admin/stockWriteOff'

describe('product cost source modes', () => {
  it('purchase full product uses weighted average receipts and sale norm; tech_card mode stays strict', async () => {
    const t = Date.now()
    const productId = Number(db.prepare(
      `INSERT INTO products(name, price, available, created_at, updated_at) VALUES(?,?,1,?,?)`,
    ).run('Полноценный товар ' + t, 100, t, t).lastInsertRowid)
    const itemId = await createItem('Упаковка ' + t, 'pcs')
    const supplierId = await createSupplier('Поставщик для стоимости ' + t)
    await receive(supplierId, [{ stockItemId: itemId, qty: 10, unitCostKop: 500 }])
    await receive(supplierId, [{ stockItemId: itemId, qty: 10, unitCostKop: 700 }])

    const saved = await admin('PUT', `/cost/products/${productId}/cost-settings`, {
      costMode: 'purchase',
      stockItemId: itemId,
      normQty: 1,
    })
    expect(saved.status).toBe(200)
    expect(saved.json.costMode).toBe('purchase')
    expect(saved.json.resolved.unitCostKop).toBe(600)
    expect(saved.json.resolved.source).toBe('invoice')

    const quarter = await admin('PUT', `/cost/products/${productId}/cost-settings`, {
      costMode: 'purchase',
      stockItemId: itemId,
      normQty: 0.25,
    })
    expect(quarter.status).toBe(200)
    expect(quarter.json.resolved.unitCostKop).toBe(150)

    const norm = db.prepare(`SELECT stock_item_id AS itemId, qty, source FROM product_stock_norms WHERE product_id=?`).all(productId) as { itemId: number; qty: number; source: string }[]
    expect(norm).toEqual([{ itemId, qty: 0.25, source: 'manual' }])
    const mode = db.prepare(`SELECT mode FROM product_recipe_modes WHERE product_id=?`).get(productId) as { mode: string }
    expect(mode.mode).toBe('direct')

    const tech = await admin('PUT', `/cost/products/${productId}/cost-settings`, { costMode: 'tech_card' })
    expect(tech.status).toBe(200)
    expect(tech.json.resolved.unitCostKop).toBeNull()
    expect(tech.json.resolved.source).toBe('missing')
  })

  it('same grain stock item can be sold as full product and consumed by espresso recipe', async () => {
    const t = Date.now()
    const grainItem = await createItem('Зерно общее ' + t, 'kg')
    const supplier = await createSupplier('Поставщик зерна ' + t)
    await receive(supplier, [{ stockItemId: grainItem, qty: 10, unitCostKop: 100000 }])

    const grainProduct = Number(db.prepare(
      `INSERT INTO products(name, price, available, created_at, updated_at) VALUES(?,?,1,?,?)`,
    ).run('Зерно 250 г ' + t, 500, t, t).lastInsertRowid)
    const espressoProduct = Number(db.prepare(
      `INSERT INTO products(name, price, available, created_at, updated_at) VALUES(?,?,1,?,?)`,
    ).run('Эспрессо ' + t, 200, t, t).lastInsertRowid)
    db.prepare(`INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)`).run(grainProduct, 'store-grain', 'u-grain-' + t)
    db.prepare(`INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)`).run(espressoProduct, 'store-grain', 'u-espresso-' + t)

    const full = await admin('PUT', `/cost/products/${grainProduct}/cost-settings`, {
      costMode: 'purchase',
      stockItemId: grainItem,
      normQty: 0.25,
      storeUuid: 'store-grain',
    })
    expect(full.status).toBe(200)
    expect(full.json.resolved.unitCostKop).toBe(25000)

    db.prepare(`INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'manual')`).run(espressoProduct, grainItem, 0.018)
    db.prepare(`INSERT INTO product_recipe_modes(product_id, mode, source, updated_at) VALUES(?, 'raw', 'manual', ?)`).run(espressoProduct, t)

    const res = writeOffSellByNorms(db, 'store-grain', 'doc-grain-' + t, [
      { productUuid: 'u-grain-' + t, qty: 1 },
      { productUuid: 'u-espresso-' + t, qty: 1 },
    ])
    expect(res.written).toBe(2)
    expect(balance(grainItem)).toBeCloseTo(10 - 0.25 - 0.018, 6)
  })
})
