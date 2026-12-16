import type Database from 'better-sqlite3'
import { bad } from '../../lib/errors'

export type PurchaseDraftPayload = {
  storeUuid: string | null
  supplierId: number
  number: string | null
  notes: string | null
  lines: Array<{ stockItemId: number; qty: number; unitCostKop: number; expiresAt?: number | null; lotCode?: string | null }>
}
export function createAiProposal(db: Database.Database, input: { kind: string; storeUuid?: string | null; title: string; summary?: string | null; reason?: string | null; payload: unknown; createdBy?: string }): { id: number; status: string; kind: string } {
  const title = input.title.trim()
  if (!title) throw bad('title required', 400)
  const now = Date.now()
  const info = db.prepare(`INSERT INTO ai_proposals(kind, store_uuid, title, summary, reason, payload_json, status, created_by, created_at, updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?)`)
    .run(input.kind, input.storeUuid ?? null, title.slice(0, 200), input.summary?.slice(0, 1000) ?? null, input.reason?.slice(0, 1000) ?? null, JSON.stringify(input.payload ?? {}), input.createdBy ?? 'assistant', now, now)
  return { id: Number(info.lastInsertRowid), status: 'pending', kind: input.kind }
}
export function listAiProposals(db: Database.Database, status?: string | null) {
  const rows = db.prepare(`SELECT id, kind, store_uuid AS storeUuid, title, summary, reason, payload_json AS payloadJson, status, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt, decided_by AS decidedBy, decided_at AS decidedAt, applied_at AS appliedAt, error_text AS errorText FROM ai_proposals ${status ? 'WHERE status=?' : ''} ORDER BY id DESC LIMIT 100`).all(...(status ? [status] : [])) as Array<Record<string, unknown>>
  return rows.map((r) => ({ ...r, payload: JSON.parse(String(r.payloadJson || '{}')) }))
}
function applyPurchaseDraft(db: Database.Database, p: PurchaseDraftPayload, actor: string): { invoiceId: number } {
  if (!p || typeof p.supplierId !== 'number') throw bad('supplierId required', 400)
  const supplier = db.prepare(`SELECT id FROM suppliers WHERE id=?`).get(p.supplierId)
  if (!supplier) throw bad('supplier not found', 404)
  if (!Array.isArray(p.lines) || p.lines.length === 0) throw bad('invoice lines required', 400)
  for (const l of p.lines) {
    if (!Number.isInteger(l.stockItemId) || l.stockItemId <= 0) throw bad('stockItemId required', 400)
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
  return { invoiceId: inv }
}
export function approveAiProposal(db: Database.Database, id: number, by: string): { id: number; status: string; result: unknown } {
  const row = db.prepare(`SELECT * FROM ai_proposals WHERE id=?`).get(id) as { id: number; kind: string; payload_json: string; status: string } | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  try {
    let result: unknown = null
    if (row.kind === 'purchase_invoice_draft') result = applyPurchaseDraft(db, JSON.parse(row.payload_json || '{}') as PurchaseDraftPayload, by)
    else throw bad(`unknown proposal kind: ${row.kind}`, 400)
    db.prepare(`UPDATE ai_proposals SET status='approved', decided_by=?, decided_at=?, applied_at=?, updated_at=? WHERE id=?`).run(by, now, now, now, id)
    return { id, status: 'approved', result }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    db.prepare(`UPDATE ai_proposals SET status='failed', error_text=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?`).run(msg, by, now, now, id)
    throw e
  }
}
export function rejectAiProposal(db: Database.Database, id: number, by: string, note?: string | null): { id: number; status: string } {
  const row = db.prepare(`SELECT status FROM ai_proposals WHERE id=?`).get(id) as { status: string } | undefined
  if (!row) throw bad('proposal not found', 404)
  if (row.status !== 'pending') throw bad(`proposal is ${row.status}`, 409)
  const now = Date.now()
  db.prepare(`UPDATE ai_proposals SET status='rejected', decided_by=?, decided_at=?, updated_at=?, error_text=? WHERE id=?`).run(by, now, now, note ?? null, id)
  return { id, status: 'rejected' }
}
