import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-rate-deductions-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.ADMIN_MARKETER_TOKEN = 'mgr-token'
process.env.ADMIN_VIEWER_TOKEN = 'view-token'
process.env.ADMIN_ACCOUNTANT_TOKEN = 'acc-token'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const STORE = '8f1c1a52-7777-4c4c-9c9c-000000000001'
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = ADMIN) => {
  const r = await app.request(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any }
}
function seed() {
  const now = Date.now()
  db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(1,'Точка','адрес','Europe/Moscow')`).run()
  db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`).run(STORE, 'Точка', 1, now)
  db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,position,evotor_role,active,created_at,evotor_employee_uuid,source)
    VALUES(1,?,?,?,?,?,1,?,?, 'evotor')`).run(STORE, 'Анна', 'Бариста', 'Бариста', 'CASHIER', now, 'emp-rate-1')
  const sid = Number((db.prepare(`SELECT id FROM staff_members WHERE evotor_employee_uuid='emp-rate-1'`).get() as { id: number }).id)
  db.prepare(`INSERT INTO staff_store_links(staff_id,store_uuid,evotor_employee_uuid,created_at) VALUES(?,?,?,?)`).run(sid, STORE, 'emp-rate-1', now)
  db.prepare(`INSERT INTO staff_pay_rates(store_uuid,staff_id,evotor_employee_uuid,hourly_rate_kop,effective_from,effective_to,created_by,created_at,updated_at)

    VALUES(?,?,?,?,?,NULL,'seed',?,?)`).run(STORE, sid, 'emp-rate-1', 30000, '2026-12-01', now, now)
  const shift = (id: string, day: string, h1: number, h2: number) => {
    const open = Date.parse(`${day}T${String(h1).padStart(2, '0')}:00:00+03:00`)
    const close = Date.parse(`${day}T${String(h2).padStart(2, '0')}:00:00+03:00`)
    db.prepare(`INSERT INTO cash_shifts(store_uuid,session_id,session_number,opened_at,opened_by_uuid,opened_by_name,closed_at,closed_by_uuid,closed_by_name,status,source,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(STORE, id, id, open, 'emp-rate-1', 'Анна', close, 'emp-rate-1', 'Анна', 'CLOSED', 'test', now)
  }
  shift('s-dec10', '2026-12-10', 9, 18)
  shift('s-dec20', '2026-12-20', 9, 18)
  return sid
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-19T09:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('rate change preview/apply and deductions', () => {
  let staffId = 0
  it('previews and applies rate from date, period start confirmation, and blocks closed periods', async () => {
    staffId = seed()
    const prev = await call('POST', '/pay-rates/preview-change', {
      storeUuid: STORE, staffId, hourlyRateKop: 32000, effectiveDate: '2026-12-20', mode: 'from_date',
    })
    expect(prev.status).toBe(200)
    expect(prev.body.allowed).toBe(true)
    expect(prev.body.effectiveFrom).toBe('2026-12-20')
    expect(prev.body.days.some((d: any) => d.day === '2026-12-20' && d.deltaKop > 0)).toBe(true)
    expect(prev.body.days.some((d: any) => d.day === '2026-12-10')).toBe(false)

    const applied = await call('PUT', `/staff/${staffId}/pay-rate`, {
      storeUuid: STORE, hourlyRateKop: 32000, effectiveDate: '2026-12-20', mode: 'from_date',
    })
    expect(applied.status).toBe(200)

    const retro = await call('POST', '/pay-rates/preview-change', {
      storeUuid: STORE, staffId, hourlyRateKop: 33000, effectiveDate: '2026-12-20', mode: 'from_period_start',
    })
    expect(retro.body.requiresConfirmation).toBe(true)
    expect(retro.body.effectiveFrom).toBe('2026-12-01')
    const noConfirm = await call('PUT', `/staff/${staffId}/pay-rate`, {
      storeUuid: STORE, hourlyRateKop: 33000, effectiveDate: '2026-12-20', mode: 'from_period_start',
    })
    expect(noConfirm.status).toBe(409)
    const confirmed = await call('PUT', `/staff/${staffId}/pay-rate`, {
      storeUuid: STORE, hourlyRateKop: 33000, effectiveDate: '2026-12-20', mode: 'from_period_start', confirm: true, reason: 'retro payrise',
    })
    expect(confirmed.status).toBe(200)
    expect(confirmed.body.preview.effectiveFrom).toBe('2026-12-01')

    const now = Date.now()
    db.prepare(`INSERT INTO timesheet_periods(store_uuid,period_key,kind,period_start,period_end,status,revision,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(STORE, '2026-12-1', 'half_1', '2026-12-01', '2026-12-15', 'closed', 1, now, now)
    const blocked = await call('POST', '/pay-rates/preview-change', {
      storeUuid: STORE, staffId, hourlyRateKop: 40000, effectiveDate: '2026-12-10', mode: 'from_date',
    })
    expect(blocked.body.allowed).toBe(false)
    expect(blocked.body.blockers[0].code).toBe('period_locked')
    expect((await call('PUT', `/staff/${staffId}/pay-rate`, { storeUuid: STORE, hourlyRateKop: 40000, effectiveDate: '2026-12-10', mode: 'from_date' })).status).toBe(423)
  })

  it('deductions update gross/deductions/net, warn on fines, and respect period locks', async () => {
    const create = await call('POST', '/timesheet/deductions', {
      storeUuid: STORE, staffId, amountKopecks: 50000, kind: 'fine', reason: 'Опоздание', basisDoc: '', businessDate: '2026-12-20', targetPeriodKey: '2026-12-2',
    })
    expect(create.status).toBe(200)
    expect(create.body.deduction.warnings).toContain('fine_legal_warning')
    expect(create.body.deduction.warnings).toContain('fine_without_basis')
    const pid = create.body.deduction.id as number

    const list = await call('GET', `/timesheet/deductions?storeUuid=${STORE}&month=2026-12`)
    expect(list.body.deductions.length).toBe(1)
    const payroll = await call('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=2`)
    const row = payroll.body.rows.find((r: any) => r.staffId === staffId)
    expect(row.deductionsKop).toBe(50000)
    expect(row.netAmountKop).toBe(row.grossAmountKop - 50000)
    expect(row.warnings.join(' ')).toContain('штраф')

    const cancelNoReason = await call('POST', `/timesheet/deductions/${pid}/cancel`, { storeUuid: STORE, reason: '' })
    expect(cancelNoReason.status).toBe(400)
    const cancelled = await call('POST', `/timesheet/deductions/${pid}/cancel`, { storeUuid: STORE, reason: 'Ошибочно внесено' })
    expect(cancelled.status).toBe(200)
    const afterCancel = await call('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=2`)
    expect(afterCancel.body.rows.find((r: any) => r.staffId === staffId).deductionsKop).toBe(0)

    const now = Date.now()
    db.prepare(`INSERT INTO timesheet_periods(store_uuid,period_key,kind,period_start,period_end,status,revision,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(store_uuid,period_key) DO UPDATE SET status='posted', updated_at=excluded.updated_at`)
      .run(STORE, '2026-12-2', 'half_2', '2026-12-16', '2026-12-31', 'posted', 1, now, now)
    const locked = await call('POST', '/timesheet/deductions', {
      storeUuid: STORE, staffId, amountKopecks: 10000, kind: 'other', reason: 'Тест', basisDoc: 'Акт 1', businessDate: '2026-12-20', targetPeriodKey: '2026-12-2',
    })
    expect(locked.status).toBe(423)
  })

  it('accountant/viewer can read settings and deductions but cannot write', async () => {
    const h = { 'X-Admin-Token': 'acc-token', 'content-type': 'application/json' }
    expect((await call('GET', `/pay-settings?storeUuid=${STORE}`, undefined, h)).status).toBe(200)
    expect((await call('GET', `/timesheet/deductions?storeUuid=${STORE}&month=2026-12`, undefined, h)).status).toBe(200)
    expect((await call('PUT', `/staff/${staffId}/pay-rate`, { storeUuid: STORE, hourlyRateKop: 35000, effectiveDate: '2026-12-21' }, h)).status).toBe(403)
  })
})
