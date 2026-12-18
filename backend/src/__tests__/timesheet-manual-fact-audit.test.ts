import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-ts-manual-audit-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-owner'
process.env.ADMIN_MARKETER_TOKEN = 'test-mgr'
process.env.ADMIN_ACCOUNTANT_TOKEN = 'test-acc'
process.env.ADMIN_VIEWER_TOKEN = 'test-view'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const O = { 'X-Admin-Token': 'test-owner', 'content-type': 'application/json' }
const M = { 'X-Admin-Token': 'test-mgr', 'content-type': 'application/json' }
const A = { 'X-Admin-Token': 'test-acc', 'content-type': 'application/json' }
const V = { 'X-Admin-Token': 'test-view', 'content-type': 'application/json' }
const STORE = '11111111-aaaa-4aaa-8aaa-111111111111'
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = O) => {
  const r = await app.request(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => ({})) as any }
}
const now = Date.now()
db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(1,'Точка','адрес','Europe/Moscow')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`).run(STORE, 'Точка', 1, now)
const empUuid = 'emp-manual-uuid-1'
const insertStaff = (name: string, uuid: string | null) => {
  const r = db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,position,evotor_role,active,created_at,evotor_employee_uuid,source)
    VALUES(1,?,?,?,?,?,1,?,?, 'evotor')`).run(STORE, name, 'Бариста', 'Бариста', 'CASHIER', now, uuid)
  const id = Number(r.lastInsertRowid)
  db.prepare(`INSERT INTO staff_store_links(staff_id,store_uuid,evotor_employee_uuid,created_at) VALUES(?,?,?,?)`).run(id, STORE, uuid, now)
  return id
}
const staffWithUuid = insertStaff('Анна', empUuid)
const staffWithoutUuid = insertStaff('Борис', null)

const manualPayload = (day: string, staffId: number, minutes = 480, extra: Record<string, unknown> = {}) => ({
  storeUuid: STORE, day, sourceKind: 'manual_fact', sourceRef: null, effectiveStaffId: staffId,
  minutesOverride: minutes, reason: 'Фактическое время в табеле', reasonCode: 'other',
  reasonDetail: 'Фактическое время в табеле', payrollInclude: true, ...extra,
})
const plan = async (day: string, staffId = staffWithUuid, start = '09:00', end = '18:00') => {
  const r = await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId, day, status: 'work', start, end }] })
  expect(r.status).toBe(200)
}

describe('audit: manual fact in timesheet', () => {
  it('T01/T02: manual fact saves in draft period with plan on same day (with and without Evotor UUID)', async () => {
    await plan('2026-11-10')
    await plan('2026-11-11', staffWithoutUuid, '10:00', '19:00')
    const a = await call('POST', '/timesheet/actual/override', manualPayload('2026-11-10', staffWithUuid, 420))
    expect(a.status).toBe(200)
    const b = await call('POST', '/timesheet/actual/override', manualPayload('2026-11-11', staffWithoutUuid, 300))
    expect(b.status).toBe(200)
    const rowA = db.prepare(`SELECT source_kind, effective_employee_uuid, minutes_override, status FROM timesheet_actual_overrides WHERE business_day='2026-11-10' AND effective_employee_uuid=?`).get(empUuid) as any
    expect(rowA).toMatchObject({ source_kind: 'manual_fact', minutes_override: 420, status: 'active' })
    const rowB = db.prepare(`SELECT source_kind, effective_employee_uuid, minutes_override, status FROM timesheet_actual_overrides WHERE business_day='2026-11-11' AND effective_employee_uuid=?`).get(`staff:${staffWithoutUuid}`) as any
    expect(rowB).toMatchObject({ source_kind: 'manual_fact', minutes_override: 300, status: 'active' })
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    expect(ts.body.actual.some((x: any) => x.day === '2026-11-10' && x.employeeUuid === empUuid && x.sourceKind === 'manual_fact' && x.minutes === 420)).toBe(true)
    expect(ts.body.actual.some((x: any) => x.day === '2026-11-11' && x.employeeUuid === `staff:${staffWithoutUuid}` && x.sourceKind === 'manual_fact' && x.minutes === 300)).toBe(true)
  })

  it('T05/T07: manual_fact replaces previous plan override, and repeated save keeps one active row', async () => {
    const day = '2026-11-12'
    await plan(day)
    const p = await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 360, { sourceKind: 'plan' }))
    expect(p.status).toBe(200)
    const tsPlan = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    expect(tsPlan.body.actual.some((x: any) => x.day === day && x.employeeUuid === empUuid && x.minutes === 360)).toBe(true)
    const m = await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 450))
    expect(m.status).toBe(200)
    const rows = db.prepare(`SELECT source_kind, status, minutes_override FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND effective_employee_uuid=? ORDER BY id`).all(STORE, day, empUuid) as any[]
    expect(rows.filter((x) => x.status === 'active')).toHaveLength(1)
    expect(rows.find((x) => x.status === 'active')).toMatchObject({ source_kind: 'manual_fact', minutes_override: 450 })
    const m2 = await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 390))
    expect(m2.status).toBe(200)
    const active = db.prepare(`SELECT COUNT(*) n FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND effective_employee_uuid=? AND status='active'`).get(STORE, day, empUuid) as { n: number }
    expect(active.n).toBe(1)
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    const dayRows = ts.body.actual.filter((x: any) => x.day === day && x.employeeUuid === empUuid)
    expect(dayRows).toHaveLength(1)
    expect(dayRows[0].minutes).toBe(390)
  })

  it('T08: owner/manager can write manual fact; accountant/viewer cannot', async () => {
    const day = '2026-11-13'
    await plan(day)
    expect((await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 200), M)).status).toBe(200)
    expect((await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 210), A)).status).toBe(403)
    expect((await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 220), V)).status).toBe(403)
  })

  it('T03/T04: closed period blocks 423; reopened month with stale closed halves must not block', async () => {
    const month = '2026-12'
    await plan(`${month}-10`)
    const pr = await call('PUT', `/staff/${staffWithUuid}/pay-rate`, { storeUuid: STORE, hourlyRateKop: 20000, effectiveFrom: `${month}-01`, confirm: true, reason: 'audit test rate' })
    expect(pr.status).toBe(200)
    // close half_1 only; day 10 locked
    const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=${month}&kind=half_1`)
    const close = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month, kind: 'half_1', acceptWarnings: pre.body.warnings.map((w: any) => w.key) })
    expect(close.status).toBe(200)
    const blocked = await call('POST', '/timesheet/actual/override', manualPayload(`${month}-10`, staffWithUuid, 240))
    expect(blocked.status).toBe(423)
    // stale state: month reopened, half remains closed
    await call('GET', `/timesheet?storeUuid=${STORE}&month=${month}`)
    db.prepare(`UPDATE timesheet_periods SET status='reopened' WHERE store_uuid=? AND period_key=? AND kind='month'`).run(STORE, month)
    db.prepare(`UPDATE timesheet_periods SET status='closed' WHERE store_uuid=? AND period_key=? AND kind='half_1'`).run(STORE, `${month}-1`)
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=${month}`)
    expect(ts.body.periods.half_1.locked).toBe(false)
    const openFact = await call('POST', '/timesheet/actual/override', manualPayload(`${month}-10`, staffWithUuid, 240))
    expect(openFact.status).toBe(200)
  })

  it('T20: two different employees can have manual fact in one day', async () => {
    const day = '2026-11-20'
    await plan(day, staffWithUuid)
    expect((await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 300))).status).toBe(200)
    expect((await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithoutUuid, 180))).status).toBe(200)
    const ts = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    const rows = ts.body.actual.filter((x: any) => x.day === day)
    expect(rows.some((x: any) => x.employeeUuid === empUuid && x.minutes === 300)).toBe(true)
    expect(rows.some((x: any) => x.employeeUuid === `staff:${staffWithoutUuid}` && x.minutes === 180)).toBe(true)
  })
  it('T22: manual fact clears a previous fact deletion exclusion for the same plan employee', async () => {
    const day = '2026-11-21'
    await plan(day, staffWithUuid, '08:00', '21:00')
    const del = await call('POST', '/timesheet/actual/delete', { storeUuid: STORE, day, staffId: staffWithUuid, alsoPlan: false, reason: 'Удалить старый факт' })
    expect(del.status).toBe(200)
    const before = db.prepare(`SELECT COUNT(*) n FROM timesheet_fact_deletions WHERE store_uuid=? AND day=? AND employee_uuid=?`).get(STORE, day, empUuid) as { n: number }
    expect(before.n).toBe(1)
    const tsBefore = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    expect(tsBefore.body.reconciliation.some((x: any) => x.day === day && x.staffId === staffWithUuid)).toBe(false)
    const fact = await call('POST', '/timesheet/actual/override', manualPayload(day, staffWithUuid, 780))
    expect(fact.status).toBe(200)
    const after = db.prepare(`SELECT COUNT(*) n FROM timesheet_fact_deletions WHERE store_uuid=? AND day=? AND employee_uuid=?`).get(STORE, day, empUuid) as { n: number }
    expect(after.n).toBe(0)
    const tsAfter = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-11`)
    expect(tsAfter.body.actual.some((x: any) => x.day === day && x.employeeUuid === empUuid && x.sourceKind === 'manual_fact' && x.minutes === 780)).toBe(true)
    expect(tsAfter.body.reconciliation.some((x: any) => x.day === day && x.staffId === staffWithUuid && x.actualMinutes === 780)).toBe(true)
  })

})
