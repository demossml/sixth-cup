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

/* ─────────── P02: бэкфилл из evotor_docs ─────────── */

import { backfillSalesLines, salesLinesFromDocument } from '../modules/admin/salesLines'

const EVOTOR_STORE = 'evotor-store-1'
const SELL_DOC = {
  uuid: 'doc-sell-1',
  type: 'SELL',
  closeDate: 1764000000000,
  // Живая V1-форма: цены и суммы в рублях (closeResultSum/resultSum decimal).
  transactions: [
    { type: 'REGISTER_POSITION', commodityUuid: 'uuid-a', commodityName: 'Латте', quantity: 2, price: 150, sum: 300, resultSum: 300 },
    { type: 'REGISTER_POSITION', commodityUuid: 'uuid-b', commodityName: 'Флэт уайт', quantity: 1, price: 180, sum: 180, resultSum: 180 },
  ],
}
/** Та же форма, но цены в рублях (физическая касса): 150 ₽, а не 15000 коп. */
const SELL_DOC_RUB = {
  uuid: 'doc-sell-2',
  type: 'SELL',
  transactions: [
    { type: 'REGISTER_POSITION', commodityUuid: 'uuid-a', commodityName: 'Латте', quantity: 2, price: 150, sum: 300 },
  ],
}

function makeDocsDb() {
  const d = makeDb()
  d.exec(`
    CREATE TABLE evotor_docs (
      store_uuid TEXT NOT NULL, doc_id TEXT NOT NULL, type TEXT NOT NULL,
      device_uuid TEXT, session_id TEXT, number INTEGER, close_date_ms INTEGER NOT NULL,
      source TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, wl_json TEXT, received_at INTEGER NOT NULL, processed_at INTEGER,
      PRIMARY KEY (store_uuid, doc_id)
    );
    CREATE TABLE stores (id INTEGER PRIMARY KEY, name TEXT, money_scale TEXT);
    CREATE TABLE evotor_stores (store_uuid TEXT PRIMARY KEY, name TEXT, local_store_id INTEGER, updated_at INTEGER);
    INSERT INTO stores(id, name, money_scale) VALUES(5, 'Тестовая', 'auto');
    INSERT INTO evotor_stores(store_uuid, name, local_store_id, updated_at) VALUES('evotor-store-1','Тестовая',5,0);
  `)
  return d
}

function addDoc(d: Db, docId: string, doc: unknown, opts: { store?: string; closedAt?: number; status?: string; raw?: string } = {}) {
  d.prepare(
    `INSERT INTO evotor_docs(store_uuid, doc_id, type, close_date_ms, source, status, wl_json, received_at)
     VALUES(?,?,'SELL',?,'poll',?,?,?)`,
  ).run(
    opts.store ?? EVOTOR_STORE,
    docId,
    opts.closedAt ?? CLOSED,
    opts.status ?? 'PROCESSED',
    opts.raw ?? JSON.stringify(doc),
    CLOSED,
  )
}

describe('P02: разбор чека тем же путём, что у лояльности', () => {
  it('позиции и суммы в копейках, названия для снимка', () => {
    const d = makeDocsDb()
    const parsed = salesLinesFromDocument(d, EVOTOR_STORE, SELL_DOC as Record<string, unknown>)
    expect(parsed.docId).toBe('doc-sell-1')
    expect(parsed.lines).toEqual([
      { evotorProductUuid: 'uuid-a', qty: 2, sumKopecks: 30000, nameSnapshot: 'Латте' },
      { evotorProductUuid: 'uuid-b', qty: 1, sumKopecks: 18000, nameSnapshot: 'Флэт уайт' },
    ])
  })

  it('рублевый масштаб точки не даёт «выручку ×100»', () => {
    const d = makeDocsDb()
    const parsed = salesLinesFromDocument(d, EVOTOR_STORE, SELL_DOC_RUB as Record<string, unknown>)
    expect(parsed.lines).toEqual([
      { evotorProductUuid: 'uuid-a', qty: 2, sumKopecks: 30000, nameSnapshot: 'Латте' },
    ])
  })

  it('явная настройка точки «rub» главнее эвристики ≥1000', () => {
    const d = makeDocsDb()
    d.prepare(`UPDATE stores SET money_scale='rub' WHERE id=5`).run()
    // price=150 уже рубли; при неверном масштабе получилось бы 15000.
    const parsed = salesLinesFromDocument(d, EVOTOR_STORE, {
      uuid: 'doc-x',
      transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'uuid-a', quantity: 1, price: 150, sum: 150 }],
    })
    expect(parsed.lines[0].sumKopecks).toBe(15000)
  })
})

describe('P02: бэкфилл', () => {
  it('чека с двумя позициями достаточно для двух строк', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-sell-1', SELL_DOC)
    const r = backfillSalesLines(d, { dryRun: false })
    expect(r).toMatchObject({ docsScanned: 1, docsSkipped: 0, linesUpserted: 2, linesSkipped: 0, errors: [] })
    expect(rows(d)).toHaveLength(2)
    expect(rows(d)[0].closed_at).toBe(CLOSED)
  })

  it('dryRun считает, но ничего не пишет', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-sell-1', SELL_DOC)
    const r = backfillSalesLines(d, { dryRun: true })
    expect(r).toMatchObject({ dryRun: true, docsScanned: 1, linesUpserted: 2, linesSkipped: 0 })
    expect(rows(d)).toHaveLength(0)
  })

  it('повторный бэкфилл добавляет 0 строк', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-sell-1', SELL_DOC)
    backfillSalesLines(d, { dryRun: false })
    const again = backfillSalesLines(d, { dryRun: false })
    expect(again).toMatchObject({ docsScanned: 1, linesUpserted: 0, linesSkipped: 2 })
    expect(rows(d)).toHaveLength(2)
  })

  it('повторный dryRun после записи показывает 0 новых', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-sell-1', SELL_DOC)
    backfillSalesLines(d, { dryRun: false })
    const dry = backfillSalesLines(d, { dryRun: true })
    expect(dry).toMatchObject({ linesUpserted: 0, linesSkipped: 2 })
  })

  it('битый wl_json — ошибка в списке, остальные чеки обрабатываются', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-broken', SELL_DOC, { raw: '{not json' })
    addDoc(d, 'doc-sell-1', SELL_DOC)
    const r = backfillSalesLines(d, { dryRun: false })
    expect(r.docsScanned).toBe(2)
    expect(r.docsSkipped).toBe(1)
    expect(r.linesUpserted).toBe(2)
    expect(r.errors).toEqual([{ docId: 'doc-broken', error: 'bad_json' }])
    expect(rows(d).map((x) => x.doc_id)).toEqual(['doc-sell-1', 'doc-sell-1'])
  })

  it('фильтр по периоду и limit', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-old', { ...SELL_DOC, uuid: 'doc-old' }, { closedAt: 1000 })
    addDoc(d, 'doc-sell-3', { ...SELL_DOC, uuid: 'doc-sell-3' }, { closedAt: CLOSED })
    const onlyNew = backfillSalesLines(d, { dryRun: false, fromMs: CLOSED - 1 })
    expect(onlyNew.docsScanned).toBe(1)
    expect(rows(d).every((x) => x.doc_id === 'doc-sell-3')).toBe(true)

    const limited = backfillSalesLines(d, { dryRun: true, limit: 1 })
    expect(limited.docsScanned).toBe(1)
  })

  it('чек без позиций не падает и считается пропущенным', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-empty', { uuid: 'doc-empty', type: 'SELL', transactions: [] })
    const r = backfillSalesLines(d, { dryRun: false })
    expect(r).toMatchObject({ docsScanned: 1, docsSkipped: 1, linesUpserted: 0 })
  })

  it('other-типы и не-PROCESSED чеки не берутся', () => {
    const d = makeDocsDb()
    addDoc(d, 'doc-sell-1', SELL_DOC, { status: 'FAILED' })
    const r = backfillSalesLines(d, { dryRun: false })
    expect(r.docsScanned).toBe(0)
  })
})
