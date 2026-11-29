/**
 * Фото товара не должно исчезать при обычном сохранении.
 *
 * Раньше POST /products и POST /product-groups переписывали строку целиком и писали
 * image_url = NULL, если клиент не прислал URL: правка цены стирала загруженное фото
 * (и фото карточки размеров тоже). Теперь отсутствие поля = «не трогать», null = убрать.
 */
import { describe, expect, it, beforeAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-media-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { runMigrations } = await import('../db/migrate')
const { app } = await import('../app')

const admin = (method: string, path: string, body?: unknown) =>
  app.request(`/api/admin${path}`, {
    method,
    headers: { 'X-Admin-Token': 'test-admin', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const imgOf = (id: number) =>
  (db.prepare('SELECT image_url AS u FROM products WHERE id=?').get(id) as { u: string | null } | undefined)?.u ?? null
const groupImgOf = (id: number) =>
  (db.prepare('SELECT image_url AS u FROM product_groups WHERE id=?').get(id) as { u: string | null } | undefined)?.u ?? null

const IMG = 'https://app.67coffee.ru/uploads/photo-480.webp'
const IMG2 = 'https://app.67coffee.ru/uploads/photo2-480.webp'

beforeAll(() => {
  runMigrations(db)
})

describe('POST /products: фото не затирается', () => {
  it('сохранение без imageUrl оставляет прежнее фото', async () => {
    const created = await admin('POST', '/products', { name: 'Сырник', price: 100, icon: 'Coffee', imageUrl: IMG })
    const id = ((await created.json()) as { id: number }).id
    expect(imgOf(id)).toBe(IMG)

    // правка только цены — поля медиа в теле нет
    const saved = await admin('POST', '/products', { id, name: 'Сырник', price: 120, icon: 'Coffee' })
    expect(saved.status).toBe(200)
    expect(imgOf(id)).toBe(IMG)
  })

  it('null без флага не убирает фото (так шлют старые сборки админки)', async () => {
    const created = await admin('POST', '/products', { name: 'Эклер', price: 150, icon: 'Coffee', imageUrl: IMG })
    const id = ((await created.json()) as { id: number }).id
    const saved = await admin('POST', '/products', { id, name: 'Эклер', price: 150, icon: 'Coffee', imageUrl: null })
    expect(saved.status).toBe(200)
    expect(imgOf(id)).toBe(IMG)
  })

  it('осознанное удаление медиа — только с флагом clearMedia', async () => {
    const created = await admin('POST', '/products', { name: 'Тарт', price: 190, icon: 'Coffee', imageUrl: IMG })
    const id = ((await created.json()) as { id: number }).id
    const saved = await admin('POST', '/products', { id, name: 'Тарт', price: 190, icon: 'Coffee', clearMedia: true })
    expect(saved.status).toBe(200)
    expect(imgOf(id)).toBeNull()
  })

  it('новый URL заменяет фото', async () => {
    const created = await admin('POST', '/products', { name: 'Круассан', price: 130, icon: 'Coffee', imageUrl: IMG })
    const id = ((await created.json()) as { id: number }).id
    await admin('POST', '/products', { id, name: 'Круассан', price: 130, icon: 'Coffee', imageUrl: IMG2 })
    expect(imgOf(id)).toBe(IMG2)
  })
})

describe('PATCH /products/:id: медиа частичным патчем', () => {
  it('imageUrl меняется, отсутствие поля не трогает фото', async () => {
    const created = await admin('POST', '/products', { name: 'Маффин', price: 140, icon: 'Coffee', imageUrl: IMG })
    const id = ((await created.json()) as { id: number }).id

    const priceOnly = await admin('PATCH', `/products/${id}`, { price: 145 })
    expect(priceOnly.status).toBe(200)
    expect(imgOf(id)).toBe(IMG)

    const withPhoto = await admin('PATCH', `/products/${id}`, { imageUrl: IMG2 })
    expect(withPhoto.status).toBe(200)
    expect(imgOf(id)).toBe(IMG2)

    const cleared = await admin('PATCH', `/products/${id}`, { imageUrl: null })
    expect(cleared.status).toBe(200)
    expect(imgOf(id)).toBeNull()
  })
})

describe('POST /product-groups: сохранение размеров не стирает фото карточки и вариантов', () => {
  it('без imageUrl фото группы и варианта остаются', async () => {
    const created = await admin('POST', '/product-groups', {
      name: 'Капучино', icon: 'Coffee', imageUrl: IMG,
      variants: [{ label: '300 мл', price: 210 }, { label: '400 мл', price: 300 }],
    })
    expect(created.status).toBe(200)
    const groupId = ((await created.json()) as { id: number }).id
    const variants = db.prepare('SELECT id FROM products WHERE group_id=? ORDER BY id').all(groupId) as { id: number }[]
    expect(variants.length).toBe(2)
    expect(groupImgOf(groupId)).toBe(IMG)
    for (const v of variants) expect(imgOf(v.id)).toBe(IMG)

    // правка цен в редакторе размеров — без поля медиа
    const saved = await admin('POST', '/product-groups', {
      id: groupId, name: 'Капучино', icon: 'Coffee',
      variants: variants.map((v, i) => ({ id: v.id, label: i === 0 ? '300 мл' : '400 мл', price: 220 + i * 90 })),
    })
    expect(saved.status).toBe(200)
    expect(groupImgOf(groupId)).toBe(IMG)
    for (const v of variants) expect(imgOf(v.id)).toBe(IMG)
  })

  it('осознанное удаление (clearMedia) очищает фото группы и вариантов', async () => {
    const created = await admin('POST', '/product-groups', {
      name: 'Латте', icon: 'Coffee', imageUrl: IMG,
      variants: [{ label: '300 мл', price: 210 }, { label: '400 мл', price: 300 }],
    })
    const groupId = ((await created.json()) as { id: number }).id
    const variants = db.prepare('SELECT id FROM products WHERE group_id=? ORDER BY id').all(groupId) as { id: number }[]
    const saved = await admin('POST', '/product-groups', {
      id: groupId, name: 'Латте', icon: 'Coffee', clearMedia: true,
      variants: variants.map((v, i) => ({ id: v.id, label: i === 0 ? '300 мл' : '400 мл', price: 210 })),
    })
    expect(saved.status).toBe(200)
    expect(groupImgOf(groupId)).toBeNull()
    for (const v of variants) expect(imgOf(v.id)).toBeNull()
  })
})
