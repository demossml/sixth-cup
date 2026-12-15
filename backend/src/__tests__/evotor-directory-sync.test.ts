import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-evotor-dir-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { syncEvotorDirectory } = await import('../integrations/evotor/directorySync')

const ADMIN = { 'X-Admin-Token': 'test-admin' }
const STORE = '8f1c1a52-1111-4c4c-9c9c-000000000011'
const DEVICE = '8f1c1a52-2222-4c4c-9c9c-000000000022'
const STORE2 = '8f1c1a52-3333-4c4c-9c9c-000000000033'
const PROXY = { Authorization: 'Bearer proxy-secret', 'X-Evotor-Store-Uuid': STORE, 'X-Evotor-Device-UUID': DEVICE }

describe('Evotor directory sync and identity', () => {
  it('syncs stores, devices and employees from token data into local mirror', async () => {
    const client = {
      getStores: async () => ({
        items: [
          { uuid: STORE, name: 'Кофейня Багратиона', address: 'ул. Багратиона, 1', code: 'B1' },
          { uuid: STORE2, name: 'Кофейня Центр', address: 'ул. Центральная, 2', code: 'B2' },
        ],
      }),
      getDevices: async () => ({
        items: [{
          id: DEVICE, store_id: STORE, name: 'Касса №1', user_id: 'evotor-user-1',
          device_model: 'POWER', serial_number: 'SN-1', timezone_offset: 10_800_000,
          location: { lat: 54.7, lng: 20.5 },
        }],
      }),
      getEmployees: async () => ({
        items: [{
          id: 'emp-1', last_name: 'Иванова', name: 'Анна', position: 'Кассир', role: 'CASHIER',
          phone: '79990000000', user_id: 'evotor-user-1', stores: [STORE, STORE2],
        }],
      }),
    }

    const result = await syncEvotorDirectory(db, {
      tokens: ['test-token'],
      autoShowcase: false,
      clientFactory: () => client as never,
    })

    expect(result.ok).toBe(true)
    expect(result.stores).toBe(2)
    expect(result.devices).toBe(1)
    expect(result.employees).toBe(1)

    const store = db.prepare('SELECT store_uuid, name, address, code FROM evotor_stores WHERE store_uuid=?').get(STORE) as Record<string, unknown>
    expect(store).toMatchObject({ store_uuid: STORE, name: 'Кофейня Багратиона', address: 'ул. Багратиона, 1', code: 'B1' })

    const device = db.prepare('SELECT store_uuid, name, evotor_user_id, device_model FROM evotor_devices WHERE device_uuid=?').get(DEVICE) as Record<string, unknown>
    expect(device).toMatchObject({ store_uuid: STORE, name: 'Касса №1', evotor_user_id: 'evotor-user-1', device_model: 'POWER' })

    const employee = db.prepare('SELECT name, role, position, evotor_role, store_uuid, evotor_employee_uuid FROM staff_members WHERE evotor_employee_uuid=?').get('emp-1') as Record<string, unknown>
    expect(employee).toMatchObject({ name: 'Иванова Анна', role: 'Кассир', position: 'Кассир', evotor_role: 'CASHIER', store_uuid: STORE, evotor_employee_uuid: 'emp-1' })
    const links = db.prepare('SELECT store_uuid FROM staff_store_links WHERE evotor_employee_uuid=? ORDER BY store_uuid').all('emp-1') as Array<{ store_uuid: string }>
    expect(links.map((x) => x.store_uuid).sort()).toEqual([STORE, STORE2].sort())

    const adminDevices = await app.request('/api/admin/evotor/devices', { headers: ADMIN })
    expect(adminDevices.status).toBe(200)
    const body = (await adminDevices.json()) as { devices: { deviceUuid: string; storeName: string }[] }
    expect(body.devices.find((d) => d.deviceUuid === DEVICE)?.storeName).toBe('Кофейня Багратиона')
  })

  it('resolves employee from Evotor user_id and does not fallback to first staff', async () => {
    const linked = await app.request(`/api/devices/timesheet?month=2026-12`, {
      headers: { ...PROXY, 'X-Evotor-User-Id': 'evotor-user-1' },
    })
    expect(linked.status).toBe(200)
    expect((await linked.json()) as any).toMatchObject({ staffLinked: true, employeeName: 'Иванова Анна' })

    const unlinked = await app.request(`/api/devices/timesheet?month=2026-12`, {
      headers: { ...PROXY, 'X-Evotor-User-Id': 'someone-else' },
    })
    expect(unlinked.status).toBe(200)
    expect((await unlinked.json()) as any).toMatchObject({ staffLinked: false, days: [] })

    const wishes = await app.request(`/api/devices/timesheet/wishes?month=2026-12`, {
      headers: { ...PROXY, 'X-Evotor-User-Id': 'someone-else' },
    })
    expect(wishes.status).toBe(200)
    expect((await wishes.json()) as any).toMatchObject({ status: 'no_staff', editable: false })
  })

  it('updates renamed employee in open month and keeps old name in closed month snapshot', async () => {
    const mkClient = (lastName: string, name: string) => ({
      getStores: async () => ({ items: [{ uuid: STORE, name: 'Кофейня Багратиона', address: 'ул. Багратиона, 1' }] }),
      getDevices: async () => ({ items: [] }),
      getEmployees: async () => ({ items: [{ id: 'emp-1', lastName, name, position: 'Кассир', role: 'CASHIER', stores: [STORE] }] }),
    })
    const sync = (lastName: string, name: string) => syncEvotorDirectory(db, {
      tokens: ['test-token'], autoShowcase: false, clientFactory: () => mkClient(lastName, name) as never,
    })
    const H = { ...ADMIN, 'content-type': 'application/json' }
    await sync('Петрова', 'Анна')
    const open = await app.request(`/api/admin/timesheet?storeUuid=${STORE}&month=2026-12`, { headers: ADMIN })
    expect(open.status).toBe(200)
    const openBody = (await open.json()) as any
    expect(openBody.employees.find((e: any) => e.evotorEmployeeUuid === 'emp-1')?.name).toBe('Петрова Анна')

    const pre = await app.request(`/api/admin/timesheet/periods/preflight?storeUuid=${STORE}&month=2026-12&kind=month`, { headers: ADMIN })
    const preBody = (await pre.json()) as any
    const closed = await app.request('/api/admin/timesheet/periods/close', {
      method: 'POST', headers: H,
      body: JSON.stringify({ storeUuid: STORE, month: '2026-12', kind: 'month', acceptWarnings: (preBody.warnings ?? []).map((w: any) => w.key) }),
    })
    expect(closed.status).toBe(200)

    await sync('Сидорова', 'Анна')
    const closedView = await app.request(`/api/admin/timesheet?storeUuid=${STORE}&month=2026-12`, { headers: ADMIN })
    const closedBody = (await closedView.json()) as any
    expect(closedBody.employees.find((e: any) => e.evotorEmployeeUuid === 'emp-1')?.name).toBe('Петрова Анна')

    const nextOpen = await app.request(`/api/admin/timesheet?storeUuid=${STORE}&month=2027-01`, { headers: ADMIN })
    const nextBody = (await nextOpen.json()) as any
    expect(nextBody.employees.find((e: any) => e.evotorEmployeeUuid === 'emp-1')?.name).toBe('Сидорова Анна')
  })

  it('allows Evotor-proxied device request without X-Device-Token or pre-registration row', async () => {
    const res = await app.request('/api/devices/shift/summary', {
      headers: { ...PROXY, 'X-Evotor-Device-UUID': 'unknown-device-from-cloud' },
    })
    expect(res.status).toBe(200)
  })
})
