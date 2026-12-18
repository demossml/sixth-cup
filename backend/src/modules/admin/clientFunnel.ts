import { Hono } from 'hono'
import { db } from '../../db'

const FUNNEL = ['view_menu', 'open_product', 'add_to_cart', 'start_checkout', 'pay_started', 'order_created']

export const adminClientFunnel = new Hono().get('/analytics/v2/client-funnel', (c) => {
  const days = Math.max(1, Math.min(90, Number(c.req.query('days') || 7)))
  const since = Date.now() - days * 86_400_000
  const rows = db.prepare(`SELECT event, COUNT(*) AS count, COUNT(DISTINCT session_id) AS sessions
    FROM client_analytics_events WHERE created_at >= ? GROUP BY event ORDER BY count DESC`).all(since) as Array<{ event: string; count: number; sessions: number }>
  const byEvent = new Map(rows.map((r) => [r.event, r]))
  const funnel = FUNNEL.map((event, i) => {
    const count = Number(byEvent.get(event)?.count ?? 0)
    const prev = i === 0 ? count : Number(byEvent.get(FUNNEL[i - 1])?.count ?? 0)
    return { event, count, conversion: prev > 0 ? Math.round((count / prev) * 1000) / 10 : 0 }
  })
  return c.json({ ok: true, days, rows, funnel })
})
