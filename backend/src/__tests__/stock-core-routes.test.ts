import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-stock-core-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { db } = await import('../db')
const { StockEngine } = await import('../modules/stock/engine')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

describe('stock core admin routes', () => {
  it('lists and resolves stock exceptions', async () => {
    const engine = new StockEngine(db)
    const id = engine.recordException({
      code: 'no_norms',
      docType: 'evotor_sell',
      docId: 'doc-test-1',
      storeUuid: 'store-1',
      details: { count: 1 },
    })
    expect(id).toBeTruthy()
    const list = await app.request('/api/admin/stock/exceptions', { headers: H })
    expect(list.status).toBe(200)
    const listBody = await list.json() as { ok: boolean; exceptions: Array<{ id: number; code: string }> }
    expect(listBody.ok).toBe(true)
    expect(listBody.exceptions.some((e) => e.id === id && e.code === 'no_norms')).toBe(true)

    const resolve = await app.request(`/api/admin/stock/exceptions/${id}/resolve`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ status: 'resolved', note: 'checked' }),
    })
    expect(resolve.status).toBe(200)
    const after = await app.request('/api/admin/stock/exceptions', { headers: H })
    const afterBody = await after.json() as { exceptions: Array<{ id: number }> }
    expect(afterBody.exceptions.some((e) => e.id === id)).toBe(false)
  })

  it('returns global reconciliation summary', async () => {
    const res = await app.request('/api/admin/stock/reconciliation', { headers: H })
    expect(res.status).toBe(200)
    const body = await res.json() as { ok: boolean; checkedItems: number; discrepancies: unknown[]; negativeBalances: unknown[] }
    expect(typeof body.ok).toBe('boolean')
    expect(Array.isArray(body.discrepancies)).toBe(true)
    expect(Array.isArray(body.negativeBalances)).toBe(true)
  })
})
