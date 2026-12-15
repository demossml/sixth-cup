import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-ts-history-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.EVOTOR_API_TOKEN = 'history-token'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const { startTimesheetHistoryJob, runHistoryJob, getHistoryJob } = await import('../modules/staff/timesheetHistory')
const STORE = '8f1c1a52-8888-4c4c-9c9c-000000000001'
const ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

describe('timesheet history refresh jobs', () => {
  it('loads historical Evotor documents into cash and sales facts', async () => {
    const now = Date.now()
    db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(1,'Точка','адрес','Europe/Moscow')`).run()
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`).run(STORE, 'Точка', 1, now)
    const docs = [
      { uuid: 'hist-open-1', type: 'OPEN_SESSION', openDate: '2026-12-10T08:00:00+03:00', sessionId: 'hist-s1', sessionNumber: '11', closeUserId: 'emp-1', openUserId: 'emp-1' },
      {
        uuid: 'hist-sell-1', type: 'SELL', closeDate: '2026-12-10T10:00:00+03:00', sessionUUID: 'hist-s1', sessionNumber: '11', closeResultSum: '300',
        transactions: [
          { type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Латте', quantity: 1, price: 300, sum: 300 },
          { type: 'PAYMENT', paymentSource: 'PAY_CASH', sum: '100' },
          { type: 'PAYMENT', paymentSource: 'PAY_CARD', sum: '200' },
        ],
      },
      { uuid: 'hist-close-1', type: 'CLOSE_SESSION', closeDate: '2026-12-10T20:00:00+03:00', sessionId: 'hist-s1', sessionNumber: '11', body: { revenue: '300' } },
    ]
    const client = { isConfigured: true, getDocuments: async () => ({ items: docs }) }
    const job = startTimesheetHistoryJob(db, { storeUuid: STORE, from: '2026-12-01', to: '2026-12-31', all: false, actor: 'owner' })
    expect(job.totalWindows).toBe(1)
    const finished = await runHistoryJob(db, job.id, { clientFactory: () => client })
    expect(finished.status).toBe('done')
    expect(finished.seen).toBe(3)
    expect(finished.ingested).toBeGreaterThanOrEqual(2)
    const shift = db.prepare(`SELECT session_number, opened_at, closed_at, revenue_kop FROM cash_shifts WHERE store_uuid=? AND session_id='hist-s1'`).get(STORE) as any
    expect(shift).toBeTruthy()
    expect(shift.session_number).toBe('11')
    const ops = db.prepare(`SELECT type, total_kop, cash_kop, card_kop FROM cash_operations WHERE store_uuid=? AND doc_id='hist-sell-1'`).get(STORE) as any
    expect(ops.type).toBe('SELL')
    expect(ops.cash_kop).toBe(10000)
    expect(ops.card_kop).toBe(20000)
    const sale = db.prepare(`SELECT doc_id, net_kop FROM sales_receipts WHERE store_uuid=? AND doc_id='hist-sell-1'`).get(STORE) as any
    expect(sale).toBeTruthy()
    expect(sale.net_kop).toBe(30000)
  })

  it('validates period request and exposes job via API', async () => {
    const bad = await app.request('/api/admin/timesheet/history/refresh', { method: 'POST', headers: ADMIN, body: JSON.stringify({ storeUuid: STORE, all: false }) })
    expect(bad.status).toBe(400)
    const job = getHistoryJob(db, 1)
    expect(job?.id).toBe(1)
    const r = await app.request('/api/admin/timesheet/history/jobs/1', { headers: ADMIN })
    expect(r.status).toBe(200)
    expect(((await r.json()) as any).job.status).toBe('done')
  })
})
