import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-ext2-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const { emitEvent, processPendingWebhookDeliveries, signWebhook } = await import('../modules/external/webhooks')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

async function makeKey(scopes: string[], storeUuids?: string[]) {
  const res = await app.request('/api/admin/external/keys', {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: 'test', scopes, ...(storeUuids ? { storeUuids } : {}) }),
  })
  expect(res.status).toBe(201)
  return await res.json() as { key: string; id: number }
}
async function ext(path: string, init: RequestInit & { key: string }) {
  const { key, ...rest } = init
  const headers = new Headers(rest.headers)
  headers.set('X-API-Key', key)
  return app.request(`/api/external${path}`, { ...rest, headers })
}

describe('external API v2: security, timeseries, events and webhooks', () => {
  it('requires store for store-restricted keys and audits denied requests', async () => {
    const key = await makeKey(['analytics:read'], ['store-1'])
    const noStore = await ext('/v1/metrics/timeseries?from=2026-12-23T00:00:00Z&to=2026-12-23T01:00:00Z&bucket=hour', { key: key.key })
    expect(noStore.status).toBe(403)
    expect((await noStore.json() as { error: string }).error).toBe('store_required')

    const wrong = await ext('/v1/metrics/timeseries?from=2026-12-23T00:00:00Z&to=2026-12-23T01:00:00Z&bucket=hour&storeUuid=store-2', { key: key.key })
    expect(wrong.status).toBe(403)

    const auditKey = await makeKey(['audit:read'])
    const audit = await ext('/v1/audit/events?limit=20', { key: auditKey.key })
    expect(audit.status).toBe(200)
    const rows = (await audit.json() as { events: Array<Record<string, unknown>> }).events
    expect(rows.some((r) => String(r.reason) === 'store_required' || String(r.reason) === 'store_forbidden')).toBe(true)
  })

  it('blocks destructive admin routes without admin:danger and approval', async () => {
    const key = await makeKey(['system:write'])
    const denied = await ext('/v1/admin/reset', { key: key.key, method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    expect(denied.status).toBe(403)
    expect((await denied.json() as { error: string }).error).toBe('danger_scope_denied')

    const danger = await makeKey(['admin:danger', 'approvals:write'])
    const appr = await ext('/v1/approvals', { key: danger.key, method: 'POST', body: JSON.stringify({ action: 'admin/reset' }), headers: { 'content-type': 'application/json' } })
    expect(appr.status).toBe(201)
    const { token } = await appr.json() as { token: string }
    const confirmed = await ext('/v1/admin/reset', { key: danger.key, method: 'POST', headers: { 'content-type': 'application/json', 'X-Approval-Token': token }, body: '{}' })
    expect(confirmed.status).not.toBe(403)
    const replay = await ext('/v1/admin/reset', { key: danger.key, method: 'POST', headers: { 'content-type': 'application/json', 'X-Approval-Token': token }, body: '{}' })
    expect(replay.status).toBe(403)
  })

  it('returns second/minute/hour/day/week/month timeseries with range limits', async () => {
    db.prepare(`INSERT INTO sales_receipts(store_uuid,doc_id,type,sign,closed_at,local_day,local_hour,local_minute,local_dow,net_kop,discount_kop,qty,cups,lines,created_at)
      VALUES('store-1','d1','SELL',1,?, '2026-12-23', 10, 0, 3, 45000, 0, 3, 3, 3, ?)`).run(Date.parse('2026-12-23T10:05:10Z'), Date.now())
    const key = await makeKey(['analytics:read'], ['store-1'])
    const res = await ext('/v1/metrics/timeseries?from=2026-12-23T10:00:00Z&to=2026-12-23T10:10:00Z&bucket=minute&storeUuid=store-1&metrics=checks,revenueRub', { key: key.key })
    expect(res.status).toBe(200)
    const body = await res.json() as { series: Array<{ bucketStart: string; metrics: Record<string, number> }>; meta: { bucket: string } }
    expect(body.meta.bucket).toBe('minute')
    const point = body.series.find((p) => p.bucketStart === '2026-12-23T10:05:00.000Z')
    expect(point?.metrics.checks).toBe(1)
    expect(point?.metrics.revenueRub).toBe(450)

    const second = await ext('/v1/metrics/timeseries?from=2026-12-23T10:05:00Z&to=2026-12-23T10:05:20Z&bucket=second&storeUuid=store-1&metrics=checks', { key: key.key })
    expect(second.status).toBe(200)
    const tooWide = await ext('/v1/metrics/timeseries?from=2026-01-01T00:00:00Z&to=2026-12-23T00:00:00Z&bucket=second&storeUuid=store-1&metrics=checks', { key: key.key })
    expect(tooWide.status).toBe(400)
  })

  it('manages webhook subscriptions and delivers signed events', async () => {
    const key = await makeKey(['webhooks:manage', 'events:read'])
    const created = await ext('/v1/webhooks', { key: key.key, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1:9999/hook', eventTypes: ['shift.opened'], description: 'test' }) })
    expect(created.status).toBe(201)
    const createdJson = await created.json() as { subscription: { id: string }; secret: string }
    expect(createdJson.secret.startsWith('whsec_')).toBe(true)

    const test = await ext(`/v1/webhooks/${createdJson.subscription.id}/test`, { key: key.key, method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    expect(test.status).toBe(201)
    const deliveries = await ext(`/v1/webhooks/${createdJson.subscription.id}/deliveries`, { key: key.key })
    expect(deliveries.status).toBe(200)
    expect((await deliveries.json() as { deliveries: unknown[] }).deliveries.length).toBeGreaterThan(0)

    const emitted = emitEvent(db, { type: 'shift.opened', storeUuid: 'store-1', data: { shiftId: 's1' }, actor: { type: 'system' } })
    expect(emitted.deliveryIds.length).toBe(1)
    let seenSignature = ''
    const processed = await processPendingWebhookDeliveries(db, {
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        seenSignature = String(new Headers(init?.headers).get('x-6.7-signature') || '')
        return new Response('ok', { status: 200 })
      }) as typeof fetch,
    })
    expect(processed.sent).toBeGreaterThan(0)
    const parts = seenSignature.split(',')
    const ts = Number(parts[0]?.replace('t=', ''))
    const sig = parts[1]?.replace('v1=', '') || ''
    expect(sig).toBe(signWebhook(createdJson.secret, ts, JSON.stringify(emitted.event)))
    expect((await ext(`/v1/webhooks/${createdJson.subscription.id}/rotate-secret`, { key: key.key, method: 'POST', body: '{}' })).status).toBe(200)
    expect((await ext(`/v1/webhooks/${createdJson.subscription.id}`, { key: key.key, method: 'DELETE' })).status).toBe(200)
  })
})
