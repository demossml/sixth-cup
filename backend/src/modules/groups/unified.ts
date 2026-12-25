/**
 * Internal bridge between menu categories and Evotor product groups.
 *
 * Public contracts remain Evotor Product / ProductUuid:
 *   group: true  - group
 *   group: false - product
 *   parentUuid   - parent group uuid for a store
 *
 * The database has two legacy projections that must stay in sync:
 *   categories(id, name, parent_id, available)  <->  products(is_group=1, parent_product_id)
 * `categories.group_product_id` maps one projection to the other.
 */
import { db } from '../../db'

let initializedFor: object | null = null

function normalize(value: unknown): string {
  return String(value ?? '').trim().normalize('NFC').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е')
}

function tableExists(name: string): boolean {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name))
  } catch { return false }
}

function columnExists(table: string, column: string): boolean {
  try {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)
  } catch { return false }
}

export function ensureUnifiedGroups(): void {
  if (initializedFor === db) return
  if (!tableExists('products') || !tableExists('categories')) return
  initializedFor = db
  try {
    if (!columnExists('categories', 'group_product_id')) {
      db.exec('ALTER TABLE categories ADD COLUMN group_product_id INTEGER REFERENCES products(id)')
    }
    const t = Date.now()
    const cats = () => db.prepare(
      `SELECT id, name, parent_id AS parentId, available, sort_order AS sortOrder, group_product_id AS groupProductId
       FROM categories ORDER BY sort_order, id`,
    ).all() as Array<{ id: number; name: string; parentId: number | null; available: number; sortOrder: number; groupProductId: number | null }>
    const groups = () => db.prepare(
      `SELECT id, name, parent_product_id AS parentId, COALESCE(available,1) AS available, sort_order AS sortOrder
       FROM products WHERE COALESCE(is_group,0)=1`,
    ).all() as Array<{ id: number; name: string; parentId: number | null; available: number; sortOrder: number }>

    db.transaction(() => {
      // 1. Each category gets one group product row.
      const catList = cats()
      for (const c of catList) {
        let groupId = c.groupProductId != null && groups().some((g) => g.id === c.groupProductId) ? Number(c.groupProductId) : null
        if (groupId == null) {
          const same = groups().find((g) => normalize(g.name) === normalize(c.name))
          if (same) {
            groupId = same.id
          } else {
            const parentGroupId = c.parentId != null
              ? (cats().find((x) => x.id === c.parentId)?.groupProductId ?? null)
              : null
            const info = db.prepare(
              `INSERT INTO products(name, price, icon, available, is_group, parent_product_id, sort_order, catalog_source, created_at, updated_at)
               VALUES(?, 0, 'Coffee', 1, 1, ?, ?, 'SIXTH_CUP', ?, ?)`,
            ).run(c.name, parentGroupId, c.sortOrder ?? 0, t, t)
            groupId = Number(info.lastInsertRowid)
          }
          db.prepare('UPDATE categories SET group_product_id=? WHERE id=?').run(groupId, c.id)
        }
        // products.available is the active/deleted flag for groups; showInClient lives in categories.available.
        const parentCat = c.parentId != null ? cats().find((x) => x.id === c.parentId) : undefined
        const parentGroupId = parentCat?.groupProductId ?? null
        db.prepare(`UPDATE products SET name=?, parent_product_id=?, updated_at=? WHERE id=? AND is_group=1`)
          .run(c.name, parentGroupId, t, groupId)
      }

      // 2. Each existing product group without a category gets a category row.
      for (let pass = 0; pass < 4; pass++) {
        let changed = false
        for (const g of groups()) {
          const mapped = cats().some((c) => Number(c.groupProductId) === g.id)
          if (mapped) continue
          const free = cats().find((c) => c.groupProductId == null && normalize(c.name) === normalize(g.name))
          if (free) {
            db.prepare('UPDATE categories SET group_product_id=? WHERE id=?').run(g.id, free.id)
            changed = true
            continue
          }
          const parentCatId = g.parentId != null
            ? (cats().find((c) => Number(c.groupProductId) === g.parentId)?.id ?? null)
            : null
          const info = db.prepare(
            `INSERT INTO categories(name, sort_order, available, parent_id, created_at, updated_at, group_product_id)
             VALUES(?, ?, 1, ?, ?, ?, ?)`,
          ).run(g.name, g.sortOrder ?? 0, parentCatId, t, t, g.id)
          if (Number(info.changes) > 0) changed = true
        }
        if (!changed) break
      }
    })()
  } catch {
    initializedFor = null
  }
}

export function groupCategoryId(groupProductId: number): number | null {
  ensureUnifiedGroups()
  const row = db.prepare('SELECT id FROM categories WHERE group_product_id=? LIMIT 1').get(groupProductId) as { id: number } | undefined
  return row ? Number(row.id) : null
}

export function categoryGroupProductId(categoryId: number): number | null {
  ensureUnifiedGroups()
  const row = db.prepare('SELECT group_product_id AS groupProductId FROM categories WHERE id=?').get(categoryId) as { groupProductId: number | null } | undefined
  return row?.groupProductId != null ? Number(row.groupProductId) : null
}

/** Create a group in both legacy projections; returns the product group id. */
export function createUnifiedGroup(input: { name: string; parentProductId?: number | null; available?: boolean; sortOrder?: number }): number {
  ensureUnifiedGroups()
  const name = input.name.trim()
  const parentProductId = input.parentProductId ?? null
  const available = input.available === false ? 0 : 1
  const sortOrder = input.sortOrder ?? 0
  const t = Date.now()
  let groupId = 0
  db.transaction(() => {
    const parentCategoryId = parentProductId != null ? groupCategoryId(parentProductId) : null
    const info = db.prepare(
      `INSERT INTO products(name, price, icon, available, is_group, parent_product_id, sort_order, catalog_source, created_at, updated_at)
       VALUES(?, 0, 'Coffee', 1, 1, ?, ?, 'SIXTH_CUP', ?, ?)`,
    ).run(name, parentProductId, sortOrder, t, t)
    groupId = Number(info.lastInsertRowid)
    const cat = db.prepare(
      `INSERT INTO categories(name, sort_order, available, parent_id, created_at, updated_at, group_product_id)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    ).run(name, sortOrder, available, parentCategoryId, t, t, groupId)
    db.prepare('UPDATE categories SET group_product_id=? WHERE id=?').run(groupId, Number(cat.lastInsertRowid))
  })()
  return groupId
}

/** Keep the group product row aligned after a category insert/update. */
export function syncCategoryToGroup(categoryId: number): number | null {
  ensureUnifiedGroups()
  const c = db.prepare(
    `SELECT id, name, parent_id AS parentId, available, sort_order AS sortOrder, group_product_id AS groupProductId
     FROM categories WHERE id=?`,
  ).get(categoryId) as { id: number; name: string; parentId: number | null; available: number; sortOrder: number; groupProductId: number | null } | undefined
  if (!c) return null
  let groupId = c.groupProductId != null ? Number(c.groupProductId) : null
  if (groupId == null || !db.prepare('SELECT 1 FROM products WHERE id=? AND is_group=1').get(groupId)) {
    groupId = createUnifiedGroup({ name: c.name, available: c.available === 1, sortOrder: c.sortOrder })
    db.prepare('UPDATE categories SET group_product_id=? WHERE id=?').run(groupId, categoryId)
    return groupId
  }
  const parentGroupId = c.parentId != null ? categoryGroupProductId(c.parentId) : null
  const t = Date.now()
  db.prepare(`UPDATE products SET name=?, parent_product_id=?, sort_order=?, updated_at=? WHERE id=? AND is_group=1`)
    .run(c.name, parentGroupId, c.sortOrder ?? 0, t, groupId)
  return groupId
}

/** Keep the category projection aligned after a product group create/update. */
export function syncGroupToCategory(groupProductId: number): number | null {
  ensureUnifiedGroups()
  const g = db.prepare(
    `SELECT id, name, parent_product_id AS parentId, COALESCE(available,1) AS available, sort_order AS sortOrder
     FROM products WHERE id=? AND is_group=1`,
  ).get(groupProductId) as { id: number; name: string; parentId: number | null; available: number; sortOrder: number } | undefined
  if (!g) return null
  const existing = db.prepare('SELECT id FROM categories WHERE group_product_id=? LIMIT 1').get(groupProductId) as { id: number } | undefined
  const parentCatId = g.parentId != null ? groupCategoryId(g.parentId) : null
  const t = Date.now()
  if (existing) {
    db.prepare('UPDATE categories SET name=?, parent_id=?, sort_order=?, updated_at=? WHERE id=?')
      .run(g.name, parentCatId, g.sortOrder ?? 0, t, existing.id)
    return Number(existing.id)
  }
  const info = db.prepare(
    `INSERT INTO categories(name, sort_order, available, parent_id, created_at, updated_at, group_product_id)
     VALUES(?, ?, ?, ?, ?, ?, ?)`,
  ).run(g.name, g.sortOrder ?? 0, g.available ? 1 : 0, parentCatId, t, t, groupProductId)
  return Number(info.lastInsertRowid)
}

/** Import product-groups pulled from Evotor into the same Product/ProductUuid projection. */
export function importEvotorGroups(storeUuid: string, remoteGroups: Array<Record<string, unknown>>): void {
  ensureUnifiedGroups()
  if (!remoteGroups.length) return
  const remoteId = (g: Record<string, unknown>) => {
    const v = g.id ?? g.uuid ?? g.productUuid
    return typeof v === 'string' && v.trim() ? v.trim() : null
  }
  const rows = remoteGroups.map((g) => ({
    evotorId: remoteId(g),
    name: String(g.name ?? '').trim(),
    parentEvotorId: typeof g.parent_id === 'string' ? g.parent_id : (typeof g.parentId === 'string' ? g.parentId : null),
  })).filter((g) => g.evotorId && g.name)
  if (!rows.length) return
  const t = Date.now()
  const mapped = new Map<string, number>()
  db.transaction(() => {
    for (const row of rows) {
      const evotorId = row.evotorId
      if (!evotorId) continue
      const linked = db.prepare(
        `SELECT product_id AS productId FROM product_store_links WHERE store_uuid=? AND evotor_uuid=? LIMIT 1`,
      ).get(storeUuid, evotorId) as { productId: number } | undefined
      let groupId: number | null = linked?.productId != null ? Number(linked.productId) : null
      if (groupId == null) {
        const local = db.prepare('SELECT id, name FROM products WHERE COALESCE(is_group,0)=1').all() as Array<{ id: number; name: string }>
        groupId = local.find((g) => normalize(g.name) === normalize(row.name))?.id ?? null
      }
      if (groupId == null) groupId = createUnifiedGroup({ name: row.name, available: true })
      db.prepare(
        `INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid, last_pulled_at, last_error)
         VALUES(?, ?, ?, ?, NULL)
         ON CONFLICT(product_id, store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid, last_pulled_at=excluded.last_pulled_at, last_error=NULL`,
      ).run(groupId, storeUuid, evotorId, t)
      mapped.set(evotorId, groupId)
    }
    for (const row of rows) {
      const evotorId = row.evotorId
      if (!evotorId) continue
      const groupId = mapped.get(evotorId)
      if (!groupId) continue
      const parentGroupId = row.parentEvotorId ? (mapped.get(row.parentEvotorId) ?? null) : null
      db.prepare('UPDATE products SET parent_product_id=?, is_group=1, available=1, updated_at=? WHERE id=?')
        .run(parentGroupId, t, groupId)
      syncGroupToCategory(groupId)
    }
  })()
}

/** Effective Evotor parent for a product: explicit parent or its menu category group. */
export function effectiveParentGroupId(product: { id: number; parent_product_id?: number | null; category_id?: number | null }): number | null {
  if (product.parent_product_id != null) return Number(product.parent_product_id)
  if (product.category_id != null) return categoryGroupProductId(Number(product.category_id))
  return null
}
