import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'sc-stage3-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
for (const k of ['FEATURE_PRICE_HISTORY_UI','FEATURE_PRICE_ROLLBACK','FEATURE_PRICE_IMPORT_CATALOG','FEATURE_TECHCARD_VERSION_DIFF','FEATURE_TECHCARD_EXPORT','FEATURE_PRODUCT_PASSPORT','FEATURE_PRICING_HEALTH']) delete process.env[k]
const { app } = await import('../app')
const { db } = await import('../db')
const { setFeatureFlag } = await import('../lib/featureFlags')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (m: string, p: string, b?: unknown) => { const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b === undefined ? undefined : JSON.stringify(b) }); return { s: r.status, j: await r.json().catch(() => ({})) as any } }
describe('stage3: price history, import, passport', () => {
  it('bulk price history, rollback, import preview/apply, passport and health', async () => {
    for (const k of ['FEATURE_PRICE_HISTORY_UI','FEATURE_PRICE_ROLLBACK','FEATURE_PRICE_IMPORT_CATALOG','FEATURE_PRODUCT_PASSPORT','FEATURE_PRICING_HEALTH'] as const) setFeatureFlag(db, k, true, 'test')
    const item = (await call('POST', '/stock/items', { name: 'Молоко', kind: 'raw', unit: 'l' })).j.id
    const productId = Number(db.prepare(`INSERT INTO products(name,price,available,created_at,updated_at) VALUES('Латте',200,1,?,?)`).run(Date.now(), Date.now()).lastInsertRowid)
    const dry = await call('POST', '/products/bulk', { ids: [productId], patch: { pricePercent: 10 }, dryRun: true })
    expect(dry.s).toBe(200); expect(dry.j.plan[0].changes[0]).toMatchObject({ field: 'price', from: 200, to: 220 })
    const bulk = await call('POST', '/products/bulk', { ids: [productId], patch: { pricePercent: 10 }, dryRun: false })
    expect(bulk.s).toBe(200); expect(bulk.j.batchId).toBeTruthy()
    expect((db.prepare('SELECT price FROM products WHERE id=?').get(productId) as { price: number }).price).toBe(220)
    const hist = await call('GET', `/products/${productId}/price-history`)
    expect(hist.s).toBe(200); expect(hist.j.rows[0]).toMatchObject({ oldPrice: 200, newPrice: 220, source: 'bulk' })
    const rb = await call('POST', `/products/price-batches/${bulk.j.batchId}/rollback`, { reason: 'test rollback' })
    expect(rb.s).toBe(200)
    expect((db.prepare('SELECT price FROM products WHERE id=?').get(productId) as { price: number }).price).toBe(200)
    expect((await call('POST', `/products/price-batches/${bulk.j.batchId}/rollback`, {})).s).toBe(400)
    const preview = await call('POST', '/products/price-import/preview', { text: 'Латте;250' })
    expect(preview.s).toBe(200); expect(preview.j.rows[0]).toMatchObject({ productId, oldPrice: 200, newPrice: 250, status: 'ok' })
    expect((await call('POST', '/products/price-import/apply', { reason: 'no token' })).s).toBe(400)
    const apply = await call('POST', '/products/price-import/apply', { previewToken: preview.j.previewToken, reason: 'test import' })
    expect(apply.s).toBe(200); expect(apply.j.changed).toBe(1)
    expect((db.prepare('SELECT price FROM products WHERE id=?').get(productId) as { price: number }).price).toBe(250)
    const passport = await call('GET', `/products/${productId}/passport`)
    expect(passport.s).toBe(200); expect(passport.j.product.id).toBe(productId); expect(Array.isArray(passport.j.warnings)).toBe(true)
    const health = await call('GET', '/pricing/health')
    expect(health.s).toBe(200); expect(health.j.checkedProducts).toBeGreaterThanOrEqual(1)
    expect(db.prepare('SELECT COUNT(*) AS n FROM price_changes WHERE product_id=?').get(productId)).toBeTruthy()
  })
})
