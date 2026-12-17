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
    return row ?? null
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

  const card = productTechCardCostKop(input.productId, at, storeUuid)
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
