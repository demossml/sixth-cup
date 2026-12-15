import { describe, expect, it } from 'vitest'
import { app } from '../app'
import { config } from '../config'
import { db } from '../db'

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const call = async (m: string, p: string, body?: unknown) => {
  const r = await app.request(`/api/admin${p}`, {
    method: m,
    headers: H,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }
}

describe('admin staff: Evotor employees only', () => {
  it('manual staff creation is disabled (410)', async () => {
    expect((await call('POST', '/staff', { name: 'Иван', role: 'Бариста' })).status).toBe(410)
  })

  it('synced Evotor employee is listed with position/role/stores and is read-only', async () => {
    const now = Date.now()
    db.prepare(`INSERT INTO staff_members(store_id,store_uuid,name,role,position,evotor_role,active,created_at,evotor_employee_uuid,source)
      VALUES(NULL,?,?,?,?,?,1,?,?, 'evotor')`).run('store-1', 'Иван Петров', 'Бариста', 'Бариста', 'CASHIER', now, 'emp-admin-test')
    db.prepare(`INSERT INTO staff_store_links(staff_id,store_uuid,evotor_employee_uuid,created_at)
      SELECT id, 'store-1', 'emp-admin-test', ? FROM staff_members WHERE evotor_employee_uuid='emp-admin-test'`).run(now)
    const list = await call('GET', '/staff')
    expect(list.status).toBe(200)
    const row = list.json.staff.find((s: any) => s.evotorEmployeeUuid === 'emp-admin-test')
    expect(row).toBeTruthy()
    expect(row.position).toBe('Бариста')
    expect(row.evotorRole).toBe('CASHIER')
    expect(row.stores).toContain('store-1')
    expect((await call('PATCH', `/staff/${row.id}`, { name: 'Другое' })).status).toBe(410)
    expect((await call('DELETE', `/staff/${row.id}`)).status).toBe(410)
    expect((await call('PUT', `/staff/${row.id}/device`, { deviceUuid: 'device-test-uuid' })).status).toBe(200)
  })
})
