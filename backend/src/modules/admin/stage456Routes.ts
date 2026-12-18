import { Hono } from 'hono'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { featureFlagEnabled } from '../../lib/featureFlags'
import { getMigrationStatus } from '../../db/migrate'
import { stockExceptions } from './stockSignals'

const requireFlag = (key: Parameters<typeof featureFlagEnabled>[1]) => { if (!featureFlagEnabled(db, key)) throw bad(`feature disabled: ${key}`, 403) }
const now = () => Date.now()

export const adminStage456Routes = new Hono()
  .get('/kds/board', (c) => {
    requireFlag('FEATURE_ORDERS_KDS_V2')
    const storeUuid = c.req.query('storeUuid') ?? ''
    const t = now()
    const kitchen = storeUuid
      ? db.prepare(`SELECT id, queue_number AS queueNumber, status, source, created_at AS createdAt, seen_at AS seenAt, done_at AS doneAt, items_json AS itemsJson FROM kitchen_orders WHERE store_uuid=? AND status IN ('new','seen','in_progress') ORDER BY created_at`).all(storeUuid)
      : db.prepare(`SELECT id, queue_number AS queueNumber, status, source, created_at AS createdAt, seen_at AS seenAt, done_at AS doneAt, items_json AS itemsJson FROM kitchen_orders WHERE status IN ('new','seen','in_progress') ORDER BY created_at LIMIT 200`).all()
    const rows: Array<Record<string, unknown> & { status: string; createdAt: number; overdue: boolean }> = (kitchen as Array<Record<string, unknown>>).map((r) => ({
      ...r,
      status: String(r.status ?? ''),
      createdAt: Number(r.createdAt ?? t),
      ageSec: Math.max(0, Math.round((t - Number(r.createdAt ?? t)) / 1000)),
      overdue: t - Number(r.createdAt ?? t) > 5 * 60_000,
    }))
    return c.json({ ok: true, generatedAt: t, counts: { total: rows.length, new: rows.filter((r) => r.status === 'new').length, inProgress: rows.filter((r) => r.status === 'in_progress').length, overdue: rows.filter((r) => r.overdue).length }, rows })
  })
  .get('/crm/rfm', (c) => {
    requireFlag('FEATURE_CRM_V2')
    const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 90) || 90))
    const since = now() - days * 86_400_000
    const rows = db.prepare(`SELECT r.card_id AS cardId, COUNT(*) AS visits, COALESCE(SUM(r.net_kop),0) AS revenueKop, MAX(r.closed_at) AS lastAt,
      u.id AS userId, u.nickname
      FROM sales_receipts r LEFT JOIN users u ON u.card_id = r.card_id
      WHERE r.type='SELL' AND r.card_id IS NOT NULL AND r.closed_at>=?
      GROUP BY r.card_id ORDER BY revenueKop DESC LIMIT 500`).all(since) as Array<Record<string, unknown>>
    const scored = rows.map((r) => {
      const visits = Number(r.visits ?? 0), rev = Number(r.revenueKop ?? 0); const last = Number(r.lastAt ?? 0)
      const recencyDays = last ? Math.floor((now() - last) / 86_400_000) : 999
      const rScore = recencyDays <= 14 ? 3 : recencyDays <= 45 ? 2 : 1
      const fScore = visits >= 4 ? 3 : visits >= 2 ? 2 : 1
      const mScore = rev >= 200_000 ? 3 : rev >= 50_000 ? 2 : 1
      const segment = rScore >= 2 && fScore >= 2 && mScore >= 2 ? 'VIP' : rScore >= 2 ? 'active' : 'at_risk'
      return { ...r, recencyDays, rScore, fScore, mScore, segment }
    })
    const segments = scored.reduce<Record<string, number>>((acc, r) => { acc[String(r.segment)] = (acc[String(r.segment)] ?? 0) + 1; return acc }, {})
    return c.json({ ok: true, days, total: scored.length, segments, rows: scored.slice(0, 200) })
  })
  .get('/integration/readiness', (c) => {
    requireFlag('FEATURE_GRISHA_TOOLS_V2')
    const t = now()
    const outbox = db.prepare(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING'`).get() as { n: number }
    const outboxErr = db.prepare(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING' AND last_error IS NOT NULL`).get() as { n: number }
    const stale = db.prepare(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING' AND next_at < ?`).get(t - 5 * 60_000) as { n: number }
    const signals = stockExceptions(db as never)
    return c.json({ ok: true, generatedAt: t, migration: getMigrationStatus(), outbox: { pending: Number(outbox.n ?? 0), errors: Number(outboxErr.n ?? 0), stale: Number(stale.n ?? 0) }, stockWarnings: signals.length, contracts: { mode: 'contract-tests', runtimeVerified: false, note: 'проверяется отдельными contract/device тестами' } })
  })
