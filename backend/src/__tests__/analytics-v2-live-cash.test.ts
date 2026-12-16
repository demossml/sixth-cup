import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-av2live-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const { ingestSalesDocument } = await import('../modules/admin/analyticsV2/ingest')
const { ingestCashDocument } = await import('../integrations/evotor/cash/cashIngest')
const H = { 'X-Admin-Token': 'test-admin' }
const get = async (path: string) => {
  const r = await app.request(`/api/admin/analytics/v2/${path}`, { headers: H })
  return { status: r.status, body: (await r.json()) as any }
}
const now = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()

function sell(id: string, sum: number, at: number, pay: { method: string; sum: number }[]) {
  return {
    uuid: id, type: 'SELL', closeDate: iso(at), sessionUUID: 's1', sessionNumber: '1',
    closeResultSum: String(sum),
    transactions: [
      { type: 'REGISTER_POSITION', commodityUuid: 'p1', commodityName: 'Латте', quantity: 1, price: sum, sum },
      ...pay.map((p) => ({ type: 'PAYMENT', paymentSource: p.method, sum: String(p.sum) })),
    ],
  }
}

describe('analytics v2 live/cash/hourly', () => {
  it('кассовые документы ингестятся и API отвечают', async () => {
    ingestSalesDocument(db, 'S1', sell('rs1', 300, now - 60_000, []))
    ingestCashDocument(db, 'S1', {
      uuid: 'open1', type: 'OPEN_SESSION', openDate: iso(now - 3_600_000), sessionId: 's1', sessionNumber: '1',
      closeUserId: 'emp-1', openUserId: 'emp-1',
    })
    ingestCashDocument(db, 'S1', sell('c1', 300, now - 50_000, [{ method: 'PAY_CASH', sum: 100 }, { method: 'PAY_CARD', sum: 200 }]))
    ingestCashDocument(db, 'S1', {
      uuid: 'out1', type: 'CASH_OUTCOME', closeDate: iso(now - 40_000), sessionId: 's1',
      body: { sum: '50', paymentCategoryId: 2, paymentCategoryName: 'Оплата поставщику', receiver: 'Иванов' },
    })
    ingestCashDocument(db, 'S1', {
      uuid: 'close1', type: 'CLOSE_SESSION', closeDate: iso(now - 30_000), sessionId: 's1', sessionNumber: '1',
      body: { revenue: '400', total: '50' },
    })
    const dup = ingestCashDocument(db, 'S1', sell('c1', 300, now - 50_000, [{ method: 'PAY_CASH', sum: 100 }, { method: 'PAY_CARD', sum: 200 }]))
    expect(dup.ok).toBe(true)

    const hourly = await get('hourly?preset=today&compare=prev_period')
    expect(hourly.status).toBe(200)
    expect(hourly.body.hours).toHaveLength(24)
    expect(hourly.body.openHours.length).toBeGreaterThan(0)

    const live = await get('live?store=S1')
    expect(live.status).toBe(200)
    expect(live.body.today.revenueKop).toBe(30000)
    expect(live.body.hourly.hours).toHaveLength(24)
    expect(live.body.cash).toBeTruthy()

    const summary = await get('cash/summary?preset=today&stores=S1')
    expect(summary.status).toBe(200)
    expect(summary.body.sales.cashKop).toBe(10000)
    expect(summary.body.shiftCount).toBeGreaterThanOrEqual(1)
    expect(summary.body.openShiftCount).toBeGreaterThanOrEqual(0)
    expect(summary.body.sales.cardKop).toBe(20000)
    expect(summary.body.cashOutcomeKop).toBe(5000)

    const shifts = await get('cash/shifts?preset=today&stores=S1')
    expect(shifts.status).toBe(200)
    expect(shifts.body.rows.length).toBeGreaterThanOrEqual(1)
    const sh = shifts.body.rows.find((x: any) => x.sessionId === 's1')
    expect(sh).toBeTruthy()
    expect(sh.cashOutcomeKop).toBe(5000)
    expect(sh.payoutsCount).toBe(1)

    const payouts = await get('cash/payouts?preset=today&stores=S1')
    expect(payouts.status).toBe(200)
    expect(payouts.body.rows[0]).toMatchObject({ type: 'CASH_OUTCOME', receiver: 'Иванов', amountKop: 5000 })

    const matrix = await get('menu/matrix?preset=today&stores=S1')
    expect(matrix.status).toBe(200)
    expect(matrix.body.rows.length).toBeGreaterThan(0)
    const staffing = await get('staffing?preset=today&stores=S1')
    expect(staffing.status).toBe(200)
    const stock = await get('stock/summary?preset=today&stores=S1')
    expect(stock.status).toBe(200)
    expect(stock.body.stockValueKop).toBeDefined()
    expect(Array.isArray(stock.body.lowItems)).toBe(true)
    expect(stock.body.margin).toBeTruthy()
    const ranking = await get('products/ranking?preset=today&stores=S1&metric=revenue')
    expect(ranking.status).toBe(200)
    expect(ranking.body.rows.length).toBeGreaterThan(0)
    const returns = await get('cash/returns?preset=today&stores=S1')
    expect(returns.status).toBe(200)
    const cashAlerts = await get('cash/alerts?preset=today&stores=S1')
    expect(cashAlerts.status).toBe(200)
    const noteRes = await app.request('/api/admin/analytics/v2/cash/ops/out1/note', { method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ storeUuid: 'S1', receiver: 'Петров' }) })
    expect(noteRes.status).toBe(200)
    const payouts2 = await get('cash/payouts?preset=today&stores=S1')
    expect(payouts2.body.rows[0].receiver).toBe('Петров')
    const shiftDetail = await get('cash/shifts/s1?preset=today&stores=S1')
    expect(shiftDetail.status).toBe(200)
    expect(Array.isArray(shiftDetail.body.ops)).toBe(true)
    expect(shiftDetail.body.ops.length).toBeGreaterThan(0)
    const csv = await app.request('/api/admin/analytics/v2/cash/payouts?preset=today&stores=S1&format=csv', { headers: H })
    expect(csv.status).toBe(200)
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect((await csv.text())).toContain('Петров')
    const capBad = await get('staffing?preset=today&stores=S1&capacity=999')
    expect(capBad.status).toBe(400)
    const capOk = await get('staffing?preset=today&stores=S1&capacity=5')
    expect(capOk.status).toBe(200)
    const alerts = await get('cash/alerts?preset=today&stores=S1')
    expect(alerts.status).toBe(200)
    expect(alerts.body.rows.some((x: any) => x.code === 'revenue_mismatch')).toBe(true)
    const backfill = await app.request('/api/admin/analytics/v2/cash/backfill', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ storeUuid: 'S1', from: '2026-12-01', to: '2026-12-02' }) })
    expect([503, 200, 502]).toContain(backfill.status)
  })
})
