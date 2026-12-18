import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'

const dir = mkdtempSync(join(tmpdir(), 'sc-timesheet-periods-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.ADMIN_MARKETER_TOKEN = 'mgr-token'
process.env.ADMIN_ACCOUNTANT_TOKEN = 'acc-token'
process.env.ADMIN_VIEWER_TOKEN = 'view-token'
process.env.NODE_ENV = 'development'
process.env.TIMESHEET_REOPEN_SECRET = ''

const { app } = await import('../app')
const { db } = await import('../db')
const ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const MGR = { 'X-Admin-Token': 'mgr-token', 'content-type': 'application/json' }
const ACC = { 'X-Admin-Token': 'acc-token', 'content-type': 'application/json' }
const STORE = '8f1c1a52-6666-4c4c-9c9c-000000000001'
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = ADMIN) => {
  const r = await app.request(`/api/admin${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any, res: r }
}

describe('timesheet periods lifecycle and permissions', () => {
  it('seeds Evotor employee and plan; close requires warning confirmation; lock blocks edits', async () => {
    const now = Date.now()
    db.prepare(`INSERT INTO stores(id,name,address,timezone) VALUES(1,'Точка','адрес','Europe/Moscow')`).run()
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`).run(STORE, 'Точка', 1, now)
    db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,position,evotor_role,active,created_at,evotor_employee_uuid,source)
      VALUES(1,?,?,?,?,?,1,?,?, 'evotor')`).run(STORE, 'Анна', 'Бариста', 'Бариста', 'CASHIER', now, 'emp-period-1')
    const staffId = Number((db.prepare(`SELECT id FROM staff_members WHERE evotor_employee_uuid='emp-period-1'`).get() as { id: number }).id)
    db.prepare(`INSERT INTO staff_store_links(staff_id,store_uuid,evotor_employee_uuid,created_at) VALUES(?,?,?,?)`).run(staffId, STORE, 'emp-period-1', now)
    const put = await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId, day: '2026-12-01', status: 'work', start: '09:00', end: '18:00' }] })
    expect(put.status).toBe(200)
    expect((await call('PUT', '/staff/' + staffId + '/pay-rate', { storeUuid: STORE, hourlyRateKop: 20000, effectiveFrom: '2026-12-01', confirm: true, reason: 'test rate' })).status).toBe(200)

    const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_1`)
    expect(pre.status).toBe(200)
    expect(pre.body.warnings.some((w: any) => w.code === 'match_absent')).toBe(true)

    const badClose = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_1' })
    expect(badClose.status).toBe(409)
    expect(String(badClose.body.error ?? '')).toContain('warnings_require_confirmation')

    const close = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_1', acceptWarnings: pre.body.warnings.map((w: any) => w.key) })
    expect(close.status).toBe(200)
    expect(close.body.period.status).toBe('closed')
    expect(close.body.snapshot.hash).toMatch(/^[0-9a-f]{64}$/)

    const locked = await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId, day: '2026-12-02', status: 'work', start: '09:00', end: '18:00' }] })
    expect(locked.status).toBe(423)
    const free = await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId, day: '2026-12-20', status: 'work', start: '09:00', end: '18:00' }] })
    expect(free.status).toBe(200)
  })

  it('accountant/viewer can read but not write; manager can close but cannot reopen posted', async () => {
    const g = await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`, undefined, ACC)
    expect(g.status).toBe(200)
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [] }, ACC)).status).toBe(403)
    expect((await call('GET', `/timesheet?storeUuid=${STORE}&month=2026-12`, undefined, { 'X-Admin-Token': 'view-token' })).status).toBe(200)
    const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=half_1`)
    const periodId = pre.body.period.id as number
    const closed = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_1', acceptWarnings: pre.body.warnings.map((w: any) => w.key) }, MGR)
    expect([200, 409]).toContain(closed.status)
    const listed = await call('GET', `/timesheet/periods?storeUuid=${STORE}&year=2026`)
    const p = listed.body.periods.find((x: any) => x.id === periodId)
    expect(p).toBeTruthy()
    if (p.status !== 'closed') {
      const c2 = await call('POST', '/timesheet/periods/close', { storeUuid: STORE, month: '2026-12', kind: 'half_1', acceptWarnings: pre.body.warnings.map((w: any) => w.key) })
      expect(c2.status).toBe(200)
    }
    const post = await call('POST', `/timesheet/periods/${periodId}/post`, { format: 'xlsx' })
    expect(post.status).toBe(200)
    expect(post.body.posting.status).toBe('posted')
    const exp = await app.request(`/api/admin/timesheet/periods/${periodId}/export?format=xlsx`, { headers: ADMIN })
    expect(exp.status).toBe(200)
    expect(exp.headers.get('content-type')).toContain('spreadsheetml')
    const wb = XLSX.read(Buffer.from(await exp.arrayBuffer()), { type: 'buffer' })
    expect(wb.SheetNames).toContain('Табель')
    expect(wb.SheetNames).toContain('Зарплата')
    expect(wb.SheetNames).toContain('История')
    const mgrReopen = await call('POST', `/timesheet/periods/${periodId}/reopen`, { reason: 'Need correction after payout', confirmation: 'ЗАКРЫТЬ' }, MGR)
    expect(mgrReopen.status).toBe(403)
    const ownerReopen = await call('POST', `/timesheet/periods/${periodId}/reopen`, { reason: 'Need correction after payout', confirmation: 'ЗАКРЫТЬ' })
    expect(ownerReopen.status).toBe(200)
    expect(ownerReopen.body.period.status).toBe('reopened')
    expect(ownerReopen.body.revision).toBeGreaterThan(1)
    const history = await call('GET', `/timesheet/periods/${periodId}/history`)
    expect(history.body.postings.some((x: any) => x.status === 'reversed')).toBe(true)
    expect(history.body.audit.some((x: any) => x.action === 'period.reopen_posted')).toBe(true)
  })
  it('reopen month cascades to halves and accepts ОТКРЫТЬ confirmation', async () => {
    const staff = db.prepare(`SELECT id FROM staff_members WHERE evotor_employee_uuid='emp-period-1'`).get() as { id: number }
    const month = '2027-08'
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staff.id, day: `${month}-01`, status: 'work', start: '09:00', end: '18:00' }] })).status).toBe(200)
    const close = async (kind: 'half_1' | 'half_2' | 'month') => {
      const pre = await call('GET', `/timesheet/periods/preflight?storeUuid=${STORE}&month=${month}&kind=${kind}`)
      return call('POST', '/timesheet/periods/close', { storeUuid: STORE, month, kind, acceptWarnings: pre.body.warnings.map((w: any) => w.key) })
    }
    expect((await close('half_1')).status).toBe(200)
    expect((await close('half_2')).status).toBe(200)
    const roll = await call('POST', '/timesheet/periods/close-month', { storeUuid: STORE, month })
    expect(roll.status).toBe(200)
    const monthId = roll.body.period.id as number
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staff.id, day: `${month}-10`, status: 'work', start: '09:00', end: '18:00' }] })).status).toBe(423)
    const bad = await call('POST', `/timesheet/periods/${monthId}/reopen`, { reason: 'Исправление после проверки табеля', confirmation: 'НЕВЕРНО' })
    expect(bad.status).toBe(400)
    const reopened = await call('POST', `/timesheet/periods/${monthId}/reopen`, { reason: 'Исправление после проверки табеля', confirmation: 'ОТКРЫТЬ' })
    expect(reopened.status).toBe(200)
    expect(reopened.body.period.status).toBe('reopened')
    const listed = await call('GET', `/timesheet/periods?storeUuid=${STORE}&year=2027`)
    for (const key of [`${month}-1`, `${month}-2`, month]) {
      expect(listed.body.periods.find((p: any) => p.periodKey === key)?.status).toBe('reopened')
    }
    expect((await call('PUT', '/timesheet', { storeUuid: STORE, updates: [{ staffId: staff.id, day: `${month}-10`, status: 'work', start: '09:00', end: '18:00' }] })).status).toBe(200)
    const manualFact = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day: `${month}-10`, sourceKind: 'manual_fact', sourceRef: null, effectiveStaffId: staff.id, minutesOverride: 300, reason: 'Фактическое время в табеле', reasonCode: 'other', reasonDetail: 'Фактическое время в табеле', payrollInclude: true })
    expect(manualFact.status).toBe(200)
    const tsAfter = await call('GET', `/timesheet?storeUuid=${STORE}&month=${month}`)
    expect(tsAfter.body.actual.some((a: any) => a.day === `${month}-10` && a.sourceKind === 'manual_fact' && a.minutes === 300)).toBe(true)
    // Старое состояние: месяц reopened, половины остались closed — ручной факт всё равно доступен.
    db.prepare(`UPDATE timesheet_periods SET status='reopened' WHERE store_uuid=? AND period_key=?`).run(STORE, month)
    db.prepare(`UPDATE timesheet_periods SET status='closed' WHERE store_uuid=? AND period_key IN (?,?)`).run(STORE, `${month}-1`, `${month}-2`)
    const stale = await call('GET', `/timesheet?storeUuid=${STORE}&month=${month}`)
    expect(stale.body.periods.half_1.locked).toBe(false)
    expect(stale.body.periods.half_2.locked).toBe(false)
    const manualFactStale = await call('POST', '/timesheet/actual/override', { storeUuid: STORE, day: `${month}-10`, sourceKind: 'manual_fact', effectiveStaffId: staff.id, minutesOverride: 420, reason: 'Ручной факт при stale halves' })
    expect(manualFactStale.status).toBe(200)
    const history = await call('GET', `/timesheet/audit?storeUuid=${STORE}&limit=100`)
    expect(history.body.audit.some((a: any) => a.action === 'period.reopen_cascade')).toBe(true)
  })

})
