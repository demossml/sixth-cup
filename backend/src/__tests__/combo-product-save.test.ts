/**
 * Сохранение комбо из карточки товара (POST /products с isCombo).
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-prod-'))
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
const mk = (name: string, price = 100) =>
  Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(`${name}-${T}`, price, 'Coffee').lastInsertRowid)

describe('комбо из карточки товара', () => {
  it('создаёт комбо с составом и не считает его чашкой', async () => {
    const a = mk('PK A')
    const b = mk('PK B')
    const catId = Number((await adm('POST', '/categories', { name: `Комбо-PK-${T}`, sortOrder: 1 })).j.id)

    const r = await adm('POST', '/products', {
      name: `Комбо PK ${T}`, price: 300, icon: 'Coffee', available: true, categoryId: catId,
      countsAsCup: true, isCombo: true, comboAutoApply: true,
      comboComponents: [{ productId: a, qty: 1 }, { productId: b, qty: 2 }],
    })
    expect(r.s).toBe(200)
    const id = Number(r.j.id)

    const row = db.prepare('SELECT is_combo AS isCombo, combo_auto_apply AS autoApply, counts_as_cup AS cup FROM products WHERE id=?').get(id) as any
    expect(row.isCombo).toBe(1)
    expect(row.autoApply).toBe(1)
    expect(row.cup).toBe(0) // комбо не чашка, даже если попросили

    const combo = (await adm('GET', `/combos/${id}`)).j.combo
    expect(combo.components.map((c: any) => c.productId)).toEqual([a, b])
    expect(combo.components.map((c: any) => c.qty)).toEqual([1, 2])
    expect(combo.categoryId).toBe(catId)
  })

  it('один компонент → 400 и товар не создаётся', async () => {
    const a = mk('PK одного')
    const before = (db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n
    const r = await adm('POST', '/products', {
      name: `Комбо один PK ${T}`, price: 100, icon: 'Coffee', available: true,
      isCombo: true, comboComponents: [{ productId: a, qty: 1 }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toMatch(/два/i)
    const after = (db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number }).n
    expect(after).toBe(before)
  })

  it('компонент-комбо запрещён', async () => {
    const a = mk('PK влож A')
    const b = mk('PK влож B')
    const inner = await adm('POST', '/products', {
      name: `Комбо внутреннее PK ${T}`, price: 150, icon: 'Coffee', available: true,
      isCombo: true, comboComponents: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    const innerId = Number(inner.j.id)
    const r = await adm('POST', '/products', {
      name: `Комбо внешнее PK ${T}`, price: 200, icon: 'Coffee', available: true,
      isCombo: true, comboComponents: [{ productId: innerId, qty: 1 }, { productId: a, qty: 1 }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toMatch(/другого комбо/i)
  })

  it('снятие флага очищает состав', async () => {
    const a = mk('PK снятие A')
    const b = mk('PK снятие B')
    const created = await adm('POST', '/products', {
      name: `Комбо снять PK ${T}`, price: 250, icon: 'Coffee', available: true,
      isCombo: true, comboComponents: [{ productId: a, qty: 1 }, { productId: b, qty: 1 }],
    })
    const id = Number(created.j.id)
    expect((db.prepare('SELECT COUNT(*) AS n FROM combo_components WHERE combo_product_id=?').get(id) as { n: number }).n).toBe(2)

    const upd = await adm('POST', '/products', {
      id, name: `Комбо снять PK ${T}`, price: 250, icon: 'Coffee', available: true, isCombo: false,
    })
    expect(upd.s).toBe(200)
    const row = db.prepare('SELECT is_combo AS v FROM products WHERE id=?').get(id) as { v: number }
    expect(row.v).toBe(0)
    expect((db.prepare('SELECT COUNT(*) AS n FROM combo_components WHERE combo_product_id=?').get(id) as { n: number }).n).toBe(0)
  })

  it('обычный товар без флага сохраняется как раньше', async () => {
    const r = await adm('POST', '/products', {
      name: `Обычный без комбо ${T}`, price: 120, icon: 'Coffee', available: true, countsAsCup: true,
    })
    expect(r.s).toBe(200)
    const row = db.prepare('SELECT is_combo AS v, counts_as_cup AS cup FROM products WHERE id=?').get(Number(r.j.id)) as any
    expect(row.v).toBe(0)
    expect(row.cup).toBe(1)
  })
})
