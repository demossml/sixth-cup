/** Аналитика v2: /api/admin/analytics/v2/*. Только чтение. Монтируется в adminRoutes (та же авторизация). */
import { Hono } from 'hono'
import { z } from 'zod'
import { db } from '../../../db'
import { bad } from '../../../lib/errors'
import { buildCtx, storeClause, type Ctx } from './query'
import { dayStartMs, addDays } from './time'
import { DEFINITIONS, heatmap, products, quality, stores, summary, timeseries } from './reports'
import { getDayStartHour, setDayStartHour } from './settings'
import { getStaffCapacity, getMinStaffOpen, setStaffCapacity, setMinStaffOpen } from './settings'
import { backfillFromRaw } from './backfill'
import { hourlyDemand, type HourMetric } from './hourly'
import { liveToday } from './live'
import { menuMatrix } from './menuMatrix'
import { productHourly, productsCompare } from './productHourly'
import { staffing } from './staffing'
import { stockSummary } from './stockSummary'
import {
  addCashNote, cashAlerts, cashLive, cashOps, cashPayouts, cashReturns, cashShifts, cashSummary,
} from './cash'
import { backfillCashDocuments } from '../../../integrations/evotor/cash/cashBackfill'
import { clientForStore, resolveToken } from '../../../integrations/evotor/tokenStore'
import { formatDateWithTime } from '../../../integrations/evotor/client/EvotorClient'
import { margin } from './margin'
import { cogsShadow } from './cogsShadow'
import { buildPeaks } from './peaks'
import { customers } from './customers'
import { receiptDetail, receiptList } from './receipts'
import { alerts } from './alerts'
import { deleteView, getGoals, listViews, saveView, setGoals } from './views'
import { sellerSalesRating } from '../../agent/salesSellers'
import { renderReportPdf } from './reportPdf'
import { buildAdminReportPdf } from './reportData'

function meta(ctx: Ctx) {
  const q = quality(db, ctx)
  return {
    asOf: ctx.now,
    timezone: ctx.tz,
    dayStartHour: ctx.dayStartHour,
    range: { from: ctx.range.fromDay, to: ctx.range.toDay, fromMs: ctx.range.fromMs, toMs: ctx.range.toMs, days: ctx.range.days },
    compare: ctx.compareRanges.length
      ? { mode: ctx.compareMode, windows: ctx.compareRanges.map((r) => ({ from: r.fromDay, to: r.toDay })) }
      : null,
    grain: ctx.grain,
    coverage: { receipts: q.receipts, sourceDocs: q.sourceDocs, coveragePct: q.coveragePct },
    definitions: DEFINITIONS,
  }
}

function ctxOf(c: { req: { query: () => Record<string, string> } }): Ctx {
  try {
    return buildCtx(db, c.req.query())
  } catch (e) {
    if (e instanceof z.ZodError) throw bad(`Invalid params: ${e.issues.map((i) => i.path.join('.')).join(',')}`, 400)
    throw e
  }
}



const PEAK_DOW_LABELS = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
function ctxOfQuery(raw: Record<string, string>): Ctx {
 try { return buildCtx(db, raw) } catch (e) {
  if (e instanceof z.ZodError) throw bad(`Invalid params: ${e.issues.map((i) => i.path.join('.')).join(',')}`, 400)
  throw e
 }
}

function csvCell(v: unknown): string {
  const t = v == null ? '' : String(v)
  return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}
function csvResponse(filename: string, headers: string[], rows: unknown[][]): Response {
  const body = '\uFEFF' + [headers, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n'
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}


function pdfResponse(filename: string, buf: Buffer): Response {
  return new Response(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(buf.length),
    },
  })
}

function sellerParams(c: { req: { query: () => Record<string, string> } }) {
  const q = c.req.query()
  const storeUuid = (q.storeUuid || q.store || (q.stores ?? '').split(',').filter(Boolean)[0] || '').trim()
  if (!storeUuid) throw bad('storeUuid required', 400)
  let fromDay = /^\d{4}-\d{2}-\d{2}$/.test(q.from ?? '') ? q.from : undefined
  let toDay = /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? '') ? q.to : undefined
  if (!fromDay && !toDay && (q.preset || q.from || q.to)) {
    try {
      const ctx = buildCtx(db, { ...q, stores: q.stores || storeUuid })
      fromDay = ctx.range.fromDay
      toDay = ctx.range.toDay
    } catch { /* fallback to month/default */ }
  }
  const month = /^\d{4}-\d{2}$/.test(q.month ?? '') ? q.month : undefined
  return { storeUuid, fromDay, toDay, month }
}

function sellerCsvRows(data: ReturnType<typeof sellerSalesRating>): unknown[][] {
  const rows = [...data.sellers, ...(data.unattributed ? [data.unattributed] : [])]
  return rows.map((r) => [r.rank ?? '', r.sellerName, r.salesCount, r.shiftsCount, r.itemsQty, r.itemsQtyPerShift, r.positionsCount, r.positionsPerShift, r.itemsPerCheck, r.dessertQty, r.dessertQtyPerShift, r.dessertPositionsCount, r.dessertAttachPct, r.dessertSalesRub, r.cardSalesCount, r.cardSalesSharePct, r.newCardsCount, r.newCardsAttributedCount, r.newCardsPerShift, r.newCardsUnattributedCount, r.sellRevenueRub, r.sellRevenuePerShiftRub, r.avgCheckRub, r.refundKop / 100, r.bankCardSalesRub, r.cashSalesRub])
}

export const adminAnalyticsV2 = new Hono()
  .get('/analytics/v2/summary', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...summary(db, ctx) })
  })
  .get('/analytics/v2/timeseries', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...timeseries(db, ctx) })
  })
  .get('/analytics/v2/heatmap', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...heatmap(db, ctx) })
  })
  .get('/analytics/v2/products', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...products(db, ctx) })
  })
  .get('/analytics/v2/stores', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...stores(db, ctx) })
  })
  .get('/analytics/v2/quality', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...quality(db, ctx), dayStartHour: getDayStartHour(db) })
  })
  .put('/analytics/v2/settings', async (c) => {
    const body = z.object({ dayStartHour: z.number().int().min(0).max(12) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('dayStartHour must be integer 0..12', 400)
    setDayStartHour(db, body.data.dayStartHour)
    return c.json({ ok: true, dayStartHour: body.data.dayStartHour })
  })
  .post('/analytics/v2/backfill', (c) => c.json({ ok: true, ...backfillFromRaw(db) }))
.get('/analytics/v2/peaks', (c) => {
 const raw = { ...c.req.query() }
 const grainRaw = raw.grain ?? raw.peakGrain
 if (grainRaw != null && grainRaw !== '' && grainRaw !== 'hour' && grainRaw !== '30m') throw bad('grain must be hour or 30m', 400)
 delete raw.grain; delete raw.peakGrain
 const ctx = ctxOfQuery(raw)
 if (ctx.stores.length > 1) throw bad('Peaks need one store', 400)
 const bm = Number(c.req.query('breakMinutes') ?? 30)
 const breakMinutes = bm === 45 ? 45 : bm === 60 ? 60 : 30
 return c.json({ meta: meta(ctx), ...buildPeaks(db, ctx, { grain: grainRaw === '30m' ? '30m' : 'hour', mode: c.req.query('mode') === 'sum' ? 'sum' : 'avg', breakMinutes }) })
})
.get('/analytics/v2/peaks/day', (c) => {
 const date = c.req.query('date') || ''
 if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('date required YYYY-MM-DD', 400)
 const raw = { ...c.req.query() }
 const grainRaw = raw.grain ?? raw.peakGrain
 if (grainRaw != null && grainRaw !== '' && grainRaw !== 'hour' && grainRaw !== '30m') throw bad('grain must be hour or 30m', 400)
 delete raw.grain; delete raw.peakGrain; delete raw.date
 const base = ctxOfQuery(raw)
 if (base.stores.length > 1) throw bad('Peaks need one store', 400)
 const fromMs = dayStartMs(date, base.tz, base.dayStartHour)
 const toMs = dayStartMs(addDays(date, 1), base.tz, base.dayStartHour)
 const ctx = { ...base, range: { fromMs, toMs, fromDay: date, toDay: date, days: 1 } }
 const peaks = buildPeaks(db, ctx, { grain: grainRaw === '30m' ? '30m' : 'hour', mode: 'sum' })
 const sc = storeClause(ctx, 'r.store_uuid')
 const top = db.prepare(
  `SELECT COALESCE(MAX(sl.name_snapshot), sl.evotor_product_uuid, '—') name, SUM(sl.qty) qty, SUM(sl.sum_kopecks) revenue
   FROM sales_lines sl JOIN sales_receipts r ON r.store_uuid=sl.store_uuid AND r.doc_id=sl.doc_id
   WHERE r.closed_at>=? AND r.closed_at<? ${sc.sql}
   GROUP BY COALESCE(CAST(sl.product_id AS TEXT), sl.evotor_product_uuid, sl.name_snapshot)
   ORDER BY revenue DESC LIMIT 10`,
 ).all(fromMs, toMs, ...sc.args)
 return c.json({ meta: meta(ctx), peaks, topProducts: top })
})
.get('/analytics/v2/peaks/cell', (c) => {
 const raw = { ...c.req.query() }
 const grainRaw = raw.grain ?? raw.peakGrain
 if (grainRaw != null && grainRaw !== '' && grainRaw !== 'hour' && grainRaw !== '30m') throw bad('grain must be hour or 30m', 400)
 delete raw.grain; delete raw.peakGrain; delete raw.dow; delete raw.slot
 const ctx = ctxOfQuery(raw)
 if (ctx.stores.length > 1) throw bad('Peaks need one store', 400)
 const grain = grainRaw === '30m' ? '30m' : 'hour'
 const dow = Number(c.req.query('dow')); const slot = Number(c.req.query('slot'))
 const maxSlot = grain === '30m' ? 47 : 23
 if (!Number.isInteger(dow) || dow < 0 || dow > 6) throw bad('dow must be 0..6', 400)
 if (!Number.isInteger(slot) || slot < 0 || slot > maxSlot) throw bad('slot out of range', 400)
 const sc = storeClause(ctx, 'r.store_uuid')
 const rows = db.prepare(
  `SELECT r.local_day day, r.local_hour hour, r.local_minute minute,
          COALESCE(SUM(r.net_kop),0) revenue, SUM(CASE WHEN r.type='SELL' THEN 1 ELSE 0 END) checks, COALESCE(SUM(r.cups),0) cups
   FROM sales_receipts r WHERE r.closed_at>=? AND r.closed_at<? AND r.local_dow=? ${sc.sql}
   GROUP BY r.local_day, r.local_hour, r.local_minute ORDER BY r.local_day`,
 ).all(ctx.range.fromMs, ctx.range.toMs, dow, ...sc.args) as { day: string; hour: number; minute: number; revenue: number; checks: number; cups: number }[]
 const want = (h: number, mi: number) => grain === '30m' ? h * 2 + (mi >= 30 ? 1 : 0) : h
 const dates = rows.filter((r) => want(r.hour, r.minute) === slot).map((r) => ({ date: r.day, revenue: r.revenue, checks: r.checks, cups: r.cups, avgCheck: r.checks > 0 ? Math.round(r.revenue / r.checks) : 0 }))
 return c.json({ meta: meta(ctx), dow, slot, grain, label: grain === 'hour' ? `${String(slot).padStart(2, '0')}:00` : `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`, dates })
})
.get('/analytics/v2/peaks/export', (c) => {
 const raw = { ...c.req.query() }
 const grainRaw = raw.grain ?? raw.peakGrain
 if (grainRaw != null && grainRaw !== '' && grainRaw !== 'hour' && grainRaw !== '30m') throw bad('grain must be hour or 30m', 400)
 delete raw.grain; delete raw.peakGrain; delete raw.format
 const ctx = ctxOfQuery(raw)
 const p = buildPeaks(db, ctx, { grain: grainRaw === '30m' ? '30m' : 'hour', mode: c.req.query('mode') === 'sum' ? 'sum' : 'avg' })
 const rows = p.cells.map((x) => [PEAK_DOW_LABELS[x.dow], x.label, x.open ? 'open' : 'closed', x.revenue, x.checks, x.cups, x.profit ?? '', x.marginPct ?? '', x.scheduledStaff, x.recommendedStaff, x.staffStatus])
 return csvResponse(`peaks-${ctx.range.fromDay}-${ctx.range.toDay}.csv`, ['День', 'Слот', 'Статус', 'Выручка, ₽', 'Чеки', 'Чашки', 'Прибыль, ₽', 'Маржа, %', 'В графике', 'Нужно', 'Статус'], rows)
})
.get('/analytics/v2/margin', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...margin(db, ctx) })
  })
  .get('/analytics/v2/cogs-shadow', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...cogsShadow(db, ctx) })
  })
  .get('/analytics/v2/customers', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...customers(db, ctx) })
  })
  .get('/analytics/v2/alerts', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...alerts(db, ctx) })
  })
  .get('/analytics/v2/receipts', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const hour = q.hour != null && q.hour !== '' ? Number(q.hour) : null
    const type = q.type === 'SELL' || q.type === 'PAYBACK' ? q.type : null
    return c.json({ meta: meta(ctx), ...receiptList(db, ctx, { day: q.day, hour, type, limit: ctx.limit }) })
  })
  .get('/analytics/v2/receipt/:store/:doc', (c) => {
    const data = receiptDetail(db, c.req.param('store'), c.req.param('doc'))
    if (!data) throw bad('Receipt not found', 404)
    return c.json(data)
  })
  .get('/analytics/v2/views', (c) => c.json({ rows: listViews(db) }))
  .put('/analytics/v2/views', async (c) => {
    const body = z.object({ name: z.string().min(1).max(40), query: z.string().max(2000) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('name and query are required', 400)
    return c.json({ rows: saveView(db, body.data.name, body.data.query) })
  })
  .delete('/analytics/v2/views', (c) => {
    const name = c.req.query('name') ?? ''
    if (!name.trim()) throw bad('name is required', 400)
    return c.json({ rows: deleteView(db, name) })
  })
  .get('/analytics/v2/goals', (c) => c.json(getGoals(db)))
  .put('/analytics/v2/goals', async (c) => {
    const body = z
      .object({
        dayRevenueKop: z.number().int().min(0).max(100_000_000_00).nullable().optional(),
        monthRevenueKop: z.number().int().min(0).max(100_000_000_00).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('dayRevenueKop / monthRevenueKop must be integer kopecks', 400)
    return c.json(setGoals(db, body.data))
  })
  .get('/analytics/v2/hourly', (c) => {
    const ctx = ctxOf(c)
    const raw = c.req.query('metric') ?? 'revenue'
    const metric: HourMetric = ['revenue', 'checks', 'cups', 'avg_check'].includes(raw) ? raw as HourMetric : 'revenue'
    return c.json({ meta: meta(ctx), ...hourlyDemand(db, ctx, metric) })
  })
  .get('/analytics/v2/live', (c) => {
    const q = c.req.query()
    const raw: Record<string, string> = {
      ...q,
      preset: 'today',
      compare: q.compare || 'same_weekday_avg4',
      grain: 'hour',
    }
    if (q.store) raw.stores = q.store
    const ctx = ctxOf({ req: { query: () => raw } })
    const m = meta(ctx)
    const live = liveToday(db, ctx)
    return c.json({ meta: m, ...live, hourly: { ...live.hourly, meta: m } })
  })
  .get('/analytics/v2/products/ranking', (c) => {
    const ctx = ctxOf(c)
    const rawMetric = c.req.query('metric') ?? 'revenue'
    const sort = c.req.query('sort') === 'asc' ? 1 : -1
    const p = products(db, { ...ctx, limit: 5000 })
    const m = margin(db, { ...ctx, limit: 5000 })
    const mm = new Map(m.rows.map((r) => [r.key, r]))
    const metric = rawMetric === 'margin' ? 'margin' : rawMetric === 'qty' ? 'qty' : rawMetric === 'share' ? 'share' : 'revenue'
    const allRows = p.rows.map((r) => {
      const mr = mm.get(r.key)
      const costKop = mr?.cost ?? null
      const profitKop = costKop == null ? null : r.revenue - costKop
      return {
        key: r.key, name: r.name, category: r.category, qty: r.qty, revenueKop: r.revenue,
        costKop, profitKop, marginPct: mr?.marginPct ?? null, sharePct: r.share, abc: r.abc,
        prevRevenue: r.prevRevenue, deltaPct: r.delta?.pct ?? null,
      }
    }).sort((a, b) => {
      if (metric === 'margin') {
        const an = a.marginPct == null
        const bn = b.marginPct == null
        if (an !== bn) return an ? 1 : -1
        return ((a.marginPct ?? 0) - (b.marginPct ?? 0)) * sort
      }
      const val = (x: typeof a) => metric === 'qty' ? x.qty : metric === 'share' ? x.sharePct : x.revenueKop
      return (val(a) - val(b)) * sort
    })
    return c.json({ meta: meta(ctx), metric, rows: allRows.slice(0, ctx.limit), rowsWithoutCost: m.rowsWithoutCost })
  })
  .get('/analytics/v2/products/compare', (c) => {
    const ctx = ctxOf(c)
    const ids = (c.req.query('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3)
    const rawMetric = c.req.query('metric') ?? 'qty'
    const metric = rawMetric === 'revenue' ? 'revenue' : rawMetric === 'checks' ? 'checks' : 'qty'
    return c.json({ meta: meta(ctx), ...productsCompare(db, ctx, ids, metric) })
  })
  .get('/analytics/v2/products/:id/hourly', (c) => {
    const ctx = ctxOf(c)
    const rawMetric = c.req.query('metric') ?? 'qty'
    const metric = rawMetric === 'revenue' ? 'revenue' : rawMetric === 'checks' ? 'checks' : 'qty'
    return c.json({ meta: meta(ctx), ...productHourly(db, ctx, c.req.param('id'), metric) })
  })
  .get('/analytics/v2/menu/matrix', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...menuMatrix(db, ctx) })
  })
  .get('/analytics/v2/staffing', (c) => {
    const ctx = ctxOf(c)
    const rawCap = c.req.query('capacity')
    const cap = rawCap == null || rawCap === '' ? undefined : Number(rawCap)
    if (cap != null && (!Number.isInteger(cap) || cap < 1 || cap > 100)) throw bad('capacity must be integer 1..100', 400)
    return c.json({ meta: meta(ctx), ...staffing(db, ctx, cap) })
  })
  .get('/analytics/v2/staffing/settings', (c) => c.json({ capacityPerHour: getStaffCapacity(db), minStaffOpen: getMinStaffOpen(db) }))
  .put('/analytics/v2/staffing/settings', async (c) => {
    const body = z.object({
      capacityPerHour: z.number().int().min(1).max(200),
      minStaffOpen: z.number().int().min(0).max(20),
    }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('capacityPerHour/minStaffOpen invalid', 400)
    setStaffCapacity(db, body.data.capacityPerHour)
    setMinStaffOpen(db, body.data.minStaffOpen)
    return c.json({ ok: true, capacityPerHour: body.data.capacityPerHour, minStaffOpen: body.data.minStaffOpen })
  })
  .get('/analytics/v2/stock/summary', (c) => {
    const ctx = ctxOf(c)
    const s = stockSummary(db, ctx)
    return c.json({ meta: meta(ctx), ...(s ?? { stockValueKop: 0, lowCount: 0, negativeCount: 0, expiringCount: 0, writeoffFailed24h: 0, lowItems: [], negativeItems: [], expiring: [], margin: null }) })
  })
  .get('/analytics/v2/cash/live', (c) => {
    const q = c.req.query()
    const raw: Record<string, string> = { ...q, preset: 'today', compare: 'none', grain: 'hour' }
    if (q.store) raw.stores = q.store
    const ctx = ctxOf({ req: { query: () => raw } })
    return c.json({ meta: meta(ctx), ...cashLive(db, ctx) })
  })
  .get('/analytics/v2/cash/summary', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...cashSummary(db, ctx) })
  })
  .get('/analytics/v2/cash/shifts', (c) => {
    const ctx = ctxOf(c)
    const res = cashShifts(db, ctx)
    if (c.req.query('format') === 'csv') return csvResponse('cash-shifts.csv', ['store', 'session', 'opened_at', 'closed_at', 'employee', 'status', 'revenue_rub', 'cash_sales_rub', 'card_sales_rub', 'cash_outcome_rub', 'cash_close_rub', 'discrepancy_rub'], res.rows.map((r) => [r.storeName, r.sessionNumber ?? r.sessionId, r.openedAt ? new Date(r.openedAt).toISOString() : '', r.closedAt ? new Date(r.closedAt).toISOString() : '', r.closedByName ?? r.openedByName ?? '', r.status, r.revenueKop == null ? '' : (r.revenueKop / 100).toFixed(2).replace('.', ','), (r.cashSalesKop / 100).toFixed(2).replace('.', ','), (r.cardSalesKop / 100).toFixed(2).replace('.', ','), (r.cashOutcomeKop / 100).toFixed(2).replace('.', ','), r.cashCloseKop == null ? '' : (r.cashCloseKop / 100).toFixed(2).replace('.', ','), r.discrepancyKop == null ? '' : (r.discrepancyKop / 100).toFixed(2).replace('.', ',')]))
    return c.json({ meta: meta(ctx), ...res })
  })
  .get('/analytics/v2/cash/shifts/:sessionId', (c) => {
    const ctx = ctxOf(c)
    const sessionId = c.req.param('sessionId')
    const row = cashShifts(db, ctx).rows.find((x) => x.sessionId === sessionId)
    if (!row) throw bad('Shift not found', 404)
    const ops = cashOps(db, ctx, { sessionId, limit: 200 })
    const docIds = new Set(ops.rows.map((r) => r.docId))
    const alerts = cashAlerts(db, ctx).filter((a) => a.sessionId === sessionId || (a.docId != null && docIds.has(a.docId)))
    return c.json({ meta: meta(ctx), shift: row, ops: ops.rows, alerts })
  })
  .get('/analytics/v2/cash/ops', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const lim = Number(q.limit)
    const res = cashOps(db, ctx, {
      type: q.type || undefined, employeeUuid: q.employeeUuid || undefined, sessionId: q.sessionId || undefined,
      storeUuid: q.storeUuid || undefined,
      cursor: q.cursor || undefined, limit: Number.isFinite(lim) ? lim : undefined, export: q.format === 'csv',
    })
    if (q.format === 'csv') return csvResponse('cash-ops.csv', ['date', 'type', 'store', 'session', 'employee', 'amount_rub', 'cash_rub', 'card_rub', 'other_rub', 'unknown_rub', 'category', 'receiver', 'note', 'doc_id'], res.rows.map((r) => [new Date(r.occurredAt).toISOString(), r.type, r.storeUuid, r.sessionNumber ?? r.sessionId ?? '', r.employeeName ?? '', (r.totalKop / 100).toFixed(2).replace('.', ','), (r.cashKop / 100).toFixed(2).replace('.', ','), (r.cardKop / 100).toFixed(2).replace('.', ','), (r.otherKop / 100).toFixed(2).replace('.', ','), (r.unknownKop / 100).toFixed(2).replace('.', ','), r.categoryName ?? '', r.receiver ?? '', r.note ?? '', r.docId]))
    return c.json({ meta: meta(ctx), ...res })
  })
  .get('/analytics/v2/cash/payouts', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const cat = Number(q.categoryId)
    const lim = Number(q.limit)
    const res = cashPayouts(db, ctx, { categoryId: Number.isFinite(cat) && q.categoryId ? cat : undefined, receiver: q.receiver || undefined, limit: Number.isFinite(lim) ? lim : undefined, export: q.format === 'csv' })
    if (q.format === 'csv') return csvResponse('cash-payouts.csv', ['date', 'store', 'session', 'amount_rub', 'category', 'receiver', 'note', 'doc_id'], res.rows.map((r) => [new Date(r.occurredAt).toISOString(), r.storeUuid, r.sessionNumber ?? '', (Math.abs(r.totalKop) / 100).toFixed(2).replace('.', ','), r.categoryName ?? '', r.receiver ?? '', r.note ?? '', r.docId]))
    return c.json({ meta: meta(ctx), ...res })
  })
  .get('/analytics/v2/cash/returns', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const lim = Number(q.limit)
    const res = cashReturns(db, ctx, { limit: Number.isFinite(lim) ? lim : undefined })
    if (q.format === 'csv') return csvResponse('cash-returns.csv', ['date', 'store', 'session', 'employee', 'amount_rub', 'cash_rub', 'card_rub', 'base_doc_id', 'doc_id'], res.rows.map((r) => [new Date(r.occurredAt).toISOString(), r.storeUuid, r.sessionNumber ?? '', r.employeeName ?? '', (Math.abs(r.totalKop) / 100).toFixed(2).replace('.', ','), (Math.abs(r.cashKop) / 100).toFixed(2).replace('.', ','), (Math.abs(r.cardKop) / 100).toFixed(2).replace('.', ','), r.baseDocId ?? '', r.docId]))
    return c.json({ meta: meta(ctx), ...res })
  })
  .get('/analytics/v2/cash/alerts', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), rows: cashAlerts(db, ctx) })
  })
  .post('/analytics/v2/cash/backfill', async (c) => {
    const body = z.object({
      storeUuid: z.string().min(1).max(80),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('storeUuid/from/to invalid', 400)
    const days = Math.abs(Date.parse(body.data.to) - Date.parse(body.data.from)) / 86_400_000
    if (!Number.isFinite(days) || days > 90) throw bad('Диапазон backfill не больше 90 дней', 400)
    if (!resolveToken(db, body.data.storeUuid)) throw bad('Не настроен токен Эвотор для точки', 503)
    try {
      const client = clientForStore(db, body.data.storeUuid)
      const fromIso = formatDateWithTime(new Date(`${body.data.from}T00:00:00`), false)
      const toIso = formatDateWithTime(new Date(`${body.data.to}T23:59:59`), true)
      const actor = String((c as unknown as { get?: (k: string) => unknown }).get?.('adminRole') ?? 'admin')
      const result = await backfillCashDocuments(db, body.data.storeUuid, fromIso, toIso, client, { actor, includeSales: true })
      return c.json({ ...result })
    } catch (e) {
      throw bad(String(e), 502)
    }
  })
  .patch('/analytics/v2/cash/ops/:docId/note', async (c) => {
    const body = z.object({
      storeUuid: z.string().min(1).max(80),
      receiver: z.string().max(200).nullable().optional(),
      categoryId: z.number().int().nullable().optional(),
      categoryName: z.string().max(120).nullable().optional(),
      comment: z.string().max(500).nullable().optional(),
    }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('note body invalid', 400)
    const role = String((c as unknown as { get?: (k: string) => unknown }).get?.('adminRole') ?? 'admin')
    const note = addCashNote(db, {
      storeUuid: body.data.storeUuid, docId: c.req.param('docId'),
      receiver: body.data.receiver ?? null, categoryId: body.data.categoryId ?? null,
      categoryName: body.data.categoryName ?? null, comment: body.data.comment ?? null, author: role,
    })
    if (!note) throw bad('Operation not found', 404)
    return c.json({ ok: true, note })
  })
  .get('/analytics/v2/sellers', (c) => {
    const p = sellerParams(c)
    return c.json(sellerSalesRating(db, p))
  })
  .get('/analytics/v2/sellers/export', async (c) => {
    const p = sellerParams(c)
    const data = sellerSalesRating(db, p)
    const headers = ['#', 'Продавец', 'Чеков', 'Смен', 'Позиций', 'Позиций/смена', 'Строк', 'Строк/смена', 'Поз/чек', 'Десерты шт', 'Десерты/смена', 'Строк десертов', 'Десерты % чеков', 'Десерты ₽', 'Чеки с картой', 'Карта %', 'Новые карты', 'Новые карты (атриб.)', 'Новые карты/смена', 'Новые карты (без продавца)', 'Выручка ₽', 'Выручка/смена ₽', 'Средний чек ₽', 'Возвраты ₽', 'Банк. карта ₽', 'Наличные ₽']
    if (c.req.query('format') === 'pdf') {
      const pdf = await renderReportPdf(buildAdminReportPdf(db, buildCtx(db, { ...c.req.query(), stores: p.storeUuid }), 'sellers', { ...c.req.query(), storeUuid: p.storeUuid }))
      return pdfResponse(`sellers-${data.storeUuid}-${data.from}-${data.to}.pdf`, pdf)
    }
    return csvResponse(`sellers-${data.storeUuid}-${data.from}-${data.to}.csv`, headers, sellerCsvRows(data))
  })
  .get('/analytics/v2/export/pdf', async (c) => {
    const q = { ...c.req.query() }
    const tab = q.tab || 'overview'
    delete q.tab; delete q.format
    let ctx
    try { ctx = buildCtx(db, q) } catch (e) {
      if (e instanceof z.ZodError) throw bad(`Invalid params: ${e.issues.map((i) => i.path.join('.')).join(',')}`, 400)
      throw e
    }
    const pdf = await renderReportPdf(buildAdminReportPdf(db, ctx, tab, q))
    return pdfResponse(`analytics-${tab}-${ctx.range.fromDay}-${ctx.range.toDay}.pdf`, pdf)
  })
  .post('/analytics/v2/report-pdf', async (c) => {
    const body = z.object({
      title: z.string().min(1).max(200),
      subtitle: z.string().max(500).optional(),
      meta: z.array(z.string().max(500)).max(30).optional(),
      landscape: z.boolean().optional(),
      footer: z.string().max(200).optional(),
      sections: z.array(z.object({
        title: z.string().max(200).optional(),
        columns: z.array(z.object({
          key: z.string().min(1).max(80),
          label: z.string().min(1).max(100),
          align: z.enum(['left', 'right', 'center']).optional(),
          width: z.number().positive().max(2000).optional(),
        })).min(1).max(30),
        rows: z.array(z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())])).max(5000),
        totals: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
      })).min(1).max(20),
    }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) throw bad('PDF report body invalid', 400)
    const pdf = await renderReportPdf(body.data)
    return pdfResponse(`report-${new Date().toISOString().slice(0, 10)}.pdf`, pdf)
  })
