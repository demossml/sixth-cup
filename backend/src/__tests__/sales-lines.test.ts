/**
 * P01: хелперы записи `sales_lines` — только отчётная таблица, без склада и кассы.
 *
 * Проверяем: идемпотентность повторного разбора чека, несколько позиций в одном чеке,
 * пустой список как no-op, резолв `product_id` по связи точки, поведение без uuid Эвотора.
 */
import { beforeEach, describe, expect, it } from 'vitest'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3')
import {
  ensureSalesLinesTable,
  upsertSalesLine,
  upsertSalesLinesFromSellDoc,
} from '../modules/admin/salesLines'

type Db = ReturnType<typeof makeDb>

function makeDb() {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE product_store_links (
      product_id INTEGER NOT NULL,
      store_uuid TEXT NOT NULL,
      evotor_uuid TEXT,
      enabled INTEGER NOT NULL DEFAULT 1
    );
  `)
  ensureSalesLinesTable(db)
  return db
}

const STORE = 'store-uuid-1'
const DOC = 'doc-1'
const CLOSED = 1764000000000

const rows = (db: Db) =>
  db.prepare('SELECT * FROM sales_lines ORDER BY id').all() as {
    store_uuid: string
    doc_id: string
    product_id: number | null
    evotor_product_uuid: string
    name_snapshot: string | null
    qty: number
    sum_kopecks: number
    closed_at: number | null
  }[]

let db: Db

beforeEach(() => {
  db = makeDb()
})

describe('sales_lines: идемпотентность', () => {
  it('повторный upsert той же позиции не создаёт вторую строку', () => {
    const line = { evotorProductUuid: 'uuid-a', qty: 1, sumKopecks: 30000, nameSnapshot: 'Капучино' }
    const first = upsertSalesLinesFromSellDoc(db, { storeUuid: STORE, docId: DOC, closedAt: CLOSED, lines: [line] })
    expect(first).toEqual({ inserted: 1, skipped: 0, total: 1 })

    const second = upsertSalesLinesFromSellDoc(db, { storeUuid: STORE, docId: DOC, closedAt: CLOSED, lines: [line] })
    expect(second).toEqual({ inserted: 0, skipped: 1, total: 1 })

    expect(rows(db)).toHaveLength(1)
    expect(rows(db)[0].sum_kopecks).toBe(30000)
  })

  it('повторный разбор не перезаписывает уже сохранённую строку', () => {
    upsertSalesLine(db, { storeUuid: STORE, docId: DOC, evotorProductUuid: 'uuid-a', qty: 1, sumKopecks: 30000 })
    upsertSalesLine(db, { storeUuid: STORE, docId: DOC, evotorProductUuid: 'uuid-a', qty: 9, sumKopecks: 1 })
    expect(rows(db)).toHaveLength(1)
    expect(rows(db)[0].qty).toBe(1)
  })

  it('позиция без uuid Эвотора получает синтетический ключ и тоже не дублируется', () => {
    const line = { evotorProductUuid: null, qty: 1, sumKopecks: 15000, nameSnapshot: 'Пакет' }
    upsertSalesLinesFromSellDoc(db, { storeUuid: STORE, docId: DOC, closedAt: CLOSED, lines: [line] })
    const again = upsertSalesLinesFromSellDoc(db, { storeUuid: STORE, docId: DOC, closedAt: CLOSED, lines: [line] })
    expect(again.inserted).toBe(0)
    const all = rows(db)
    expect(all).toHaveLength(1)
    expect(all[0].evotor_product_uuid).toBe('noid:0')
    expect(all[0].product_id).toBeNull()
    expect(all[0].sum_kopecks).toBe(15000)
  })
})

describe('sales_lines: разбор чека', () => {
  it('две позиции одного чека — две строки', () => {
    const res = upsertSalesLinesFromSellDoc(db, {
      storeUuid: STORE,
      docId: DOC,
      closedAt: CLOSED,
      lines: [
        { evotorProductUuid: 'uuid-a', qty: 2, sumKopecks: 60000, nameSnapshot: 'Латте' },
        { evotorProductUuid: 'uuid-b', qty: 1, sumKopecks: 18000, nameSnapshot: 'Флэт уайт' },
      ],
    })
    expect(res).toEqual({ inserted: 2, skipped: 0, total: 2 })
    const all = rows(db)
    expect(all.map((r) => r.evotor_product_uuid)).toEqual(['uuid-a', 'uuid-b'])
    expect(all.reduce((s, r) => s + r.sum_kopecks, 0)).toBe(78000)
    expect(all[0].closed_at).toBe(CLOSED)
  })

  it('product_id подтягивается по связи точки, неизвестный uuid остаётся null', () => {
    db.prepare('INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)').run(42, STORE, 'uuid-a')
    upsertSalesLinesFromSellDoc(db, {
      storeUuid: STORE,
      docId: DOC,
      lines: [
        { evotorProductUuid: 'uuid-a', qty: 1, sumKopecks: 30000 },
        { evotorProductUuid: 'uuid-unknown', qty: 1, sumKopecks: 10000 },
      ],
    })
    const all = rows(db)
    expect(all.find((r) => r.evotor_product_uuid === 'uuid-a')?.product_id).toBe(42)
    expect(all.find((r) => r.evotor_product_uuid === 'uuid-unknown')?.product_id).toBeNull()
  })

  it('позиция с нулевым количеством не пишется', () => {
    const res = upsertSalesLinesFromSellDoc(db, {
      storeUuid: STORE,
      docId: DOC,
      lines: [
        { evotorProductUuid: 'uuid-a', qty: 0, sumKopecks: 0 },
        { evotorProductUuid: 'uuid-b', qty: 1, sumKopecks: 18000 },
      ],
    })
    expect(res).toEqual({ inserted: 1, skipped: 1, total: 2 })
    expect(rows(db).map((r) => r.evotor_product_uuid)).toEqual(['uuid-b'])
  })

  it('пустой список — no-op без записи', () => {
    expect(upsertSalesLinesFromSellDoc(db, { storeUuid: STORE, docId: DOC, lines: [] })).toEqual({
      inserted: 0,
      skipped: 0,
      total: 0,
    })
    expect(rows(db)).toHaveLength(0)
  })

  it('разные чеки с одинаковым uuid — отдельные строки', () => {
    upsertSalesLine(db, { storeUuid: STORE, docId: 'doc-1', evotorProductUuid: 'uuid-a', qty: 1, sumKopecks: 30000 })
    upsertSalesLine(db, { storeUuid: STORE, docId: 'doc-2', evotorProductUuid: 'uuid-a', qty: 1, sumKopecks: 30000 })
    expect(rows(db)).toHaveLength(2)
  })
})
