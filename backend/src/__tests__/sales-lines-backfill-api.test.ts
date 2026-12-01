/**
 * P02: админ-эндпоинт бэкфилла продаж.
 *
 * Проверяем контракт: без админ-токена — 403; по умолчанию dryRun (ничего не пишет);
 * явный dryRun:false пишет строки; повтор идемпотентен; битый чек попадает в errors.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-sales-backfill-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { ensureSalesLinesTable } = await import('../modules/admin/salesLines')
const { migrateEvotorSchema } = await import('../integrations/evotor/db')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const JSONH = { 'content-type': 'application/json' }
const STORE = 'evotor-store-backfill'
const CLOSED = 1764000000000

const SELL_DOC = {
  uuid: 'doc-1',
  type: 'SELL',
  transactions: [
    { type: 'REGISTER_POSITION', commodityUuid: 'u-a', commodityName: 'Латте', quantity: 2, price: 15000, sum: 30000 },
    { type: 'REGISTER_POSITION', commodityUuid: 'u-b', commodityName: 'Флэт уайт', quantity: 1, price: 18000, sum: 18000 },
  ],
}

const call = (body: unknown, headers: Record<string, string> = H_ADMIN) =>
  app.request('/api/admin/sales-lines/backfill', { method: 'POST', headers, body: JSON.stringify(body) })

const lineCount = () => (db.prepare('SELECT COUNT(*) AS n FROM sales_lines').get() as { n: number }).n

function addDoc(docId: string, doc: unknown, raw?: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO evotor_docs(store_uuid, doc_id, type, close_date_ms, source, status, wl_json, received_at)
     VALUES(?,?,'SELL',?,'poll','PROCESSED',?,?)`,
  ).run(STORE, docId, CLOSED, raw ?? JSON.stringify(doc), CLOSED)
}

beforeEach(() => {
  migrateEvotorSchema(db as never)
  ensureSalesLinesTable(db as never)
  db.prepare('DELETE FROM sales_lines').run()
  db.prepare('DELETE FROM evotor_docs').run()
})

describe('POST /api/admin/sales-lines/backfill', () => {
  it('без админ-токена — 403', async () => {
    const r = await call({ dryRun: true }, JSONH)
    expect(r.status).toBe(403)
  })

  it('по умолчанию dryRun: считает и не пишет', async () => {
    addDoc('doc-1', SELL_DOC)
    const r = await call({})
    expect(r.status).toBe(200)
    const j = (await r.json()) as Record<string, unknown>
    expect(j).toMatchObject({ ok: true, dryRun: true, docsScanned: 1, linesUpserted: 2, linesSkipped: 0 })
    expect(lineCount()).toBe(0)
  })

  it('dryRun:false пишет строки, повтор — 0 новых', async () => {
    addDoc('doc-1', SELL_DOC)
    const first = (await (await call({ dryRun: false })).json()) as Record<string, unknown>
    expect(first).toMatchObject({ linesUpserted: 2 })
    expect(lineCount()).toBe(2)

    const second = (await (await call({ dryRun: false })).json()) as Record<string, unknown>
    expect(second).toMatchObject({ linesUpserted: 0, linesSkipped: 2 })
    expect(lineCount()).toBe(2)
  })

  it('битый чек попадает в errors, остальные пишутся', async () => {
    addDoc('doc-broken', {}, '{oops')
    addDoc('doc-1', SELL_DOC)
    const j = (await (await call({ dryRun: false })).json()) as { errors: { docId: string; error: string }[] }
    expect(j.errors).toEqual([{ docId: 'doc-broken', error: 'bad_json' }])
    expect(lineCount()).toBe(2)
  })

  it('невалидный период — 400', async () => {
    const r = await call({ from: 'не-дата' })
    expect(r.status).toBe(400)
  })

  it('from позже to — 400', async () => {
    const r = await call({ from: '2026-12-01T00:00:00Z', to: '2026-11-01T00:00:00Z' })
    expect(r.status).toBe(400)
  })
})
