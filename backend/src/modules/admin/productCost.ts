import type Database from 'better-sqlite3'
import { productTechCardCostKop } from './costTechCards'
import { itemCostKop } from './itemCost'

export type ProductCostSource = 'tech_card' | 'invoice' | 'manual' | 'missing' | 'mixed'

export type ResolvedProductCost = {
  unitCostKop: number | null
  source: ProductCostSource
  details?: Record<string, unknown>
}

export type ResolveProductCostInput = {
  productId: number
  storeUuid?: string
  at?: number
}

export type ProductCostMode = 'auto' | 'tech_card' | 'purchase'
export type ProductCostSettings = {
  costMode: ProductCostMode
  stockItemId: number | null
  stockItemName: string | null
  normQty: number | null
  resolved: ResolvedProductCost
}

export function getProductCostMode(db: Database.Database, productId: number): ProductCostMode {
  try {
    const row = db.prepare(`SELECT cost_mode AS mode FROM product_cost_settings WHERE product_id=?`).get(productId) as { mode?: string } | undefined
    if (row?.mode === 'purchase' || row?.mode === 'tech_card' || row?.mode === 'auto') return row.mode
  } catch { /* old/minimal DB: legacy resolver */ }
  return 'auto'
}

export function getProductCostSettings(
  db: Database.Database,
  input: { productId: number; storeUuid?: string; at?: number },
): ProductCostSettings {
  const storeUuid = input.storeUuid ?? ''
  const mode = getProductCostMode(db, input.productId)
  const link = linkedStockItem(db, input.productId, storeUuid)
  const norm = link
    ? link.qty
    : (() => {
        try {
          const row = db.prepare(`SELECT qty FROM product_stock_norms WHERE product_id=? ORDER BY id LIMIT 1`).get(input.productId) as { qty: number } | undefined
          return row ? Number(row.qty) : null
        } catch { return null }
      })()
  const item = link
    ? (db.prepare(`SELECT id, name FROM stock_items WHERE id=?`).get(link.id) as { id: number; name: string } | undefined)
    : undefined
  return {
    costMode: mode,
    stockItemId: link?.id ?? item?.id ?? null,
    stockItemName: item?.name ?? null,
    normQty: norm,
    resolved: resolveProductUnitCost(db, { productId: input.productId, storeUuid, at: input.at }),
  }
}

export function saveProductCostSettings(
  db: Database.Database,
  input: { productId: number; costMode: ProductCostMode; stockItemId?: number | null; normQty?: number | null; storeUuid?: string; by?: string },
): ProductCostSettings {
  const product = db.prepare(`SELECT id, name FROM products WHERE id=?`).get(input.productId) as { id: number; name: string } | undefined
  if (!product) throw new Error('product_not_found')
  if (!['auto', 'tech_card', 'purchase'].includes(input.costMode)) throw new Error('invalid_cost_mode')
  const storeUuid = input.storeUuid ?? ''
  const now = Date.now()
  const previousMode = getProductCostMode(db, input.productId)
  db.transaction(() => {
    db.prepare(
      `INSERT INTO product_cost_settings(product_id, cost_mode, updated_at) VALUES(?,?,?)
       ON CONFLICT(product_id) DO UPDATE SET cost_mode=excluded.cost_mode, updated_at=excluded.updated_at`,
    ).run(input.productId, input.costMode, now)
    if (input.costMode !== 'purchase') {
      if (previousMode === 'purchase') {
        db.prepare(
          `DELETE FROM product_stock_norms
            WHERE product_id=? AND source='manual'
              AND stock_item_id=(SELECT stock_item_id FROM products WHERE id=?)`,
        ).run(input.productId, input.productId)
        db.prepare(
          `DELETE FROM product_recipe_modes WHERE product_id=? AND mode='direct' AND source='manual'`,
        ).run(input.productId)
      }
      return
    }
    const existing = linkedStockItem(db, input.productId, storeUuid)
    const stockItemId = Number(input.stockItemId ?? existing?.id ?? 0)
    if (!Number.isInteger(stockItemId) || stockItemId <= 0) throw new Error('stock_item_required')
    const item = db.prepare(`SELECT id, active, unit FROM stock_items WHERE id=?`).get(stockItemId) as { id: number; active: number; unit: string } | undefined
    if (!item || Number(item.active) !== 1) throw new Error('stock_item_not_found')
    const qty = Number(input.normQty ?? existing?.qty ?? 1)
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('invalid_norm_qty')
    db.prepare(
      `DELETE FROM product_cost_stock_links WHERE product_id=? AND (store_uuid=? OR store_uuid='')`,
    ).run(input.productId, storeUuid)
    db.prepare(
      `INSERT INTO product_cost_stock_links(product_id, stock_item_id, store_uuid, qty, source, updated_at)
       VALUES(?,?,?,?, 'manual', ?)
       ON CONFLICT(product_id, stock_item_id, store_uuid) DO UPDATE SET qty=excluded.qty, source='manual', updated_at=excluded.updated_at`,
    ).run(input.productId, stockItemId, storeUuid, qty, now)
    db.prepare(`UPDATE products SET stock_item_id=?, updated_at=? WHERE id=?`).run(stockItemId, now, input.productId)
    db.prepare(`DELETE FROM product_stock_norms WHERE product_id=?`).run(input.productId)
    db.prepare(`INSERT INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'manual')`).run(input.productId, stockItemId, qty)
    db.prepare(
      `INSERT INTO product_recipe_modes(product_id, mode, source, card_id, updated_at) VALUES(?, 'direct', 'manual', NULL, ?)
       ON CONFLICT(product_id) DO UPDATE SET mode='direct', source='manual', card_id=NULL, updated_at=excluded.updated_at`,
    ).run(input.productId, now)
  })()
  return getProductCostSettings(db, { productId: input.productId, storeUuid, at: now })
}

function productName(db: Database.Database, productId: number): string | null {
  const row = db.prepare(`SELECT name FROM products WHERE id=?`).get(productId) as { name: string } | undefined
  return row?.name ?? null
}

function linkedStockItem(db: Database.Database, productId: number, storeUuid: string): { id: number; qty: number } | null {
  try {
    const row = db
      .prepare(
        `SELECT l.stock_item_id AS id, l.qty
           FROM product_cost_stock_links l
           JOIN stock_items si ON si.id=l.stock_item_id AND si.active=1
          WHERE l.product_id=? AND (l.store_uuid=? OR l.store_uuid='')
          ORDER BY CASE WHEN l.store_uuid=? THEN 0 ELSE 1 END, l.id
          LIMIT 1`,
      )
      .get(productId, storeUuid, storeUuid) as { id: number; qty: number } | undefined
    if (row) return row
    const direct = db
      .prepare(
        `SELECT p.stock_item_id AS id, COALESCE((SELECT qty FROM product_stock_norms n WHERE n.product_id=p.id AND n.stock_item_id=p.stock_item_id), 1) AS qty
           FROM products p
           JOIN product_cost_settings pcs ON pcs.product_id=p.id AND pcs.cost_mode='purchase'
           JOIN stock_items si ON si.id=p.stock_item_id AND si.active=1
          WHERE p.id=? AND p.stock_item_id IS NOT NULL LIMIT 1`,
      )
      .get(productId) as { id: number; qty: number } | undefined
    return direct ?? null
  } catch {
    return null
  }
}

function exactNamedStockItem(
  db: Database.Database,
  productId: number,
  storeUuid: string,
  at: number,
): { id: number; qty: number } | null {
  const name = productName(db, productId)
  if (!name) return null
  try {
    const storeCond = storeUuid ? `AND (i.store_uuid=? OR i.store_uuid IS NULL OR i.store_uuid='')` : ''
    const args: unknown[] = [name, at]
    if (storeUuid) args.push(storeUuid)
    const rows = db
      .prepare(
        `SELECT si.id FROM stock_items si
          WHERE si.active=1 AND lower(trim(si.name))=lower(trim(?))
            AND EXISTS (
              SELECT 1 FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id=l.invoice_id
               WHERE l.stock_item_id=si.id AND i.status='posted' AND i.posted_at<=? ${storeCond}
            )
          LIMIT 2`,
      )
      .all(...args) as { id: number }[]
    if (rows.length !== 1) return null
    return { id: rows[0].id, qty: 1 }
  } catch {
    return null
  }
}

function manualProductOverride(db: Database.Database, productId: number, storeUuid: string): number | null {
  try {
    const row = db
      .prepare(
        `SELECT cost_kop AS costKop
           FROM product_cost_overrides
          WHERE product_id=? AND (store_uuid=? OR store_uuid='')
          ORDER BY CASE WHEN store_uuid=? THEN 0 ELSE 1 END, updated_at DESC
          LIMIT 1`,
      )
      .get(productId, storeUuid, storeUuid) as { costKop: number } | undefined
    return row == null ? null : Number(row.costKop)
  } catch {
    return null
  }
}

/**
 * Единый resolver себестоимости товара.
 * Приоритет: техкарта -> накладные (через складскую позицию) -> ручная цена -> missing.
 */
export function resolveProductUnitCost(
  db: Database.Database,
  input: ResolveProductCostInput,
): ResolvedProductCost {
  const at = Number(input.at ?? Date.now())
  const storeUuid = input.storeUuid ?? ''

  const mode = getProductCostMode(db, input.productId)
  if (mode === 'purchase') {
    const link = linkedStockItem(db, input.productId, storeUuid)
    if (link) {
      const cost = itemCostKop(db, link.id, { at, storeUuid })
      if (cost.costKop != null) {
        return {
          unitCostKop: Math.round(cost.costKop * link.qty),
          source: cost.source === 'manual' ? 'manual' : 'invoice',
          details: { stockItemId: link.id, qty: link.qty, priceSource: cost.source, costMode: mode },
        }
      }
    }
    const manualBuy = manualProductOverride(db, input.productId, storeUuid)
    if (manualBuy != null) return { unitCostKop: manualBuy, source: 'manual', details: { storeUuid, costMode: mode } }
    return { unitCostKop: null, source: 'missing', details: { costMode: mode, reason: 'purchase_cost_missing' } }
  }
  const card = productTechCardCostKop(input.productId, at, storeUuid)
  if (mode === 'tech_card') {
    if (!card) return { unitCostKop: null, source: 'missing', details: { costMode: mode, reason: 'tech_card_missing' } }
    if (card.unitCostKop == null || card.incomplete) {
      return { unitCostKop: null, source: 'missing', details: { cardId: card.cardId, versionId: card.versionId, reason: 'tech_card_incomplete', costMode: mode } }
    }
    return {
      unitCostKop: card.unitCostKop,
      source: 'tech_card',
      details: { cardId: card.cardId, versionId: card.versionId, costMode: mode },
    }
  }
  if (card) {
    if (card.unitCostKop == null || card.incomplete) {
      return { unitCostKop: null, source: 'missing', details: { cardId: card.cardId, versionId: card.versionId, reason: 'tech_card_incomplete' } }
    }
    return {
      unitCostKop: card.unitCostKop,
      source: 'tech_card',
      details: { cardId: card.cardId, versionId: card.versionId },
    }
  }

  const link = linkedStockItem(db, input.productId, storeUuid) ?? exactNamedStockItem(db, input.productId, storeUuid, at)
  if (link) {
    const cost = itemCostKop(db, link.id, { at, storeUuid })
    if (cost.costKop != null) {
      return {
        unitCostKop: Math.round(cost.costKop * link.qty),
        source: cost.source === 'manual' ? 'manual' : 'invoice',
        details: { stockItemId: link.id, qty: link.qty, priceSource: cost.source },
      }
    }
  }

  const manual = manualProductOverride(db, input.productId, storeUuid)
  if (manual != null) return { unitCostKop: manual, source: 'manual', details: { storeUuid } }

  return { unitCostKop: null, source: 'missing' }
}

export function saveProductManualCost(
  db: Database.Database,
  input: { productId: number; costKop: number; storeUuid?: string; reason?: string | null; by: string },
): ResolvedProductCost {
  const product = db.prepare(`SELECT id FROM products WHERE id=?`).get(input.productId) as { id: number } | undefined
  if (!product) throw new Error('product_not_found')
  const costKop = Math.round(Number(input.costKop))
  if (!Number.isFinite(costKop) || costKop < 0) throw new Error('invalid_cost')
  const storeUuid = input.storeUuid ?? ''
  const now = Date.now()
  const oldRow = db.prepare(`SELECT cost_kop AS costKop FROM product_cost_overrides WHERE product_id=? AND store_uuid=?`).get(input.productId, storeUuid) as { costKop: number } | undefined
  db.transaction(() => {
    db.prepare(
      `INSERT INTO product_cost_overrides(product_id, store_uuid, cost_kop, reason, updated_by, updated_at)
       VALUES(?,?,?,?,?,?)
       ON CONFLICT(product_id, store_uuid) DO UPDATE SET
         cost_kop=excluded.cost_kop, reason=excluded.reason, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
    ).run(input.productId, storeUuid, costKop, input.reason?.trim() || null, input.by, now)
    db.prepare(`UPDATE products SET cost_price_kopecks=?, updated_at=? WHERE id=?`).run(costKop, now, input.productId)
    db.prepare(`INSERT INTO product_cost_audit(product_id, store_uuid, action, old_cost_kop, new_cost_kop, reason, actor, created_at) VALUES(?,?,?,?,?,?,?,?)`).run(
      input.productId, storeUuid, 'set', oldRow?.costKop ?? null, costKop, input.reason?.trim() || null, input.by, now,
    )
  })()
  return resolveProductUnitCost(db, { productId: input.productId, storeUuid, at: now })
}

export function deleteProductManualCost(
  db: Database.Database,
  input: { productId: number; storeUuid?: string; by?: string },
): boolean {
  const storeUuid = input.storeUuid ?? ''
  const oldRow = db.prepare(`SELECT cost_kop AS costKop FROM product_cost_overrides WHERE product_id=? AND store_uuid=?`).get(input.productId, storeUuid) as { costKop: number } | undefined
  const res = db.prepare(`DELETE FROM product_cost_overrides WHERE product_id=? AND store_uuid=?`).run(input.productId, storeUuid)
  if (res.changes > 0) {
    const now = Date.now()
    db.prepare(`INSERT INTO product_cost_audit(product_id, store_uuid, action, old_cost_kop, new_cost_kop, reason, actor, created_at) VALUES(?,?,?,?,?,?,?,?)`).run(
      input.productId, storeUuid, 'delete', oldRow?.costKop ?? null, null, null, input.by ?? 'admin', now,
    )
  }
  return res.changes > 0
}
