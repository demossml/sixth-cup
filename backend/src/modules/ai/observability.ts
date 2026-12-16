import type Database from 'better-sqlite3'
import { createHash, randomBytes } from 'node:crypto'
import { redactSecrets } from './security'

export function newCorrelationId(): string {
  return `ai_${randomBytes(8).toString('hex')}`
}
export function localHash(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 32)
}
export function startTurn(db: Database.Database, input: { threadId: number | null; model?: string | null; userId?: string | null; storeUuid?: string | null }): { id: number; correlationId: string } {
  const correlationId = newCorrelationId()
  const info = db.prepare(`INSERT INTO ai_turns(thread_id, correlation_id, model, status, created_at, user_id, store_uuid) VALUES(?,?,?, 'running', ?, ?, ?)`).run(input.threadId, correlationId, input.model ?? null, Date.now(), input.userId ?? null, input.storeUuid ?? null)
  return { id: Number(info.lastInsertRowid), correlationId }
}
export function finishTurn(db: Database.Database, id: number, input: { status?: string; error?: string | null; inputTokens?: number | null; outputTokens?: number | null; cacheHitTokens?: number | null; cacheMissTokens?: number | null; userId?: string | null; storeUuid?: string | null } = {}): void {
  try {
    db.prepare(`UPDATE ai_turns SET status=?, error_text=?, input_tokens=?, output_tokens=?, cache_hit_tokens=?, cache_miss_tokens=?, finished_at=? WHERE id=?`).run(input.status ?? 'ok', input.error ?? null, input.inputTokens ?? null, input.outputTokens ?? null, input.cacheHitTokens ?? null, input.cacheMissTokens ?? null, Date.now(), id)
    langfuseSend('trace-create', { id: String(id), name: 'grisha.turn', timestamp: new Date().toISOString(), metadata: { status: input.status ?? 'ok', inputTokens: input.inputTokens ?? 0, outputTokens: input.outputTokens ?? 0 } })
    const day = new Date().toISOString().slice(0, 10)
    if (input.userId != null) {
      const cost = 0
      db.prepare(`INSERT INTO ai_usage_daily(scope_kind, scope_id, day, input_tokens, output_tokens, cost_kop, requests) VALUES('user',?,?,?,?,?,1) ON CONFLICT(scope_kind, scope_id, day) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens, cost_kop=cost_kop+excluded.cost_kop, requests=requests+1`).run(input.userId, day, input.inputTokens ?? 0, input.outputTokens ?? 0, cost)
    }
    if (input.storeUuid != null) {
      db.prepare(`INSERT INTO ai_usage_daily(scope_kind, scope_id, day, input_tokens, output_tokens, cost_kop, requests) VALUES('store',?,?,?,?,?,1) ON CONFLICT(scope_kind, scope_id, day) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens, cost_kop=cost_kop+excluded.cost_kop, requests=requests+1`).run(input.storeUuid, day, input.inputTokens ?? 0, input.outputTokens ?? 0, 0)
    }
  } catch { /* trace must not break answer */ }
}
export function recordToolRun(db: Database.Database, input: { turnId: number | null; correlationId?: string | null; user?: string | null; tokenId?: number | null; storeUuid?: string | null; toolName: string; mode: 'read' | 'propose'; args: unknown; result: unknown; ok: boolean; error?: string | null; durationMs: number }): void {
  try {
    const clip = (v: unknown) => { const s = JSON.stringify(v ?? null); return s.length > 4000 ? s.slice(0, 4000) + '…' : s }
    db.prepare(`INSERT INTO ai_tool_runs(turn_id, tool_name, mode, args_json, result_json, ok, error_text, duration_ms, created_at, correlation_id, user_id, token_id, store_uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(input.turnId, input.toolName, input.mode, clip(input.args), clip(input.result), input.ok ? 1 : 0, input.error ? redactSecrets(input.error) : null, input.durationMs, Date.now(), input.correlationId ?? null, input.user ?? null, input.tokenId ?? null, input.storeUuid ?? null)
  } catch { /* ignore */ }
  langfuseSend('span-create', { id: `${input.correlationId ?? 'mcp'}-${Date.now()}`, traceId: input.correlationId ?? 'mcp', name: `tool.${input.toolName}`, startTime: new Date(Date.now() - input.durationMs).toISOString(), endTime: new Date().toISOString(), metadata: { ok: input.ok, durationMs: input.durationMs } })
}

function langfuseEnabled(): boolean {
  return !!(process.env.LANGFUSE_HOST && process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY)
}
function langfuseSend(type: string, body: Record<string, unknown>): void {
  if (!langfuseEnabled()) return
  try {
    const host = String(process.env.LANGFUSE_HOST).replace(/\/$/, '')
    const auth = Buffer.from(`${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`).toString('base64')
    const event = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, type, timestamp: new Date().toISOString(), body }
    void fetch(`${host}/api/public/ingestion`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` }, body: JSON.stringify({ batch: [event] }),
    }).catch(() => undefined)
  } catch { /* observability exporter must never break request */ }
}
