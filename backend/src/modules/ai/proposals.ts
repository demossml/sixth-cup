import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'
import { createHash } from 'node:crypto'

function stateHash(db: Database.Database): string {
  const suppliers = db.prepare(`SELECT id, name, active, updated_at FROM suppliers ORDER BY id`).all()
  const items = db.prepare(`SELECT id, name, active, updated_at FROM stock_items ORDER BY id`).all()
  const products = db.prepare(`SELECT id, name, price, available, category_id, updated_at FROM products ORDER BY id`).all()
  return createHash('sha256').update(JSON.stringify({ suppliers, items, products })).digest('hex').slice(0, 32)
}

export type PurchaseDraftPayload = {
  storeUuid: string | null
  supplierId: number
  number: string | null
  notes: string | null
  lines: Array<{ stockItemId: number; qty: number; unitCostKop: number; expiresAt?: number | null; lotCode?: string | null }>
}
export function createAiProposal(db: Database.Database, input: { kind: string; storeUuid?: string | null; title: string; summary?: string | null; reason?: string | null; payload: unknown; createdBy?: string; idempotencyKey?: string | null }): { id: number; status: string; kind: string; baseStateHash: string; expiresAt: number } {
  const title = input.title.trim()
  if (!title) throw bad('title required', 400)
  const now = Date.now()
  const baseStateHash = stateHash(db)
  const expiresAt = now + 7 * 86400_000
  if (input.idempotencyKey) {
    const existing = db.prepare(`SELECT id, status, kind, base_state_hash AS baseStateHash, expires_at AS expiresAt FROM ai_proposals WHERE idempotency_key=? AND status='pending'`).get(input.idempotencyKey) as any
    if (existing) return { id: Number(existing.id), status: existing.status, kind: existing.kind, baseStateHash: String(existing.baseStateHash ?? baseStateHash), expiresAt: Number(existing.expiresAt ?? expiresAt) }
  }
  const info = db.prepare(`INSERT INTO ai_proposals(kind, store_uuid, title, summary, reason, payload_json, status, created_by, created_at, updated_at, base_state_hash, expires_at, idempotency_key) VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?)`)
    .run(input.kind, input.storeUuid ?? null, title.slice(0, 200), input.summary?.slice(0, 1000) ?? null, input.reason?.slice(0, 1000) ?? null, JSON.stringify(input.payload ?? {}), input.createdBy ?? 'assistant', now, now, baseStateHash, expiresAt, input.idempotencyKey ?? null)
  return { id: Number(info.lastInsertRowid), status: 'pending', kind: input.kind, baseStateHash, expiresAt }
}
export function listAiProposals(db: Database.Database, status?: string | null) {
  const rows = db.prepare(`SELECT id, kind, store_uuid AS storeUuid, title, summary, reason, payload_json AS payloadJson, status, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt, decided_by AS decidedBy, decided_at AS decidedAt, applied_at AS appliedAt, error_text AS errorText FROM ai_proposals ${status ? 'WHERE status=?' : ''} ORDER BY id DESC LIMIT 100`).all(...(status ? [status] : [])) as Array<Record<string, unknown>>
  return rows.map((r) => ({ ...r, payload: JSON.parse(String(r.payloadJson || '{}')) }))
}
function applyPurchaseDraft(db: Database.Database, p: PurchaseDraftPayload, actor: string): { invoiceId: number; undo?: unknown } {
  if (!p || typeof p.supplierId !== 'number') throw bad('supplierId required', 400)
  const supplier = db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)
  if (!supplier) throw bad('supplier not found', 404)
  if (!Array.isArray(p.lines) || p.lines.length === 0) throw bad('invoice lines required', 400)
  for (const l of p.lines) {
    if (!Number.isInteger(l.stockItemId) || l.stockItemId <= 0) throw bad('stockItemId required', 400)
    if (!db.prepare(`SELECT id FROM stock_items WHERE id=? AND active=1`).get(l.stockItemId)) throw bad(`stockItem not found: ${l.stockItemId}`, 404)
    if (!(Number(l.qty) > 0)) throw bad('qty must be > 0', 400)
    if (!Number.isInteger(l.unitCostKop) || l.unitCostKop < 0) throw bad('unitCostKop must be >= 0', 400)
  }
  const total = p.lines.reduce((s, l) => s + Math.round(l.qty * l.unitCostKop), 0)
  const now = Date.now()
  const inv = db.transaction(() => {
    const info = db.prepare(`INSERT INTO purchase_invoices(supplier_id, store_uuid, number, status, total_kop, paid_kop, notes, created_at, updated_at) VALUES(?,?,?,'draft',?,0,?,?,?)`)
      .run(p.supplierId, p.storeUuid ?? null, p.number ?? null, total, p.notes ?? `Создано из предложения Гриши (${actor})`, now, now)
    const invoiceId = Number(info.lastInsertRowid)
    const ins = db.prepare(`INSERT INTO purchase_invoice_lines(invoice_id, stock_item_id, qty, unit_cost_kop, expires_at, lot_code) VALUES(?,?,?,?,?,?)`)
    for (const l of p.lines) ins.run(invoiceId, l.stockItemId, l.qty, l.unitCostKop, l.expiresAt ?? null, l.lotCode ?? null)
    return invoiceId
  })()
  return { invoiceId: inv, undo: { kind: 'delete_purchase_invoice', invoiceId: inv } }
}
function applyMemoryNote(db: Database.Database, p: { content: string; kind?: string; storeUuid?: string | null }, _actor: string): { memoryId: number } {
  if (!p || typeof p.content !== 'string' || !p.content.trim()) throw bad('content required', 400)
  const now = Date.now()
  const info = db.prepare(`INSERT INTO ai_memories(store_uuid, owner_id, kind, content, source, created_at, updated_at) VALUES(?,?,?,?,?,?,?)`).run(p.storeUuid ?? null, _actor, (p.kind || 'note').slice(0, 40), p.content.trim().slice(0, 4000), 'proposal', now, now)
  return { memoryId: Number(info.lastInsertRowid) }
}
function applyProductUpdate(db: Database.Database, p: { productId: number; patch: Record<string, unknown> }, _actor: string): { productId: number; undo?: unknown } {
  if (!Number.isInteger(p.productId) || p.productId <= 0) throw bad('productId required', 400)
  const prod = db.prepare(`SELECT id, name, price, available, category_id AS categoryId FROM products WHERE id=?`).get(p.productId) as { id: number; name: string; price: number; available: number; categoryId: number | null } | undefined
  if (!prod) throw bad('product not found', 404)
  const allowed = new Set(['name', 'price', 'available', 'categoryId'])
  const sets: string[] = []; const vals: unknown[] = []
  for (const [k, v] of Object.entries(p.patch ?? {})) {
    if (!allowed.has(k)) throw bad(`field not allowed: ${k}`, 400)
    if (k === 'name') { if (typeof v !== 'string' || !v.trim()) throw bad('invalid name', 400); sets.push('name=?'); vals.push(v.trim().slice(0, 200)) }
    if (k === 'price') { if (!Number.isInteger(v) || Number(v) < 0) throw bad('invalid price', 400); sets.push('price=?'); vals.push(Number(v)) }
    if (k === 'available') { sets.push('available=?'); vals.push(v ? 1 : 0) }
    if (k === 'categoryId') { sets.push('category_id=?'); vals.push(v == null ? null : Number(v)) }
  }
  if (!sets.length) throw bad('no changes', 400)
  sets.push('updated_at=?'); vals.push(Date.now(), p.productId)
  db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id=?`).run(...vals)
  return { productId: p.productId, undo: { kind: 'product_restore', productId: p.productId, before: { name: prod.name, price: prod.price, available: prod.available ? 1 : 0, categoryId: prod.categoryId } } }
}
export function approveAiProposal(db: Database.Database, id: number, by: string): { id: number; status: string; result: unknown } {
  const row = db.prepare(`SELECT * FROM ai_proposals WHERE id=?`).get(id) as { id: number; kind: string; payload_json: string; status: string; base_state_hash: string | null; expires_at: number | null } | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  if (row.expires_at != null && Number(row.expires_at) <= now) {
    db.prepare(`UPDATE ai_proposals SET status='expired', error_text='proposal expired', updated_at=? WHERE id=?`).run(now, id)
    throw bad('proposal expired', 409)
  }
  if (row.base_state_hash && row.base_state_hash !== stateHash(db)) {
    db.prepare(`UPDATE ai_proposals SET status='stale', error_text='state changed', updated_at=? WHERE id=?`).run(now, id)
    throw bad('proposal is stale: data changed', 409)
  }
  try {
    const result = db.transaction(() => {
      let res: unknown = null
      if (row.kind === 'purchase_invoice_draft') res = applyPurchaseDraft(db, JSON.parse(row.payload_json || '{}') as PurchaseDraftPayload, by)
      else if (row.kind === 'product_update') res = applyProductUpdate(db, JSON.parse(row.payload_json || '{}') as { productId: number; patch: Record<string, unknown> }, by)
      else if (row.kind === 'memory_note') res = applyMemoryNote(db, JSON.parse(row.payload_json || '{}') as { content: string; kind?: string; storeUuid?: string | null }, by)
      else throw bad(`unknown proposal kind: ${row.kind}`, 400)
      const undo = res && typeof res === 'object' && 'undo' in (res as any) ? (res as any).undo : null
      db.prepare(`UPDATE ai_proposals SET status='approved', decided_by=?, decided_at=?, applied_at=?, updated_at=?, undo_json=? WHERE id=?`).run(by, now, now, now, undo ? JSON.stringify(undo) : null, id)
      return res
    })()
    return { id, status: 'approved', result }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    db.prepare(`UPDATE ai_proposals SET status='failed', error_text=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?`).run(msg, by, now, now, id)
    throw e
  }
}
export function undoAiProposal(db: Database.Database, id: number, by: string): { id: number; status: string; result: unknown } {
  const row = db.prepare(`SELECT * FROM ai_proposals WHERE id=?`).get(id) as { id: number; status: string; undo_json: string | null; kind: string } | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'approved' || !row.undo_json) throw bad('proposal cannot be undone', 409)
  let undo: any
  try { undo = JSON.parse(row.undo_json) } catch { throw bad('invalid undo payload', 400) }
  const now = Date.now()
  if (undo?.kind === 'product_restore' && Number.isInteger(undo.productId) && undo.before) {
    const b = undo.before
    db.transaction(() => {
      db.prepare(`UPDATE products SET name=?, price=?, available=?, category_id=?, updated_at=? WHERE id=?`).run(String(b.name), Number(b.price), b.available ? 1 : 0, b.categoryId == null ? null : Number(b.categoryId), now, Number(undo.productId))
      db.prepare(`UPDATE ai_proposals SET status='undone', decided_by=?, decided_at=?, updated_at=? WHERE id=?`).run(by, now, now, id)
    })()
    return { id, status: 'undone', result: { productId: undo.productId } }
  }
  if (undo?.kind === 'delete_purchase_invoice' && Number.isInteger(undo.invoiceId)) {
    const inv = db.prepare(`SELECT id, status, paid_kop FROM purchase_invoices WHERE id=?`).get(undo.invoiceId) as { id: number; status: string; paid_kop: number } | undefined
    if (!inv) throw bad('invoice not found', 404)
    if (inv.status !== 'draft' || Number(inv.paid_kop) > 0) throw bad('only unpaid draft invoice can be undone', 409)
    db.transaction(() => {
      db.prepare(`DELETE FROM purchase_invoice_lines WHERE invoice_id=?`).run(undo.invoiceId)
      db.prepare(`DELETE FROM purchase_invoices WHERE id=?`).run(undo.invoiceId)
      db.prepare(`UPDATE ai_proposals SET status='undone', decided_by=?, decided_at=?, updated_at=? WHERE id=?`).run(by, now, now, id)
    })()
    return { id, status: 'undone', result: { invoiceId: undo.invoiceId } }
  }
  throw bad('undo kind not supported', 400)
}
export function rejectAiProposal(db: Database.Database, id: number, by: string, note?: string | null): { id: number; status: string } {
  const row = db.prepare(`SELECT status FROM ai_proposals WHERE id=?`).get(id) as { status: string } | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  db.prepare(`UPDATE ai_proposals SET status='rejected', decided_by=?, decided_at=?, updated_at=?, error_text=? WHERE id=?`).run(by, now, now, note ?? null, id)
  return { id, status: 'rejected' }
}
