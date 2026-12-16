import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-agent-api-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')

const STORE = 'store-agent-1'
const now = Date.now()
db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Агент', 'addr', 'Europe/Kaliningrad')`).run()
db.prepare(`INSERT INTO evotor_stores(store_uuid, name, address, local_store_id, updated_at) VALUES(?,?,?,?,?)`).run(STORE, 'Агент', 'addr', 1, now)
const staffId = Number(db.prepare(`INSERT INTO staff_members(name, role, active, store_uuid, evotor_employee_uuid, position, evotor_role, source, created_at) VALUES('Иван','Бариста',1,?,?,?,?,?,?)`).run(STORE, 'emp-1', 'Бариста', 'CASHIER', 'evotor', now).lastInsertRowid)
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (method: string, path: string, body: unknown, headers: Record<string, string> = H) => {
  const r = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, body: (await r.json().catch(() => null)) as any }
}

describe('agent timesheet API', () => {
  it('issues token, reads timesheet, creates proposal without direct mutation, then admin approves', async () => {
    const tok = await call('POST', '/api/admin/agent/tokens', { name: 'Тест-агент', storeUuids: [STORE], scopes: ['timesheet:read','timesheet:propose','timesheet:proposals:read','stores:read'] })
    expect(tok.status).toBe(201)
    const token = tok.body.token as string
    const AH = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    expect((await call('GET', '/api/agent/v1/me', undefined, {})).status).toBe(401)
    const me = await call('GET', '/api/agent/v1/me', undefined, AH)
    expect(me.status).toBe(200)
    expect(me.body.stores[0].uuid).toBe(STORE)
    const ts = await call('GET', `/api/agent/v1/timesheet?storeUuid=${STORE}&month=2026-12`, undefined, AH)
    expect(ts.status).toBe(200)
    expect(ts.body.schemaVersion).toBe(1)

    const prop = await call('POST', '/api/agent/v1/timesheet/proposals', {
      storeUuid: STORE, month: '2026-12', title: 'Добавить смену',
      changes: [{ type: 'plan.cell.set', staffId, day: '2026-12-17', status: 'work', start: '09:00', end: '18:00' }],
    }, AH)
    expect(prop.status).toBe(201)
    expect(prop.body.status).toBe('pending')
    expect(prop.body.diff[0].after.start).toBe('09:00')

    const before = db.prepare(`SELECT COUNT(*) AS n FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day='2026-12-17'`).get(STORE, staffId) as any
    expect(before.n).toBe(0)

    const list = await call('GET', '/api/admin/timesheet/proposals?status=pending', undefined)
    expect(list.status).toBe(200)
    expect(list.body.proposals.some((p: any) => p.id === prop.body.proposalId)).toBe(true)

    const approve = await call('POST', `/api/admin/timesheet/proposals/${prop.body.proposalId}/approve`, {})
    expect(approve.status).toBe(200)
    expect(approve.body.proposal.status).toBe('approved')
    const after = db.prepare(`SELECT status, start_hm, end_hm FROM staff_schedule_days WHERE store_uuid=? AND staff_id=? AND day='2026-12-17'`).get(STORE, staffId) as any
    expect(after).toEqual({ status: 'work', start_hm: '09:00', end_hm: '18:00' })
  })
})
