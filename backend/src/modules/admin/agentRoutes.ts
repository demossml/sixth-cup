import { Hono } from 'hono'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { createAgentToken, listAgentTokens, revokeAgentToken } from '../agent/tokens'
import { approveProposal, getProposal, listProposals, rejectProposal } from '../agent/proposals'

function roleOf(c: { get: (k: string) => unknown }): string {
  return String(c.get('adminRole' as never) || 'owner')
}
function requireHumanWrite(c: { get: (k: string) => unknown }) {
  const role = roleOf(c)
  if (role !== 'owner' && role !== 'manager') throw bad('Insufficient role', 403)
}

export const adminAgentRoutes = new Hono()
  .post('/agent/tokens', async (c) => {
    requireHumanWrite(c)
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
    const res = createAgentToken(db, {
      name: String(body.name ?? ''),
      scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : ['timesheet:read','timesheet:propose','timesheet:proposals:read','stores:read','sales:read'],
      storeUuids: Array.isArray(body.storeUuids) ? body.storeUuids.map(String) : [],
      expiresInDays: body.expiresInDays == null ? null : Number(body.expiresInDays),
      createdBy: roleOf(c),
    })
    return c.json({ ok: true, token: res.token, id: res.id, name: res.name, scopes: res.scopes, storeUuids: res.storeUuids, expiresAt: res.expiresAt }, 201)
  })
  .get('/agent/tokens', (c) => c.json({ ok: true, tokens: listAgentTokens(db) }))
  .post('/agent/tokens/:id/revoke', (c) => {
    requireHumanWrite(c)
    const ok = revokeAgentToken(db, Number(c.req.param('id')))
    if (!ok) throw bad('token not found or already revoked', 404)
    return c.json({ ok: true })
  })
  .get('/timesheet/proposals', (c) => {
    const rows = listProposals(db, {
      status: c.req.query('status') || null,
      storeUuid: c.req.query('storeUuid') || null,
      month: c.req.query('month') || null,
      limit: Number(c.req.query('limit') ?? 100),
    })
    return c.json({ ok: true, proposals: rows })
  })
  .get('/timesheet/proposals/:id', (c) => {
    const p = getProposal(db, Number(c.req.param('id')))
    if (!p) throw bad('proposal not found', 404)
    return c.json({ ok: true, proposal: p })
  })
  .post('/timesheet/proposals/:id/approve', (c) => {
    requireHumanWrite(c)
    const p = approveProposal(db, Number(c.req.param('id')), roleOf(c))
    return c.json({ ok: true, proposal: p })
  })
  .post('/timesheet/proposals/:id/reject', async (c) => {
    requireHumanWrite(c)
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
    const p = rejectProposal(db, Number(c.req.param('id')), roleOf(c), body.note == null ? null : String(body.note))
    return c.json({ ok: true, proposal: p })
  })
