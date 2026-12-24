import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { StockEngine, parseEvotorDocument, evotorStockPolicy } from '../modules/stock/engine'

function db(): Database.Database {
  const d = new Database(':memory:')
  d.exec(`
    CREATE TABLE stock_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL, store_uuid TEXT,
      qty_in REAL NOT NULL DEFAULT 0, qty_left REAL NOT NULL DEFAULT 0,
      unit_cost_kop INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, stock_item_id INTEGER NOT NULL, batch_id INTEGER,
      store_uuid TEXT, qty REAL NOT NULL, kind TEXT NOT NULL, doc_type TEXT, doc_id TEXT,
      ref_doc_id TEXT, note TEXT, created_at INTEGER NOT NULL,
      unit_cost_kop INTEGER, cogs_kop INTEGER
    );
  `)
  return d
}

describe('StockEngine', () => {
  it('consumes FEFO batches and records negative-stock exception on shortage', () => {
    const d = db()
    d.prepare(`INSERT INTO stock_batches(stock_item_id, store_uuid, qty_in, qty_left, unit_cost_kop, expires_at, created_at) VALUES(?,?,?,?,?,?,?)`)
      .run(1, 'store-1', 2, 2, 100, Date.now() + 1000, Date.now())
    const engine = new StockEngine(d)
    const result = engine.consumeFefo({
      stockItemId: 1,
      need: 3,
      storeUuid: 'store-1',
      kind: 'sale_out',
      docType: 'evotor_sell',
      docId: 'doc-1',
      note: 'sale',
      noBatchNote: 'sale shortage',
      now: Date.now(),
    })
    expect(result.shortage).toBeCloseTo(1)
    const left = d.prepare(`SELECT qty_left FROM stock_batches WHERE id=1`).get() as { qty_left: number }
    expect(left.qty_left).toBeCloseTo(0)
    const exceptions = engine.listExceptions('open')
    expect(exceptions).toHaveLength(1)
    expect(exceptions[0]?.code).toBe('negative_stock')
    expect(exceptions[0]?.stockItemId).toBe(1)
  })

  it('reconciles movements and batch projections without mutating them', () => {
    const d = db()
    d.prepare(`INSERT INTO stock_batches(stock_item_id, store_uuid, qty_in, qty_left, unit_cost_kop, created_at) VALUES(?,?,?,?,?,?)`)
      .run(1, 'store-1', 5, 3, 100, Date.now())
    d.prepare(`INSERT INTO stock_movements(stock_item_id, store_uuid, qty, kind, created_at) VALUES(?,?,?,?,?)`)
      .run(1, 'store-1', 5, 'purchase_in', Date.now())
    d.prepare(`INSERT INTO stock_movements(stock_item_id, store_uuid, qty, kind, created_at) VALUES(?,?,?,?,?)`)
      .run(1, 'store-1', -2, 'sale_out', Date.now())
    const engine = new StockEngine(d)
    const rec = engine.reconcile('store-1')
    expect(rec.ok).toBe(true)
    expect(rec.checkedItems).toBe(1)
    expect(rec.discrepancies).toEqual([])
    // ledger remains intact after reconcile
    expect((d.prepare('SELECT COUNT(*) AS n FROM stock_movements').get() as { n: number }).n).toBe(2)
  })

  it('classifies Evotor stock documents explicitly', () => {
    expect(evotorStockPolicy('SELL')).toBe('ingest')
    expect(evotorStockPolicy('PAYBACK')).toBe('ingest')
    expect(evotorStockPolicy('CORRECTION')).toBe('ingest')
    expect(evotorStockPolicy('ACCEPT')).toBe('journal_only')
    expect(evotorStockPolicy('WRITE_OFF')).toBe('journal_only')
    expect(evotorStockPolicy('OPEN_SESSION')).toBe('cash_only')
  })

  it('keeps raw JSON when canonical document validation fails', () => {
    const parsed = parseEvotorDocument({ type: 'ACCEPT', id: 'x', store_id: 'store-1', raw_field: 42 })
    expect(parsed.ok).toBe(false)
    expect(parsed.raw).toMatchObject({ raw_field: 42 })
  })
})
