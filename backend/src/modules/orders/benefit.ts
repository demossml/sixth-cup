/**
 * Бонус гостя в предзаказе: подарок / ваучер / кэшбэк.
 *
 * Правила (продуктовые, зафиксированы):
 *  • одно правило за раз — подарок ИЛИ ваучер ИЛИ кэшбэк;
 *  • подарок списывает один самый дорогой напиток, у которого `free_eligible = 1`;
 *  • ваучер `percent` даёт скидку в процентах от суммы позиций, `fixed` — фиксированную сумму
 *    (в БД хранится в копейках, в расчёте — в рублях);
 *  • кэшбэк — не больше остатка и не больше суммы заказа;
 *  • расчёт всегда серверный, PWA только показывает; касса применяет по `sc.ord`
 *    (резерв лояльности привязан к заказу, скидку в APK никто не считает).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type Database from 'better-sqlite3'
import { activeVouchers, todayDay } from '../vouchers/service'
import { freeEarned } from '../loyalty/rules'
import { config } from '../../config'
import { ModifierError, modifierInputs, resolveItemModifiers } from './pricing'
import { AvailabilityError, assertProductSellableAtStores, assertStoreSellable, storeUuidsOf } from './availability'
import { ensureOffersTables } from '../payments/offers'
import { getActiveSubscription } from '../payments/subscriptions'

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => Record<string, unknown> | undefined
    all: (...args: unknown[]) => Record<string, unknown>[]
    run: (...args: unknown[]) => { changes: number }
  }
  /** Есть у better-sqlite3; в тестовых обёртках может отсутствовать. */
  transaction?: <T>(fn: () => T) => () => T
}

export type BenefitKind = 'gift' | 'voucher' | 'cashback'
export type BenefitIn = { kind: BenefitKind; voucherId?: number | null } | null

export type BenefitOut = { kind: BenefitKind; title: string; amountRub: number; voucherId?: number | null }
export type AutoBenefit = { kind: 'offer' | 'pass'; title: string; amountRub: number; ref: string }

export type QuoteItem = { productId: string; quantity: number; unitPriceEstimate: number; sum: number }

export type QuoteAvailable = {
  gift: boolean
  cashbackRub: number
  vouchers: { id: number; title: string; kind: 'p' | 'f'; value: number; expiresDay: number }[]
}

export type QuoteResult = {
  ok: true
  items: QuoteItem[]
  subtotal: number
  discount: number
  total: number
  benefit: BenefitOut | null
  autoBenefit: AutoBenefit | null
  available: QuoteAvailable
  /** Подпись расчёта: заказ принимается только с актуальным quote. */
  quoteToken: string
  expiresAt: string
}

const nowSec = () => Math.floor(Date.now() / 1000)
const round = (n: number) => Math.round(n)

export class BenefitError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

type ProductRow = { id: number; name: string; price: number; free_eligible: number | null; available: number }

function productOf(db: Db, id: string): ProductRow | undefined {
  return db.prepare('SELECT id, name, price, free_eligible, available FROM products WHERE id=? OR cast(id as text)=?')
    .get(Number(id) || -1, String(id)) as ProductRow | undefined
}

/** Модификатор в позиции: одна запись = одно добавление (как в `cart.modifiers`). */
export type QuoteItemIn = {
  productId: string
  quantity: number
  volumeId?: string | null
  /** Молоко/сиропы/топпинги: id опции схемы, как в `/api/directory/config`. */
  modifiers?: Array<{ modifierId: string | number; groupKey?: string | null }>
  /** Обязательный выбор без цены: отдельно от платных добавок. */
  choices?: Array<{ schemeId?: number | null; optionId: string | number }>
}

/**
 * Сумма и позиции для quote: цена SKU + платные опции по тому же резолверу, что и создание заказа.
 * Один расчёт на оба пути — корзина и заказ не могут разойтись (B-07).
 */
function priceItems(db: Db, items: QuoteItemIn[], storeId?: number, strict = false): QuoteItem[] {
  // H-01: товар должен продаваться именно в этой точке, а не только быть available.
  const storeUuids = storeId != null ? storeUuidsOf(db, storeId) : []
  return items.map((it) => {
    const skuId = it.volumeId ?? it.productId
    const p = productOf(db, String(skuId))
    if (!p || Number(p.available) === 0) {
      throw new BenefitError('product_unavailable', `Позиция недоступна: ${skuId}`)
    }
    try {
      assertProductSellableAtStores(db, p.id, storeUuids)
    } catch (e) {
      if (e instanceof AvailabilityError) throw new BenefitError(e.code, e.message)
      throw e
    }
    const quantity = Math.max(1, Math.min(99, Number(it.quantity) || 1))
    let unitPriceEstimate = Number(p.price) || 0
    try {
      unitPriceEstimate = resolveItemModifiers(
        db as never,
        Number(p.id),
        Number(p.price) || 0,
        modifierInputs({
          modifiers: (it.modifiers ?? []).map((m) => ({ modifierId: m.modifierId, groupKey: m.groupKey ?? null })),
          choices: it.choices ?? [],
        }),
        strict,
      ).unitPrice
    } catch (e) {
      // Цена добавки не резолвится (чужая схема) — это ошибка клиента, а не «повезло».
      // Код сохраняем: клиенту важно отличие «чужой выбор» от «превысил лимит».
      if (e instanceof ModifierError) throw new BenefitError(e.code, e.message)
      throw e
    }
    return { productId: String(skuId), quantity, unitPriceEstimate, sum: unitPriceEstimate * quantity }
  })
}

function userOf(db: Db, userId: number): { id: number; card_id: string; cashback_balance: number } | undefined {
  return db.prepare('SELECT id, card_id, cashback_balance FROM users WHERE id=?').get(userId) as
    | { id: number; card_id: string; cashback_balance: number }
    | undefined
}

/** Доступные правила для карточки корзины. */
export function benefitAvailable(db: Db, userId: number): QuoteAvailable {
  const user = userOf(db, userId)
  if (!user) return { gift: false, cashbackRub: 0, vouchers: [] }
  const card = db.prepare('SELECT paid_total, free_used FROM cards WHERE user_id=?').get(userId) as
    | { paid_total: number; free_used: number }
    | undefined
  const gift = !config.loyaltyBonusMode && Math.max(0, freeEarned(card?.paid_total ?? 0) - (card?.free_used ?? 0)) > 0
  const vouchers = activeVouchers(userId).map(([id, kind, value, expiresDay]) => {
    const row = db.prepare('SELECT title FROM vouchers WHERE id=?').get(id) as { title: string } | undefined
    return { id, title: row?.title ?? 'Ваучер', kind, value, expiresDay }
  })
  return { gift, cashbackRub: Math.floor((Number(user.cashback_balance) || 0) / 100), vouchers }
}

function voucherTitle(db: Db, id: number): string {
  const row = db.prepare('SELECT title FROM vouchers WHERE id=?').get(id) as { title: string } | undefined
  return row?.title ?? 'Ваучер'
}

/** Скидка от выбранного правила. `null` — без бонуса. */
function applyBenefit(
  db: Db,
  userId: number,
  items: QuoteItem[],
  benefit: BenefitIn,
  subtotal: number,
  available: QuoteAvailable,
): { discount: number; benefit: BenefitOut | null } {
  if (!benefit) return { discount: 0, benefit: null }
  if (benefit.kind === 'gift') {
    if (!available.gift) throw new BenefitError('benefit_not_available', 'Подарок пока недоступен')
    let best: ProductRow | null = null
    let bestPrice = 0
    for (const it of items) {
      const p = productOf(db, it.productId)
      if (!p || Number(p.free_eligible) !== 1) continue
      // F-27: подарок — позиция целиком, включая платные модификаторы (молоко/сироп).
      const price = Math.max(0, Number(it.unitPriceEstimate) || 0)
      if (!best || price > bestPrice) { best = p; bestPrice = price }
    }
    if (!best) throw new BenefitError('benefit_not_available', 'В заказе нет позиции, которая может быть подарком')
    const amountRub = Math.min(subtotal, bestPrice)
    return { discount: amountRub, benefit: { kind: 'gift', title: `Подарок: ${best.name}`, amountRub } }
  }
  if (benefit.kind === 'voucher') {
    const id = Number(benefit.voucherId)
    const v = available.vouchers.find((x) => x.id === id)
    if (!v) throw new BenefitError('benefit_stale', 'Ваучер больше недоступен — обновите корзину')
    const amountRub = v.kind === 'p' ? round((subtotal * v.value) / 100) : Math.min(subtotal, Math.round(v.value))
    return { discount: Math.min(subtotal, amountRub), benefit: { kind: 'voucher', title: voucherTitle(db, id), amountRub: Math.min(subtotal, amountRub), voucherId: id } }
  }
  if (benefit.kind === 'cashback') {
    if (available.cashbackRub <= 0) throw new BenefitError('benefit_not_available', 'Кэшбэка пока нет')
    const amountRub = Math.min(subtotal, available.cashbackRub)
    return { discount: amountRub, benefit: { kind: 'cashback', title: 'Кэшбэк', amountRub } }
  }
  throw new BenefitError('bad_request', 'Неизвестный бонус')
}

// —— Подпись расчёта ——

const secret = () => config.orderQrSecret || config.jwtSecret

export type QuotePayload = {
  v: 1
  t: 'q'
  uid: number
  storeId: number
  subtotal: number
  discount: number
  total: number
  benefit: BenefitOut | null
  autoBenefit?: AutoBenefit | null
  items: { productId: string; quantity: number; unitPriceEstimate: number }[]
  exp: number
  nonce: string
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url')

function sign(data: string): string {
  return createHmac('sha256', secret()).update(data).digest('base64url')
}

export function signQuote(payload: QuotePayload): string {
  const body = b64(JSON.stringify(payload))
  return `q1.${body}.${sign(body)}`
}

export function readQuote(token: string): QuotePayload | null {
  const parts = String(token || '').split('.')
  if (parts.length !== 3 || parts[0] !== 'q1') return null
  const [, body, sig] = parts
  const expected = sign(body)
  if (sig.length !== expected.length) return null
  try {
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as QuotePayload
    if (payload.t !== 'q' || payload.exp < nowSec()) return null
    return payload
  } catch {
    return null
  }
}

/** Расчёт корзины: сумма, скидка по выбранному бонусу и подписанный quote. */

/** Автоматически выбирает лучший доступный бонус: активный claimed-оффер или кофе-пасс. */
function autoBenefitFor(db: Db, userId: number, items: QuoteItem[], subtotal: number): AutoBenefit | null {
  const candidates: AutoBenefit[] = []
  try {
    ensureOffersTables(db as unknown as Parameters<typeof ensureOffersTables>[0])
    const t = nowSec()
    const rows = db.prepare(`SELECT co.claim_code AS ref, o.title, o.discount_type AS discountType, o.value, o.min_amount_rub AS minRub
      FROM customer_offers co JOIN offers o ON o.id=co.offer_id
      WHERE co.user_id=? AND co.status='claimed' AND o.active=1 AND o.discount_type IN ('percent','fixed')
        AND (o.starts_at IS NULL OR o.starts_at<=?) AND (o.ends_at IS NULL OR o.ends_at>=?)
        AND (co.expires_at IS NULL OR co.expires_at>?)
      ORDER BY co.id DESC`).all(userId, t, t, t) as { ref: string; title: string; discountType: string; value: number; minRub: number }[]
    for (const row of rows) {
      if (subtotal < Number(row.minRub ?? 0)) continue
      const raw = row.discountType === 'percent' ? Math.round((subtotal * Number(row.value || 0)) / 100) : Math.round(Number(row.value || 0))
      const amount = Math.max(0, Math.min(subtotal, raw))
      if (amount > 0) candidates.push({ kind: 'offer', title: `Оффер: ${row.title}`, amountRub: amount, ref: String(row.ref) })
    }
  } catch { /* offers table may not exist on old DB */ }
  try {
    if (!config.loyaltyBonusMode) {
      const sub = getActiveSubscription(db as unknown as Parameters<typeof getActiveSubscription>[0], userId)
      if (sub && sub.status === 'active') {
        const plan = db.prepare('SELECT daily_limit AS dailyLimit, drinks_limit AS drinksLimit FROM subscription_plans WHERE id=?').get(Number(sub.planId)) as { dailyLimit: number; drinksLimit: number } | undefined
        const day = new Date().toISOString().slice(0, 10)
        const usedDay = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND day_key=?').get(sub.id, day) as { n: number }).n)
        const periodUsed = Number((db.prepare('SELECT COUNT(*) AS n FROM subscription_redemptions WHERE subscription_id=? AND redeemed_at>=?').get(sub.id, Number(sub.startedAt ?? 0)) as { n: number }).n)
        if (usedDay < Number(plan?.dailyLimit ?? 1) && periodUsed < Number(plan?.drinksLimit ?? 0)) {
          let unit = 0
          for (const it of items) {
            const p = productOf(db, it.productId)
            if (!p || Number(p.free_eligible) !== 1) continue
            unit = Math.max(unit, Number(it.unitPriceEstimate) || 0)
          }
          const amount = Math.max(0, Math.min(subtotal, unit))
          if (amount > 0) candidates.push({ kind: 'pass', title: 'Кофе-пасс: напиток включён', amountRub: amount, ref: String(sub.paymentRef) })
        }
      }
    }
  } catch { /* subscriptions table may not exist */ }
  return candidates.sort((a, b) => b.amountRub - a.amountRub)[0] ?? null
}

export function quoteOrder(
  db: Db,
  opts: {
    userId: number
    storeId: number
    items: QuoteItemIn[]
    benefit: BenefitIn
    ttlSec?: number
    strict?: boolean
  },
): QuoteResult {
  if (!opts.items?.length) throw new BenefitError('empty_items', 'Корзина пуста')
  // H-01: закрытая организация/несуществующая точка — сразу отказ, а не «заказ в никуда».
  try {
    assertStoreSellable(db, opts.storeId)
  } catch (e) {
    if (e instanceof AvailabilityError) throw new BenefitError(e.code, e.message)
    throw e
  }
  const items = priceItems(db, opts.items, opts.storeId, opts.strict === true)
  const subtotal = items.reduce((s, it) => s + it.sum, 0)
  const available = benefitAvailable(db, opts.userId)
  const selected = applyBenefit(db, opts.userId, items, opts.benefit, subtotal, available)
  const autoBenefit = !opts.benefit ? autoBenefitFor(db, opts.userId, items, subtotal) : null
  const discount = Math.min(subtotal, selected.discount + (autoBenefit?.amountRub ?? 0))
  const benefit = selected.benefit
  const total = Math.max(0, subtotal - discount)
  const ttl = Math.max(60, Math.min(1800, opts.ttlSec ?? 600))
  const exp = nowSec() + ttl
  const quoteToken = signQuote({
    v: 1,
    t: 'q',
    uid: opts.userId,
    storeId: opts.storeId,
    subtotal,
    discount,
    total,
    benefit,
    autoBenefit,
    items: items.map((i) => ({ productId: i.productId, quantity: i.quantity, unitPriceEstimate: i.unitPriceEstimate })),
    exp,
    nonce: randomBytes(6).toString('base64url'),
  })
  return {
    ok: true,
    items,
    subtotal,
    discount,
    total,
    benefit,
    autoBenefit,
    available,
    quoteToken,
    expiresAt: new Date(exp * 1000).toISOString(),
  }
}

/**
 * Резерв льгот под заказ: одна запись в `loyalty_reservations`, привязанная к заказу
 * через `preorders.reservation_id`. Касса потребит её по `sc.ord`.
 */
export function reserveForOrder(
  db: Db,
  opts: { userId: number; storeId: number; benefit: BenefitOut | null; total: number },
): string | null {
  if (!opts.benefit) return null
  const user = userOf(db, opts.userId)
  if (!user) return null
  const storeUuid = (
    db.prepare('SELECT store_uuid FROM evotor_stores WHERE local_store_id=? LIMIT 1').get(opts.storeId) as
      | { store_uuid: string }
      | undefined
  )?.store_uuid ?? null
  const t = nowSec()
  const ttl = Math.max(60, config.reservationTtlSec || 600)
  const id = 'R-' + randomBytes(9).toString('base64url')
  const work = () => {
    // В таблице один активный резерв на карту (partial UNIQUE). Истёкшие закрываем;
    // живой резерв без активного заказа — orphan от прошлой попытки, освобождаем;
    // живой резерв активного заказа не отбираем.
    const active = db.prepare(`SELECT id, expires_at FROM loyalty_reservations WHERE card_id=? AND status='RESERVED' LIMIT 1`)
      .get(user.card_id) as { id: string; expires_at: number } | undefined
    if (active) {
      if (Number(active.expires_at) <= t) {
        db.prepare(`UPDATE loyalty_reservations SET status='EXPIRED' WHERE id=?`).run(active.id)
      } else {
        const orderRef = db.prepare(`SELECT id FROM preorders WHERE reservation_id=? AND status IN ('draft','accepted','cooking','ready') LIMIT 1`).get(active.id)
        if (orderRef) throw new BenefitError('reservation_busy', 'У гостя уже есть активный зарезервированный заказ')
        db.prepare(`UPDATE loyalty_reservations SET status='EXPIRED' WHERE id=?`).run(active.id)
      }
    }
    const free = !config.loyaltyBonusMode && opts.benefit?.kind === 'gift' ? 1 : 0
    const cashback = opts.benefit?.kind === 'cashback' ? Math.min(Number(user.cashback_balance) || 0, opts.benefit.amountRub * 100) : 0
    const voucherIds = opts.benefit?.kind === 'voucher' && opts.benefit.voucherId ? JSON.stringify([opts.benefit.voucherId]) : '[]'
    db.prepare(
      `INSERT INTO loyalty_reservations(id,card_id,benefit_free,benefit_cb,benefit_voucher_ids,store_uuid,device_uuid,status,created_at,expires_at)
       VALUES(?,?,?,?,?,?,NULL,'RESERVED',?,?)`,
    ).run(id, user.card_id, free, cashback, voucherIds, storeUuid, t, t + ttl)
  }
  if (db.transaction) db.transaction(work)()
  else work()
  return id
}

/** Освободить резерв отменённого/истёкшего заказа (льгота возвращается гостю). */
export function releaseReservation(db: Db, reservationId: string | null | undefined): void {
  if (!reservationId) return
  db.prepare(`UPDATE loyalty_reservations SET status='EXPIRED' WHERE id=? AND status='RESERVED'`).run(reservationId)
}

/**
 * Продлить резерв под окно онлайн-оплаты: пока гость платит, скидка не должна «сгореть»
 * (базовый TTL резерва — 90 с, а страница оплаты у гостя живёт до истечения заказа).
 * Продлеваем только вперёд и только у живого резерва.
 */
export function extendReservation(db: Db, reservationId: string | null | undefined, untilSec: number): void {
  if (!reservationId) return
  const until = Math.max(nowSec() + 60, Math.floor(Number(untilSec) || 0))
  db.prepare(
    `UPDATE loyalty_reservations SET expires_at=? WHERE id=? AND status='RESERVED' AND expires_at < ?`,
  ).run(until, reservationId, until)
}

/** Расшифровать `benefit_json`, сохранённый в заказе. */
export function parseBenefit(raw: unknown): BenefitOut | null {
  if (!raw) return null
  try {
    const b = JSON.parse(String(raw)) as Record<string, unknown>
    if (!b || typeof b !== 'object' || !b.kind) return null
    const rawKind = String(b.kind)
    const kind: BenefitKind | null = rawKind === 'gift' || rawKind === 'pass' ? 'gift'
      : rawKind === 'voucher' || rawKind === 'offer' ? 'voucher'
        : rawKind === 'cashback' ? 'cashback' : null
    if (!kind) return null
    const voucherId = kind === 'voucher' && b.voucherId != null && Number.isFinite(Number(b.voucherId)) ? Number(b.voucherId) : null
    return { kind, title: String(b.title ?? ''), amountRub: Number(b.amountRub) || 0, voucherId }
  } catch {
    return null
  }
}

export const benefitInternals = { priceItems, applyBenefit, autoBenefitFor, todayDay }
