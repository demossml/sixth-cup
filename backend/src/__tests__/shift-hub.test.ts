import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-shift-hub-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'
const { app } = await import('../app')
const { db } = await import('../db')
const { localTimeParts } = await import('../modules/staff/service')

const STORE = '8f1c1a52-7777-4c4c-9c9c-000000000001'
const PROXY = { Authorization: 'Bearer proxy-secret', 'X-Evotor-Store-Uuid': STORE, 'X-Evotor-Device-UUID': 'device-1', 'X-Evotor-User-Id': 'user-a' }
const JSONH = { ...PROXY, 'content-type': 'application/json' }

function seed() {
  const now = Date.now()
  const tz = 'Europe/Moscow'
  const parts = localTimeParts(new Date(now), tz)
  const hour = Math.max(0, Number(parts.hm.slice(0, 2)) - 1)
  db.prepare(`INSERT INTO stores(id, name, address, timezone) VALUES(1, 'Точка', 'адрес', ?)`).run(tz)
  db.prepare(`INSERT INTO evotor_stores(store_uuid, name, local_store_id, updated_at) VALUES(?,?,?,?)`).run(STORE, 'Точка', 1, now)
  db.prepare(`INSERT INTO staff_members(id, store_id, store_uuid, name, role, active, created_at, evotor_employee_uuid, source) VALUES(1,1,?,?,?,1,?,?,?)`).run(STORE, 'Анна', 'Бариста', now, 'emp-a', 'evotor')
  db.prepare(`INSERT INTO evotor_employees(employee_uuid, name, role, store_uuid, raw_json, updated_at, evotor_user_id) VALUES(?,?,?,?,?,?,?)`).run('emp-a', 'Анна', 'Бариста', STORE, '{}', now, 'user-a')
  db.prepare(`INSERT INTO cash_shifts(store_uuid, session_id, session_number, device_uuid, opened_at, opened_by_uuid, opened_by_name, status, source, updated_at, opening_float_kop) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(STORE, 'sess-open', '123', 'device-1', now - 2 * 3600_000, 'emp-a', 'Анна', 'OPEN', 'poll', now, 100000)
  const insOp = db.prepare(`INSERT INTO cash_operations(store_uuid, doc_id, session_id, session_number, type, occurred_at, local_day, local_hour, employee_uuid, employee_name_snapshot, total_kop, cash_kop, card_kop, other_kop, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  insOp.run(STORE, 'doc-sell', 'sess-open', '123', 'SELL', now - 3600_000, parts.day, hour, 'emp-a', 'Анна', 50000, 20000, 30000, 0, now, now)
  insOp.run(STORE, 'doc-in', 'sess-open', '123', 'CASH_INCOME', now - 1800_000, parts.day, hour, 'emp-a', 'Анна', 10000, 10000, 0, 0, now, now)
  insOp.run(STORE, 'doc-old', 'sess-old', '99', 'SELL', now - 5 * 3600_000, parts.day, hour, 'emp-a', 'Анна', 99999, 99999, 0, 0, now, now)
  db.prepare(`INSERT INTO staff_breaks(staff_id, day, status, updated_at) VALUES(1, ?, 'none', ?)`).run(parts.day, now)
}

describe('shift hub backend', () => {
  it('summary uses current open shift, not midnight, and excludes old session', async () => {
    seed()
    const res = await app.request('/api/devices/shift/summary?sessionNumber=123', { headers: PROXY })
    expect(res.status).toBe(200)
    const j = (await res.json()) as any
    expect(j.sessionFound).toBe(true)
    expect(j.shift.sessionNumber).toBe('123')
    expect(j.receipts).toBe(1)
    expect(j.revenueRub).toBe(500)
    expect(j.cashKopecks).toBe(20000)
    expect(j.cardKopecks).toBe(30000)
    expect(j.cashInKopecks).toBe(10000)
    expect(j.cashBalanceKopecks).toBe(130000)
    const missing = await app.request('/api/devices/shift/summary?sessionNumber=999', { headers: PROXY })
    expect(((await missing.json()) as any).sessionFound).toBe(false)
  })

  it('team marks only current session workers on_shift', async () => {
    const res = await app.request('/api/devices/shift/team?sessionNumber=123', { headers: PROXY })
    const j = (await res.json()) as any
    expect(j.shiftOpen).toBe(true)
    expect(j.people.some((p: any) => p.name === 'Анна' && p.status === 'on_shift')).toBe(true)
  })

  it('breaks generate recommendation, enforce start/end lifecycle', async () => {
    const rec = await app.request('/api/devices/breaks/recommendation', { headers: PROXY })
    const rj = (await rec.json()) as any
    expect(rj.staffLinked).toBe(true)
    expect(rj.recommendation?.from).toMatch(/^\d{2}:\d{2}$/)
    const st = await app.request('/api/devices/shift/breaks/start', { method: 'POST', headers: JSONH, body: '{}' })
    expect(st.status).toBe(200)
    expect(((await st.json()) as any).status).toBe('active')
    const again = await app.request('/api/devices/shift/breaks/start', { method: 'POST', headers: JSONH, body: '{}' })
    expect(again.status).toBe(409)
    const end = await app.request('/api/devices/shift/breaks/end', { method: 'POST', headers: JSONH, body: '{}' })
    expect(end.status).toBe(200)
    expect(((await end.json()) as any).status).toBe('done')
    const end2 = await app.request('/api/devices/shift/breaks/end', { method: 'POST', headers: JSONH, body: '{}' })
    expect(end2.status).toBe(409)
  })

  it('ops-log stores and deduplicates client operations', async () => {
    const body = JSON.stringify({ type: 'collection', sumKopecks: 50000, comment: 'Инкассация', sessionNumber: '123', clientId: 'c1' })
    const r1 = await app.request('/api/devices/shift/ops-log', { method: 'POST', headers: JSONH, body })
    expect(r1.status).toBe(200)
    const j1 = (await r1.json()) as any
    expect(j1.ok).toBe(true)
    expect(j1.duplicated).toBe(false)
    const r2 = await app.request('/api/devices/shift/ops-log', { method: 'POST', headers: JSONH, body })
    const j2 = (await r2.json()) as any
    expect(j2.duplicated).toBe(true)
    expect(j2.id).toBe(j1.id)
    const bad = await app.request('/api/devices/shift/ops-log', { method: 'POST', headers: JSONH, body: JSON.stringify({ type: 'in', sumKopecks: 0 }) })
    expect(bad.status).toBe(400)
  })
})
