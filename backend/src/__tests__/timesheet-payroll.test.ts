import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-timesheet-payroll-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { dayStartMs } = await import('../modules/admin/analyticsV2/time')
const ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const STORE = '8f1c1a52-5555-4c4c-9c9c-000000000001'
const PROXY = { Authorization: 'Bearer proxy-secret', 'X-Evotor-Store-Uuid': STORE, 'X-Evotor-Device-UUID': 'dev-1' }
const admin = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api/admin${path}`, { method, headers: ADMIN, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any }
}

describe('timesheet plan/fact, override and payroll', () => {
  it('builds grid, manual override reassigns fact and payroll calc works', async () => {
    db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(?,?,?,?)`).run(1, 'Кофейня', 'ул. Тест, 1', 'Europe/Moscow')
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`).run(STORE, 'Кофейня', 1, Date.now())
    const now = Date.now()
    db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,active,created_at,evotor_employee_uuid,source) VALUES(?,?,?,?,1,?,?,?)`).run(1, STORE, 'Анна', 'Бариста', now, 'emp-a', 'evotor')
    db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,active,created_at,evotor_employee_uuid,source) VALUES(?,?,?,?,1,?,?,?)`).run(1, STORE, 'Пётр', 'Бариста', now, 'emp-b', 'evotor')
    db.prepare(`INSERT INTO evotor_employees(employee_uuid,name,store_uuid,updated_at,evotor_user_id) VALUES(?,?,?,?,?)`).run('emp-a', 'Анна', STORE, now, 'u-a')
    db.prepare(`INSERT INTO evotor_employees(employee_uuid,name,store_uuid,updated_at,evotor_user_id) VALUES(?,?,?,?,?)`).run('emp-b', 'Пётр', STORE, now, 'u-b')
    const day = '2026-12-15'
    const start = dayStartMs(day, 'Europe/Moscow', 0) + 9 * 3600_000
    const end = dayStartMs(day, 'Europe/Moscow', 0) + 18 * 3600_000
    db.prepare(`INSERT INTO cash_shifts(store_uuid,session_id,session_number,opened_at,opened_by_uuid,opened_by_name,closed_at,closed_by_uuid,closed_by_name,status,source,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(STORE, 'sess-1', '1', start, 'emp-a', 'Анна', end, 'emp-a', 'Анна', 'CLOSED', 'poll', now)

    const schedule = await admin('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: 1, day, status: 'work', start: '09:00', end: '18:00' }] })
    expect(schedule.status).toBe(200)
    const grid = await admin('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect(grid.status).toBe(200)
    expect(grid.body.planned.some((p: any) => p.staffId === 1 && p.day === day)).toBe(true)
    expect(grid.body.reconciliation.find((r: any) => r.staffId === 1 && r.day === day)?.match).toBe('ok')

    const override = await admin('POST', '/timesheet/actual/override', {
      storeUuid: STORE, day, sourceKind: 'cash_shift', sourceRef: 'sess-1',
      effectiveStaffId: 2, minutesOverride: 480, reason: 'Работал под логином Анны',
    })
    expect(override.status).toBe(200)
    const grid2 = await admin('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const peter = grid2.body.reconciliation.find((r: any) => r.staffId === 2 && r.day === day)
    expect(peter.actualMinutes).toBe(480)
    expect(peter.actual[0].corrected).toBe(true)

    expect((await admin('PUT', '/staff/2/pay-rate', { storeUuid: STORE, hourlyRateKop: 30000, effectiveFrom: '2026-12-01', confirm: true, reason: 'test rate' })).status).toBe(200)
    const payroll = await admin('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=1`)
    expect(payroll.status).toBe(200)
    expect(typeof payroll.body.computedAt).toBe('number')
    const row = payroll.body.rows.find((r: any) => r.staffId === 2)
    expect(row.effectiveMinutes).toBe(480)
    expect(row.amountKop).toBe(240000)
    expect(row.warnings).not.toContain('Ставка не задана')

    const prePending = await admin('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_1`)
    expect(prePending.body.blockers.some((b: any) => b.code === 'replacement_pending')).toBe(true)
    expect((await admin('POST', '/timesheet/actual/approve-replacement', { storeUuid: STORE, day, planStaffId: 1, factStaffId: 2, reasonCode: 'employee_replacement' })).status).toBe(200)
    const pre = await admin('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_1`)
    const accepted = (pre.body.warnings ?? []).map((w: any) => w.key)
    expect((await admin('POST', '/payroll/approve', { storeUuid: STORE, month: '2026-12', period: '1' })).status).toBe(accepted.length ? 409 : 200)
    if (accepted.length) expect((await admin('POST', '/payroll/approve', { storeUuid: STORE, month: '2026-12', period: '1', acceptWarnings: accepted })).status).toBe(200)
    const locked = await admin('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: 1, day: '2026-12-02', status: 'work', start: '09:00', end: '18:00' }] })
    expect(locked.status).toBe(423)
  })

  it('device timesheet is read-only and write wishes is disabled', async () => {
    const r = await app.request('/api/devices/timesheet?month=2026-12', { headers: { ...PROXY, 'X-Evotor-User-Id': 'u-a' } })
    expect(r.status).toBe(200)
    const body = (await r.json()) as any
    expect(body.readOnly).toBe(true)
    expect(body.staffLinked).toBe(true)
    expect(body.days.find((d: any) => d.date === '2026-12-15')).toBeTruthy()

    const w = await app.request('/api/devices/timesheet/wishes', { method: 'POST', headers: { ...PROXY, 'content-type': 'application/json' }, body: JSON.stringify({ month: '2026-12', days: [15] }) })
    expect(w.status).toBe(410)

    const unlinked = await app.request('/api/devices/timesheet?month=2026-12', { headers: { ...PROXY, 'X-Evotor-User-Id': 'unknown' } })
    expect(((await unlinked.json()) as any).staffLinked).toBe(false)
  })

  it('template applies to workdays and pay period boundary 1-15 / 16-end is respected', async () => {
    const tplDays: Array<{ weekday: number; status: string; start: string | null; end: string | null }> = []
    for (const weekday of [0, 1, 2, 3, 4]) tplDays.push({ weekday, status: 'work', start: '09:00', end: '18:00' })
    for (const weekday of [5, 6]) tplDays.push({ weekday, status: 'off', start: null, end: null })
    const t = await admin('POST', '/timesheet/templates', { storeUuid: STORE, name: 'Основной', days: tplDays })
    expect(t.status).toBe(200)
    const applied = await admin('POST', '/timesheet/apply-template', { storeUuid: STORE, month: '2027-01', templateId: t.body.id, staffIds: [1], overwrite: false })
    expect(applied.status).toBe(200)
    expect(applied.body.count).toBe(0)
    const grid0 = await admin('GET', `/timesheet?storeUuid=${STORE}&month=2027-01`)
    expect(grid0.body.planned.length).toBe(0)
    expect(grid0.body.templateStatus.applied).toBe(true)
    // шаблон задаёт дефолтные часы, но сотрудник назначается вручную
    const added = await admin('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: 1, day: '2027-01-04', status: 'work' }] })
    expect(added.status).toBe(200)
    const grid = await admin('GET', `/timesheet?storeUuid=${STORE}&month=2027-01`)
    const row = grid.body.planned.find((p: any) => p.staffId === 1 && p.day === '2027-01-04')
    expect(row.start).toBe('09:00'); expect(row.end).toBe('18:00')
    expect(grid.body.planned.some((p: any) => p.day === '2027-01-03')).toBe(false)
  })
})
