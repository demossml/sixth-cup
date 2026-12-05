/**
 * ФАЗА 8: нетто-списание молока при замене.
 * off — как раньше; shadow — движения не меняются; on — база списывается меньше.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { db } from '../db'
import { admin, createItem, movements } from './wh-helpers'
import { writeOffSellByNorms } from '../modules/admin/stockWriteOff'
import { planMilkNetting } from '../modules/admin/milkNetting'

const STORE = 'store-net'
let seq = 0
const uniq = (p: string) => `${p}-${++seq}`

beforeEach(() => {
  db.prepare(
    `INSERT INTO evotor_stores(store_uuid, name, sync_enabled, updated_at) VALUES(?,?,1,?)
     ON CONFLICT(store_uuid) DO UPDATE SET sync_enabled=1`,
  ).run(STORE, 'Точка нетто', Date.now())
})
afterEach(() => { delete process.env.STOCK_NET_MILK_MODE })

type Fixture = { milkItem: number; catId: number; milkProductId: number; drinkId: number; drinkUuid: string }

/** Молочная группа + товар-молоко + напиток с нормой базового молока. */
async function fixture(tag: string): Promise<Fixture> {
  const milkItem = await createItem(uniq(`Молоко сырьё ${tag}`), 'ml')
  const catId = Number((await admin('POST', '/categories', { name: uniq(`Молоко-${tag}`), sortOrder: 1 })).json.id)
  const milkProductId = 9_000 + seq
  db.prepare(`INSERT OR REPLACE INTO products(id,name,price,category_id,stock_item_id,available,is_mono)
              VALUES(?,?,50,?,?,1,1)`).run(milkProductId, `Молоко ${tag}`, catId, milkItem)
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(milkProductId, STORE, `uuid-milk-${milkProductId}`)
  // у альтернативы своя норма: 150 мл молока на порцию (как у любого продаваемого товара)
  db.prepare(`INSERT OR REPLACE INTO product_stock_norms(product_id,stock_item_id,qty,source) VALUES(?,?,?,?)`)
    .run(milkProductId, milkItem, 150, 'techcard')

  const drinkId = 9_500 + seq
  const drinkUuid = `uuid-drink-${drinkId}`
  db.prepare(`INSERT OR REPLACE INTO products(id,name,price,available) VALUES(?,?,250,1)`)
    .run(drinkId, `Капучино ${tag}`)
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(drinkId, STORE, drinkUuid)
  db.prepare('INSERT OR REPLACE INTO product_stock_norms(product_id,stock_item_id,qty,source) VALUES(?,?,?,?)')
    .run(drinkId, milkItem, 150, 'techcard')
  // Владелец зафиксировал решение по молочной группе — так группа становится «молочной» по данным.
  db.prepare(`INSERT OR REPLACE INTO product_addon_categories(product_id, category_id, sort_order, created_at, default_product_id, base_pricing)
              VALUES(?,?,?,?,?,?)`).run(drinkId, catId, 0, Date.now(), milkProductId, 'included')
  return { milkItem, catId, milkProductId, drinkId, drinkUuid }
}

const written = (itemId: number, docId: string) =>
  movements(itemId)
    .filter((m) => m.kind === 'sale_out' && m.docId === docId)
    .reduce((s, m) => s + Math.abs(Number(m.qty)), 0)

describe('нетто-списание молока', () => {
  it('план: 2 напитка + 1 замена → уменьшить базу на одну порцию', async () => {
    const f = await fixture('plan')
    const plan = planMilkNetting(
      db,
      [{ productId: f.drinkId, qty: 2 }, { productId: f.milkProductId, qty: 1 }],
      new Set([f.catId]),
    )
    expect(plan.replacements).toBe(1)
    expect(plan.reduce.get(f.milkItem)).toBe(150)
    expect(plan.ambiguous).toBe(0)
  })

  it('план: у напитка нет норм базы — ambiguous, ничего не вычитаем', async () => {
    const f = await fixture('amb')
    const noNormsDrink = 9_900 + seq
    db.prepare('INSERT OR REPLACE INTO products(id,name,price,available) VALUES(?,?,250,1)').run(noNormsDrink, 'Американо без норм')
    const plan = planMilkNetting(
      db,
      [{ productId: noNormsDrink, qty: 1 }, { productId: f.milkProductId, qty: 1 }],
      new Set([f.catId]),
    )
    expect(plan.replacements).toBe(1)
    expect(plan.reduce.size).toBe(0)
    expect(plan.ambiguous).toBe(1)
  })

  it('off: списывается норма базы и молоко-позиция (300 мл)', async () => {
    const f = await fixture('off')
    const docId = uniq('doc-off')
    writeOffSellByNorms(db, STORE, docId, [
      { productUuid: f.drinkUuid, qty: 1 },
      { productUuid: `uuid-milk-${f.milkProductId}`, qty: 1 },
    ])
    // база 150 + молоко-позиция 150 (у неё тоже норма, т.к. это тот же ингредиент)
    expect(written(f.milkItem, docId)).toBe(300)
  })

  it('on: база списывается на порцию меньше (150 вместо 300)', async () => {
    process.env.STOCK_NET_MILK_MODE = 'on'
    const f = await fixture('on')
    const docId = uniq('doc-on')
    writeOffSellByNorms(db, STORE, docId, [
      { productUuid: f.drinkUuid, qty: 2 },
      { productUuid: `uuid-milk-${f.milkProductId}`, qty: 1 },
    ])
    // 2 напитка × 150 = 300 базы; одна замена убирает 150 → 150 базы + 150 альтернативы = 300.
    // Без неттинга было бы 300 + 150 = 450 (перерасход на порцию).
    expect(written(f.milkItem, docId)).toBe(300)
  })

  it('shadow: движения не меняются (300), режим только наблюдает', async () => {
    process.env.STOCK_NET_MILK_MODE = 'shadow'
    const f = await fixture('shadow')
    const docId = uniq('doc-shadow')
    writeOffSellByNorms(db, STORE, docId, [
      { productUuid: f.drinkUuid, qty: 1 },
      { productUuid: `uuid-milk-${f.milkProductId}`, qty: 1 },
    ])
    expect(written(f.milkItem, docId)).toBe(300)
  })
})
