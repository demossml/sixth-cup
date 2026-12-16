import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-evotor-sales-regression-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')
const { ingestCashDocument } = await import('../integrations/evotor/cash/cashIngest')
const { sellInternals } = await import('../integrations/evotor/processing/SellHandler')

const STORE = '20261017-AD69-40F0-80D2-3C027B1A4BF8'
const fixtureUrl = new URL('./fixtures/bagrationa-2026-12-16.sanitized.json', import.meta.url)
type FixtureDoc = Record<string, unknown>

describe('Evotor live V1 sales regression (16.12.2026, Багратиона)', () => {
  it('keeps POSITION_TAX out of positions and reads ruble amounts without scale flipping', () => {
    const txs = [
      { type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Капучино', quantity: 1, price: 180, sum: 180, resultSum: 180 },
      { type: 'POSITION_TAX', commodityUuid: 'p1', resultSum: 180 },
      { type: 'PAYMENT', paymentType: 'CARD', sum: 180 },
      { type: 'DOCUMENT_CLOSE', quantity: 1, sum: 180 },
    ]
    expect(sellInternals.positionsOf(txs)).toHaveLength(1)
    expect(sellInternals.positionsOf(txs)[0].type).toBe('REGISTER_POSITION')
  })

  it('21 docs: 9 177 ₽, 33 items, 9 177 ₽ card, no doubled POSITION_TAX', () => {
    const now = Date.now()
    db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Багратиона', 'Смоленск', 'Europe/Kaliningrad')`).run()
    db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`)
      .run(STORE, 'Багратиона', 'Смоленск', 1, now)

    const docs = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as FixtureDoc[]
    expect(docs).toHaveLength(21)
    for (const doc of docs) {
      expect(ingestSalesDocument(db, STORE, doc, { now }).ok).toBe(true)
      expect(ingestCashDocument(db, STORE, doc, { now, source: 'backfill' }).ok).toBe(true)
    }

    const receipts = db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(net_kop),0) AS total, COALESCE(SUM(qty),0) AS qty
       FROM sales_receipts WHERE store_uuid=? AND local_day='2026-12-16'`,
    ).get(STORE) as { n: number; total: number; qty: number }
    expect(receipts).toEqual({ n: 21, total: 917700, qty: 33 })
    expect(Math.round(receipts.total / receipts.n)).toBe(43700)

    const lines = db.prepare(
      `SELECT COALESCE(SUM(sum_kopecks),0) AS total FROM sales_lines WHERE store_uuid=?`,
    ).get(STORE) as { total: number }
    expect(lines.total).toBe(917700)

    const natti = db.prepare(
      `SELECT qty, sum_kopecks AS sum FROM sales_lines WHERE store_uuid=? AND name_snapshot='Натти 1000г(tasty)'`,
    ).get(STORE) as { qty: number; sum: number }
    expect(natti.qty).toBe(1)
    expect(natti.sum).toBe(280000)

    const cappuccino = db.prepare(
      `SELECT COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(sum_kopecks),0) AS sum
       FROM sales_lines WHERE store_uuid=? AND name_snapshot='Капучино 300 мл'`,
    ).get(STORE) as { qty: number; sum: number }
    expect(cappuccino).toEqual({ qty: 7, sum: 147000 })

    const cash = db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_kop),0) AS total, COALESCE(SUM(card_kop),0) AS card
       FROM cash_operations WHERE store_uuid=? AND type='SELL'`,
    ).get(STORE) as { n: number; total: number; card: number }
    expect(cash).toEqual({ n: 21, total: 917700, card: 917700 })
  })
})
