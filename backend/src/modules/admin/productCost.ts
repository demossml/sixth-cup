import type Database from 'better-sqlite3'
import { productTechCardCostKop } from './costTechCards'
import { itemCostKop } from './itemCost'

export type ProductCostSource = 'tech_card' | 'invoice' | 'manual' | 'missing'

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

function exactNamedStockItem(db: Database.Database, productId: number): { id: number; qty: number } | null {
  const name = productName(db, productId)
  if (!name) return null
  try {
    const rows = db
      .prepare(`SELECT id FROM stock_items WHERE active=1 AND lower(trim(name))=lower(trim(?)) LIMIT 2`)
      .all(name) as { id: number }[]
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

  const card = productTechCardCostKop(input.productId, at)
  if (card) {
    return {
      unitCostKop: card.unitCostKop,
      source: 'tech_card',
      details: { cardId: card.cardId, versionId: card.versionId },
    }
  }

  const link = linkedStockItem(db, input.productId, storeUuid) ?? exactNamedStockItem(db, input.productId)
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
  db.prepare(
    `INSERT INTO product_cost_overrides(product_id, store_uuid, cost_kop, reason, updated_by, updated_at)
     VALUES(?,?,?,?,?,?)
     ON CONFLICT(product_id, store_uuid) DO UPDATE SET
       cost_kop=excluded.cost_kop, reason=excluded.reason, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
  ).run(input.productId, storeUuid, costKop, input.reason?.trim() || null, input.by, now)
  return resolveProductUnitCost(db, { productId: input.productId, storeUuid, at: now })
}

export function deleteProductManualCost(
  db: Database.Database,
  input: { productId: number; storeUuid?: string },
): boolean {
  const res = db
    .prepare(`DELETE FROM product_cost_overrides WHERE product_id=? AND store_uuid=?`)
    .run(input.productId, input.storeUuid ?? '')
  return res.changes > 0
}
