/**
 * ФАЗА 4: единый резолвер молока.
 * Главное требование — ответ кассы не меняется; резолвер только собирает данные в одном месте.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-resolver-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')
const { db } = await import('../db')
const { resolveMilkForSku, milkSchemeVariants, activeMilkVariants } = await import('../modules/catalog/milkResolver')
const { milkForProduct } = await import('../modules/catalog/milkScheme')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()
const STORE = `store-res-${T}`
const link = (id: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(id, STORE, uuid)

describe('единый резолвер молока', () => {
  let drink = 0
  let oat = 0
  let coconut = 0
  let schemeId = 0

  it('отдаёт то же, что прежний путь (схема), и сообщает обязательность', async () => {
    const cat = Number((await adm('POST', '/categories', { name: `Кофе-res-${T}`, sortOrder: 1 })).j.id)
    const milkCat = Number((await adm('POST', '/categories', { name: `Молоко-res-${T}`, sortOrder: 2 })).j.id)
    oat = Number((await adm('POST', '/products', { name: `Овсяное-res-${T}`, price: 50, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    coconut = Number((await adm('POST', '/products', { name: `Кокос-res-${T}`, price: 60, icon: 'Coffee', available: true, categoryId: milkCat })).j.id)
    drink = Number((await adm('POST', '/products', { name: `Капучино-res-${T}`, price: 250, icon: 'Coffee', available: true, categoryId: cat })).j.id)
    link(drink, `u-d-${T}`)
    link(oat, `u-o-${T}`)

    const save = await adm('POST', `/products/${drink}/milk`, {
      name: `Схема res ${T}`,
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: oat, label: 'Овсяное', isDefault: false, isFree: false, sendToReceipt: true },
        { productId: coconut, label: 'Кокосовое', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(save.s).toBe(200)
    schemeId = Number((db.prepare('SELECT milk_scheme_id AS id FROM products WHERE id=?').get(drink) as { id: number }).id)

    const uuidByProduct = new Map<number, string>([[drink, `u-d-${T}`], [oat, `u-o-${T}`]])
    const resolved = resolveMilkForSku(db, drink, { schemeId, visible: null, channel: 'devices', uuidByProduct })
    const legacy = milkForProduct(db, schemeId, uuidByProduct).filter((o) => o.available)

    expect(resolved.source).toBe('scheme')
    expect(resolved.required).toBe(true)
    // Капучино без uuid у кокоса: платный вариант не выдаётся ни старым путём, ни резолвером.
    expect(resolved.options.map((o) => o.id)).toEqual(legacy.map((o) => o.id))
    expect(resolved.options).toEqual(legacy.map((o) => ({ ...o, active: true })))
  })

  it('снятая галка «молоко» убирает блок целиком', async () => {
    const visible = new Set<string>(['12'])
    const resolved = resolveMilkForSku(db, drink, { schemeId, visible, channel: 'devices', uuidByProduct: new Map() })
    expect(resolved.source).toBe('none')
    expect(resolved.options).toEqual([])
  })

  it('варианты схемы читаются одним запросом: активные и с ценой товара', () => {
    const variants = milkSchemeVariants(db, schemeId)
    expect(variants).toHaveLength(3)
    const oatRow = variants.find((v) => v.productId === oat)
    expect(oatRow).toMatchObject({ isFree: false, sendToReceipt: true, productPrice: 50, schemeActive: true })
    const all = activeMilkVariants(db).filter((v) => v.schemeId === schemeId)
    expect(all).toHaveLength(3)
  })

  it('сверка «резолвер ↔ configuration» не находит расхождений', async () => {
    const r = await adm('GET', `/reports/milk-resolver-diff?storeUuid=${encodeURIComponent(STORE)}`)
    expect(r.s).toBe(200)
    expect(r.j.checked).toBeGreaterThan(0)
    expect(r.j.mismatches).toBe(0)
    expect(r.j.rows.find((x: any) => x.productId === drink).same).toBe(true)
  })

  it('без storeUuid сверка не запускается (нужна точка)', async () => {
    const r = await adm('GET', '/reports/milk-resolver-diff')
    expect(r.s).toBe(400)
  })
})
