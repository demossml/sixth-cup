/**
 * P07: карточка позиции учёта — контракт двух новых read-only эндпоинтов.
 *
 * Проверяем: движения по позиции (порядок, знак, лимит, фильтр точки, 404),
 * «где используется» (только актуальная версия техкарты, связь с товаром меню).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-item-card-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')

const H_ADMIN = { 'X-Admin-Token': 'test-admin' }
const ITEM = 501
const STORE_A = 'store-a'
const STORE_B = 'store-b'

const get = (path: string) => app.request(path, { headers: H_ADMIN })

beforeEach(() => {
  // Порядок важен: сначала зависимые строки, потом справочники (внешние ключи включены).
  db.prepare('DELETE FROM stock_movements WHERE stock_item_id=?').run(ITEM)
  db.prepare('DELETE FROM tech_card_lines WHERE stock_item_id=?').run(ITEM)
  db.prepare('DELETE FROM tech_card_versions WHERE card_id IN (SELECT id FROM tech_cards WHERE id=?)').run(900)
  db.prepare('DELETE FROM tech_cards WHERE id=?').run(900)
  db.prepare('DELETE FROM products WHERE id=?').run(901)
  db.prepare('DELETE FROM stock_items WHERE id=?').run(ITEM)

  const now = Date.now()
  db.prepare('INSERT INTO stock_items(id, name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,?,1,?,?)')
    .run(ITEM, 'Молоко', 'raw', 'l', now, now)
  const mv = db.prepare(
    'INSERT INTO stock_movements(stock_item_id, store_uuid, qty, kind, doc_type, doc_id, note, created_at) VALUES(?,?,?,?,?,?,?,?)',
  )
  mv.run(ITEM, STORE_A, 10, 'purchase_in', 'purchase_invoice', '1', 'Приёмка', 1000)
  mv.run(ITEM, STORE_A, -0.4, 'sale_out', 'evotor_sell', 'doc-1', 'Списание по продаже', 2000)
  mv.run(ITEM, STORE_B, -1.2, 'write_off', 'writeoff', '7', 'Порча', 3000)
})

describe('GET /stock/items/:id/movements', () => {
  it('отдаёт движения новыми сверху, со знаком и документом', async () => {
    const r = await get(`/api/admin/stock/items/${ITEM}/movements`)
    expect(r.status).toBe(200)
    const j = (await r.json()) as {
      ok: boolean
      total: number
      item: { name: string; unit: string }
      movements: { qty: number; kind: string; docType: string | null; storeUuid: string | null }[]
    }
    expect(j.ok).toBe(true)
    expect(j.total).toBe(3)
    expect(j.item).toMatchObject({ name: 'Молоко', unit: 'l' })
    expect(j.movements.map((m) => m.kind)).toEqual(['write_off', 'sale_out', 'purchase_in'])
    expect(j.movements[0]).toMatchObject({ qty: -1.2, kind: 'write_off', docType: 'writeoff', storeUuid: STORE_B })
    expect(j.movements[2]).toMatchObject({ qty: 10, docType: 'purchase_invoice' })
  })

  it('фильтр по точке и лимит работают', async () => {
    const byStore = (await (await get(`/api/admin/stock/items/${ITEM}/movements?storeUuid=${STORE_A}`)).json()) as {
      movements: { storeUuid: string }[]
    }
    expect(byStore.movements).toHaveLength(2)
    expect(byStore.movements.every((m) => m.storeUuid === STORE_A)).toBe(true)

    const limited = (await (await get(`/api/admin/stock/items/${ITEM}/movements?limit=1`)).json()) as {
      movements: unknown[]
      limit: number
      total: number
    }
    expect(limited.limit).toBe(1)
    expect(limited.movements).toHaveLength(1)
    expect(limited.total).toBe(3)
  })

  it('несуществующая позиция — 404 с понятным текстом', async () => {
    const r = await get('/api/admin/stock/items/999999/movements')
    expect(r.status).toBe(404)
    // Понятный текст уходит в тело ответа (UI показывает его как есть).
    const text = await r.text()
    expect(text.toLowerCase()).toContain('найден')
  })

  it('без админ-токена — 403', async () => {
    const r = await app.request(`/api/admin/stock/items/${ITEM}/movements`)
    expect(r.status).toBe(403)
  })
})

describe('GET /stock/items/:id/usage', () => {
  it('возвращает только актуальную версию карты и товар меню', async () => {
    const t = Date.now()
    db.prepare('INSERT INTO products(id, name, price, available, created_at, updated_at) VALUES(?,?,?,1,?,?)')
      .run(901, 'Латте', 220, t, t)
    db.prepare(
      `INSERT INTO tech_cards(id, name, kind, output_qty, output_unit, status, product_id, created_at, updated_at)
       VALUES(900,'Латте','dish',1,'pcs','active',901,?,?)`,
    ).run(t, t)
    const vOld = db.prepare(
      `INSERT INTO tech_card_versions(card_id, valid_from, created_at) VALUES(900,?,?)`,
    ).run(t - 10_000, t)
    const vNew = db.prepare(
      `INSERT INTO tech_card_versions(card_id, valid_from, created_at) VALUES(900,?,?)`,
    ).run(t - 1_000, t)
    db.prepare('INSERT INTO tech_card_lines(version_id, stock_item_id, qty_brutto) VALUES(?,?,?)')
      .run(Number(vOld.lastInsertRowid), ITEM, 0.25)
    db.prepare('INSERT INTO tech_card_lines(version_id, stock_item_id, qty_brutto) VALUES(?,?,?)')
      .run(Number(vNew.lastInsertRowid), ITEM, 0.2)

    const r = await get(`/api/admin/stock/items/${ITEM}/usage`)
    expect(r.status).toBe(200)
    const j = (await r.json()) as {
      cards: { cardId: number; cardName: string; productName: string | null; qtyBrutto: number }[]
    }
    // Старая версия (0.25) не должна попасть: показываем актуальную (0.2) один раз.
    expect(j.cards).toEqual([
      expect.objectContaining({ cardId: 900, cardName: 'Латте', productName: 'Латте', qtyBrutto: 0.2 }),
    ])
  })

  it('позиция без карт — пустой список, не ошибка', async () => {
    const r = await get(`/api/admin/stock/items/${ITEM}/usage`)
    expect(r.status).toBe(200)
    expect(((await r.json()) as { cards: unknown[] }).cards).toEqual([])
  })

  it('несуществующая позиция — 404', async () => {
    const r = await get('/api/admin/stock/items/999999/usage')
    expect(r.status).toBe(404)
  })
})
