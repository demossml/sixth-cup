/** Аналитика v2: /api/admin/analytics/v2/*. Только чтение. Монтируется в adminRoutes (та же авторизация). */
import { Hono } from 'hono'
import { z } from 'zod'
import { db } from '../../../db'
import { bad } from '../../../lib/errors'
import { buildCtx, type Ctx } from './query'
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
import { clientForStore } from '../../../integrations/evotor/tokenStore'
import { formatDateWithTime } from '../../../integrations/evotor/client/EvotorClient'
import { margin } from './margin'
import { customers } from './customers'
import { receiptDetail, receiptList } from './receipts'
import { alerts } from './alerts'
import { deleteView, getGoals, listViews, saveView, setGoals } from './views'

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
  .get('/analytics/v2/margin', (c) => {
    const ctx = ctxOf(c)
    return c.json({ meta: meta(ctx), ...margin(db, ctx) })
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
    return c.json({ meta: meta(ctx), ...liveToday(db, ctx) })
  })
  .get('/analytics/v2/products/ranking', (c) => {
    const ctx = ctxOf(c)
    const rawMetric = c.req.query('metric') ?? 'revenue'
    const sort = c.req.query('sort') === 'asc' ? 1 : -1
    const p = products(db, { ...ctx, limit: ctx.limit })
    const m = margin(db, { ...ctx, limit: ctx.limit })
    const mm = new Map(m.rows.map((r) => [r.key, r]))
    const metric = rawMetric === 'margin' ? 'margin' : rawMetric === 'qty' ? 'qty' : rawMetric === 'share' ? 'share' : 'revenue'
    const rows = p.rows.map((r) => {
      const mr = mm.get(r.key)
      const costKop = mr?.cost ?? null
      const profitKop = costKop == null ? null : r.revenue - costKop
      return {
        key: r.key, name: r.name, category: r.category, qty: r.qty, revenueKop: r.revenue,
        costKop, profitKop, marginPct: mr?.marginPct ?? null, sharePct: r.share, abc: r.abc,
      }
    }).sort((a, b) => {
      const val = (x: typeof a) => metric === 'qty' ? x.qty : metric === 'margin' ? (x.marginPct ?? -Infinity) : metric === 'share' ? x.sharePct : x.revenueKop
      return (val(a) - val(b)) * sort
    })
    return c.json({ meta: meta(ctx), metric, rows, rowsWithoutCost: m.rowsWithoutCost })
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
    return c.json({ meta: meta(ctx), ...staffing(db, ctx) })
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
    return c.json({ meta: meta(ctx), ...(s ?? { stockValueKop: 0, lowCount: 0, negativeCount: 0, expiringCount: 0, writeoffFailed24h: 0, lowItems: [], negativeItems: [], expiring: [] }) })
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
    return c.json({ meta: meta(ctx), ...cashShifts(db, ctx) })
  })
  .get('/analytics/v2/cash/shifts/:sessionId', (c) => {
    const ctx = ctxOf(c)
    const row = cashShifts(db, ctx).rows.find((x) => x.sessionId === c.req.param('sessionId'))
    if (!row) throw bad('Shift not found', 404)
    return c.json({ meta: meta(ctx), shift: row })
  })
  .get('/analytics/v2/cash/ops', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const lim = Number(q.limit)
    return c.json({
      meta: meta(ctx),
      ...cashOps(db, ctx, {
        type: q.type || undefined, employeeUuid: q.employeeUuid || undefined, sessionId: q.sessionId || undefined,
        cursor: q.cursor || undefined, limit: Number.isFinite(lim) ? lim : undefined,
      }),
    })
  })
  .get('/analytics/v2/cash/payouts', (c) => {
    const ctx = ctxOf(c)
    const q = c.req.query()
    const cat = Number(q.categoryId)
    const lim = Number(q.limit)
    return c.json({
      meta: meta(ctx),
      ...cashPayouts(db, ctx, { categoryId: Number.isFinite(cat) && q.categoryId ? cat : undefined, receiver: q.receiver || undefined, limit: Number.isFinite(lim) ? lim : undefined }),
    })
  })
  .get('/analytics/v2/cash/returns', (c) => {
    const ctx = ctxOf(c)
    const lim = Number(c.req.query('limit'))
    return c.json({ meta: meta(ctx), ...cashReturns(db, ctx, { limit: Number.isFinite(lim) ? lim : undefined }) })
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
    try {
      const client = clientForStore(db, body.data.storeUuid)
      const fromIso = formatDateWithTime(new Date(`${body.data.from}T00:00:00`), false)
      const toIso = formatDateWithTime(new Date(`${body.data.to}T23:59:59`), true)
      const result = await backfillCashDocuments(db, body.data.storeUuid, fromIso, toIso, client)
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
