/**
 * Правка добавок и молока «из карточки товара».
 *
 * Схемы — общие: одна схема добавок обычно висит на нескольких товарах. Поэтому правка
 * из карточки не меняет соседей: если схема используется больше чем одним товаром,
 * она клонируется, и товар переключается на копию (copy-on-write).
 */
import type Database from 'better-sqlite3'
import { ensureAddonSchemeSchema, effectiveSchemeId, loadSchemeOptions, replaceSchemeOptions } from './addonScheme'
import { ensureMilkSchemeSchema, getMilkScheme } from './milkScheme'

/** Сколько товаров/карточек используют схему добавок. */
export function modifierSchemeUsage(db: Database.Database, schemeId: number): number {
  const products = (db.prepare('SELECT COUNT(*) AS n FROM products WHERE modifier_scheme_id=?').get(schemeId) as { n: number }).n
  const groups = (db.prepare('SELECT COUNT(*) AS n FROM product_groups WHERE modifier_scheme_id=?').get(schemeId) as { n: number }).n
  return Number(products) + Number(groups)
}

/** Сколько товаров используют схему молока. */
export function milkSchemeUsage(db: Database.Database, schemeId: number): number {
  return Number((db.prepare('SELECT COUNT(*) AS n FROM products WHERE milk_scheme_id=?').get(schemeId) as { n: number }).n)
}

/** Все размеры карточки (SKU) + сама карточка: настройка в карточке действует на всю группу. */
export function cardProductIds(db: Database.Database, productId: number, groupId: number | null): number[] {
  if (groupId == null) return [productId]
  const rows = db
    .prepare('SELECT id FROM products WHERE group_id=? AND COALESCE(is_group,0)=0 ORDER BY COALESCE(variant_sort,0), id')
    .all(groupId) as { id: number }[]
  const ids = rows.map((r) => Number(r.id))
  return ids.includes(productId) ? ids : [...ids, productId]
}

function createModifierScheme(db: Database.Database, name: string): number {
  const now = Date.now()
  const row = db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)').run(name, now, now)
  return Number(row.lastInsertRowid)
}

export function cloneModifierScheme(db: Database.Database, schemeId: number): number {
  ensureAddonSchemeSchema(db)
  const src = db.prepare('SELECT name FROM modifier_schemes WHERE id=?').get(schemeId) as { name: string } | undefined
  if (!src) throw new Error('Схема добавок не найдена')
  const cloneId = createModifierScheme(db, `${src.name} (копия)`)
  replaceSchemeOptions(db, cloneId, loadSchemeOptions(db, schemeId))
  return cloneId
}

/** Схема добавок, которую можно править «в одиночку» для этого товара. */
export function privateAddonSchemeFor(
  db: Database.Database,
  productId: number,
  fallbackName: string,
): { schemeId: number; cloned: boolean } {
  ensureAddonSchemeSchema(db)
  const p = db
    .prepare('SELECT id, name, modifier_scheme_id AS schemeId, group_id AS groupId FROM products WHERE id=?')
    .get(productId) as { id: number; name: string; schemeId: number | null; groupId: number | null } | undefined
  if (!p) throw new Error('Товар не найден')
  const groupSchemeId = p.groupId != null
    ? ((db.prepare('SELECT modifier_scheme_id AS s FROM product_groups WHERE id=?').get(p.groupId) as { s: number | null } | undefined)?.s ?? null)
    : null
  const ids = cardProductIds(db, productId, p.groupId)
  // Схема карточки: своя у размера, иначе у любого размера этой же карточки.
  const siblingSchemes = ids
    .map((id) => (db.prepare('SELECT modifier_scheme_id AS s FROM products WHERE id=?').get(id) as { s: number | null } | undefined)?.s)
    .filter((s): s is number => s != null)
  const effective = effectiveSchemeId(db, siblingSchemes[0] ?? p.schemeId, groupSchemeId)
  const name = String(p.name || fallbackName || 'Добавки').trim()
  const assign = (schemeId: number) => {
    const upd = db.prepare('UPDATE products SET modifier_scheme_id=?, updated_at=? WHERE id=?')
    for (const id of ids) upd.run(schemeId, Date.now(), id)
  }

  if (effective == null) {
    const schemeId = createModifierScheme(db, `${name} — добавки`)
    assign(schemeId)
    return { schemeId, cloned: false }
  }
  // Своя схема у карточки и больше её никто не использует — правим на месте.
  if (siblingSchemes[0] === effective && modifierSchemeUsage(db, effective) <= ids.length) {
    assign(effective)
    return { schemeId: effective, cloned: false }
  }
  const schemeId = cloneModifierScheme(db, effective)
  assign(schemeId)
  return { schemeId, cloned: true }
}

function cloneMilkScheme(db: Database.Database, schemeId: number): number {
  ensureMilkSchemeSchema(db)
  const src = db.prepare('SELECT name, active FROM milk_schemes WHERE id=?').get(schemeId) as
    | { name: string; active: number }
    | undefined
  if (!src) throw new Error('Схема молока не найдена')
  const now = Date.now()
  const row = db
    .prepare('INSERT INTO milk_schemes(name,active,created_at,updated_at) VALUES(?,?,?,?)')
    .run(`${src.name} (копия)`, src.active, now, now)
  const cloneId = Number(row.lastInsertRowid)
  const variants = db
    .prepare(
      `SELECT product_id AS productId, label, is_default AS isDefault, is_free AS isFree,
              send_to_receipt AS sendToReceipt, sort_order AS sortOrder, active
         FROM milk_scheme_variants WHERE scheme_id=? ORDER BY sort_order, id`,
    )
    .all(schemeId) as Array<{
    productId: number | null
    label: string
    isDefault: number
    isFree: number
    sendToReceipt: number
    sortOrder: number
    active: number
  }>
  const ins = db.prepare(
    `INSERT INTO milk_scheme_variants
       (scheme_id,product_id,label,is_default,is_free,send_to_receipt,sort_order,active)
     VALUES(?,?,?,?,?,?,?,?)`,
  )
  for (const v of variants) {
    ins.run(cloneId, v.productId, v.label, v.isDefault, v.isFree, v.sendToReceipt, v.sortOrder, v.active)
  }
  return cloneId
}

/** Схема молока, которую можно править «в одиночку» для этого товара. */
export function privateMilkSchemeFor(
  db: Database.Database,
  productId: number,
  fallbackName: string,
): { schemeId: number; cloned: boolean } {
  ensureMilkSchemeSchema(db)
  const p = db
    .prepare('SELECT id, name, milk_scheme_id AS schemeId, group_id AS groupId FROM products WHERE id=?')
    .get(productId) as { id: number; name: string; schemeId: number | null; groupId: number | null } | undefined
  if (!p) throw new Error('Товар не найден')
  const name = String(p.name || fallbackName || 'Молоко').trim()
  const ids = cardProductIds(db, productId, p.groupId)
  const siblingSchemes = ids
    .map((id) => (db.prepare('SELECT milk_scheme_id AS s FROM products WHERE id=?').get(id) as { s: number | null } | undefined)?.s)
    .filter((s): s is number => s != null)
  const current = siblingSchemes[0] ?? p.schemeId
  const assign = (schemeId: number) => {
    const upd = db.prepare('UPDATE products SET milk_scheme_id=?, updated_at=? WHERE id=?')
    for (const id of ids) upd.run(schemeId, Date.now(), id)
  }

  if (current == null) {
    const now = Date.now()
    const row = db
      .prepare('INSERT INTO milk_schemes(name,active,created_at,updated_at) VALUES(?,1,?,?)')
      .run(`${name} — молоко`, now, now)
    const schemeId = Number(row.lastInsertRowid)
    assign(schemeId)
    return { schemeId, cloned: false }
  }
  if (milkSchemeUsage(db, Number(current)) <= ids.length) {
    assign(Number(current))
    return { schemeId: Number(current), cloned: false }
  }
  const schemeId = cloneMilkScheme(db, Number(current))
  assign(schemeId)
  return { schemeId, cloned: true }
}

/** Текущие варианты молока — для редактора в карточке товара. */
export function milkVariantsOf(db: Database.Database, schemeId: number | null) {
  if (schemeId == null) return []
  const scheme = getMilkScheme(schemeId, db)
  return scheme?.variants ?? []
}


/**
 * Галки групп «в карточке» — на всех размерах одной карточки.
 * Пустой массив = секций нет (в отличие от легаси `NULL` = «все группы схемы»).
 */
export function setVisibleGroupsForCard(
  db: Database.Database,
  productId: number,
  groups: string[],
): string | null {
  const row = db.prepare('SELECT group_id AS groupId FROM products WHERE id=?').get(productId) as
    | { groupId: number | null }
    | undefined
  const ids = cardProductIds(db, productId, row?.groupId ?? null)
  const value = groups.length ? JSON.stringify(groups) : JSON.stringify([])
  const upd = db.prepare('UPDATE products SET visible_addon_groups=?, updated_at=? WHERE id=?')
  for (const id of ids) upd.run(value, Date.now(), id)
  return value
}
