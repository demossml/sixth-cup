/**
 * Витрина точки должна считать доступность так же, как касса.
 *
 * Симптом: PWA показывала размеры и «от N ₽» по снятым с продажи SKU
 * (Моккачино 250/350, Латте 200 мл), которых на кассе нет. Теперь storeId/storeUuid
 * включает тот же расчёт: доступность точки + привязка к Эвотору (uuid).
 */
import { describe, expect, it, beforeAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-dir-store-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { runMigrations } = await import('../db/migrate')
const { app } = await import('../app')

const STORE_UUID = 'store-parity-uuid'
const STORE_ID = 900

const directory = async (query = '') =>
  (await (await app.request(`/api/directory${query}`)).json()) as {
    storeUuid: string | null
    products: { id: number; name: string; soldOut: boolean; priceFrom: number }[]
    productGroups: { id: number; name: string; variants: number[]; variantsSellable?: number[] }[]
  }

const ins = (sql: string, ...a: unknown[]) => Number(db.prepare(sql).run(...a).lastInsertRowid)
let aliveId = 0

beforeAll(() => {
  runMigrations(db)
  const t = Date.now()
  const cat = ins(`INSERT INTO categories(name,sort_order,available,created_at,updated_at) VALUES('Кофе',1,1,?,?)`, t, t)
  const slug = (n: string) => n.toLowerCase().replace(/\s+/g, '-')
  const storeUuid = STORE_UUID

  // Точка: локальная строка + связка с Эвотором.
  ins(`INSERT INTO stores(id,name,address) VALUES(?,?,?)`, STORE_ID, 'Точка', 'адрес')
  db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at,sync_enabled) VALUES(?,?,?,?,1)`)
    .run(storeUuid, 'Точка', STORE_ID, t)

  const product = (name: string, price: number, available = 1, groupId: number | null = null, label: string | null = null) =>
    ins(
      `INSERT INTO products(name,price,available,category_id,group_id,variant_label,variant_sort,created_at,updated_at)
       VALUES(?,?,?,?,?,?,0,?,?)`,
      name, price, available, cat, groupId, label, t, t,
    )

  const group = ins(`INSERT INTO product_groups(name,category_id,created_at,updated_at) VALUES('Моккачино',?,?,?)`, cat, t, t)
  const alive = product('Моккачино 400 мл', 300, 1, group, '400 мл')
  aliveId = alive
  const dead = product('Моккачино 250 мл', 220, 0, group, '250 мл')
  // Оба привязаны к точке, но 250 мл выключен в продаже.
  db.prepare('INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,enabled,updated_at) VALUES(?,?,?,1,?)')
    .run(alive, storeUuid, `uuid-${slug('alive')}`, t)
  db.prepare('INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,enabled,updated_at) VALUES(?,?,?,1,?)')
    .run(dead, storeUuid, `uuid-${slug('dead')}`, t)

  // Одиночный товар без привязки к Эвотору — касса его не продаст.
  product('Сироп тест', 40, 1)

  // Второй размер для группы, чтобы карточка осталась «с размерами» при 2+ продаваемых.
  const alive2 = product('Латте 300 мл', 210, 1, ins(`INSERT INTO product_groups(name,category_id,created_at,updated_at) VALUES('Латте',?,?,?)`, cat, t, t), '300 мл')
  db.prepare('INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,enabled,updated_at) VALUES(?,?,?,1,?)')
    .run(alive2, storeUuid, 'uuid-latte-300', t)
})

describe('GET /api/directory с точкой', () => {
  it('без точки — прежнее поведение (доступность по флагу)', async () => {
    const j = await directory()
    expect(j.storeUuid).toBeNull()
    const dead = j.products.find((p) => p.name === 'Моккачино 250 мл')!
    // Без точки 250 мл остаётся видимым: снят с продажи флагом available=0.
    expect(dead.soldOut).toBe(true)
  })

  it('storeId резолвится в uuid точки и витрина = продаваемое кассой', async () => {
    const byId = await directory(`?storeId=${STORE_ID}`)
    expect(byId.storeUuid).toBe(STORE_UUID)

    // Снятый размер не приходит вовсе — ни позицией, ни в группе.
    expect(byId.products.some((p) => p.name === 'Моккачино 250 мл')).toBe(false)
    const group = byId.productGroups.find((g) => g.name === 'Моккачино')!
    const alive = byId.products.find((p) => p.name === 'Моккачино 400 мл')!
    expect(group.variants).toEqual([alive.id])
    expect(group.variantsSellable).toEqual([alive.id])
  })

  it('с точкой в витрине нет ни одной непродаваемой позиции', async () => {
    const j = await directory(`?storeId=${STORE_ID}`)
    expect(j.products.every((p) => p.soldOut === false)).toBe(true)
    // Товар без привязки к Эвотору касса не продаст — в витрине точки его нет.
    expect(j.products.some((p) => p.name === 'Сироп тест')).toBe(false)
  })

  it('категории без продаваемых позиций не показываются', async () => {
    // Добавляем категорию с одним товаром, который касса не продаёт.
    const t = Date.now()
    const emptyCat = ins(`INSERT INTO categories(name,sort_order,available,created_at,updated_at) VALUES('Пустая',9,1,?,?)`, t, t)
    ins(`INSERT INTO products(name,price,available,category_id,created_at,updated_at) VALUES('Только тут',100,1,?,?,?)`, emptyCat, t, t)
    const j = (await (await app.request(`/api/directory?storeId=${STORE_ID}`)).json()) as {
      categories: { name: string }[]
    }
    expect(j.categories.map((c) => c.name)).not.toContain('Пустая')
  })

  it('если у витрины нет local_store_id — точка находится по уникальному имени', async () => {
    const t = Date.now()
    const legacyId = 901
    ins(`INSERT INTO stores(id,name,address) VALUES(?,?,?)`, legacyId, 'Строителей', 'адрес')
    db.prepare(`INSERT INTO evotor_stores(store_uuid,name,local_store_id,updated_at,sync_enabled) VALUES(?,?,NULL,?,1)`)
      .run('store-by-name-uuid', 'Строителей', t)
    const j = await directory(`?storeId=${legacyId}`)
    expect(j.storeUuid).toBe('store-by-name-uuid')
  })

  it('карточка товара с точкой не предлагает снятые размеры', async () => {
    const withStore = (await (await app.request(`/api/directory/config/${aliveId}?storeId=${STORE_ID}`)).json()) as {
      volumes: { label: string; available: boolean; skuProductId: number | null }[]
    }
    expect(withStore.volumes.map((v) => v.label)).toEqual(['400 мл'])
  })

  it('storeUuid в query тоже работает (совместимость с APK/отладкой)', async () => {
    const j = await directory(`?storeUuid=${STORE_UUID}`)
    expect(j.storeUuid).toBe(STORE_UUID)
  })
})
