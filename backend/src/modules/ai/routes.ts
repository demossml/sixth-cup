import { Hono } from 'hono'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { runAssistantTurn } from './runtime'
import { redactSecrets } from './security'
import { approveAiProposal, listAiProposals, rejectAiProposal, undoAiProposal } from './proposals'
import { checkRateLimit } from './rateLimit'
import { transcribeAudio } from './stt'
import { scanInjection } from './security'
import { extractDocumentText } from './documents'
import { redactPii } from './pii'

function roleOf(c: { get: (k: string) => unknown }): string { return String(c.get('adminRole' as never) ?? '') }
export const adminAiV2 = new Hono()
  .get('/ai/threads', (c) => {
    const role = roleOf(c)
    const rows = role === 'owner' ? db.prepare(`SELECT id, title, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt FROM ai_threads ORDER BY updated_at DESC LIMIT 100`).all() : db.prepare(`SELECT id, title, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt FROM ai_threads WHERE owner_id=? ORDER BY updated_at DESC LIMIT 100`).all(role)
    return c.json({ threads: rows })
  })
  .get('/ai/threads/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid thread id', 400)
    const thread = db.prepare(`SELECT id, title, created_at AS createdAt, updated_at AS updatedAt, owner_id AS ownerId FROM ai_threads WHERE id=?`).get(id) as any
    if (!thread) throw bad('thread not found', 404)
    if (roleOf(c) !== 'owner' && thread.ownerId !== roleOf(c)) throw bad('thread not found', 404)
    const messages = db.prepare(`SELECT id, role, content, created_at AS createdAt FROM ai_messages WHERE thread_id=? ORDER BY id`).all(id).map((m: any) => ({ ...m, content: redactSecrets(m.content) }))
    const toolRuns = db.prepare(`SELECT r.id, r.turn_id AS turnId, r.tool_name AS toolName, r.mode, r.ok, r.error_text AS error, r.duration_ms AS durationMs, r.created_at AS createdAt FROM ai_tool_runs r LEFT JOIN ai_turns t ON t.id=r.turn_id WHERE t.thread_id=? ORDER BY r.id DESC LIMIT 100`).all(id)
    return c.json({ thread, messages, toolRuns })
  })
  .post('/ai/chat', async (c) => {
    if (roleOf(c) === 'viewer') throw bad('Read-only', 403)
    const rl = checkRateLimit(`ai-chat:${roleOf(c)}`, 20, 60_000)
    if (!rl.allowed) { c.header('Retry-After', String(rl.retryAfterSec)); throw bad('rate_limited', 429) }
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
  .get('/ai/notifications', (c) => c.json({ notifications: db.prepare(`SELECT id, kind, title, body, store_uuid AS storeUuid, read_at AS readAt, created_at AS createdAt FROM ai_notifications WHERE read_at IS NULL ORDER BY id DESC LIMIT 50`).all() }))
  .post('/ai/notifications/:id/read', (c) => { const id = Number(c.req.param('id')); if (!Number.isInteger(id)) throw bad('invalid id', 400); db.prepare(`UPDATE ai_notifications SET read_at=? WHERE id=?`).run(Date.now(), id); return c.json({ ok: true }) })
  .post('/ai/documents/extract', async (c) => {
    if (roleOf(c) === 'viewer') throw bad('Read-only', 403)
    const rl = checkRateLimit(`ai-docs:${roleOf(c) || 'admin'}`, 20, 60_000)
    if (!rl.allowed) { c.header('Retry-After', String(rl.retryAfterSec)); throw bad('rate_limited', 429) }
    const form = await c.req.formData().catch(() => null)
    const file = form?.get('file')
    if (!file || typeof file === 'string') throw bad('file required', 400)
    const blob = file as Blob
    if (blob.size > 20 * 1024 * 1024) throw bad('file_too_large', 400)
    const name = (file as File).name || 'document.pdf'
    const r = await extractDocumentText(blob, name)
    const safeText = await redactPii(r.text)
    if (scanInjection(safeText, 'document').blocked) throw bad('injection_blocked', 400)
    return c.json({ ok: true, ...r, text: safeText.slice(0, 200000) })
  })
  .post('/ai/voice/transcribe', async (c) => {
    if (roleOf(c) === 'viewer') throw bad('Read-only', 403)
    const rl = checkRateLimit(`ai-voice:${roleOf(c) || 'admin'}`, 20, 60_000)
    if (!rl.allowed) { c.header('Retry-After', String(rl.retryAfterSec)); throw bad('rate_limited', 429) }
    const form = await c.req.formData().catch(() => null)
    const file = form?.get('audio')
    if (!file || typeof file === 'string') throw bad('audio required', 400)
    const blob = file as Blob
    if (blob.size > 10 * 1024 * 1024) throw bad('audio_too_large', 400)
    const durationSec = Number(form?.get('durationSec') ?? 0)
    if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 60) throw bad('audio_too_long', 400)
    const started = Date.now()
    try {
      const r = await transcribeAudio(blob, { mime: blob.type || 'audio/webm', durationSec })
      const safeTranscript = await redactPii(r.text)
      if (scanInjection(safeTranscript, 'voice').blocked) throw bad('injection_blocked', 400)
      r.text = safeTranscript
      db.prepare(`INSERT INTO ai_stt_jobs(user_id, store_uuid, status, provider, model, duration_ms, latency_ms, created_at) VALUES(?,?,?,?,?,?,?,?)`).run(roleOf(c) || 'admin', null, 'ok', r.provider, r.model, Math.round(durationSec * 1000), r.latencyMs, Date.now())
      return c.json({ ok: true, text: r.text, provider: r.provider, model: r.model, latencyMs: r.latencyMs })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      db.prepare(`INSERT INTO ai_stt_jobs(user_id, store_uuid, status, provider, model, duration_ms, latency_ms, error_code, created_at) VALUES(?,?,?,?,?,?,?,?,?)`).run(roleOf(c) || 'admin', null, 'error', 'gigaam', null, Math.round(durationSec * 1000), Date.now() - started, msg.slice(0, 120), Date.now())
      throw e
    }
  })
  .post('/ai/proposals/:id/approve', (c) => {
    if (roleOf(c) === 'viewer' || roleOf(c) === 'accountant') throw bad('Only owner/manager can approve', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid proposal id', 400)
    return c.json({ ok: true, ...approveAiProposal(db, id, roleOf(c) || 'admin') })
  })
  .post('/ai/proposals/:id/undo', (c) => {
    if (roleOf(c) === 'viewer' || roleOf(c) === 'accountant') throw bad('Only owner/manager can undo', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid proposal id', 400)
    return c.json({ ok: true, ...undoAiProposal(db, id, roleOf(c) || 'admin') })
  })
  .post('/ai/proposals/:id/reject', (c) => {
    if (roleOf(c) === 'viewer' || roleOf(c) === 'accountant') throw bad('Only owner/manager can reject', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id)) throw bad('invalid proposal id', 400)
    return c.json({ ok: true, ...rejectAiProposal(db, id, roleOf(c) || 'admin') })
  })
