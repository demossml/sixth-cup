import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
type Db = Database.Database
const nowSec = () => Math.floor(Date.now() / 1000)

export function ensureOffersTables(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS offers (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT, discount_type TEXT NOT NULL DEFAULT 'percent', value INTEGER NOT NULL DEFAULT 0, min_amount_rub INTEGER NOT NULL DEFAULT 0, max_per_user INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, starts_at INTEGER, ends_at INTEGER, created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS customer_offers (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, offer_id INTEGER NOT NULL, claim_code TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'claimed', claimed_at INTEGER NOT NULL, used_at INTEGER, expires_at INTEGER);
  CREATE TABLE IF NOT EXISTS offer_redemptions (id INTEGER PRIMARY KEY AUTOINCREMENT, offer_id INTEGER NOT NULL, customer_offer_id INTEGER NOT NULL, user_id INTEGER NOT NULL, store_id INTEGER, order_id TEXT, redeemed_at INTEGER NOT NULL)`)
}

export function rfmSegment(db: Db, userId: number) {
  ensureOffersTables(db)
  const rows = db.prepare(`SELECT status, estimate_total, created_at FROM preorders WHERE guest_user_id=? AND status IN ('paid','ready','picked_up')`).all(userId) as Array<{ status: string; estimate_total: number; created_at: number }>
  const count = rows.length
  const total = rows.reduce((s, r) => s + Number(r.estimate_total || 0), 0)
  const last = rows.reduce((m, r) => Math.max(m, Number(r.created_at || 0)), 0)
  const days = last ? Math.floor((nowSec() - last) / 86400) : null
  const segment = count === 0 ? 'new' : days != null && days > 30 ? 'at_risk' : count >= 5 ? 'vip' : 'active'
  return { segment, orders: count, totalRub: total, daysSinceLast: days }
}

export function listOffersForUser(db: Db, userId: number) {
  ensureOffersTables(db)
  const t = nowSec()
  const offers = db.prepare(`SELECT id,code,title,description,discount_type AS discountType,value,min_amount_rub AS minAmountRub,max_per_user AS maxPerUser FROM offers WHERE active=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>=?) ORDER BY id DESC`).all(t, t) as Array<Record<string, unknown>>
  const claimed = db.prepare(`SELECT id,offer_id AS offerId,claim_code AS claimCode,status,claimed_at AS claimedAt,used_at AS usedAt FROM customer_offers WHERE user_id=? ORDER BY id DESC LIMIT 20`).all(userId) as Array<Record<string, unknown>>
  return { offers, claimed, rfm: rfmSegment(db, userId) }
}

export function claimOffer(db: Db, userId: number, offerId: number) {
  ensureOffersTables(db)
  const t = nowSec()
  const offer = db.prepare('SELECT * FROM offers WHERE id=? AND active=1 AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>=?)').get(offerId, t, t) as Record<string, unknown> | undefined
  if (!offer) return null
  const used = (db.prepare('SELECT COUNT(*) n FROM customer_offers WHERE user_id=? AND offer_id=? AND status IN (\'claimed\',\'used\')').get(userId, offerId) as { n: number }).n
  if (used >= Number(offer.max_per_user ?? 1)) return { ok: false as const, error: 'limit' }
  const code = `off_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  db.prepare('INSERT INTO customer_offers(user_id,offer_id,claim_code,status,claimed_at,expires_at) VALUES(?,?,?,\'claimed\',?,?)').run(userId, offerId, code, t, offer.ends_at ?? null)
  return { ok: true as const, claimCode: code, offerId, title: offer.title, value: offer.value, discountType: offer.discount_type }
}

export function redeemOffer(db: Db, claimCode: string, storeId: number | null, orderId: string | null) {
  ensureOffersTables(db)
  const t = nowSec()
  return db.transaction(() => {
    const row = db.prepare(`SELECT co.*, o.active AS offer_active, o.starts_at AS offer_starts, o.ends_at AS offer_ends
      FROM customer_offers co JOIN offers o ON o.id=co.offer_id WHERE co.claim_code=?`).get(claimCode) as Record<string, unknown> | undefined
    if (!row) return { ok: false as const, error: 'not_found' }
    if (row.status !== 'claimed') return { ok: false as const, error: row.status === 'used' ? 'already_used' : 'not_available' }
    const expires = row.expires_at == null ? Number(row.offer_ends ?? 0) : Number(row.expires_at)
    const expired = (row.expires_at != null && Number(row.expires_at) <= t) ||
      (Number(row.expires_at ?? 0) === 0 && row.offer_ends != null && Number(row.offer_ends) < t)
    if (expired) {
      db.prepare(`UPDATE customer_offers SET status='expired', used_at=? WHERE id=? AND status='claimed'`).run(t, row.id)
      return { ok: false as const, error: 'expired' }
    }
    if (Number(row.offer_active) !== 1 || (row.offer_starts != null && Number(row.offer_starts) > t) || (row.offer_ends != null && Number(row.offer_ends) < t)) {
      return { ok: false as const, error: 'not_available' }
    }
    const upd = db.prepare(`UPDATE customer_offers SET status='used', used_at=? WHERE id=? AND status='claimed'`).run(t, row.id)
    if (Number(upd.changes) !== 1) return { ok: false as const, error: 'already_used' }
    db.prepare('INSERT INTO offer_redemptions(offer_id,customer_offer_id,user_id,store_id,order_id,redeemed_at) VALUES(?,?,?,?,?,?)').run(row.offer_id, row.id, row.user_id, storeId, orderId, t)
    return { ok: true as const, claimId: Number(row.id), offerId: Number(row.offer_id), userId: Number(row.user_id) }
  })()
}
