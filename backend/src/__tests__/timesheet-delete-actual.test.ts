import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-del-actual-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const STORE = '8f1c1a52-eeee-4c4c-9c9c-000000000001'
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
const addRawShift = (day: string, sess: string) => db.prepare(`INSERT INTO cash_shifts(store_uuid,session_id,session_number,opened_at,opened_by_uuid,opened_by_name,closed_at,closed_by_uuid,closed_by_name,status,source,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(STORE, sess, '1', Date.parse(`${day}T09:00:00+03:00`), 'emp-a', 'Владислав', Date.parse(`${day}T18:00:00+03:00`), 'emp-a', 'Владислав', 'CLOSED', 'poll', now)
describe('delete actual shift', () => {
  it('deletes plan and actual fact entirely so it is not counted', async () => {
    const day = '2026-12-10'
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: A, day, status: 'work', start: '09:00', end: '18:00' }] })
    addRawShift(day, 's1')
    const before = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect((before.body.actual as any[]).some((a) => a.day === day)).toBe(true)
    const del = await call('POST', '/timesheet/actual/delete', { storeUuid: STORE, day, staffId: A, alsoPlan: true })
    expect(del.status).toBe(200)
    const after = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect((after.body.planned as any[]).some((p) => p.day === day && p.staffId === A)).toBe(false)
    expect((after.body.actual as any[]).some((a) => a.day === day)).toBe(false)
    expect((after.body.rawActual as any[]).some((a) => a.day === day)).toBe(false)
    expect((after.body.reconciliation as any[]).some((r) => r.day === day && r.staffId === A)).toBe(false)
  })

  it('can delete only fact: plan stays but effective hours are zero', async () => {
    const day = '2026-12-11'
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: A, day, status: 'work', start: '09:00', end: '18:00' }] })
    addRawShift(day, 's2')
    const del = await call('POST', '/timesheet/actual/delete', { storeUuid: STORE, day, staffId: A, alsoPlan: false })
    expect(del.status).toBe(200)
    const after = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect((after.body.planned as any[]).some((p) => p.day === day && p.staffId === A)).toBe(true)
    expect((after.body.actual as any[]).some((a) => a.day === day)).toBe(false)
    const pay = await call('GET', `/payroll?storeUuid=${STORE}&month=2026-12&period=1`)
    const row = pay.body.rows.find((r: any) => r.staffId === A)
    expect(row.effectiveMinutes).toBe(0)
  })
})
