import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-av2api-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')
const H = { 'X-Admin-Token': 'test-admin' }
const get = async (path: string) => {
  const r = await app.request(`/api/admin/analytics/v2/${path}`, { headers: H })
  return { status: r.status, body: (await r.json()) as any }
}

const now = Date.now()
const doc = (id: string, type: string, sumKop: number, at: number) => ({
  uuid: id, type, closeDate: at, closeSum: (sumKop / 100).toFixed(2),
  transactions: [{ type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Латте', quantity: 1, price: sumKop / 100, sum: sumKop / 100, resultSum: sumKop / 100 }],
})

describe('analytics v2 API', () => {
  it('без токена — отказ', async () => {
    const r = await app.request('/api/admin/analytics/v2/summary')
    expect([401, 403]).toContain(r.status)
  })
  it('summary: возврат вычитается, средний чек по продажам, meta есть', async () => {
    ingestSalesDocument(db, 'S1', doc('a', 'SELL', 30000, now - 60_000))
    ingestSalesDocument(db, 'S1', doc('b', 'SELL', 10000, now - 50_000))
    ingestSalesDocument(db, 'S1', doc('c', 'PAYBACK', 10000, now - 40_000))
    const { status, body } = await get('summary?preset=today&compare=prev_period')
    expect(status).toBe(200)
    const k = Object.fromEntries(body.kpis.map((x: any) => [x.key, x]))
    expect(k.revenue.value).toBe(30000)
    expect(k.checks.value).toBe(2)
    expect(k.avg_check.value).toBe(20000)
    expect(k.refunds.value).toBe(10000)
    expect(body.meta.timezone).toBe('Europe/Moscow')
    expect(body.meta.definitions.revenue).toBeTruthy()
  })
  it('timeseries непрерывна, heatmap/products/stores/quality отвечают', async () => {
    const ts = await get('timeseries?preset=7d')
    expect(ts.body.points).toHaveLength(7)
    expect((await get('heatmap?preset=7d')).body.cells.length).toBeGreaterThan(0)
    const pr = await get('products?preset=7d')
    expect(pr.body.rows[0].revenue).toBe(30000)
    expect((await get('stores?preset=7d')).status).toBe(200)
    expect((await get('quality?preset=7d')).body.receipts).toBe(3)
  })
  it('плохие параметры → 400', async () => {
    expect((await get('summary?preset=nope')).status).toBe(400)
  })
})

describe('analytics v2 perf', () => {
  it('200k чеков: summary < 300 мс', async () => {
    const ins = db.prepare(`INSERT INTO sales_receipts(store_uuid,doc_id,type,sign,closed_at,local_day,local_hour,local_dow,net_kop,qty,cups,lines,created_at) VALUES('P',?,'SELL',1,?,?,?,?,?,1,1,1,0)`)
    db.transaction(() => {
      for (let i = 0; i < 200_000; i++) {
        const t = now - Math.floor(Math.random() * 90 * 86_400_000)
        ins.run(`perf${i}`, t, '2026-01-01', i % 24, i % 7, 25000)
      }
    })()
    const t0 = performance.now()
    await get('summary?preset=30d&compare=prev_period')
    expect(performance.now() - t0).toBeLessThan(300)
    const p0 = performance.now()
    const pr = await get('peaks?preset=30d&grain=hour&mode=avg&stores=P')
    expect(pr.status).toBe(200)
    expect(performance.now() - p0).toBeLessThan(1500)
  })
})
