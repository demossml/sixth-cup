/**
 * P03: live-запись `sales_lines` из обработки чека (StockHandler).
 *
 * Проверяем три вещи из промпта:
 *  1) при обработке SELL строки продаж появляются;
 *  2) повторная обработка того же `doc_id` не дублирует строки;
 *  3) если запись отчёта падает — списание по нормам всё равно выполняется,
 *     а исключение не выходит наружу (склад и лояльность не страдают).
 */
import { describe, expect, it } from 'vitest'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3')
import { applyStockForDocument } from '../integrations/evotor/processing/StockHandler'
import { backfillSalesLines, ensureSalesLinesTable } from '../modules/admin/salesLines'

const STORE = 'evotor-store-live'
const DOC_ID = 'doc-live-1'
const CLOSED = 1764000000000

type Db = ReturnType<typeof makeDb>

function makeDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE product_store_links (product_id INTEGER NOT NULL, store_uuid TEXT NOT NULL, evotor_uuid TEXT);
    CREATE TABLE product_stock_norms (product_id INTEGER NOT NULL, stock_item_id INTEGER NOT NULL, qty REAL NOT NULL);
    CREATE TABLE stock_items (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE stock_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL, store_uuid TEXT,
      qty_in REAL NOT NULL, qty_left REAL NOT NULL, unit_cost_kop INTEGER, expires_at INTEGER
    );
    CREATE TABLE stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL, batch_id INTEGER,
      store_uuid TEXT, qty REAL NOT NULL, kind TEXT NOT NULL, doc_type TEXT, doc_id TEXT,
      ref_doc_id TEXT, note TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE evotor_docs (
      store_uuid TEXT NOT NULL, doc_id TEXT NOT NULL, type TEXT NOT NULL, close_date_ms INTEGER NOT NULL,
      source TEXT NOT NULL, status TEXT NOT NULL, wl_json TEXT, received_at INTEGER NOT NULL,
      PRIMARY KEY (store_uuid, doc_id)
    );
    INSERT INTO products(id, name) VALUES(1, 'Латте');
    INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(1, '${STORE}', 'u-latte');
    INSERT INTO stock_items(id, name) VALUES(10, 'Молоко');
    INSERT INTO product_stock_norms(product_id, stock_item_id, qty) VALUES(1, 10, 0.2);
    INSERT INTO stock_batches(stock_item_id, store_uuid, qty_in, qty_left, unit_cost_kop, expires_at)
      VALUES(10, '${STORE}', 10, 10, 9000, NULL);
    INSERT INTO evotor_docs(store_uuid, doc_id, type, close_date_ms, source, status, wl_json, received_at)
      VALUES('${STORE}', '${DOC_ID}', 'SELL', ${CLOSED}, 'poll', 'PROCESSED', NULL, ${CLOSED});
  `)
  ensureSalesLinesTable(db)
  return db
}

/** Чек: два напитка — Латте (есть норма) и позиция без связи с каталогом. */
const SELL_DOC = {
  uuid: DOC_ID,
  type: 'SELL',
  transactions: [
    { type: 'REGISTER_POSITION', commodityUuid: 'u-latte', commodityName: 'Латте', quantity: 2, price: 15000, sum: 30000 },
    { type: 'REGISTER_POSITION', commodityUuid: 'u-unknown', commodityName: 'Стакан', quantity: 1, price: 5000, sum: 5000 },
  ],
}

const salesRows = (db: Db) =>
  db.prepare('SELECT * FROM sales_lines ORDER BY id').all() as {
    doc_id: string
    evotor_product_uuid: string
    product_id: number | null
    qty: number
    sum_kopecks: number
    closed_at: number | null
  }[]

const saleMovements = (db: Db) =>
  db.prepare(`SELECT qty FROM stock_movements WHERE doc_type='evotor_sell'`).all() as { qty: number }[]

const batchLeft = (db: Db) =>
  (db.prepare('SELECT qty_left AS q FROM stock_batches WHERE id=1').get() as { q: number }).q

describe('P03: SELL пишет продажи и списывает склад', () => {
  it('строки продаж появляются, склад списан как раньше', () => {
    const db = makeDb()
    const res = applyStockForDocument(db, STORE, SELL_DOC as Record<string, unknown>)
    expect(res.kind).toBe('sell')
    expect(res.kind === 'sell' && res.written).toBe(1)

    const rows = salesRows(db)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      doc_id: DOC_ID,
      evotor_product_uuid: 'u-latte',
      product_id: 1,
      qty: 2,
      sum_kopecks: 30000,
      closed_at: CLOSED,
    })
    // Позиция без связи с каталогом тоже попадает в выручку, но без product_id.
    expect(rows[1]).toMatchObject({ evotor_product_uuid: 'u-unknown', product_id: null, sum_kopecks: 5000 })

    // Списание: 0.2 кг × 2 = 0.4
    expect(saleMovements(db)).toHaveLength(1)
    expect(saleMovements(db)[0].qty).toBeCloseTo(-0.4, 6)
    expect(batchLeft(db)).toBeCloseTo(9.6, 6)
  })

  it('повторная обработка того же чека не дублирует ни продажи, ни склад', () => {
    const db = makeDb()
    applyStockForDocument(db, STORE, SELL_DOC as Record<string, unknown>)
    const second = applyStockForDocument(db, STORE, SELL_DOC as Record<string, unknown>)

    expect(second.kind === 'sell' && second.duplicate).toBe(true)
    expect(salesRows(db)).toHaveLength(2)
    expect(saleMovements(db)).toHaveLength(1)
    expect(batchLeft(db)).toBeCloseTo(9.6, 6)
  })
})

describe('P03: ошибка отчёта не ломает склад', () => {
  it('throw внутри upsert — списание всё равно выполнено, исключение не выходит', () => {
    const db = makeDb()
    let called = false
    const res = applyStockForDocument(db, STORE, SELL_DOC as Record<string, unknown>, {
      recordSales: () => {
        called = true
        throw new Error('report exploded')
      },
    })

    expect(called).toBe(true)
    expect(res.kind).toBe('sell')
    expect(res.kind === 'sell' && res.written).toBe(1)
    expect(saleMovements(db)).toHaveLength(1)
    expect(batchLeft(db)).toBeCloseTo(9.6, 6)
    // Продажи не записались — это допустимо: их доберёт бэкфилл (P02).
    expect(salesRows(db)).toHaveLength(0)
  })

  it('битый документ без позиций не падает и не пишет продажи', () => {
    const db = makeDb()
    const res = applyStockForDocument(db, STORE, { uuid: 'empty-doc', type: 'SELL', transactions: [] })
    expect(res.kind).toBe('sell')
    expect(salesRows(db)).toHaveLength(0)
  })

  it('PAYBACK продажи не создаёт (возврат учитывается отдельным документом)', () => {
    const db = makeDb()
    const res = applyStockForDocument(db, STORE, {
      uuid: 'doc-payback',
      type: 'PAYBACK',
      baseDocumentUUID: DOC_ID,
      transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'u-latte', quantity: 2, price: 15000, sum: 30000 }],
    })
    expect(res.kind).toBe('payback')
    expect(salesRows(db)).toHaveLength(0)
  })
})

describe('P04: сверка цифр на фикстуре (live + backfill)', () => {
  it('COUNT(*) и SUM(sum_kopecks) по дню сходятся с wl_json', () => {
    const db = makeDb()
    // 1) чек, обработанный «живьём» через StockHandler: Латте ×2 (30000) + Стакан ×1 (5000)
    applyStockForDocument(db, STORE, SELL_DOC as Record<string, unknown>)

    // 2) чек, который есть только в архиве документов — его добирает бэкфилл
    const archived = {
      uuid: 'doc-live-2',
      type: 'SELL',
      transactions: [
        { type: 'REGISTER_POSITION', commodityUuid: 'u-capp', commodityName: 'Капучино', quantity: 1, price: 25000, sum: 25000 },
      ],
    }
    db.prepare(
      `INSERT INTO evotor_docs(store_uuid, doc_id, type, close_date_ms, source, status, wl_json, received_at)
       VALUES(?,?,'SELL',?,'poll','PROCESSED',?,?)`,
    ).run(STORE, 'doc-live-2', CLOSED + 3600_000, JSON.stringify(archived), CLOSED)

    const bf = backfillSalesLines(db as never, { dryRun: false })
    expect(bf).toMatchObject({ docsScanned: 1, linesUpserted: 1, linesSkipped: 0 })

    // Ожидание из wl_json: 3 строки, 30 000 + 5 000 + 25 000 = 60 000 копеек за одну дату.
    const byDay = db
      .prepare(
        `SELECT date(closed_at / 1000, 'unixepoch') AS day, COUNT(*) AS lines, SUM(sum_kopecks) AS total
           FROM sales_lines GROUP BY 1 ORDER BY 1`,
      )
      .all() as { day: string; lines: number; total: number }[]
    expect(byDay).toHaveLength(1)
    expect(byDay[0].lines).toBe(3)
    expect(byDay[0].total).toBe(60000)

    // Повторный бэкфилл после live-записи не добавляет ничего (идемпотентность на стыке путей).
    const again = backfillSalesLines(db as never, { dryRun: false })
    const after = db.prepare('SELECT COUNT(*) AS n, SUM(sum_kopecks) AS total FROM sales_lines').get() as {
      n: number
      total: number
    }
    expect(again.linesUpserted).toBe(0)
    expect(after.n).toBe(3)
    expect(after.total).toBe(60000)
  })
})
