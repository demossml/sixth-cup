import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-stock-item-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request('/api/admin' + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, unknown> }
}

describe('stock item creation duplicate guard', () => {
  it('creates item with full item payload and rejects exact duplicate name (case/trim, Cyrillic)', async () => {
    const first = await call('POST', '/stock/items', { name: 'Ванильный сироп', unit: 'l', minQty: 0 })
    expect(first.status).toBe(201)
    expect(first.json.id).toBeTypeOf('number')
    expect((first.json.item as Record<string, unknown>).name).toBe('Ванильный сироп')
    expect((first.json.item as Record<string, unknown>).unit).toBe('l')

    const dup = await call('POST', '/stock/items', { name: '  ВАНИЛЬНЫЙ СИРОП  ', unit: 'l' })
    expect(dup.status).toBe(409)
    expect(dup.json.error).toBe('stock_item_exists')
    expect(dup.json.existingId).toBe(first.json.id)
    expect((dup.json.item as Record<string, unknown>).name).toBe('Ванильный сироп')

    const other = await call('POST', '/stock/items', { name: 'Карамельный сироп', unit: 'l' })
    expect(other.status).toBe(201)
    const renameDup = await call('PATCH', `/stock/items/${other.json.id}`, { name: 'ванильный сироп' })
    expect(renameDup.status).toBe(409)
    expect(renameDup.json.error).toBe('stock_item_exists')
  })

  it('rejects invalid supplier and empty name', async () => {
    expect((await call('POST', '/stock/items', { name: '   ' })).status).toBe(400)
    expect((await call('POST', '/stock/items', { name: 'Тест', defaultSupplierId: 999 })).status).toBe(400)
  })
})
