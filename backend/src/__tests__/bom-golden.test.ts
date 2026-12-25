/**
 * ФАЗА 0 плана BOM-first: страховочная сетка.
 *
 * Ничего не меняем в поведении — фиксируем, что касса получает сегодня:
 *  • капучино: молоко из схемы (бесплатная база + платные альтернативы);
 *  • американо «после V1»: платное молоко, выбор необязателен;
 *  • американо «до V1»: молоко приходит добавками категории;
 *  • форма ответов каталога и PWA (наборы ключей) — чтобы будущие фазы не сузили контракт;
 *  • цена замены молока = цена напитка + полная цена альтернативы;
 *  • два «неизвестных места» из исследования: visible_addon_groups с числовыми ключами категорий
 *    и вложенные заготовки portion_mode='proportional' в проекции норм.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-bom-golden-'))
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
const { guestMenuConfig } = await import('../modules/catalog/guestMenuConfig')
const { projectCard } = await import('../modules/admin/costTechCards')
const { effectiveVisibleGroups, filterToppings } = await import('../modules/catalog/visibleAddonGroups')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}
const T = Date.now()
const STORE = `store-golden-${T}`
const link = (id: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)').run(id, STORE, uuid)

const mkCategory = async (name: string, rules: Record<string, unknown> = {}) =>
  Number((await adm('POST', '/categories', { name: `${name}-${T}`, sortOrder: 1, ...rules })).j.id)
const mkProduct = async (name: string, price: number, categoryId: number | null) =>
  Number((await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true, categoryId })).j.id)

const configuration = async (id: number) =>
  (await (await app.request(`/api/devices/products/${id}/configuration?storeUuid=${STORE}`)).json()) as any
const catalogProduct = async (id: number) => {
  const j = (await (await app.request(`/api/devices/catalog?storeUuid=${STORE}`)).json()) as any
  return (j.products as any[]).find((p) => Number(p.id) === id) as any
}

/** Все пути ключей (для фиксации формы ответа независимо от значений и id). */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    return value.length ? keyPaths(value[0], `${prefix}[]`) : []
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .flatMap(([k, v]) => {
        const key = /^\d+$/.test(k) ? '*' : k
        const path = prefix ? `${prefix}.${key}` : key
        return [path, ...keyPaths(v, path)]
      })
      .sort()
  }
  return []
}

const FIX = join(process.cwd(), 'src/__tests__/fixtures/bom-golden')
mkdirSync(FIX, { recursive: true })
function expectShape(name: string, json: unknown) {
  const got = keyPaths(json)
  const file = join(FIX, `${name}.keys.json`)
  if (process.env.WRITE_FIXTURE === '1' || !existsSync(file)) writeFileSync(file, `${JSON.stringify(got, null, 2)}\n`)
  expect(got).toEqual(JSON.parse(readFileSync(file, 'utf8')))
}

describe('ФАЗА 0: golden-поведение кассы', () => {
  let coffeeCat = 0
  let milkCat = 0
  let oat = 0
  let coconut = 0
  let cappuccino = 0
  let americanoPaid = 0
  let americanoLegacy = 0

  it('капучино: бесплатная база + платные альтернативы из схемы', async () => {
    coffeeCat = await mkCategory('Кофе')
    milkCat = await mkCategory('Молоко', { selectionMode: 'single', minSelect: 0, maxSelect: 1 })
    oat = await mkProduct('Молоко овсяное', 50, milkCat)
    coconut = await mkProduct('Молоко кокосовое', 60, milkCat)
    cappuccino = await mkProduct('Капучино', 250, coffeeCat)
    link(cappuccino, `u-cap-${T}`)
    link(oat, `u-oat-${T}`)
    link(coconut, `u-coc-${T}`)

    const save = await adm('POST', `/products/${cappuccino}/milk`, {
      name: `Молоко для капучино ${T}`,
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
        { productId: oat, label: 'Молоко овсяное', isDefault: false, isFree: false, sendToReceipt: true },
        { productId: coconut, label: 'Молоко кокосовое', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(save.s).toBe(200)

    const cfg = await configuration(cappuccino)
    const milk = cfg.milk.byProductId[String(cappuccino)]
    expect(cfg.milk.required).toBe(true)
    expect(milk.options).toHaveLength(3)
    expect(milk.options.find((o: any) => o.isDefault)).toMatchObject({
      productId: null, isFree: true, sendToReceipt: false, available: true,
    })
    expect(milk.options.filter((o: any) => !o.isFree).every((o: any) => o.sendToReceipt && o.evotorUuid)).toBe(true)
    expect(cfg.additions?.byProductId?.[String(cappuccino)]?.options ?? []).toHaveLength(0)
    expect(cfg.configErrors).toEqual([])
    // форма ответа зафиксирована
    expectShape('cappuccino-configuration', cfg)

    const p = await catalogProduct(cappuccino)
    expect(p.milk).toHaveLength(3)
    expect(p.milk.filter((m: any) => !m.isFree).every((m: any) => !!m.evotorUuid)).toBe(true)
    expectShape('cappuccino-catalog-product', p)

    // PWA: тот же источник, отдельный блок молока
    const pwa = guestMenuConfig(db, cappuccino, STORE)
    expect(pwa?.milk?.required).toBe(true)
    expect(pwa?.milk?.options).toHaveLength(3)
    expectShape('cappuccino-pwa', pwa)
  })

  it('американо «после V1»: платное молоко, выбор необязателен', async () => {
    americanoPaid = await mkProduct('Американо платное', 150, coffeeCat)
    link(americanoPaid, `u-amep-${T}`)
    const save = await adm('POST', `/products/${americanoPaid}/milk`, {
      name: `Молоко платно ${T}`,
      required: false,
      variants: [
        { productId: oat, label: 'Молоко овсяное', isDefault: true, isFree: false, sendToReceipt: true },
        { productId: coconut, label: 'Молоко кокосовое', isDefault: false, isFree: false, sendToReceipt: true },
      ],
    })
    expect(save.s).toBe(200)

    const cfg = await configuration(americanoPaid)
    expect(cfg.milk.required).toBe(false)
    const opts = cfg.milk.byProductId[String(americanoPaid)].options
    expect(opts).toHaveLength(2)
    expect(opts.every((o: any) => o.isFree === false && o.sendToReceipt === true)).toBe(true)
    expect(opts.find((o: any) => o.isDefault)).toMatchObject({ productId: oat })
    expectShape('americano-paid-configuration', cfg)
  })

  it('американо «до V1»: молоко приходит добавками категории', async () => {
    americanoLegacy = await mkProduct('Американо добавки', 150, coffeeCat)
    link(americanoLegacy, `u-amel-${T}`)
    const r = await adm('POST', `/products/${americanoLegacy}/addon-categories`, { categories: [milkCat] })
    expect(r.s).toBe(200)

    const cfg = await configuration(americanoLegacy)
    expect(cfg.milk).toBeNull()
    const opts = cfg.additions.byProductId[String(americanoLegacy)].options as any[]
    expect(opts.map((o) => Number(o.productId)).sort()).toEqual([oat, coconut].sort())
    expect(opts.every((o) => o.groupKey === String(milkCat))).toBe(true)
    expectShape('americano-legacy-configuration', cfg)
  })

  it('цена замены = цена напитка + полная цена альтернативы; база бесплатна', async () => {
    const cfg = await configuration(cappuccino)
    const opts = cfg.milk.byProductId[String(cappuccino)].options as any[]
    const base = opts.find((o) => o.isFree)
    const alt = opts.find((o) => Number(o.productId) === coconut)

    const withAlt = resolveItemModifiers(db, cappuccino, 250, [
      { modifierId: String(alt.id), groupKey: 'milk' },
    ])
    expect(withAlt.unitPrice).toBe(250 + 60)

    const withBase = resolveItemModifiers(db, cappuccino, 250, [
      { modifierId: String(base.id), groupKey: 'milk' },
    ])
    expect(withBase.unitPrice).toBe(250)
  })

  it('visible_addon_groups: числовой ключ категории читается, легаси-поле остаётся рабочим', async () => {
    // uuid нужен, иначе channel 'devices' отбросит платные опции ещё до проверки видимости
    const uuids = new Map<number, string>([[oat, 'u-oat'], [coconut, 'u-coc']])
    const visibleNow = () =>
      filterToppings(addonOptionsForProduct(db, americanoLegacy, null, uuids), {
        channel: 'devices',
        visible: effectiveVisibleGroups(db, americanoLegacy),
      })
    expect(visibleNow().length).toBe(2) // NULL = «все группы»

    // ключ = id категории: читается и фильтрует корректно (не превращается в 'extra')
    db.prepare('UPDATE products SET visible_addon_groups=? WHERE id=?')
      .run(JSON.stringify([String(milkCat)]), americanoLegacy)
    expect(visibleNow().length).toBe(2)

    // чужой ключ: группа скрыта
    db.prepare('UPDATE products SET visible_addon_groups=? WHERE id=?')
      .run(JSON.stringify(['999999']), americanoLegacy)
    expect(visibleNow().length).toBe(0)

    // пустой массив = «ничего не видно» (NULL — это «все»)
    db.prepare('UPDATE products SET visible_addon_groups=? WHERE id=?')
      .run(JSON.stringify([]), americanoLegacy)
    expect(visibleNow().length).toBe(0)

    db.prepare('UPDATE products SET visible_addon_groups=NULL WHERE id=?').run(americanoLegacy)
    expect(visibleNow().length).toBe(2)
  })

  it('вложенная заготовка portion_mode=proportional в нормы не раскрывается (как сейчас)', async () => {
    const milkItem = Number(db.prepare(
      `INSERT INTO stock_items(name, kind, unit, active, created_at, updated_at) VALUES(?,?,?,1,?,?)`,
    ).run(`Молоко склад ${T}`, 'raw', 'ml', T, T).lastInsertRowid)

    const sub = await adm('POST', '/cost/tech-cards', {
      name: `Молоко заготовка ${T}`, kind: 'semi', outputQty: 100, outputUnit: 'ml',
      portionMode: 'proportional',
      lines: [{ stockItemId: milkItem, qtyBrutto: 100 }],
    })
    expect(sub.s).toBe(200)

    const dish = Number((await adm('POST', '/products', { name: `Латте норма ${T}`, price: 300, icon: 'Coffee', available: true })).j.id)
    const card = await adm('POST', '/cost/tech-cards', {
      name: `Латте техкарта ${T}`, kind: 'dish', productId: dish,
      lines: [{ childCardId: Number(sub.j.card.id), qtyBrutto: 50 }],
    })
    expect(card.s).toBe(200)

    const projection = await adm('POST', `/cost/tech-cards/${Number(card.j.card.id)}/publish`, {})
    expect(projection.s).toBe(200)
    // Сейчас норма дочерней заготовки в проекцию не попадает — это поведение и фиксируем.
    const norms = db.prepare('SELECT COUNT(*) AS n FROM product_stock_norms WHERE product_id=?').get(dish) as { n: number }
    expect(norms.n).toBe(0)
    expect(projectCard(Number(card.j.card.id)).norms).toBe(0)
  })
})
