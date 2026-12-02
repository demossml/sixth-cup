/** Разбор и проверка параметров запросов аналитики v2 (единые для всех отчётов). */
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { getDayStartHour } from './settings'
import {
  DEFAULT_TZ, PRESETS, compareRange, isValidTz, resolveRange, sameWeekdayRanges,
  type CompareMode, type Grain, type Preset, type Range,
} from './time'

export const querySchema = z.object({
  preset: z.enum(PRESETS as [Preset, ...Preset[]]).default('7d'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  stores: z.string().max(2000).optional(),
  compare: z.enum(['none', 'prev_period', 'prev_year', 'same_weekday_avg4']).default('none'),
  grain: z.enum(['hour', 'day', 'week', 'month']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
})

export type Ctx = {
  tz: string
  dayStartHour: number
  now: number
  stores: string[]
  range: Range
  preset: Preset
  compareMode: CompareMode
  /** Окна сравнения (для same_weekday_avg4 — четыре окна). */
  compareRanges: Range[]
  grain: Grain
  limit: number
}

export function defaultGrain(r: Range): Grain {
  if (r.days <= 1) return 'hour'
  if (r.days <= 62) return 'day'
  if (r.days <= 400) return 'week'
  return 'month'
}

function resolveTz(db: Database.Database, stores: string[]): string {
  try {
    const rows = db
      .prepare(
        `SELECT DISTINCT s.timezone tz FROM evotor_stores e JOIN stores s ON s.id=e.local_store_id
          ${stores.length ? `WHERE e.store_uuid IN (${stores.map(() => '?').join(',')})` : ''}`,
      )
      .all(...stores) as { tz: string }[]
    const tzs = rows.map((r) => r.tz).filter(isValidTz)
    return tzs.length === 1 ? tzs[0] : DEFAULT_TZ
  } catch {
    return DEFAULT_TZ
  }
}

export function buildCtx(db: Database.Database, raw: Record<string, string | undefined>, now = Date.now()): Ctx {
  const q = querySchema.parse(raw)
  const stores = (q.stores ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 50)
  const tz = resolveTz(db, stores)
  const dayStartHour = getDayStartHour(db)
  const range = resolveRange({ preset: q.preset, now, tz, dayStartHour, from: q.from, to: q.to })
  let compareRanges: Range[] = []
  if (q.compare === 'prev_period' || q.compare === 'prev_year') compareRanges = [compareRange(range, q.compare, tz, dayStartHour, q.preset)]
  else if (q.compare === 'same_weekday_avg4' && range.days === 1) compareRanges = sameWeekdayRanges(range, tz, dayStartHour)
  const grain = q.grain ?? defaultGrain(range)
  return { tz, dayStartHour, now, stores, range, preset: q.preset, compareMode: compareRanges.length ? q.compare : 'none', compareRanges, grain, limit: q.limit }
}

/** `AND store_uuid IN (...)` + параметры. */
export function storeClause(ctx: Ctx, col = 'store_uuid'): { sql: string; args: string[] } {
  return ctx.stores.length ? { sql: `AND ${col} IN (${ctx.stores.map(() => '?').join(',')})`, args: ctx.stores } : { sql: '', args: [] }
}
