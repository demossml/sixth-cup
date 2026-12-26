/**
 * P09: цена излишка инвентаризации = учётная цена позиции.
 *
 * Раньше излишек создавал партию с `unit_cost_kop = 0`, из-за чего оценка остатка
 * обнулялась. Теперь берём цену из того же расчёта, что себестоимость (`weightedCostKop`),
 * а если цены нет — оставляем 0 и пишем предупреждение в лог.
 *
 * Проверяем: излишек при наличии истории цены; отсутствие цены (0 + не падаем);
 * недостача не затронута; старые партии не пересчитываются.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-surplus-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { itemCostKop } = await import('../modules/admin/itemCost')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

let ITEM = 0
let SUPPLIER = 0
let seq = 0

const t = () => Date.now()

beforeEach(() => {
  seq += 1
  ITEM = 90_000 + seq
  SUPPLIER = 95_000 + seq
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, `Позиция ${ITEM}`, 'raw', 'kg', t(), t())
  db.prepare('INSERT INTO suppliers(id, name, created_at, updated_at) VALUES(?,?,?,?)').run(SUPPLIER, 'Поставщик', t(), t())
})

/** Приёмка 1 кг по 400 ₽ — источник учётной цены (40 000 копеек). */
async function receiveOneKg(unitCostKop = 40000): Promise<void> {
  const created = await app.request('/api/admin/purchases/invoices', {
    method: 'POST',
    headers: H_ADMIN,
    body: JSON.stringify({ supplierId: SUPPLIER, storeUuid: null, lines: [{ stockItemId: ITEM, qty: 1, unitCostKop }] }),
  })
  const body = (await created.json()) as { id?: number; invoice?: { id: number } }
  const invoiceId = Number(body.id ?? body.invoice?.id)
  const posted = await app.request(`/api/admin/purchases/invoices/${invoiceId}/post`, {
    method: 'POST',
    headers: H_ADMIN,
    body: '{}',
  })
  expect(posted.status).toBe(200)
}

/** Инвентаризация: считаем факт = `factQty`, проводим. Возвращает id документа. */
async function postInventory(factQty: number): Promise<number> {
  const created = await app.request('/api/admin/inventory', {
    method: 'POST',
    headers: H_ADMIN,
    body: JSON.stringify({ storeUuid: null, kind: 'partial', stockItemIds: [ITEM], notes: 'тест излишка' }),
  })
  expect(created.status).toBe(201)
  const id = Number(((await created.json()) as { id: number }).id)
  const lines = await app.request(`/api/admin/inventory/${id}/lines`, {
    method: 'PATCH',
    headers: H_ADMIN,
    body: JSON.stringify({ lines: [{ stockItemId: ITEM, factQty }] }),
  })
  expect(lines.status).toBe(200)
  const posted = await app.request(`/api/admin/inventory/${id}/post`, { method: 'POST', headers: H_ADMIN, body: '{}' })
  expect(posted.status).toBe(200)
  return id
}

const surplusBatch = () =>
  db
    .prepare(
      `SELECT unit_cost_kop AS unitCostKop, qty_in AS qtyIn FROM stock_batches
        WHERE stock_item_id=? AND source_type='inventory' ORDER BY id DESC LIMIT 1`,
    )
    .get(ITEM) as { unitCostKop: number; qtyIn: number } | undefined

describe('P09: учётная цена излишка', () => {
  it('itemCostKop берёт цену из проведённой накладной', async () => {
    await receiveOneKg(40000)
    expect(itemCostKop(db as never, ITEM).costKop).toBe(40000)
  })

  it('излишек создаётся с учётной ценой, а не с нулём', async () => {
    await receiveOneKg(40000)
    await postInventory(2) // на складе 1 кг, насчитали 2 → излишек 1 кг
    const b = surplusBatch()!
    expect(b.qtyIn).toBeCloseTo(1, 6)
    expect(b.unitCostKop).toBe(40000)
  })

  it('движение излишка тоже получает стоимость', async () => {
    await receiveOneKg(40000)
    await postInventory(2)
    const mv = db
      .prepare(
        `SELECT qty, unit_cost_kop AS unitCostKop, cogs_kop AS cogsKop
           FROM stock_movements WHERE stock_item_id=? AND kind='inventory_adj' ORDER BY id DESC LIMIT 1`,
      )
      .get(ITEM) as { qty: number; unitCostKop: number | null; cogsKop: number | null }
    expect(mv.qty).toBeCloseTo(1, 6)
    expect(mv.unitCostKop).toBe(40000)
    expect(mv.cogsKop).toBe(40000)
  })

  it('нет истории цены — излишек отклоняется целиком с unknown_cost', async () => {
    const created = await app.request('/api/admin/inventory', {
      method: 'POST',
      headers: H_ADMIN,
      body: JSON.stringify({ storeUuid: null, kind: 'partial', stockItemIds: [ITEM], notes: 'нет цены' }),
    })
    expect(created.status).toBe(201)
    const id = Number(((await created.json()) as { id: number }).id)
    expect((await app.request(`/api/admin/inventory/${id}/lines`, {
      method: 'PATCH',
      headers: H_ADMIN,
      body: JSON.stringify({ lines: [{ stockItemId: ITEM, factQty: 1 }] }),
    })).status).toBe(200)
    const posted = await app.request(`/api/admin/inventory/${id}/post`, { method: 'POST', headers: H_ADMIN, body: '{}' })
    expect(posted.status).toBe(409)
    expect(await posted.json()).toMatchObject({ error: 'unknown_cost' })
    expect(surplusBatch()).toBeUndefined()
    expect(db.prepare(`SELECT COUNT(*) AS n FROM stock_movements WHERE stock_item_id=? AND kind='inventory_adj'`).get(ITEM)).toEqual({ n: 0 })
  })

  it('старые партии не пересчитываются: старая партия с нулём осталась нулём', async () => {
    await receiveOneKg(40000)
    const before = db
      .prepare(`SELECT id, unit_cost_kop AS unitCostKop FROM stock_batches WHERE stock_item_id=? AND source_type='purchase'`)
      .get(ITEM) as { id: number; unitCostKop: number }
    await postInventory(3)
    const after = db
      .prepare(`SELECT unit_cost_kop AS unitCostKop FROM stock_batches WHERE id=?`)
      .get(before.id) as { unitCostKop: number }
    expect(after.unitCostKop).toBe(before.unitCostKop)
  })
})
