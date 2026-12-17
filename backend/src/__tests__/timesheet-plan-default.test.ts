import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-plan-default-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const STORE = '8f1c1a52-dddd-4c4c-9c9c-000000000001'
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const now = Date.now()
db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Точка', 'адрес', 'Europe/Moscow')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'Точка', 'адрес', 1, now)
const stmt = db.prepare(`INSERT INTO staff_members(name, first_name, role, active, store_uuid, evotor_employee_uuid, source, created_at) VALUES(?,?, 'Бариста', 1, ?, ?, 'evotor', ?)`)
const A = Number(stmt.run('Иванов Владислав', 'Владислав', STORE, 'emp-a', now).lastInsertRowid)
db.prepare(`INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(A, STORE, 'emp-a', now)
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`/api/admin${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as any }
}
const day = '2026-12-10'
describe('plan-default hours and hours/minutes override', () => {
  it('uses plan hours by default, keeps cash reference, allows 1h30 override', async () => {
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: A, day, status: 'work', start: '09:00', end: '18:00' }] })
    db.prepare(`INSERT INTO cash_shifts(store_uuid,session_id,session_number,opened_at,opened_by_uuid,opened_by_name,closed_at,closed_by_uuid,closed_by_name,status,source,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(STORE, 'sess-1', '1', Date.parse('2026-12-10T08:30:00+03:00'), 'emp-a', 'Владислав', Date.parse('2026-12-10T18:15:00+03:00'), 'emp-a', 'Владислав', 'CLOSED', 'poll', now)
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const act = (ts.body.actual as any[]).find((a) => a.day === day)
    expect(act.sourceKind).toBe('plan')
    expect(act.minutes).toBe(540)
    const rec = (ts.body.reconciliation as any[]).find((r) => r.day === day && r.staffId === A)
    expect(rec.factSource).toBe('plan')
    expect(rec.cashMinutes).toBe(585)
    expect(rec.actualMinutes).toBe(540)
    expect(rec.warnings.some((w: string) => w.includes('Касса'))).toBe(true)

    await call('PUT', `/staff/${A}/pay-rate`, { storeUuid: STORE, hourlyRateKop: 30000, effectiveFrom: '2026-12-01', confirm: true, reason: 'rate' })
    const pay = await call('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=1`)
    const row = pay.body.rows.find((r: any) => r.staffId === A)
    expect(row.effectiveMinutes).toBe(540)
    expect(row.rawActualMinutes).toBe(585)
    expect(row.amountKop).toBe(270000)
    const pd = row.days.find((d: any) => d.day === day)
    expect(pd.factSource).toBe('plan')
    expect(pd.cashMinutes).toBe(585)

    const ov = await call('POST', '/timesheet/actual/override', {
      storeUuid: STORE, day, sourceKind: 'plan', effectiveStaffId: A, hours: 1, minutes: 30, reasonCode: 'other', reasonDetail: 'Изменение часов', reason: 'Изменение часов',
    })
    expect(ov.status).toBe(200)
    const ts2 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const act2 = (ts2.body.actual as any[]).find((a) => a.day === day)
    expect(act2.minutes).toBe(90)
    expect(act2.overrideId).toBeTruthy()
    const pay2 = await call('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=1`)
    expect(pay2.body.rows.find((r: any) => r.staffId === A).effectiveMinutes).toBe(90)
    expect(pay2.body.rows.find((r: any) => r.staffId === A).days.find((d: any) => d.day === day).factSource).toBe('plan_override')

    const rev = await call('POST', `/timesheet/actual/override/${ov.body.override.id}/revert`, {})
    expect(rev.status).toBe(200)
    const ts3 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect((ts3.body.actual as any[]).find((a) => a.day === day).minutes).toBe(540)

    // UI-сценарий: «Сохранить часы» присылает minutesOverride без hours/minutes.
    const uiOv = await call('POST', '/timesheet/actual/override', {
      storeUuid: STORE, day, sourceKind: 'plan', effectiveStaffId: A, minutesOverride: 105,
      reasonCode: 'other', reasonDetail: 'Длительность изменена вручную', reason: 'Изменение часов в табеле',
    })
    expect(uiOv.status).toBe(200)
    const ts4 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const act4 = (ts4.body.actual as any[]).find((a) => a.day === day && a.overrideId)
    expect(act4.minutes).toBe(105)
  })
})
