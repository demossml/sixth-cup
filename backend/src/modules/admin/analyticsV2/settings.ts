import type Database from 'better-sqlite3'
import { DEFAULT_TZ, isValidTz } from './time'

export function getDayStartHour(db: Database.Database): number {
  try {
    const r = db.prepare(`SELECT value FROM analytics_settings WHERE key='day_start_hour'`).get() as { value: string } | undefined
    const n = Number(r?.value ?? 0)
    return Number.isInteger(n) && n >= 0 && n <= 12 ? n : 0
  } catch {
    return 0
  }
}

export function setDayStartHour(db: Database.Database, hour: number): void {
  if (!Number.isInteger(hour) || hour < 0 || hour > 12) throw new Error('day_start_hour must be integer 0..12')
  db.prepare(
    `INSERT INTO analytics_settings(key,value,updated_at) VALUES('day_start_hour',?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(String(hour), Date.now())
}

/** Часовой пояс точки по uuid Эвотора; при любой неясности — Москва. */
export function tzForEvotorStore(db: Database.Database, storeUuid: string): string {
  try {
    const r = db
      .prepare(
        `SELECT s.timezone AS tz FROM evotor_stores e JOIN stores s ON s.id = e.local_store_id WHERE e.store_uuid = ?`,
      )
      .get(storeUuid) as { tz: string | null } | undefined
    return r?.tz && isValidTz(r.tz) ? r.tz : DEFAULT_TZ
  } catch {
    return DEFAULT_TZ
  }
}

function intSetting(db: Database.Database, key: string, fallback: number, min: number, max: number): number {
  try {
    const r = db.prepare(`SELECT value FROM analytics_settings WHERE key=?`).get(key) as { value: string } | undefined
    const n = Number(r?.value)
    return Number.isInteger(n) && n >= min && n <= max ? n : fallback
  } catch {
    return fallback
  }
}

function setIntSetting(db: Database.Database, key: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} must be integer ${min}..${max}`)
  db.prepare(
    `INSERT INTO analytics_settings(key,value,updated_at) VALUES(?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(key, String(value), Date.now())
}

/** Нагрузка одного бариста: чеков в час для расчёта рекомендации по графику. */
export function getStaffCapacity(db: Database.Database): number {
  return intSetting(db, 'staff_capacity_per_hour', 15, 1, 200)
}

export function setStaffCapacity(db: Database.Database, value: number): void {
  setIntSetting(db, 'staff_capacity_per_hour', value, 1, 200)
}

/** Минимум сотрудников в открытые часы (даже при нулевом трафике). */
export function getMinStaffOpen(db: Database.Database): number {
  return intSetting(db, 'min_staff_open', 1, 0, 20)
}

export function setMinStaffOpen(db: Database.Database, value: number): void {
  setIntSetting(db, 'min_staff_open', value, 0, 20)
}
