/**
 * Оплата предзаказа онлайн (ЮKassa) — состояние в БД и переходы заказа.
 *
 * Правила, которые держим здесь:
 *  • сумму платежа считает сервер (`quote_total`/`estimate_total`), клиентская сумма не участвует;
 *  • статус меняет только проверенный платёж из API ЮKassa — не тело webhook и не return_url;
 *  • повтор webhook/сверки идемпотентен: `payment_id` — первичный ключ, переходы условные;
 *  • неоплаченный онлайн-черновик касса не видит, оплаченный — сразу попадает в работу (`accepted`);
 *  • бонусы/подарок не списываются до оплаты, а резерв продлевается под окно оплаты,
 *    чтобы «оплатил — а подарка нет» не случалось.
 */
import { config } from '../../config'
import { extendReservation } from '../orders/benefit'
import { transitionStatus } from '../orders/service'
import { parseAmountRub, type YkPayment } from './yookassa'

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined
    all: (...args: unknown[]) => Record<string, unknown>[]
    run: (...args: unknown[]) => { changes: number }
  }
  exec: (sql: string) => void
  transaction?: <T>(fn: () => T) => () => T
}

const nowSec = () => Math.floor(Date.now() / 1000)
const iso = (sec: number) => new Date(sec * 1000).toISOString()

function tx<T>(db: Db, fn: () => T): T {
  const runner = (db as unknown as { transaction?: (f: () => T) => () => T }).transaction
  if (typeof runner !== 'function') return fn()
  return runner.call(db, fn)()
}

/** Значения `preorders.payment_status`. `null` — заказ без онлайн-оплаты (оплата на кассе). */
export type OrderPaymentStatus = 'pending' | 'paid' | 'failed' | 'refund_needed'

/** Схема платежей: отдельная таблица + две колонки на заказе. Вызывается из route-хендлеров. */
const paymentsSchemaReady = new WeakSet<object>()

export function ensurePaymentTables(db: Db) {
  const key = db as unknown as object
  if (paymentsSchemaReady.has(key)) return
  db.exec(`
CREATE TABLE IF NOT EXISTS preorder_payments (
  payment_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL,
  amount INTEGER NOT NULL,
  paid_amount INTEGER,
  confirmation_url TEXT,
  idempotence_key TEXT,
  raw TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_preorder_payments_order ON preorder_payments(order_id);
`)
  const cols = (db.prepare('PRAGMA table_info(preorders)').all() as { name: string }[]).map((c) => c.name)
  if (!cols.includes('payment_method')) db.exec('ALTER TABLE preorders ADD COLUMN payment_method TEXT')
  if (!cols.includes('payment_status')) db.exec('ALTER TABLE preorders ADD COLUMN payment_status TEXT')
  if (!cols.includes('payment_id')) db.exec('ALTER TABLE preorders ADD COLUMN payment_id TEXT')
  paymentsSchemaReady.add(key)
}

export type PaymentRow = {
  paymentId: string
  orderId: string
  status: string
  amount: number
  paidAmount: number | null
  confirmationUrl: string | null
  createdAt: string
  updatedAt: string
}

function paymentRow(db: Db, paymentId: string): PaymentRow | null {
  const r = db.prepare('SELECT * FROM preorder_payments WHERE payment_id = ?').get(paymentId)
  if (!r) return null
  return {
    paymentId: String(r.payment_id),
    orderId: String(r.order_id),
    status: String(r.status),
    amount: Number(r.amount),
    paidAmount: r.paid_amount == null ? null : Number(r.paid_amount),
    confirmationUrl: r.confirmation_url ? String(r.confirmation_url) : null,
    createdAt: iso(Number(r.created_at)),
    updatedAt: iso(Number(r.updated_at)),
  }
}

/** Сумма к оплате: она же сверяется с платежом. Бонус уже вычтен в `quote_total`. */
export function amountDueRub(orderRow: Record<string, unknown>): number {
  const raw = orderRow.quote_total != null ? Number(orderRow.quote_total) : Number(orderRow.estimate_total)
  return Math.max(0, Math.round(Number.isFinite(raw) ? raw : 0))
}

function extendHold(db: Db, orderId: string) {
  const row = db.prepare('SELECT reservation_id AS rid, expires_at AS exp FROM preorders WHERE id=?').get(orderId) as
    | { rid: string | null; exp: number }
    | undefined
  if (!row?.rid) return
  // Резерв бонуса должен жить не меньше заказа: иначе гость оплатил, а скидка «сгорела».
  extendReservation(db, row.rid, Number(row.exp) + 300)
}

export type StartPaymentResult =
  | { ok: true; orderId: string; paymentId: string; confirmationUrl: string; amountRub: number; reused: boolean }
  | { ok: true; orderId: string; paymentId: null; confirmationUrl: null; amountRub: 0; free: true }
  | { ok: false; error: string; message: string }

/** Переиспользуем «живой» платёж, чтобы повторное нажатие «Оплатить» не плодило платежи. */
const REUSE_WINDOW_SEC = 20 * 60

function pendingPaymentForOrder(db: Db, orderId: string): PaymentRow | null {
  const r = db.prepare(
    `SELECT payment_id FROM preorder_payments
      WHERE order_id=? AND status='pending' AND confirmation_url IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,
  ).get(orderId) as { payment_id: string } | undefined
  if (!r) return null
  const row = paymentRow(db, String(r.payment_id))
  if (!row) return null
  if (nowSec() - Math.floor(Date.parse(row.createdAt) / 1000) > REUSE_WINDOW_SEC) return null
  return row
}

/**
 * Шаг 1 MVP: создать (или переиспользовать) платёж для черновика заказа.
 * `createPayment` передаётся снаружи, чтобы сервис не ходил в сеть из тестов напрямую.
 */
export async function startOnlinePayment(
  db: Db,
  args: {
    orderId: string
    userId: number
    returnUrl: string
    createPayment: (a: { orderId: string; amountRub: number; idempotenceKey: string; returnUrl: string }) => Promise<{
      paymentId: string
      confirmationUrl: string
    }>
  },
): Promise<StartPaymentResult> {
  ensurePaymentTables(db)
  const row = db.prepare('SELECT * FROM preorders WHERE id=?').get(args.orderId)
  if (!row) return { ok: false, error: 'not_found', message: 'Заказ не найден' }
  if (row.guest_user_id == null || Number(row.guest_user_id) !== args.userId) {
    return { ok: false, error: 'not_found', message: 'Заказ не найден' }
  }
  const status = String(row.status)
  if (!['draft', 'accepted'].includes(status)) {
    return { ok: false, error: 'invalid_state', message: 'Заказ уже нельзя оплатить' }
  }
  if (String(row.payment_status ?? '') === 'paid') {
    return { ok: false, error: 'already_paid', message: 'Заказ уже оплачен' }
  }
  const amountRub = amountDueRub(row)

  // Полностью покрыт бонусами: платить нечего, сразу принимаем в работу.
  if (amountRub === 0) {
    tx(db, () => {
      if (status === 'draft') transitionStatus(db, args.orderId, 'accepted')
      db.prepare(
        `UPDATE preorders SET payment_method='online', payment_status='paid', paid_at=?, paid_amount=0,
                payment_id=NULL, updated_at=? WHERE id=?`,
      ).run(nowSec(), nowSec(), args.orderId)
    })
    return { ok: true, orderId: args.orderId, paymentId: null, confirmationUrl: null, amountRub: 0, free: true }
  }

  const existing = pendingPaymentForOrder(db, args.orderId)
  if (existing?.confirmationUrl) {
    extendHold(db, args.orderId)
    return {
      ok: true,
      orderId: args.orderId,
      paymentId: existing.paymentId,
      confirmationUrl: existing.confirmationUrl,
      amountRub: existing.amount,
      reused: true,
    }
  }

  const attempt = Number(
    (db.prepare('SELECT COUNT(*) AS c FROM preorder_payments WHERE order_id=?').get(args.orderId) as { c: number }).c,
  )
  const idempotenceKey = `ord-${args.orderId}-${attempt + 1}`
  let created: { paymentId: string; confirmationUrl: string }
  try {
    created = await args.createPayment({ orderId: args.orderId, amountRub, idempotenceKey, returnUrl: args.returnUrl })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return { ok: false, error: err.code || 'payment_failed', message: err.message || 'Не удалось создать платёж' }
  }

  const t = nowSec()
  tx(db, () => {
    db.prepare(
      `INSERT OR REPLACE INTO preorder_payments
         (payment_id, order_id, status, amount, paid_amount, confirmation_url, idempotence_key, raw, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, NULL, ?, ?, NULL, ?, ?)`,
    ).run(created.paymentId, args.orderId, amountRub, created.confirmationUrl, idempotenceKey, t, t)
    db.prepare(
      `UPDATE preorders SET payment_method='online', payment_status='pending', payment_id=?, updated_at=? WHERE id=?`,
    ).run(created.paymentId, t, args.orderId)
  })
  extendHold(db, args.orderId)
  return {
    ok: true,
    orderId: args.orderId,
    paymentId: created.paymentId,
    confirmationUrl: created.confirmationUrl,
    amountRub,
    reused: false,
  }
}

export type ApplyResult = {
  orderId: string | null
  /** `paid` — заказ принят и оплачен, `pending` — ждём, `failed` — платёж отменён/не сошёлся. */
  outcome: 'paid' | 'pending' | 'failed' | 'ignored'
  reason?: string
}

/**
 * Шаг 2 MVP: применить **проверенный** платёж (из GET /v3/payments, не из тела webhook).
 * Идемпотентно: повторный вызов для уже оплаченного заказа ничего не меняет.
 */
export function applyPaymentResult(db: Db, payment: YkPayment): ApplyResult {
  ensurePaymentTables(db)
  const paymentId = String(payment?.id ?? '').trim()
  if (!paymentId) return { orderId: null, outcome: 'ignored', reason: 'no_payment_id' }
  const stored = paymentRow(db, paymentId)
  const fromMeta = String(payment.metadata?.orderId ?? '').trim() || null
  const orderId = stored?.orderId ?? fromMeta
  if (!orderId) return { orderId: null, outcome: 'ignored', reason: 'unknown_payment' }
  const orderRow = db.prepare('SELECT * FROM preorders WHERE id=?').get(orderId)
  if (!orderRow) return { orderId, outcome: 'ignored', reason: 'unknown_order' }

  const t = nowSec()
  const status = String(payment.status ?? '')
  const paidRub = parseAmountRub(payment.amount?.value)
  const expected = amountDueRub(orderRow)

  if (status === 'pending' || status === 'waiting_for_capture') {
    if (stored) {
      db.prepare('UPDATE preorder_payments SET status=?, updated_at=? WHERE payment_id=?').run(status, t, paymentId)
    }
    return { orderId, outcome: 'pending' }
  }

  if (status === 'canceled') {
    tx(db, () => {
      if (stored) {
        db.prepare('UPDATE preorder_payments SET status=?, raw=?, updated_at=? WHERE payment_id=?')
          .run('canceled', JSON.stringify(payment), t, paymentId)
      }
      db.prepare(
        `UPDATE preorders SET payment_status=?, updated_at=? WHERE id=? AND payment_status='pending'`,
      ).run('failed', t, orderId)
    })
    return { orderId, outcome: 'failed', reason: 'canceled' }
  }

  if (status !== 'succeeded' || payment.paid === false) {
    return { orderId, outcome: 'ignored', reason: `status_${status || 'unknown'}` }
  }

  // Уже применён: статусы не дублируем (webhook и сверка могут прийти несколько раз).
  const orderPaid = String(orderRow.payment_status ?? '') === 'paid'
  // F-12: отсутствие/битая сумма — не совпадение, а отказ до ручного разбора.
  const amountOk = paidRub != null && paidRub === expected

  if (!amountOk) {
    console.warn(`[payments] amount mismatch order=${orderId} payment=${paymentId} expected=${expected} paid=${paidRub}`)
    tx(db, () => {
      db.prepare('UPDATE preorder_payments SET status=?, paid_amount=?, raw=?, updated_at=? WHERE payment_id=?')
        .run('mismatch', paidRub, JSON.stringify(payment), t, paymentId)
      db.prepare(`UPDATE preorders SET payment_status='refund_needed', payment_id=?, updated_at=? WHERE id=?`)
        .run(paymentId, t, orderId)
    })
    // Деньги списаны, но заказ не соответствует сумме — нужен ручной возврат.
    return { orderId, outcome: 'failed', reason: 'amount_mismatch' }
  }
  if (orderPaid) {
    const primaryPaymentId = String(orderRow.payment_id ?? '')
    if (primaryPaymentId && primaryPaymentId === paymentId) {
      if (stored) {
        db.prepare('UPDATE preorder_payments SET status=?, paid_amount=?, updated_at=? WHERE payment_id=?')
          .run('succeeded', paidRub, t, paymentId)
      }
      return { orderId, outcome: 'paid', reason: 'already_paid' }
    }
    // Второй успешный платёж по уже оплаченному заказу: деньги списаны повторно.
    // Заказ оставляем оплаченным, а лишний платёж помечаем на возврат.
    tx(db, () => {
      if (stored) {
        db.prepare('UPDATE preorder_payments SET status=?, paid_amount=?, raw=?, updated_at=? WHERE payment_id=?')
          .run('refund_needed', paidRub, JSON.stringify(payment), t, paymentId)
      } else {
        db.prepare(`INSERT OR REPLACE INTO preorder_payments(payment_id, order_id, status, amount, paid_amount, confirmation_url, idempotence_key, raw, created_at, updated_at)
          VALUES(?, ?, 'refund_needed', ?, ?, NULL, NULL, ?, ?, ?)`)
          .run(paymentId, orderId, expected, paidRub, JSON.stringify(payment), t, t)
      }
    })
    console.warn(`[payments] duplicate successful payment order=${orderId} payment=${paymentId} primary=${primaryPaymentId || '-'} — нужен возврат`)
    return { orderId, outcome: 'failed', reason: 'duplicate_payment' }
  }

  const curStatus = String(orderRow.status)
  const dead = ['cancelled', 'rejected', 'expired'].includes(curStatus)
  tx(db, () => {
    if (stored) {
      db.prepare('UPDATE preorder_payments SET status=?, paid_amount=?, raw=?, updated_at=? WHERE payment_id=?')
        .run(dead ? 'succeeded_late' : 'succeeded', paidRub, JSON.stringify(payment), t, paymentId)
    }
    if (dead) {
      // Оплата пришла после отмены/истечения: заказ не воскрешаем, деньги — на ручной возврат.
      db.prepare(`UPDATE preorders SET payment_status='refund_needed', paid_at=?, paid_amount=?, payment_id=?, updated_at=? WHERE id=?`)
        .run(t, paidRub ?? expected, paymentId, t, orderId)
      return
    }
    // Оплаченный заказ сразу уходит в работу: касса видит его в /orders/active как accepted.
    if (curStatus === 'draft') transitionStatus(db, orderId, 'accepted')
    db.prepare(
      `UPDATE preorders SET payment_method='online', payment_status='paid', paid_at=?, paid_amount=?,
              payment_id=?, updated_at=? WHERE id=?`,
    ).run(t, paidRub ?? expected, paymentId, t, orderId)
  })
  if (dead) {
    console.warn(`[payments] paid after ${curStatus} order=${orderId} payment=${paymentId} — нужен возврат`)
    return { orderId, outcome: 'failed', reason: 'paid_after_close' }
  }
  extendHold(db, orderId)
  return { orderId, outcome: 'paid' }
}

/**
 * Сверка «оплатил, а webhook не дошёл»: гость открыл заказ — сервер спрашивает ЮKassa сам.
 * Троттлинг 5 с на заказ, чтобы экран статуса (опрос раз в 5 с) не долбил API.
 */
const SYNC_MIN_INTERVAL_MS = 5000
const lastSyncAt = new Map<string, number>()

export async function syncPendingPayment(
  db: Db,
  orderId: string,
  fetchPayment: (paymentId: string) => Promise<YkPayment>,
): Promise<ApplyResult | null> {
  ensurePaymentTables(db)
  const row = db.prepare('SELECT payment_status, payment_id FROM preorders WHERE id=?').get(orderId) as
    | { payment_status: string | null; payment_id: string | null }
    | undefined
  if (!row?.payment_id || String(row.payment_status ?? '') !== 'pending') return null
  const last = lastSyncAt.get(orderId) ?? 0
  if (Date.now() - last < SYNC_MIN_INTERVAL_MS) return null
  lastSyncAt.set(orderId, Date.now())
  try {
    const payment = await fetchPayment(String(row.payment_id))
    return applyPaymentResult(db, payment)
  } catch (e) {
    console.warn('[payments] sync failed', orderId, String((e as Error)?.message ?? e).slice(0, 120))
    return null
  }
}

/** Return URL для гостя: страница корзины/заказа, куда ЮKassa вернёт после оплаты. */
export function returnUrlFor(orderId: string): string {
  const base = (config.publicBaseUrl || '').replace(/\/+$/, '')
  const path = `/cart?order=${encodeURIComponent(orderId)}&paid=1`
  // Без PUBLIC_BASE_URL ЮKassa не примет относительный адрес — отдаём как есть, ошибка будет видна в логах.
  return base ? `${base}${path}` : path
}

/** Публичный статус оплаты для PWA/кассы (в OrderOut). */
export function paymentInfo(db: Db, orderId: string): {
  method: 'cash' | 'online' | null
  status: OrderPaymentStatus | null
  paymentId: string | null
  confirmationUrl: string | null
  paidAt: string | null
} {
  const row = db.prepare('SELECT payment_method, payment_status, payment_id, paid_at FROM preorders WHERE id=?').get(orderId) as
    | { payment_method: string | null; payment_status: string | null; payment_id: string | null; paid_at: number | null }
    | undefined
  const method = row?.payment_method === 'online' ? 'online' : row?.payment_method === 'cash' ? 'cash' : null
  const status = ['pending', 'paid', 'failed', 'refund_needed'].includes(String(row?.payment_status))
    ? (String(row?.payment_status) as OrderPaymentStatus)
    : null
  const paymentId = row?.payment_id ? String(row.payment_id) : null
  const confirmationUrl = paymentId ? paymentRow(db, paymentId)?.confirmationUrl ?? null : null
  return {
    method,
    status,
    paymentId,
    confirmationUrl: status === 'pending' ? confirmationUrl : null,
    paidAt: row?.paid_at ? iso(Number(row.paid_at)) : null,
  }
}

/** Тесты и ручной разбор: все платежи заказа. */
export function listPayments(db: Db, orderId: string): PaymentRow[] {
  ensurePaymentTables(db)
  const rows = db.prepare('SELECT payment_id FROM preorder_payments WHERE order_id=? ORDER BY created_at').all(orderId) as {
    payment_id: string
  }[]
  return rows.map((r) => paymentRow(db, String(r.payment_id))!).filter(Boolean)
}
