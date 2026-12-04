/**
 * PHASE 3: миграция 098 переводит схемы добавок в галки групп каталога.
 * Проверяем на живой БД: схема → категория товара-опции → product_addon_categories,
 * и снятие modifier_scheme_id только там, где перенос состоялся.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-scheme-migr-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { ensureAddonSchemeSchema } = await import('../modules/catalog/addonScheme')

const SQL = readFileSync(join(process.cwd(), 'src/db/migrations/098_migrate_schemes_to_category_addons.sql'), 'utf8')
const T = Date.now()

const insProduct = (name: string, categoryId: number | null, schemeId: number | null) =>
  Number(
    db.prepare(
      `INSERT INTO products(name,price,icon,available,category_id,modifier_scheme_id,created_at,updated_at)
       VALUES(?,100,'Coffee',1,?,?,?,?)`,
    ).run(name, categoryId, schemeId, T, T).lastInsertRowid,
  )

describe('миграция схем на группы каталога', () => {
  it('переносит опции схемы в галки категорий и снимает схему', () => {
    ensureAddonSchemeSchema(db)
    const catAddon = Number(db.prepare("INSERT INTO categories(name,sort_order,available,created_at,updated_at) VALUES(?,1,1,?,?)").run(`Сиропы-${T}`, T, T).lastInsertRowid)
    const catDrink = Number(db.prepare("INSERT INTO categories(name,sort_order,available,created_at,updated_at) VALUES(?,1,1,?,?)").run(`Напитки-${T}`, T, T).lastInsertRowid)

    const schemeId = Number(db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)').run(`Схема-${T}`, T, T).lastInsertRowid)
    const addon = insProduct(`Сироп-${T}`, catAddon, null)
    const drink = insProduct(`Капучино-${T}`, catDrink, schemeId)

    db.prepare(
      `INSERT INTO modifier_scheme_options(scheme_id,kind,product_id,modifier_id,name,group_key,is_default,required,max_count,sort_order)
       VALUES(?,'product',?,NULL,NULL,'extra',0,0,1,0)`,
    ).run(schemeId, addon)

    db.exec(SQL)

    const links = db.prepare('SELECT category_id AS c FROM product_addon_categories WHERE product_id=?').all(drink) as { c: number }[]
    expect(links.map((l) => l.c)).toEqual([catAddon])
    const row = db.prepare('SELECT modifier_scheme_id AS s FROM products WHERE id=?').get(drink) as { s: number | null }
    expect(row.s).toBeNull()
  })

  it('идемпотентна: второй прогон ничего не дублирует', () => {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM product_addon_categories').get() as { n: number }).n
    db.exec(SQL)
    const after = (db.prepare('SELECT COUNT(*) AS n FROM product_addon_categories').get() as { n: number }).n
    expect(after).toBe(before)
  })

  it('схема без категорий у опций остаётся (не теряем данные)', () => {
    const schemeId = Number(db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)').run(`Схема-2-${T}`, T, T).lastInsertRowid)
    const addonNoCat = insProduct(`Без-категории-${T}`, null, null)
    const drink = insProduct(`Американо-${T}`, null, schemeId)
    db.prepare(
      `INSERT INTO modifier_scheme_options(scheme_id,kind,product_id,modifier_id,name,group_key,is_default,required,max_count,sort_order)
       VALUES(?,'product',?,NULL,NULL,'extra',0,0,1,0)`,
    ).run(schemeId, addonNoCat)

    db.exec(SQL)

    const row = db.prepare('SELECT modifier_scheme_id AS s FROM products WHERE id=?').get(drink) as { s: number | null }
    expect(row.s).toBe(schemeId)
    const links = db.prepare('SELECT COUNT(*) AS n FROM product_addon_categories WHERE product_id=?').get(drink) as { n: number }
    expect(links.n).toBe(0)
  })

  it('молоко из схемы не становится группой допов', () => {
    const schemeId = Number(db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)').run(`Схема-3-${T}`, T, T).lastInsertRowid)
    const catMilk = Number(db.prepare("INSERT INTO categories(name,sort_order,available,created_at,updated_at) VALUES(?,1,1,?,?)").run(`Молоко-${T}`, T, T).lastInsertRowid)
    const milk = insProduct(`Молоко-товар-${T}`, catMilk, null)
    const drink = insProduct(`Латте-${T}`, null, schemeId)
    db.prepare(
      `INSERT INTO modifier_scheme_options(scheme_id,kind,product_id,modifier_id,name,group_key,is_default,required,max_count,sort_order)
       VALUES(?,'product',?,NULL,NULL,'milk',0,0,1,0)`,
    ).run(schemeId, milk)

    db.exec(SQL)

    const links = db.prepare('SELECT COUNT(*) AS n FROM product_addon_categories WHERE product_id=?').get(drink) as { n: number }
    expect(links.n).toBe(0)
    const row = db.prepare('SELECT modifier_scheme_id AS s FROM products WHERE id=?').get(drink) as { s: number | null }
    expect(row.s).toBe(schemeId)
  })
})
