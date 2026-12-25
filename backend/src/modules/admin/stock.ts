/**
 * Stock + purchases + inventory admin API — design-project (audit) v1.
 * Balances change only via posted documents. Batches support FEFO read-outs.
 */
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { consumeFefo, hasMovementCostColumns } from './stockFefo'
import { itemCostKop } from './itemCost'
import { log } from '../../lib/logBuffer'
import { featureFlagEnabled } from '../../lib/featureFlags'
import { assertPeriodOpen } from './periodLocks'
import { localDayString } from '../../lib/businessDay'
import { productArticleNumber } from '../catalog/productIdentity'
import { enqueueProductSync } from './enqueue'
import {
  createUnifiedGroup,
  effectiveParentGroupId,
  ensureUnifiedGroups,
  groupCategoryId,
  syncGroupToCategory,
} from '../groups/unified'

const now = () => Date.now()
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
function normalizeInvoiceDate(value: unknown, fallbackTs = now()): string {
  if (value === undefined || value === null) return localDayString(fallbackTs)
  const raw = String(value).trim()
  if (!raw) throw bad('invoice_date_required', 400)
  if (!DATE_ONLY_RE.test(raw)) throw bad('invoice_date_invalid', 400)
  const d = new Date(`${raw}T12:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) throw bad('invoice_date_invalid', 400)
  return raw
}
function ensurePurchaseInvoiceDateSchema(): void {
  try {
    const cols = (db.prepare('PRAGMA table_info(purchase_invoices)').all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes('invoice_date')) db.exec('ALTER TABLE purchase_invoices ADD COLUMN invoice_date TEXT')
    const rows = db.prepare(`SELECT id, created_at AS createdAt FROM purchase_invoices WHERE invoice_date IS NULL OR invoice_date = ''`).all() as { id: number; createdAt: number }[]
    if (rows.length) {
      const upd = db.prepare('UPDATE purchase_invoices SET invoice_date=? WHERE id=?')
      for (const r of rows) upd.run(localDayString(Number(r.createdAt)), r.id)
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_invoices_date ON purchase_invoices(invoice_date)')
  } catch { /* stock schema may not be ready yet */ }
}
function invoiceAcceptancesCount(invoiceId: number): number {
  try { return Number((db.prepare('SELECT COUNT(*) AS n FROM purchase_acceptances WHERE invoice_id=?').get(invoiceId) as { n: number }).n) } catch { return 0 }
}

ensurePurchaseInvoiceDateSchema()


/**
 * D-14/D-15: количество везде в `unit` позиции, автоконвертации нет.
 * Норма больше 2 для кг/л — почти наверняка граммы, вбитые в килограммы.
 */
export function assertNormSane(unit: string, qty: number): void {
  if ((unit === 'kg' || unit === 'l') && qty > 2) {
    const hint = unit === 'kg' ? 'g' : 'ml'
    throw bad(
      `Норма ${qty} ${unit} на единицу товара выглядит как граммы/мл. Укажите ${qty / 1000} ${unit} или переведите позицию в ${hint}`,
      400,
    )
  }
}

/** Есть ли у позиции история: движения, партии, нормы или строки документов. */
export function stockItemLinks(stockItemId: number): { blocking: string[]; linked: Record<string, number> } {
  const refs = [
    ['tech_card_lines', 'техкарты'],
    ['stock_movements', 'движения'],
    ['stock_batches', 'партии'],
    ['stock_item_cost_history', 'история цен'],
    ['product_stock_norms', 'нормы списания'],
    ['inventory_lines', 'инвентаризации'],
    ['purchase_invoice_lines', 'накладные'],
    ['purchase_order_lines', 'заказы'],
    ['supplier_return_lines', 'возвраты'],
    ['stock_writeoff_lines', 'списания'],
  ] as const
  const blocking: string[] = []
  const linked: Record<string, number> = {}
  for (const [table, label] of refs) {
    // Таблица может появиться позже (миграция W11): отсутствие — не ошибка.
    const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table)
    if (!exists) continue
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE stock_item_id=?`).get(stockItemId) as { n: number }
    if (row.n > 0) {
      blocking.push(`${label} (${row.n})`)
      linked[table] = row.n
    }
  }
  return { blocking, linked }
}

/** D-19: пустая строка = «общий склад»; непустая должна существовать в `evotor_stores`. */
export function normalizeStoreUuid(storeUuid?: string | null): string | null {
  const value = (storeUuid ?? '').trim()
  if (!value) return null
  const row = db.prepare(`SELECT store_uuid FROM evotor_stores WHERE store_uuid=?`).get(value)
  if (!row) throw bad('Точка не найдена', 400)
  return value
}

function expectedQty(stockItemId: number, storeUuid?: string | null): number {
  if (storeUuid) {
    const r = db
      .prepare(
        `SELECT COALESCE(SUM(qty),0) AS q FROM stock_movements WHERE stock_item_id=? AND (store_uuid IS ? OR store_uuid=?)`,
      )
      .get(stockItemId, storeUuid, storeUuid) as { q: number }
    return Number(r.q) || 0
  }
  const r = db
    .prepare(`SELECT COALESCE(SUM(qty),0) AS q FROM stock_movements WHERE stock_item_id=?`)
    .get(stockItemId) as { q: number }
  return Number(r.q) || 0
}

function batchLeft(stockItemId: number): number {
  const r = db
    .prepare(`SELECT COALESCE(SUM(qty_left),0) AS q FROM stock_batches WHERE stock_item_id=?`)
    .get(stockItemId) as { q: number }
  return Number(r.q) || 0
}

const STOCK_ITEM_PUBLIC_COLS = `id, name, sku, kind, unit, group_id AS groupId, package_qty AS packageQty,
  package_price_kop AS packagePriceKop, price_mode AS priceMode, min_qty AS minQty,
  multiplicity, shelf_life_days AS shelfLifeDays, default_supplier_id AS defaultSupplierId,
  notes, active, created_at AS createdAt, updated_at AS updatedAt`

function normalizeStockName(name: string): string {
  return String(name ?? '').trim().normalize('NFC').toLocaleLowerCase('ru-RU')
}

/** Точное совпадение названия без учёта регистра/пробелов по краям; SQLite lower() не знает кириллицу. */
function findStockItemByName(name: string, excludeId?: number): Record<string, unknown> | null {
  const target = normalizeStockName(name)
  if (!target) return null
  const rows = db.prepare(`SELECT ${STOCK_ITEM_PUBLIC_COLS} FROM stock_items ORDER BY id`).all() as Record<string, unknown>[]
  return rows.find((r) => Number(r.id) !== excludeId && normalizeStockName(String(r.name ?? '')) === target) ?? null
}

function stockItemById(id: number): Record<string, unknown> | null {
  return (db.prepare(`SELECT ${STOCK_ITEM_PUBLIC_COLS} FROM stock_items WHERE id=?`).get(id) as Record<string, unknown> | undefined) ?? null
}

function supplierExists(id: number): boolean {
  return Boolean(db.prepare('SELECT id FROM suppliers WHERE id=?').get(id))
}
function normalizeStockSearch(value: unknown): string {
  return String(value ?? '').trim().normalize('NFC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е')
}

type EvotorGroup = {
  id: number; uuid: string | null; name: string; parentId: number | null; parentUuid: string | null; parentName: string | null
  showInClient: boolean
  uuidsByStore: Array<{ storeUuid: string; uuid: string }>
}

function evotorGroups(storeUuid?: string | null): EvotorGroup[] {
  ensureUnifiedGroups()
  const rows = db.prepare(
    `SELECT g.id AS id, g.name AS name, g.parent_product_id AS parentId, pg.name AS parentName,
            COALESCE(c.available, 1) AS showInClient
     FROM products g
     LEFT JOIN products pg ON pg.id=g.parent_product_id
     LEFT JOIN categories c ON c.group_product_id=g.id
     WHERE g.is_group=1 AND COALESCE(g.available,1)=1 ORDER BY g.name COLLATE NOCASE, g.id`,
  ).all() as Array<{ id: number; name: string; parentId: number | null; parentName: string | null; showInClient: number }>
  const links = db.prepare(
    `SELECT product_id AS productId, store_uuid AS storeUuid, evotor_uuid AS evotorUuid
     FROM product_store_links WHERE evotor_uuid IS NOT NULL ORDER BY store_uuid, product_id`,
  ).all() as Array<{ productId: number; storeUuid: string; evotorUuid: string }>
  const byProduct = new Map<number, Array<{ storeUuid: string; uuid: string }>>()
  for (const l of links) {
    const list = byProduct.get(Number(l.productId)) ?? []
    list.push({ storeUuid: String(l.storeUuid), uuid: String(l.evotorUuid) })
    byProduct.set(Number(l.productId), list)
  }
  const pick = (id: number | null): string | null => {
    if (id == null || !storeUuid) return null
    return (byProduct.get(id) ?? []).find((l) => l.storeUuid === storeUuid)?.uuid ?? null
  }
  return rows.map((g) => ({
    id: Number(g.id), uuid: pick(Number(g.id)), name: String(g.name),
    group: true,
    shopId: storeUuid ?? null,
    parentId: g.parentId == null ? null : Number(g.parentId),
    parentUuid: pick(g.parentId == null ? null : Number(g.parentId)),
    parentName: g.parentName ?? null,
    showInClient: Number(g.showInClient ?? 1) !== 0,
    uuidsByStore: byProduct.get(Number(g.id)) ?? [],
  }))
}

function groupIndex(groups: EvotorGroup[]): Map<number, EvotorGroup> {
  return new Map(groups.map((g) => [g.id, g]))
}

function withGroupFields(row: Record<string, unknown>, byId: Map<number, EvotorGroup>): Record<string, unknown> {
  const groupId = row.groupId == null ? null : Number(row.groupId)
  const group = groupId != null ? byId.get(groupId) : undefined
  return {
    ...row,
    groupId,
    groupUuid: group?.uuid ?? null,
    groupName: group?.name ?? null,
    parentGroupId: group?.parentId ?? null,
    parentGroupUuid: group?.parentUuid ?? null,
    parentGroupName: group?.parentName ?? null,
  }
}

function validateStockGroupId(groupId: number | null | undefined): number | null {
  if (groupId == null) return null
  const row = db.prepare('SELECT id FROM products WHERE id=? AND is_group=1 AND COALESCE(available,1)=1').get(groupId)
  if (!row) throw bad('Группа Эвотор не найдена', 400)
  return groupId
}

function resolveStockGroupInput(input: {
  groupId?: number | null
  groupUuid?: string | null
  storeUuid?: string | null
}): number | null | undefined {
  if (input.groupId !== undefined) {
    const id = validateStockGroupId(input.groupId)
    if (input.groupUuid != null) {
      if (id == null || !input.storeUuid) throw bad('group_mismatch', 409)
      const link = db.prepare(`SELECT 1 FROM product_store_links WHERE product_id=? AND store_uuid=? AND evotor_uuid=?`)
        .get(id, input.storeUuid, input.groupUuid)
      if (!link) throw bad('group_mismatch', 409)
    }
    return id
  }
  if (input.groupUuid !== undefined) {
    if (input.groupUuid == null) return null
    if (!input.storeUuid) throw bad('store_uuid_required', 400)
    const link = db.prepare(`SELECT product_id AS productId FROM product_store_links WHERE store_uuid=? AND evotor_uuid=?`)
      .get(input.storeUuid, input.groupUuid) as { productId: number } | undefined
    if (!link) throw bad('Группа Эвотор не найдена', 400)
    return validateStockGroupId(Number(link.productId))
  }
  return undefined
}

function stockUnitFromProductMeasure(measure: string | null | undefined): { unit: string; kind: 'raw' | 'unit' } {
  const m = String(measure ?? '').trim().toLowerCase()
  if (['кг', 'kg', 'килограмм'].includes(m)) return { unit: 'kg', kind: 'raw' }
  if (['л', 'l', 'литр'].includes(m)) return { unit: 'l', kind: 'raw' }
  if (['г', 'g', 'грамм'].includes(m)) return { unit: 'g', kind: 'raw' }
  if (['мл', 'ml', 'миллилитр'].includes(m)) return { unit: 'ml', kind: 'raw' }
  return { unit: 'pcs', kind: 'unit' }
}

function ensureDirectProductSettings(productId: number, stockItemId: number): void {
  try {
    const hasNorms = Number((db.prepare('SELECT COUNT(*) AS n FROM product_stock_norms WHERE product_id=?').get(productId) as { n: number }).n) > 0
    const hasMode = Boolean(db.prepare('SELECT 1 AS ok FROM product_recipe_modes WHERE product_id=?').get(productId))
    if (!hasNorms && !hasMode) {
      const t = now()
      db.prepare(`INSERT INTO product_cost_settings(product_id, cost_mode, updated_at) VALUES(?, 'purchase', ?)
        ON CONFLICT(product_id) DO UPDATE SET cost_mode='purchase', updated_at=excluded.updated_at`).run(productId, t)
      db.prepare(`INSERT INTO product_recipe_modes(product_id, mode, source, card_id, updated_at) VALUES(?, 'direct', 'manual', NULL, ?)
        ON CONFLICT(product_id) DO UPDATE SET mode='direct', source='manual', card_id=NULL, updated_at=excluded.updated_at`).run(productId, t)
      db.prepare(`INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?, ?, 1, 'manual')`).run(productId, stockItemId)
    }
  } catch (e) {
    if (!(e instanceof Error) || !/no such table/i.test(e.message)) throw e
  }
}

function ensureStockItemForProduct(productId: number, requestedGroupId?: number | null): { id: number; item: Record<string, unknown> } {
  const product = db.prepare(
    `SELECT id, name, measure AS measureName,
            COALESCE(is_group,0) AS isGroup, parent_product_id AS parentGroupId,
            category_id AS categoryId, stock_item_id AS stockItemId
       FROM products WHERE id=?`,
  ).get(productId) as {
    id: number; name: string; measureName: string | null; isGroup: number
    parentGroupId: number | null
    categoryId: number | null; stockItemId: number | null
  } | undefined
  if (!product) throw bad('Товар каталога не найден', 404)
  if (Number(product.isGroup) === 1) throw bad('Группа не является товаром', 400)
  if (product.stockItemId != null) {
    const item = stockItemById(product.stockItemId)
    if (item) {
      if (Number(item.active) !== 1) {
        throw bad('Привязанная складская позиция деактивирована - реактивируйте её или создайте новую', 409)
      }
      ensureDirectProductSettings(productId, product.stockItemId)
      return { id: product.stockItemId, item }
    }
  }
  const { unit: targetUnit, kind: targetKind } = stockUnitFromProductMeasure(product.measureName)
  const exact = findStockItemByName(product.name)
  let stockItemId = exact ? Number(exact.id) : null
  if (exact) {
    if (String(exact.unit ?? '') !== targetUnit || String(exact.kind ?? '') !== targetKind) {
      throw bad(`Найдена позиция «${product.name}» с другой единицей или типом: ${String(exact.unit)}/${String(exact.kind)}. Создайте новую позицию или выберите подходящую`, 409)
    }
    if (Number(exact.active) !== 1) {
      throw bad('Складская позиция с таким названием деактивирована - реактивируйте её или создайте новую', 409)
    }
  }
  if (stockItemId == null) {
    const { unit, kind } = stockUnitFromProductMeasure(product.measureName)
    const categoryGroupId = product.categoryId != null
      ? Number((db.prepare('SELECT group_product_id AS id FROM categories WHERE id=?').get(product.categoryId) as { id: number | null } | undefined)?.id ?? 0) || null
      : null
    const nextGroupId = requestedGroupId !== undefined
      ? validateStockGroupId(requestedGroupId)
      : (product.parentGroupId ?? categoryGroupId)
    const t = now()
    const info = db.prepare(
      `INSERT INTO stock_items(name, sku, kind, unit, min_qty, multiplicity, shelf_life_days, default_supplier_id, notes, active, group_id, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      product.name,
      productArticleNumber(productId),
      kind,
      unit,
      0,
      1,
      null,
      null,
      null,
      1,
      nextGroupId,
      t,
      t,
    )
    stockItemId = Number(info.lastInsertRowid)
  }
  db.prepare('UPDATE products SET stock_item_id=?, updated_at=? WHERE id=?').run(stockItemId, now(), productId)
  // Полноценный товар каталога получает direct-норму и purchase-себестоимость,
  // если для него ещё не настроена техкарта/норма. Существующие рецепты не перезаписываем.
  ensureDirectProductSettings(productId, stockItemId)
  return { id: stockItemId, item: stockItemById(stockItemId) ?? { id: stockItemId, name: product.name } }
}

function descendantGroupIds(rootId: number, groups: EvotorGroup[]): Set<number> {
  const out = new Set<number>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const g of groups) {
      if (g.parentId != null && out.has(g.parentId) && !out.has(g.id)) { out.add(g.id); changed = true }
    }
  }
  return out
}

function auditStock(c: { set: (k: string, v: unknown) => void }, payload: Record<string, unknown>) {
  try { c.set('audit', payload) } catch { /* audit middleware may not run in tests */ }
}

function stockGroupRelationCounts(groupId: number) {
  const categoryId = groupCategoryId(groupId)
  const products = db.prepare(
    `SELECT id, name FROM products
     WHERE COALESCE(is_group,0)=0 AND (parent_product_id=? OR (? IS NOT NULL AND category_id=?))
     ORDER BY id`,
  ).all(groupId, categoryId, categoryId) as Array<{ id: number; name: string }>
  const childGroups = db.prepare(`SELECT id, name FROM products WHERE parent_product_id=? AND COALESCE(is_group,0)=1 ORDER BY id`).all(groupId) as Array<{ id: number; name: string }>
  const stockItems = db.prepare(`SELECT id, name FROM stock_items WHERE group_id=? ORDER BY id`).all(groupId) as Array<{ id: number; name: string }>
  return { products, childGroups, stockItems }
}

const itemBody = z.object({
  name: z.string().min(1).max(200),
  sku: z.string().max(64).optional().nullable(),
  kind: z.enum(['raw', 'unit']).optional(),
  groupId: z.number().int().positive().nullable().optional(),
  groupUuid: z.string().max(80).nullable().optional(),
  storeUuid: z.string().max(80).nullable().optional(),
  unit: z.enum(['kg', 'l', 'pcs', 'g', 'ml']).optional(),
  minQty: z.number().min(0).optional(),
  multiplicity: z.number().positive().optional(),
  shelfLifeDays: z.number().int().positive().optional().nullable(),
  defaultSupplierId: z.number().int().positive().optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  active: z.boolean().optional(),
})

const supplierBody = z.object({
  name: z.string().min(1).max(200),
  inn: z.string().max(32).optional().nullable(),
  contact: z.string().max(200).optional().nullable(),
  phone: z.string().max(64).optional().nullable(),
  email: z.string().max(200).optional().nullable(),
  bankDetails: z.string().max(2000).optional().nullable(),
  paymentDelayDays: z.number().int().min(0).optional(),
  notes: z.string().max(2000).optional().nullable(),
  active: z.boolean().optional(),
})

export const adminStock = new Hono()

  /* ───── Stock items (nomenclature) ───── */
  .get('/stock/groups', (c) => {
    const storeUuid = c.req.query('storeUuid') || c.req.header('X-Evotor-Store-Uuid') || null
    return c.json({ groups: evotorGroups(storeUuid) })
  })

  .post('/stock/groups', zValidator('json', z.object({
    name: z.string().trim().min(1).max(120),
    parentId: z.number().int().positive().nullable().optional(),
    parent_id: z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).nullable().optional(),
  })), (c) => {
    const p = c.req.valid('json')
    const rawParent = p.parent_id !== undefined ? p.parent_id : p.parentId
    const parentId = rawParent == null ? null : Number(rawParent)
    if (parentId != null && (!Number.isInteger(parentId) || parentId <= 0)) throw bad('Некорректная родительская группа', 400)
    const name = p.name.trim()
    const normalized = normalizeStockSearch(name)
    const duplicate = db.prepare(`SELECT id, name FROM products WHERE is_group=1 AND COALESCE(available,1)=1`).all() as Array<{ id: number; name: string }>
    if (duplicate.some((g) => normalizeStockSearch(g.name) === normalized)) {
      throw bad('Группа с таким названием уже существует', 409)
    }
    let next = parentId
    while (next != null) {
      const parent = db.prepare(`SELECT parent_product_id AS parentId FROM products WHERE id=? AND is_group=1 AND COALESCE(available,1)=1`).get(next) as { parentId: number | null } | undefined
      if (!parent) throw bad('Родительская группа не найдена', 400)
      if (parent.parentId == null) break
      if (parent.parentId === parentId) throw bad('Цикл в иерархии групп', 400)
      next = Number(parent.parentId)
    }
    const id = createUnifiedGroup({ name, parentProductId: parentId, available: true })
    enqueueProductSync([id])
    const storeUuid = c.req.query('storeUuid') || c.req.header('X-Evotor-Store-Uuid') || null
    const group = evotorGroups(storeUuid).find((g) => g.id === id) ?? { id, uuid: null, name, group: true, shopId: storeUuid ?? null, parentId, parentUuid: null, parentName: null, showInClient: true, uuidsByStore: [] }
    auditStock(c, { entity: 'stock-groups', entityId: String(id), summary: `Создана группа «${name}»`, after: { id, name, parentId } })
    return c.json({ ok: true, group }, 201)
  })

  .patch('/stock/groups/:id', zValidator('json', z.object({
    name: z.string().trim().min(1).max(120).optional(),
    parentId: z.number().int().positive().nullable().optional(),
    showInClient: z.boolean().optional(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    const p = c.req.valid('json')
    if (!Number.isInteger(id) || id <= 0) throw bad('Invalid group id', 400)
    const group = db.prepare(`SELECT id, name, parent_product_id AS parentId FROM products WHERE id=? AND is_group=1 AND COALESCE(available,1)=1`).get(id) as { id: number; name: string; parentId: number | null } | undefined
    if (!group) throw bad('Группа Эвотор не найдена', 404)
    const name = p.name !== undefined ? p.name.trim() : group.name
    if (p.name !== undefined) {
      const dup = db.prepare(`SELECT id, name FROM products WHERE is_group=1 AND id<>? AND COALESCE(available,1)=1`).all(id) as Array<{ id: number; name: string }>
      if (dup.some((g) => normalizeStockSearch(g.name) === normalizeStockSearch(name))) throw bad('Группа с таким названием уже существует', 409)
    }
    const nextParentId = p.parentId !== undefined ? p.parentId : group.parentId
    if (nextParentId != null) {
      validateStockGroupId(nextParentId)
      if (nextParentId === id || descendantGroupIds(id, evotorGroups(null)).has(nextParentId)) throw bad('Нельзя перенести группу в саму себя или потомка', 400)
    }
    db.prepare(`UPDATE products SET name=?, parent_product_id=?, updated_at=? WHERE id=? AND is_group=1`).run(name, nextParentId, now(), id)
    const categoryId = groupCategoryId(id) ?? syncGroupToCategory(id)
    if (categoryId != null && p.showInClient !== undefined) {
      db.prepare('UPDATE categories SET available=?, updated_at=? WHERE id=?').run(p.showInClient ? 1 : 0, now(), categoryId)
    }
    if (categoryId != null) {
      const cat = db.prepare('SELECT available FROM categories WHERE id=?').get(categoryId) as { available: number } | undefined
      if (cat && p.showInClient === undefined) {
        // keep existing client visibility unchanged
      }
    }
    enqueueProductSync([id])
    const storeUuid = c.req.query('storeUuid') || c.req.header('X-Evotor-Store-Uuid') || null
    const updated = evotorGroups(storeUuid).find((g) => g.id === id)
    auditStock(c, { entity: 'stock-groups', entityId: String(id), summary: `Изменена группа «${name}»`, after: { name, parentId: nextParentId, showInClient: p.showInClient } })
    return c.json({ ok: true, group: updated ?? null })
  })

  .delete('/stock/groups/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Invalid group id', 400)
    const group = db.prepare(`SELECT id, name FROM products WHERE id=? AND is_group=1 AND COALESCE(available,1)=1`).get(id) as { id: number; name: string } | undefined
    if (!group) throw bad('Группа Эвотор не найдена', 404)
    const rel = stockGroupRelationCounts(id)
    if (rel.products.length || rel.childGroups.length || rel.stockItems.length) {
      return c.json({
        ok: false, error: 'stock_group_in_use',
        message: 'Сначала переназначьте товары и складские позиции на другую группу',
        group: { id, name: group.name },
        productsCount: rel.products.length,
        stockItemsCount: rel.stockItems.length,
        childGroupsCount: rel.childGroups.length,
        products: rel.products.slice(0, 20),
        stockItems: rel.stockItems.slice(0, 20),
        childGroups: rel.childGroups.slice(0, 20),
      }, 409)
    }
    db.prepare(`UPDATE products SET available=0, updated_at=? WHERE id=?`).run(now(), id)
    const linkedCategoryId = groupCategoryId(id)
    if (linkedCategoryId != null) {
      db.prepare('UPDATE categories SET available=0, updated_at=? WHERE id=?').run(now(), linkedCategoryId)
    }
    enqueueProductSync([id])
    auditStock(c, { entity: 'stock-groups', entityId: String(id), summary: `Удалена пустая группа «${group.name}»` })
    return c.json({ ok: true, deleted: true, id })
  })

  .post('/stock/groups/:id/move', zValidator('json', z.object({
    toGroupId: z.number().int().positive().nullable(),
    productIds: z.array(z.number().int().positive()).max(500).optional(),
    stockItemIds: z.array(z.number().int().positive()).max(500).optional(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Invalid group id', 400)
    const p = c.req.valid('json')
    const group = db.prepare(`SELECT id, name FROM products WHERE id=? AND is_group=1 AND COALESCE(available,1)=1`).get(id) as { id: number; name: string } | undefined
    if (!group) throw bad('Группа Эвотор не найдена', 404)
    const allGroups = evotorGroups(null)
    if (p.toGroupId != null) {
      validateStockGroupId(p.toGroupId)
      if (p.toGroupId === id || descendantGroupIds(id, allGroups).has(p.toGroupId)) throw bad('Нельзя перенести группу в саму себя или потомка', 400)
    }
    const productIds = p.productIds?.length ? [...new Set(p.productIds)] : null
    const stockItemIds = p.stockItemIds?.length ? [...new Set(p.stockItemIds)] : null
    let movedProducts = 0
    let movedStockItems = 0
    const categoryId = groupCategoryId(id)
    const movedProductIds = productIds
      ? [...productIds]
      : (db.prepare(`SELECT id FROM products WHERE parent_product_id=? OR (? IS NOT NULL AND parent_product_id IS NULL AND category_id=?)`).all(id, categoryId, categoryId) as Array<{ id: number }>).map((r) => Number(r.id))
    db.transaction(() => {
      if (productIds) {
        const upd = db.prepare(`UPDATE products SET parent_product_id=?, updated_at=? WHERE parent_product_id=? AND id=?`)
        for (const pid of productIds) movedProducts += upd.run(p.toGroupId, now(), id, pid).changes
      } else {
        movedProducts = Number(db.prepare(`UPDATE products SET parent_product_id=?, updated_at=? WHERE parent_product_id=? OR (? IS NOT NULL AND parent_product_id IS NULL AND category_id=?)`).run(p.toGroupId, now(), id, categoryId, categoryId).changes)
      }
      if (stockItemIds) {
        const upd = db.prepare(`UPDATE stock_items SET group_id=?, updated_at=? WHERE group_id=? AND id=?`)
        for (const sid of stockItemIds) movedStockItems += upd.run(p.toGroupId, now(), id, sid).changes
      } else {
        movedStockItems = Number(db.prepare(`UPDATE stock_items SET group_id=?, updated_at=? WHERE group_id=?`).run(p.toGroupId, now(), id).changes)
      }
    })()
    enqueueProductSync([...new Set([id, ...movedProductIds, ...(p.toGroupId ? [p.toGroupId] : [])])])
    auditStock(c, { entity: 'stock-groups', entityId: String(id), summary: `Перенос из группы «${group.name}»`, after: { toGroupId: p.toGroupId, movedProducts, movedStockItems } })
    return c.json({ ok: true, movedProducts, movedStockItems, toGroupId: p.toGroupId })
  })

  .get('/stock/catalog-products', (c) => {
    const rawQ = c.req.query('q') || ''
    const q = normalizeStockSearch(rawQ)
    const groupId = c.req.query('groupId') ? Number(c.req.query('groupId')) : null
    const rows = db.prepare(
      `SELECT p.id, p.name, p.measure AS measureName,
              p.parent_product_id AS groupId, p.category_id AS categoryId,
              g.name AS groupName, p.stock_item_id AS stockItemId,
              si.name AS stockItemName, si.unit AS stockItemUnit, si.active AS stockItemActive
         FROM products p
         LEFT JOIN products g ON g.id = p.parent_product_id AND COALESCE(g.is_group,0)=1
         LEFT JOIN stock_items si ON si.id = p.stock_item_id
        WHERE COALESCE(p.is_group,0)=0
        ORDER BY p.name COLLATE NOCASE`,
    ).all() as Array<{
      id: number; name: string; measureName: string | null
      groupId: number | null; categoryId: number | null; groupName: string | null
      stockItemId: number | null; stockItemName: string | null; stockItemUnit: string | null; stockItemActive: number | null
    }>
    const groupRows = db.prepare(`SELECT id, name FROM products WHERE COALESCE(is_group,0)=1`).all() as Array<{ id: number; name: string }>
    const groupNames = new Map(groupRows.map((g) => [Number(g.id), g.name]))
    const withEffectiveGroup = rows.map((p) => {
      const effectiveId = effectiveParentGroupId({ id: Number(p.id), parent_product_id: p.groupId, category_id: p.categoryId })
      return { ...p, groupId: effectiveId, groupName: effectiveId != null ? (groupNames.get(effectiveId) ?? p.groupName) : p.groupName }
    })
    const filtered = withEffectiveGroup.filter((p) => {
      if (groupId != null && groupId > 0 && p.groupId !== groupId) return false
      if (!q) return true
      const unit = stockUnitFromProductMeasure(p.measureName)
      return normalizeStockSearch(`${p.name} ${productArticleNumber(Number(p.id))} ${p.groupName ?? ''} ${unit.unit}`).includes(q)
    })
    return c.json({
      ok: true,
      products: filtered.map((p) => {
        const unit = stockUnitFromProductMeasure(p.measureName)
        return {
          id: Number(p.id),
          name: p.name,
          sku: productArticleNumber(Number(p.id)),
          unit: p.stockItemUnit ?? unit.unit,
          kind: unit.kind,
          groupId: p.groupId,
          groupName: p.groupName,
          stockItemId: p.stockItemId,
          stockItemName: p.stockItemName,
          stockItemActive: p.stockItemActive == null ? null : Number(p.stockItemActive) === 1,
        }
      }),
    })
  })

  .post('/stock/items/from-product', zValidator('json', z.object({
    productId: z.number().int().positive(),
    groupId: z.number().int().positive().nullable().optional(),
  })), (c) => {
    const p = c.req.valid('json')
    const result = ensureStockItemForProduct(p.productId, p.groupId)
    auditStock(c, { entity: 'stock-items', entityId: String(result.id), summary: `Товар каталога привязан к складской позиции`, after: { productId: p.productId, stockItemId: result.id } })
    return c.json({ ok: true, id: result.id, item: result.item }, 201)
  })

  .get('/stock/items', (c) => {
    const active = c.req.query('active')
    const rawQ = c.req.query('q') || ''
    const q = normalizeStockSearch(rawQ)
    const kind = c.req.query('kind') || ''
    const unitFilter = c.req.query('unit') || ''
    const supplierFilter = c.req.query('supplierId') || ''
    const statusFilter = c.req.query('status') || ''
    const groupFilter = c.req.query('groupId') || ''
    const includeChildren = c.req.query('includeChildren') !== '0'
    const storeUuid = c.req.query('storeUuid') || c.req.header('X-Evotor-Store-Uuid') || null
    const groups = evotorGroups(storeUuid)
    const byId = groupIndex(groups)
    const activeValue = active === undefined ? null : active === '1' || active === 'true' ? 1 : 0
    const rows = db
      .prepare(
        `SELECT id, name, sku, kind, unit, group_id AS groupId, package_qty AS packageQty,
                package_price_kop AS packagePriceKop, price_mode AS priceMode,
                min_qty AS minQty, multiplicity, shelf_life_days AS shelfLifeDays,
                default_supplier_id AS defaultSupplierId,
                (SELECT s.name FROM suppliers s WHERE s.id=stock_items.default_supplier_id) AS defaultSupplierName,
                notes, active,
                created_at AS createdAt, updated_at AS updatedAt
         FROM stock_items
         WHERE (? IS NULL OR active = ?)
         ORDER BY name COLLATE NOCASE`,
      )
      .all(activeValue, activeValue) as Record<string, unknown>[]
    let candidates: Array<{ r: Record<string, unknown>; score: number }> = rows.map((r) => ({ r, score: 0 }))
    if (kind) candidates = candidates.filter(({ r }) => r.kind === kind)
    if (unitFilter) candidates = candidates.filter(({ r }) => String(r.unit ?? '') === unitFilter)
    if (supplierFilter === 'none') candidates = candidates.filter(({ r }) => r.defaultSupplierId == null)
    else if (supplierFilter) {
      const sid = Number(supplierFilter)
      if (!Number.isInteger(sid) || sid <= 0) throw bad('Некорректный поставщик', 400)
      candidates = candidates.filter(({ r }) => Number(r.defaultSupplierId) === sid)
    }
    if (groupFilter === 'none') candidates = candidates.filter(({ r }) => r.groupId == null)
    else if (groupFilter) {
      const gid = Number(groupFilter)
      if (!Number.isInteger(gid) || !byId.has(gid)) throw bad('Группа Эвотор не найдена', 400)
      const allowed = includeChildren ? descendantGroupIds(gid, groups) : new Set<number>([gid])
      candidates = candidates.filter(({ r }) => r.groupId != null && allowed.has(Number(r.groupId)))
    }
    if (q) {
      const score = (it: Record<string, unknown>): number => {
        const name = normalizeStockSearch(it.name)
        const sku = normalizeStockSearch(it.sku)
        const groupName = normalizeStockSearch(byId.get(Number(it.groupId))?.name ?? '')
        const supplier = normalizeStockSearch(it.defaultSupplierName)
        const extra = normalizeStockSearch([
          it.notes, it.unit, it.kind === 'raw' ? 'сырье' : 'штука', groupName, supplier,
        ].filter(Boolean).join(' '))
        const tokens = q.split(/\s+/).filter(Boolean)
        if (name === q) return 100
        if (name.startsWith(q)) return 85
        if (sku === q) return 90
        if (sku.startsWith(q)) return 75
        if (tokens.length > 1 && tokens.every((t) => name.includes(t) || sku.includes(t))) return 65
        if (name.includes(q)) return 55
        if (sku.includes(q)) return 50
        if (tokens.length > 1 && tokens.every((t) => (name + ' ' + extra).includes(t))) return 45
        if (extra.includes(q)) return 30
        return 0
      }
      candidates = candidates
        .map(({ r }) => ({ r, score: score(r) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || String(a.r.name).localeCompare(String(b.r.name), 'ru'))
    } else {
      candidates = candidates.sort((a, b) => String(a.r.name).localeCompare(String(b.r.name), 'ru'))
    }
    const itemIds = candidates.map(({ r }) => Number(r.id))
    const expectedMap = new Map<number, number>()
    const leftMap = new Map<number, number>()
    if (itemIds.length) {
      const placeholders = itemIds.map(() => '?').join(',')
      const storeSql = storeUuid ? ' AND store_uuid=?' : ''
      const storeParams = storeUuid ? [storeUuid] : []
      for (const row of db.prepare(`SELECT stock_item_id AS id, COALESCE(SUM(qty),0) AS q FROM stock_movements WHERE stock_item_id IN (${placeholders})${storeSql} GROUP BY stock_item_id`).all(...itemIds, ...storeParams) as Array<{ id: number; q: number }>) {
        expectedMap.set(Number(row.id), Number(row.q) || 0)
      }
      for (const row of db.prepare(`SELECT stock_item_id AS id, COALESCE(SUM(qty_left),0) AS q FROM stock_batches WHERE stock_item_id IN (${placeholders})${storeSql} GROUP BY stock_item_id`).all(...itemIds, ...storeParams) as Array<{ id: number; q: number }>) {
        leftMap.set(Number(row.id), Number(row.q) || 0)
      }
    }
    const items = candidates.map(({ r }) => {
      const id = Number(r.id)
      const expected = expectedMap.get(id) ?? 0
      const left = leftMap.get(id) ?? 0
      const minQty = Number(r.minQty) || 0
      let level: 'ok' | 'low' | 'out' = 'ok'
      if (expected <= 0) level = 'out'
      else if (minQty > 0 && expected < minQty) level = 'low'
      return { ...withGroupFields(r, byId), expectedQty: expected, batchQtyLeft: left, level }
    })
    const filteredItems = statusFilter
      ? items.filter((it) => it.level === statusFilter)
      : items
    return c.json({ items: filteredItems })
  })

  .get('/stock/items/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) throw bad('Invalid id', 400)
    const groups = evotorGroups(c.req.query('storeUuid') || c.req.header('X-Evotor-Store-Uuid') || null)
    const r = db
      .prepare(
        `SELECT id, name, sku, kind, unit, group_id AS groupId, package_qty AS packageQty,
                package_price_kop AS packagePriceKop, price_mode AS priceMode,
                min_qty AS minQty, multiplicity, shelf_life_days AS shelfLifeDays,
                default_supplier_id AS defaultSupplierId, notes, active,
                created_at AS createdAt, updated_at AS updatedAt
         FROM stock_items WHERE id=?`,
      )
      .get(id) as Record<string, unknown> | undefined
    if (!r) throw bad('Позиция не найдена', 404)
    const batches = db
      .prepare(
        `SELECT id, lot_code AS lotCode, qty_in AS qtyIn, qty_left AS qtyLeft,
                unit_cost_kop AS unitCostKop, expires_at AS expiresAt,
                supplier_id AS supplierId, store_uuid AS storeUuid, created_at AS createdAt
         FROM stock_batches WHERE stock_item_id=? AND qty_left > 0
         ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, id ASC`,
      )
      .all(id)
    const norms = db
      .prepare(
        `SELECT n.id, n.product_id AS productId, n.qty, p.name AS productName
         FROM product_stock_norms n
         LEFT JOIN products p ON p.id = n.product_id
         WHERE n.stock_item_id=?`,
      )
      .all(id)
    return c.json({
      item: { ...withGroupFields(r, groupIndex(groups)), expectedQty: expectedQty(id), batchQtyLeft: batchLeft(id) },
      batches,
      norms,
    })
  })

  .post('/stock/items/bulk-group', zValidator('json', z.object({
    ids: z.array(z.number().int().positive()).min(1).max(500),
    groupId: z.number().int().positive().nullable(),
  })), (c) => {
    const p = c.req.valid('json')
    const groupId = validateStockGroupId(p.groupId)
    const ids = [...new Set(p.ids)]
    const existing = new Set((db.prepare(`SELECT id FROM stock_items WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ id: number }>).map((r) => Number(r.id)))
    const updatedIds = ids.filter((id) => existing.has(id))
    const missingIds = ids.filter((id) => !existing.has(id))
    const upd = db.prepare('UPDATE stock_items SET group_id=?, updated_at=? WHERE id=?')
    db.transaction(() => {
      for (const id of updatedIds) upd.run(groupId, now(), id)
    })()
    auditStock(c, { entity: 'stock-items', summary: `Группа назначена ${updatedIds.length} позициям`, after: { groupId, updatedIds, missingIds } })
    return c.json({ ok: true, updated: updatedIds.length, updatedIds, missingIds, groupId })
  })

  .get('/stock/integrity', (c) => {
    const invalidStockGroups = db.prepare(
      `SELECT si.id, si.name, si.group_id AS groupId FROM stock_items si LEFT JOIN products g ON g.id=si.group_id WHERE si.group_id IS NOT NULL AND (g.id IS NULL OR COALESCE(g.is_group,0)<>1)`,
    ).all()
    const invalidParents = db.prepare(
      `SELECT g.id, g.name, g.parent_product_id AS parentId FROM products g LEFT JOIN products p ON p.id=g.parent_product_id WHERE g.is_group=1 AND g.parent_product_id IS NOT NULL AND (p.id IS NULL OR COALESCE(p.is_group,0)<>1)`,
    ).all()
    const ungrouped = db.prepare(`SELECT COUNT(*) AS n FROM stock_items WHERE group_id IS NULL`).get() as { n: number }
    return c.json({ ok: true, invalidStockGroups, invalidParents, ungroupedCount: Number(ungrouped.n) })
  })

  .post('/stock/items', zValidator('json', itemBody), (c) => {
    const p = c.req.valid('json')
    const name = p.name.trim()
    if (!name) return c.json({ ok: false, error: 'invalid_name', message: 'Укажите название позиции' }, 400)
    const dup = findStockItemByName(name)
    if (dup) return c.json({
      ok: false, error: 'stock_item_exists', message: 'Позиция с таким названием уже есть',
      existingId: Number(dup.id), item: dup,
    }, 409)
    if (p.defaultSupplierId != null && !supplierExists(p.defaultSupplierId)) {
      return c.json({ ok: false, error: 'supplier_not_found', message: 'Поставщик не найден' }, 400)
    }
    const groupId = resolveStockGroupInput({ groupId: p.groupId, groupUuid: p.groupUuid, storeUuid: p.storeUuid ?? c.req.header('X-Evotor-Store-Uuid') ?? null }) ?? null
    const t = now()
    const info = db
      .prepare(
        `INSERT INTO stock_items(name, sku, kind, unit, min_qty, multiplicity, shelf_life_days, default_supplier_id, notes, active, group_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        name,
        p.sku ?? null,
        p.kind ?? 'raw',
        p.unit ?? 'kg',
        p.minQty ?? 0,
        p.multiplicity ?? 1,
        p.shelfLifeDays ?? null,
        p.defaultSupplierId ?? null,
        p.notes ?? null,
        p.active === false ? 0 : 1,
        groupId,
        t,
        t,
      )
    const id = Number(info.lastInsertRowid)
    return c.json({ ok: true, id, item: stockItemById(id) }, 201)
  })

  .patch('/stock/items/:id', zValidator('json', itemBody.partial()), (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) throw bad('Invalid id', 400)
    const cur = db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(id)
    if (!cur) throw bad('Позиция не найдена', 404)
    const p = c.req.valid('json')
    const row = db.prepare(`SELECT * FROM stock_items WHERE id=?`).get(id) as Record<string, unknown>
    if (p.name !== undefined) {
      const name = p.name.trim()
      if (!name) return c.json({ ok: false, error: 'invalid_name', message: 'Укажите название позиции' }, 400)
      const dup = findStockItemByName(name, id)
      if (dup) return c.json({
        ok: false, error: 'stock_item_exists', message: 'Позиция с таким названием уже есть',
        existingId: Number(dup.id), item: dup,
      }, 409)
      p.name = name
    }
    if (p.defaultSupplierId != null && !supplierExists(p.defaultSupplierId)) {
      return c.json({ ok: false, error: 'supplier_not_found', message: 'Поставщик не найден' }, 400)
    }
    const resolvedGroupId = resolveStockGroupInput({ groupId: p.groupId, groupUuid: p.groupUuid, storeUuid: p.storeUuid ?? c.req.header('X-Evotor-Store-Uuid') ?? null })
    const nextGroupId = resolvedGroupId !== undefined ? resolvedGroupId : (row.group_id as number | null)
    // D-14: единица — часть контракта количеств. После первого документа её менять нельзя,
    // иначе старые движения прочитаются в других единицах.
    if (p.unit !== undefined && p.unit !== row.unit) {
      const { blocking } = stockItemLinks(id)
      if (blocking.length) {
        throw bad(`Единицу нельзя менять: позиция используется (${blocking.join(', ')})`, 400)
      }
    }
    db.prepare(
      `UPDATE stock_items SET name=?, sku=?, kind=?, unit=?, min_qty=?, multiplicity=?, shelf_life_days=?,
       default_supplier_id=?, notes=?, active=?, group_id=?, updated_at=? WHERE id=?`,
    ).run(
      p.name ?? row.name,
      p.sku !== undefined ? p.sku : row.sku,
      p.kind ?? row.kind,
      p.unit ?? row.unit,
      p.minQty !== undefined ? p.minQty : row.min_qty,
      p.multiplicity !== undefined ? p.multiplicity : row.multiplicity,
      p.shelfLifeDays !== undefined ? p.shelfLifeDays : row.shelf_life_days,
      p.defaultSupplierId !== undefined ? p.defaultSupplierId : row.default_supplier_id,
      p.notes !== undefined ? p.notes : row.notes,
      p.active !== undefined ? (p.active ? 1 : 0) : row.active,
      nextGroupId,
      now(),
      id,
    )
    return c.json({ ok: true })
  })

  .delete('/stock/items/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isFinite(id)) throw bad('Invalid id', 400)
    if (!db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(id)) throw bad('Позиция не найдена', 404)

    // Любая ссылка (движения, партии, нормы, строки документов) запрещает физическое удаление:
    // история остатков и себестоимость не должны рассыпаться. Вместо 500 — деактивация.
    const { blocking, linked } = stockItemLinks(id)
    if (blocking.length) {
      db.prepare(`UPDATE stock_items SET active=0, updated_at=? WHERE id=?`).run(now(), id)
      return c.json({
        ok: true,
        deactivated: true,
        reasonCode: 'has_linked_documents',
        reason: `Позиция используется: ${blocking.join(', ')}. Она выключена, история сохранена.`,
        linked,
      })
    }
    db.prepare(`DELETE FROM stock_items WHERE id=?`).run(id)
    return c.json({ ok: true, deleted: true })
  })

  /** D-19: список точек для выбора «точка / общий склад» в формах. */
  .get('/stock/stores', (c) =>
    c.json({
      stores: db
        .prepare(`SELECT store_uuid AS uuid, name FROM evotor_stores ORDER BY name COLLATE NOCASE`)
        .all(),
    }),
  )

  /* ───── Ручное списание (Q-11) ───── */
  .get('/stock/writeoffs', (c) => {
    const docs = db
      .prepare(
        `SELECT id, store_uuid AS storeUuid, reason, notes, status, posted_at AS postedAt, created_at AS createdAt
         FROM stock_writeoffs ORDER BY id DESC LIMIT 100`,
      )
      .all() as Record<string, unknown>[]
    const lineStmt = db.prepare(
      `SELECT l.stock_item_id AS stockItemId, l.qty, i.name AS itemName, i.unit
       FROM stock_writeoff_lines l JOIN stock_items i ON i.id = l.stock_item_id
       WHERE l.writeoff_id=? ORDER BY i.name COLLATE NOCASE`,
    )
    const stores = db.prepare(`SELECT store_uuid AS uuid, name FROM evotor_stores`).all() as { uuid: string; name: string }[]
    const storeName = new Map(stores.map((s) => [s.uuid, s.name]))
    return c.json({
      writeoffs: docs.map((d) => ({
        ...d,
        storeName: d.storeUuid ? (storeName.get(String(d.storeUuid)) ?? null) : null,
        lines: lineStmt.all(d.id as number),
      })),
    })
  })

  .post(
    '/stock/writeoffs',
    zValidator(
      'json',
      z.object({
        storeUuid: z.string().max(64).nullable().optional(),
        reason: z.enum(['spoilage', 'expired', 'staff', 'tasting', 'other']),
        notes: z.string().max(2000).nullable().optional(),
        lines: z
          .array(z.object({ stockItemId: z.number().int().positive(), qty: z.number().positive() }))
          .min(1)
          .max(100),
      }),
    ),
    (c) => {
      const p = c.req.valid('json')
      const storeUuid = normalizeStoreUuid(p.storeUuid)
      const t = now()
      if (featureFlagEnabled(db, 'FEATURE_PERIOD_LOCKS')) assertPeriodOpen(db, storeUuid, localDayString(t))

      // Одинаковые позиции суммируются: иначе остаток можно обойти двумя строками.
      const byItem = new Map<number, number>()
      for (const l of p.lines) byItem.set(l.stockItemId, (byItem.get(l.stockItemId) ?? 0) + l.qty)

      const id = db.transaction(() => {
        for (const [itemId, qty] of byItem) {
          const item = db.prepare(`SELECT id, name, unit, active FROM stock_items WHERE id=?`).get(itemId) as
            | { id: number; name: string; unit: string; active: number }
            | undefined
          if (!item) throw bad(`Позиция ${itemId} не найдена`, 404)
          if (!item.active) throw bad(`Позиция «${item.name}» выключена`, 400)
          const have = Number((db
            .prepare(`SELECT COALESCE(SUM(qty_left),0) AS q FROM stock_batches WHERE stock_item_id=? AND (? IS NULL OR store_uuid=? OR store_uuid IS NULL)`)
            .get(itemId, storeUuid, storeUuid) as { q: number }).q) || 0
          if (qty > have + 1e-9) {
            throw bad(`Недостаточно остатка: «${item.name}» есть ${have} ${item.unit}, списываете ${qty}`, 400)
          }
        }
        const info = db
          .prepare(
            `INSERT INTO stock_writeoffs(store_uuid, reason, notes, status, posted_at, created_at)
             VALUES(?,?,?,'posted',?,?)`,
          )
          .run(storeUuid, p.reason, p.notes ?? null, t, t)
        const docId = Number(info.lastInsertRowid)
        const ins = db.prepare(`INSERT INTO stock_writeoff_lines(writeoff_id, stock_item_id, qty) VALUES(?,?,?)`)
        for (const [itemId, qty] of byItem) {
          ins.run(docId, itemId, qty)
          consumeFefo(db, {
            stockItemId: itemId,
            need: qty,
            storeUuid,
            kind: 'write_off',
            docType: 'stock_writeoff',
            docId,
            note: `Списание: ${p.reason}`,
            noBatchNote: `Списание: ${p.reason} (без партии)`,
            now: t,
          })
        }
        return docId
      })()
      return c.json({ id, postedAt: t }, 201)
    },
  )

  /* ───── Balances & expiry monitor ───── */
  .get('/stock/balances', (c) => {
    const storeUuid = c.req.query('storeUuid') || null
    const items = db
      .prepare(
        `SELECT id, name, sku, kind, unit, min_qty AS minQty, active
         FROM stock_items WHERE active=1 ORDER BY name COLLATE NOCASE`,
      )
      .all() as { id: number; name: string; sku: string | null; kind: string; unit: string; minQty: number; active: number }[]
    const balances = items.map((it) => {
      const expected = expectedQty(it.id, storeUuid)
      let level: 'ok' | 'low' | 'out' = 'ok'
      if (expected <= 0) level = 'out'
      else if (it.minQty > 0 && expected < it.minQty) level = 'low'
      return { ...it, expectedQty: expected, level }
    })
    const critical = balances.filter((b) => b.level !== 'ok').length
    // Учёт склада «запущен» только когда был хотя бы один проведённый приход:
    // иначе нулевые остатки — это не пропажа, а отсутствие документов (аудит 14.11.2026).
    const n = (sql: string) => Number((db.prepare(sql).get() as { n: number } | undefined)?.n) || 0
    const accounting = {
      suppliers: n(`SELECT COUNT(*) AS n FROM suppliers`),
      postedInvoices: n(`SELECT COUNT(*) AS n FROM purchase_invoices WHERE status='posted'`),
      draftInvoices: n(`SELECT COUNT(*) AS n FROM purchase_invoices WHERE status='draft'`),
      started: n(`SELECT COUNT(*) AS n FROM purchase_invoices WHERE status='posted'`) > 0,
    }
    return c.json({ balances, summary: { total: balances.length, critical }, accounting })
  })

  .get('/stock/expiry', (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query('days') || 14)))
    const horizon = now() + days * 86_400_000
    const rows = db
      .prepare(
        `SELECT b.id, b.stock_item_id AS stockItemId, i.name AS itemName, i.unit,
                b.lot_code AS lotCode, b.qty_left AS qtyLeft, b.expires_at AS expiresAt,
                b.supplier_id AS supplierId, s.name AS supplierName
         FROM stock_batches b
         JOIN stock_items i ON i.id = b.stock_item_id
         LEFT JOIN suppliers s ON s.id = b.supplier_id
         WHERE b.qty_left > 0 AND b.expires_at IS NOT NULL AND b.expires_at <= ?
         ORDER BY b.expires_at ASC`,
      )
      .all(horizon) as {
        id: number
        stockItemId: number
        itemName: string
        unit: string
        lotCode: string | null
        qtyLeft: number
        expiresAt: number
        supplierId: number | null
        supplierName: string | null
      }[]
    const t = now()
    const batches = rows.map((r) => {
      const daysLeft = Math.floor((r.expiresAt - t) / 86_400_000)
      let urgency: 'expired' | 'urgent' | 'soon' = 'soon'
      if (daysLeft < 0) urgency = 'expired'
      else if (daysLeft <= 3) urgency = 'urgent'
      return { ...r, daysLeft, urgency }
    })
    return c.json({
      batches,
      summary: {
        expired: batches.filter((b) => b.urgency === 'expired').length,
        urgent: batches.filter((b) => b.urgency === 'urgent').length,
        soon: batches.filter((b) => b.urgency === 'soon').length,
      },
    })
  })

  /* ───── Norms ───── */
  .get('/stock/norms', (c) => {
    const productId = c.req.query('productId')
    // P10: `source` — откуда норма ('techcard'|'manual'|NULL), `techCardName` — имя карты товара,
    // чтобы UI предупредил «будет перезаписано при публикации». Только чтение, без блокировок.
    const cols = `n.id, n.product_id AS productId, n.stock_item_id AS stockItemId, n.qty, n.source,
                  (SELECT c.name FROM tech_cards c
                    WHERE c.product_id = n.product_id AND COALESCE(c.status,'') <> 'archived'
                    ORDER BY c.id DESC LIMIT 1) AS techCardName,
                  p.name AS productName, i.name AS itemName, i.unit`
    const sql = productId
      ? `SELECT ${cols}
         FROM product_stock_norms n
         LEFT JOIN products p ON p.id = n.product_id
         LEFT JOIN stock_items i ON i.id = n.stock_item_id
         WHERE n.product_id=?`
      : `SELECT ${cols}
         FROM product_stock_norms n
         LEFT JOIN products p ON p.id = n.product_id
         LEFT JOIN stock_items i ON i.id = n.stock_item_id
         ORDER BY p.name COLLATE NOCASE`
    const norms = productId
      ? db.prepare(sql).all(Number(productId))
      : db.prepare(sql).all()
    return c.json({ norms })
  })

  .post(
    '/stock/norms',
    zValidator(
      'json',
      z.object({
        productId: z.number().int().positive(),
        stockItemId: z.number().int().positive(),
        qty: z.number().positive(),
      }),
    ),
    (c) => {
      const p = c.req.valid('json')
      if (!db.prepare(`SELECT id FROM products WHERE id=?`).get(p.productId)) throw bad('Товар не найден', 404)
      const item = db.prepare(`SELECT id, unit FROM stock_items WHERE id=?`).get(p.stockItemId) as
        | { id: number; unit: string }
        | undefined
      if (!item) throw bad('Позиция склада не найдена', 404)
      assertNormSane(item.unit, p.qty)
      db.prepare(
        `INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'manual')
         ON CONFLICT(product_id, stock_item_id) DO UPDATE SET qty=excluded.qty, source='manual'`,
      ).run(p.productId, p.stockItemId, p.qty)
      return c.json({ ok: true })
    },
  )

  .delete('/stock/norms/:id', (c) => {
    const id = Number(c.req.param('id'))
    db.prepare(`DELETE FROM product_stock_norms WHERE id=?`).run(id)
    return c.json({ ok: true })
  })

  /* Products without norms = risk (audit) */
  .get('/stock/products-without-norms', (c) => {
    const rows = db
      .prepare(
        `SELECT p.id, p.name, p.price * 100 AS priceKop, p.price
         FROM products p
         WHERE p.available=1
           AND NOT EXISTS (SELECT 1 FROM product_stock_norms n WHERE n.product_id=p.id)
         ORDER BY p.name COLLATE NOCASE
         LIMIT 200`,
      )
      .all()
    return c.json({ products: rows })
  })

  /* ───── Suppliers ───── */
  .get('/suppliers', (c) => {
    const q = normalizeStockSearch(c.req.query('q') || '')
    const activeFilter = c.req.query('active')
    const rows = db
      .prepare(
        `SELECT id, name, inn, contact, phone, email, bank_details AS bankDetails,
                payment_delay_days AS paymentDelayDays, notes, active,
                created_at AS createdAt, updated_at AS updatedAt
         FROM suppliers ORDER BY name COLLATE NOCASE`,
      )
      .all() as Array<Record<string, unknown>>
    let filtered = rows
    if (activeFilter === '1' || activeFilter === 'true') filtered = filtered.filter((r) => Number(r.active) === 1)
    if (activeFilter === '0' || activeFilter === 'false') filtered = filtered.filter((r) => Number(r.active) === 0)
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean)
      filtered = filtered.filter((r) => {
        const haystack = normalizeStockSearch([
          r.name, r.inn, r.contact, r.phone, r.email, r.bankDetails, r.notes,
        ].filter((v) => v != null && v !== '').join(' '))
        return tokens.every((t) => haystack.includes(t))
      })
    }
    return c.json({ suppliers: filtered })
  })

  .post('/suppliers', zValidator('json', supplierBody), (c) => {
    const p = c.req.valid('json')
    const t = now()
    const info = db
      .prepare(
        `INSERT INTO suppliers(name, inn, contact, phone, email, bank_details, payment_delay_days, notes, active, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        p.name,
        p.inn ?? null,
        p.contact ?? null,
        p.phone ?? null,
        p.email ?? null,
        p.bankDetails ?? null,
        p.paymentDelayDays ?? 0,
        p.notes ?? null,
        p.active === false ? 0 : 1,
        t,
        t,
      )
    return c.json({ id: Number(info.lastInsertRowid) }, 201)
  })

  .patch('/suppliers/:id', zValidator('json', supplierBody.partial()), (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare(`SELECT * FROM suppliers WHERE id=?`).get(id) as Record<string, unknown> | undefined
    if (!cur) throw bad('Поставщик не найден', 404)
    const p = c.req.valid('json')
    db.prepare(
      `UPDATE suppliers SET name=?, inn=?, contact=?, phone=?, email=?, bank_details=?,
       payment_delay_days=?, notes=?, active=?, updated_at=? WHERE id=?`,
    ).run(
      p.name ?? cur.name,
      p.inn !== undefined ? p.inn : cur.inn,
      p.contact !== undefined ? p.contact : cur.contact,
      p.phone !== undefined ? p.phone : cur.phone,
      p.email !== undefined ? p.email : cur.email,
      p.bankDetails !== undefined ? p.bankDetails : cur.bank_details,
      p.paymentDelayDays !== undefined ? p.paymentDelayDays : cur.payment_delay_days,
      p.notes !== undefined ? p.notes : cur.notes,
      p.active !== undefined ? (p.active ? 1 : 0) : cur.active,
      now(),
      id,
    )
    return c.json({ ok: true })
  })

  .delete('/suppliers/:id', (c) => {
    const id = Number(c.req.param('id'))
    const supplier = db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(id)
    if (!supplier) throw bad('Поставщик не найден', 404)

    // Поставщика с документами нельзя удалить физически (FK), но и падать 500 нельзя:
    // выключаем его — справочник чистый, история и долги сохраняются.
    const deps = [
      ['purchase_invoices', 'накладные'],
      ['purchase_orders', 'заказы'],
      ['supplier_returns', 'возвраты'],
      ['supplier_reconciliations', 'сверки'],
      ['purchase_payments', 'оплаты'],
      ['bank_rows', 'строки выписки'],
      ['stock_batches', 'партии'],
    ] as const
    const blocking: string[] = []
    const linked: Record<string, number> = {}
    for (const [table, label] of deps) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE supplier_id=?`).get(id) as { n: number }
      if (row.n > 0) {
        blocking.push(`${label} (${row.n})`)
        linked[table] = row.n
      }
    }
    // Позиции склада ссылаются на поставщика «по умолчанию» — обнуляем ссылку, удалять товар нельзя.
    db.prepare(`UPDATE stock_items SET default_supplier_id=NULL WHERE default_supplier_id=?`).run(id)

    if (blocking.length) {
      db.prepare(`UPDATE suppliers SET active=0, updated_at=? WHERE id=?`).run(now(), id)
      return c.json({
        ok: true,
        deactivated: true,
        // reasonCode — стабильный признак для клиентов, reason — человеческий текст.
        reasonCode: 'has_linked_documents',
        reason: `Есть документы: ${blocking.join(', ')}. Поставщик выключен, история сохранена.`,
        linked,
      })
    }
    db.prepare(`DELETE FROM suppliers WHERE id=?`).run(id)
    return c.json({ ok: true, deleted: true })
  })

  /* ───── Purchase invoices ───── */
  .get('/purchases/invoices', (c) => {
    const status = c.req.query('status')
    const rows = db
      .prepare(
        `SELECT i.id, i.supplier_id AS supplierId, s.name AS supplierName, i.store_uuid AS storeUuid,
                i.number, i.status, i.total_kop AS totalKop, i.paid_kop AS paidKop,
                i.due_at AS dueAt, i.posted_at AS postedAt, i.notes,
                COALESCE(i.invoice_date, date(i.created_at / 1000, 'unixepoch', '+3 hours')) AS invoiceDate,
                i.created_at AS createdAt, i.updated_at AS updatedAt
         FROM purchase_invoices i
         JOIN suppliers s ON s.id = i.supplier_id
         WHERE (? IS NULL OR i.status = ?)
         ORDER BY COALESCE(i.invoice_date, date(i.created_at / 1000, 'unixepoch', '+3 hours')) DESC, i.id DESC
         LIMIT 200`,
      )
      .all(status ?? null, status ?? null)
    const open = (rows as { status: string; totalKop: number; paidKop: number }[]).filter(
      (r) => r.status === 'posted' && r.paidKop < r.totalKop,
    ).length
    return c.json({ invoices: rows, summary: { openDebt: open } })
  })

  .get('/purchases/invoices/:id', (c) => {
    const id = Number(c.req.param('id'))
    const inv = db
      .prepare(
        `SELECT i.id, i.supplier_id AS supplierId, s.name AS supplierName, i.store_uuid AS storeUuid,
                COALESCE(st.name, i.store_uuid) AS storeName,
                i.number, i.status, i.total_kop AS totalKop, i.paid_kop AS paidKop,
                i.due_at AS dueAt, i.posted_at AS postedAt, i.notes,
                COALESCE(i.invoice_date, date(i.created_at / 1000, 'unixepoch', '+3 hours')) AS invoiceDate,
                (SELECT COUNT(*) FROM purchase_acceptances a WHERE a.invoice_id=i.id) AS acceptancesCount,
                i.created_at AS createdAt, i.updated_at AS updatedAt
         FROM purchase_invoices i
         JOIN suppliers s ON s.id = i.supplier_id
         LEFT JOIN evotor_stores e ON e.store_uuid = i.store_uuid
         LEFT JOIN stores st ON st.id = e.local_store_id
         WHERE i.id=?`,
      )
      .get(id) as Record<string, unknown> | undefined
    if (!inv) throw bad('Накладная не найдена', 404)
    const rawLines = db
      .prepare(
        `SELECT l.id, l.stock_item_id AS stockItemId, si.name AS itemName, si.unit,
                l.qty, l.unit_cost_kop AS unitCostKop, l.expires_at AS expiresAt,
                l.lot_code AS lotCode, l.batch_id AS batchId
         FROM purchase_invoice_lines l
         JOIN stock_items si ON si.id = l.stock_item_id
         WHERE l.invoice_id=? ORDER BY l.id`,
      )
      .all(id) as Array<Record<string, unknown>>
    const totalQty = rawLines.reduce((s, l) => s + Number(l.qty ?? 0), 0)
    const lines = rawLines.map((l) => {
      const qty = Number(l.qty ?? 0), unitCostKop = Number(l.unitCostKop ?? 0)
      return {
        id: Number(l.id), stockItemId: Number(l.stockItemId), itemName: String(l.itemName ?? ''), unit: String(l.unit ?? ''),
        qty, unitCostKop, expiresAt: (l.expiresAt as number | null) ?? null,
        lotCode: (l.lotCode as string | null) ?? null, batchId: (l.batchId as number | null) ?? null,
        lineTotalKop: Math.round(qty * unitCostKop),
      }
    })
    const totalKop = Number(inv.totalKop ?? 0), paidKop = Number(inv.paidKop ?? 0)
    return c.json({
      invoice: { ...inv, debtKop: Math.max(0, totalKop - paidKop), linesCount: lines.length, totalQty, canEditDraft: inv.status === 'draft' && Number(inv.acceptancesCount ?? 0) === 0 },
      lines,
    })
  })

  .post(
    '/purchases/invoices',
    zValidator(
      'json',
      z.object({
        supplierId: z.number().int().positive(),
        storeUuid: z.string().max(64).optional().nullable(),
        number: z.string().max(64).optional().nullable(),
        dueAt: z.number().int().optional().nullable(),
        notes: z.string().max(2000).optional().nullable(),
        invoiceDate: z.string().max(10).optional().nullable(),
        lines: z
          .array(
            z.object({
              stockItemId: z.number().int().positive(),
              qty: z.number().positive(),
              unitCostKop: z.number().finite().min(0),
              expiresAt: z.number().int().optional().nullable(),
              lotCode: z.string().max(64).optional().nullable(),
            }),
          )
          .min(1),
      }),
    ),
    (c) => {
      const p = c.req.valid('json')
      if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
      const storeUuid = normalizeStoreUuid(p.storeUuid)
      const t = now()
      const invoiceDate = normalizeInvoiceDate(p.invoiceDate, t)
      const total = p.lines.reduce((s, l) => s + Math.round(l.qty * l.unitCostKop), 0)
      const id = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO purchase_invoices(supplier_id, store_uuid, number, status, total_kop, paid_kop, due_at, notes, invoice_date, created_at, updated_at)
             VALUES(?,?,?,'draft',?,0,?,?,?,?,?)`,
          )
          .run(p.supplierId, storeUuid, p.number ?? null, total, p.dueAt ?? null, p.notes ?? null, invoiceDate, t, t)
        const invoiceId = Number(info.lastInsertRowid)
        const ins = db.prepare(
          `INSERT INTO purchase_invoice_lines(invoice_id, stock_item_id, qty, unit_cost_kop, expires_at, lot_code)
           VALUES(?,?,?,?,?,?)`,
        )
        for (const l of p.lines) {
          if (!db.prepare(`SELECT id FROM stock_items WHERE id=?`).get(l.stockItemId)) throw bad(`Позиция склада ${l.stockItemId} не найдена`, 404)
          ins.run(invoiceId, l.stockItemId, l.qty, l.unitCostKop, l.expiresAt ?? null, l.lotCode ?? null)
        }
        return invoiceId
      })()
      return c.json({ id }, 201)
    },
  )

  /** Save editable draft: header + lines atomically. Posted/partially accepted invoices are locked. */
  .put(
    '/purchases/invoices/:id/draft',
    zValidator(
      'json',
      z.object({
        invoiceDate: z.string().max(10).optional().nullable(),
        number: z.string().max(64).optional().nullable(),
        storeUuid: z.string().max(64).optional().nullable(),
        dueAt: z.number().int().optional().nullable(),
        notes: z.string().max(2000).optional().nullable(),
        lines: z.array(z.object({
          lineId: z.number().int().positive().optional(),
          stockItemId: z.number().int().positive(),
          qty: z.number().positive(),
          unitCostKop: z.number().finite().min(0),
          expiresAt: z.number().int().optional().nullable(),
          lotCode: z.string().max(64).optional().nullable(),
        })).max(500),
        expectedUpdatedAt: z.number().int().optional(),
      }),
    ),
    (c) => {
      const id = Number(c.req.param('id'))
      const p = c.req.valid('json')
      const inv = db.prepare(`SELECT id, status, supplier_id AS supplierId, store_uuid AS storeUuid, number, due_at AS dueAt,
        notes, total_kop AS totalKop, COALESCE(invoice_date, date(created_at / 1000, 'unixepoch', '+3 hours')) AS invoiceDate, created_at AS createdAt, updated_at AS updatedAt
        FROM purchase_invoices WHERE id=?`).get(id) as {
          id: number; status: string; supplierId: number; storeUuid: string | null; number: string | null;
          dueAt: number | null; notes: string | null; invoiceDate: string | null; totalKop: number; createdAt: number; updatedAt: number
        } | undefined
      if (!inv) throw bad('Накладная не найдена', 404)
      if (inv.status !== 'draft') throw bad('invoice_not_draft', 409)
      if (invoiceAcceptancesCount(id) > 0) throw bad('invoice_has_acceptances', 409)
      if (p.expectedUpdatedAt != null && Number(inv.updatedAt) !== Number(p.expectedUpdatedAt)) throw bad('stale_draft', 409)
      if (p.invoiceDate === null || (typeof p.invoiceDate === 'string' && !p.invoiceDate.trim())) throw bad('invoice_date_required', 400)
      const invoiceDate = p.invoiceDate === undefined ? normalizeInvoiceDate(inv.invoiceDate ?? undefined, inv.createdAt) : normalizeInvoiceDate(p.invoiceDate, inv.createdAt)
      const storeUuid = p.storeUuid === undefined ? inv.storeUuid : normalizeStoreUuid(p.storeUuid)
      if (storeUuid && !db.prepare('SELECT 1 FROM evotor_stores WHERE store_uuid=?').get(storeUuid)) throw bad('store_not_found', 404)
      const total = p.lines.reduce((s, l) => s + Math.round(l.qty * l.unitCostKop), 0)
      const t = now()
      db.transaction(() => {
        const existingLines = db.prepare('SELECT id, stock_item_id AS stockItemId, order_line_id AS orderLineId FROM purchase_invoice_lines WHERE invoice_id=?').all(id) as Array<{ id: number; stockItemId: number; orderLineId: number | null }>
        const byId = new Map(existingLines.map((l) => [l.id, l]))
        const orderLinkByStock = new Map<number, number | null>()
        const orderLinkCount = new Map<number, number>()
        for (const l of existingLines) if (l.orderLineId != null) {
          orderLinkCount.set(l.stockItemId, (orderLinkCount.get(l.stockItemId) ?? 0) + 1)
          if (!orderLinkByStock.has(l.stockItemId)) orderLinkByStock.set(l.stockItemId, l.orderLineId)
        }
        const resolved = p.lines.map((l) => {
          if (l.lineId != null && !byId.has(l.lineId)) throw bad('invoice_line_not_found', 400)
          const item = db.prepare('SELECT id, active FROM stock_items WHERE id=?').get(l.stockItemId) as { id: number; active: number } | undefined
          if (!item) throw bad(`Позиция склада ${l.stockItemId} не найдена`, 404)
          const prev = l.lineId != null ? byId.get(l.lineId) : undefined
          if (prev && prev.stockItemId !== l.stockItemId) throw bad('invoice_line_stock_mismatch', 400)
          const sameExisting = prev && prev.stockItemId === l.stockItemId
          if (!item.active && !sameExisting) throw bad(`Позиция склада ${l.stockItemId} деактивирована`, 400)
          const orderLineId = sameExisting ? prev?.orderLineId ?? null : ((orderLinkCount.get(l.stockItemId) ?? 0) === 1 ? orderLinkByStock.get(l.stockItemId) ?? null : null)
          return { ...l, orderLineId }
        })
        db.prepare(`UPDATE purchase_invoices SET invoice_date=?, number=?, store_uuid=?, due_at=?, notes=?, total_kop=?, updated_at=? WHERE id=?`)
          .run(invoiceDate, p.number === undefined ? inv.number : (p.number ?? null), storeUuid, p.dueAt === undefined ? inv.dueAt : (p.dueAt ?? null), p.notes === undefined ? inv.notes : (p.notes ?? null), total, t, id)
        db.prepare('DELETE FROM purchase_invoice_lines WHERE invoice_id=?').run(id)
        const ins = db.prepare(`INSERT INTO purchase_invoice_lines(invoice_id, stock_item_id, qty, unit_cost_kop, expires_at, lot_code, order_line_id) VALUES(?,?,?,?,?,?,?)`)
        for (const l of resolved) ins.run(id, l.stockItemId, l.qty, l.unitCostKop, l.expiresAt ?? null, l.lotCode ?? null, l.orderLineId)
      })()
      ;(c as unknown as { set: (k: string, v: unknown) => void }).set('audit', {
        entity: 'purchase_invoices', entityId: String(id), summary: 'Черновик накладной сохранён',
        before: { invoiceDate: inv.invoiceDate, totalKop: inv.totalKop, number: inv.number },
        after: { invoiceDate, totalKop: total, number: p.number === undefined ? inv.number : p.number },
      })
      return c.json({ ok: true, invoiceDate, totalKop: total, updatedAt: t })
    },
  )

  /** Post invoice: create batches + movements, status=posted. Draft does not move stock (audit). */
  .post('/purchases/invoices/:id/post', (c) => {
    const id = Number(c.req.param('id'))
    const inv = db
      .prepare(
        `SELECT id, status, supplier_id AS supplierId, store_uuid AS storeUuid, order_id AS orderId,
                COALESCE(invoice_date, date(created_at / 1000, 'unixepoch', '+3 hours')) AS invoiceDate
         FROM purchase_invoices WHERE id=?`,
      )
      .get(id) as
      | { id: number; status: string; supplierId: number; storeUuid: string | null; orderId: number | null; invoiceDate: string | null }
      | undefined
    if (!inv) throw bad('Накладная не найдена', 404)
    if (inv.status !== 'draft') throw bad('Провести можно только черновик', 400)
    const partial = db.prepare(`SELECT COUNT(*) AS n FROM purchase_acceptances WHERE invoice_id=?`).get(id) as { n: number } | undefined
    if (Number(partial?.n ?? 0) > 0) throw bad('Накладная уже принимается частично; используйте приёмки', 409)
    if (featureFlagEnabled(db, 'FEATURE_PERIOD_LOCKS')) assertPeriodOpen(db, inv.storeUuid, normalizeInvoiceDate(inv.invoiceDate))
    const lines = db
      .prepare(
        `SELECT id, stock_item_id AS stockItemId, qty, unit_cost_kop AS unitCostKop, expires_at AS expiresAt,
                lot_code AS lotCode, order_line_id AS orderLineId
         FROM purchase_invoice_lines WHERE invoice_id=?`,
      )
      .all(id) as {
        id: number
        stockItemId: number
        qty: number
        unitCostKop: number
        expiresAt: number | null
        lotCode: string | null
        orderLineId: number | null
      }[]
    if (!lines.length) throw bad('Нет строк накладной', 400)
    const t = now()
    // Колонки стоимости появились в миграции 081; на старой базе пишем как раньше.
    const movementCost = hasMovementCostColumns(db)
    db.transaction(() => {
      for (const l of lines) {
        const b = db
          .prepare(
            `INSERT INTO stock_batches(stock_item_id, store_uuid, lot_code, qty_in, qty_left, unit_cost_kop, expires_at, supplier_id, source_type, source_id, created_at)
             VALUES(?,?,?,?,?,?,?,?,'purchase',?,?)`,
          )
          .run(
            l.stockItemId,
            inv.storeUuid,
            l.lotCode,
            l.qty,
            l.qty,
            l.unitCostKop,
            l.expiresAt,
            inv.supplierId,
            id,
            t,
          )
        const batchId = Number(b.lastInsertRowid)
        db.prepare(`UPDATE purchase_invoice_lines SET batch_id=? WHERE id=?`).run(batchId, l.id)
        // P08: стоимость в самом движении — из цены строки накладной (cogs со знаком qty).
        if (movementCost) {
          db.prepare(
            `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, note, created_at, unit_cost_kop, cogs_kop)
             VALUES(?,?,?,?,'purchase_in','purchase_invoice',?,?,?,?,?)`,
          ).run(l.stockItemId, batchId, inv.storeUuid, l.qty, id, 'Приход по накладной', t, Math.round(l.unitCostKop), Math.round(l.unitCostKop * l.qty))
        } else {
          db.prepare(
            `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, note, created_at)
             VALUES(?,?,?,?,'purchase_in','purchase_invoice',?,?,?)`,
          ).run(l.stockItemId, batchId, inv.storeUuid, l.qty, id, 'Приход по накладной', t)
        }
        // F4: история цен — из неё живёт средневзвешенная себестоимость техкарт.
        db.prepare(
          `INSERT INTO stock_item_cost_history(stock_item_id, at, cost_kop, source, ref_id)
           VALUES(?,?,?,'invoice',?)`,
        ).run(l.stockItemId, t, l.unitCostKop, id)
      }
      db.prepare(`UPDATE purchase_invoices SET status='posted', posted_at=?, updated_at=? WHERE id=?`).run(t, t, id)
      // D-17: заказ считается принятым по ПРОВЕДЁННОЙ накладной, а не по её созданию.
      const orderLines = lines.filter((l) => l.orderLineId != null)
      const addReceived = db.prepare(`UPDATE purchase_order_lines SET received_qty = received_qty + ? WHERE id=?`)
      for (const l of orderLines) addReceived.run(l.qty, l.orderLineId)
      if (inv.orderId) {
        const rows = db
          .prepare(`SELECT qty, received_qty AS received FROM purchase_order_lines WHERE order_id=?`)
          .all(inv.orderId) as { qty: number; received: number }[]
        const allDone = rows.every((r) => r.received + 1e-9 >= r.qty)
        const any = rows.some((r) => r.received > 0)
        if (allDone) {
          db.prepare(`UPDATE purchase_orders SET status='closed', updated_at=? WHERE id=?`).run(t, inv.orderId)
        } else if (any) {
          db.prepare(`UPDATE purchase_orders SET status='partial', updated_at=? WHERE id=?`).run(t, inv.orderId)
        }
      }
    })()
    // P12: после приёмки стоимость могла измениться — только подсказка в лог, без авто-пересчёта
    // и без пуша в Эвотор (пересчёт запускается вручную: /cost/recalculate-product-costs).
    log.info('cost recalculation recommended', { reason: `invoice:${id}`, items: lines.length })
    return c.json({ ok: true, postedAt: t })
  })

  .delete('/purchases/invoices/:id', (c) => {
    const id = Number(c.req.param('id'))
    const inv = db.prepare(`SELECT status FROM purchase_invoices WHERE id=?`).get(id) as { status: string } | undefined
    if (!inv) throw bad('Накладная не найдена', 404)
    if (inv.status === 'posted') throw bad('Проведённую накладную нельзя удалить', 400)
    if (invoiceAcceptancesCount(id) > 0) throw bad('Нельзя удалить накладную с приёмками', 409)
    db.prepare(`DELETE FROM purchase_invoices WHERE id=?`).run(id)
    return c.json({ ok: true })
  })

  /* ───── Payments (must allocate to invoices — audit) ───── */
  .post(
    '/purchases/payments',
    zValidator(
      'json',
      z.object({
        supplierId: z.number().int().positive(),
        amountKop: z.number().int().positive(),
        paidAt: z.number().int().optional(),
        notes: z.string().max(2000).optional().nullable(),
        allocations: z
          .array(z.object({ invoiceId: z.number().int().positive(), amountKop: z.number().int().positive() }))
          .min(1),
      }),
    ),
    (c) => {
      const p = c.req.valid('json')
      const sumAlloc = p.allocations.reduce((s, a) => s + a.amountKop, 0)
      if (sumAlloc !== p.amountKop) throw bad('Сумма распределения должна равняться сумме оплаты', 400)
      if (!db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)) throw bad('Поставщик не найден', 404)
      const t = p.paidAt ?? now()
      // D-16: несколько аллокаций на одну накладную суммируются и не могут превысить её долг.
      const byInvoice = new Map<number, number>()
      for (const a of p.allocations) byInvoice.set(a.invoiceId, (byInvoice.get(a.invoiceId) ?? 0) + a.amountKop)
      for (const [invoiceId, sum] of byInvoice) {
        const inv = db
          .prepare(`SELECT id, status, supplier_id, total_kop, paid_kop FROM purchase_invoices WHERE id=?`)
          .get(invoiceId) as
          | { id: number; status: string; supplier_id: number; total_kop: number; paid_kop: number }
          | undefined
        if (!inv) throw bad(`Накладная ${invoiceId} не найдена`, 404)
        if (inv.supplier_id !== p.supplierId) throw bad('Накладная другого поставщика', 400)
        if (inv.status !== 'posted') throw bad('Оплата только по проведённым накладным', 400)
        const debt = inv.total_kop - inv.paid_kop
        if (sum > debt) throw bad(`Сумма больше долга по накладной ${invoiceId} (долг ${debt} коп.)`, 400)
      }
      const paymentId = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO purchase_payments(supplier_id, amount_kop, paid_at, notes, created_at) VALUES(?,?,?,?,?)`,
          )
          .run(p.supplierId, p.amountKop, t, p.notes ?? null, now())
        const pid = Number(info.lastInsertRowid)
        const ins = db.prepare(
          `INSERT INTO purchase_payment_alloc(payment_id, invoice_id, amount_kop) VALUES(?,?,?)`,
        )
        for (const a of p.allocations) {
          const inv = db
            .prepare(`SELECT id, status, supplier_id, total_kop, paid_kop FROM purchase_invoices WHERE id=?`)
            .get(a.invoiceId) as
            | { id: number; status: string; supplier_id: number; total_kop: number; paid_kop: number }
            | undefined
          if (!inv) throw bad(`Накладная ${a.invoiceId} не найдена`, 404)
          if (inv.supplier_id !== p.supplierId) throw bad('Накладная другого поставщика', 400)
          if (inv.status !== 'posted') throw bad('Оплата только по проведённым накладным', 400)
          ins.run(pid, a.invoiceId, a.amountKop)
          db.prepare(`UPDATE purchase_invoices SET paid_kop = paid_kop + ?, updated_at=? WHERE id=?`).run(
            a.amountKop,
            now(),
            a.invoiceId,
          )
        }
        return pid
      })()
      return c.json({ id: paymentId }, 201)
    },
  )

  .get('/purchases/debt', (c) => {
    const rows = db
      .prepare(
        `SELECT s.id AS supplierId, s.name AS supplierName,
                COALESCE(SUM(CASE WHEN i.status='posted' THEN i.total_kop - i.paid_kop ELSE 0 END),0) AS debtKop,
                COUNT(CASE WHEN i.status='posted' AND i.paid_kop < i.total_kop THEN 1 END) AS openInvoices
         FROM suppliers s
         LEFT JOIN purchase_invoices i ON i.supplier_id = s.id
         WHERE s.active=1
         GROUP BY s.id
         HAVING debtKop > 0
         ORDER BY debtKop DESC`,
      )
      .all()
    return c.json({ debts: rows })
  })

  /* ───── Inventory docs ───── */
  .get('/inventory', (c) => {
    const rows = db
      .prepare(
        `SELECT id, store_uuid AS storeUuid, kind, status, notes,
                created_at AS createdAt, updated_at AS updatedAt, posted_at AS postedAt
         FROM inventory_docs ORDER BY id DESC LIMIT 100`,
      )
      .all()
    return c.json({ docs: rows })
  })

  .post(
    '/inventory',
    zValidator(
      'json',
      z.object({
        storeUuid: z.string().max(64).optional().nullable(),
        kind: z.enum(['full', 'partial']),
        notes: z.string().max(2000).optional().nullable(),
        stockItemIds: z.array(z.number().int().positive()).optional(),
      }),
    ),
    (c) => {
      const p = c.req.valid('json')
      if (p.kind === 'partial' && !(p.stockItemIds && p.stockItemIds.length)) {
        throw bad('Для частичной инвентаризации выберите позиции', 400)
      }
      const storeUuid = normalizeStoreUuid(p.storeUuid)
      const t = now()
      const id = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO inventory_docs(store_uuid, kind, status, notes, created_at, updated_at)
             VALUES(?,?,'draft',?,?,?)`,
          )
          .run(storeUuid, p.kind, p.notes ?? null, t, t)
        const docId = Number(info.lastInsertRowid)
        let itemIds = p.stockItemIds
        if (p.kind === 'full') {
          itemIds = (
            db.prepare(`SELECT id FROM stock_items WHERE active=1`).all() as { id: number }[]
          ).map((r) => r.id)
        }
        const ins = db.prepare(
          `INSERT INTO inventory_lines(doc_id, stock_item_id, book_qty, fact_qty, unit_cost_kop) VALUES(?,?,?,?,0)`,
        )
        for (const sid of itemIds ?? []) {
          const book = expectedQty(sid, storeUuid)
          ins.run(docId, sid, book, null)
        }
        return docId
      })()
      return c.json({ id }, 201)
    },
  )

  .get('/inventory/:id', (c) => {
    const id = Number(c.req.param('id'))
    const doc = db
      .prepare(
        `SELECT id, store_uuid AS storeUuid, kind, status, notes,
                created_at AS createdAt, updated_at AS updatedAt, posted_at AS postedAt
         FROM inventory_docs WHERE id=?`,
      )
      .get(id) as Record<string, unknown> | undefined
    if (!doc) throw bad('Документ не найден', 404)
    const lines = db
      .prepare(
        `SELECT l.id, l.stock_item_id AS stockItemId, i.name AS itemName, i.unit,
                l.book_qty AS bookQty, l.fact_qty AS factQty, l.unit_cost_kop AS unitCostKop
         FROM inventory_lines l
         JOIN stock_items i ON i.id = l.stock_item_id
         WHERE l.doc_id=?
         ORDER BY i.name COLLATE NOCASE`,
      )
      .all(id)
    return c.json({ doc, lines })
  })

  .patch(
    '/inventory/:id/lines',
    zValidator(
      'json',
      z.object({
        lines: z.array(
          z.object({
            stockItemId: z.number().int().positive(),
            factQty: z.number().min(0),
          }),
        ),
      }),
    ),
    (c) => {
      const id = Number(c.req.param('id'))
      const doc = db.prepare(`SELECT status FROM inventory_docs WHERE id=?`).get(id) as { status: string } | undefined
      if (!doc) throw bad('Документ не найден', 404)
      if (doc.status === 'posted' || doc.status === 'cancelled') throw bad('Документ закрыт', 400)
      const p = c.req.valid('json')
      const upd = db.prepare(
        `UPDATE inventory_lines SET fact_qty=? WHERE doc_id=? AND stock_item_id=?`,
      )
      db.transaction(() => {
        for (const l of p.lines) upd.run(l.factQty, id, l.stockItemId)
        db.prepare(`UPDATE inventory_docs SET status='counting', updated_at=? WHERE id=?`).run(now(), id)
      })()
      return c.json({ ok: true })
    },
  )

  .post('/inventory/:id/post', (c) => {
    const id = Number(c.req.param('id'))
    const doc = db
      .prepare(`SELECT id, status, store_uuid AS storeUuid FROM inventory_docs WHERE id=?`)
      .get(id) as { id: number; status: string; storeUuid: string | null } | undefined
    if (!doc) throw bad('Документ не найден', 404)
    if (doc.status === 'posted') throw bad('Уже проведена', 400)
    if (doc.status === 'cancelled') throw bad('Документ отменён', 400)
    if (doc.status !== 'counting' && doc.status !== 'review') throw bad('Сначала внесите подсчёт', 400)
    if (featureFlagEnabled(db, 'FEATURE_PERIOD_LOCKS')) assertPeriodOpen(db, doc.storeUuid, localDayString())
    const lines = db
      .prepare(
        `SELECT stock_item_id AS stockItemId, book_qty AS bookQty, fact_qty AS factQty
         FROM inventory_lines WHERE doc_id=?`,
      )
      .all(id) as { stockItemId: number; bookQty: number | null; factQty: number | null }[]
    if (!lines.length) throw bad('В документе нет строк', 400)
    if (lines.some((l) => l.factQty == null)) throw bad('Заполните факт по всем строкам', 400)
    const t = now()
    // Колонки стоимости (миграция 081) могут отсутствовать на старой базе.
    const movementCost = hasMovementCostColumns(db)
    db.transaction(() => {
      // Захват статуса: защищает от двойного проведения (D-11).
      const claimed = db
        .prepare(
          `UPDATE inventory_docs SET status='posted', posted_at=?, updated_at=? WHERE id=? AND status IN ('counting','review')`,
        )
        .run(t, t, id)
      if (claimed.changes === 0) throw bad('Документ уже проведён или закрыт', 409)
      const setBook = db.prepare(`UPDATE inventory_lines SET book_qty=? WHERE doc_id=? AND stock_item_id=?`)
      for (const l of lines) {
        // D-12: книга считается на момент проведения, а не на момент создания документа.
        const book = expectedQty(l.stockItemId, doc.storeUuid)
        setBook.run(book, id, l.stockItemId)
        const fact = l.factQty ?? 0
        const delta = fact - book
        if (Math.abs(delta) < 1e-6) continue
        if (delta > 0) {
          // Излишек: партия + движение, привязанное к ней (Q-09).
          // P09: цена излишка = учётная цена позиции (тот же расчёт, что в себестоимости).
          // Раньше писали 0, из-за чего излишек обнулял оценку остатка. Нет цены — 0 + предупреждение.
          const costKop = itemCostKop(db, l.stockItemId, { at: t }).costKop
          const unitCost = costKop != null && Number.isFinite(costKop) && costKop > 0 ? Math.round(costKop) : 0
          if (!unitCost) {
            log.warn('inventory surplus without known cost', {
              doc: id,
              item: l.stockItemId,
              qty: delta,
            })
          }
          const b = db
            .prepare(
              `INSERT INTO stock_batches(stock_item_id, store_uuid, lot_code, qty_in, qty_left, unit_cost_kop, expires_at, source_type, source_id, created_at)
               VALUES(?,?,NULL,?,?,?,NULL,'inventory',?,?)`,
            )
            .run(l.stockItemId, doc.storeUuid, delta, delta, unitCost, id, t)
          const batchId = Number(b.lastInsertRowid)
          if (movementCost) {
            db.prepare(
              `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, note, created_at, unit_cost_kop, cogs_kop)
               VALUES(?,?,?,?,'inventory_adj','inventory',?,?,?,?,?)`,
            ).run(l.stockItemId, batchId, doc.storeUuid, delta, id, 'Инвентаризация', t, unitCost || null, unitCost ? Math.round(unitCost * delta) : null)
          } else {
            db.prepare(
              `INSERT INTO stock_movements(stock_item_id, batch_id, store_uuid, qty, kind, doc_type, doc_id, note, created_at)
               VALUES(?,?,?,?,'inventory_adj','inventory',?,?,?)`,
            ).run(l.stockItemId, batchId, doc.storeUuid, delta, id, 'Инвентаризация', t)
          }
          continue
        }
        consumeFefo(db, {
          stockItemId: l.stockItemId,
          need: -delta,
          storeUuid: doc.storeUuid,
          kind: 'inventory_adj',
          docType: 'inventory',
          docId: id,
          note: 'Инвентаризация',
          noBatchNote: 'Инвентаризация (без партии)',
          now: t,
        })
        // Adjust FEFO batches roughly: if positive, create adjustment batch; if negative, consume

      }
    })()
    return c.json({ ok: true, postedAt: t })
  })
