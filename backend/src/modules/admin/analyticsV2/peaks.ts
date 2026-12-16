/** Пики продаж: день недели × час / 30 минут, средние, маржа, перерывы и график сотрудников. */
import type Database from 'better-sqlite3'
import { storeClause, type Ctx } from './query'
import { resolveProductUnitCost } from '../productCost'

export type PeakGrain = 'hour' | '30m'
const DOW_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

type ReceiptAgg = { day: string; dow: number; hour: number; minute: number; revenue: number; checks: number; cups: number }
type Cell = {
  dow: number; slot: number; hour: number; minute: number; label: string
  revenue: number; checks: number; cups: number; cost: number; profit: number; marginPct: number | null
  avgRevenue: number; avgChecks: number; avgCheck: number; occurrences: number
  peakRank: number | null; isPeak: boolean; isLow: boolean; scheduledStaff: number
}
type DateRow = { date: string; dow: number; revenue: number; checks: number; cups: number; avgCheck: number; peakSlot: number | null; deviationPct: number | null }
type LowWindow = { startSlot: number; endSlot: number; startLabel: string; endLabel: string; minutes: number; avgRevenue: number }

function slotOf(hour: number, minute: number, grain: PeakGrain): number {
  return grain === '30m' ? hour * 2 + (minute >= 30 ? 1 : 0) : hour
}
function slotRange(grain: PeakGrain): number { return grain === '30m' ? 48 : 24 }
function slotLabel(slot: number, grain: PeakGrain): string {
  if (grain === 'hour') return `${String(slot).padStart(2, '0')}:00`
  return `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`
}
function dayEndMs(day: string): number {
  const t = Date.parse(`${day}T23:59:59.999Z`)
  return Number.isFinite(t) ? t : Date.now()
}
function hmToMinutes(v: string | null | undefined): number | null {
  if (!v) return null
  const m = /^(\d{1,2}):(\d{2})/.exec(v)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

export function buildPeaks(db: Database.Database, ctx: Ctx, opts: { grain?: PeakGrain; mode?: 'avg' | 'sum' } = {}) {
  const grain: PeakGrain = opts.grain === '30m' ? '30m' : 'hour'
  const mode = opts.mode === 'sum' ? 'sum' : 'avg'
  const slots = slotRange(grain)
  const sc = storeClause(ctx, 'r.store_uuid')
  const storeUuid = ctx.stores.length === 1 ? ctx.stores[0] : ''
  const days = Math.max(1, ctx.range.days)

  const receipts = db.prepare(
    `SELECT r.local_day day, r.local_dow dow, r.local_hour hour, r.local_minute minute,
            COALESCE(SUM(r.net_kop),0) revenue,
            SUM(CASE WHEN r.type='SELL' THEN 1 ELSE 0 END) checks,
            COALESCE(SUM(r.cups),0) cups
     FROM sales_receipts r
     WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
     GROUP BY r.local_day, r.local_dow, r.local_hour, r.local_minute`,
  ).all(ctx.range.fromMs, ctx.range.toMs, ...sc.args) as ReceiptAgg[]

  // Вес ячейки: сумма/среднее, количество дат по каждому дню недели.
  const datesByDow = new Map<number, Set<string>>()
  const dayAgg = new Map<string, { day: string; dow: number; revenue: number; checks: number; cups: number; slots: Map<number, number> }>()
  const cellRevenue = new Map<string, number>()
  const cellChecks = new Map<string, number>()
  const cellCups = new Map<string, number>()
  const add = (m: Map<string, number>, key: string, v: number) => m.set(key, (m.get(key) ?? 0) + v)
  for (const r of receipts) {
    const slot = slotOf(r.hour, r.minute, grain)
    const d = r.dow
    if (!datesByDow.has(d)) datesByDow.set(d, new Set())
    datesByDow.get(d)!.add(r.day)
    const dayKey = r.day
    if (!dayAgg.has(dayKey)) dayAgg.set(dayKey, { day: r.day, dow: d, revenue: 0, checks: 0, cups: 0, slots: new Map() })
    const da = dayAgg.get(dayKey)!
    da.revenue += r.revenue; da.checks += r.checks; da.cups += r.cups
    da.slots.set(slot, (da.slots.get(slot) ?? 0) + r.revenue)
    add(cellRevenue, `${d}|${slot}`, r.revenue)
    add(cellChecks, `${d}|${slot}`, r.checks)
    add(cellCups, `${d}|${slot}`, r.cups)
  }

  // Маржа по слотам: sales_lines × resolver себестоимости на дату продажи.
  const scLines = storeClause(ctx, 'r.store_uuid')
  const lines = db.prepare(
    `SELECT r.local_day day, r.local_dow dow, r.local_hour hour, r.local_minute minute,
            sl.product_id productId, sl.name_snapshot name, sl.evotor_product_uuid evotorUuid,
            SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue
     FROM sales_lines sl JOIN sales_receipts r ON r.store_uuid=sl.store_uuid AND r.doc_id=sl.doc_id
     WHERE r.closed_at>=? AND r.closed_at<? ${scLines.sql}
     GROUP BY r.local_day, r.local_dow, r.local_hour, r.local_minute,
              COALESCE(CAST(sl.product_id AS TEXT), sl.evotor_product_uuid, sl.name_snapshot)`,
  ).all(ctx.range.fromMs, ctx.range.toMs, ...scLines.args) as { day: string; dow: number; hour: number; minute: number; productId: number | null; name: string | null; evotorUuid: string | null; qty: number; revenue: number }[]
  const prodByName = new Map<string, number>()
  for (const p of db.prepare(`SELECT id, name FROM products`).all() as { id: number; name: string }[]) prodByName.set(p.name.trim().toLowerCase(), p.id)
  const cellCost = new Map<string, number>()
  const cellHasCost = new Map<string, boolean>()
  const costCache = new Map<string, number | null>()
  for (const l of lines) {
    const slot = slotOf(l.hour, l.minute, grain)
    const key = `${l.dow}|${slot}`
    const at = Math.min(Date.now(), dayEndMs(l.day))
    let pid = l.productId
    if (pid == null && l.name) pid = prodByName.get(l.name.trim().toLowerCase()) ?? null
    let unit: number | null = null
    if (pid != null) {
      if (!costCache.has(`${pid}|${l.day}`)) costCache.set(`${pid}|${l.day}`, resolveProductUnitCost(db, { productId: pid, storeUuid, at }).unitCostKop)
      unit = costCache.get(`${pid}|${l.day}`) ?? null
    }
    if (unit == null) {
      if (l.qty !== 0) cellHasCost.set(key, false)
    } else {
      add(cellCost, key, Math.round(unit * l.qty))
      if (l.qty > 0 && !cellHasCost.has(key)) cellHasCost.set(key, true)
    }
  }

  // График сотрудников по дням недели и слотам.
  const schedRows = (() => {
    try {
      const args: unknown[] = [ctx.range.fromDay, ctx.range.toDay]
      let sql = `SELECT day, start_hm AS start, end_hm AS end FROM staff_schedule_days WHERE day>=? AND day<=? AND status IN ('work','approved')`
      if (storeUuid) { sql += ` AND (store_uuid=? OR store_uuid='')`; args.push(storeUuid) }
      return db.prepare(sql).all(...args) as { day: string; start: string | null; end: string | null }[]
    } catch { return [] }
  })()
  const schedCount = new Map<string, number>()
  const occurrences = new Map<number, number>()
  for (const [d, set] of datesByDow) occurrences.set(d, set.size)
  for (const row of schedRows) {
    const [y, m, dayNum] = row.day.split('-').map(Number)
    const dow = (new Date(Date.UTC(y, m - 1, dayNum)).getUTCDay() + 6) % 7
    const a = hmToMinutes(row.start), b = hmToMinutes(row.end)
    if (a == null || b == null || b <= a) continue
    for (let t = Math.ceil(a / (grain === '30m' ? 30 : 60)) * (grain === '30m' ? 30 : 60); t < b; t += grain === '30m' ? 30 : 60) {
      const h = Math.floor(t / 60), mi = t % 60
      const slot = slotOf(h, mi, grain)
      add(schedCount, `${dow}|${slot}`, 1)
    }
  }

  const cells: Cell[] = []
  const weekdays: Array<{ dow: number; label: string; occurrences: number; avgRevenue: number; avgChecks: number; avgCheck: number; peakSlots: number[]; lowWindows: LowWindow[]; dates: DateRow[] }> = []
  const allDates = [...dayAgg.values()]
  for (let d = 0; d < 7; d++) {
    const occ = Math.max(1, occurrences.get(d) ?? 0)
    const dowCells: Cell[] = []
    for (let s = 0; s < slots; s++) {
      const key = `${d}|${s}`
      const sumRev = cellRevenue.get(key) ?? 0
      const sumChk = cellChecks.get(key) ?? 0
      const sumCups = cellCups.get(key) ?? 0
      const cost = cellCost.get(key) ?? 0
      const hasCost = cellHasCost.get(key) ?? true
      const profit = hasCost ? sumRev - cost : 0
      dowCells.push({
        dow: d, slot: s, hour: Math.floor(s / (grain === '30m' ? 2 : 1)), minute: grain === '30m' && s % 2 ? 30 : 0,
        label: slotLabel(s, grain),
        revenue: mode === 'sum' ? sumRev : Math.round(sumRev / occ),
        checks: mode === 'sum' ? sumChk : Math.round(sumChk / occ * 10) / 10,
        cups: mode === 'sum' ? sumCups : Math.round(sumCups / occ * 10) / 10,
        cost: mode === 'sum' ? cost : Math.round(cost / occ),
        profit: mode === 'sum' ? profit : Math.round(profit / occ),
        marginPct: hasCost && sumRev > 0 ? Math.round(profit / sumRev * 1000) / 10 : null,
        avgRevenue: Math.round(sumRev / occ),
        avgChecks: Math.round(sumChk / occ * 10) / 10,
        avgCheck: sumChk > 0 ? Math.round(sumRev / sumChk) : 0,
        occurrences: occ,
        peakRank: null, isPeak: false, isLow: false,
        scheduledStaff: Math.round((schedCount.get(key) ?? 0) / occ * 10) / 10,
      })
    }
    const ranked = [...dowCells].filter((c) => c.avgRevenue > 0).sort((a, b) => b.avgRevenue - a.avgRevenue)
    ranked.slice(0, 3).forEach((c, idx) => { c.peakRank = idx + 1; c.isPeak = true })
    const dowAvg = dowCells.reduce((s, c) => s + c.avgRevenue, 0) / slots
    for (const c of dowCells) if (!c.isPeak && dowAvg > 0 && c.avgRevenue <= dowAvg * 0.5) c.isLow = true
    const lowWindows: LowWindow[] = []
    let runStart: number | null = null
    for (let s = 0; s <= slots; s++) {
      const low = s < slots && dowCells[s].isLow
      if (low && runStart == null) runStart = s
      if (!low && runStart != null) {
        if (s - runStart >= 1) {
          const chunk = dowCells.slice(runStart, s)
          lowWindows.push({ startSlot: runStart, endSlot: s, startLabel: slotLabel(runStart, grain), endLabel: slotLabel(s, grain), minutes: (s - runStart) * (grain === '30m' ? 30 : 60), avgRevenue: Math.round(chunk.reduce((x, c) => x + c.avgRevenue, 0) / chunk.length) })
        }
        runStart = null
      }
    }
    const dowAvgDay = allDates.filter((x) => x.dow === d).length ? allDates.filter((x) => x.dow === d).reduce((s, x) => s + x.revenue, 0) / allDates.filter((x) => x.dow === d).length : 0
    const dowDates: DateRow[] = allDates.filter((x) => x.dow === d).sort((a, b) => b.day.localeCompare(a.day)).map((x) => {
      const peak = [...x.slots.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
      return { date: x.day, dow: d, revenue: x.revenue, checks: x.checks, cups: x.cups, avgCheck: x.checks > 0 ? Math.round(x.revenue / x.checks) : 0, peakSlot: peak, deviationPct: dowAvgDay > 0 ? Math.round((x.revenue - dowAvgDay) / dowAvgDay * 1000) / 10 : null }
    })
    cells.push(...dowCells)
    weekdays.push({
      dow: d, label: DOW_LABELS[d], occurrences: occ,
      avgRevenue: Math.round(dowCells.reduce((s, c) => s + c.avgRevenue, 0)),
      avgChecks: Math.round(dowCells.reduce((s, c) => s + c.avgChecks, 0) * 10) / 10,
      avgCheck: dowDates.length ? Math.round(dowDates.reduce((s, x) => s + x.avgCheck, 0) / dowDates.length) : 0,
      peakSlots: ranked.slice(0, 3).map((c) => c.slot), lowWindows, dates: dowDates,
    })
  }
  const totalRevenue = cells.reduce((s, c) => s + (mode === 'sum' ? c.revenue : c.avgRevenue), 0)
  const totalChecks = cells.reduce((s, c) => s + (mode === 'sum' ? c.checks : c.avgChecks), 0)
  const totalCups = cells.reduce((s, c) => s + (mode === 'sum' ? c.cups : c.cups), 0)
  return {
    grain, mode, slots, slotMinutes: grain === '30m' ? 30 : 60,
    totals: { revenue: Math.round(totalRevenue), checks: Math.round(totalChecks * 10) / 10, cups: Math.round(totalCups * 10) / 10, avgCheck: totalChecks > 0 ? Math.round(totalRevenue / totalChecks) : 0 },
    occurrences: Object.fromEntries([...occurrences.entries()].map(([d, n]) => [DOW_LABELS[d], n])),
    cells,
    weekdays,
    samples: days,
  }
}

