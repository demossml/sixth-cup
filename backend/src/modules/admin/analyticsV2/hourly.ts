import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { getMinStaffOpen, getStaffCapacity } from './settings'
import { localParts, type Range } from './time'

export type HourMetric = 'revenue' | 'checks' | 'cups' | 'avg_check'
type HourBucket = { hour: number; revenueKop: number; sellRevenueKop: number; checks: number; cups: number; avgCheckKop: number }

const OPEN_HOURS_UNKNOWN: number[] = Array.from({ length: 24 }, (_, i) => i)

function parseDayHours(raw: unknown): { open: string; close: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { open?: unknown; close?: unknown }
  return typeof o.open === 'string' && typeof o.close === 'string' ? { open: o.open, close: o.close } : null
}

function hourRange(open: string, close: string): number[] {
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number)
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
  }
  const a = Math.floor(toMin(open) / 60)
  const b = Math.ceil(toMin(close) / 60)
  const out: number[] = []
  if (b > a) for (let h = Math.max(0, a); h < Math.min(24, b); h++) out.push(h)
  else if (a === b) for (let h = 0; h < 24; h++) out.push(h)
  else {
    for (let h = a; h < 24; h++) out.push(h)
    for (let h = 0; h < b; h++) out.push(h)
  }
  return out
}

/** Открытые часы: для одной точки — из stores.hours_json/open_time; для сводного — объединение/неизвестно. */
export function openHoursFor(ctx: Ctx, db: Database.Database): { hours: number[]; source: 'store_hours' | 'observed' | 'unknown' } {
  try {
    const ph = ctx.stores.length ? `AND e.store_uuid IN (${ctx.stores.map(() => '?').join(',')})` : ''
    const rows = db
      .prepare(
        `SELECT s.hours_json AS hoursJson, s.open_time AS openTime, s.close_time AS closeTime
           FROM evotor_stores e JOIN stores s ON s.id=e.local_store_id WHERE 1=1 ${ph}`,
      )
      .all(...ctx.stores) as { hoursJson: string | null; openTime: string | null; closeTime: string | null }[]
    const set = new Set<number>()
    for (const row of rows) {
      let parsed = false
      if (row.hoursJson) {
        try {
          const arr = JSON.parse(row.hoursJson)
          if (Array.isArray(arr) && arr.length === 7) {
            for (const d of arr) {
              const p = parseDayHours(d)
              if (p) for (const h of hourRange(p.open, p.close)) set.add(h)
            }
            parsed = true
          }
        } catch { /* ignore broken hours */ }
      }
      if (!parsed && row.openTime && row.closeTime) for (const h of hourRange(row.openTime, row.closeTime)) set.add(h)
    }
    if (set.size) return { hours: [...set].sort((a, b) => a - b), source: 'store_hours' }
  } catch { /* fall through */ }
  return { hours: OPEN_HOURS_UNKNOWN, source: ctx.stores.length > 1 ? 'unknown' : 'observed' }
}

function byHour(db: Database.Database, ctx: Ctx, r: Range): Map<number, HourBucket> {
  const sc = storeClause(ctx)
  const rows = db
    .prepare(
      `SELECT local_hour AS hour,
              COALESCE(SUM(net_kop),0) AS revenueKop,
              COALESCE(SUM(CASE WHEN type='SELL' THEN net_kop ELSE 0 END),0) AS sellRevenueKop,
              COALESCE(SUM(CASE WHEN type='SELL' THEN 1 ELSE 0 END),0) AS checks,
              COALESCE(SUM(cups),0) AS cups
         FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql}
        GROUP BY local_hour`,
    )
    .all(r.fromMs, r.toMs, ...sc.args) as { hour: number; revenueKop: number; sellRevenueKop: number; checks: number; cups: number }[]
  const map = new Map<number, HourBucket>()
  for (const row of rows) {
    const hour = Number(row.hour) || 0
    const checks = Number(row.checks) || 0
    map.set(hour, {
      hour,
      revenueKop: Number(row.revenueKop) || 0,
      sellRevenueKop: Number(row.sellRevenueKop) || 0,
      checks,
      cups: Number(row.cups) || 0,
      avgCheckKop: checks > 0 ? Math.round((Number(row.sellRevenueKop) || 0) / checks) : 0,
    })
  }
  return map
}

function emptyHour(hour: number): HourBucket {
  return { hour, revenueKop: 0, sellRevenueKop: 0, checks: 0, cups: 0, avgCheckKop: 0 }
}

function metricValue(b: HourBucket, metric: HourMetric): number {
  if (metric === 'checks') return b.checks
  if (metric === 'cups') return b.cups
  if (metric === 'avg_check') return b.avgCheckKop
  return b.revenueKop
}

function compareMap(db: Database.Database, ctx: Ctx): Map<number, HourBucket> | null {
  if (!ctx.compareRanges.length) return null
  const maps = ctx.compareRanges.map((r) => byHour(db, ctx, r))
  const out = new Map<number, HourBucket>()
  for (let h = 0; h < 24; h++) {
    const sum = emptyHour(h)
    for (const m of maps) {
      const b = m.get(h) ?? emptyHour(h)
      sum.revenueKop += b.revenueKop
      sum.sellRevenueKop += b.sellRevenueKop
      sum.checks += b.checks
      sum.cups += b.cups
    }
    const k = maps.length || 1
    sum.revenueKop = Math.round(sum.revenueKop / k)
    sum.sellRevenueKop = Math.round(sum.sellRevenueKop / k)
    sum.checks = sum.checks / k
    sum.cups = sum.cups / k
    sum.avgCheckKop = sum.checks > 0 ? Math.round(sum.sellRevenueKop / sum.checks) : 0
    out.set(h, sum)
  }
  return out
}

function scheduleByHour(db: Database.Database, ctx: Ctx, storeUuid: string | null): { hours: number[] | null; available: boolean } {
  try {
    const days = Math.max(1, ctx.range.days)
    const params: unknown[] = [ctx.range.fromDay, ctx.range.toDay]
    let storeSql = ''
    if (ctx.stores.length) {
      const ph = ctx.stores.map(() => '?').join(',')
      storeSql = ` AND (sd.store_uuid IN (${ph}) OR (sd.store_uuid='' AND (sm.store_uuid IN (${ph}) OR EXISTS(SELECT 1 FROM staff_store_links l WHERE l.staff_id=sm.id AND l.store_uuid IN (${ph})))))`
      params.push(...ctx.stores, ...ctx.stores, ...ctx.stores)
    }
    const rows = db
      .prepare(
        `SELECT sd.day AS day, sd.start_hm AS startHm, sd.end_hm AS endHm
           FROM staff_schedule_days sd JOIN staff_members sm ON sm.id=sd.staff_id
          WHERE sd.status='work' AND sd.start_hm IS NOT NULL AND sd.end_hm IS NOT NULL
            AND sd.day >= ? AND sd.day <= ? ${storeSql}`,
      )
      .all(...params) as { day: string; startHm: string; endHm: string }[]
    if (!rows.length) return { hours: null, available: false }
    const totals = new Array(24).fill(0) as number[]
    const seenDays = new Set<string>()
    for (const r of rows) {
      seenDays.add(r.day)
      for (const h of hourRange(r.startHm, r.endHm)) totals[h] += 1
    }
    let tradingDays = days
    try {
      const sc = storeClause(ctx)
      const row = db.prepare(`SELECT COUNT(DISTINCT local_day) AS n FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${sc.sql}`).get(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { n: number } | undefined
      if (row && Number(row.n) > 0) tradingDays = Number(row.n)
    } catch { /* keep calendar days */ }
    const denom = Math.max(tradingDays, seenDays.size > 0 ? 1 : 0, 1)
    return { hours: totals.map((n) => Math.round((n / denom) * 10) / 10), available: true }
  } catch {
    return { hours: null, available: false }
  }
}

export function hourlyDemand(db: Database.Database, ctx: Ctx, metric: HourMetric = 'revenue') {
  const cur = byHour(db, ctx, ctx.range)
  const cmp = compareMap(db, ctx)
  const open = openHoursFor(ctx, db)
  const openSet = new Set(open.hours)
  const hours = Array.from({ length: 24 }, (_, h) => {
    const b = cur.get(h) ?? emptyHour(h)
    return { ...b, value: metricValue(b, metric), open: openSet.has(h) }
  })
  const compareHours = cmp
    ? Array.from({ length: 24 }, (_, h) => {
        const b = cmp.get(h) ?? emptyHour(h)
        return { ...b, value: metricValue(b, metric), open: openSet.has(h) }
      })
    : null

  const openValues = hours.filter((h) => h.open).map((h) => h.value)
  const avgOpen = openValues.length ? openValues.reduce((s, v) => s + v, 0) / openValues.length : 0
  const peakHours = hours
    .filter((h) => h.open && h.value > 0)
    .sort((a, b) => b.value - a.value || a.hour - b.hour)
    .slice(0, 3)
    .map((h) => h.hour)
  const idleHours = hours
    .filter((h) => h.open && (h.value === 0 || (avgOpen > 0 && h.value <= avgOpen * 0.5)))
    .sort((a, b) => a.value - b.value || a.hour - b.hour)
    .slice(0, 3)
    .map((h) => h.hour)

  const covRow = db
    .prepare(`SELECT COUNT(DISTINCT local_day) AS n FROM sales_receipts WHERE closed_at>=? AND closed_at<? ${storeClause(ctx).sql}`)
    .get(ctx.range.fromMs, ctx.range.toMs, ...storeClause(ctx).args) as { n: number }
  const coverageDays = Number(covRow?.n) || 0
  const capacity = getStaffCapacity(db)
  const minStaff = getMinStaffOpen(db)
  const store = ctx.stores.length === 1 ? ctx.stores[0] : null
  const sched = scheduleByHour(db, ctx, store)
  const staffing = {
    capacityPerHour: capacity,
    minStaffOpen: minStaff,
    scope: ctx.stores.length > 1 ? 'aggregate' : 'store',
    scheduledByHour: sched.hours,
    recommendedByHour: hours.map((h) => {
      if (!openSet.has(h.hour)) return 0
      const demand = h.checks / Math.max(1, coverageDays)
      return Math.max(minStaff, Math.ceil(demand / Math.max(1, capacity)))
    }),
    scheduleAvailable: sched.available,
  }
  return {
    metric,
    nowHour: localParts(ctx.now, ctx.tz, ctx.dayStartHour).hour,
    hours,
    compareHours,
    compareMode: ctx.compareMode,
    compareLabel: ctx.compareMode === 'same_weekday_avg4' ? 'среднее 4 недель' : ctx.compareMode === 'none' ? null : 'прошлый период',
    peakHours,
    idleHours,
    openHours: open.hours,
    closedHours: OPEN_HOURS_UNKNOWN.filter((h) => !openSet.has(h)),
    openHoursSource: open.source,
    coverageDays,
    coverageReceipts: hours.reduce((s, h) => s + h.checks, 0),
    staffing,
  }
}
