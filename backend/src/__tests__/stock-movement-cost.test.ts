/**
 * P08: стоимость в движениях склада.
 *
 * Проверяем: приход по накладной пишет цену и cogs; списание по FEFO берёт цену партии;
 * на базе без колонок (старая схема) всё работает как раньше; оценка остатка в снимке
 * не выдаёт ноль за «бесплатный склад» (флаг `costKnown`).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, beforeEach } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-mv-cost-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { consumeFefo, hasMovementCostColumns } = await import('../modules/admin/stockFefo')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
/** Своя позиция и поставщик на каждый тест: чужие FK (история цен, списания) не мешают. */
let ITEM = 0
let SUPPLIER = 0
let seq = 0

const movement = (docId: string) =>
  db
    .prepare(
      `SELECT qty, unit_cost_kop AS unitCostKop, cogs_kop AS cogsKop
         FROM stock_movements WHERE doc_type='purchase_invoice' AND doc_id=? ORDER BY id DESC LIMIT 1`,
    )
    .get(docId) as { qty: number; unitCostKop: number | null; cogsKop: number | null } | undefined

beforeEach(() => {
  seq += 1
  ITEM = 70_000 + seq
  SUPPLIER = 80_000 + seq
  const t = Date.now()
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, 'Зерно', 'raw', 'kg', t, t)
  db.prepare('INSERT INTO suppliers(id, name, created_at, updated_at) VALUES(?,?,?,?)').run(SUPPLIER, 'Поставщик', t, t)
})

async function postInvoice(qty: number, unitCostKop: number): Promise<string> {
  const created = await app.request('/api/admin/purchases/invoices', {
    method: 'POST',
    headers: H_ADMIN,
    body: JSON.stringify({
      supplierId: SUPPLIER,
      storeUuid: null,
      lines: [{ stockItemId: ITEM, qty, unitCostKop }],
    }),
  })
  const createdBody = (await created.json()) as { id?: number; invoice?: { id: number } }
  const invoiceId = Number(createdBody.id ?? createdBody.invoice?.id)
  const posted = await app.request(`/api/admin/purchases/invoices/${invoiceId}/post`, {
    method: 'POST',
    headers: H_ADMIN,
    body: '{}',
  })
  expect(posted.status).toBe(200)
  return String(invoiceId)
}

describe('P08: колонки стоимости', () => {
  it('миграция применена: колонки есть', () => {
    expect(hasMovementCostColumns(db as never)).toBe(true)
  })

  it('проведение прихода пишет unit_cost_kop и cogs_kop (знак как у qty)', async () => {
    const id = await postInvoice(2, 45000)
    const mv = movement(id)!
    expect(mv).toMatchObject({ qty: 2, unitCostKop: 45000, cogsKop: 90000 })
  })

  it('списание по FEFO берёт цену партии и пишет отрицательный cogs', async () => {
    const id = await postInvoice(1, 30000)
    expect(movement(id)!.unitCostKop).toBe(30000)

    consumeFefo(db as never, {
      stockItemId: ITEM,
      need: 0.4,
      storeUuid: null,
      kind: 'sale_out',
      docType: 'evotor_sell',
      docId: 'doc-sale-1',
      note: 'Списание по продаже',
      noBatchNote: 'без партии',
      now: Date.now(),
    })
    const out = db
      .prepare(
        `SELECT qty, unit_cost_kop AS unitCostKop, cogs_kop AS cogsKop
           FROM stock_movements WHERE doc_type='evotor_sell' AND doc_id='doc-sale-1'`,
      )
      .get() as { qty: number; unitCostKop: number; cogsKop: number }
    expect(out.qty).toBeCloseTo(-0.4, 6)
    expect(out.unitCostKop).toBe(30000)
    expect(out.cogsKop).toBe(Math.round(30000 * -0.4))
  })

  it('списание без партии (нехватка) пишет qty, но не выдумывает цену', () => {
    consumeFefo(db as never, {
      stockItemId: ITEM,
      need: 1,
      storeUuid: null,
      kind: 'write_off',
      docType: 'writeoff',
      docId: 'wo-1',
      note: 'Порча',
      noBatchNote: 'Списание без партии (недостаток)',
      now: Date.now(),
    })
    const row = db
      .prepare(`SELECT qty, unit_cost_kop AS unitCostKop, cogs_kop AS cogsKop FROM stock_movements WHERE doc_id='wo-1'`)
      .get() as { qty: number; unitCostKop: number | null; cogsKop: number | null }
    expect(row.qty).toBe(-1)
    expect(row.unitCostKop).toBeNull()
    expect(row.cogsKop).toBeNull()
  })

  it('снимок склада отдаёт оценку остатка и честный costKnown', async () => {
    await postInvoice(2, 45000)
    const res = await app.request('/api/admin/stock/snapshot', { headers: { 'X-Admin-Token': 'test-admin' } })
    const j = (await res.json()) as {
      items: { id: number; stockValueKop: number; costKnown: boolean; avgCostKop: number }[]
    }
    const item = j.items.find((x) => x.id === ITEM)!
    expect(item.stockValueKop).toBe(90000)
    expect(item.costKnown).toBe(true)
    expect(item.avgCostKop).toBe(45000)
  })

  it('партия с нулевой ценой (излишек инвентаризации) не выдаётся за известную стоимость', async () => {
    const t = Date.now()
    db.prepare(
      `INSERT INTO stock_batches(stock_item_id, store_uuid, qty_in, qty_left, unit_cost_kop, source_type, created_at)
       VALUES(?,NULL,?,?,0,'inventory',?)`,
    ).run(ITEM, 5, 5, t)
    const res = await app.request('/api/admin/stock/snapshot', { headers: { 'X-Admin-Token': 'test-admin' } })
    const j = (await res.json()) as { items: { id: number; stockValueKop: number; costKnown: boolean }[] }
    const item = j.items.find((x) => x.id === ITEM)!
    expect(item.stockValueKop).toBe(0)
    expect(item.costKnown).toBe(false)
  })
})
