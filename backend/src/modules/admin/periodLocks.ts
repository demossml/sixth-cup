import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'

export type PeriodLockRow = {
  id: number
  storeUuid: string
  dateFrom: string
  dateTo: string
  status: string
  reason: string | null
  createdBy: string
  createdAt: number
  updatedAt: number
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function listPeriodLocks(db: Database.Database, storeUuid?: string): PeriodLockRow[] {
  const rows = (storeUuid
    ? db.prepare(`SELECT * FROM period_locks WHERE store_uuid=? ORDER BY date_from DESC, id DESC`).all(storeUuid)
    : db.prepare(`SELECT * FROM period_locks ORDER BY date_from DESC, id DESC`).all()) as Record<string, unknown>[]
  return rows.map((r) => ({
    id: Number(r.id), storeUuid: String(r.store_uuid), dateFrom: String(r.date_from), dateTo: String(r.date_to),
    status: String(r.status), reason: r.reason == null ? null : String(r.reason), createdBy: String(r.created_by),
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  }))
}

export function isPeriodLocked(db: Database.Database, storeUuid: string, day: string): PeriodLockRow | null {
  if (!storeUuid || !DATE_RE.test(day)) return null
  const r = db.prepare(
    `SELECT * FROM period_locks WHERE store_uuid=? AND status='locked' AND date_from<=? AND date_to>=? ORDER BY id DESC LIMIT 1`,
  ).get(storeUuid, day, day) as Record<string, unknown> | undefined
  if (!r) return null
  return {
    id: Number(r.id), storeUuid: String(r.store_uuid), dateFrom: String(r.date_from), dateTo: String(r.date_to),
    status: String(r.status), reason: r.reason == null ? null : String(r.reason), createdBy: String(r.created_by),
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
  }
}

export function assertPeriodOpen(db: Database.Database, storeUuid: string | null | undefined, day: string): void {
  if (!storeUuid) return
  const lock = isPeriodLocked(db, storeUuid, day)
  if (lock) throw bad(`Период ${lock.dateFrom}..${lock.dateTo} заблокирован: ${lock.reason || 'закрытый период'}`, 423)
}

export function lockPeriod(db: Database.Database, input: { storeUuid: string; dateFrom: string; dateTo: string; reason?: string | null; by: string }): PeriodLockRow {
  if (!input.storeUuid.trim()) throw bad('storeUuid обязателен', 400)
  if (!DATE_RE.test(input.dateFrom) || !DATE_RE.test(input.dateTo) || input.dateFrom > input.dateTo) {
    throw bad('Некорректный диапазон дат', 400)
  }
  const now = Date.now()
  const info = db.prepare(
    `INSERT INTO period_locks(store_uuid,date_from,date_to,status,reason,created_by,created_at,updated_at)
     VALUES(?,?,?,'locked',?,?,?,?)`,
  ).run(input.storeUuid, input.dateFrom, input.dateTo, input.reason ?? null, input.by, now, now)
  return listPeriodLocks(db, input.storeUuid).find((x) => x.id === Number(info.lastInsertRowid))!
}

export function unlockPeriod(db: Database.Database, id: number, by: string): boolean {
  const now = Date.now()
  const r = db.prepare(`UPDATE period_locks SET status='unlocked', updated_at=? WHERE id=? AND status='locked'`).run(now, id)
  if (r.changes === 0) return false
  try { db.prepare(`INSERT INTO period_locks_events(period_lock_id, action, actor, created_at) VALUES(?,?,?,?)`).run(id, 'unlock', by, now) } catch { /* optional audit */ }
  return true
}
