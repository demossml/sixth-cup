/**
 * External API gateway for trusted services/agents.
 * Keys are managed through admin API (/api/admin/external/keys); routes are scoped.
 * P0 hardening: store isolation (query/header/body/path), destructive deny + approval,
 * bodyLimit, full request audit, idempotency, timeseries, webhooks/events, OpenAPI.
 */
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { db } from '../../db'
import { config } from '../../config'
import { bad } from '../../lib/errors'
import { allowRequest } from '../../lib/rateLimit'
import { clientIp } from '../../lib/clientIp'
import { sellerSalesRating } from '../agent/salesSellers'
import { validMonth } from '../staff/timesheet'
import { fetchTimeseries } from './timeseries'
import {
  assertSafeWebhookUrl,
  createTestWebhookDelivery,
  createWebhookSubscription,
  deleteWebhookSubscription,
  emitEvent,
  ensureWebhookTables,
  eventTypeDefinitions,
  listEvents,
  listWebhookDeliveries,
  listWebhookSubscriptions,
  processPendingWebhookDeliveries,
  replayWebhookDelivery,
  rotateWebhookSecret,
  updateWebhookSubscription,
} from './webhooks'

type InternalApp = { request: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response> }
let internalApp: InternalApp | null = null
export function setExternalInternalApp(app: InternalApp): void { internalApp = app }

type KeyRow = { id: number; name: string; key_prefix: string; scopes_json: string; store_uuids_json: string | null; active: number; expires_at: number | null; rate_limit_rpm: number; require_approval_for_writes: number }
type ExternalKey = { id: number; name: string; scopes: string[]; storeUuids: string[]; rateLimitRpm: number; requireApprovalForWrites: boolean }
const now = () => Date.now()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const err = (body: unknown, status: number, reason?: string) => {
  const res = new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })
  if (reason) res.headers.set('x-external-error', reason)
  return res
}
const fail = (status: number, error: string, message: string) => err({ ok: false, error, message }, status, error)

const SCOPE_RE = /^(\*|[a-z][a-z0-9_-]*:(read|write|\*)|[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*|admin:(danger|events)|webhooks:manage|events:read|audit:read|approvals:write)$/
const ALLOWED_SCOPES = new Set(['*', 'catalog:read', 'catalog:write', 'catalog:*', 'analytics:read', 'analytics:write', 'analytics:*', 'orders:read', 'orders:write', 'orders:*', 'customers:read', 'customers:write', 'customers:*', 'loyalty:read', 'loyalty:write', 'loyalty:*', 'timesheet:read', 'timesheet:write', 'timesheet:*', 'stock:read', 'stock:write', 'stock:*', 'stores:read', 'stores:write', 'stores:*', 'system:read', 'system:write', 'system:*', 'webhooks:manage', 'webhooks:read', 'webhooks:write', 'events:read', 'events:write', 'audit:read', 'approvals:write', 'admin:danger', 'admin:events', 'admin:read', 'admin:write', 'admin:*'])

export function ensureExternalTables(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS external_api_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, store_uuids_json TEXT, active INTEGER NOT NULL DEFAULT 1, expires_at INTEGER, rate_limit_rpm INTEGER NOT NULL DEFAULT 120, last_used_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL, revoked_at INTEGER, require_approval_for_writes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS external_api_log (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER, duration_ms INTEGER, ip TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS external_api_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, key_prefix TEXT, method TEXT NOT NULL, path TEXT NOT NULL, query_json TEXT, status INTEGER NOT NULL, duration_ms INTEGER NOT NULL, ip TEXT, reason TEXT, request_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS external_api_approvals (id TEXT PRIMARY KEY, key_id INTEGER NOT NULL, action TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, used_at INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS external_api_idempotency (key_id INTEGER NOT NULL, idem_key TEXT NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, body_hash TEXT NOT NULL, response_status INTEGER NOT NULL, response_body TEXT NOT NULL, content_type TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (key_id, idem_key));
CREATE INDEX IF NOT EXISTS idx_external_api_log_key_time ON external_api_log(key_id, created_at)`)
  ensureWebhookTables(db)
}

function parseKeyRow(row: KeyRow): ExternalKey {
  let scopes: string[] = []
  let storeUuids: string[] = []
  try { const a = JSON.parse(row.scopes_json); scopes = Array.isArray(a) ? a.map(String) : [] } catch { /* ignore */ }
  try { const a = row.store_uuids_json ? JSON.parse(row.store_uuids_json) : []; storeUuids = Array.isArray(a) ? a.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : [] } catch { /* ignore */ }
  return { id: row.id, name: row.name, scopes, storeUuids, rateLimitRpm: Number(row.rate_limit_rpm) || 120, requireApprovalForWrites: Boolean(row.require_approval_for_writes) }
}
function publicKey(row: Record<string, unknown>) {
  let scopes: unknown[] = []
  let storeUuids: unknown[] = []
  try { const a = JSON.parse(String(row.scopes_json)); scopes = Array.isArray(a) ? a : [] } catch { /* ignore */ }
  try { const a = row.store_uuids_json ? JSON.parse(String(row.store_uuids_json)) : []; storeUuids = Array.isArray(a) ? a : [] } catch { /* ignore */ }
  return { id: Number(row.id), name: String(row.name), keyPrefix: String(row.key_prefix), scopes, storeUuids, active: Boolean(row.active), expiresAt: row.expires_at ?? null, rateLimitRpm: Number(row.rate_limit_rpm) || 120, lastUsedAt: row.last_used_at ?? null, createdBy: row.created_by ?? null, createdAt: row.created_at, revokedAt: row.revoked_at ?? null }
}
function roleOf(c: Context): string { try { return String((c as unknown as { get: (k: string) => unknown }).get('adminRole') || '') } catch { return '' } }
function keyOf(c: Context): ExternalKey | null { try { return (c as unknown as { get: (k: string) => ExternalKey | undefined }).get('externalKey') || null } catch { return null } }
function normalizeScopes(input: unknown): string[] {
  const raw = input === '*' ? ['*'] : Array.isArray(input) ? input.map((s) => String(s).trim()).filter(Boolean) : []
  if (!raw.length) throw bad('scopes required', 400)
  const out = [...new Set(raw)]
  for (const s of out) if (!SCOPE_RE.test(s) || !ALLOWED_SCOPES.has(s)) throw bad(`unsupported_scope:${s}`, 400)
  return out
}
function normalizeStores(input: unknown): string[] {
  return Array.isArray(input) ? [...new Set(input.map((s) => String(s).trim().toLowerCase()).filter(Boolean))] : []
}

export const adminExternalRoutes = new Hono()
  .get('/external/keys', (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can manage external API keys', 403)
    ensureExternalTables()
    const rows = db.prepare('SELECT * FROM external_api_keys ORDER BY id DESC').all() as Record<string, unknown>[]
    return c.json({ ok: true, keys: rows.map(publicKey) })
  })
  .post('/external/keys', async (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can manage external API keys', 403)
    ensureExternalTables()
    const body = await c.req.json().catch(() => ({})) as { name?: unknown; scopes?: unknown; storeUuids?: unknown; expiresAt?: unknown; rateLimitRpm?: unknown; requireApprovalForWrites?: unknown }
    const name = String(body.name ?? '').trim().slice(0, 120)
    if (!name) throw bad('name required', 400)
    const scopes = normalizeScopes(body.scopes)
    const storeUuids = normalizeStores(body.storeUuids)
    const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.trunc(body.expiresAt) : null
    if (expiresAt != null && expiresAt <= now()) throw bad('expires_at must be in the future', 400)
    const rate = Math.max(1, Math.min(6000, Math.trunc(Number(body.rateLimitRpm) || 120)))
    const requireApprovalForWrites = body.requireApprovalForWrites === true || body.requireApprovalForWrites === 1 || body.requireApprovalForWrites === '1' ? 1 : 0
    const raw = `scx_${randomBytes(24).toString('base64url')}`
    const prefix = raw.slice(0, 12) + '…'
    const info = db.prepare(`INSERT INTO external_api_keys(name,key_prefix,key_hash,scopes_json,store_uuids_json,active,expires_at,rate_limit_rpm,require_approval_for_writes,created_by,created_at) VALUES(?,?,?,?,?,1,?,?,?,?,?)`)
      .run(name, prefix, sha(raw), JSON.stringify(scopes), storeUuids.length ? JSON.stringify(storeUuids) : null, expiresAt, rate, requireApprovalForWrites, roleOf(c) || 'owner', now())
    return c.json({ ok: true, id: Number(info.lastInsertRowid), key: raw, keyPrefix: prefix, scopes, storeUuids, expiresAt, rateLimitRpm: rate, requireApprovalForWrites: Boolean(requireApprovalForWrites) }, 201)
  })
  .patch('/external/keys/:id', async (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can manage external API keys', 403)
    ensureExternalTables()
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT * FROM external_api_keys WHERE id=?').get(id) as Record<string, unknown> | undefined
    if (!cur) throw bad('key_not_found', 404)
    const body = await c.req.json().catch(() => ({})) as { name?: unknown; scopes?: unknown; storeUuids?: unknown; expiresAt?: unknown; rateLimitRpm?: unknown; requireApprovalForWrites?: unknown }
    const name = body.name === undefined ? String(cur.name) : String(body.name).trim().slice(0, 120)
    const scopes = body.scopes === undefined ? String(cur.scopes_json) : JSON.stringify(normalizeScopes(body.scopes))
    const storeUuids = body.storeUuids === undefined ? cur.store_uuids_json : (() => { const s = normalizeStores(body.storeUuids); return s.length ? JSON.stringify(s) : null })()
    const expiresAt = body.expiresAt === undefined ? cur.expires_at : (typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.trunc(body.expiresAt) : null)
    if (expiresAt != null && Number(expiresAt) <= now()) throw bad('expires_at must be in the future', 400)
    const rate = body.rateLimitRpm === undefined ? cur.rate_limit_rpm : Math.max(1, Math.min(6000, Math.trunc(Number(body.rateLimitRpm) || 120)))
    const requireApprovalForWrites = body.requireApprovalForWrites === undefined ? Number(cur.require_approval_for_writes || 0) : (body.requireApprovalForWrites === true || body.requireApprovalForWrites === 1 || body.requireApprovalForWrites === '1' ? 1 : 0)
    db.prepare('UPDATE external_api_keys SET name=?, scopes_json=?, store_uuids_json=?, expires_at=?, rate_limit_rpm=?, require_approval_for_writes=? WHERE id=?').run(name, scopes, storeUuids, expiresAt, rate, requireApprovalForWrites, id)
    return c.json({ ok: true, key: publicKey(db.prepare('SELECT * FROM external_api_keys WHERE id=?').get(id) as Record<string, unknown>) })
  })
  .post('/external/keys/:id/revoke', (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can manage external API keys', 403)
    ensureExternalTables()
    const id = Number(c.req.param('id'))
    const r = db.prepare('UPDATE external_api_keys SET active=0, revoked_at=? WHERE id=?').run(now(), id)
    if (!Number(r.changes)) throw bad('key_not_found', 404)
    return c.json({ ok: true })
  })
  .post('/external/approvals', async (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can issue external API approvals', 403)
    ensureExternalTables()
    const body = await c.req.json().catch(() => ({})) as { keyId?: unknown; action?: unknown; ttlSec?: unknown }
    const keyId = Number(body.keyId)
    if (!Number.isInteger(keyId) || keyId <= 0) throw bad('keyId required', 400)
    const key = db.prepare('SELECT id, active FROM external_api_keys WHERE id=?').get(keyId) as { id: number; active: number } | undefined
    if (!key || !key.active) throw bad('key_not_found', 404)
    const action = String(body.action ?? '').trim().slice(0, 300)
    if (!action) throw bad('action required', 400)
    const ttl = Math.max(30, Math.min(3600, Number(body.ttlSec) || 300))
    const token = `apr_${randomBytes(24).toString('base64url')}`
    const id = `appr_${randomUUID()}`
    db.prepare('INSERT INTO external_api_approvals(id,key_id,action,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)').run(id, keyId, action, sha(token), now() + ttl * 1000, now())
    return c.json({ ok: true, approvalId: id, keyId, action, token, expiresAt: now() + ttl * 1000 }, 201)
  })

function scopeAllows(scopes: string[], domain: string, write: boolean): boolean {
  if (scopes.includes('*')) return true
  if (domain === 'webhooks' && scopes.includes('webhooks:manage')) return true
  const c = write ? [`${domain}:write`, `${domain}:*`, '*:write'] : [`${domain}:read`, `${domain}:*`, '*:read']
  return c.some((s) => scopes.includes(s))
}
const NO_STORE_ROUTES = /^(health|me(\/|$)|meta(\/|$)|audit(\/|$)|webhooks(\/|$)|events(\/|$)|approvals(\/|$)|sales\/sellers)/i
function classify(path: string): string | null {
  let p = path.toLowerCase().replace(/^\/+/, '')
  if (p.startsWith('admin/')) p = p.slice(6)
  if (!p) return null
  if (/^(system|meta|health|features|experiments|app-users|migrations|jobs|backup|audit)(\/|$)/.test(p)) return 'system'
  if (/^(webhooks|events)(\/|$)/.test(p)) return 'webhooks'
  if (/^(approvals)(\/|$)/.test(p)) return 'approvals'
  if (/^(analytics|reports|peaks|margin|cogs|sales|metrics)(\/|$)/.test(p)) return 'analytics'
  if (/^(timesheet|payroll|staff|rates|deductions|periods)(\/|$)/.test(p)) return 'timesheet'
  if (/^(stock|suppliers|supplier-price-lists|purchase-orders|purchases|cost|techcards|ingredients)(\/|$)/.test(p)) return 'stock'
  if (/^(orders|preorder|kitchen|barista|queue|payments|qr|disputes)(\/|$)/.test(p)) return 'orders'
  if (/^(customers)(\/|$)/.test(p)) return 'customers'
  if (/^(loyalty|vouchers|offers|subscriptions|coffee-pass|gift-cards|drops|game|referrals|levels)(\/|$)/.test(p)) return 'loyalty'
  if (/^(promos|marketing|home-sections|content)(\/|$)/.test(p)) return 'promos'
  if (/^(payment-methods|settings)(\/|$)/.test(p)) return 'settings'
  if (/^(push)(\/|$)/.test(p)) return 'push'
  if (/^(ai|agent|griha)(\/|$)/.test(p)) return 'ai'
  if (/^(media|uploads|poster|assets|files)(\/|$)/.test(p)) return 'media'
  if (/^(evotor|stores|devices|organizations)(\/|$)/.test(p)) return 'stores'
  if (/^(catalog|products|categories|groups|combos|addons|milk|choice|volume|stop-list|season|menu|showcase|cashier|readiness)(\/|$)/.test(p)) return 'catalog'
  return null
}
function internalCandidates(sub: string): string[] {
  const clean = sub.replace(/^\/+/, '')
  const bare = clean.startsWith('admin/') ? clean.slice(6) : clean
  const out: string[] = []
  const add = (p: string) => { if (p && !out.includes(p)) out.push(p) }
  if (clean.startsWith('admin/')) add('/api/admin/' + bare)
  add('/api/admin/' + clean)
  if (bare.startsWith('catalog/')) add('/api/admin/' + bare.slice(8))
  if (bare.startsWith('analytics/')) add('/api/admin/analytics/v2/' + bare.slice(10))
  if (bare.startsWith('peaks') || bare.startsWith('margin') || bare.startsWith('cogs')) add('/api/admin/analytics/v2/' + bare)
  if (bare === 'stock/summary') add('/api/admin/analytics/v2/stock/summary')
  if (bare === 'timesheet/rates' || bare === 'payroll/rates') add('/api/admin/pay-rates')
  if (bare.startsWith('orders')) add('/api/admin/preorder/orders' + bare.slice(6))
  if (bare.startsWith('stores')) add('/api/admin/evotor/stores' + bare.slice(6))
  if (bare.startsWith('evotor/')) add('/api/admin/' + bare)
  if (bare.startsWith('meta/')) add('/api/admin/system/' + bare.slice(5))
  if (bare.startsWith('devices/') || bare.startsWith('public/')) add('/api/' + bare)
  return out
}
function isDangerous(sub: string): boolean {
  const p = sub.toLowerCase().replace(/^\/+/, '').replace(/^admin\//, '')
  return /^(reset|organizations(\/|$)|evotor\/stores\/[^/]+\/(wipe-catalog|purge-catalog)|stores\/[^/]+\/(delete|link)|system\/(feature-flags|period-locks|migrations|backup)|system\/reset)(\/|$)/.test(p)
}
function collectStoreValues(value: unknown, out: string[]): void {
  if (Array.isArray(value)) { for (const v of value) collectStoreValues(v, out); return }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(storeUuid|store_uuid|storeUuids|store_uuids)$/i.test(k)) {
        if (Array.isArray(v)) { for (const x of v) if (typeof x === 'string') out.push(x.trim().toLowerCase()) }
        else if (typeof v === 'string') out.push(v.trim().toLowerCase())
      } else if (k === 'stores' && Array.isArray(v)) {
        for (const x of v) if (typeof x === 'string') out.push(x.trim().toLowerCase())
      }
      if (v && typeof v === 'object') collectStoreValues(v, out)
    }
  }
}
function requestStores(c: Context, sub: string, bodyStores: string[]): string[] {
  const out: string[] = []
  for (const q of [c.req.query('storeUuid'), c.req.query('store'), c.req.query('stores')]) {
    if (q) for (const s of String(q).split(',')) if (s.trim()) out.push(s.trim().toLowerCase())
  }
  for (const h of [c.req.header('x-store-uuid'), c.req.header('x-evotor-store-uuid')]) if (h) out.push(h.trim().toLowerCase())
  for (const m of sub.matchAll(/(?:^|\/)stores\/([^/?#]+)/gi)) out.push(decodeURIComponent(m[1]).trim().toLowerCase())
  out.push(...bodyStores)
  return [...new Set(out.filter(Boolean))]
}
function isWriteMethod(method: string): boolean { return !['GET', 'HEAD', 'OPTIONS'].includes(method) }
function safeQuery(c: Context): string {
  try {
    const u = new URL(c.req.url)
    const obj: Record<string, string> = {}
    for (const [k, v] of u.searchParams) if (!/key|token|secret|password/i.test(k)) obj[k] = v.slice(0, 200)
    return JSON.stringify(obj).slice(0, 4000)
  } catch { return '{}' }
}
function insertAudit(input: { keyId: number | null; keyPrefix: string | null; method: string; path: string; query: string; status: number; duration: number; ip: string | null; reason: string; requestId: string }): void {
  const t = now()
  try { db.prepare('INSERT INTO external_api_requests(key_id,key_prefix,method,path,query_json,status,duration_ms,ip,reason,request_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(input.keyId, input.keyPrefix, input.method, input.path, input.query, input.status, input.duration, input.ip, input.reason, input.requestId, t) } catch { /* ignore */ }
  try { db.prepare('INSERT INTO external_api_log(key_id,method,path,status,duration_ms,ip,created_at) VALUES(?,?,?,?,?,?,?)').run(input.keyId, input.method, input.path, input.status, input.duration, input.ip, t) } catch { /* ignore */ }
}
function approvalConsume(keyId: number, action: string, token: string): boolean {
  const row = db.prepare('SELECT id FROM external_api_approvals WHERE key_id=? AND action=? AND token_hash=? AND used_at IS NULL AND expires_at>?').get(keyId, action, sha(token), now()) as { id?: string } | undefined
  if (!row?.id) return false
  const r = db.prepare('UPDATE external_api_approvals SET used_at=? WHERE id=? AND used_at IS NULL').run(now(), row.id)
  return Number(r.changes) > 0
}

const bodyLimitMiddleware = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ ok: false, error: 'payload_too_large', message: 'Request body too large' }, 413) })

export const externalRoutes = new Hono()
  .use('/v1/*', bodyLimitMiddleware)
  .use('/v1/*', async (c, next) => {
    const t0 = now()
    const requestId = `ext_${randomBytes(8).toString('hex')}`
    c.header('X-Request-Id', requestId)
    ensureExternalTables()
    const sub = c.req.path.replace(/^\/api\/external\/v1\/?/, '')
    const method = c.req.method
    const write = isWriteMethod(method)
    let keyId: number | null = null
    let keyPrefix: string | null = null
    let status = 500
    let reason = 'status'
    try {
      // Public liveness endpoint.
      if (sub === 'health' || sub === 'health/') {
        await next()
        status = c.res.status
        reason = 'ok'
        return
      }
      const auth = c.req.header('authorization') || ''
      const raw = (c.req.header('x-api-key') || (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '')).trim()
      if (!raw) { status = 401; reason = 'missing_key'; return fail(401, 'unauthorized', 'X-API-Key or Bearer key required') }
      const row = db.prepare('SELECT * FROM external_api_keys WHERE key_hash=?').get(sha(raw)) as KeyRow | undefined
      if (!row || !row.active) { status = 401; reason = 'invalid_key'; return fail(401, 'unauthorized', 'Invalid or revoked API key') }
      keyId = row.id; keyPrefix = row.key_prefix
      if (row.expires_at && Number(row.expires_at) < now()) { status = 401; reason = 'key_expired'; return fail(401, 'key_expired', 'API key expired') }
      const key = parseKeyRow(row)
      if (!allowRequest(`external:${key.id}`, key.rateLimitRpm, 60_000)) { status = 429; reason = 'rate_limited'; return fail(429, 'rate_limited', 'Too many requests') }
      c.set('externalKey' as never, key as never)

      // Store isolation: explicit store required for store-restricted keys on data routes.
      if (key.storeUuids.length && !NO_STORE_ROUTES.test(sub)) {
        let bodyStores: string[] = []
        if (write) {
          try { const cl = c.req.raw.clone(); const parsed = await cl.json(); collectStoreValues(parsed, bodyStores) } catch { /* non-json */ }
        }
        const stores = requestStores(c, sub, bodyStores)
        if (!stores.length) { status = 403; reason = 'store_required'; return fail(403, 'store_required', 'Explicit storeUuid is required for this key') }
        if (stores.some((s) => !key.storeUuids.includes(s))) { status = 403; reason = 'store_forbidden'; return fail(403, 'store_forbidden', 'Store is not allowed for this key') }
      }
      if (key.requireApprovalForWrites && write) {
        if (/^approvals(\/|$)/i.test(sub)) { status = 403; reason = 'approval_forbidden'; return fail(403, 'approval_forbidden', 'This key cannot issue its own approvals') }
        if (!isDangerous(sub)) {
          const action = `write:${method.toUpperCase()}:${sub}`
          const approval = c.req.header('x-approval-token') || ''
          if (!approval || !approvalConsume(key.id, action, approval)) { status = 403; reason = 'approval_required'; return fail(403, 'approval_required', `X-Approval-Token required for ${action}`) }
        }
      }
      db.prepare('UPDATE external_api_keys SET last_used_at=? WHERE id=?').run(now(), key.id)
      await next()
      status = c.res.status
      reason = c.res.headers.get('x-external-error') || (status >= 400 ? `http_${status}` : 'ok')
    } catch (e) {
      const statusCode = Number((e as { status?: number })?.status) || 500
      status = statusCode
      reason = String((e as { error?: unknown })?.error ?? (e as Error)?.message ?? 'error').slice(0, 160)
      throw e
    } finally {
      insertAudit({ keyId, keyPrefix, method, path: c.req.path, query: safeQuery(c), status, duration: now() - t0, ip: clientIp(c), reason, requestId })
    }
  })
  .get('/v1/health', (c) => c.json({ ok: true, service: '6.7-coffee-external', time: new Date().toISOString() }))
  .get('/v1/me', (c) => { const k = keyOf(c); return c.json({ ok: true, key: k ? { id: k.id, name: k.name, scopes: k.scopes, storeUuids: k.storeUuids, rateLimitRpm: k.rateLimitRpm } : null }) })
  .get('/v1/meta/version', (c) => { const row = db.prepare('SELECT id FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1').get() as { id?: string } | undefined; return c.json({ ok: true, service: '6.7-coffee', schemaVersion: row?.id ?? null, time: new Date().toISOString() }) })
  .get('/v1/meta/capabilities', (c) => {
    const k = keyOf(c)
    return c.json({
      ok: true,
      service: '6.7-coffee-external',
      version: 'v1',
      scopes: k ? k.scopes : [],
      storeUuids: k ? k.storeUuids : [],
      buckets: ['second', 'minute', 'hour', 'day', 'week', 'month'],
      limits: { bodyBytes: 2 * 1024 * 1024, auditLimit: 500, timeseriesPoints: 10000 },
      webhooks: { signing: 'HMAC-SHA256', delivery: 'at-least-once', retries: 8, events: eventTypeDefinitions().length },
    })
  })
  .get('/v1/meta/openapi.json', (c) => c.json({
    ok: true,
    openapi: '3.1.0',
    info: { title: '6.7 Coffee External API', version: '1.0.0', description: 'Scoped external API for 6.7 Coffee' },
    servers: [{ url: '/api/external' }],
    components: {
      securitySchemes: {
        ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
        Bearer: { type: 'http', scheme: 'bearer' },
      },
      schemas: { Error: { type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' }, message: { type: 'string' } } } },
    },
    security: [{ ApiKey: [] }, { Bearer: [] }],
    paths: {
      '/v1/health': { get: { summary: 'Public health', responses: { '200': { description: 'OK' } } } },
      '/v1/me': { get: { summary: 'Current key', responses: { '200': { description: 'Key info' } } } },
      '/v1/meta/version': { get: { summary: 'Schema version', responses: { '200': { description: 'Version' } } } },
      '/v1/meta/capabilities': { get: { summary: 'Capabilities', responses: { '200': { description: 'Capabilities' } } } },
      '/v1/metrics/timeseries': { get: { summary: 'Timeseries with second/minute/hour/day/week/month buckets', parameters: [
        { name: 'from', in: 'query', required: true, schema: { type: 'string' } }, { name: 'to', in: 'query', required: true, schema: { type: 'string' } },
        { name: 'bucket', in: 'query', schema: { enum: ['second', 'minute', 'hour', 'day', 'week', 'month'] } },
        { name: 'metrics', in: 'query', schema: { type: 'string' } }, { name: 'groupBy', in: 'query', schema: { enum: ['none', 'store', 'product', 'seller'] } },
        { name: 'storeUuid', in: 'query', schema: { type: 'string' } },
      ], responses: { '200': { description: 'Series' } } } },
      '/v1/sales/sellers': { get: { summary: 'Seller sales rating', responses: { '200': { description: 'Rating' } } } },
      '/v1/audit/events': { get: { summary: 'External API audit', responses: { '200': { description: 'Events' } } } },
      '/v1/events/types': { get: { summary: 'Event type catalog', responses: { '200': { description: 'Types' } } } },
      '/v1/events': { get: { summary: 'Pull events', responses: { '200': { description: 'Events' } } } },
      '/v1/webhooks': { get: { summary: 'List webhook subscriptions' }, post: { summary: 'Create webhook subscription' } },
      '/v1/webhooks/{id}': { get: { summary: 'Get subscription' }, patch: { summary: 'Update subscription' }, delete: { summary: 'Disable subscription' } },
      '/v1/webhooks/{id}/rotate-secret': { post: { summary: 'Rotate secret' } },
      '/v1/webhooks/{id}/test': { post: { summary: 'Send test delivery' } },
      '/v1/webhooks/{id}/deliveries': { get: { summary: 'Delivery history' } },
      '/v1/webhook-deliveries/{id}/replay': { post: { summary: 'Replay delivery' } },
      '/v1/approvals': { post: { summary: 'Create approval token' } },
      '/v1/admin/{path}': { get: { summary: 'Scoped admin mirror (read)' }, post: { summary: 'Scoped admin mirror (write; danger requires approval)' }, parameters: [{ name: 'path', in: 'path', required: true, schema: { type: 'string' } }] },
    },
  }))
  .get('/v1/audit/events', (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!scopeAllows(k.scopes, 'audit', false)) return fail(403, 'scope_denied', 'Scope audit:read required')
    const limit = Math.max(1, Math.min(500, Number(c.req.query('limit')) || 100))
    const from = c.req.query('from') ? Number(new Date(c.req.query('from') as string).getTime()) : null
    const to = c.req.query('to') ? Number(new Date(c.req.query('to') as string).getTime()) : null
    const globalAudit = scopeAllows(k.scopes, 'audit', false)
    const where: string[] = globalAudit ? ['1=1'] : ['key_id=?']
    const args: unknown[] = globalAudit ? [] : [k.id]
    if (from && Number.isFinite(from)) { where.push('created_at>=?'); args.push(from) }
    if (to && Number.isFinite(to)) { where.push('created_at<=?'); args.push(to) }
    if (c.req.query('status')) { where.push('status=?'); args.push(Number(c.req.query('status'))) }
    if (c.req.query('cursor')) { where.push('id < ?'); args.push(Number(c.req.query('cursor'))) }
    const rows = db.prepare(`SELECT * FROM external_api_requests WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit)
    return c.json({ ok: true, events: rows, nextCursor: rows.length ? (rows[rows.length - 1] as { id?: number })?.id ?? null : null })
  })
  .get('/v1/events/types', (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!(scopeAllows(k.scopes, 'webhooks', false) || scopeAllows(k.scopes, 'events', false))) return fail(403, 'scope_denied', 'Scope events:read or webhooks:manage required')
    return c.json({ ok: true, types: eventTypeDefinitions() })
  })
  .post('/v1/events/types', async (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!(scopeAllows(k.scopes, 'admin', true) || k.scopes.includes('admin:events'))) return fail(403, 'scope_denied', 'Scope admin:events required')
    const body = await c.req.json().catch(() => ({})) as { type?: unknown; description?: unknown; schema?: unknown }
    const type = String(body.type ?? '').trim()
    if (!/^custom\.[a-z0-9_-]+\.[a-z0-9_.-]+$/.test(type)) return fail(400, 'bad_request', 'Custom type must match custom.<domain>.<action>')
    const t = now()
    db.prepare('INSERT OR IGNORE INTO event_types(type,version,description,schema_json,active,created_at) VALUES(?,1,?,?,1,?)').run(type, String(body.description ?? ''), JSON.stringify(body.schema ?? { type: 'object', additionalProperties: true }), t)
    return c.json({ ok: true, type }, 201)
  })
  .get('/v1/events', (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!scopeAllows(k.scopes, 'events', false)) return fail(403, 'scope_denied', 'Scope events:read required')
    const since = c.req.query('since') ? new Date(c.req.query('since') as string).getTime() : null
    const until = c.req.query('until') ? new Date(c.req.query('until') as string).getTime() : null
    const types = c.req.query('eventTypes') ? String(c.req.query('eventTypes')).split(',').map((s) => s.trim()).filter(Boolean) : undefined
    const storeQuery = c.req.query('storeUuid') ? [String(c.req.query('storeUuid')).toLowerCase()] : undefined
    const storeUuids = k.storeUuids.length ? (storeQuery ? storeQuery.filter((s) => k.storeUuids.includes(s)) : k.storeUuids) : storeQuery
    if (k.storeUuids.length && storeQuery && storeUuids?.length === 0) return fail(403, 'store_forbidden', 'Store is not allowed for this key')
    return c.json({ ok: true, events: listEvents(db, { since: since && Number.isFinite(since) ? since : undefined, until: until && Number.isFinite(until) ? until : undefined, types, storeUuids, limit: Number(c.req.query('limit')) || 100, cursor: c.req.query('cursor') || null }) })
  })
  .post('/v1/events/emit', async (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!(scopeAllows(k.scopes, 'admin', true) || k.scopes.includes('admin:events'))) return fail(403, 'scope_denied', 'Scope admin:events required')
    const body = await c.req.json().catch(() => ({})) as { type?: unknown; storeUuid?: unknown; data?: unknown }
    const type = String(body.type ?? '')
    if (!type) return fail(400, 'bad_request', 'type required')
    try {
      const result = emitEvent(db, { type, storeUuid: body.storeUuid ? String(body.storeUuid) : null, data: (body.data && typeof body.data === 'object' ? body.data : {}) as Record<string, unknown>, actor: { type: 'external_agent', keyId: k.id } })
      return c.json({ ok: true, ...result }, 201)
    } catch (e) { return fail(400, 'bad_request', String((e as Error).message ?? e)) }
  })
  .get('/v1/webhooks', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', false)) return fail(403, 'scope_denied', 'Scope webhooks:read required'); return c.json({ ok: true, webhooks: listWebhookSubscriptions(db, k.id) }) })
  .post('/v1/webhooks', async (c) => {
    const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required')
    const body = await c.req.json().catch(() => ({})) as { url?: unknown; eventTypes?: unknown; storeUuids?: unknown; description?: unknown; active?: unknown }
    const stores = Array.isArray(body.storeUuids) ? body.storeUuids.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : []
    if (k.storeUuids.length) { if (stores.some((s) => !k.storeUuids.includes(s))) return fail(403, 'store_forbidden', 'Store is not allowed for this key'); if (!stores.length) stores.push(...k.storeUuids) }
    try {
      const created = createWebhookSubscription(db, k.id, { url: String(body.url ?? ''), eventTypes: Array.isArray(body.eventTypes) ? body.eventTypes.map(String) : [], storeUuids: stores, description: body.description == null ? undefined : String(body.description), active: body.active === false ? false : true })
      return c.json({ ok: true, ...created }, 201)
    } catch (e) { return fail(400, 'bad_request', String((e as Error).message ?? e)) }
  })
  .get('/v1/webhooks/:id', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', false)) return fail(403, 'scope_denied', 'Scope webhooks:read required'); const s = listWebhookSubscriptions(db, k.id).find((x) => x.id === c.req.param('id')); return s ? c.json({ ok: true, webhook: s }) : fail(404, 'not_found', 'Webhook not found') })
  .patch('/v1/webhooks/:id', async (c) => {
    const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required')
    const body = await c.req.json().catch(() => ({})) as { url?: unknown; eventTypes?: unknown; storeUuids?: unknown; description?: unknown; active?: unknown }
    const stores = Array.isArray(body.storeUuids) ? body.storeUuids.map((s) => String(s).trim().toLowerCase()).filter(Boolean) : undefined
    if (stores && k.storeUuids.length && stores.some((s) => !k.storeUuids.includes(s))) return fail(403, 'store_forbidden', 'Store is not allowed for this key')
    try {
      const s = updateWebhookSubscription(db, k.id, c.req.param('id'), { ...(body.url !== undefined ? { url: String(body.url) } : {}), ...(Array.isArray(body.eventTypes) ? { eventTypes: body.eventTypes.map(String) } : {}), ...(stores !== undefined ? { storeUuids: stores } : {}), ...(body.description !== undefined ? { description: body.description == null ? null : String(body.description) } : {}), ...(body.active !== undefined ? { active: Boolean(body.active) } : {}) })
      return s ? c.json({ ok: true, webhook: s }) : fail(404, 'not_found', 'Webhook not found')
    } catch (e) { return fail(400, 'bad_request', String((e as Error).message ?? e)) }
  })
  .delete('/v1/webhooks/:id', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required'); return deleteWebhookSubscription(db, k.id, c.req.param('id')) ? c.json({ ok: true }) : fail(404, 'not_found', 'Webhook not found') })
  .post('/v1/webhooks/:id/rotate-secret', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required'); const secret = rotateWebhookSecret(db, k.id, c.req.param('id')); return secret ? c.json({ ok: true, secret }) : fail(404, 'not_found', 'Webhook not found') })
  .post('/v1/webhooks/:id/test', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required'); try { const r = createTestWebhookDelivery(db, k.id, c.req.param('id')); return r ? c.json({ ok: true, ...r }, 201) : fail(404, 'not_found', 'Webhook not found') } catch (e) { return fail(400, 'bad_request', String((e as Error).message ?? e)) } })
  .get('/v1/webhooks/:id/deliveries', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', false)) return fail(403, 'scope_denied', 'Scope webhooks:read required'); const rows = listWebhookDeliveries(db, k.id, c.req.param('id'), Number(c.req.query('limit')) || 50); return rows ? c.json({ ok: true, deliveries: rows }) : fail(404, 'not_found', 'Webhook not found') })
  .post('/v1/webhook-deliveries/:id/replay', (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required'); return replayWebhookDelivery(db, k.id, c.req.param('id')) ? c.json({ ok: true }) : fail(404, 'not_found', 'Delivery not found') })
  .post('/v1/webhook-deliveries/process', async (c) => { const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'webhooks', true)) return fail(403, 'scope_denied', 'Scope webhooks:write required'); return c.json({ ok: true, ...(await processPendingWebhookDeliveries(db)) }) })
  .post('/v1/approvals', async (c) => {
    const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!(k.scopes.includes('*') || k.scopes.includes('approvals:write') || k.scopes.includes('admin:danger'))) return fail(403, 'scope_denied', 'Scope approvals:write required')
    const body = await c.req.json().catch(() => ({})) as { action?: unknown; ttlSec?: unknown }
    const action = String(body.action ?? '').trim().slice(0, 300)
    if (!action) return fail(400, 'bad_request', 'action required')
    const token = `apr_${randomBytes(24).toString('base64url')}`
    const id = `appr_${randomUUID()}`
    const ttl = Math.max(30, Math.min(3600, Number(body.ttlSec) || 300))
    db.prepare('INSERT INTO external_api_approvals(id,key_id,action,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)').run(id, k.id, action, sha(token), now() + ttl * 1000, now())
    return c.json({ ok: true, approvalId: id, token, expiresAt: now() + ttl * 1000, action }, 201)
  })
  .get('/v1/metrics/timeseries', (c) => {
    const k = keyOf(c); if (!k) return fail(401, 'unauthorized', 'API key required'); if (!scopeAllows(k.scopes, 'analytics', false)) return fail(403, 'scope_denied', 'Scope analytics:read required')
    const storeQuery = String(c.req.query('storeUuid') || '').trim()
    const storeLower = storeQuery.toLowerCase()
    if (k.storeUuids.length) {
      if (!storeQuery) return fail(400, 'store_required', 'storeUuid required')
      if (!k.storeUuids.includes(storeLower)) return fail(403, 'store_forbidden', 'Store is not allowed for this key')
    }
    try {
      const data = fetchTimeseries(db, { from: String(c.req.query('from') || ''), to: String(c.req.query('to') || ''), bucket: c.req.query('bucket'), metrics: c.req.query('metrics'), groupBy: c.req.query('groupBy'), storeUuids: storeQuery ? [storeQuery] : undefined, sellerId: c.req.query('sellerId') || null, limit: Number(c.req.query('limit')) || undefined })
      return c.json({ ok: true, meta: { bucket: data.bucket, groupBy: data.groupBy, metrics: data.metrics, points: data.points, truncated: data.truncated, from: data.from, to: data.to }, series: data.series })
    } catch (e) { return fail(400, 'bad_request', String((e as Error).message ?? e)) }
  })
  .get('/v1/sales/sellers', (c) => {
    const k = keyOf(c)
    if (!k) return fail(401, 'unauthorized', 'API key required')
    if (!scopeAllows(k.scopes, 'analytics', false)) return fail(403, 'scope_denied', 'Scope analytics:read required')
    const storeUuid = String(c.req.query('storeUuid') || '').trim()
    if (!storeUuid) return fail(400, 'store_required', 'storeUuid required')
    if (k.storeUuids.length && !k.storeUuids.includes(storeUuid.toLowerCase())) return fail(403, 'store_forbidden', 'Store is not allowed for this key')
    const monthRaw = String(c.req.query('month') || '')
    if (monthRaw && !validMonth(monthRaw)) return fail(400, 'bad_request', 'month must be YYYY-MM')
    const fromDay = String(c.req.query('from') || '')
    const toDay = String(c.req.query('to') || '')
    for (const d of [fromDay, toDay]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return fail(400, 'bad_request', 'from/to must be YYYY-MM-DD')
    if (fromDay && toDay && fromDay > toDay) return fail(400, 'bad_request', 'from must be <= to')
    return c.json(sellerSalesRating(db, { storeUuid, ...(fromDay || toDay ? { fromDay: fromDay || toDay, toDay: toDay || fromDay } : monthRaw ? { month: monthRaw } : {}) }))
  })
  .all('/v1/*', async (c) => {
    const key = keyOf(c)
    if (!key) return fail(401, 'unauthorized', 'API key required')
    const sub = c.req.path.replace(/^\/api\/external\/v1\/?/, '')
    const subLower = sub.toLowerCase().replace(/^\/+/, '')
    if (/^(admin\/)?external(\/|$)/.test(subLower) || /^(admin\/)?keys(\/|$)/.test(subLower)) return fail(403, 'forbidden', 'External key management is not available through the external gateway')
    const write = isWriteMethod(c.req.method)
    const dangerous = isDangerous(sub)
    if (dangerous) {
      if (!(key.scopes.includes('*') || key.scopes.includes('admin:danger'))) return fail(403, 'danger_scope_denied', 'Scope admin:danger required for destructive action')
      const approval = c.req.header('x-approval-token') || ''
      if (!approval || !approvalConsume(key.id, subLower.startsWith('admin/') ? subLower : `admin/${subLower}`, approval)) return fail(403, 'approval_required', 'X-Approval-Token required for destructive action')
    }
    const domain = classify(sub)
    if (!dangerous) {
      if (!domain) return fail(403, 'scope_denied', `Unknown external resource: ${sub}`)
      if (!scopeAllows(key.scopes, domain, write)) return fail(403, 'scope_denied', `Scope ${domain}:${write ? 'write' : 'read'} required`)
    }
    if (!internalApp) return fail(503, 'gateway_not_ready', 'Gateway not ready')
    const bodyBuf = write ? await c.req.raw.clone().arrayBuffer() : undefined
    if (key.storeUuids.length && write && bodyBuf?.byteLength) {
      try {
        const parsed = JSON.parse(Buffer.from(bodyBuf).toString('utf8')) as unknown
        const bodyStores: string[] = []
        collectStoreValues(parsed, bodyStores)
        if (bodyStores.some((s) => !key.storeUuids.includes(s))) return fail(403, 'store_forbidden', 'Store in request body is not allowed for this key')
      } catch { /* non-json */ }
    }
    const idemKey = write ? (c.req.header('idempotency-key') || '').trim().slice(0, 200) : ''
    const bodyHash = write ? createHash('sha256').update(Buffer.from(bodyBuf ?? new ArrayBuffer(0))).digest('hex') : ''
    if (idemKey) {
      const cur = db.prepare('SELECT * FROM external_api_idempotency WHERE key_id=? AND idem_key=?').get(key.id, idemKey) as { body_hash: string; response_status: number; response_body: string; content_type?: string | null; expires_at: number } | undefined
      if (cur && cur.expires_at > now()) {
        if (cur.body_hash !== bodyHash) return fail(409, 'idempotency_conflict', 'Idempotency-Key reused with different request body')
        return new Response(cur.response_body, { status: cur.response_status, headers: { 'content-type': cur.content_type || 'application/json; charset=utf-8' } })
      }
    }
    const candidates = internalCandidates(sub)
    const headers = new Headers(c.req.raw.headers)
    for (const h of ['authorization', 'x-api-key', 'host', 'content-length', 'idempotency-key', 'x-approval-token']) headers.delete(h)
    headers.set('X-Admin-Token', config.adminToken)
    headers.set('X-External-Key-Id', String(key.id))
    const search = new URL(c.req.url).search
    for (const cand of candidates) {
      const res = await internalApp.request(new Request(`http://internal${cand}${search}`, { method: c.req.method, headers, body: bodyBuf }))
      if (res.status !== 404) {
        if (idemKey && res.status < 500) {
          try {
            const clone = res.clone()
            const text = await clone.text()
            if (text.length <= 512 * 1024) db.prepare('INSERT OR REPLACE INTO external_api_idempotency(key_id,idem_key,method,path,body_hash,response_status,response_body,content_type,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(key.id, idemKey, c.req.method, c.req.path, bodyHash, res.status, text, res.headers.get('content-type'), now() + 86_400_000, now())
          } catch { /* ignore */ }
        }
        return res
      }
    }
    return fail(404, 'not_found', `External method not found (${sub})`)
  })
