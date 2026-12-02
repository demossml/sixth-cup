/** Аналитика v2: /api/admin/analytics/v2/*. Только чтение. Монтируется в adminRoutes (та же авторизация). */
import { Hono } from 'hono'
import { z } from 'zod'
import { db } from '../../../db'
import { bad } from '../../../lib/errors'
import { buildCtx, type Ctx } from './query'
import { DEFINITIONS, heatmap, products, quality, stores, summary, timeseries } from './reports'
import { getDayStartHour, setDayStartHour } from './settings'
import { backfillFromRaw } from './backfill'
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
