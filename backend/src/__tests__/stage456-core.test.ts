import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'sc-stage456-'))
process.env.DB_PATH = join(dir, 'test.db'); process.env.KEYS_PATH = join(dir, 'keys.json'); process.env.UPLOADS_DIR = join(dir, 'uploads'); process.env.ADMIN_TOKEN = 'test-admin'; process.env.NODE_ENV = 'development'
for (const k of ['FEATURE_ORDERS_KDS_V2','FEATURE_CRM_V2','FEATURE_GRISHA_TOOLS_V2']) delete process.env[k]
const { app } = await import('../app')
const { db } = await import('../db')
const { setFeatureFlag } = await import('../lib/featureFlags')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const get = async (p: string) => { const r = await app.request('/api/admin' + p, { headers: H }); return { s: r.status, j: await r.json().catch(() => ({})) as any } }
describe('stage 4-6 read-only basics', () => {
  it('kds, crm rfm and integration readiness respond', async () => {
    for (const k of ['FEATURE_ORDERS_KDS_V2','FEATURE_CRM_V2','FEATURE_GRISHA_TOOLS_V2'] as const) setFeatureFlag(db, k, true, 'test')
    const kds = await get('/kds/board')
    expect(kds.s).toBe(200); expect(kds.j.counts.total).toBe(0)
    const rfm = await get('/crm/rfm?days=90')
    expect(rfm.s).toBe(200); expect(Array.isArray(rfm.j.rows)).toBe(true)
    const ready = await get('/integration/readiness')
    expect(ready.s).toBe(200); expect(ready.j).toHaveProperty('migration'); expect(ready.j.outbox).toHaveProperty('pending')
  })
})
