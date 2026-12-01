/**
 * P06: складские сигналы для «Сегодня».
 *
 * Только чтение: проверяем, что сигналы появляются при реальных проблемах, молчат при чистоте
 * и не ломают дашборд, если таблиц нет.
 */
import { describe, expect, it } from 'vitest'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3')
import {
  negativeBalanceSignal,
  productsWithoutNormsSignal,
  stockExceptions,
  writeoffDisputeSignal,
} from '../modules/admin/stockSignals'

const NOW = 1764600000000
const DAY = 24 * 3600_000

type Db = ReturnType<typeof makeDb>

function makeDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE stock_movements (id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL, qty REAL NOT NULL);
    CREATE TABLE disputes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, available INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE product_stock_norms (product_id INTEGER NOT NULL, stock_item_id INTEGER NOT NULL, qty REAL NOT NULL);
    CREATE TABLE sales_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, store_uuid TEXT, doc_id TEXT, product_id INTEGER,
      evotor_product_uuid TEXT, qty REAL, sum_kopecks INTEGER, closed_at INTEGER);
  `)
  return db
}

const move = (db: Db, item: number, qty: number) =>
  db.prepare('INSERT INTO stock_movements(stock_item_id, qty) VALUES(?,?)').run(item, qty)

const dispute = (db: Db, kind: string, at: number) =>
  db.prepare('INSERT INTO disputes(kind, created_at) VALUES(?,?)').run(kind, at)

const product = (db: Db, id: number, available = 1) =>
  db.prepare('INSERT INTO products(id, name, available) VALUES(?,?,?)').run(id, `Товар ${id}`, available)

const norm = (db: Db, productId: number) =>
  db.prepare('INSERT INTO product_stock_norms(product_id, stock_item_id, qty) VALUES(?,?,?)').run(productId, 1, 0.2)

const sale = (db: Db, productId: number, at = NOW - DAY) =>
  db.prepare('INSERT INTO sales_lines(store_uuid, doc_id, product_id, qty, sum_kopecks, closed_at) VALUES(?,?,?,?,?,?)')
    .run('s', `doc-${productId}-${at}`, productId, 1, 30000, at)

describe('P06: сигналы склада', () => {
  it('чистая база — сигналов нет, блок в UI не покажется', () => {
    const db = makeDb()
    move(db, 1, 5)
    expect(stockExceptions(db as never, NOW)).toEqual([])
  })

  it('отрицательный остаток считается по Σ движений, положительные не считаются', () => {
    const db = makeDb()
    move(db, 1, 2)
    move(db, 2, 1)
    move(db, 2, -3) // минус
    move(db, 3, -1)
    move(db, 3, 1) // ноль — не минус
    const s = negativeBalanceSignal(db as never)
    expect(s).toMatchObject({ id: 'stock_negative', level: 'bad', count: 1, href: '/stock' })
  })

  it('споры stock_writeoff_failed считаются только за 24 часа и только нужного вида', () => {
    const db = makeDb()
    dispute(db, 'stock_writeoff_failed', NOW - 3600_000)
    dispute(db, 'stock_writeoff_failed', NOW - DAY - 1000) // старый
    dispute(db, 'loyalty_failed', NOW - 3600_000) // другой вид
    const s = writeoffDisputeSignal(db as never, NOW)
    expect(s).toMatchObject({ id: 'stock_writeoff_failed', level: 'bad', count: 1, href: '/operations?view=errors' })
  })

  it('товары без норм не сигналят, пока продаж нет (sales_lines пуста)', () => {
    const db = makeDb()
    product(db, 1)
    expect(productsWithoutNormsSignal(db as never, NOW)).toBeNull()
  })

  it('товары без норм сигналят, когда есть и продажи, и товар без нормы', () => {
    const db = makeDb()
    product(db, 1) // без нормы, продавался
    product(db, 2) // без нормы, не продавался
    product(db, 3) // с нормой
    norm(db, 3)
    sale(db, 1)
    sale(db, 3)
    const s = productsWithoutNormsSignal(db as never, NOW)
    expect(s).toMatchObject({ id: 'stock_without_norms', level: 'warn', count: 1, href: '/stock' })
  })

  it('старые продажи (30+ дней) не считаются, снятые с продажи товары не считаются', () => {
    const db = makeDb()
    product(db, 1, 0) // снят с продажи
    sale(db, 1)
    product(db, 2)
    sale(db, 2, NOW - 31 * DAY)
    expect(productsWithoutNormsSignal(db as never, NOW)).toBeNull()
  })

  it('нет таблиц — все сигналы молчат, исключения не выбрасываются', () => {
    const empty = new Database(':memory:')
    expect(negativeBalanceSignal(empty as never)).toBeNull()
    expect(writeoffDisputeSignal(empty as never, NOW)).toBeNull()
    expect(productsWithoutNormsSignal(empty as never, NOW)).toBeNull()
    expect(stockExceptions(empty as never, NOW)).toEqual([])
  })

  it('три сигнала вместе сохраняют порядок и поля для exceptions[]', () => {
    const db = makeDb()
    move(db, 9, -1)
    dispute(db, 'stock_writeoff_failed', NOW)
    product(db, 1)
    sale(db, 1)
    const all = stockExceptions(db as never, NOW)
    expect(all.map((s) => s.id)).toEqual(['stock_negative', 'stock_writeoff_failed', 'stock_without_norms'])
    for (const s of all) {
      expect(typeof s.title).toBe('string')
      expect(s.href.startsWith('/')).toBe(true)
      expect(s.count).toBeGreaterThan(0)
    }
  })
})
