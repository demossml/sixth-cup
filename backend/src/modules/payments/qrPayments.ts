import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'

type Db = Database.Database
const nowSec = () => Math.floor(Date.now() / 1000)
const TTL_SEC = 10 * 60

export function ensureQrPaymentTable(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS qr_payment_sessions (
    id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL, card_id TEXT,
    store_id INTEGER NOT NULL, amount_rub INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, paid_at INTEGER, updated_at INTEGER NOT NULL
  )`)
  try {
    const cols = (db.prepare('PRAGMA table_info(qr_payment_sessions)').all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes('provider')) db.exec("ALTER TABLE qr_payment_sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'cashier'")
    if (!cols.includes('provider_payment_id')) db.exec('ALTER TABLE qr_payment_sessions ADD COLUMN provider_payment_id TEXT')
    if (!cols.includes('provider_payload')) db.exec('ALTER TABLE qr_payment_sessions ADD COLUMN provider_payload TEXT')
  } catch { /* old db */ }
}

export function createQrPaymentSession(db: Db, input: { userId: number; storeId: number; amountRub: number }) {
  ensureQrPaymentTable(db)
  const user = db.prepare('SELECT card_id FROM users WHERE id=?').get(input.userId) as { card_id: string | null } | undefined
  if (!user) throw Object.assign(new Error('user_not_found'), { code: 'user_not_found' })
  const t = nowSec()
  const id = randomUUID(); const token = `scpay_${randomUUID().replace(/-/g, '')}`
  db.prepare(`INSERT INTO qr_payment_sessions(id,token,user_id,card_id,store_id,amount_rub,status,created_at,expires_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?)`)
    .run(id, token, input.userId, user.card_id ?? null, input.storeId, input.amountRub, t, t + TTL_SEC, t)
  return getQrPaymentSession(db, token)!
}

export function getQrPaymentSession(db: Db, token: string) {
  ensureQrPaymentTable(db)
  const row = db.prepare('SELECT * FROM qr_payment_sessions WHERE token=?').get(token) as Record<string, unknown> | undefined
  if (!row) return null
  const now = nowSec()
  let status = String(row.status)
  if (status === 'pending' && Number(row.expires_at) <= now) {
    db.prepare(`UPDATE qr_payment_sessions SET status='expired', updated_at=? WHERE id=? AND status='pending'`).run(now, row.id)
    status = 'expired'
  }
  return {
    id: String(row.id), token: String(row.token), userId: Number(row.user_id), cardId: (row.card_id as string | null) ?? null,
    storeId: Number(row.store_id), amountRub: Number(row.amount_rub), status,
    qrPayload: String(row.provider_payload ?? `scpay:${String(row.token)}`), provider: String(row.provider ?? 'cashier'), providerPaymentId: (row.provider_payment_id as string | null) ?? null,
    createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
    paidAt: row.paid_at == null ? null : Number(row.paid_at),
  }
}

export function cancelQrPaymentSession(db: Db, token: string, userId: number) {
  ensureQrPaymentTable(db)
  const s = getQrPaymentSession(db, token)
  if (!s || s.userId !== userId) return null
  if (s.status === 'pending') db.prepare(`UPDATE qr_payment_sessions SET status='cancelled', updated_at=? WHERE token=?`).run(nowSec(), token)
  return getQrPaymentSession(db, token)
}


export function attachQrProvider(db: Db, token: string, provider: string, providerPaymentId: string, payload: string) {
  ensureQrPaymentTable(db)
  db.prepare('UPDATE qr_payment_sessions SET provider=?, provider_payment_id=?, provider_payload=?, updated_at=? WHERE token=?').run(provider, providerPaymentId, payload, nowSec(), token)
  return getQrPaymentSession(db, token)
}

export function markQrPaymentPaidByProvider(db: Db, providerPaymentId: string) {
  ensureQrPaymentTable(db)
  const row = db.prepare('SELECT token, store_id AS storeId, status FROM qr_payment_sessions WHERE provider_payment_id=?').get(providerPaymentId) as { token: string; storeId: number; status: string } | undefined
  if (!row) return { ok: false as const, error: 'not_found' as const }
  return markQrPaymentPaid(db, row.token, Number(row.storeId))
}

export function markQrPaymentPaid(db: Db, token: string, storeId: number) {
  ensureQrPaymentTable(db)
  const s = getQrPaymentSession(db, token)
  if (!s) return { ok: false as const, error: 'not_found' as const }
  if (s.storeId !== storeId) return { ok: false as const, error: 'wrong_store' as const }
  if (s.status === 'paid') return { ok: true as const, session: s }
  if (s.status !== 'pending') return { ok: false as const, error: 'session_inactive' as const }
  const t = nowSec()
  db.prepare(`UPDATE qr_payment_sessions SET status='paid', paid_at=?, updated_at=? WHERE token=? AND status='pending'`).run(t, t, token)
  return { ok: true as const, session: getQrPaymentSession(db, token)! }
}
