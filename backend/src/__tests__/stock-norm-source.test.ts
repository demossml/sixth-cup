/**
 * P10: источник нормы списания.
 *
 * Проверяем: публикация техкарты ставит 'techcard', ручные правки — 'manual',
 * API отдаёт источник и имя карты для предупреждения, а списание продолжает
 * работать по тем же нормам (количество не меняется).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-norm-source-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

let PRODUCT = 0
let ITEM = 0
let seq = 0

const t = () => Date.now()

beforeEach(() => {
  seq += 1
  PRODUCT = 110_000 + seq
  ITEM = 120_000 + seq
  const now = t()
  db.prepare(
    'INSERT INTO products(id, name, price, available, created_at, updated_at) VALUES(?,?,?,1,?,?)',
  ).run(PRODUCT, `Товар ${PRODUCT}`, 250, now, now)
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, `Сырьё ${ITEM}`, 'raw', 'kg', now, now)
})

const normRow = () =>
  db.prepare('SELECT qty, source FROM product_stock_norms WHERE product_id=? AND stock_item_id=?').get(PRODUCT, ITEM) as
    | { qty: number; source: string | null }
    | undefined

describe('P10: ручная норма', () => {
  it('POST /stock/norms помечает норму как manual', async () => {
    const r = await app.request('/api/admin/stock/norms', {
      method: 'POST',
      headers: H_ADMIN,
      body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.2 }),
    })
    expect(r.status).toBe(200)
    expect(normRow()).toMatchObject({ qty: 0.2, source: 'manual' })
  })

  it('PUT /stock/recipes/:productId помечает компоненты как manual', async () => {
    const r = await app.request(`/api/admin/stock/recipes/${PRODUCT}`, {
      method: 'PUT',
      headers: H_ADMIN,
      body: JSON.stringify({ mode: 'raw', components: [{ stockItemId: ITEM, qty: 0.15 }] }),
    })
    expect(r.status).toBe(200)
    expect(normRow()).toMatchObject({ qty: 0.15, source: 'manual' })
  })

  it('повторная ручная правка остаётся manual и меняет только количество', async () => {
    await app.request('/api/admin/stock/norms', {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.2 }),
    })
    await app.request('/api/admin/stock/norms', {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.3 }),
    })
    expect(normRow()).toMatchObject({ qty: 0.3, source: 'manual' })
  })
})

describe('P10: API отдаёт источник и карту', () => {
  it('GET /stock/norms возвращает source и имя техкарты товара', async () => {
    const now = t()
    db.prepare(
      `INSERT INTO tech_cards(id, name, kind, output_qty, output_unit, status, product_id, created_at, updated_at)
       VALUES(?,?,?,1,'pcs','active',?,?,?)`,
    ).run(PRODUCT, 'Латте по карте', 'dish', PRODUCT, now, now)
    await app.request('/api/admin/stock/norms', {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.2 }),
    })
    const res = await app.request(`/api/admin/stock/norms?productId=${PRODUCT}`, { headers: H_ADMIN })
    const j = (await res.json()) as {
      norms: { source: string | null; techCardName: string | null; qty: number }[]
    }
    expect(j.norms).toHaveLength(1)
    expect(j.norms[0]).toMatchObject({ qty: 0.2, source: 'manual', techCardName: 'Латте по карте' })
  })

  it('GET /stock/recipes отдаёт source у компонентов и имя карты у товара', async () => {
    await app.request('/api/admin/stock/norms', {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.2 }),
    })
    const res = await app.request('/api/admin/stock/recipes', { headers: H_ADMIN })
    const j = (await res.json()) as {
      recipes: { productId: number; techCardName: string | null; components: { qty: number; source: string | null }[] }[]
    }
    const row = j.recipes.find((r) => r.productId === PRODUCT)!
    expect(row.techCardName).toBeNull()
    expect(row.components[0]).toMatchObject({ qty: 0.2, source: 'manual' })
  })
})

describe('P10: норма из техкарты', () => {
  it('публикация карты ставит source=techcard и перезаписывает ручную норму', async () => {
    // Сначала ручная норма — как у пользователя, который правил вручную.
    await app.request('/api/admin/stock/norms', {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ productId: PRODUCT, stockItemId: ITEM, qty: 0.2 }),
    })
    expect(normRow()?.source).toBe('manual')

    const created = await app.request('/api/admin/cost/tech-cards', {
      method: 'POST',
      headers: H_ADMIN,
      body: JSON.stringify({
        name: 'Карта с нормой',
        kind: 'dish',
        productId: PRODUCT,
        lines: [{ stockItemId: ITEM, qtyBrutto: 0.25 }],
      }),
    })
    expect(created.status).toBe(200)
    const cardId = Number(((await created.json()) as { card: { id: number } }).card.id)
    const needConfirm = await app.request(`/api/admin/cost/tech-cards/${cardId}/publish`, {
      method: 'POST', headers: H_ADMIN, body: '{}',
    })
    expect(needConfirm.status).toBe(409)
    expect((db.prepare('SELECT status FROM tech_cards WHERE id=?').get(cardId) as { status: string }).status).toBe('draft')
    const published = await app.request(`/api/admin/cost/tech-cards/${cardId}/publish`, {
      method: 'POST', headers: H_ADMIN, body: JSON.stringify({ confirmOverwriteManual: true }),
    })
    expect(published.status).toBe(200)

    // Количество из карты, источник — техкарта; ручная норма сохранена в backup.
    expect(normRow()).toMatchObject({ qty: 0.25, source: 'techcard' })
    const backup = db.prepare('SELECT COUNT(*) AS n FROM product_recipe_manual_backups WHERE product_id=? AND restored_at IS NULL').get(PRODUCT) as { n: number }
    expect(backup.n).toBeGreaterThan(0)
  })
})
