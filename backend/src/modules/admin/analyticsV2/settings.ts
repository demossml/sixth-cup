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
