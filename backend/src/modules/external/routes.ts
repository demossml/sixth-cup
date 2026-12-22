/**
 * External API gateway for trusted services/agents.
 * Keys are managed through admin API (/api/admin/external/keys); routes are scoped.
 */
import { Hono, type Context } from 'hono'
import { createHash, randomBytes } from 'node:crypto'
import { db } from '../../db'
import { config } from '../../config'
import { bad } from '../../lib/errors'
import { allowRequest } from '../../lib/rateLimit'
import { sellerSalesRating } from '../agent/salesSellers'
import { validMonth } from '../staff/timesheet'

type InternalApp = { request: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response> }
let internalApp: InternalApp | null = null
export function setExternalInternalApp(app: InternalApp): void { internalApp = app }

type KeyRow = { id: number; name: string; scopes_json: string; store_uuids_json: string | null; active: number; expires_at: number | null; rate_limit_rpm: number }
type ExternalKey = { id: number; name: string; scopes: string[]; storeUuids: string[]; rateLimitRpm: number }
const now = () => Date.now()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const err = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

export function ensureExternalTables(): void {
  db.exec(`CREATE TABLE IF NOT EXISTS external_api_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, store_uuids_json TEXT, active INTEGER NOT NULL DEFAULT 1, expires_at INTEGER, rate_limit_rpm INTEGER NOT NULL DEFAULT 120, last_used_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE IF NOT EXISTS external_api_log (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, method TEXT NOT NULL, path TEXT NOT NULL, status INTEGER, duration_ms INTEGER, ip TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_external_api_log_key_time ON external_api_log(key_id, created_at)`)
}

function parseKeyRow(row: KeyRow): ExternalKey {
  let scopes: string[] = []
  let storeUuids: string[] = []
  try { const a = JSON.parse(row.scopes_json); scopes = Array.isArray(a) ? a.map(String) : [] } catch { /* ignore */ }
  try { const a = row.store_uuids_json ? JSON.parse(row.store_uuids_json) : []; storeUuids = Array.isArray(a) ? a.map(String) : [] } catch { /* ignore */ }
  return { id: row.id, name: row.name, scopes, storeUuids, rateLimitRpm: Number(row.rate_limit_rpm) || 120 }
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
    const body = await c.req.json().catch(() => ({})) as { name?: unknown; scopes?: unknown; storeUuids?: unknown; expiresAt?: unknown; rateLimitRpm?: unknown }
    const name = String(body.name ?? '').trim().slice(0, 120)
    if (!name) throw bad('name required', 400)
    const scopes = body.scopes === '*' ? ['*'] : Array.isArray(body.scopes) ? body.scopes.map(String).filter(Boolean) : []
    if (!scopes.length) throw bad('scopes required', 400)
    const storeUuids = Array.isArray(body.storeUuids) ? body.storeUuids.map(String).filter(Boolean) : []
    const expiresAt = typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.trunc(body.expiresAt) : null
    const rate = Math.max(1, Math.min(6000, Math.trunc(Number(body.rateLimitRpm) || 120)))
    const raw = `scx_${randomBytes(24).toString('base64url')}`
    const prefix = raw.slice(0, 12) + '…'
    const info = db.prepare(`INSERT INTO external_api_keys(name,key_prefix,key_hash,scopes_json,store_uuids_json,active,expires_at,rate_limit_rpm,created_by,created_at) VALUES(?,?,?,?,?,1,?,?,?,?)`)
      .run(name, prefix, sha(raw), JSON.stringify(scopes), storeUuids.length ? JSON.stringify(storeUuids) : null, expiresAt, rate, roleOf(c) || 'owner', now())
    return c.json({ ok: true, id: Number(info.lastInsertRowid), key: raw, keyPrefix: prefix, scopes, storeUuids, expiresAt, rateLimitRpm: rate }, 201)
  })
  .patch('/external/keys/:id', async (c) => {
    if (roleOf(c) !== 'owner') throw bad('Only owner can manage external API keys', 403)
    ensureExternalTables()
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT * FROM external_api_keys WHERE id=?').get(id) as Record<string, unknown> | undefined
    if (!cur) throw bad('key_not_found', 404)
    const body = await c.req.json().catch(() => ({})) as { name?: unknown; scopes?: unknown; storeUuids?: unknown; expiresAt?: unknown; rateLimitRpm?: unknown }
    const name = body.name === undefined ? String(cur.name) : String(body.name).trim().slice(0, 120)
    const scopes = body.scopes === undefined ? cur.scopes_json : JSON.stringify(body.scopes === '*' ? ['*'] : Array.isArray(body.scopes) ? body.scopes.map(String).filter(Boolean) : [])
    const storeUuids = body.storeUuids === undefined ? cur.store_uuids_json : (Array.isArray(body.storeUuids) && body.storeUuids.length ? JSON.stringify(body.storeUuids.map(String).filter(Boolean)) : null)
    const expiresAt = body.expiresAt === undefined ? cur.expires_at : (typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt) ? Math.trunc(body.expiresAt) : null)
    const rate = body.rateLimitRpm === undefined ? cur.rate_limit_rpm : Math.max(1, Math.min(6000, Math.trunc(Number(body.rateLimitRpm) || 120)))
    db.prepare('UPDATE external_api_keys SET name=?, scopes_json=?, store_uuids_json=?, expires_at=?, rate_limit_rpm=? WHERE id=?').run(name, scopes, storeUuids, expiresAt, rate, id)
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

function scopeAllows(scopes: string[], domain: string, write: boolean): boolean {
  if (scopes.includes('*')) return true
  const c = write ? [`${domain}:write`, `${domain}:*`, '*:write'] : [`${domain}:read`, `${domain}:*`, '*:read']
  return c.some((s) => scopes.includes(s))
}
function classify(path: string): string {
  let p = path.toLowerCase().replace(/^\/+/, '')
  // /v1/admin/* is a scoped mirror of internal admin routes: classify the
  // actual resource after the prefix, not the generic 'admin' word.
  if (p.startsWith('admin/')) p = p.slice(6)
  if (!p) return 'system'
  if (/^(system|meta|health|features|experiments|app-users|migrations|jobs|backup|audit)(\/|$)/.test(p)) return 'system'
  if (/^(webhooks)(\/|$)/.test(p)) return 'webhooks'
  if (/^(analytics|reports|peaks|margin|cogs|sales)(\/|$)/.test(p)) return 'analytics'
  if (/^(timesheet|payroll|staff|rates|deductions|periods)(\/|$)/.test(p)) return 'timesheet'
  if (/^(stock|suppliers|supplier-price-lists|purchase-orders|purchases|cost|techcards|ingredients)(\/|$)/.test(p)) return 'stock'
  if (/^(orders|preorder|kitchen|barista|queue|payments|qr)(\/|$)/.test(p)) return 'orders'
  if (/^(customers)(\/|$)/.test(p)) return 'customers'
  if (/^(loyalty|vouchers|offers|subscriptions|gift-cards|drops|game|referrals|levels)(\/|$)/.test(p)) return 'loyalty'
  if (/^(push)(\/|$)/.test(p)) return 'push'
  if (/^(ai|agent|griha)(\/|$)/.test(p)) return 'ai'
  if (/^(media|uploads|poster|assets|files)(\/|$)/.test(p)) return 'media'
  if (/^(evotor|stores|devices|organizations)(\/|$)/.test(p)) return 'stores'
  if (/^(admin|catalog|products|categories|groups|combos|addons|milk|choice|volume|stop-list|season|menu|showcase|cashier|readiness)(\/|$)/.test(p)) return 'catalog'
  return 'system'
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

export const externalRoutes = new Hono()
  .use('/v1/*', async (c, next) => {
    const t0 = now()
    ensureExternalTables()
    const auth = c.req.header('authorization') || ''
    const raw = (c.req.header('x-api-key') || (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '')).trim()
    if (!raw) return err({ ok: false, error: 'unauthorized', message: 'X-API-Key or Bearer key required' }, 401)
    const row = db.prepare('SELECT * FROM external_api_keys WHERE key_hash=?').get(sha(raw)) as KeyRow | undefined
    if (!row || !row.active) return err({ ok: false, error: 'unauthorized', message: 'Invalid or revoked API key' }, 401)
    if (row.expires_at && Number(row.expires_at) < now()) return err({ ok: false, error: 'key_expired', message: 'API key expired' }, 401)
    const key = parseKeyRow(row)
    if (!allowRequest(`external:${key.id}`, key.rateLimitRpm, 60_000)) return err({ ok: false, error: 'rate_limited', message: 'Too many requests' }, 429)
    c.set('externalKey' as never, key as never)
    db.prepare('UPDATE external_api_keys SET last_used_at=? WHERE id=?').run(now(), key.id)
    if (key.storeUuids.length) {
      const reqStore = [c.req.query('storeUuid'), c.req.query('store'), c.req.header('X-Store-UUID'), c.req.header('X-Evotor-Store-Uuid')].filter(Boolean).map(String)
      if (reqStore.some((s) => !key.storeUuids.includes(s))) return err({ ok: false, error: 'store_forbidden', message: 'Store is not allowed for this key' }, 403)
    }
    let status = 500
    try {
      await next()
      status = c.res.status
    } catch (e) {
      status = (e as { status?: number })?.status || 500
      throw e
    } finally {
      try {
        db.prepare('INSERT INTO external_api_log(key_id,method,path,status,duration_ms,ip,created_at) VALUES(?,?,?,?,?,?,?)')
          .run(key.id, c.req.method, c.req.path, status, now() - t0, c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || null, now())
      } catch { /* ignore */ }
    }
  })
  .get('/v1/health', (c) => c.json({ ok: true, service: '6.7-coffee-external', time: new Date().toISOString() }))
  .get('/v1/me', (c) => { const k = keyOf(c); return c.json({ ok: true, key: k ? { id: k.id, name: k.name, scopes: k.scopes, storeUuids: k.storeUuids, rateLimitRpm: k.rateLimitRpm } : null }) })
  .get('/v1/meta/version', (c) => { const row = db.prepare('SELECT id FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1').get() as { id?: string } | undefined; return c.json({ ok: true, service: '6.7-coffee', schemaVersion: row?.id ?? null, time: new Date().toISOString() }) })
  .get('/v1/meta/openapi.json', (c) => c.json({ ok: true, openapi: '3.1.0', base: '/api/external', auth: 'X-API-Key / Bearer scx_...', groups: {
    system: ['/v1/health', '/v1/me', '/v1/meta/version', '/v1/meta/openapi.json', '/v1/audit/events'],
    catalog: ['/v1/catalog/products', '/v1/catalog/categories', '/v1/catalog/combos', '/v1/catalog/product-groups', '/v1/catalog/stop-list', '/v1/catalog/milk-schemes', '/v1/catalog/addons'],
    orders: ['/v1/orders', '/v1/orders/:id', '/v1/orders/:id/status', '/v1/orders/:id/eta', '/v1/kitchen/orders', '/v1/payments', '/v1/qr'],
    customers: ['/v1/customers', '/v1/customers/:id', '/v1/customers/:id/card', '/v1/customers/:id/vouchers'],
    loyalty: ['/v1/loyalty/*', '/v1/vouchers/*', '/v1/offers/*', '/v1/subscriptions/*', '/v1/gift-cards/*', '/v1/drops/*', '/v1/game/*'],
    timesheet: ['/v1/timesheet/*', '/v1/payroll/*', '/v1/staff/*', '/v1/rates/*', '/v1/deductions/*', '/v1/periods/*'],
    stock: ['/v1/stock/*', '/v1/suppliers/*', '/v1/purchase-orders/*', '/v1/purchases/*', '/v1/cost/*', '/v1/techcards/*'],
    analytics: ['/v1/analytics/*', '/v1/reports/*', '/v1/peaks/*', '/v1/margin/*'],
    admin: ['/v1/admin/* - scoped mirror of existing admin routes'],
  }, note: 'All routes use JSON and follow internal API filters. Use /v1/admin/<path> to access any existing admin endpoint.' }))
  .get('/v1/audit/events', (c) => { const k = keyOf(c); const limit = Math.max(1, Math.min(200, Number(c.req.query('limit')) || 50)); const rows = db.prepare('SELECT * FROM external_api_log WHERE key_id=? ORDER BY id DESC LIMIT ?').all(k?.id ?? 0, limit); return c.json({ ok: true, events: rows }) })
  .get('/v1/sales/sellers', (c) => {
    const k = keyOf(c)
    if (!k) return err({ ok: false, error: 'unauthorized' }, 401)
    if (!scopeAllows(k.scopes, 'analytics', false)) return err({ ok: false, error: 'scope_denied', message: 'Scope analytics:read required' }, 403)
    const storeUuid = String(c.req.query('storeUuid') || '').trim()
    if (!storeUuid) return err({ ok: false, error: 'store_required', message: 'storeUuid required' }, 400)
    if (k.storeUuids.length && !k.storeUuids.includes(storeUuid)) return err({ ok: false, error: 'store_forbidden', message: 'Store is not allowed for this key' }, 403)
    const monthRaw = String(c.req.query('month') || '')
    if (monthRaw && !validMonth(monthRaw)) return err({ ok: false, error: 'bad_request', message: 'month must be YYYY-MM' }, 400)
    const fromDay = String(c.req.query('from') || '')
    const toDay = String(c.req.query('to') || '')
    for (const d of [fromDay, toDay]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return err({ ok: false, error: 'bad_request', message: 'from/to must be YYYY-MM-DD' }, 400)
    return c.json(sellerSalesRating(db, { storeUuid, ...(fromDay || toDay ? { fromDay: fromDay || toDay, toDay: toDay || fromDay } : monthRaw ? { month: monthRaw } : {}) }))
  })
  .all('/v1/*', async (c) => {
    const key = keyOf(c)
    if (!key) return err({ ok: false, error: 'unauthorized' }, 401)
    const sub = c.req.path.replace(/^\/api\/external\/v1\/?/, '')
    const subLower = sub.toLowerCase().replace(/^\/+/, '')
    // API keys must never be able to manage other API keys through the proxy.
    if (/^(admin\/)?external(\/|$)/.test(subLower) || /^(admin\/)?keys(\/|$)/.test(subLower)) {
      return err({ ok: false, error: 'forbidden', message: 'External key management is not available through the external gateway' }, 403)
    }
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
    const domain = classify(sub)
    if (!scopeAllows(key.scopes, domain, write)) return err({ ok: false, error: 'scope_denied', message: `Scope ${domain}:${write ? 'write' : 'read'} required` }, 403)
    if (!internalApp) return err({ ok: false, error: 'gateway_not_ready' }, 503)
    const candidates = internalCandidates(sub)
    const bodyBuf = write ? await c.req.raw.clone().arrayBuffer() : undefined
    const headers = new Headers(c.req.raw.headers)
    for (const h of ['authorization', 'x-api-key', 'host', 'content-length']) headers.delete(h)
    headers.set('X-Admin-Token', config.adminToken)
    headers.set('X-External-Key-Id', String(key.id))
    const search = new URL(c.req.url).search
    for (const cand of candidates) {
      const res = await internalApp.request(new Request(`http://internal${cand}${search}`, { method: c.req.method, headers, body: bodyBuf }))
      if (res.status !== 404) return res
    }
    return err({ ok: false, error: 'not_found', message: `External method not found (${sub})`, candidates }, 404)
  })
