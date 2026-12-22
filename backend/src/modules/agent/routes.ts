import { Hono } from 'hono'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { log } from '../../lib/logBuffer'
import { buildTimesheet, validDay, validMonth } from '../staff/timesheet'
import { listPayRates } from '../staff/payroll'
import { verifyAgentToken, type AgentToken } from './tokens'
import { createProposal, getProposal, listProposals, withdrawProposal } from './proposals'
import { sellerSalesRating } from './salesSellers'

type Env = { Variables: { agent: AgentToken } }
type Obj = Record<string, unknown>

const rate = new Map<string, { window: number; count: number }>()
function hitRate(key: string, limit: number): boolean {
  const now = Date.now()
  const cur = rate.get(key)
  if (!cur || now - cur.window >= 60_000) {
    rate.set(key, { window: now, count: 1 })
    return true
  }
  cur.count += 1
  return cur.count <= limit
}

function requireScope(agent: AgentToken, scope: string) {
  if (!agent.scopes.includes(scope)) throw bad(`scope required: ${scope}`, 403)
}
function requireAnyScope(agent: AgentToken, scopes: string[]) {
  if (!scopes.some((scope) => agent.scopes.includes(scope))) throw bad(`scope required: ${scopes.join(' or ')}`, 403)
}
function requireStore(agent: AgentToken, storeUuid: string | null | undefined): string {
  if (!storeUuid) throw bad('storeUuid required', 400)
  if (!agent.storeUuids.includes(storeUuid)) throw bad('store is not allowed for this token', 403)
  return storeUuid
}
function allowedStores(agent: AgentToken) {
  if (!agent.storeUuids.length) return []
  const ph = agent.storeUuids.map(() => '?').join(',')
  return db.prepare(
    `SELECT e.store_uuid AS uuid, COALESCE(s.name, e.name, e.store_uuid) AS name, s.timezone AS timezone
       FROM evotor_stores e LEFT JOIN stores s ON s.id=e.local_store_id
      WHERE e.store_uuid IN (${ph}) ORDER BY name`,
  ).all(...agent.storeUuids) as { uuid: string; name: string; timezone?: string | null }[]
}

export const agentRoutes = new Hono<Env>()

agentRoutes.use('*', async (c, next) => {
  const raw = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  const agent = verifyAgentToken(db, raw)
  if (!agent) return c.json({ ok: false, error: 'unauthorized', message: 'Invalid or expired agent token' }, 401)
  const limit = c.req.method === 'GET' || c.req.method === 'HEAD' ? 60 : 10
  if (!hitRate(`agent:${agent.id}`, limit)) return c.json({ ok: false, error: 'rate_limit', message: 'Too many requests' }, 429)
  c.set('agent', agent)
  log.info('agent api request', { token: agent.id, method: c.req.method, path: c.req.path })
  await next()
})

agentRoutes.get('/me', (c) => {
  const a = c.get('agent')
  return c.json({ ok: true, name: a.name, scopes: a.scopes, stores: allowedStores(a), expiresAt: a.expiresAt })
})

agentRoutes.get('/stores', (c) => {
  const a = c.get('agent')
  requireScope(a, 'stores:read')
  return c.json({ ok: true, stores: allowedStores(a) })
})

agentRoutes.get('/openapi.json', (c) => {
  const a = c.get('agent')
  return c.json({
    openapi: '3.0.3',
    info: { title: '6.7 Coffee Agent Timesheet API', version: '1.0.0' },
    servers: [{ url: '/api/agent/v1' }],
    security: [{ bearerAuth: [] }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    paths: {
      '/me': { get: { summary: 'Token info and scopes' } },
      '/stores': { get: { summary: 'Allowed stores' } },
      '/timesheet': { get: { summary: 'Read timesheet', parameters: [
        { name: 'storeUuid', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'month', in: 'query', required: true, schema: { type: 'string', example: '2026-12' } },
        { name: 'day', in: 'query', schema: { type: 'string' } },
        { name: 'staffId', in: 'query', schema: { type: 'integer' } },
      ] } },
      '/timesheet/periods': { get: { summary: 'Periods and statuses' } },
      '/timesheet/rates': { get: { summary: 'Pay rates' } },
      '/timesheet/export': { get: { summary: 'Export timesheet JSON/CSV' } },
      '/timesheet/proposals': { get: { summary: 'List proposals' }, post: { summary: 'Create proposal (does not mutate timesheet)' } },
      '/timesheet/proposals/{id}': { get: { summary: 'Proposal detail' } },
      '/timesheet/proposals/{id}/withdraw': { post: { summary: 'Withdraw pending proposal' } },
      '/sales/sellers': { get: { summary: 'Seller sales rating: total sales, dessert sales, loyalty-card sales, bank-card sales', parameters: [
        { name: 'storeUuid', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'month', in: 'query', required: false, schema: { type: 'string', example: '2026-12' } },
      ] } },
    },
    'x-token-name': a.name,
  })
})

agentRoutes.get('/timesheet', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:read')
  const storeUuid = requireStore(a, c.req.query('storeUuid'))
  const month = String(c.req.query('month') || '')
  if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
  const day = c.req.query('day') ? String(c.req.query('day')) : null
  if (day && !validDay(day)) throw bad('day must be YYYY-MM-DD', 400)
  const staffId = c.req.query('staffId') ? Number(c.req.query('staffId')) : null
  const ts = buildTimesheet(db, { storeUuid, month, staffId: Number.isInteger(staffId) ? staffId : null })
  const filterDay = <T extends { day?: string }>(rows: T[]) => day ? rows.filter((r) => r.day === day) : rows
  return c.json({
    ok: true,
    schemaVersion: 1,
    month, storeUuid, storeName: ts.storeName, timezone: ts.timezone, dayStartHour: ts.dayStartHour,
    employees: ts.employees,
    planned: filterDay(ts.planned),
    rawActual: filterDay(ts.rawActual),
    actual: filterDay(ts.actual),
    reconciliation: filterDay(ts.reconciliation),
    mismatches: filterDay(ts.mismatches),
    published: ts.published,
    summary: ts.summary,
  })
})

agentRoutes.get('/sales/sellers', (c) => {
  const a = c.get('agent')
  requireAnyScope(a, ['sales:read', 'timesheet:read'])
  const storeUuid = requireStore(a, c.req.query('storeUuid'))
  const monthRaw = c.req.query('month') ? String(c.req.query('month')) : ''
  if (monthRaw && !validMonth(monthRaw)) throw bad('month must be YYYY-MM', 400)
  const fromDay = c.req.query('from') ? String(c.req.query('from')) : ''
  const toDay = c.req.query('to') ? String(c.req.query('to')) : ''
  for (const d of [fromDay, toDay]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('from/to must be YYYY-MM-DD', 400)
  return c.json(sellerSalesRating(db, { storeUuid, ...(fromDay || toDay ? { fromDay: fromDay || toDay, toDay: toDay || fromDay } : monthRaw ? { month: monthRaw } : {}) }))
})

agentRoutes.get('/timesheet/periods', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:read')
  const storeUuid = requireStore(a, c.req.query('storeUuid'))
  const year = String(c.req.query('year') || new Date().getFullYear())
  const rows = db.prepare(`SELECT * FROM timesheet_periods WHERE store_uuid=? AND period_start LIKE ? ORDER BY period_start, id`).all(storeUuid, `${year}%`) as Array<Record<string, unknown>>
  return c.json({ ok: true, periods: rows })
})

agentRoutes.get('/timesheet/rates', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:read')
  const storeUuid = requireStore(a, c.req.query('storeUuid'))
  return c.json({ ok: true, rates: listPayRates(db, storeUuid) })
})

agentRoutes.get('/timesheet/export', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:read')
  const storeUuid = requireStore(a, c.req.query('storeUuid'))
  const month = String(c.req.query('month') || '')
  if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
  const ts = buildTimesheet(db, { storeUuid, month })
  if (String(c.req.query('format') || 'json').toLowerCase() === 'csv') {
    const lines = ['staffId,employee,day,planStatus,planStart,planEnd,actualMinutes,effectiveMinutes']
    const plan = new Map(ts.planned.map((p) => [`${p.staffId}|${p.day}`, p]))
    const rec = new Map(ts.reconciliation.map((r) => [`${r.staffId}|${r.day}`, r]))
    for (const key of new Set([...plan.keys(), ...rec.keys()])) {
      const p = plan.get(key); const r = rec.get(key); const [sid, day] = key.split('|')
      lines.push([sid, p?.employeeName ?? r?.employeeName ?? '', day, p?.status ?? '', p?.start ?? '', p?.end ?? '', r?.actualMinutes ?? 0, r?.actualMinutes ?? 0].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    }
    return c.text(lines.join('\n'), 200, { 'content-type': 'text/csv; charset=utf-8' })
  }
  return c.json({ ok: true, schemaVersion: 1, month, storeUuid, storeName: ts.storeName, planned: ts.planned, rawActual: ts.rawActual, actual: ts.actual, reconciliation: ts.reconciliation })
})

agentRoutes.post('/timesheet/proposals', async (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:propose')
  let body: Obj
  try { body = await c.req.json() as Obj } catch { throw bad('invalid json', 400) }
  const storeUuid = requireStore(a, typeof body.storeUuid === 'string' ? body.storeUuid : null)
  const month = String(body.month ?? '')
  if (!validMonth(month)) throw bad('month must be YYYY-MM', 400)
  const result = createProposal(db, {
    tokenId: a.id, storeUuid, month,
    title: String(body.title ?? ''), summary: body.summary == null ? null : String(body.summary), reason: body.reason == null ? null : String(body.reason),
    baseStateHash: body.baseStateHash == null ? null : String(body.baseStateHash),
    changes: Array.isArray(body.changes) ? body.changes as Obj[] : [],
  })
  if (result.stale) return c.json({ ok: false, error: 'stale_state', message: 'Timesheet changed; re-read and create a new proposal', currentStateHash: result.currentHash }, 409)
  return c.json({ ok: true, proposalId: result.id, status: result.status, diff: result.diff, baseStateHash: result.baseStateHash, expiresAt: result.expiresAt }, 201)
})

agentRoutes.get('/timesheet/proposals', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:proposals:read')
  const rows = listProposals(db, {
    tokenId: a.id, status: c.req.query('status') || null, storeUuid: c.req.query('storeUuid') || null,
    month: c.req.query('month') || null, limit: Number(c.req.query('limit') ?? 50),
  })
  return c.json({ ok: true, proposals: rows })
})

agentRoutes.get('/timesheet/proposals/:id', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:proposals:read')
  const p = getProposal(db, Number(c.req.param('id')), a.id)
  if (!p) throw bad('proposal not found', 404)
  return c.json({ ok: true, proposal: p })
})

agentRoutes.post('/timesheet/proposals/:id/withdraw', (c) => {
  const a = c.get('agent')
  requireScope(a, 'timesheet:propose')
  const ok = withdrawProposal(db, Number(c.req.param('id')), a.id)
  if (!ok) throw bad('proposal not found or not pending', 404)
  return c.json({ ok: true })
})
