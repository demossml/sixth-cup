/**
 * STEP B2: доменный модуль комбо — состав, инварианты, готовность по точке.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-domain-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { listCombos, getCombo, replaceComponents, assertComboInvariants } = await import('../modules/catalog/combo')

const STORE = 'store-combo-domain'
const T = Date.now()

const mkProduct = (name: string, price = 100) =>
  Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`${name}-${T}`, price, 'Coffee').lastInsertRowid)
const mkComboProduct = (name: string, price = 250) => {
  const id = mkProduct(name, price)
  db.prepare('UPDATE products SET is_combo=1 WHERE id=?').run(id)
  return id
}
const link = (productId: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(productId, STORE, uuid)

describe('домен комбо', () => {
  it('один компонент в составе → ошибка', () => {
    const combo = mkComboProduct('Комбо один')
    const a = mkProduct('Компонент один A')
    expect(() => replaceComponents(db, combo, [{ productId: a, qty: 1 }])).toThrow(/минимум два/i)
  })

  it('компонент-комбо запрещён', () => {
    const combo = mkComboProduct('Комбо вложенность')
    const inner = mkComboProduct('Комбо внутри')
    const a = mkProduct('Компонент вложенности')
    expect(() => replaceComponents(db, combo, [
      { productId: inner, qty: 1 },
      { productId: a, qty: 1 },
    ])).toThrow(/не может состоять из другого комбо/i)
  })

  it('listCombos отдаёт состав в порядке sortOrder', () => {
    const combo = mkComboProduct('Комбо состав')
    const a = mkProduct('Компонент A состав')
    const b = mkProduct('Компонент B состав')
    replaceComponents(db, combo, [
      { productId: b, qty: 2, sortOrder: 1 },
      { productId: a, qty: 1, sortOrder: 0 },
    ])
    const list = listCombos(db)
    const card = list.find((c) => c.productId === combo)
    expect(card).toBeTruthy()
    expect(card!.components.map((c) => c.productId)).toEqual([a, b])
    expect(card!.components.map((c) => c.qty)).toEqual([1, 2])
  })

  it('ready=false, если у компонента нет uuid на точке', () => {
    const combo = mkComboProduct('Комбо готовность')
    const a = mkProduct('Компонент готов A')
    const b = mkProduct('Компонент готов B')
    replaceComponents(db, combo, [{ productId: a, qty: 1 }, { productId: b, qty: 1 }])
    link(combo, `uuid-combo-${T}`)
    link(a, `uuid-a-${T}`)
    // b без связи

    const card = getCombo(db, combo, STORE)
    expect(card).not.toBeNull()
    expect(card!.ready).toBe(false)
    expect(card!.notReadyReason).toBe('component_no_evotor_uuid')
    expect(card!.evotorUuid).toBe(`uuid-combo-${T}`)

    link(b, `uuid-b-${T}`)
    const readyCard = getCombo(db, combo, STORE)
    expect(readyCard!.ready).toBe(true)
    expect(readyCard!.notReadyReason).toBeNull()
  })

  it('assertComboInvariants ловит пустой состав', () => {
    const combo = mkComboProduct('Комбо пустое')
    expect(() => assertComboInvariants(db, combo)).toThrow(/два товара|минимум два/i)
  })
})
