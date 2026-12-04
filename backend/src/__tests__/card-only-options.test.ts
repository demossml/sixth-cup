/**
 * «Всё в карточке товара»: добавки и молоко правятся из карточки, общая схема клонируется.
 * Группы добавок — справочник владельца: создание/удаление через API, произвольные ключи.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-card-only-'))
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
const STORE = `store-card-${T}`

const catalog = async () =>
  (await (await app.request(`/api/devices/catalog?storeUuid=${encodeURIComponent(STORE)}`)).json()) as any
const configuration = async (productId: number) =>
  (await (await app.request(
    `/api/devices/products/${productId}/configuration?storeUuid=${encodeURIComponent(STORE)}`,
    { headers: { 'X-Evotor-Store-Uuid': STORE } },
  )).json()) as any

const mkProduct = async (name: string, price = 250): Promise<number> => {
  const r = await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true })
  expect(r.s).toBeLessThan(400)
  return Number(r.j.id)
}
const link = (productId: number, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(productId, STORE, `${uuid}-${T}`)

const findProduct = (j: any, name: string) => (j.products as any[]).find((p) => String(p.name).startsWith(name))

describe('добавки и молоко из карточки товара', () => {
  it('создаёт схему добавок для товара и отдаёт её кассе', async () => {
    const syrup = await mkProduct('Сироп-карточка', 50)
    link(syrup, 'u-syrup-card')
    const drinkId = await mkProduct('Латте-карточка')
    link(drinkId, 'u-latte-card')

    const r = await adm('POST', `/products/${drinkId}/addons`, {
      options: [{ kind: 'product', productId: syrup, groupKey: 'syrup', maxCount: 1 }],
    })
    expect(r.s).toBe(200)
    expect(r.j.schemeId).toBeGreaterThan(0)
    expect(r.j.cloned).toBe(false)

    const cfg = await configuration(drinkId)
    const names = cfg.additions.byProductId[String(drinkId)].options.map((o: any) => String(o.name))
    expect(names).toContain(`Сироп-карточка-${T}`)
  })

  it('клонирует общую схему при правке из карточки и не меняет соседа', async () => {
    const syrup = await mkProduct('Сироп-клон', 50)
    link(syrup, 'u-syrup-clone')
    const foam = await mkProduct('Пенка-клон', 40)
    link(foam, 'u-foam-clone')
    const foamGroup = await adm('POST', '/addon-groups', { label: 'Пенки', key: 'foam' })
    expect([200, 201, 409]).toContain(foamGroup.s)

    const shared = await adm('POST', '/modifier-schemes', {
      name: `Общая-${T}`,
      options: [{ kind: 'product', productId: syrup, groupKey: 'syrup', maxCount: 1 }],
    })
    const schemeId = Number(shared.j.id)
    const a = await mkProduct('А-клон')
    const b = await mkProduct('Б-клон')
    for (const id of [a, b]) {
      link(id, `u-clone-${id}`)
      const p = await adm('POST', '/products', { id, name: `Товар-клон-${id}-${T}`, price: 250, icon: 'Coffee', available: true, modifierSchemeId: schemeId })
      expect(p.s).toBeLessThan(400)
    }

    const edit = await adm('POST', `/products/${b}/addons`, {
      options: [{ kind: 'product', productId: foam, groupKey: 'foam', maxCount: 1 }],
    })
    expect(edit.s).toBe(200)
    expect(edit.j.cloned).toBe(true)
    expect(edit.j.schemeId).not.toBe(schemeId)

    const namesA = (await configuration(a)).additions.byProductId[String(a)].options.map((o: any) => String(o.name))
    const namesB = (await configuration(b)).additions.byProductId[String(b)].options.map((o: any) => String(o.name))
    expect(namesA).toContain(`Сироп-клон-${T}`)
    expect(namesB).toContain(`Пенка-клон-${T}`)
    expect(namesB).not.toContain(`Сироп-клон-${T}`)
  })

  it('создаёт молоко из карточки и клонирует общую схему', async () => {
    const oat = await mkProduct('Овсяное-карточка', 60)
    link(oat, 'u-oat-card')
    const first = await mkProduct('Флэт-1')
    const second = await mkProduct('Флэт-2')
    for (const id of [first, second]) link(id, `u-flat-${id}`)

    const r1 = await adm('POST', `/products/${first}/milk`, {
      variants: [
        { label: 'Обычное молоко', isFree: true, isDefault: true },
        { label: 'Овсяное', productId: oat, sendToReceipt: true },
      ],
    })
    expect(r1.s).toBe(200)
    expect(r1.j.variants.length).toBe(2)

    const schemeId = Number(r1.j.schemeId)
    await adm('POST', '/products', { id: second, name: `Флэт-2-${T}`, price: 250, icon: 'Coffee', available: true, milkSchemeId: schemeId })

    const r2 = await adm('POST', `/products/${second}/milk`, {
      variants: [
        { label: 'Обычное молоко', isFree: true, isDefault: true },
        { label: 'Овсяное', productId: oat, sendToReceipt: true },
        { label: 'Кокосовое', isFree: true },
      ],
    })
    expect(r2.s).toBe(200)
    expect(r2.j.cloned).toBe(true)

    const cfgFirst = await configuration(first)
    const cfgSecond = await configuration(second)
    expect(cfgFirst.milk.byProductId[String(first)].options.length).toBe(2)
    expect(cfgSecond.milk.byProductId[String(second)].options.length).toBe(3)
  })
})

describe('галка группы = все добавки этой группы', () => {
  const mkModifier = async (name: string, price: number, groupKey: string) => {
    const r = await adm('POST', '/modifiers', { name: `${name}-${T}`, price, groupKey, available: true })
    expect(r.s).toBe(200)
    return r.j as { id: number; productId?: number | null }
  }

  it('«Сиропы» раскрываются во все сиропы группы, а не в одну позицию', async () => {
    const vanilla = await mkModifier('Сироп ваниль-гр', 40, 'syrup')
    const caramel = await mkModifier('Сироп карамель-гр', 45, 'syrup')
    const nut = await mkModifier('Сироп орех-гр', 50, 'syrup')
    for (const m of [vanilla, caramel, nut]) {
      // Платная добавка продаётся только с uuid на точке.
      if (m.productId) link(Number(m.productId), `u-mod-${m.id}`)
    }
    const drinkId = await mkProduct('Раф-группа-сиропов')
    link(drinkId, 'u-raf-groups')

    const r = await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup'] })
    expect(r.s).toBe(200)
    expect(r.j.groups).toEqual(['syrup'])
    expect(r.j.goods.syrup).toBeGreaterThanOrEqual(3)

    const cfg = await configuration(drinkId)
    const opts = cfg.additions.byProductId[String(drinkId)].options
    const names = opts.map((o: any) => String(o.name))
    expect(names).toEqual(expect.arrayContaining([
      `Сироп ваниль-гр-${T}`, `Сироп карамель-гр-${T}`, `Сироп орех-гр-${T}`,
    ]))
    // zero-option группы остаётся (подпись из справочника)
    expect(opts.some((o: any) => o.groupKey === 'syrup' && o.zeroOption)).toBe(true)

    // галки сохраняются на карточке и работают как фильтр
    const row = (await adm('GET', '/products')).j.products.find((p: any) => p.id === drinkId)
    expect(JSON.parse(row.visibleAddonGroups)).toEqual(['syrup'])
  })

  it('снятая галка убирает всю секцию, вторая группа остаётся', async () => {
    const drinkId = await mkProduct('Раф-две-группы')
    link(drinkId, 'u-raf-two')
    const coco = await mkModifier('Сироп кокос-гр', 40, 'syrup')
    const marshmallow = await mkModifier('Топпинг зефир-гр', 35, 'topping')
    for (const m of [coco, marshmallow]) {
      if (m.productId) link(Number(m.productId), `u-mod-${m.id}`)
    }

    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup', 'topping'] })
    const both = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options
    expect(new Set(both.map((o: any) => o.groupKey))).toEqual(new Set(['syrup', 'topping']))

    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['topping'] })
    const onlyTopping = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options
    expect(new Set(onlyTopping.map((o: any) => o.groupKey))).toEqual(new Set(['topping']))
  })
})

describe('параметры группы: признак добавки, обязательность, лимит, порядок', () => {
  const mkMod = async (name: string, price: number, groupKey: string) => {
    const r = await adm('POST', '/modifiers', { name: `${name}-${T}`, price, groupKey, available: true })
    expect(r.s).toBe(200)
    return r.j as { id: number; productId?: number | null }
  }

  it('группа «не для добавок» не принимается в карточке', async () => {
    await adm('POST', '/addon-groups', { label: 'Служебная', key: `service_${T}`, isAddon: false })
    const drinkId = await mkProduct('Служебный напиток')
    const r = await adm('POST', `/products/${drinkId}/option-groups`, { groups: [`service_${T}`] })
    expect(r.s).toBe(400)
    expect(String(r.j.error ?? r.j.message ?? '')).toMatch(/не используется как добавка/)
  })

  it('обязательная группа проставляет required, лимит — max_count, порядок берётся из группы', async () => {
    const first = await mkMod('Сироп-обяз', 40, 'syrup')
    const second = await mkMod('Топпинг-лимит', 35, 'topping')
    for (const m of [first, second]) if (m.productId) link(Number(m.productId), `u-param-${m.id}`)

    await adm('PATCH', '/addon-groups/syrup', { minSelect: 1, maxSelect: 3, sortOrder: 10 })
    await adm('PATCH', '/addon-groups/topping', { minSelect: 0, maxSelect: 1, sortOrder: 5 })

    const drinkId = await mkProduct('Порядок-напиток')
    link(drinkId, 'u-order-drink')
    // галки ставим в обратном порядке — сервер обязан выстроить по sort_order группы
    const r = await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup', 'topping'] })
    expect(r.s).toBe(200)

    const cfg = await configuration(drinkId)
    const opts = cfg.additions.byProductId[String(drinkId)].options as any[]
    const syrupOpts = opts.filter((o) => o.groupKey === 'syrup')
    const toppingOpts = opts.filter((o) => o.groupKey === 'topping')
    expect(syrupOpts.length).toBeGreaterThan(0)
    expect(syrupOpts.every((o) => o.maxCount === 3 && o.required === true)).toBe(true)
    // у обязательной группы нет «Без сиропа»: выбор обязан быть сделан
    expect(syrupOpts.some((o) => o.zeroOption)).toBe(false)
    expect(toppingOpts.every((o) => o.maxCount === 1 && o.required === false)).toBe(true)
    // topping идёт первым: у него sort_order 5 против 10 у сиропов
    expect(opts.findIndex((o) => o.groupKey === 'topping')).toBeLessThan(opts.findIndex((o) => o.groupKey === 'syrup'))
  })
})

describe('товар ссылается на группу, а не копирует её', () => {
  const mkMod = async (name: string, price: number, groupKey: string) => {
    const r = await adm('POST', '/modifiers', { name: `${name}-${T}`, price, groupKey, available: true })
    expect(r.s).toBe(200)
    return r.j as { id: number; productId?: number | null }
  }

  it('новая позиция в группе сразу видна в товаре, без повторного сохранения карточки', async () => {
    const vanilla = await mkMod('Сироп-динамика', 40, 'syrup')
    if (vanilla.productId) link(Number(vanilla.productId), `u-dyn-${vanilla.id}`)

    const drinkId = await mkProduct('Динамика-напиток')
    link(drinkId, 'u-dyn-drink')
    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup'] })

    const before = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options as any[]
    expect(before.map((o) => o.name)).toContain(`Сироп-динамика-${T}`)

    // Добавили позицию в группу — карточку НЕ трогали
    const honey = await mkMod('Сироп-мёд', 45, 'syrup')
    if (honey.productId) link(Number(honey.productId), `u-dyn-${honey.id}`)
    const after = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options as any[]
    expect(after.map((o) => o.name)).toContain(`Сироп-мёд-${T}`)

    // Убрали позицию из группы (выключили) — сразу исчезла из товара
    await adm('POST', '/modifiers', { id: honey.id, name: `Сироп-мёд-${T}`, price: 45, groupKey: 'syrup', available: false })
    const without = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options as any[]
    expect(without.map((o) => o.name)).not.toContain(`Сироп-мёд-${T}`)
  })

  it('выключенная группа пропадает из товара, удалённая — не ломает карточку', async () => {
    const mod = await mkMod('Сироп-выкл', 40, 'syrup')
    if (mod.productId) link(Number(mod.productId), `u-off-${mod.id}`)
    const drinkId = await mkProduct('Выкл-напиток')
    link(drinkId, 'u-off-drink')
    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup'] })

    await adm('PATCH', '/addon-groups/syrup', { active: false })
    const cfgOff = await configuration(drinkId)
    expect(cfgOff.additions).toBeNull()

    await adm('PATCH', '/addon-groups/syrup', { active: true })
    const cfgOn = await configuration(drinkId)
    expect(cfgOn.additions).not.toBeNull()

    // Группа, удалённая из справочника (link остаётся) — секция просто не отдаётся, товар жив
    const ghost = await adm('POST', '/addon-groups', { label: 'Временная', key: `ghost_${T}` })
    expect(ghost.s).toBe(201)
    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup', `ghost_${T}`] })
    db.prepare('DELETE FROM addon_groups WHERE key=?').run(`ghost_${T}`)
    const cfgGhost = await configuration(drinkId)
    expect(cfgGhost.additions).not.toBeNull()
    expect(
      (cfgGhost.additions.byProductId[String(drinkId)].options as any[]).every((o) => o.groupKey === 'syrup'),
    ).toBe(true)
  })

  it('заказ принимает опцию группы и считает её цену', async () => {
    const mod = await mkMod('Сироп-цена', 55, 'syrup')
    if (mod.productId) link(Number(mod.productId), `u-price-${mod.id}`)
    const drinkId = await mkProduct('Цена-напиток', 200)
    link(drinkId, 'u-price-drink')
    await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['syrup'] })

    const opts = (await configuration(drinkId)).additions.byProductId[String(drinkId)].options as any[]
    const syrup = opts.find((o) => o.name === `Сироп-цена-${T}`)
    expect(syrup).toBeTruthy()

    const { resolveItemModifiers } = await import('../modules/orders/pricing')
    const res = resolveItemModifiers(
      db as never,
      drinkId,
      200,
      [{ modifierId: String(syrup.id), groupKey: 'syrup' }],
    )
    expect(res.unitPrice).toBe(255)
  })
})

describe('один save групп и предупреждения', () => {
  const mkMod = async (name: string, price: number, groupKey: string) => {
    const r = await adm('POST', '/modifiers', { name: `${name}-${T}`, price, groupKey, available: true })
    expect(r.s).toBe(200)
    return r.j as { id: number; productId?: number | null }
  }

  it('POST /products с галками создаёт связи — состав сразу из группы', async () => {
    const mod = await mkMod('Сироп-save', 40, 'syrup')
    if (mod.productId) link(Number(mod.productId), `u-save-${mod.id}`)
    const drinkId = await mkProduct('Сейв-напиток')

    // Имитируем «одну кнопку Сохранить»: галки уходят вместе с товаром.
    const r = await adm('POST', '/products', {
      id: drinkId, name: `Сейв-напиток-${T}`, price: 250, icon: 'Coffee', available: true,
      visibleAddonGroups: ['syrup'],
    })
    expect(r.s).toBe(200)

    const links = db.prepare('SELECT group_key AS k FROM product_addon_groups WHERE product_id=?').all(drinkId) as { k: string }[]
    expect(links.map((l) => l.k)).toEqual(['syrup'])

    const cfg = await configuration(drinkId)
    const opts = cfg.additions.byProductId[String(drinkId)].options as any[]
    expect(opts.map((o) => o.groupKey)).toContain('syrup')
    expect(opts.map((o) => o.name)).toContain(`Сироп-save-${T}`)
  })

  it('молоко нельзя привязать как группу добавок', async () => {
    const drinkId = await mkProduct('Молоко-гард')
    const r = await adm('POST', `/products/${drinkId}/option-groups`, { groups: ['milk'] })
    expect(r.s).toBe(400)
    expect(String(r.j.error ?? '')).toMatch(/схемой молока/)
  })

  it('пустая группа даёт предупреждение, а не тихую пустоту', async () => {
    const created = await adm('POST', '/addon-groups', { label: `Пустая-${T}`, key: `empty_${T}` })
    expect(created.s).toBe(201)
    const drinkId = await mkProduct('Пустая-секция')
    const r = await adm('POST', `/products/${drinkId}/option-groups`, { groups: [`empty_${T}`] })
    expect(r.s).toBe(200)
    expect(r.j.goods[`empty_${T}`]).toBe(0)
    expect(r.j.warnings.join(' ')).toMatch(/нет доступных добавок/)
  })

  it('справочник отдаёт превью состава группы', async () => {
    const mod = await mkMod('Сироп-превью', 40, 'syrup')
    expect(mod.id).toBeGreaterThan(0)
    const groups = (await adm('GET', '/addon-groups/all')).j.groups as any[]
    const syrup = groups.find((g) => g.key === 'syrup')
    expect(Array.isArray(syrup.goodsList)).toBe(true)
    expect(syrup.goodsList.join(' ')).toContain(`Сироп-превью-${T}`)
  })
})

describe('группы добавок: создание и удаление владельцем', () => {
  it('создаёт группу с ключом из названия и принимает её в опциях', async () => {
    const created = await adm('POST', '/addon-groups', { label: `Топпинги-${T}` })
    expect(created.s).toBe(201)
    expect(String(created.j.key)).toMatch(/^[a-z0-9_]+$/)

    const dup = await adm('POST', '/addon-groups', { label: `Топпинги-${T}` })
    expect(dup.s).toBe(409)

    const drinkId = await mkProduct('Раф-группы')
    link(drinkId, 'u-raf-card')
    const product = await mkProduct('Добавка-в-новой-группе', 35)
    link(product, 'u-newgroup-addon')

    const r = await adm('POST', `/products/${drinkId}/addons`, {
      options: [{ kind: 'product', productId: product, groupKey: created.j.key, maxCount: 1 }],
    })
    expect(r.s).toBe(200)

    const pwa = (await (await app.request(`/api/directory/config/${drinkId}`)).json()) as any
    const groups = (pwa.addons ?? []).map((g: any) => String(g.key))
    expect(groups).toContain(created.j.key)
  })

  it('не удаляет непустую группу и удаляет пустую', async () => {
    const used = await adm('POST', '/addon-groups', { label: `Занятая-${T}`, key: `busy_${T}` })
    expect(used.s).toBe(201)
    const product = await mkProduct('Занятая-добавка', 20)
    const drinkId = await mkProduct('Занятый-напиток')
    await adm('POST', `/products/${drinkId}/addons`, {
      options: [{ kind: 'product', productId: product, groupKey: used.j.key, maxCount: 1 }],
    })

    const denied = await adm('DELETE', `/addon-groups/${used.j.key}`)
    expect(denied.s).toBe(409)

    const empty = await adm('POST', '/addon-groups', { label: `Пустая-${T}`, key: `free_${T}` })
    expect(empty.s).toBe(201)
    const ok = await adm('DELETE', `/addon-groups/${empty.j.key}`)
    expect(ok.s).toBe(200)
  })

  it('справочник не подменяется константами, когда таблица пуста', async () => {
    db.prepare('DELETE FROM addon_groups').run()
    const r = await adm('GET', '/addon-groups/all')
    expect(r.s).toBe(200)
    expect(r.j.groups).toEqual([])
  })
})

describe('объёмы: размеры карточки — единственный источник', () => {
  it('касса берёт объёмы из размеров, а не из схемы объёмов', async () => {
    const card = await mkProduct('Американо-размеры', 200)
    const small = await mkProduct('Американо-размеры маленький', 200)
    link(card, 'u-size-card')
    link(small, 'u-size-card-small')
    const group = await adm('POST', '/product-groups', {
      name: `Американо-размеры-${T}`,
      icon: 'Coffee',
      variants: [
        { label: '200 мл', price: 200, sizeValue: 200, sizeUnit: 'ml', available: true },
        { label: '400 мл', price: 300, sizeValue: 400, sizeUnit: 'ml', available: true },
      ],
    })
    expect(group.s).toBeLessThan(400)

    const j = await catalog()
    const row = (j.products as any[]).find(
      (p) => String(p.name).startsWith('Американо-размеры-') && (p.volumes ?? []).length > 1,
    )
    expect(row).toBeTruthy()
    const labels = (row.volumes ?? []).map((v: any) => String(v.label))
    expect(labels).toContain('200 мл')
    expect(labels).toContain('400 мл')
    expect((row.volumes ?? []).every((v: any) => v.productId != null)).toBe(true)
  })
})
