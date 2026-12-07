/**
 * STEP B3: админ-API комбо.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-admin-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()
const mkProduct = (name: string, price = 100) =>
  Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`${name}-${T}`, price, 'Coffee').lastInsertRowid)

describe('админ-API комбо', () => {
  let a = 0
  let b = 0

  it('POST создаёт комбо, GET list его содержит', async () => {
    a = mkProduct('Компонент API A')
    b = mkProduct('Компонент API B')
    const created = await adm('POST', '/combos', {
      name: `Комбо API ${T}`,
      priceRub: 250,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 2 }],
    })
    expect(created.s).toBe(200)
    const id = Number(created.j.combo.productId)
    expect(id).toBeGreaterThan(0)
    expect(created.j.combo.components).toHaveLength(2)
    expect(created.j.combo.autoApply).toBe(true)

    const list = await adm('GET', '/combos')
    expect(list.s).toBe(200)
    expect((list.j.combos as any[]).some((x) => x.productId === id)).toBe(true)

    // комбо видно на кассе: не модификатор и не скрыто
    const row = db.prepare('SELECT is_combo AS isCombo, counts_as_cup AS cup FROM products WHERE id=?').get(id) as { isCombo: number; cup: number }
    expect(row.isCombo).toBe(1)
    expect(row.cup).toBe(0)
  })

  it('POST с одним компонентом → 400', async () => {
    const r = await adm('POST', '/combos', {
      name: `Комбо один API ${T}`, priceRub: 100,
      items: [{ productId: a, qty: 1 }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toMatch(/два/i)
  })

  it('POST с неизвестным компонентом → 400', async () => {
    const r = await adm('POST', '/combos', {
      name: `Комбо неизвестный API ${T}`, priceRub: 100,
      items: [{ productId: 999_777, qty: 1 }, { productId: a, qty: 1 }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toMatch(/не найден/i)
  })

  it('PUT components зеркалится в GET по sortOrder', async () => {
    const created = await adm('POST', '/combos', {
      name: `Комбо порядок API ${T}`, priceRub: 100,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    const id = Number(created.j.combo.productId)
    const put = await adm('PUT', `/combos/${id}/components`, {
      items: [{ productId: b, qty: 3, sortOrder: 0 }, { productId: a, qty: 1, sortOrder: 1 }],
    })
    expect(put.s).toBe(200)
    const got = await adm('GET', `/combos/${id}`)
    expect(got.j.combo.components.map((c: any) => c.productId)).toEqual([b, a])
    expect(got.j.combo.components.map((c: any) => c.qty)).toEqual([3, 1])
  })

  it('DELETE — мягкое: комбо перестаёт быть активным', async () => {
    const created = await adm('POST', '/combos', {
      name: `Комбо удаление API ${T}`, priceRub: 100,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    const id = Number(created.j.combo.productId)
    expect((await adm('DELETE', `/combos/${id}`)).s).toBe(200)
    const got = await adm('GET', `/combos/${id}`)
    expect(got.j.combo.active).toBe(false)
    expect(got.j.combo.components).toHaveLength(2)
  })
})

describe('группа комбо', () => {
  it('POST с categoryId сохраняет группу и отдаёт её в карточке', async () => {
    const a = mkProduct('Категория A')
    const b = mkProduct('Категория B')
    const catId = Number((await adm('POST', '/categories', { name: `Комбо-группа-${T}`, sortOrder: 1 })).j.id)
    const created = await adm('POST', '/combos', {
      name: `Комбо с группой ${T}`, priceRub: 300, categoryId: catId,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    expect(created.s).toBe(200)
    expect(created.j.combo.categoryId).toBe(catId)
    expect(created.j.combo.categoryName).toContain('Комбо-группа')

    const id = Number(created.j.combo.productId)
    const list = await adm('GET', '/combos')
    expect((list.j.combos as any[]).find((c) => c.productId === id).categoryId).toBe(catId)

    const other = Number((await adm('POST', '/categories', { name: `Другая-группа-${T}`, sortOrder: 2 })).j.id)
    const put = await adm('PUT', `/combos/${id}`, { categoryId: other })
    expect(put.s).toBe(200)
    expect(put.j.combo.categoryId).toBe(other)
  })

  it('POST с несуществующей группой → 404', async () => {
    const a = mkProduct('Группа 404 A')
    const b = mkProduct('Группа 404 B')
    const r = await adm('POST', '/combos', {
      name: `Комбо 404 ${T}`, priceRub: 100, categoryId: 999_888,
      items: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    expect(r.s).toBe(404)
  })
})
