import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-av2-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')

const STORE = 'STORE-1'
const sell = (id: string, extra: Record<string, unknown> = {}) => ({
  uuid: id, type: 'SELL', closeDate: '2026-03-10T23:30:00.000+0000', closeSum: '30000.00',
  transactions: [
    { type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Американо', quantity: 2, price: 15000, sum: 30000, resultSum: 30000 },
  ], ...extra,
})

describe('analytics v2 ingest', () => {
  it('SELL без sc записывается (в старом контуре такой чек терялся)', () => {
    const r = ingestSalesDocument(db, STORE, sell('d1'))
    expect(r.ok).toBe(true)
    const row = db.prepare(`SELECT * FROM sales_receipts WHERE doc_id='d1'`).get() as any
    expect(row.net_kop).toBe(30000)
    expect(row.local_day).toBe('2026-03-11')
    expect(row.local_hour).toBe(2)
    expect(row.card_id).toBeNull()
    const lines = db.prepare(`SELECT * FROM sales_lines WHERE doc_id='d1'`).all() as any[]
    expect(lines).toHaveLength(1)
    expect(lines[0].qty).toBe(2)
  })
  it('идемпотентность: повтор не плодит строки', () => {
    ingestSalesDocument(db, STORE, sell('d2'))
    ingestSalesDocument(db, STORE, sell('d2'))
    expect((db.prepare(`SELECT COUNT(*) c FROM sales_receipts WHERE doc_id='d2'`).get() as any).c).toBe(1)
    expect((db.prepare(`SELECT COUNT(*) c FROM sales_lines WHERE doc_id='d2'`).get() as any).c).toBe(1)
  })
  it('PAYBACK даёт отрицательные суммы и ссылку на базовый чек', () => {
    ingestSalesDocument(db, STORE, { ...sell('d3'), type: 'PAYBACK', baseDocumentUUID: 'd1' })
    const row = db.prepare(`SELECT * FROM sales_receipts WHERE doc_id='d3'`).get() as any
    expect(row.net_kop).toBe(-30000)
    expect(row.sign).toBe(-1)
    expect(row.base_doc_id).toBe('d1')
    const total = db.prepare(`SELECT SUM(net_kop) s FROM sales_receipts WHERE doc_id IN ('d1','d3')`).get() as any
    expect(total.s).toBe(0)
  })
  it('скидка = sum − resultSum, не-чековые типы игнорируются', () => {
    ingestSalesDocument(db, STORE, {
      uuid: 'd4', type: 'SELL', closeDate: 1773140000000, closeSum: '27000.00',
      transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'p1', quantity: 2, price: 15000, sum: 30000, resultSum: 27000 }],
    })
    const row = db.prepare(`SELECT discount_kop d, net_kop n FROM sales_receipts WHERE doc_id='d4'`).get() as any
    expect(row).toEqual({ d: 3000, n: 27000 })
    expect(ingestSalesDocument(db, STORE, { uuid: 'x', type: 'OPEN_SESSION' }).ok).toBe(false)
  })
})
