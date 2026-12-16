import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-ts-fixes-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.TIMESHEET_REOPEN_SECRET = ''

const { app } = await import('../app')
const { db } = await import('../db')
const { buildTimesheet } = await import('../modules/staff/timesheet')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const STORE = '8f1c1a52-aaaa-4c4c-9c9c-000000000001'
const STORE2 = '8f1c1a52-aaaa-4c4c-9c9c-000000000002'
const DAY = '2026-12-10'
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api/admin${path}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) as any }
}

describe('timesheet calendar regression fixes', () => {
  it('keeps one manual replacement, scopes all_day to selected worker, isolates delete by store, updates closed snapshot', async () => {
    const now = Date.now()
    db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'T1', 'a', 'Europe/Moscow')`).run()
    db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(2, 'T2', 'a', 'Europe/Moscow')`).run()
    db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'T1', 'a', 1, now)
    db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE2, 'T2', 'a', 2, now)
    const ins = db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, evotor_employee_uuid, position, evotor_role, source, created_at) VALUES(?,?,1,?,?,?,?,?,?)`)
    const A = Number(ins.run('Анна', 'Бариста', STORE, 'emp-a', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
    const B = Number(ins.run('Борис', 'Бариста', STORE, 'emp-b', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
    const C = Number(ins.run('Виктор', 'Бариста', STORE, 'emp-c', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
    for (const [id, uuid] of [[A, 'emp-a'], [B, 'emp-b'], [C, 'emp-c']] as const) db.prepare(`INSERT INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(id, STORE, uuid, now)
    db.prepare(`INSERT INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(A, STORE2, 'emp-a', now)

    async function addShift(staffId: number, day: string) {
      const r = await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId, day, status: 'work', start: '09:00', end: '18:00' }] })
      expect(r.status).toBe(200)
    }
    // raw shift A on DAY, raw B on DAY2
    const DAY2 = '2026-12-11'
    const insShift = db.prepare(`INSERT INTO cash_shifts(store_uuid, session_id, session_number, device_uuid, opened_at, closed_at, opened_by_uuid, opened_by_name, closed_by_uuid, closed_by_name, status, source, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    insShift.run(STORE, 's-a', '1', 'dev', Date.parse('2026-12-10T09:00:00+03:00'), Date.parse('2026-12-10T18:00:00+03:00'), 'emp-a', 'Анна', 'emp-a', 'Анна', 'CLOSED', 'backfill', now)
    insShift.run(STORE, 's-b', '2', 'dev', Date.parse('2026-12-11T09:00:00+03:00'), Date.parse('2026-12-11T13:00:00+03:00'), 'emp-b', 'Борис', 'emp-b', 'Борис', 'CLOSED', 'backfill', now)
    insShift.run(STORE, 's-a2', '3', 'dev', Date.parse('2026-12-11T14:00:00+03:00'), Date.parse('2026-12-11T18:00:00+03:00'), 'emp-a', 'Анна', 'emp-a', 'Анна', 'CLOSED', 'backfill', now)

    // 1. manual A -> B -> C should leave only C active
    const manualDay = '2026-12-12'
    await addShift(A, manualDay)
    await call('POST', '/timesheet/actual/replace', { storeUuid: STORE, day: manualDay, staffId: A, effectiveStaffId: B, mode: 'all_day', reasonCode: 'employee_replacement' })
    await call('POST', '/timesheet/actual/replace', { storeUuid: STORE, day: manualDay, staffId: A, effectiveStaffId: C, mode: 'all_day', reasonCode: 'other', reasonDetail: 'again' })
    const activeManual = db.prepare(`SELECT effective_employee_name AS n FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND status='active'`).all(STORE, manualDay) as Array<{ n: string }>
    expect(activeManual).toHaveLength(1)
    expect(activeManual[0].n).toBe('Виктор')
    const tsManual = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    expect(tsManual.actual.filter((a: any) => a.day === manualDay).map((a: any) => a.employeeName)).toEqual(['Виктор'])

    // 2. raw A->B: A replacement should have no negative overrideMinutes
    await addShift(A, DAY)
    await call('POST', '/timesheet/actual/replace', { storeUuid: STORE, day: DAY, staffId: A, effectiveStaffId: B, mode: 'all_day', reasonCode: 'worked_under_other_login' })
    const tsRaw = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    const recA = tsRaw.reconciliation.find((r: any) => r.staffId === A && r.day === DAY)
    const recB = tsRaw.reconciliation.find((r: any) => r.staffId === B && r.day === DAY)
    expect(recA?.overrideMinutes).toBe(0)
    expect(recB?.actual.map((a: any) => a.employeeName)).toContain('Борис')

    // 3. all_day on day with A+B sessions selected A must not replace B session
    await addShift(A, DAY2); await addShift(B, DAY2)
    await call('POST', '/timesheet/actual/replace', { storeUuid: STORE, day: DAY2, staffId: A, effectiveStaffId: C, mode: 'all_day', reasonCode: 'employee_replacement' })
    const activeDay2 = db.prepare(`SELECT source_ref, effective_employee_uuid FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND status='active' ORDER BY source_ref`).all(STORE, DAY2) as Array<{ source_ref: string; effective_employee_uuid: string }>
    expect(activeDay2).toEqual([{ source_ref: 's-a2', effective_employee_uuid: 'emp-c' }])
    const tsDay2 = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    expect(tsDay2.actual.filter((a: any) => a.day === DAY2).map((a: any) => a.employeeName).sort()).toEqual(['Борис', 'Виктор'])

    // 4. cross-store delete does not delete STORE1 row
    const crossDay = '2026-12-13'
    await addShift(A, crossDay)
    const cross = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE2, month: '2026-12', scope: 'cell', staffId: A, day: crossDay })
    expect(cross.status).toBe(200)
    expect(cross.body.deleted).toBe(0)
    expect(buildTimesheet(db, { storeUuid: STORE, month: '2026-12' }).planned.some((p: any) => p.staffId === A && p.day === crossDay)).toBe(true)

    // no Evotor token: month reset must not delete plan before history job is possible
    const noTokenReset = await call('POST', '/timesheet/month/reset', { storeUuid: STORE, month: '2026-12' })
    expect(noTokenReset.status).toBe(503)
    expect(buildTimesheet(db, { storeUuid: STORE, month: '2026-12' }).planned.some((p: any) => p.staffId === A && p.day === crossDay)).toBe(true)

    // 5. delete with includeOverrides reverts override and removes plan
    const delDay = '2026-12-14'
    await addShift(A, delDay)
    await call('POST', '/timesheet/actual/replace', { storeUuid: STORE, day: delDay, staffId: A, effectiveStaffId: B, mode: 'all_day', reasonCode: 'employee_replacement' })
    const del = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: '2026-12', scope: 'cell', staffId: A, day: delDay, includeOverrides: true })
    expect(del.status).toBe(200)
    expect(db.prepare(`SELECT COUNT(*) AS n FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND status='active'`).get(STORE, delDay)).toEqual({ n: 0 })

    // 6. closed period delete with reason updates snapshot planned rows
    const closedDay = '2027-01-10'
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: A, day: closedDay, status: 'work', start: '09:00', end: '18:00' }] })
    expect((await call('PUT', `/staff/${A}/pay-rate`, { storeUuid: STORE, hourlyRateKop: 30000, effectiveFrom: '2027-01-01', confirm: true, reason: 'test rate' })).status).toBe(200)
    const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2027-01&kind=half_1`)
    const closed = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2027-01', kind: 'half_1', acceptWarnings: (pre.body.warnings || []).map((w: any) => w.key) })
    expect(closed.status).toBe(200)
    const noReason = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: '2027-01', scope: 'cell', staffId: A, day: closedDay })
    expect(noReason.status).toBe(400)
    const withReason = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: '2027-01', scope: 'cell', staffId: A, day: closedDay, reason: 'ошибочно заполнено' })
    expect(withReason.status).toBe(200)
    const period = db.prepare(`SELECT current_snapshot_id FROM timesheet_periods WHERE id=?`).get(closed.body.period.id) as { current_snapshot_id: number }
    const snap = db.prepare(`SELECT payload_json FROM timesheet_period_snapshots WHERE id=?`).get(period.current_snapshot_id) as { payload_json: string }
    const payload = JSON.parse(snap.payload_json)
    expect(payload.timesheet.planned.some((p: any) => p.day === closedDay && p.staffId === A)).toBe(false)

    // 7. cash_shift override without sourceRef is rejected
    const badRef = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day: DAY, sourceKind: 'cash_shift', sourceRef: null, effectiveStaffId: B, reasonCode: 'employee_replacement' })
    expect(badRef.status).toBe(400)

    // posted month cannot be reset
    db.prepare(`INSERT INTO timesheet_periods(store_uuid, period_key, kind, period_start, period_end, status, revision, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(store_uuid, period_key) DO UPDATE SET status='posted'`).run(STORE, '2026-12', 'month', '2026-12-01', '2026-12-31', 'posted', 1, now, now)
    const postedReset = await call('POST', '/timesheet/month/reset', { storeUuid: STORE, month: '2026-12' })
    expect(postedReset.status).toBe(409)
  })
})
