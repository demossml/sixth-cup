/**
 * Секционные лимиты групп каталога в валидации заказа (без релиза APK):
 * «сиропов не больше 2», минимум — предупреждением; старые схемы не затронуты.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-rules-order-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')
const { resolveItemModifiers } = await import('../modules/orders/pricing')
const { addonOptionsForProduct } = await import('../modules/catalog/productAddons')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}

const T = Date.now()
const mkCategory = async (body: Record<string, unknown>) => Number((await adm('POST', '/categories', { sortOrder: 1, ...body })).j.id)
const mkProduct = async (name: string, price: number, categoryId: number) =>
  Number((await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })).j.id)

describe('лимиты групп в заказе', () => {
  it('третья опция секции с max_select=2 отклоняется, две проходят', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-ord-${T}` })
    const syrupCat = await mkCategory({ name: `Сиропы-ord-${T}`, selectionMode: 'multiple', minSelect: 0, maxSelect: 2 })
    const drink = await mkProduct('Латте-ord', 300, coffeeCat)
    const s1 = await mkProduct('Ваниль-ord', 40, syrupCat)
    const s2 = await mkProduct('Карамель-ord', 40, syrupCat)
    const s3 = await mkProduct('Орех-ord', 40, syrupCat)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [syrupCat] })

    const byProduct = new Map(
      addonOptionsForProduct(db, drink, null, new Map()).map((t) => [Number(t.productId), t]),
    )
    const opt = (pid: number) => String(byProduct.get(pid)!.id)

    const ok = resolveItemModifiers(db, drink, 300, [
      { modifierId: opt(s1), groupKey: String(syrupCat) },
      { modifierId: opt(s2), groupKey: String(syrupCat) },
    ])
    expect(ok.unitPrice).toBe(380)

    expect(() => resolveItemModifiers(db, drink, 300, [
      { modifierId: opt(s1), groupKey: String(syrupCat) },
      { modifierId: opt(s2), groupKey: String(syrupCat) },
      { modifierId: opt(s3), groupKey: String(syrupCat) },
    ])).toThrowError(/не больше 2/)
  })

  it('минимум не выполнен — предупреждение, но заказ считается', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-min-${T}` })
    const sugarCat = await mkCategory({ name: `Сахар-min-${T}`, selectionMode: 'single', minSelect: 1 })
    const drink = await mkProduct('Флэт-min', 200, coffeeCat)
    await mkProduct('С сахаром-min', 0, sugarCat)
    await mkProduct('Без сахара-min', 0, sugarCat)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [sugarCat] })

    const res = resolveItemModifiers(db, drink, 200, [])
    expect(res.unitPrice).toBe(200)
    expect(res.warnings).toContain(`group_min_not_met:${sugarCat}`)
  })

  it('легаси-схема без правил не получает секционных ограничений', async () => {
    const schemeId = Number(db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)')
      .run(`Схема-ord-${T}`, T, T).lastInsertRowid)
    const coffeeCat = await mkCategory({ name: `Кофе-leg-${T}` })
    const drink = await mkProduct('Американо-leg', 150, coffeeCat)
    const addonCat = await mkCategory({ name: `Посыпки-leg-${T}` })
    const p1 = await mkProduct('Корица-leg', 20, addonCat)
    const p2 = await mkProduct('Какао-leg', 25, addonCat)
    for (const pid of [p1, p2]) {
      db.prepare(`INSERT INTO modifier_scheme_options(scheme_id,kind,product_id,modifier_id,name,group_key,is_default,required,max_count,sort_order)
                  VALUES(?,'product',?,NULL,NULL,'sprinkle',0,0,3,0)`).run(schemeId, pid)
    }
    db.prepare('UPDATE products SET modifier_scheme_id=? WHERE id=?').run(schemeId, drink)

    const res = resolveItemModifiers(db, drink, 150, [
      { modifierId: '1', groupKey: 'sprinkle' },
      { modifierId: '2', groupKey: 'sprinkle' },
    ])
    expect(res.modifiers).toHaveLength(2)
    expect(res.warnings.filter((w) => w.startsWith('group_min_not_met'))).toEqual([])
  })

  it('F-09: строгий контракт требует minSelect', async () => {
    const coffeeCat = await mkCategory({ name: `Кофе-strict-${T}` })
    const sugarCat = await mkCategory({ name: `Сахар-strict-${T}`, selectionMode: 'single', minSelect: 1 })
    const drink = await mkProduct('Флэт-strict', 200, coffeeCat)
    await mkProduct('С сахаром-strict', 0, sugarCat)
    await mkProduct('Без сахара-strict', 0, sugarCat)
    await adm('POST', `/products/${drink}/addon-categories`, { categories: [sugarCat] })
    expect(() => resolveItemModifiers(db, drink, 200, [], true)).toThrowError(/минимум 1/)
  })
})
