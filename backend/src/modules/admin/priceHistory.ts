import type Database from 'better-sqlite3'
import { enqueueProductSync } from './enqueue'

export type PriceChangeInput = { productId: number; oldPrice: number | null; newPrice: number; entityType?: 'product' | 'volume_price'; entityId?: number }

export function createPriceBatch(db: Database.Database, input: { source: string; reason?: string | null; actor?: string | null; rolledBackFrom?: number | null }): number {
  const info = db.prepare(`INSERT INTO price_change_batches(source,reason,actor,status,rolled_back_from_batch_id,created_at) VALUES(?,?,?,'applied',?,?)`)
    .run(input.source, input.reason ?? null, input.actor ?? 'admin', input.rolledBackFrom ?? null, Date.now())
  return Number(info.lastInsertRowid)
}

export function recordPriceChanges(db: Database.Database, batchId: number, changes: PriceChangeInput[]): void {
  const ins = db.prepare(`INSERT INTO price_changes(batch_id,entity_type,product_id,entity_id,old_price,new_price,created_at) VALUES(?,?,?,?,?,?,?)`)
  const t = Date.now()
  for (const c of changes) ins.run(batchId, c.entityType ?? 'product', c.productId, c.entityId ?? c.productId, c.oldPrice, c.newPrice, t)
}

export function listPriceHistory(db: Database.Database, productId: number, limit = 100) {
  const n = Math.min(500, Math.max(1, Math.trunc(limit) || 100))
  return db.prepare(`SELECT c.id, c.batch_id AS batchId, c.entity_type AS entityType, c.product_id AS productId, c.entity_id AS entityId,
    c.old_price AS oldPrice, c.new_price AS newPrice, c.created_at AS createdAt, b.source, b.reason, b.actor, b.status
    FROM price_changes c JOIN price_change_batches b ON b.id=c.batch_id WHERE c.product_id=? ORDER BY c.id DESC LIMIT ?`).all(productId, n)
}

export function getPriceBatch(db: Database.Database, batchId: number) {
  const batch = db.prepare(`SELECT id, source, reason, actor, status, rolled_back_from_batch_id AS rolledBackFrom, created_at AS createdAt FROM price_change_batches WHERE id=?`).get(batchId) as Record<string, unknown> | undefined
  if (!batch) return null
  const changes = db.prepare(`SELECT id, entity_type AS entityType, product_id AS productId, entity_id AS entityId, old_price AS oldPrice, new_price AS newPrice, created_at AS createdAt FROM price_changes WHERE batch_id=? ORDER BY id`).all(batchId)
  return { batch, changes }
}

export function rollbackPriceBatch(db: Database.Database, batchId: number, actor: string, reason?: string | null, opts: { force?: boolean } = {}) {
  const original = getPriceBatch(db, batchId)
  if (!original) return null
  if (original.batch.status === 'rolled_back') throw new Error('Batch уже откатан')
  const t = Date.now()
  return db.transaction(() => {
    const rb = createPriceBatch(db, { source: 'rollback', reason: reason ?? `Откат batch #${batchId}`, actor, rolledBackFrom: batchId })
    const changes: PriceChangeInput[] = []
    const upd = db.prepare(`UPDATE products SET price=?, updated_at=?, catalog_source='SIXTH_CUP' WHERE id=?`)
    for (const ch of original.changes as Array<{ entityType: string; productId: number; entityId: number; oldPrice: number | null; newPrice: number }>) {
      if (ch.entityType !== 'product' || ch.oldPrice == null) continue
      const cur = db.prepare(`SELECT price FROM products WHERE id=?`).get(ch.productId) as { price: number } | undefined
      if (!cur) continue
      if (cur.price !== ch.newPrice && !opts.force) {
        throw new Error(`PRICE_CONFLICT: цена товара #${ch.productId} уже изменена после batch (сейчас ${cur.price}, ожидалось ${ch.newPrice})`)
      }
      if (cur.price !== ch.oldPrice) upd.run(ch.oldPrice, t, ch.productId)
      if (cur.price !== ch.oldPrice) changes.push({ productId: ch.productId, oldPrice: cur.price, newPrice: ch.oldPrice, entityType: 'product', entityId: ch.entityId })
    }
    recordPriceChanges(db, rb, changes)
    db.prepare(`UPDATE price_change_batches SET status='rolled_back' WHERE id=?`).run(batchId)
    if (changes.length) enqueueProductSync([...new Set(changes.map((c) => c.productId))])
    return getPriceBatch(db, rb)
  })()
}
