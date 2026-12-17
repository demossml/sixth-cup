/** Пики продаж: день недели × час/30м, открытые дни, маржа, прогноз, повторные визиты и staffing. */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { resolveProductUnitCost } from '../productCost'
import { getMinStaffOpen, getStaffCapacity } from './settings'
import { addDays, dayStartMs, dowOfDay } from './time'

export type PeakGrain = 'hour' | '30m'
export type PeakMode = 'avg' | 'sum'
export type PeakBreakMinutes = 30 | 45 | 60
const DOW_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

type ReceiptAgg = { day: string; dow: number; hour: number; minute: number; revenue: number; checks: number; cups: number; receiptsWithCard: number; repeatReceipts: number }
type Cell = {
  dow: number; slot: number; hour: number; minute: number; label: string; open: boolean
  revenue: number; checks: number; cups: number; cost: number; profit: number | null; marginPct: number | null
  costMissing: boolean; avgRevenue: number; avgChecks: number; avgCheck: number; occurrences: number
  receiptsWithCard: number; repeatReceipts: number; repeatPct: number | null
  peakRank: number | null; isPeak: boolean; isLow: boolean
  scheduledStaffAvg: number; scheduledStaffSum: number; scheduledStaff: number
  recommendedStaff: number; staffGap: number; staffStatus: 'ok' | 'shortage' | 'surplus'
  closed: boolean
}
type DateRow = { date: string; dow: number; open: boolean; revenue: number; checks: number; cups: number; avgCheck: number; peakSlot: number | null; deviationPct: number | null; repeatReceipts: number; receiptsWithCard: number }
type LowWindow = { startSlot: number; endSlot: number; startLabel: string; endLabel: string; minutes: number; avgRevenue: number; staffAvailable: number; requiresCover: boolean; reason: string }

function slotOf(hour: number, minute: number, grain: PeakGrain): number { return grain === '30m' ? hour * 2 + (minute >= 30 ? 1 : 0) : hour }
function slotRange(grain: PeakGrain): number { return grain === '30m' ? 48 : 24 }
function slotLabel(slot: number, grain: PeakGrain): string {
  if (grain === 'hour') return `${String(slot).padStart(2, '0')}:00`
  return `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`
}
function hmToMinutes(v: string | null | undefined): number | null {
  if (!v) return null
  const m = /^(\d{1,2}):(\d{2})/.exec(v)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
function parseDayHours(raw: unknown): { open: string; close: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { open?: unknown; close?: unknown }
  return typeof o.open === 'string' && typeof o.close === 'string' ? { open: o.open, close: o.close } : null
}
function hoursInRange(open: string, close: string, grain: PeakGrain): number[] {
  const a = hmToMinutes(open), b = hmToMinutes(close)
  if (a == null || b == null) return []
  const out: number[] = []
  const step = grain === '30m' ? 30 : 60
  const total = a === b ? 24 * 60 : (b > a ? b - a : 24 * 60 - a + b)
  for (let t = a; t < a + total; t += step) {
    const mod = ((t % (24 * 60)) + 24 * 60) % (24 * 60)
    const h = Math.floor(mod / 60), mi = mod % 60
    out.push(slotOf(h, mi, grain))
  }
  return out
}
function storeHoursByDow(db: Database.Database, ctx: Ctx, grain: PeakGrain): { slots: Set<number>[] | null; basis: 'store_hours' | 'open_time' | 'unknown' } {
  try {
    const ph = ctx.stores.length ? `AND e.store_uuid IN (${ctx.stores.map(() => '?').join(',')})` : ''
    const rows = db.prepare(`SELECT s.hours_json hoursJson, s.open_time openTime, s.close_time closeTime
      FROM evotor_stores e JOIN stores s ON s.id=e.local_store_id WHERE 1=1 ${ph}`).all(...ctx.stores) as { hoursJson: string | null; openTime: string | null; closeTime: string | null }[]
    let basis: 'store_hours' | 'open_time' | 'unknown' = 'unknown'
    const sets = Array.from({ length: 7 }, () => new Set<number>())
    let parsedAny = false
    for (const row of rows) {
      if (row.hoursJson) {
        try {
          const arr = JSON.parse(row.hoursJson)
          if (Array.isArray(arr) && arr.length === 7) {
            parsedAny = true; basis = 'store_hours'
            for (let d = 0; d < 7; d++) for (const s of hoursInRange(parseDayHours(arr[d])?.open ?? '', parseDayHours(arr[d])?.close ?? '', grain)) sets[d].add(s)
            if (arr.every((x) => x == null)) continue
            for (let d = 0; d < 7; d++) { const p = parseDayHours(arr[d]); if (!p) sets[d].clear() }
          }
        } catch { /* ignore */ }
      }
      if (!row.hoursJson && row.openTime && row.closeTime) {
        parsedAny = true; if (basis === 'unknown') basis = 'open_time'
        for (let d = 0; d < 7; d++) for (const s of hoursInRange(row.openTime, row.closeTime, grain)) sets[d].add(s)
      }
    }
    if (parsedAny) return { slots: sets.map((s) => new Set(s)), basis }
  } catch { /* fall through */ }
  return { slots: null, basis: 'unknown' }
}

export function buildPeaks(db: Database.Database, ctx: Ctx, opts: { grain?: PeakGrain; mode?: PeakMode; breakMinutes?: PeakBreakMinutes } = {}) {
  const grain: PeakGrain = opts.grain === '30m' ? '30m' : 'hour'
  const mode: PeakMode = opts.mode === 'sum' ? 'sum' : 'avg'
  const breakMinutes: PeakBreakMinutes = opts.breakMinutes === 45 || opts.breakMinutes === 60 ? opts.breakMinutes : 30
  const slots = slotRange(grain)
  const sc = storeClause(ctx, 'r.store_uuid')
  const storeUuid = ctx.stores.length === 1 ? ctx.stores[0] : ''
  const capacity = getStaffCapacity(db)
  const minStaff = getMinStaffOpen(db)
  const hb = storeHoursByDow(db, ctx, grain)
  const isOpenSlot = (dow: number, slot: number) => hb.slots == null ? true : hb.slots[dow].has(slot)

  const openDates = (() => {
    const arr = Array.from({ length: 7 }, () => [] as string[])
    for (let day = ctx.range.fromDay; day <= ctx.range.toDay; day = addDays(day, 1)) {
      const dow = dowOfDay(day)
      const slotsOpen = hb.slots == null ? true : hb.slots[dow].size > 0
      if (slotsOpen) arr[dow].push(day)
    }
    return arr
  })()

  const receipts = db.prepare(
    `SELECT r.local_day day, r.local_dow dow, r.local_hour hour, r.local_minute minute,
            COALESCE(SUM(r.net_kop),0) revenue, SUM(CASE WHEN r.type='SELL' THEN 1 ELSE 0 END) checks,
            COALESCE(SUM(r.cups),0) cups, SUM(CASE WHEN r.card_id IS NOT NULL AND r.card_id<>'' THEN 1 ELSE 0 END) receiptsWithCard
     FROM sales_receipts r WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
     GROUP BY r.local_day, r.local_dow, r.local_hour, r.local_minute`,
  ).all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as Omit<ReceiptAgg, 'repeatReceipts'>[]

  // Повторные визиты: считаем по card_id внутри выбранного периода.
  const cardRows = db.prepare(
    `SELECT r.card_id card, r.closed_at closedAt, r.local_day day, r.local_dow dow, r.local_hour hour, r.local_minute minute
     FROM sales_receipts r WHERE r.closed_at>=? AND r.closed_at<? AND r.card_id IS NOT NULL AND r.card_id<>'' ${sc.sql}
     ORDER BY r.card_id, r.closed_at`,
  ).all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { card: string; closedAt: number; day: string; dow: number; hour: number; minute: number }[]
  const repeatKeys = new Map<string, number>()
  const seenCards = new Set<string>()
  const repeatByDay = new Map<string, { withCard: number; repeat: number }>()
  for (const r of cardRows) {
    const k = `${r.dow}|${slotOf(r.hour, r.minute, grain)}`
    const dayStat = repeatByDay.get(r.day) ?? { withCard: 0, repeat: 0 }
    dayStat.withCard++
    if (seenCards.has(r.card)) { repeatKeys.set(k, (repeatKeys.get(k) ?? 0) + 1); dayStat.repeat++ }
    seenCards.add(r.card)
    repeatByDay.set(r.day, dayStat)
  }
  const repeatByDate = new Map<string, number>()
  for (const [day, st] of repeatByDay) repeatByDate.set(day, st.repeat)

  const dayAgg = new Map<string, { day: string; dow: number; revenue: number; checks: number; cups: number; slots: Map<number, number>; slotChecks: Map<number, number>; slotCups: Map<number, number> }>()
  const cellRev = new Map<string, number>(), cellChk = new Map<string, number>(), cellCups = new Map<string, number>()
  const cellCard = new Map<string, number>(), cellRepeat = new Map<string, number>()
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  for (const r of receipts) {
    const slot = slotOf(r.hour, r.minute, grain), k = `${r.dow}|${slot}`
    if (!dayAgg.has(r.day)) dayAgg.set(r.day, { day: r.day, dow: r.dow, revenue: 0, checks: 0, cups: 0, slots: new Map(), slotChecks: new Map(), slotCups: new Map() })
    const da = dayAgg.get(r.day)!
    da.revenue += r.revenue; da.checks += r.checks; da.cups += r.cups
    da.slots.set(slot, (da.slots.get(slot) ?? 0) + r.revenue)
    da.slotChecks.set(slot, (da.slotChecks.get(slot) ?? 0) + r.checks)
    da.slotCups.set(slot, (da.slotCups.get(slot) ?? 0) + r.cups)
    add(cellRev, k, r.revenue); add(cellChk, k, r.checks); add(cellCups, k, r.cups)
    add(cellCard, k, r.receiptsWithCard)
  }
  for (const [k, v] of repeatKeys) cellRepeat.set(k, v)

  // Маржа по слотам.
  const lines = db.prepare(
    `SELECT r.local_day day, r.local_dow dow, r.local_hour hour, r.local_minute minute,
            sl.product_id productId, sl.name_snapshot name, SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue
     FROM sales_lines sl JOIN sales_receipts r ON r.store_uuid=sl.store_uuid AND r.doc_id=sl.doc_id
     WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
     GROUP BY r.local_day, r.local_dow, r.local_hour, r.local_minute,
              COALESCE(CAST(sl.product_id AS TEXT), sl.evotor_product_uuid, sl.name_snapshot)`,
  ).all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as { day: string; dow: number; hour: number; minute: number; productId: number | null; name: string | null; qty: number; revenue: number }[]
  const prodByName = new Map<string, number>()
  for (const p of db.prepare(`SELECT id, name FROM products`).all() as { id: number; name: string }[]) prodByName.set(p.name.trim().toLowerCase(), p.id)
  const cellCost = new Map<string, number>(), cellCostMissing = new Set<string>()
  const costCache = new Map<string, number | null>()
  let periodCost = 0, periodCostMissing = false
  for (const l of lines) {
    const slot = slotOf(l.hour, l.minute, grain), k = `${l.dow}|${slot}`
    const pid = l.productId ?? (l.name ? prodByName.get(l.name.trim().toLowerCase()) ?? null : null)
    let unit: number | null = null
    if (pid != null) {
      const dayEnd = dayStartMs(addDays(l.day, 1), ctx.tz, ctx.dayStartHour) - 1
      const at = Math.min(Date.now(), dayEnd > 0 ? dayEnd : Date.now())
      const ck = `${pid}|${l.day}`
      if (!costCache.has(ck)) costCache.set(ck, resolveProductUnitCost(db, { productId: pid, storeUuid, at }).unitCostKop)
      unit = costCache.get(ck) ?? null
    }
    if (unit == null) { if (l.qty !== 0) cellCostMissing.add(k); periodCostMissing = true }
    else { const c = Math.round(unit * l.qty); add(cellCost, k, c); periodCost += c }
  }

  // График сотрудников.
  const schedRows = (() => {
    try {
      const args: unknown[] = [ctx.range.fromDay, ctx.range.toDay]
      let sql = `SELECT day, start_hm start, end_hm end FROM staff_schedule_days WHERE day>=? AND day<=? AND status IN ('work','approved')`
      if (storeUuid) { sql += ` AND (store_uuid=? OR store_uuid='')`; args.push(storeUuid) }
      return db.prepare(sql).all(...args) as { day: string; start: string | null; end: string | null }[]
    } catch { return [] }
  })()
  const schedSum = new Map<string, number>()
  for (const row of schedRows) {
    const dow = dowOfDay(row.day)
    const a = hmToMinutes(row.start), b = hmToMinutes(row.end)
    if (a == null || b == null || b <= a) continue
    const step = grain === '30m' ? 30 : 60
    for (let t = Math.ceil(a / step) * step; t < b; t += step) add(schedSum, `${dow}|${slotOf(Math.floor(t / 60), t % 60, grain)}`, 1)
  }

  const cells: Cell[] = []
  const weekdays: Array<{ dow: number; label: string; occurrences: number; totalRevenueKop: number; totalChecks: number; avgRevenue: number; avgChecks: number; avgCheck: number; peakSlots: number[]; lowWindows: LowWindow[]; recommendedBreaks: LowWindow[]; shortageSlots: number[]; dates: DateRow[] }> = []
  const allDates = [...dayAgg.values()]
  const periodRevenue = allDates.reduce((s, d) => s + d.revenue, 0)
  const periodChecks = allDates.reduce((s, d) => s + d.checks, 0)
  const periodCups = allDates.reduce((s, d) => s + d.cups, 0)
  const periodWithCard = receipts.reduce((s, r) => s + r.receiptsWithCard, 0)
  const periodRepeat = [...repeatByDate.values()].reduce((s, n) => s + n, 0)
  for (let d = 0; d < 7; d++) {
    const dowOpen = openDates[d]
    const occ = Math.max(1, dowOpen.length)
    const dowCells: Cell[] = []
    for (let s = 0; s < slots; s++) {
      const k = `${d}|${s}`, open = isOpenSlot(d, s)
      const sumRev = cellRev.get(k) ?? 0, sumChk = cellChk.get(k) ?? 0, sumCups = cellCups.get(k) ?? 0
      const cost = cellCost.get(k) ?? 0, missing = cellCostMissing.has(k)
      const avgRev = Math.round(sumRev / occ), avgChk = Math.round(sumChk / occ * 10) / 10
      const schedAvg = Math.round((schedSum.get(k) ?? 0) / occ * 10) / 10
      const schedSumVal = schedSum.get(k) ?? 0
      const recommended = open ? Math.max(minStaff, Math.ceil(avgChk / Math.max(1, capacity))) : 0
      const schedForGap = mode === 'sum' ? schedSumVal : schedAvg
      const withdrawal = repeatKeys.get(k) ?? 0
      const withCard = cellCard.get(k) ?? 0
      dowCells.push({
        dow: d, slot: s, hour: Math.floor(s / (grain === '30m' ? 2 : 1)), minute: grain === '30m' && s % 2 ? 30 : 0, label: slotLabel(s, grain), open,
        revenue: mode === 'sum' ? sumRev : avgRev, checks: mode === 'sum' ? sumChk : avgChk, cups: mode === 'sum' ? sumCups : Math.round(sumCups / occ * 10) / 10,
        cost: mode === 'sum' ? cost : Math.round(cost / occ), profit: missing ? null : (mode === 'sum' ? sumRev - cost : Math.round((sumRev - cost) / occ)),
        marginPct: missing || sumRev <= 0 ? null : Math.round((sumRev - cost) / sumRev * 1000) / 10,
        costMissing: missing, avgRevenue: avgRev, avgChecks: avgChk, avgCheck: sumChk > 0 ? Math.round(sumRev / sumChk) : 0, occurrences: occ,
        receiptsWithCard: withCard, repeatReceipts: withdrawal, repeatPct: withCard > 0 ? Math.round(withdrawal / withCard * 1000) / 10 : null,
        peakRank: null, isPeak: false, isLow: false, scheduledStaffAvg: schedAvg, scheduledStaffSum: schedSumVal, scheduledStaff: schedForGap,
        recommendedStaff: recommended, staffGap: Math.round((recommended - schedForGap) * 10) / 10,
        staffStatus: recommended - schedForGap > 0 ? 'shortage' : recommended - schedForGap < 0 ? 'surplus' : 'ok',
        closed: !open,
      })
    }
    const ranked = [...dowCells].filter((c) => c.open && c.avgRevenue > 0).sort((a, b) => b.avgRevenue - a.avgRevenue)
    ranked.slice(0, 3).forEach((c, i) => { c.peakRank = i + 1; c.isPeak = true })
    const openCells = dowCells.filter((c) => c.open)
    const dowAvg = openCells.length ? openCells.reduce((s, c) => s + c.avgRevenue, 0) / openCells.length : 0
    for (const c of dowCells) if (c.open && !c.isPeak && dowAvg > 0 && c.avgRevenue <= dowAvg * 0.5) c.isLow = true
    const lowWindows: LowWindow[] = []
    const needSlots = Math.max(1, Math.round(breakMinutes / (grain === '30m' ? 30 : 60)))
    let runStart: number | null = null
    for (let s = 0; s <= slots; s++) {
      const low = s < slots && dowCells[s].isLow
      if (low && runStart == null) runStart = s
      if (!low && runStart != null) {
        const len = s - runStart
        if (len >= needSlots) {
          const chunk = dowCells.slice(runStart, s)
          const staffAvail = Math.min(...chunk.map((c) => c.scheduledStaffAvg))
          lowWindows.push({ startSlot: runStart, endSlot: s, startLabel: slotLabel(runStart, grain), endLabel: slotLabel(s, grain), minutes: len * (grain === '30m' ? 30 : 60), avgRevenue: Math.round(chunk.reduce((x, c) => x + c.avgRevenue, 0) / len), staffAvailable: staffAvail, requiresCover: staffAvail < minStaff + 1, reason: staffAvail < minStaff + 1 ? 'нет запаса сотрудников для перерыва' : 'низкая нагрузка' })
        }
        runStart = null
      }
    }
    const recommendedBreaks = lowWindows.filter((w) => !w.requiresCover).sort((a, b) => a.avgRevenue - b.avgRevenue || a.minutes - b.minutes)
    const shortageSlots = dowCells.filter((c) => c.open && c.staffStatus === 'shortage').map((c) => c.slot)
    const dowAllDates = dowOpen.map((day) => {
      const x = dayAgg.get(day)
      return { day, x, repeat: repeatByDate.get(day) ?? 0 }
    })
    const dowAvgDay = dowAllDates.length ? dowAllDates.reduce((s, z) => s + (z.x?.revenue ?? 0), 0) / dowAllDates.length : 0
    const dates: DateRow[] = dowAllDates.map(({ day, x, repeat }) => {
      const peak = x ? [...x.slots.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null : null
      const rd = repeatByDay.get(day)
      return { date: day, dow: d, open: true, revenue: x?.revenue ?? 0, checks: x?.checks ?? 0, cups: x?.cups ?? 0, avgCheck: x && x.checks > 0 ? Math.round(x.revenue / x.checks) : 0, peakSlot: peak, deviationPct: dowAvgDay > 0 ? Math.round(((x?.revenue ?? 0) - dowAvgDay) / dowAvgDay * 1000) / 10 : null, repeatReceipts: rd?.repeat ?? 0, receiptsWithCard: rd?.withCard ?? 0 }
    }).sort((a, b) => b.date.localeCompare(a.date))
    const totalRev = dowCells.reduce((s, c) => s + c.revenue, 0)
    const totalChk = dowCells.reduce((s, c) => s + c.checks, 0)
    cells.push(...dowCells)
    weekdays.push({ dow: d, label: DOW_LABELS[d], occurrences: dowOpen.length, totalRevenueKop: periodRevenue ? Math.round(dowAllDates.reduce((s, z) => s + (z.x?.revenue ?? 0), 0)) : 0, totalChecks: dowAllDates.reduce((s, z) => s + (z.x?.checks ?? 0), 0), avgRevenue: Math.round(dowCells.reduce((s, c) => s + c.avgRevenue, 0)), avgChecks: Math.round(dowCells.reduce((s, c) => s + c.avgChecks, 0) * 10) / 10, avgCheck: totalChk > 0 ? Math.round(totalRev / totalChk) : 0, peakSlots: ranked.slice(0, 3).map((c) => c.slot), lowWindows, recommendedBreaks, shortageSlots, dates })
  }

  // Прогноз следующей недели: среднее по последним до 4 открытым датам этого дня недели.
  const forecast: Array<{ dow: number; slot: number; label: string; revenueKop: number; checks: number; cups: number; weeksUsed: number; confidence: 'low' | 'medium' | 'high' }> = []
  for (let d = 0; d < 7; d++) {
    const days = [...openDates[d]].sort().slice(-4)
    for (let s = 0; s < slots; s++) {
      let rev = 0, chk = 0, cups = 0
      for (const day of days) { const da = dayAgg.get(day); rev += da?.slots.get(s) ?? 0; chk += da?.slotChecks.get(s) ?? 0; cups += da?.slotCups.get(s) ?? 0 }
      const n = days.length
      forecast.push({ dow: d, slot: s, label: slotLabel(s, grain), revenueKop: n ? Math.round(rev / n) : 0, checks: n ? Math.round(chk / n * 10) / 10 : 0, cups: n ? Math.round(cups / n * 10) / 10 : 0, weeksUsed: n, confidence: n >= 4 ? 'high' : n >= 2 ? 'medium' : 'low' })
    }
  }

  const periodProfit = periodCostMissing ? null : periodRevenue - periodCost
  return {
    grain, mode, slots, slotMinutes: grain === '30m' ? 30 : 60, breakMinutes,
    occurrencesBasis: hb.basis, smallSample: openDates.some((d) => d.length > 0 && d.length < 4), coverageDays: openDates.reduce((s, x) => s + x.length, 0),
    occurrences: Object.fromEntries(openDates.map((x, d) => [DOW_LABELS[d], x.length])),
    periodTotals: { revenueKop: periodRevenue, checks: periodChecks, cups: periodCups, grossProfitKop: periodProfit, costMissing: periodCostMissing, avgCheckKop: periodChecks > 0 ? Math.round(periodRevenue / periodChecks) : 0, receiptsWithCard: periodWithCard, repeatReceipts: periodRepeat, repeatPct: periodWithCard > 0 ? Math.round(periodRepeat / periodWithCard * 1000) / 10 : null },
    totals: { revenue: periodRevenue, checks: periodChecks, cups: periodCups, avgCheck: periodChecks > 0 ? Math.round(periodRevenue / periodChecks) : 0 },
    cells, weekdays, forecast,
  }
}
