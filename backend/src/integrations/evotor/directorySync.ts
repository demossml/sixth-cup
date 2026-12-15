/**
 * Синхронизация справочников Evotor Cloud: точки, смарт-терминалы, сотрудники.
 *
 * Это НЕ регистрация: всё, что отдаёт Эвотор, уже существует и считается валидным.
 * Локальные таблицы — зеркало/кэш для админки и быстрых запросов.
 */
import type Database from 'better-sqlite3'
import { EvotorClient } from './client/EvotorClient'
import { listActivePlainTokens } from './tokenStore'
import { ensureShowcaseForEvotorStore } from '../../modules/admin/storeShowcase'

export type DirectorySyncResult = {
  ok: boolean
  tokens: number
  stores: number
  devices: number
  employees: number
  errors: string[]
  syncedAt: number
}

type Row = Record<string, unknown>

function asItems(data: unknown): Row[] {
  if (Array.isArray(data)) return data.filter((x): x is Row => !!x && typeof x === 'object')
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    for (const key of ['items', 'stores', 'devices', 'employees', 'data']) {
      if (Array.isArray(o[key])) return (o[key] as unknown[]).filter((x): x is Row => !!x && typeof x === 'object')
    }
  }
  return []
}

function nextCursor(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const o = data as Record<string, unknown>
  const paging = o.paging && typeof o.paging === 'object' ? (o.paging as Record<string, unknown>) : null
  const value = paging?.next_cursor ?? o.next_cursor ?? o.nextCursor
  return typeof value === 'string' && value.trim() ? value : null
}

async function fetchAll(fetchPage: (cursor?: string) => Promise<unknown>): Promise<Row[]> {
  const out: Row[] = []
  let cursor: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < 100; page++) {
    const data = await fetchPage(cursor)
    out.push(...asItems(data))
    const next = nextCursor(data)
    if (!next || seen.has(next)) break
    seen.add(next)
    cursor = next
  }
  return out
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function employeeName(o: Row): string {
  const composed = [o.last_name, o.patronymic_name, o.name].map(text).filter(Boolean).join(' ')
  return (text(o.fullName) ?? (text(o.last_name) ? composed : null) ?? text(o.name) ?? composed ?? text(o.uuid) ?? text(o.id) ?? 'Сотрудник').slice(0, 160)
}

function employeeStores(o: Row): string[] {
  const raw = Array.isArray(o.stores) ? o.stores : o.store_uuid ? [o.store_uuid] : o.store_id ? [o.store_id] : []
  return raw.map((x) => text(x)).filter((x): x is string => Boolean(x))
}

function localStoreId(db: Database.Database, storeUuid: string | null): number | null {
  if (!storeUuid) return null
  try {
    const row = db.prepare('SELECT local_store_id AS id FROM evotor_stores WHERE store_uuid=?').get(storeUuid) as { id: number | null } | undefined
    return row?.id != null ? Number(row.id) : null
  } catch {
    return null
  }
}

function ensureStoreSchema(db: Database.Database): void {
  const cols = new Set((db.prepare('PRAGMA table_info(evotor_stores)').all() as { name: string }[]).map((c) => c.name))
  if (!cols.has('sync_enabled')) db.exec('ALTER TABLE evotor_stores ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0')
  if (!cols.has('address')) db.exec('ALTER TABLE evotor_stores ADD COLUMN address TEXT')
  if (!cols.has('code')) db.exec('ALTER TABLE evotor_stores ADD COLUMN code TEXT')
  if (!cols.has('raw_json')) db.exec('ALTER TABLE evotor_stores ADD COLUMN raw_json TEXT')
  if (!cols.has('catalog_paused')) db.exec('ALTER TABLE evotor_stores ADD COLUMN catalog_paused INTEGER NOT NULL DEFAULT 0')
}

function upsertStore(db: Database.Database, o: Row, now: number): string | null {
  const uuid = text(o.uuid) ?? text(o.id)
  if (!uuid) return null
  db.prepare(`
    INSERT INTO evotor_stores(store_uuid,name,address,code,raw_json,updated_at,sync_enabled)
    VALUES(?,?,?,?,?,?,0)
    ON CONFLICT(store_uuid) DO UPDATE SET
      name=COALESCE(excluded.name, evotor_stores.name),
      address=COALESCE(excluded.address, evotor_stores.address),
      code=COALESCE(excluded.code, evotor_stores.code),
      raw_json=excluded.raw_json,
      updated_at=excluded.updated_at
  `).run(uuid, text(o.name), text(o.address), text(o.code), JSON.stringify(o), now)
  db.prepare('INSERT OR IGNORE INTO evotor_sync_state(store_uuid,last_seen_close_ms) VALUES(?,0)').run(uuid)
  return uuid
}

function upsertDevice(db: Database.Database, o: Row, now: number): string | null {
  const deviceUuid = text(o.id) ?? text(o.uuid) ?? text(o.device_uuid)
  if (!deviceUuid) return null
  const storeUuid = text(o.store_id) ?? text(o.storeUuid) ?? text(o.store_uuid)
  const loc = o.location && typeof o.location === 'object' ? (o.location as Row) : {}
  db.prepare(`
    INSERT INTO evotor_devices(
      device_uuid, store_uuid, name, evotor_user_id, device_model, serial_number,
      timezone_offset, lat, lng, first_seen_at, last_seen_at, synced_at, updated_at, revoked
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)
    ON CONFLICT(device_uuid) DO UPDATE SET
      store_uuid=COALESCE(excluded.store_uuid, evotor_devices.store_uuid),
      name=COALESCE(excluded.name, evotor_devices.name),
      evotor_user_id=COALESCE(excluded.evotor_user_id, evotor_devices.evotor_user_id),
      device_model=COALESCE(excluded.device_model, evotor_devices.device_model),
      serial_number=COALESCE(excluded.serial_number, evotor_devices.serial_number),
      timezone_offset=COALESCE(excluded.timezone_offset, evotor_devices.timezone_offset),
      lat=COALESCE(excluded.lat, evotor_devices.lat),
      lng=COALESCE(excluded.lng, evotor_devices.lng),
      first_seen_at=COALESCE(evotor_devices.first_seen_at, excluded.first_seen_at),
      last_seen_at=excluded.last_seen_at,
      synced_at=excluded.synced_at,
      updated_at=excluded.updated_at
  `).run(
    deviceUuid,
    storeUuid,
    text(o.name),
    text(o.user_id) ?? text(o.userId),
    text(o.device_model) ?? text(o.model),
    text(o.serial_number),
    num(o.timezone_offset),
    num(loc.lat),
    num(loc.lng),
    now,
    now,
    now,
    now,
  )
  return deviceUuid
}

function upsertEmployee(db: Database.Database, o: Row, now: number): string | null {
  const employeeUuid = text(o.id) ?? text(o.uuid) ?? text(o.employeeUuid) ?? text(o.employee_uuid)
  if (!employeeUuid) return null
  const name = employeeName(o)
  const evotorRole = text(o.role)
  const position = text(o.position) ?? evotorRole ?? 'Сотрудник'
  const phone = text(o.phone)
  const stores = employeeStores(o)
  const storeUuid = stores[0] ?? null
  const userId = text(o.user_id) ?? text(o.userId)
  db.prepare(`
    INSERT INTO evotor_employees(employee_uuid,name,phone,role,store_uuid,raw_json,updated_at,evotor_user_id,position,evotor_role,stores_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(employee_uuid) DO UPDATE SET
      name=excluded.name,
      phone=excluded.phone,
      role=excluded.role,
      store_uuid=COALESCE(excluded.store_uuid, evotor_employees.store_uuid),
      raw_json=excluded.raw_json,
      updated_at=excluded.updated_at,
      evotor_user_id=COALESCE(excluded.evotor_user_id, evotor_employees.evotor_user_id),
      position=excluded.position,
      evotor_role=excluded.evotor_role,
      stores_json=excluded.stores_json
  `).run(employeeUuid, name, phone, position, storeUuid, JSON.stringify(o), now, userId, position, evotorRole, JSON.stringify(stores))

  const existing = db.prepare('SELECT id FROM staff_members WHERE evotor_employee_uuid=?').get(employeeUuid) as { id: number } | undefined
  const storeId = localStoreId(db, storeUuid)
  let staffId: number
  if (existing) {
    db.prepare(`
      UPDATE staff_members
      SET name=?, role=?, position=?, evotor_role=?, active=1, source='evotor',
          store_uuid=COALESCE(?, store_uuid), store_id=COALESCE(?, store_id)
      WHERE id=?
    `).run(name, position, position, evotorRole, storeUuid, storeId, existing.id)
    staffId = existing.id
  } else {
    const r = db.prepare(`
      INSERT INTO staff_members(store_id, store_uuid, name, role, active, created_at, evotor_employee_uuid, source, position, evotor_role)
      VALUES(?,?,?,?,1,?,?, 'evotor', ?, ?)
    `).run(storeId, storeUuid, name, position, now, employeeUuid, position, evotorRole)
    staffId = Number(r.lastInsertRowid)
  }
  // Evotor employee may work in several stores: mirror every store link.
  for (const su of stores) {
    db.prepare(`INSERT OR IGNORE INTO staff_store_links(staff_id, store_uuid, evotor_employee_uuid, created_at)
      VALUES(?,?,?,?)`).run(staffId, su, employeeUuid, now)
  }
  return employeeUuid
}

export function persistEvotorEmployees(db: Database.Database, items: Row[]): number {
  let count = 0
  const now = Date.now()
  const tx = db.transaction(() => {
    for (const item of items) if (upsertEmployee(db, item, now)) count++
  })
  tx()
  return count
}

export async function syncEvotorDirectory(
  db: Database.Database,
  opts: {
    tokens?: string[]
    autoShowcase?: boolean
    clientFactory?: (token: string) => EvotorClient
  } = {},
): Promise<DirectorySyncResult> {
  ensureStoreSchema(db)
  const tokens = opts.tokens ?? listActivePlainTokens(db)
  const result: DirectorySyncResult = {
    ok: tokens.length > 0,
    tokens: tokens.length,
    stores: 0,
    devices: 0,
    employees: 0,
    errors: [],
    syncedAt: Date.now(),
  }
  if (!tokens.length) {
    result.errors.push('EVOTOR_API_TOKEN not set')
    return result
  }
  const stores = new Map<string, Row>()
  const devices = new Map<string, Row>()
  const employees = new Map<string, Row>()
  const factory = opts.clientFactory ?? ((token: string) => new EvotorClient(token))

  for (const token of tokens) {
    const client = factory(token)
    const tasks: [string, () => Promise<Row[]>, Map<string, Row>, (o: Row) => string | null][] = [
      ['stores', () => fetchAll((c) => client.getStores(c)), stores, (o) => text(o.uuid) ?? text(o.id)],
      ['devices', () => fetchAll((c) => client.getDevices(c)), devices, (o) => text(o.id) ?? text(o.uuid) ?? text(o.device_uuid)],
      ['employees', () => fetchAll((c) => client.getEmployees(c)), employees, (o) => text(o.id) ?? text(o.uuid) ?? text(o.employeeUuid) ?? text(o.employee_uuid)],
    ]
    for (const [name, fetch, map, keyOf] of tasks) {
      try {
        for (const item of await fetch()) {
          const key = keyOf(item)
          if (key) map.set(key, item)
        }
      } catch (err) {
        result.errors.push(`${name}: ${String(err).slice(0, 180)}`)
      }
    }
  }

  const now = Date.now()
  const tx = db.transaction(() => {
    for (const o of stores.values()) {
      const uuid = upsertStore(db, o, now)
      if (!uuid) continue
      result.stores++
      if (opts.autoShowcase !== false) {
        try { ensureShowcaseForEvotorStore(db, uuid, null) } catch { /* витрина не обязательна для кассы */ }
      }
    }
    for (const o of devices.values()) {
      if (upsertDevice(db, o, now)) result.devices++
    }
    for (const o of employees.values()) {
      if (upsertEmployee(db, o, now)) result.employees++
    }
  })
  tx()
  result.ok = result.errors.length === 0
  result.syncedAt = Date.now()
  return result
}
