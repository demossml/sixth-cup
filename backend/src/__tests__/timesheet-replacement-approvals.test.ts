import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
const dir = mkdtempSync(join(tmpdir(), 'sc-repl-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const STORE = '8f1c1a52-bbbb-4c4c-9c9c-000000000001'
const H = { 'X-Admin-Token': 'test-admin', 'Content-Type': 'application/json' }
const now = Date.now()
db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Точка', 'адрес', 'Europe/Moscow')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'Точка', 'адрес', 1, now)
const stmt = db.prepare(`INSERT INTO staff_members(name, first_name, role, active, store_uuid, evotor_employee_uuid, source, created_at) VALUES(?,?, 'Бариста', 1, ?, ?, 'evotor', ?)`)
const A = Number(stmt.run('Иванов Владислав', 'Владислав', STORE, 'emp-a', now).lastInsertRowid)
const B = Number(stmt.run('Петров Иван', 'Иван', STORE, 'emp-b', now).lastInsertRowid)
for (const id of [A, B]) db.prepare(`INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(id, STORE, id === A ? 'emp-a' : 'emp-b', now)
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`/api/admin${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as any }
}
describe('timesheet replacement approvals', () => {
  it('approves planned-vs-actual replacement and returns it in timesheet', async () => {
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: A, day: '2026-12-10', status: 'work', start: '09:00', end: '18:00' }] })
    await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day: '2026-12-10', sourceKind: 'manual_fact', effectiveStaffId: B, minutesOverride: 300, reason: 'Факт для утверждения' })
    const r = await call('POST', '/timesheet/actual/approve-replacement', { storeUuid: STORE, day: '2026-12-10', planStaffId: A, factStaffId: B, reasonCode: 'employee_replacement' })
    expect(r.status).toBe(200)
    expect(r.body.status).toBe('approved')
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect(ts.status).toBe(200)
    const row = (ts.body.replacementApprovals as any[]).find((x) => x.day === '2026-12-10')
    expect(row?.planStaffId).toBe(A)
    expect(row?.factEmployeeUuid).toBe('emp-b')
    expect(row?.status).toBe('approved')
    const bad = await call('POST', '/timesheet/actual/approve-replacement', { storeUuid: STORE, day: '2026-12-10', planStaffId: A })
    expect(bad.status).toBe(400)
    const fake = await call('POST', '/timesheet/actual/approve-replacement', { storeUuid: STORE, day: '2026-12-10', planStaffId: A, factEmployeeUuid: 'fake-uuid' })
    expect(fake.status).toBe(409)
  })

  it('allows multiple manual fact employees in one day and replaces only same employee', async () => {
    const day = '2026-12-11'
    const addA = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day, sourceKind: 'manual_fact', effectiveStaffId: A, minutesOverride: 240, reason: 'Работал без кассы' })
    expect(addA.status).toBe(200)
    const addB = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day, sourceKind: 'manual_fact', effectiveStaffId: B, minutesOverride: 300, reason: 'Работал без кассы' })
    expect(addB.status).toBe(200)
    const ts1 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const facts1 = (ts1.body.actual as any[]).filter((x) => x.day === day)
    expect(facts1.map((x) => x.employeeName).sort()).toEqual(['Иванов Владислав', 'Петров Иван'])
    const replaceA = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day, sourceKind: 'manual_fact', effectiveStaffId: A, minutesOverride: 180, reason: 'Уточнение часов' })
    expect(replaceA.status).toBe(200)
    const ts2 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const facts2 = (ts2.body.actual as any[]).filter((x) => x.day === day)
    expect(facts2).toHaveLength(2)
    expect(facts2.find((x) => x.employeeUuid === 'emp-a')?.minutes).toBe(180)
    expect(facts2.find((x) => x.employeeUuid === 'emp-b')?.minutes).toBe(300)
    const delB = await call('POST', `/timesheet/actual/override/${addB.body.override.id}/revert`, {})
    expect(delB.status).toBe(200)
    const ts3 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    expect((ts3.body.actual as any[]).filter((x) => x.day === day)).toHaveLength(1)
  })

  it('adds several employees to one day and rejects duplicate same employee without overwriting', async () => {
    const day = '2026-12-12'
    const first = await call('POST', '/timesheet/day/employees', { storeUuid: STORE, day, staffId: A, start: '09:00', end: '18:00', mode: 'full' })
    expect(first.status).toBe(200)
    const second = await call('POST', '/timesheet/day/employees', { storeUuid: STORE, day, staffId: B, start: '12:00', end: '16:00', mode: 'peak' })
    expect(second.status).toBe(200)
    const dup = await call('POST', '/timesheet/day/employees', { storeUuid: STORE, day, staffId: A, start: '10:00', end: '14:00', mode: 'peak' })
    expect(dup.status).toBe(409)
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const rows = (ts.body.planned as any[]).filter((p) => p.day === day)
    expect(rows).toHaveLength(2)
    expect(rows.find((p) => p.staffId === A)).toMatchObject({ start: '09:00', end: '18:00' })
    expect(rows.find((p) => p.staffId === B)).toMatchObject({ start: '12:00', end: '16:00' })
  })

  it('keeps same employee plan separate per store', async () => {
    const STORE2 = '8f1c1a52-bbbb-4c4c-9c9c-000000000002'
    db.prepare(`INSERT OR IGNORE INTO stores(id, name, address, timezone) VALUES(2, 'Точка 2', 'адрес 2', 'Europe/Moscow')`).run()
    db.prepare(`INSERT OR IGNORE INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE2, 'Точка 2', 'адрес 2', 2, now)
    db.prepare(`INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(A, STORE2, 'emp-a', now)
    const d = '2026-12-11'
    const r1 = await call('POST', '/timesheet/day/employees', { storeUuid: STORE, day: d, staffId: A, start: '09:00', end: '18:00', mode: 'full' })
    expect(r1.status).toBe(200)
    const r2 = await call('POST', '/timesheet/day/employees', { storeUuid: STORE2, day: d, staffId: A, start: '10:00', end: '14:00', mode: 'peak' })
    expect(r2.status).toBe(200)
    const t1 = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`)
    const t2 = await call('GET', `/timesheet?storeUuid=${STORE2}&month=2026-12`)
    expect(t1.body.planned.find((x: any) => x.staffId === A && x.day === d)?.start).toBe('09:00')
    expect(t2.body.planned.find((x: any) => x.staffId === A && x.day === d)?.start).toBe('10:00')
  })
})
