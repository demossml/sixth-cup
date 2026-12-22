import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-ext-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

describe('external API gateway', () => {
  it('creates a scoped key, authenticates and proxies admin/catalog routes', async () => {
    const keyRes = await app.request('/api/admin/external/keys', {
      method: 'POST', headers: H,
      body: JSON.stringify({ name: 'agent', scopes: ['*'], storeUuids: ['store-1'] }),
    })
    expect(keyRes.status).toBe(201)
    const created = await keyRes.json() as { key: string; id: number }
    expect(created.key.startsWith('scx_')).toBe(true)

    const me = await app.request('/api/external/v1/me', { headers: { 'X-API-Key': created.key } })
    expect(me.status).toBe(200)
    const meJson = await me.json() as { key: { scopes: string[] } }
    expect(meJson.key.scopes).toEqual(['*'])

    const version = await app.request('/api/external/v1/meta/version', { headers: { 'X-API-Key': created.key } })
    expect(version.status).toBe(200)
    expect((await version.json() as { schemaVersion: string }).schemaVersion).toBe('163_seller_analytics')

    const products = await app.request('/api/external/v1/catalog/products', { headers: { 'X-API-Key': created.key, 'X-Store-UUID': 'store-1' } })
    expect(products.status).toBe(200)

    const denied = await app.request('/api/external/v1/catalog/products', { headers: { 'X-API-Key': created.key, 'X-Store-UUID': 'store-2' } })
    expect(denied.status).toBe(403)

    const revoke = await app.request(`/api/admin/external/keys/${created.id}/revoke`, { method: 'POST', headers: H })
    expect(revoke.status).toBe(200)
    const after = await app.request('/api/external/v1/me', { headers: { 'X-API-Key': created.key } })
    expect(after.status).toBe(401)
  })

  it('enforces scopes for /v1/admin mirror and blocks key management', async () => {
    const keyRes = await app.request('/api/admin/external/keys', {
      method: 'POST', headers: H,
      body: JSON.stringify({ name: 'catalog-reader', scopes: ['catalog:read'], storeUuids: ['store-1'] }),
    })
    expect(keyRes.status).toBe(201)
    const created = await keyRes.json() as { key: string; id: number }

    const denied = await app.request('/api/external/v1/admin/timesheet?storeUuid=store-1', {
      headers: { 'X-API-Key': created.key },
    })
    expect(denied.status).toBe(403)
    expect((await denied.json() as { error: string }).error).toBe('scope_denied')

    const catalog = await app.request('/api/external/v1/admin/products?storeUuid=store-1', {
      headers: { 'X-API-Key': created.key },
    })
    expect(catalog.status).toBe(200)

    const keys = await app.request('/api/external/v1/admin/external/keys?storeUuid=store-1', {
      headers: { 'X-API-Key': created.key },
    })
    expect(keys.status).toBe(403)
    expect((await keys.json() as { error: string }).error).toBe('forbidden')

    const seller = await app.request('/api/external/v1/sales/sellers?storeUuid=store-1', {
      headers: { 'X-API-Key': created.key },
    })
    expect(seller.status).toBe(403)
  })
})
