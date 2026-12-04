/**
 * Группы опций на товаре (галки) + «только то, что в продаже».
 *
 * Правила:
 *  • `visible_addon_groups` = NULL → все группы схемы (легаси);
 *  • массив ключей (`milk` + addon group keys) → только они;
 *  • настройка карточки (`product_groups`) — фолбэк для SKU;
 *  • недоступные опции не отдаются вовсе (не серым), zero-option остаётся;
 *  • валидация заказа (orders/pricing) продолжает видеть полную схему.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-visible-groups-'))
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
const STORE = `store-vis-${T}`
const STORE_OTHER = `store-vis-other-${T}`

const catalog = async (store: string) =>
  (await (await app.request(`/api/devices/catalog?storeUuid=${encodeURIComponent(store)}`)).json()) as any

const configuration = async (productId: number, store: string) =>
  (await (await app.request(
    `/api/devices/products/${productId}/configuration?storeUuid=${encodeURIComponent(store)}`,
    { headers: { 'X-Evotor-Store-Uuid': store } },
  )).json()) as any

const mkProduct = async (name: string, price = 250): Promise<number> => {
  const r = await adm('POST', '/products', { name: `${name}-${T}`, price, icon: 'Coffee', available: true })
  expect(r.s).toBeLessThan(400)
  return Number(r.j.id)
}

const link = (productId: number, store: string, uuid: string) =>
  db.prepare('INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid) VALUES(?,?,?)')
    .run(productId, store, uuid)

const findProduct = (j: any, name: string) => (j.products as any[]).find((p) => String(p.name).startsWith(name))

const toppingNames = (j: any, name: string): string[] =>
  (findProduct(j, name)?.toppings as any[]).map((t) => String(t.name).replace(`-${T}`, '')).sort()

let drinkId = 0
let syrupProductId = 0
let sprinkleProductId = 0
let addonSchemeId = 0
let milkSchemeId = 0
let oatProductId = 0
let syrupOptionId = 0
let sprinkleOptionId = 0

async function seed() {
  const cat = await adm('POST', '/categories', { name: `кофе-${T}`, sortOrder: 1 })
  // Справочник групп пуст (группы создаются из реальных добавок) — заводим нужные явно.
  await adm('POST', '/addon-groups', { label: 'Сиропы', key: 'syrup', zeroLabel: 'Без сиропа' })
  await adm('POST', '/addon-groups', { label: 'Посыпки', key: 'sprinkle' })

  // Платные опции: молоко, сироп, посыпка — все товары с uuid на точке.
  oatProductId = await mkProduct('Овсяное молоко', 60)
  syrupProductId = await mkProduct('Сироп ваниль', 50)
  sprinkleProductId = await mkProduct('Посыпка орех', 30)
  for (const [id, uuid] of [[oatProductId, 'u-oat'], [syrupProductId, 'u-syrup'], [sprinkleProductId, 'u-sprinkle']] as const) {
    link(Number(id), STORE, `${uuid}-${T}`)
  }

  milkSchemeId = Number((await adm('POST', '/milk-schemes', {
    name: `Молоко-${T}`,
    variants: [
      { label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false },
      { label: 'Овсяное', productId: oatProductId, isFree: false, sendToReceipt: true },
    ],
  })).j.scheme.id)

  // Групповые опции = добавки справочника: связываем их с уже созданными товарами.
  await adm('POST', '/modifiers', { name: `Сироп ваниль-${T}`, price: 50, groupKey: 'syrup', available: true, linkedProductId: syrupProductId })
  await adm('POST', '/modifiers', { name: `Посыпка орех-${T}`, price: 30, groupKey: 'sprinkle', available: true, linkedProductId: sprinkleProductId })

  const scheme = await adm('POST', '/modifier-schemes', {
    name: `Добавки-${T}`,
    options: [
      { kind: 'product', groupKey: 'syrup', productId: syrupProductId, maxCount: 1 },
      { kind: 'product', groupKey: 'sprinkle', productId: sprinkleProductId, maxCount: 1 },
    ],
  })
  addonSchemeId = Number(scheme.j.id)

  const preview = (await adm('GET', `/modifier-schemes/${addonSchemeId}/preview`)).j.items as any[]
  syrupOptionId = Number(preview.find((i) => Number(i.productId) === syrupProductId)?.id)
  sprinkleOptionId = Number(preview.find((i) => Number(i.productId) === sprinkleProductId)?.id)

  drinkId = await mkProduct('Капучино-группы')
  link(drinkId, STORE, `u-drink-${T}`)
  await adm('POST', '/products', {
    id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
    categoryId: Number(cat.j.id),
    milkSchemeId, modifierSchemeId: addonSchemeId,
  })
}

describe('галки групп на товаре', () => {
  it('NULL — показываем все группы схемы (легаси)', async () => {
    await seed()
    const j = await catalog(STORE)
    expect(toppingNames(j, 'Капучино-группы')).toEqual(['Без сиропа', 'Посыпка орех', 'Сироп ваниль'])

    const cfg = await configuration(drinkId, STORE)
    expect(cfg.milk.byProductId[String(drinkId)].options.length).toBe(2)
    expect(cfg.additions.byProductId[String(drinkId)].options.length).toBe(3)
  })

  it('["milk","syrup"] — только молоко и сиропы', async () => {
    expect((await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      milkSchemeId, modifierSchemeId: addonSchemeId, visibleAddonGroups: ['milk', 'syrup'],
    })).s).toBe(200)

    const j = await catalog(STORE)
    // Посыпки скрыты целиком; zero-option сиропов остаётся.
    expect(toppingNames(j, 'Капучино-группы')).toEqual(['Без сиропа', 'Сироп ваниль'])
    const product = findProduct(j, 'Капучино-группы')
    expect(product.config.addons.options.every((o: any) => o.groupKey === 'syrup')).toBe(true)

    const cfg = await configuration(drinkId, STORE)
    expect(cfg.milk.byProductId[String(drinkId)].options.length).toBe(2)
    expect(cfg.additions.byProductId[String(drinkId)].options.every((o: any) => o.groupKey === 'syrup')).toBe(true)
  })

  it('["sprinkle"] — секции молока нет ни на кассе, ни в PWA', async () => {
    expect((await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      milkSchemeId, modifierSchemeId: addonSchemeId, visibleAddonGroups: ['sprinkle'],
    })).s).toBe(200)

    const cfg = await configuration(drinkId, STORE)
    // Молоко снято галкой: блок отсутствует и выбор не обязателен.
    expect(cfg.milk).toBeNull()
    expect(cfg.additions.byProductId[String(drinkId)].options.every((o: any) => o.groupKey === 'sprinkle')).toBe(true)

    const j = await catalog(STORE)
    expect(toppingNames(j, 'Капучино-группы')).toEqual(['Посыпка орех'])
    expect(findProduct(j, 'Капучино-группы').milk).toEqual([])

    const { guestMenuConfig } = await import('../modules/catalog/guestMenuConfig')
    const guest = guestMenuConfig(db, drinkId, STORE)!
    expect(guest.milk).toBeNull()
    expect((guest.addons ?? []).map((g) => g.key)).toEqual(['sprinkle'])
  })

  it('настройка карточки (product_groups) работает как фолбэк для размеров', async () => {
    const g = await adm('POST', '/product-groups', {
      name: `Латте-группы-${T}`, icon: 'Coffee', sortOrder: 0,
      milkSchemeId, modifierSchemeId: addonSchemeId,
      visibleAddonGroups: ['milk', 'syrup'],
      variants: [{ label: '300 мл', price: 280 }, { label: '400 мл', price: 330 }],
    })
    expect(g.s).toBe(200)
    const rows = ((await adm('GET', '/product-groups')).j.groups as any[]).find((x) => x.id === g.j.id).variants as any[]
    for (const v of rows) link(Number(v.id), STORE, `u-latte-${v.id}-${T}`)

    // Фолбэк действует только если у SKU пусто — здесь у размеров значения нет.
    db.prepare('UPDATE products SET visible_addon_groups=NULL WHERE group_id=?').run(g.j.id)

    const cfg = await configuration(Number(rows[0].id), STORE)
    expect(cfg.milk.byProductId[String(rows[0].id)].options.length).toBe(2)
    expect(cfg.additions.byProductId[String(rows[0].id)].options.every((o: any) => o.groupKey === 'syrup')).toBe(true)

    const groupRow = (await adm('GET', '/product-groups')).j.groups.find((x: any) => x.id === g.j.id)
    expect(JSON.parse(groupRow.visibleAddonGroups)).toEqual(['milk', 'syrup'])
  })
})

describe('только «в продаже»', () => {
  it('платная опция без uuid на точке не отдаётся, zero остаётся', async () => {
    // Возвращаем «все группы»: проверяем фильтр доступности, а не галки.
    await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      milkSchemeId, modifierSchemeId: addonSchemeId, visibleAddonGroups: null,
    })
    // Удаляем связь сиропа именно на этой точке — uuid «соседней» не подставляется.
    db.prepare('DELETE FROM product_store_links WHERE product_id=? AND store_uuid=?').run(syrupProductId, STORE)
    link(syrupProductId, STORE_OTHER, `u-syrup-other-${T}`)

    const j = await catalog(STORE)
    const names = toppingNames(j, 'Капучино-группы')
    expect(names).toContain('Без сиропа')
    expect(names).not.toContain('Сироп ваниль')
    expect(names).toContain('Посыпка орех')

    // Гость: без продажи на точке платного сиропа нет.
    const { guestMenuConfig } = await import('../modules/catalog/guestMenuConfig')
    const guest = guestMenuConfig(db, drinkId, STORE)!
    const guestOptions = (guest.addons ?? []).flatMap((gr) => gr.options).map((o) => o.name)
    expect(guestOptions).toContain('Без сиропа')
    expect(guestOptions).not.toContain(`Сироп ваниль-${T}`)
  })

  it('валидация заказа по-прежнему принимает опцию, скрытую галкой', async () => {
    const { resolveItemModifiers } = await import('../modules/orders/pricing')
    // «Посыпки» могли быть скрыты галкой — корзина, собранная до правки, должна приниматься.
    const res = resolveItemModifiers(
      db as never,
      drinkId,
      250,
      [{ modifierId: String(sprinkleOptionId), groupKey: 'sprinkle' }],
    )
    expect(res.modifiers).toHaveLength(1)
    expect(res.modifiers[0]).toMatchObject({ optionId: String(sprinkleOptionId) })

    const syrup = resolveItemModifiers(db as never, drinkId, 250, [{ modifierId: String(syrupOptionId), groupKey: 'syrup' }])
    expect(syrup.modifiers).toHaveLength(1)
  })
})

describe('валидация настроек', () => {
  it('синонимы приводятся к ключам справочника', async () => {
    const r = await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      milkSchemeId, modifierSchemeId: addonSchemeId, visibleAddonGroups: ['сироп', 'MILK'],
    })
    expect(r.s).toBe(200)
    const row = (await adm('GET', '/products')).j.products.find((p: any) => Number(p.id) === drinkId)
    expect(JSON.parse(row.visibleAddonGroups).sort()).toEqual(['milk', 'syrup'])
  })

  it('неизвестная группа → 400 с понятной ошибкой (галки только из справочника)', async () => {
    const r = await adm('POST', '/products', {
      id: drinkId, name: `Капучино-группы-${T}`, price: 250, icon: 'Coffee', available: true,
      milkSchemeId, modifierSchemeId: addonSchemeId, visibleAddonGroups: ['no_such_group'],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toContain('no_such_group')
    // Ничего не сохранилось: прежнее значение не затёрто.
    const row = (await adm('GET', '/products')).j.products.find((p: any) => Number(p.id) === drinkId)
    expect(JSON.parse(row.visibleAddonGroups).sort()).toEqual(['milk', 'syrup'])
  })

  it('карточка с размерами: неизвестная группа тоже 400', async () => {
    const r = await adm('POST', '/product-groups', {
      name: `Группы-бэд-${T}`, icon: 'Coffee', sortOrder: 0,
      visibleAddonGroups: ['nope'],
      variants: [{ label: '300 мл', price: 280 }],
    })
    expect(r.s).toBe(400)
    expect(String(r.j.error)).toContain('nope')
  })
})
