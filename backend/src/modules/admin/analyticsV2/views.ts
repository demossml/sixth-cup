/**
 * Настройки аналитики, которые владелец задаёт сам: сохранённые представления (наборы фильтров)
 * и цели по выручке. Хранятся в analytics_settings как JSON.
 */
import type Database from 'better-sqlite3'

export type SavedView = { name: string; query: string; createdAt: number }
export type Goals = { dayRevenueKop: number | null; monthRevenueKop: number | null }

function read(db: Database.Database, key: string): string | null {
  try {
    const r = db.prepare(`SELECT value FROM analytics_settings WHERE key=?`).get(key) as { value: string } | undefined
    return r?.value ?? null
  } catch {
    return null
  }
}

function write(db: Database.Database, key: string, value: string | null): void {
  if (value == null) {
    db.prepare(`DELETE FROM analytics_settings WHERE key=?`).run(key)
    return
  }
  db.prepare(
    `INSERT INTO analytics_settings(key,value,updated_at) VALUES(?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(key, value, Date.now())
}

const VIEWS_MAX = 20
const VIEW_NAME_MAX = 40

export function listViews(db: Database.Database): SavedView[] {
  try {
    const parsed = JSON.parse(read(db, 'views') ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((v): v is SavedView => !!v && typeof v.name === 'string' && typeof v.query === 'string')
      .slice(0, VIEWS_MAX)
  } catch {
    return []
  }
}

export function saveView(db: Database.Database, name: string, query: string): SavedView[] {
  const clean = name.trim().slice(0, VIEW_NAME_MAX)
  if (!clean) throw new Error('view name is empty')
  const views = listViews(db).filter((v) => v.name.toLowerCase() !== clean.toLowerCase())
  views.unshift({ name: clean, query, createdAt: Date.now() })
  write(db, 'views', JSON.stringify(views.slice(0, VIEWS_MAX)))
  return listViews(db)
}

export function deleteView(db: Database.Database, name: string): SavedView[] {
  const views = listViews(db).filter((v) => v.name.toLowerCase() !== name.trim().toLowerCase())
  write(db, 'views', JSON.stringify(views))
  return listViews(db)
}

const GOAL_MAX_KOP = 100_000_000_00

function goal(db: Database.Database, key: string): number | null {
  const n = Number(read(db, key))
  return Number.isFinite(n) && n > 0 && n <= GOAL_MAX_KOP ? Math.round(n) : null
}

export function getGoals(db: Database.Database): Goals {
  return { dayRevenueKop: goal(db, 'goal_day_revenue_kop'), monthRevenueKop: goal(db, 'goal_month_revenue_kop') }
}

export function setGoals(db: Database.Database, patch: Partial<Goals>): Goals {
  if ('dayRevenueKop' in patch) {
    const v = patch.dayRevenueKop
    write(db, 'goal_day_revenue_kop', v == null || v <= 0 ? null : String(Math.min(Math.round(v), GOAL_MAX_KOP)))
  }
  if ('monthRevenueKop' in patch) {
    const v = patch.monthRevenueKop
    write(db, 'goal_month_revenue_kop', v == null || v <= 0 ? null : String(Math.min(Math.round(v), GOAL_MAX_KOP)))
  }
  return getGoals(db)
}
