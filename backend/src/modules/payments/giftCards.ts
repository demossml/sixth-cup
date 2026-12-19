import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
type Db = Database.Database
const now = () => Math.floor(Date.now() / 1000)
export function ensureGiftCardTable(db: Db) { db.exec(`CREATE TABLE IF NOT EXISTS gift_cards (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, sender_user_id INTEGER NOT NULL, amount_rub INTEGER NOT NULL, message TEXT, status TEXT NOT NULL DEFAULT 'pending_payment', created_at INTEGER NOT NULL, activated_at INTEGER, redeemed_at INTEGER, redeemed_by INTEGER, store_id INTEGER, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`) }
function out(row: Record<string, unknown>) { return { id: String(row.id), code: String(row.code), amountRub: Number(row.amount_rub), message: (row.message as string | null) ?? null, status: String(row.status), qrPayload: `scgift:${String(row.code)}`, createdAt: Number(row.created_at), activatedAt: row.activated_at == null ? null : Number(row.activated_at), redeemedAt: row.redeemed_at == null ? null : Number(row.redeemed_at), expiresAt: Number(row.expires_at) } }
export function createGiftCard(db: Db, userId: number, amountRub: number, message?: string | null) { ensureGiftCardTable(db); const t = now(); const id = randomUUID(); const code = `gift_${randomUUID().replace(/-/g, '').slice(0, 16)}`; db.prepare(`INSERT INTO gift_cards(id,code,sender_user_id,amount_rub,message,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,?,'pending_payment',?,?,?)`).run(id, code, userId, amountRub, message ?? null, t, t + 365 * 86400, t); return getGiftCard(db, code) }
export function getGiftCard(db: Db, code: string) { ensureGiftCardTable(db); const row = db.prepare('SELECT * FROM gift_cards WHERE code=?').get(code) as Record<string, unknown> | undefined; if (!row) return null; return out(row) }
export function listGiftCards(db: Db, userId: number) { ensureGiftCardTable(db); return (db.prepare('SELECT * FROM gift_cards WHERE sender_user_id=? ORDER BY created_at DESC LIMIT 20').all(userId) as Record<string, unknown>[]).map(out) }
export function confirmGiftCard(db: Db, code: string) { ensureGiftCardTable(db); const row = db.prepare('SELECT * FROM gift_cards WHERE code=?').get(code) as Record<string, unknown> | undefined; if (!row) return null; if (row.status === 'pending_payment') { const t = now(); db.prepare(`UPDATE gift_cards SET status='active', activated_at=?, updated_at=? WHERE code=?`).run(t, t, code) } return getGiftCard(db, code) }
export function redeemGiftCard(db: Db, code: string, storeId: number | null, userId: number | null) {
  ensureGiftCardTable(db)
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM gift_cards WHERE code=?').get(code) as Record<string, unknown> | undefined
    if (!row) return { ok: false as const, error: 'not_found' }
    if (row.status !== 'active') return { ok: false as const, error: row.status === 'redeemed' ? 'already_redeemed' : 'not_active' }
    const t = now()
    if (Number(row.expires_at) <= t) {
      db.prepare(`UPDATE gift_cards SET status='expired', updated_at=? WHERE code=? AND status='active'`).run(t, code)
      return { ok: false as const, error: 'expired' }
    }
    const r = db.prepare(`UPDATE gift_cards SET status='redeemed', redeemed_at=?, redeemed_by=?, store_id=?, updated_at=? WHERE code=? AND status='active'`).run(t, userId, storeId, t, code)
    if (Number(r.changes) !== 1) return { ok: false as const, error: 'already_redeemed' }
    return { ok: true as const, giftCard: getGiftCard(db, code) }
  })()
}

export function cancelGiftCard(db: Db, userId: number, code: string) { ensureGiftCardTable(db); const row = db.prepare('SELECT * FROM gift_cards WHERE code=? AND sender_user_id=?').get(code, userId) as Record<string, unknown> | undefined; if (!row) return null; if (row.status === 'pending_payment') db.prepare(`UPDATE gift_cards SET status='cancelled', updated_at=? WHERE code=? AND status='pending_payment'`).run(now(), code); return getGiftCard(db, code) }
