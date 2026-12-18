import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'sc-invoice-draft-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
const { app } = await import('../app')
const { db } = await import('../db')
const H = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const call = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b === undefined ? undefined : JSON.stringify(b) })
  return { s: r.status, j: await r.json().catch(() => ({})) as any }
}
describe('purchase invoice draft: date and line editing', () => {
  it('defaults date, edits draft date/lines and rejects invalid date/posted edits', async () => {
    const sup = (await call('POST', '/suppliers', { name: 'Поставщик' })).j.id
    const item = (await call('POST', '/stock/items', { name: 'Мука', kind: 'raw', unit: 'kg' })).j.id
    const created = await call('POST', '/purchases/invoices', { supplierId: sup, lines: [{ stockItemId: item, qty: 2, unitCostKop: 1000 }] })
    expect(created.s).toBe(201)
    const id = created.j.id as number
    const d0 = await call('GET', `/purchases/invoices/${id}`)
    expect(d0.s).toBe(200)
    expect(String(d0.j.invoice.invoiceDate)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(d0.j.invoice.canEditDraft).toBe(true)
    const bad = await call('PUT', `/purchases/invoices/${id}/draft`, { invoiceDate: '2026-02-30', lines: [] })
    expect(bad.s).toBe(400)
    const updated = await call('PUT', `/purchases/invoices/${id}/draft`, {
      invoiceDate: '2026-12-15', notes: 'draft edit', expectedUpdatedAt: d0.j.invoice.updatedAt,
      lines: [{ stockItemId: item, qty: 3, unitCostKop: 2500 }, { stockItemId: item, qty: 1, unitCostKop: 1000 }],
    })
    expect(updated.s).toBe(200)
    expect(updated.j.invoiceDate).toBe('2026-12-15')
    expect(updated.j.totalKop).toBe(8500)
    const d1 = await call('GET', `/purchases/invoices/${id}`)
    expect(d1.j.invoice.invoiceDate).toBe('2026-12-15')
    expect(d1.j.lines).toHaveLength(2)
    expect((await call('PUT', `/purchases/invoices/${id}/draft`, { invoiceDate: '2026-12-16', lines: [] })).s).toBe(200)
    expect((await call('POST', `/purchases/invoices/${id}/post`)).s).toBe(400)
  })
})
