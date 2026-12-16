/**
 * Время в аналитике v2: все «дни» и «часы» считаются в часовом поясе точки.
 * Деньги и время хранятся как есть (UTC ms); локальные day/hour/dow предрассчитываются при записи чека.
 * Модуль чистый: без БД и HTTP.
 */

export const DEFAULT_TZ = 'Europe/Moscow'
export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000

const dtfCache = new Map<string, Intl.DateTimeFormat>()

function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    dtfCache.set(tz, f)
  }
  return f
}

export function isValidTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

type Wall = { y: number; mo: number; d: number; h: number; mi: number; s: number }

function wallClock(ms: number, tz: string): Wall {
  const out: Record<string, number> = {}
  for (const p of dtf(tz).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value)
  }
  return { y: out.year, mo: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second }
}

/** Смещение пояса от UTC в мс на момент `ms` (для Москвы +3 ч = 10 800 000). */
export function tzOffsetMs(ms: number, tz: string): number {
  const w = wallClock(ms, tz)
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s)
  return asUtc - Math.floor(ms / 1000) * 1000
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

export function dayString(y: number, mo: number, d: number): string {
  return `${pad(y, 4)}-${pad(mo)}-${pad(d)}`
}

/** Прибавить дни к строке YYYY-MM-DD (календарно, без часовых поясов). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return dayString(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** Число дней между датами (b − a). */
export function diffDays(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number)
  const [yb, mb, db] = b.split('-').map(Number)
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / DAY_MS)
}

/** 0 = понедельник … 6 = воскресенье. */
export function dowOfDay(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7
}

export type LocalParts = { day: string; hour: number; dow: number }

/**
 * Бизнес-день чека. `dayStartHour` сдвигает границу дня: при 4 чек в 02:30 относится к предыдущему дню.
 * `hour` — реальный час по часам точки (0–23).
 */
export function localParts(ms: number, tz: string, dayStartHour = 0): LocalParts {
  const w = wallClock(ms, tz)
  const shifted = wallClock(ms - dayStartHour * HOUR_MS, tz)
  const day = dayString(shifted.y, shifted.mo, shifted.d)
  return { day, hour: w.h, dow: dowOfDay(day) }
}

/** UTC-момент начала бизнес-дня `day` в поясе `tz`. */
export function localMinute(ms: number, tz: string): number {
  return wallClock(ms, tz).mi
}

/** UTC-момент начала бизнес-дня `day` в поясе `tz`. */
export function dayStartMs(day: string, tz: string, dayStartHour = 0): number {
  const [y, m, d] = day.split('-').map(Number)
  const wall = Date.UTC(y, m - 1, d, dayStartHour, 0, 0)
  let guess = wall - tzOffsetMs(wall, tz)
  guess = wall - tzOffsetMs(guess, tz)
  return guess
}

export type Preset =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'last_week'
  | 'month'
  | 'last_month'
  | '7d'
  | '30d'
  | '90d'
  | 'custom'

export const PRESETS: Preset[] = ['today', 'yesterday', 'week', 'last_week', 'month', 'last_month', '7d', '30d', '90d', 'custom']

export type Range = {
  fromMs: number
  /** Исключительно. */
  toMs: number
  fromDay: string
  /** Включительно (бизнес-день последней миллисекунды периода). */
  toDay: string
  days: number
}

function mk(fromDay: string, toDay: string, tz: string, startHour: number, toMs: number): Range {
  return { fromMs: dayStartMs(fromDay, tz, startHour), toMs, fromDay, toDay, days: diffDays(fromDay, toDay) + 1 }
}

export type ResolveInput = { preset: Preset; now: number; tz: string; dayStartHour?: number; from?: string; to?: string }

/** Период → точные границы в мс. Последний день «сегодняшних» пресетов обрезается по `now`. */
export function resolveRange(input: ResolveInput): Range {
  const { preset, now, tz } = input
  const sh = input.dayStartHour ?? 0
  const today = localParts(now, tz, sh).day
  const endOfDay = (day: string) => dayStartMs(addDays(day, 1), tz, sh)
  switch (preset) {
    case 'today':
      return mk(today, today, tz, sh, now)
    case 'yesterday': {
      const y = addDays(today, -1)
      return mk(y, y, tz, sh, endOfDay(y))
    }
    case 'week': {
      const monday = addDays(today, -dowOfDay(today))
      return mk(monday, today, tz, sh, now)
    }
    case 'last_week': {
      const monday = addDays(today, -dowOfDay(today) - 7)
      const sunday = addDays(monday, 6)
      return mk(monday, sunday, tz, sh, endOfDay(sunday))
    }
    case 'month': {
      const first = `${today.slice(0, 7)}-01`
      return mk(first, today, tz, sh, now)
    }
    case 'last_month': {
      const firstThis = `${today.slice(0, 7)}-01`
      const last = addDays(firstThis, -1)
      const first = `${last.slice(0, 7)}-01`
      return mk(first, last, tz, sh, endOfDay(last))
    }
    case '7d':
    case '30d':
    case '90d': {
      const n = preset === '7d' ? 7 : preset === '30d' ? 30 : 90
      return mk(addDays(today, -(n - 1)), today, tz, sh, now)
    }
    case 'custom': {
      const from = input.from && /^\d{4}-\d{2}-\d{2}$/.test(input.from) ? input.from : today
      const to = input.to && /^\d{4}-\d{2}-\d{2}$/.test(input.to) ? input.to : from
      const [a, b] = from <= to ? [from, to] : [to, from]
      const toMs = Math.min(endOfDay(b), Math.max(now, dayStartMs(a, tz, sh) + 1))
      return mk(a, b, tz, sh, toMs)
    }
  }
}

export type CompareMode = 'none' | 'prev_period' | 'prev_year' | 'same_weekday_avg4'

/**
 * Окно сравнения той же длины. Для незавершённого периода («сегодня», «неделя») прошлое окно
 * обрезается на столько же, чтобы сравнивать равное с равным.
 * `prev_year` сдвигает на 364 дня (52 недели) — день недели сохраняется.
 */
export function compareRange(
  r: Range,
  mode: Exclude<CompareMode, 'none' | 'same_weekday_avg4'>,
  tz: string,
  dayStartHour = 0,
  preset?: Preset,
): Range {
  let fromDay: string
  if (mode === 'prev_year') fromDay = addDays(r.fromDay, -364)
  else if (preset === 'week' || preset === 'last_week') fromDay = addDays(r.fromDay, -7)
  else if (preset === 'month' || preset === 'last_month') {
    const [y, m] = r.fromDay.split('-').map(Number)
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    fromDay = dayString(py, pm, 1)
  } else fromDay = addDays(r.fromDay, -r.days)
  const fromMs = dayStartMs(fromDay, tz, dayStartHour)
  let toMs = fromMs + (r.toMs - r.fromMs)
  if (mode === 'prev_period' && (preset === 'month' || preset === 'last_month')) {
    toMs = Math.min(toMs, r.fromMs) // не заходим в текущий период
  }
  const toDay = localParts(toMs - 1, tz, dayStartHour).day
  return { fromMs, toMs, fromDay, toDay, days: diffDays(fromDay, toDay) + 1 }
}

/** Окна «те же часы» за 4 предыдущих такие же дня недели (для однодневного периода). */
export function sameWeekdayRanges(r: Range, tz: string, dayStartHour = 0): Range[] {
  const out: Range[] = []
  for (let k = 1; k <= 4; k++) {
    const fromDay = addDays(r.fromDay, -7 * k)
    const fromMs = dayStartMs(fromDay, tz, dayStartHour)
    const toMs = fromMs + (r.toMs - r.fromMs)
    out.push({ fromMs, toMs, fromDay, toDay: fromDay, days: 1 })
  }
  return out
}

export type Grain = 'hour' | 'day' | 'week' | 'month'

/** Ключи корзин для непрерывной оси (по бизнес-дням). */
export function bucketKeys(r: Range, grain: Grain): string[] {
  const keys: string[] = []
  if (grain === 'hour') {
    for (let i = 0; i < r.days; i++) {
      const day = addDays(r.fromDay, i)
      for (let h = 0; h < 24; h++) keys.push(`${day} ${pad(h)}`)
    }
    return keys
  }
  const seen = new Set<string>()
  for (let i = 0; i < r.days; i++) {
    const day = addDays(r.fromDay, i)
    const key = bucketOfDay(day, grain)
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

export function bucketOfDay(day: string, grain: Exclude<Grain, 'hour'>): string {
  if (grain === 'day') return day
  if (grain === 'week') return addDays(day, -dowOfDay(day))
  return day.slice(0, 7)
}
