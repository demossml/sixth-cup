import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-peaks-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')
const STORE = 'store-peaks-1'
const H = { 'X-Admin-Token': 'test-admin' }
const now = Date.now()
const day = new Date(now).toISOString().slice(0, 10)
const doc = (id: string, at: number, qty: number, price: number) => ({
  uuid: id, type: 'SELL', closeDate: at, closeSum: `${qty * price}.00`,
  transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Латте', quantity: qty, price, sum: qty * price, resultSum: qty * price }],
})
describe('sales peaks', () => {
  it('returns weekday × slot heatmap, average, margin, staffing and day detail', async () => {
    db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(1,'P','a','Europe/Moscow')`).run()
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,address,local_store_id,updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'P', 'a', 1, now)
    ingestSalesDocument(db, STORE, doc('pk1', now - 2 * 3600_000, 2, 150))
    ingestSalesDocument(db, STORE, doc('pk2', now - 2 * 3600_000 + 5 * 60_000, 1, 200))
    const r = await app.request(`/api/admin/analytics/v2/peaks?preset=7d&peakGrain=30m&mode=avg&stores=${STORE}`, { headers: H })
    expect(r.status).toBe(200)
    const body = await r.json() as any
    expect(body.weekdays).toHaveLength(7)
    expect(body.cells.length).toBe(7 * 48)
    expect(body.totals.checks).toBeGreaterThan(0)
    expect(body.cells.some((c: any) => c.isPeak)).toBe(true)
    const dayRes = await app.request(`/api/admin/analytics/v2/peaks/day?preset=7d&date=${day}&peakGrain=hour&stores=${STORE}`, { headers: H })
    expect(dayRes.status).toBe(200)
    const dayBody = await dayRes.json() as any
    expect(dayBody.topProducts[0].name).toBe('Латте')
  })
})
