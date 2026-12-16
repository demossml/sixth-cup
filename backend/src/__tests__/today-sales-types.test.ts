import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-today-types-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')
const { parseCashDocument } = await import('../integrations/evotor/cash/cashParser')
const { ingestCashDocument } = await import('../integrations/evotor/cash/cashIngest')
const { backfillCashDocuments } = await import('../integrations/evotor/cash/cashBackfill')

const STORE = 'S-TODAY'
const opts = { timezone: 'Europe/Moscow', dayStartHour: 0, scale: 'rub' as const, now: Date.parse('2026-12-16T10:00:00Z') }

describe('Today sales document shapes and types', () => {
  it('v2 body.positions/body.payments/result_sum (official schema) is ingested', () => {
    const doc = {
      uuid: 'body-sell-1', type: 'SELL', closeDate: '2026-12-16T09:00:00+03:00', session_id: 's1', session_number: 1,
      close_user_id: 'emp-1',
      body: {
        positions: [{ product_id: 'p1', product_name: 'Латте', quantity: 2, price: 150, sum: 300, result_sum: 300 }],
        payments: [{ payment: { type: 'CASH', sum: 100 } }, { payment: { type: 'CARD', sum: 200 } }],
        result_sum: 300,
      },
    }
    const r = ingestSalesDocument(db, STORE, doc)
    expect(r.ok).toBe(true)
    const rec = db.prepare(`SELECT net_kop, qty, lines, type FROM sales_receipts WHERE store_uuid=? AND doc_id=?`).get(STORE, doc.uuid) as any
    expect(rec).toMatchObject({ net_kop: 30000, qty: 2, lines: 1, type: 'SELL' })
    const line = db.prepare(`SELECT name_snapshot, evotor_product_uuid FROM sales_lines WHERE store_uuid=? AND doc_id=?`).get(STORE, doc.uuid) as any
    expect(line).toMatchObject({ name_snapshot: 'Латте', evotor_product_uuid: 'p1' })

    const cash = parseCashDocument(doc, opts)!
    expect(cash.type).toBe('SELL')
    expect(cash.totalKop).toBe(30000)
    expect(cash.cashKop).toBe(10000)
    expect(cash.cardKop).toBe(20000)
    expect(cash.employeeUuid).toBe('emp-1')
  })

  it('PAYBACK REFUND transaction and base_document_id are counted', () => {
    const back = parseCashDocument({
      uuid: 'back-1', type: 'PAYBACK', closeDate: '2026-12-16T10:00:00+03:00', session_id: 's1',
      closeResultSum: 100, body: { base_document_id: 'body-sell-1', payments: [{ payment: { type: 'REFUND', sum: 100, typeName: 'CASH' } }] },
    }, opts)!
    expect(back.baseDocId).toBe('body-sell-1')
    expect(back.totalKop).toBe(-10000)
    expect(back.cashKop).toBe(-10000)
  })

  it('POS_OPEN_SESSION opens a shift', () => {
    const open = parseCashDocument({
      uuid: 'pos-open-1', type: 'POS_OPEN_SESSION', closeDate: '2026-12-16T08:00:00+03:00', session_id: 's-pos', session_number: 5,
    }, opts)!
    expect(open.type).toBe('OPEN_SESSION')
    expect(open.shift?.status).toBe('OPEN')
    expect(open.sessionId).toBe('s-pos')
    ingestCashDocument(db, STORE, {
      uuid: 'pos-open-1', type: 'POS_OPEN_SESSION', closeDate: '2026-12-16T08:00:00+03:00', session_id: 's-pos', session_number: 5,
    }, opts)
    const sh = db.prepare(`SELECT status, session_number FROM cash_shifts WHERE store_uuid=? AND session_id=?`).get(STORE, 's-pos') as any
    expect(sh).toMatchObject({ status: 'OPEN', session_number: '5' })
  })

  it('CORRECTION with target SELL is counted as a sale', () => {
    const doc = {
      uuid: 'corr-1', type: 'CORRECTION', closeDate: '2026-12-16T11:00:00+03:00',
      body: { target: 'SELL', settlement_type: 'CORRECTION_INCOME', positions: [{ product_id: 'p2', product_name: 'Капучино', quantity: 1, price: 200, sum: 200, result_sum: 200 }], payments: [{ payment: { type: 'CASH', sum: 200 } }], result_sum: 200 },
    }
    const r = ingestSalesDocument(db, STORE, doc)
    expect(r.ok).toBe(true)
    const rec = db.prepare(`SELECT net_kop, type FROM sales_receipts WHERE store_uuid=? AND doc_id=?`).get(STORE, 'corr-1') as any
    expect(rec).toMatchObject({ net_kop: 20000, type: 'SELL' })
    const cash = parseCashDocument(doc, opts)!
    expect(cash.type).toBe('SELL')
    expect(cash.totalKop).toBe(20000)
  })
  it('cash backfill ingests sales and updates evotor_docs coverage', async () => {
    const doc = {
      uuid: 'bf-sell-1', type: 'SELL', closeDate: '2026-12-16T12:00:00+03:00',
      body: { positions: [{ product_id: 'p3', product_name: 'Раф', quantity: 1, price: 250, sum: 250, result_sum: 250 }], payments: [{ payment: { type: 'CARD', sum: 250 } }], result_sum: 250 },
    }
    const r = await backfillCashDocuments(db, STORE, '2026-12-16', '2026-12-17', { getDocuments: async () => ({ items: [doc] }) }, { includeSales: true })
    expect(r.salesIngested).toBe(1)
    expect(db.prepare(`SELECT net_kop FROM sales_receipts WHERE store_uuid=? AND doc_id='bf-sell-1'`).get(STORE)).toMatchObject({ net_kop: 25000 })
    expect(db.prepare(`SELECT status, type FROM evotor_docs WHERE store_uuid=? AND doc_id='bf-sell-1'`).get(STORE)).toMatchObject({ status: 'PROCESSED', type: 'SELL' })
  })
})
