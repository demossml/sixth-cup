import type Database from 'better-sqlite3'
import { createHash, randomBytes } from 'node:crypto'
import { redactSecrets } from './security'

export function newCorrelationId(): string {
  return `ai_${randomBytes(8).toString('hex')}`
}
export function localHash(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 32)
}
export function startTurn(db: Database.Database, input: { threadId: number | null; model?: string | null }): { id: number; correlationId: string } {
  const correlationId = newCorrelationId()
  const info = db.prepare(`INSERT INTO ai_turns(thread_id, correlation_id, model, status, created_at) VALUES(?,?,?, 'running', ?)`).run(input.threadId, correlationId, input.model ?? null, Date.now())
  return { id: Number(info.lastInsertRowid), correlationId }
}
export function finishTurn(db: Database.Database, id: number, input: { status?: string; error?: string | null; inputTokens?: number | null; outputTokens?: number | null } = {}): void {
  try {
    db.prepare(`UPDATE ai_turns SET status=?, error_text=?, input_tokens=?, output_tokens=?, finished_at=? WHERE id=?`).run(input.status ?? 'ok', input.error ?? null, input.inputTokens ?? null, input.outputTokens ?? null, Date.now(), id)
  } catch { /* trace must not break answer */ }
}
export function recordToolRun(db: Database.Database, input: { turnId: number | null; correlationId?: string | null; user?: string | null; tokenId?: number | null; storeUuid?: string | null; toolName: string; mode: 'read' | 'propose'; args: unknown; result: unknown; ok: boolean; error?: string | null; durationMs: number }): void {
  try {
    const clip = (v: unknown) => { const s = JSON.stringify(v ?? null); return s.length > 4000 ? s.slice(0, 4000) + '…' : s }
    db.prepare(`INSERT INTO ai_tool_runs(turn_id, tool_name, mode, args_json, result_json, ok, error_text, duration_ms, created_at, correlation_id, user_id, token_id, store_uuid) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(input.turnId, input.toolName, input.mode, clip(input.args), clip(input.result), input.ok ? 1 : 0, input.error ? redactSecrets(input.error) : null, input.durationMs, Date.now(), input.correlationId ?? null, input.user ?? null, input.tokenId ?? null, input.storeUuid ?? null)
  } catch { /* ignore */ }
}
