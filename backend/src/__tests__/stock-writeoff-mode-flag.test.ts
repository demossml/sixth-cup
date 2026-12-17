/**
 * P11: режим списания товара (`product_recipe_modes.mode`) реально влияет на списание —
 * но только при явном флаге `STOCK_RESPECT_WRITE_OFF_MODE=1`.
 *
 * Матрица проверяется целиком:
 *   флаг off + режим none  → списание как раньше (нормы пишутся) — регресс ноль;
 *   флаг on  + режим none  → движений нет;
 *   флаг on  + режим raw   → движения есть;
 *   флаг on  + режима нет  → движения есть (как раньше).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-womode-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'
delete process.env.STOCK_RESPECT_WRITE_OFF_MODE

const { db } = await import('../db')
const { writeOffSellByNorms, respectsWriteOffMode } = await import('../modules/admin/stockWriteOff')

const STORE = 'store-mode'
/** Свой uuid на каждый тест: (store_uuid, evotor_uuid) в связях уникальны. */

let PRODUCT = 0
let ITEM = 0
let UUID = ''
let seq = 0

const t = () => Date.now()

beforeEach(() => {
  seq += 1
  PRODUCT = 200_000 + seq
  ITEM = 210_000 + seq
  UUID = `u-mode-${seq}`
  const now = t()
  db.prepare('INSERT INTO products(id, name, price, available, created_at, updated_at) VALUES(?,?,?,1,?,?)')
    .run(PRODUCT, `Товар ${PRODUCT}`, 250, now, now)
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, `Сырьё ${ITEM}`, 'raw', 'kg', now, now)
  db.prepare('INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)').run(PRODUCT, STORE, UUID)
  db.prepare('INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,0.2,\'manual\')')
    .run(PRODUCT, ITEM)
  db.prepare(
    `INSERT INTO stock_batches(stock_item_id, store_uuid, qty_in, qty_left, unit_cost_kop, expires_at, created_at)
     VALUES(?,?,5,5,10000,NULL,?)`,
  ).run(ITEM, STORE, now)
})

afterEach(() => {
  delete process.env.STOCK_RESPECT_WRITE_OFF_MODE
})

const setMode = (mode: string) => {
  db.prepare(`INSERT INTO product_recipe_modes(product_id, mode, updated_at) VALUES(?,?,?)
              ON CONFLICT(product_id) DO UPDATE SET mode=excluded.mode`).run(PRODUCT, mode, t())
}

const movements = (docId: string) =>
  db.prepare(`SELECT qty FROM stock_movements WHERE doc_type='evotor_sell' AND doc_id=?`).all(docId) as {
    qty: number
  }[]

const sell = (docId: string) =>
  writeOffSellByNorms(db as never, STORE, docId, [{ productUuid: UUID, qty: 1 }])

describe('P11: режим списания за флагом', () => {
  it('флаг по умолчанию включён (режим списания уважается)', () => {
    expect(respectsWriteOffMode()).toBe(true)
  })

  it('флаг off: режим none не влияет — списание как раньше (регресс ноль)', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '0'
    setMode('none')
    const res = sell('doc-off-none')
    expect(res.written).toBe(1)
    expect(res.skippedModeNone).toBe(0)
    expect(movements('doc-off-none')).toHaveLength(1)
  })

  it('флаг on: режим none — движений нет', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    setMode('none')
    const res = sell('doc-on-none')
    expect(res.written).toBe(0)
    expect(res.skippedModeNone).toBe(1)
    expect(movements('doc-on-none')).toHaveLength(0)
  })

  it('флаг on: режим raw — списание работает', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    setMode('raw')
    const res = sell('doc-on-raw')
    expect(res.written).toBe(1)
    expect(movements('doc-on-raw')).toHaveLength(1)
  })

  it('флаг on: режима нет — списание работает (как раньше)', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    db.prepare('DELETE FROM product_recipe_modes WHERE product_id=?').run(PRODUCT)
    const res = sell('doc-on-nomode')
    expect(res.written).toBe(1)
    expect(movements('doc-on-nomode')).toHaveLength(1)
  })

  it('флаг on: режим piece — списание работает (режим не про отказ от списания)', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    setMode('piece')
    const res = sell('doc-on-piece')
    expect(res.written).toBe(1)
  })

  it('флаг on: идемпотентность сохраняется (повторный чек — duplicate)', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    setMode('raw')
    sell('doc-dup')
    const again = sell('doc-dup')
    expect(again.duplicate).toBe(true)
    expect(movements('doc-dup')).toHaveLength(1)
  })

  it('нормы остаются в таблице при режиме none (UI видит состав)', () => {
    process.env.STOCK_RESPECT_WRITE_OFF_MODE = '1'
    setMode('none')
    sell('doc-keep-norms')
    const norms = db.prepare('SELECT qty FROM product_stock_norms WHERE product_id=?').all(PRODUCT) as { qty: number }[]
    expect(norms).toHaveLength(1)
    expect(norms[0].qty).toBe(0.2)
  })
})
