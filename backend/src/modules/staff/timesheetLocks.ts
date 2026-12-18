/** Period keys/bounds and lock checks shared by timesheet, payroll and period services. */
import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'

export type PeriodKind = 'half_1' | 'half_2' | 'month'

export function periodBoundsFor(month: string, kind: PeriodKind): { key: string; start: string; end: string; kind: PeriodKind } {
  if (!/^\d{4}-\d{2}$/.test(month)) throw bad('month must be YYYY-MM', 400)
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7))
  if (m < 1 || m > 12) throw bad('month must be YYYY-MM', 400)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const end = `${month}-${String(last).padStart(2, '0')}`
  if (kind === 'half_1') return { key: `${month}-1`, start: `${month}-01`, end: `${month}-15`, kind }
  if (kind === 'half_2') return { key: `${month}-2`, start: `${month}-16`, end, kind }
  return { key: month, start: `${month}-01`, end, kind: 'month' }
}

export function periodKindFromPayroll(period: '1' | '2' | 'all'): PeriodKind {
  return period === '1' ? 'half_1' : period === '2' ? 'half_2' : 'month'
}

export type PeriodRow = {
  id: number
  store_uuid: string
  period_key: string
  kind: string
  period_start: string
  period_end: string
  status: string
  revision: number
  closed_at: number | null
  closed_by: string | null
  posted_at: number | null
  posted_by: string | null
  current_snapshot_id: number | null
  created_at: number
  updated_at: number
}

export function ensurePeriodRow(db: Database.Database, storeUuid: string, month: string, kind: PeriodKind): PeriodRow {
  const b = periodBoundsFor(month, kind)
  const now = Date.now()
  db.prepare(`
    INSERT OR IGNORE INTO timesheet_periods(store_uuid, period_key, kind, period_start, period_end, status, revision, created_at, updated_at)
    VALUES(?,?,?,?,?,'draft',0,?,?)
  `).run(storeUuid, b.key, b.kind, b.start, b.end, now, now)
  const row = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_key=?`).get(storeUuid, b.key) as PeriodRow | undefined
  if (!row) throw bad('period not found', 500)
  return row
}

export function findLockingPeriod(db: Database.Database, storeUuid: string, day: string): PeriodRow | null {
  try {
    // Месяц в статусе reopened означает, что владелец открыл весь месяц.
    // Старые closed/posted половины после такого открытия не должны продолжать блокировать дни.
    const month = db.prepare(`SELECT status FROM timesheet_periods WHERE store_uuid=? AND period_key=? AND kind='month'`).get(storeUuid, day.slice(0, 7)) as { status?: string } | undefined
    if (month?.status === 'reopened') return null
    const row = db.prepare(`
      SELECT * FROM timesheet_periods
      WHERE store_uuid=? AND period_start<=? AND period_end>=? AND status IN ('closed','posted')
      ORDER BY CASE kind WHEN 'month' THEN 0 ELSE 1 END, id DESC LIMIT 1
    `).get(storeUuid, day, day) as PeriodRow | undefined
    return row ?? null
  } catch {
    return null
  }
}

export function assertWritable(db: Database.Database, storeUuid: string, day: string): void {
  const lock = findLockingPeriod(db, storeUuid, day)
  if (lock) throw bad(`period_locked:${lock.period_key}:${lock.status}`, 423)
}
