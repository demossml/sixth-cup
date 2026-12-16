import type Database from 'better-sqlite3'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { bad } from '../../lib/errors'

export type AgentToken = {
  id: number
  name: string
  scopes: string[]
  storeUuids: string[]
  expiresAt: number | null
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function createAgentToken(db: Database.Database, input: {
  name: string
  scopes: string[]
  storeUuids: string[]
  expiresInDays?: number | null
  createdBy?: string
}): { id: number; token: string; name: string; scopes: string[]; storeUuids: string[]; expiresAt: number | null } {
  const name = input.name.trim()
  if (!name) throw bad('name required', 400)
  const scopes = [...new Set(input.scopes.map((s) => s.trim()).filter(Boolean))]
  const allowed = new Set(['timesheet:read','timesheet:propose','timesheet:proposals:read','payroll:read','stores:read','mcp:read','mcp:propose'])
  if (!scopes.length || scopes.some((s) => !allowed.has(s))) throw bad('invalid scopes', 400)
  const storeUuids = [...new Set(input.storeUuids.map((s) => s.trim()).filter(Boolean))]
  if (!storeUuids.length) throw bad('storeUuids required', 400)
  const token = `agt_${randomBytes(32).toString('base64url')}`
  const now = Date.now()
  const expiresAt = input.expiresInDays && input.expiresInDays > 0 ? now + input.expiresInDays * 86400_000 : null
  const info = db.prepare(
    `INSERT INTO agent_api_tokens(name, token_hash, scopes_json, store_uuids_json, active, expires_at, created_by, created_at)
     VALUES(?,?,?,?,1,?,?,?)`,
  ).run(name, hashAgentToken(token), JSON.stringify(scopes), JSON.stringify(storeUuids), expiresAt, input.createdBy ?? 'admin', now)
  return { id: Number(info.lastInsertRowid), token, name, scopes, storeUuids, expiresAt }
}

export function listAgentTokens(db: Database.Database) {
  const rows = db.prepare(`SELECT id, name, scopes_json, store_uuids_json, active, expires_at, created_by, created_at, last_used_at, revoked_at FROM agent_api_tokens ORDER BY id DESC`).all() as Array<Record<string, unknown>>
  return rows.map((r) => ({
    id: r.id, name: r.name, scopes: JSON.parse(String(r.scopes_json || '[]')), storeUuids: JSON.parse(String(r.store_uuids_json || '[]')),
    active: Boolean(r.active), expiresAt: r.expires_at, createdBy: r.created_by, createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
  }))
}

export function revokeAgentToken(db: Database.Database, id: number): boolean {
  const r = db.prepare(`UPDATE agent_api_tokens SET active=0, revoked_at=? WHERE id=? AND active=1`).run(Date.now(), id)
  return r.changes > 0
}

export function verifyAgentToken(db: Database.Database, token: string): AgentToken | null {
  if (!token) return null
  const hash = hashAgentToken(token)
  const row = db.prepare(`SELECT id, name, scopes_json, store_uuids_json, expires_at, active, revoked_at, token_hash FROM agent_api_tokens WHERE token_hash=?`).get(hash) as {
    id: number; name: string; scopes_json: string; store_uuids_json: string; expires_at: number | null; active: number; revoked_at: number | null; token_hash: string
  } | undefined
  if (!row || !row.active || row.revoked_at) return null
  try {
    if (!timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(row.token_hash, 'hex'))) return null
  } catch { return null }
  const now = Date.now()
  if (row.expires_at != null && Number(row.expires_at) <= now) return null
  db.prepare(`UPDATE agent_api_tokens SET last_used_at=? WHERE id=?`).run(now, row.id)
  return {
    id: Number(row.id), name: row.name,
    scopes: JSON.parse(row.scopes_json || '[]') as string[],
    storeUuids: JSON.parse(row.store_uuids_json || '[]') as string[],
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
  }
}
