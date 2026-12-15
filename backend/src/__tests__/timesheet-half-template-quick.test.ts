import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-timesheet-half-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.TIMESHEET_REOPEN_SECRET = ''

const { app } = await import('../app')
const { db } = await import('../db')
const { buildTimesheet } = await import('../modules/staff/timesheet')
const ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const STORE = '8f1c1a52-8888-4c4c-9c9c-000000000001'
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = ADMIN) => {
  const r = await app.request(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any }
}

const now = Date.now()
db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Точка', 'адрес', 'Europe/Moscow')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'Точка', 'адрес', 1, now)
const stmt = db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, evotor_employee_uuid, position, evotor_role, source, created_at) VALUES(?,?,1,?,?,?,?,?,?)`)
const staffA = Number(stmt.run('Анна', 'Бариста', STORE, 'emp-a', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
const staffB = Number(stmt.run('Борис', 'Бариста', STORE, 'emp-b', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
db.prepare(`INSERT INTO staff_pay_rates(store_uuid, staff_id, evotor_employee_uuid, hourly_rate_kop, effective_from, created_by, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)`).run(STORE, staffA, 'emp-a', 30000, '2026-01-01', 'test', now, now)
for (const id of [staffA, staffB]) db.prepare(`INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at) VALUES(?,?,?,?)`).run(id, STORE, id === staffA ? 'emp-a' : 'emp-b', now)
db.prepare(`INSERT INTO evotor_employees(employee_uuid, evotor_user_id, store_uuid, name, position, evotor_role, updated_at) VALUES('emp-a','ua',?, 'Анна', 'Бариста', 'CASHIER', ?)`).run(STORE, now)
db.prepare(`INSERT INTO evotor_employees(employee_uuid, evotor_user_id, store_uuid, name, position, evotor_role, updated_at) VALUES('emp-b','ub',?, 'Борис', 'Бариста', 'CASHIER', ?)`).run(STORE, now)

const workDay = '2026-12-10'
db.prepare(`INSERT INTO cash_shifts(store_uuid, session_id, session_number, device_uuid, opened_at, closed_at, opened_by_uuid, opened_by_name, closed_by_uuid, closed_by_name, status, source, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run(STORE, 'sess-dec10', '10', 'dev-1', Date.parse('2026-12-10T09:00:00+03:00'), Date.parse('2026-12-10T18:00:00+03:00'), 'emp-a', 'Анна', 'emp-a', 'Анна', 'CLOSED', 'backfill', now)

describe('half-month payroll, templates and quick fact replace', () => {
  it('quick replace actual worker and undo', async () => {
    const before = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    expect(before.rawActual.some((a) => a.day === workDay && a.employeeName === 'Анна')).toBe(true)
    const r = await call('POST', '/timesheet/actual/replace', {
      storeUuid: STORE, day: workDay, staffId: staffA, effectiveStaffId: staffB, mode: 'all_day', reason: 'Замена',
    })
    expect(r.status).toBe(200)
    const after = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    const recB = after.reconciliation.find((x) => x.day === workDay && x.staffId === staffB)
    expect(recB?.actual.some((a) => a.employeeName === 'Борис')).toBe(true)
    const m = await call('POST', '/timesheet/actual/match', { storeUuid: STORE, day: workDay })
    expect(m.status).toBe(200)
    const restored = buildTimesheet(db, { storeUuid: STORE, month: '2026-12' })
    const recA = restored.reconciliation.find((x) => x.day === workDay && x.staffId === staffA)
    expect(recA?.actual.some((a) => a.employeeName === 'Анна')).toBe(true)

    // structured reason: 'other' requires detail; detail is stored and audited
    const bad = await call('POST', '/timesheet/actual/replace', {
      storeUuid: STORE, day: workDay, staffId: staffA, effectiveStaffId: staffB, mode: 'all_day', reasonCode: 'other', reasonDetail: '',
    })
    expect(bad.status).toBe(400)
    const good = await call('POST', '/timesheet/actual/replace', {
      storeUuid: STORE, day: workDay, staffId: staffA, effectiveStaffId: staffB, mode: 'all_day', reasonCode: 'other', reasonDetail: 'Работал за коллегой',
    })
    expect(good.status).toBe(200)
    const row = db.prepare(`SELECT reason_code, reason_detail, reason FROM timesheet_actual_overrides WHERE store_uuid=? AND business_day=? AND status='active' ORDER BY id DESC LIMIT 1`).get(STORE, workDay) as any
    expect(row.reason_code).toBe('other')
    expect(row.reason_detail).toBe('Работал за коллегой')
    expect(row.reason).toContain('Работал за коллегой')
    await call('POST', '/timesheet/actual/match', { storeUuid: STORE, day: workDay })
  })

  it('template applies to all Evotor staff; preserves manual split and day override', async () => {
    const days = Array.from({ length: 7 }, (_, weekday) => ({ weekday, status: weekday < 6 ? 'work' : 'off', start: weekday < 6 ? null : null, end: weekday < 6 ? null : null }))
    const t = await call('POST', '/timesheet/templates', { storeUuid: STORE, name: 'Основной', isDefault: true, workdayStart: '09:00', workdayEnd: '18:00', autoApply: true, days })
    expect(t.status).toBe(200)
    const tplId = t.body.id as number
    // auto-apply to a new empty future month
    const future = await call('GET', `/timesheet?storeUuid=${STORE}&month=2027-02`)
    expect(future.status).toBe(200)
    expect(future.body.planned.length).toBe(0)
    expect(future.body.templateStatus.applied).toBe(true)
    expect(future.body.templateStatus.workingDays).toBe(6)
    // manual split in another month then template preserve manual
    const manualMonth = '2027-03'
    const prev = await call('POST', `/timesheet/templates/${tplId}/apply`, { storeUuid: STORE, month: manualMonth, mode: 'empty' })
    expect(prev.status).toBe(200)
    const manual = await call('PUT', '/timesheet', {
      storeUuid: STORE,
      updates: [
        { staffId: staffA, day: `${manualMonth}-02`, status: 'work', start: '09:00', end: '13:00' },
        { staffId: staffB, day: `${manualMonth}-02`, status: 'work', start: '13:00', end: '18:00' },
      ],
    })
    expect(manual.status).toBe(200)
    await call('POST', `/timesheet/templates/${tplId}/apply`, { storeUuid: STORE, month: manualMonth, mode: 'template' })
    const grid = await call('GET', `/timesheet?storeUuid=${STORE}&month=${manualMonth}`)
    const a = grid.body.planned.find((p: any) => p.staffId === staffA && p.day === `${manualMonth}-02`)
    const b = grid.body.planned.find((p: any) => p.staffId === staffB && p.day === `${manualMonth}-02`)
    expect(a.start).toBe('09:00'); expect(a.end).toBe('13:00')
    expect(b.start).toBe('13:00'); expect(b.end).toBe('18:00')
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staffA, day: `${manualMonth}-03`, status: 'work', start: '09:00', end: '18:00' }] })
    const day = await call('POST', '/timesheet/day-override', { storeUuid: STORE, month: manualMonth, day: `${manualMonth}-03`, mode: 'off', reason: 'праздник' })
    expect(day.status).toBe(200)
    const after = await call('GET', `/timesheet?storeUuid=${STORE}&month=${manualMonth}`)
    expect(after.body.planned.find((p: any) => p.staffId === staffA && p.day === `${manualMonth}-03`)?.status).toBe('off')
    expect(after.body.planned.some((p: any) => p.staffId === staffB && p.day === `${manualMonth}-03`)).toBe(false)
  })

  it('half postings, month rollup summary and double-payment guard', async () => {
    // plan both halves of December
    const days = Array.from({ length: 7 }, (_, weekday) => ({ weekday, status: 'work', start: '09:00', end: '18:00' }))
    const t = await call('POST', '/timesheet/templates', { storeUuid: STORE, name: 'Все дни', isDefault: true, days })
    const tplId = t.body.id
    await call('POST', `/timesheet/templates/${tplId}/apply`, { storeUuid: STORE, month: '2026-12', mode: 'all' })
    // close + post half 1
    const pre1 = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_1`)
    const c1 = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_1', acceptWarnings: pre1.body.warnings.map((w: any) => w.key) })
    expect(c1.status).toBe(200)
    const p1 = await call('POST', `/timesheet/periods/${c1.body.period.id}/post`, { format: 'xlsx' })
    expect(p1.status).toBe(200); expect(p1.body.posting.posting_kind).toBe('half_payment')
    // day 20 still editable, day 10 locked
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staffA, day: '2026-12-10', status: 'off' }] })).status).toBe(423)
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staffA, day: '2026-12-20', status: 'work', start: '09:00', end: '18:00' }] })).status).toBe(200)
    // direct month post after half1 must not double pay
    const pm = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=month`)
    const cmDirect = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'month', acceptWarnings: pm.body.warnings.map((w: any) => w.key) })
    expect(cmDirect.status).toBe(409)
    // close + post half 2
    const pre2 = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_2`)
    const c2 = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_2', acceptWarnings: pre2.body.warnings.map((w: any) => w.key) })
    expect(c2.status).toBe(200)
    const p2 = await call('POST', `/timesheet/periods/${c2.body.period.id}/post`, { format: 'xlsx' })
    expect(p2.status).toBe(200)
    // close month rollup + summary posting
    const roll = await call('POST', '/timesheet/periods/close-month', { storeUuid: STORE, month: '2026-12' })
    expect(roll.status).toBe(200); expect(roll.body.rollup).toBe(true)
    const ps = await call('POST', `/timesheet/periods/${roll.body.period.id}/post`, { format: 'xlsx' })
    expect(ps.status).toBe(200)
    expect(ps.body.posting.posting_kind).toBe('month_summary')
    expect(Number(ps.body.posting.payment_amount_kop)).toBe(0)
    // reopen half after month summary invalidates month
    const reo = await call('POST', `/timesheet/periods/${c1.body.period.id}/reopen`, { reason: 'Исправление после сверки', confirmation: 'ЗАКРЫТЬ' })
    expect(reo.status).toBe(200)
    const periods = await call('GET', `/timesheet/periods?storeUuid=${STORE}&year=2026`)
    const monthRow = periods.body.periods.find((p: any) => p.periodKey === '2026-12')
    expect(monthRow.status).toBe('reopened')
  })

  it('delete plan is free while open and requires reason for closed/posted days', async () => {
    const openMonth = '2027-05'
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staffA, day: `${openMonth}-01`, status: 'work', start: '09:00', end: '18:00' }] })
    const delOpen = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: openMonth, scope: 'cell', staffId: staffA, day: `${openMonth}-01` })
    expect(delOpen.status).toBe(200); expect(delOpen.body.deleted).toBe(1)
    const afterOpen = await call('GET', `/timesheet?storeUuid=${STORE}&month=${openMonth}`)
    expect(afterOpen.body.planned.some((p: any) => p.day === `${openMonth}-01`)).toBe(false)

    const closedMonth = '2027-06'
    await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staffA, day: `${closedMonth}-10`, status: 'work', start: '09:00', end: '18:00' }] })
    const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=${closedMonth}&kind=half_1`)
    const closed = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: closedMonth, kind: 'half_1', acceptWarnings: pre.body.warnings.map((w: any) => w.key) })
    expect(closed.status).toBe(200)
    const noReason = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: closedMonth, scope: 'cell', staffId: staffA, day: `${closedMonth}-10` })
    expect(noReason.status).toBe(400); expect(noReason.body.error).toContain('deletion_requires_reason')
    const withReason = await call('POST', '/timesheet/plan/delete', { storeUuid: STORE, month: closedMonth, scope: 'cell', staffId: staffA, day: `${closedMonth}-10`, reason: 'Ошибочно поставили смену, согласовано' })
    expect(withReason.status).toBe(200); expect(withReason.body.deleted).toBe(1)
    const audit = await call('GET', `/timesheet/audit?storeUuid=${STORE}&limit=50`)
    expect(audit.body.audit.some((a: any) => a.action === 'schedule.delete_locked' && String(a.reason || '').includes('Ошибочно'))).toBe(true)
  })
})
