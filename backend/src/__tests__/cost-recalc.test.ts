/**
 * P12: пакетный пересчёт `cost_price_kopecks`.
 *
 * Контракт: dryRun по умолчанию ничего не пишет и отдаёт список изменений;
 * запись — только при `STOCK_APPLY_COST_PRICE=1` и явном `dryRun:false`;
 * без флага попытка записи даёт 403 `apply_disabled`; пуш в Эвотор не вызывается.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-cost-recalc-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'
delete process.env.STOCK_APPLY_COST_PRICE

const { app } = await import('../app')
const { db } = await import('../db')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

let PRODUCT = 0
let ITEM = 0
let seq = 0
const t = () => Date.now()

beforeEach(() => {
  seq += 1
  PRODUCT = 300_000 + seq
  ITEM = 310_000 + seq
  const now = t()
  db.prepare('INSERT INTO products(id, name, price, available, created_at, updated_at) VALUES(?,?,?,1,?,?)')
    .run(PRODUCT, `Товар ${PRODUCT}`, 250, now, now)
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, `Сырьё ${ITEM}`, 'raw', 'kg', now, now)
})

afterEach(() => {
  delete process.env.STOCK_APPLY_COST_PRICE
})

/** Норма 0.2 кг + ручная цена 400 ₽/кг → новая стоимость 80 ₽ = 8000 коп. */
function seedNorm(unitCostKop = 40000): void {
  db.prepare(`UPDATE stock_items SET manual_cost_kop=?, price_mode='manual' WHERE id=?`).run(unitCostKop, ITEM)
  db.prepare(`INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,0.2,'manual')`)
    .run(PRODUCT, ITEM)
}

const costOf = (id: number): number | null => {
  const row = db.prepare('SELECT cost_price_kopecks AS c FROM products WHERE id=?').get(id) as { c: number | null }
  return row?.c ?? null
}

const recalc = (body: unknown) =>
  app.request('/api/admin/cost/recalculate-product-costs', {
    method: 'POST',
    headers: H_ADMIN,
    body: JSON.stringify(body),
  })

describe('P12: dryRun', () => {
  it('по умолчанию считает и ничего не пишет', async () => {
    seedNorm(40000)
    const before = costOf(PRODUCT)
    const r = await recalc({ productIds: [PRODUCT] })
    expect(r.status).toBe(200)
    const j = (await r.json()) as {
      dryRun: boolean
      applied: boolean
      changed: { productId: number; oldKop: number | null; newKop: number }[]
    }
    expect(j.dryRun).toBe(true)
    expect(j.applied).toBe(false)
    const row = j.changed.find((c) => c.productId === PRODUCT)!
    expect(row.newKop).toBe(8000)
    expect(row.oldKop).toBe(before)
    expect(costOf(PRODUCT)).toBe(before)
  })

  it('товар без норм пропускается, одинаковые значения не попадают в список', async () => {
    seedNorm(40000)
    // Ставим уже правильную цену — изменений быть не должно.
    db.prepare('UPDATE products SET cost_price_kopecks=8000 WHERE id=?').run(PRODUCT)
    const j = (await (await recalc({ productIds: [PRODUCT] })).json()) as {
      changed: unknown[]
      unchanged: number
      skippedNoNorms: number
    }
    expect(j.changed).toHaveLength(0)
    expect(j.unchanged).toBe(1)
    expect(j.skippedNoNorms).toBe(0)
  })

  it('без норм — skippedNoNorms, без записи', async () => {
    const j = (await (await recalc({ productIds: [PRODUCT] })).json()) as { changed: unknown[]; skippedNoNorms: number }
    expect(j.changed).toHaveLength(0)
    expect(j.skippedNoNorms).toBe(1)
    // `cost_price_kopecks` в схеме NOT NULL DEFAULT 0 — «нет цены» выглядит как 0.
    expect(costOf(PRODUCT)).toBe(0)
  })
})

describe('P12: запись только с флагом', () => {
  it('dryRun:false без флага → 403 apply_disabled и никакой записи', async () => {
    seedNorm(40000)
    const before = costOf(PRODUCT)
    const r = await recalc({ dryRun: false, reason: 'invoice:1', productIds: [PRODUCT] })
    expect(r.status).toBe(403)
    const j = (await r.json()) as { error: string; hint?: { changed: unknown[] } }
    expect(j.error).toBe('apply_disabled')
    // В ответе есть dry-run расчёт — чтобы владелец всё равно увидел, что изменилось бы.
    expect(j.hint?.changed).toHaveLength(1)
    expect(costOf(PRODUCT)).toBe(before)
  })

  it('dryRun:false с флагом → записывает стоимость', async () => {
    process.env.STOCK_APPLY_COST_PRICE = '1'
    seedNorm(40000)
    const r = await recalc({ dryRun: false, reason: 'invoice:1', productIds: [PRODUCT] })
    expect(r.status).toBe(200)
    const j = (await r.json()) as { applied: boolean; changed: { productId: number; newKop: number }[] }
    expect(j.applied).toBe(true)
    expect(j.changed[0]).toMatchObject({ productId: PRODUCT, newKop: 8000 })
    expect(costOf(PRODUCT)).toBe(8000)
  })

  it('флаг + dryRun:true → всё равно только отчёт', async () => {
    process.env.STOCK_APPLY_COST_PRICE = '1'
    seedNorm(40000)
    const r = await recalc({ dryRun: true, productIds: [PRODUCT] })
    expect(((await r.json()) as { applied: boolean }).applied).toBe(false)
    expect(costOf(PRODUCT)).toBe(0)
  })

  it('отчёт содержит deltaPct для изменившихся цен', async () => {
    process.env.STOCK_APPLY_COST_PRICE = '1'
    seedNorm(40000)
    db.prepare('UPDATE products SET cost_price_kopecks=10000 WHERE id=?').run(PRODUCT)
    const r = await recalc({ dryRun: false, productIds: [PRODUCT] })
    const j = (await r.json()) as { changed: { oldKop: number; newKop: number; deltaPct: number | null }[] }
    expect(j.changed[0]).toMatchObject({ oldKop: 10000, newKop: 8000, deltaPct: -20 })
  })
})
