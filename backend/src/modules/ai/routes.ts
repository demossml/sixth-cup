import { Hono } from 'hono'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { runAssistantTurn } from './runtime'
import { redactSecrets } from './security'
import { approveAiProposal, listAiProposals, rejectAiProposal } from './proposals'

function roleOf(c: { get: (k: string) => unknown }): string { return String(c.get('adminRole' as never) ?? '') }
export const adminAiV2 = new Hono()
  .get('/ai/threads', (c) => {
    const rows = db.prepare(`SELECT id, title, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt FROM ai_threads ORDER BY updated_at DESC LIMIT 100`).all()
    return c.json({ threads: rows })
  })
  .get('/ai/threads/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid thread id', 400)
    const thread = db.prepare(`SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM ai_threads WHERE id=?`).get(id)
    if (!thread) throw bad('thread not found', 404)
    const messages = db.prepare(`SELECT id, role, content, created_at AS createdAt FROM ai_messages WHERE thread_id=? ORDER BY id`).all(id).map((m: any) => ({ ...m, content: redactSecrets(m.content) }))
    const toolRuns = db.prepare(`SELECT r.id, r.turn_id AS turnId, r.tool_name AS toolName, r.mode, r.ok, r.error_text AS error, r.duration_ms AS durationMs, r.created_at AS createdAt FROM ai_tool_runs r LEFT JOIN ai_turns t ON t.id=r.turn_id WHERE t.thread_id=? ORDER BY r.id DESC LIMIT 100`).all(id)
    return c.json({ thread, messages, toolRuns })
  })
  .post('/ai/chat', async (c) => {
    if (roleOf(c) === 'viewer') throw bad('Read-only', 403)
    const parsed = z.object({
      threadId: z.number().int().positive().nullable().optional(),
      message: z.string().min(1).max(4000),
      storeUuids: z.array(z.string().min(1)).max(20).optional(),
    }).safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw bad('message required', 400)
    const r = await runAssistantTurn(db, { threadId: parsed.data.threadId ?? null, message: parsed.data.message, storeUuids: parsed.data.storeUuids, createdBy: roleOf(c) || 'admin' })
    return c.json({ ok: true, ...r })
  })

  .get('/ai/proposals', (c) => c.json({ proposals: listAiProposals(db, c.req.query('status') ?? null) }))
  .post('/ai/proposals/:id/approve', (c) => {
    if (roleOf(c) === 'viewer' || roleOf(c) === 'accountant') throw bad('Only owner/manager can approve', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid proposal id', 400)
    return c.json({ ok: true, ...approveAiProposal(db, id, roleOf(c) || 'admin') })
  })
  .post('/ai/proposals/:id/reject', (c) => {
    if (roleOf(c) === 'viewer') throw bad('Read-only', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid proposal id', 400)
    return c.json({ ok: true, ...rejectAiProposal(db, id, roleOf(c) || 'admin') })
  })
