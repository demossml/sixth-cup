import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
type Db = Database.Database
const now = () => Math.floor(Date.now() / 1000)
const dayKey = (t = now()) => new Date(t * 1000).toISOString().slice(0, 10)

export function ensureSubscriptionTables(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS subscription_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
    price_rub INTEGER NOT NULL DEFAULT 0, period_days INTEGER NOT NULL DEFAULT 30,
    drinks_limit INTEGER NOT NULL DEFAULT 30, daily_limit INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
  ); CREATE TABLE IF NOT EXISTS customer_subscriptions (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, plan_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending_payment', payment_ref TEXT NOT NULL UNIQUE,
    started_at INTEGER, current_period_end INTEGER, auto_renew INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, cancelled_at INTEGER
  ); CREATE TABLE IF NOT EXISTS subscription_redemptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, subscription_id TEXT NOT NULL, user_id INTEGER NOT NULL,
    store_id INTEGER, order_id TEXT, day_key TEXT NOT NULL, redeemed_at INTEGER NOT NULL
  )`)
}

export function listSubscriptionPlans(db: Db) {
  ensureSubscriptionTables(db)
  return db.prepare('SELECT id, code, title, price_rub AS priceRub, period_days AS periodDays, drinks_limit AS drinksLimit, daily_limit AS dailyLimit, active FROM subscription_plans WHERE active=1 ORDER BY id').all() as Array<Record<string, unknown>>
}

function outSub(db: Db, row: Record<string, unknown>) {
  const sub = {
    id: String(row.id), planId: Number(row.plan_id), status: String(row.status), paymentRef: String(row.payment_ref),
    qrPayload: `scpass:${String(row.payment_ref)}`, startedAt: row.started_at == null ? null : Number(row.started_at),
    currentPeriodEnd: row.current_period_end == null ? null : Number(row.current_period_end), autoRenew: Number(row.auto_renew) === 1,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  }
  if (sub.status === 'active' && sub.currentPeriodEnd != null && sub.currentPeriodEnd <= now()) return { ...sub, status: 'expired' }
  return sub
}

export function getActiveSubscription(db: Db, userId: number) {
  ensureSubscriptionTables(db)
  const row = db.prepare(`SELECT * FROM customer_subscriptions WHERE user_id=? AND status IN ('active','pending_payment') ORDER BY created_at DESC LIMIT 1`).get(userId) as Record<string, unknown> | undefined
  if (!row) return null
  const sub = outSub(db, row)
  if (sub.status === 'expired') db.prepare(`UPDATE customer_subscriptions SET status='expired', updated_at=? WHERE id=?`).run(now(), sub.id)
  if (sub.status === 'active') {
    const plan = db.prepare('SELECT daily_limit AS dailyLimit, drinks_limit AS drinksLimit FROM subscription_plans WHERE id=?').get(Number(sub.planId)) as { dailyLimit: number; drinksLimit: number } | undefined
    const day = dayKey()
    const usedDay = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND day_key=?').get(sub.id, day) as { n: number }).n)
    const usedPeriod = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND redeemed_at>=?').get(sub.id, Number(sub.startedAt ?? 0)) as { n: number }).n)
    return { ...sub, remainingToday: Math.max(0, Number(plan?.dailyLimit ?? 0) - usedDay), remainingPeriod: Math.max(0, Number(plan?.drinksLimit ?? 0) - usedPeriod) }
  }
  return sub
}

export function createSubscription(db: Db, userId: number, planCode: string) {
  ensureSubscriptionTables(db)
  const plan = db.prepare('SELECT * FROM subscription_plans WHERE code=? AND active=1').get(planCode) as Record<string, unknown> | undefined
  if (!plan) return null
  const existing = getActiveSubscription(db, userId)
  if (existing && existing.status === 'active') return existing
  const t = now(); const id = randomUUID(); const ref = `pass_${randomUUID().replace(/-/g, '')}`
  db.prepare(`INSERT INTO customer_subscriptions(id,user_id,plan_id,status,payment_ref,auto_renew,created_at,updated_at) VALUES(?,?,?,'pending_payment',?,1,?,?)`).run(id, userId, Number(plan.id), ref, t, t)
  return getActiveSubscription(db, userId)
}

export function confirmSubscription(db: Db, paymentRef: string) {
  ensureSubscriptionTables(db)
  const row = db.prepare('SELECT * FROM customer_subscriptions WHERE payment_ref=?').get(paymentRef) as Record<string, unknown> | undefined
  if (!row) return null
  if (row.status === 'active') return outSub(db, row)
  if (!['pending_payment','active'].includes(String(row.status))) return outSub(db, row)
  const plan = db.prepare('SELECT * FROM subscription_plans WHERE id=?').get(Number(row.plan_id)) as Record<string, unknown> | undefined
  const days = Number(plan?.period_days ?? 30); const t = now()
  db.prepare(`UPDATE customer_subscriptions SET status='active', started_at=?, current_period_end=?, updated_at=? WHERE id=? AND status='pending_payment'`).run(t, t + days * 86400, t, row.id)
  return outSub(db, db.prepare('SELECT * FROM customer_subscriptions WHERE id=?').get(row.id) as Record<string, unknown>)
}

export function cancelSubscription(db: Db, userId: number, id: string) {
  ensureSubscriptionTables(db)
  const row = db.prepare('SELECT * FROM customer_subscriptions WHERE id=? AND user_id=?').get(id, userId) as Record<string, unknown> | undefined
  if (!row) return null
  db.prepare(`UPDATE customer_subscriptions SET status='cancelled', auto_renew=0, cancelled_at=?, updated_at=? WHERE id=?`).run(now(), now(), id)
  return outSub(db, db.prepare('SELECT * FROM customer_subscriptions WHERE id=?').get(id) as Record<string, unknown>)
}

export function redeemSubscription(db: Db, paymentRef: string, storeId: number | null, orderId: string | null) {
  ensureSubscriptionTables(db)
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM customer_subscriptions WHERE payment_ref=?').get(paymentRef) as Record<string, unknown> | undefined
    if (!row) return { ok: false as const, error: 'not_found' }
    if (row.status !== 'active') return { ok: false as const, error: 'not_active' }
    const t = now()
    if (row.current_period_end != null && Number(row.current_period_end) <= t) {
      db.prepare(`UPDATE customer_subscriptions SET status='expired', updated_at=? WHERE id=? AND status='active'`).run(t, row.id)
      return { ok: false as const, error: 'expired' }
    }
    const plan = db.prepare('SELECT * FROM subscription_plans WHERE id=?').get(Number(row.plan_id)) as Record<string, unknown> | undefined
    const day = dayKey(); const limit = Number(plan?.daily_limit ?? 1)
    const used = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND day_key=?').get(row.id, day) as { n: number }).n)
    if (used >= limit) return { ok: false as const, error: 'daily_limit' }
    const periodUsed = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND redeemed_at>=?').get(row.id, Number(row.started_at ?? 0)) as { n: number }).n)
    if (periodUsed >= Number(plan?.drinks_limit ?? 0)) return { ok: false as const, error: 'period_limit' }
    db.prepare('INSERT INTO subscription_redemptions(subscription_id,user_id,store_id,order_id,day_key,redeemed_at) VALUES(?,?,?,?,?,?)').run(row.id, Number(row.user_id), storeId, orderId, day, t)
    return { ok: true as const, subscription: outSub(db, row), remainingToday: Math.max(0, limit - used - 1), remainingPeriod: Math.max(0, Number(plan?.drinks_limit ?? 0) - periodUsed - 1) }
  })()
}
