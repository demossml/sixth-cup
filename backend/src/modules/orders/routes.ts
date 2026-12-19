import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { config } from '../../config'
import { requireAuth, type AuthEnv } from '../../middleware/auth'
import type { DeviceEnv } from '../../middleware/device'
import { deviceStoreAuth } from '../../middleware/deviceStore'
import {
  activeBan,
  cancelDraft,
  createDraftOrder,
  findIdempotentOrder,
  ensurePreorderTables,
  getOrder,
  getOrderByCode,
  listActive,
  markPaid,
  markOrderArriving,
  markPickedUp,
  rejectOrder,
  setOrderEta,
  transitionStatus,
} from './service'
import { allowRequest } from '../../lib/rateLimit'
import { ensurePaymentTables, returnUrlFor, startOnlinePayment, syncPendingPayment } from '../payments/service'
import { createYkPayment, createYkQrPayment, fetchYkPayment, yookassaConfigured } from '../payments/yookassa'
import { attachQrProvider, cancelQrPaymentSession, createQrPaymentSession, getQrPaymentSession, markQrPaymentPaid } from '../payments/qrPayments'
import { buildCardProof } from '../loyalty/proof'
import { walletStatus, googleWalletSaveUrl } from '../payments/wallet'
import { cancelSubscription, confirmSubscription, createSubscription, getActiveSubscription, listSubscriptionPlans, redeemSubscription } from '../payments/subscriptions'
import { claimOffer, listOffersForUser, redeemOffer } from '../payments/offers'
import { loyaltyProgress } from '../payments/loyaltyLevels'
import { experimentsForUser } from '../admin/experiments'
import { joinDrop, listDrops } from '../payments/drops'
import { cancelGiftCard, confirmGiftCard, createGiftCard, getGiftCard, listGiftCards, redeemGiftCard } from '../payments/giftCards'
import { bad } from '../../lib/errors'
import type { CreateOrderBody, ItemIn, PreorderStatus } from './types'
import { BenefitError, benefitAvailable, parseBenefit, quoteOrder, readQuote, releaseReservation, reserveForOrder } from './benefit'

type Env = AuthEnv

type Db = Parameters<typeof createDraftOrder>[0]

/** `db` в проекте — единый экземпляр better-sqlite3, поэтому передаём его напрямую. */
const dbOf = (_c: unknown): Db => db as unknown as Db

/**
 * QR-код заказа подписывается отдельным секретом (ORDER_QR_SECRET) или общим JWT_SECRET.
 * Пустой секрет в проде означает предсказуемые подписи — валидация конфига ловит это при старте.
 */
const secretOf = () => config.orderQrSecret || config.jwtSecret

/**
 * H-03: публичные эндпоинты заказов принимают только ограниченное по форме тело.
 * Клиент присылает выбор опций — всё остальное (цены, названия) считает сервер.
 * `.passthrough()` сохраняет совместимость: лишние поля не валят запрос, но размер
 * и количество элементов ограничены.
 */
const idLike = z.union([z.string().min(1).max(64), z.number()])
const itemSchema = z.object({
  productId: idLike,
  volumeId: idLike.nullish(),
  quantity: z.number().int().min(0).max(99).optional(),
  modifiers: z.array(z.object({
    modifierId: z.union([z.string().min(1).max(64), z.number().int()]),
    groupKey: z.string().max(32).nullish(),
  })).max(20).optional(),
  choices: z.array(z.object({
    schemeId: z.number().int().nullish(),
    optionId: z.union([z.string().min(1).max(64), z.number().int()]),
  })).max(10).optional(),
}).passthrough()

const storeIdSchema = z.union([z.number().int().positive(), z.string().min(1).max(12)])

const quoteSchema = z.object({
  storeId: storeIdSchema,
  // Пустую корзину пропускаем к сервису: он отвечает бизнес-кодом `empty_items`.
  items: z.array(itemSchema).max(50),
  benefit: z.union([
    z.object({ kind: z.enum(['gift', 'voucher', 'cashback']), voucherId: z.number().int().nullish() }),
    z.null(),
  ]).optional(),
}).passthrough()

const createSchema = z.object({
  storeId: storeIdSchema,
  items: z.array(itemSchema).max(50),
  cardId: z.string().max(64).nullish(),
  quoteToken: z.string().max(2000).nullish(),
  /** Drinkit: выбранный способ оплаты на витрине. Старые клиенты поле не присылают. */
  paymentChannel: z.enum(['card', 'sbp']).nullish(),
}).passthrough()

const templateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  storeId: storeIdSchema,
  items: z.array(itemSchema).min(1).max(50),
  cart: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
}).passthrough()

function ensureTemplateTable(dbx: Db) {
  dbx.exec(`CREATE TABLE IF NOT EXISTS customer_order_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL DEFAULT 'Любимый заказ',
    store_id INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`)
}
function templateOut(r: { id: number; name: string; store_id: number; payload_json: string; created_at: number; updated_at: number }) {
  let payload: Record<string, unknown> = {}
  try { payload = JSON.parse(r.payload_json) as Record<string, unknown> } catch { /* ignore */ }
  return { id: r.id, name: r.name, storeId: r.store_id, items: payload.items ?? [], cart: payload.cart ?? [], createdAt: r.created_at, updatedAt: r.updated_at }
}

/** Тело заказа небольшое: 64 КБ с запасом покрывает 50 позиций с опциями. */
const guestBodyLimit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ ok: false, error: 'payload_too_large' }, 413),
})

/**
 * Заказы гостя привязаны к пользователю: без JWT нельзя ни создать заказ, ни прочитать чужой.
 * Это же требование делает возможным бан за невыкуп (нужен стабильный идентификатор гостя).
 */
export const orderGuestRoutes = new Hono<Env>()

orderGuestRoutes.use('*', guestBodyLimit)
orderGuestRoutes.use('*', requireAuth)

const ACTIVE_STATUSES_SQL = `('draft','accepted','cooking','ready')`

/**
 * Активный заказ: ещё не завершён, либо оплачен, но гость не нажал «Я забрал».
 * Кандидатов прогоняем через loadOrder: истёкшие/готовые по таймеру заказы
 * должны потерять статус «активный» до того, как мы ответим гостю.
 */
function findActiveOrderId(userId: number): string | null {
  const rows = db.prepare(
    `SELECT id FROM preorders
      WHERE guest_user_id = ? AND (status IN ${ACTIVE_STATUSES_SQL} OR (status = 'paid' AND picked_up_at IS NULL))
      ORDER BY created_at DESC LIMIT 10`,
  ).all(userId) as { id: string }[]
  for (const r of rows) {
    const order = getOrder(dbOf(null), String(r.id))
    if (!order) continue
    if (['draft', 'accepted', 'cooking', 'ready'].includes(order.status)) return order.id
    if (order.status === 'paid' && !order.pickedUpAt) return order.id
  }
  return null
}

/**
 * Заказ доступен только своему гостю (P1-4).
 * Заказ без `guest_user_id` (создан кассой/админом) гостю недоступен вообще: раньше
 * такой заказ мог открыть любой, кто узнал uuid.
 */
function ownedOrder(id: string, userId: number) {
  const row = db.prepare('SELECT guest_user_id AS uid FROM preorders WHERE id = ?').get(id) as
    | { uid: number | null }
    | undefined
  if (!row?.uid || Number(row.uid) !== userId) return null
  return getOrder(dbOf(null), id)
}

/**
 * Расчёт корзины: сумма позиций, скидка по выбранному бонусу и подписанный quote.
 * PWA только показывает цифры; заказ принимается с этим же quote (иначе `quote_stale`).
 */
orderGuestRoutes.post('/quote', zValidator('json', quoteSchema), async (c) => {
  ensurePreorderTables(dbOf(c))
  const strict = c.req.header('X-Contract-Version') === '2' || String((c.req.valid('json') as { contractVersion?: unknown }).contractVersion ?? '') === '2'

  const userId = c.get('userId')
  // Расчёт корзины — самый частый вызов PWA; ограничиваем, чтобы им нельзя было нагрузить БД (P2-9).
  if (!allowRequest(`quote:${userId}`, 120, 60_000)) throw bad('Слишком много запросов. Попробуйте позже.', 429)
  const body = c.req.valid('json') as {
    storeId?: number | string
    items?: ItemIn[]
    benefit?: { kind: 'gift' | 'voucher' | 'cashback'; voucherId?: number | null } | null
  }
  try {
    const q = quoteOrder(dbOf(c), {
      userId,
      storeId: Number(body.storeId),
      items: body.items ?? [],
      benefit: body.benefit ?? null,
      strict,
    })
    return c.json(q)
  } catch (e) {
    if (e instanceof BenefitError) return c.json({ ok: false, error: e.code, message: e.message }, e.code === 'bad_request' ? 400 : 409)
    throw e
  }
})

orderGuestRoutes.get('/templates', (c) => {
  ensurePreorderTables(dbOf(c)); ensureTemplateTable(dbOf(c))
  const rows = dbOf(c).prepare(`SELECT id, name, store_id, payload_json, created_at, updated_at FROM customer_order_templates WHERE user_id=? ORDER BY updated_at DESC LIMIT 20`).all(c.get('userId')) as Array<{ id: number; name: string; store_id: number; payload_json: string; created_at: number; updated_at: number }>
  return c.json({ ok: true, templates: rows.map(templateOut) })
})

orderGuestRoutes.post('/templates', zValidator('json', templateSchema), (c) => {
  ensurePreorderTables(dbOf(c)); ensureTemplateTable(dbOf(c))
  const p = c.req.valid('json') as { name?: string; storeId: number | string; items: unknown[]; cart?: unknown[] }
  const userId = c.get('userId'); const t = Math.floor(Date.now() / 1000)
  const name = (p.name || 'Любимый заказ').trim().slice(0, 80)
  const payload = JSON.stringify({ storeId: Number(p.storeId), items: p.items, cart: p.cart ?? [] })
  dbOf(c).prepare(`INSERT INTO customer_order_templates(user_id,name,store_id,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?)`).run(userId, name, Number(p.storeId), payload, t, t)
  const id = Number((dbOf(c).prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  const row = dbOf(c).prepare(`SELECT id,name,store_id,payload_json,created_at,updated_at FROM customer_order_templates WHERE id=?`).get(id) as { id: number; name: string; store_id: number; payload_json: string; created_at: number; updated_at: number }
  return c.json({ ok: true, template: templateOut(row) }, 201)
})

orderGuestRoutes.put('/templates/:id', zValidator('json', z.object({ name: z.string().trim().min(1).max(80) })), (c) => {
  ensurePreorderTables(dbOf(c)); ensureTemplateTable(dbOf(c))
  const p = c.req.valid('json')
  const r = dbOf(c).prepare(`UPDATE customer_order_templates SET name=?, updated_at=? WHERE id=? AND user_id=?`).run(p.name, Date.now(), Number(c.req.param('id')), c.get('userId'))
  if (!r.changes) return c.json({ ok: false, error: 'not_found' }, 404)
  const row = dbOf(c).prepare(`SELECT id,name,store_id,payload_json,created_at,updated_at FROM customer_order_templates WHERE id=? AND user_id=?`).get(Number(c.req.param('id')), c.get('userId')) as { id: number; name: string; store_id: number; payload_json: string; created_at: number; updated_at: number }
  return c.json({ ok: true, template: templateOut(row) })
})

orderGuestRoutes.delete('/templates/:id', (c) => {
  ensurePreorderTables(dbOf(c)); ensureTemplateTable(dbOf(c))
  const r = dbOf(c).prepare(`DELETE FROM customer_order_templates WHERE id=? AND user_id=?`).run(Number(c.req.param('id')), c.get('userId'))
  return c.json({ ok: true, deleted: r.changes })
})

orderGuestRoutes.post('/templates/:id/revalidate', (c) => {
  ensurePreorderTables(dbOf(c)); ensureTemplateTable(dbOf(c))
  const row = dbOf(c).prepare(`SELECT id,name,store_id,payload_json,created_at,updated_at FROM customer_order_templates WHERE id=? AND user_id=?`).get(Number(c.req.param('id')), c.get('userId')) as { id: number; name: string; store_id: number; payload_json: string; created_at: number; updated_at: number } | undefined
  if (!row) return c.json({ ok: false, error: 'not_found', message: 'Шаблон не найден' }, 404)
  const tpl = templateOut(row)
  try {
    const quote = quoteOrder(dbOf(c), { userId: c.get('userId'), storeId: Number(tpl.storeId), items: tpl.items as ItemIn[], benefit: null, strict: true })
    return c.json({ ok: true, template: tpl, quote })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'template_stale', message: err.message || 'Заказ изменился — проверьте корзину', template: tpl }, 409)
  }
})

orderGuestRoutes.post('/', zValidator('json', createSchema), async (c) => {
  ensurePreorderTables(dbOf(c))
  const strict = c.req.header('X-Contract-Version') === '2' || String((c.req.valid('json') as { contractVersion?: unknown }).contractVersion ?? '') === '2'

  const userId = c.get('userId')
  const body = c.req.valid('json') as unknown as CreateOrderBody
  let pendingReservationId: string | null = null
  try {
    // Idempotency-Key проверяем ДО активного заказа: retry того же запроса должен получить свой заказ,
    // а не 409 «у вас уже есть активный заказ».
    const idempotencyKey = c.req.header('idempotency-key') ?? null
    const replay = findIdempotentOrder(dbOf(c), idempotencyKey, userId)
    if (replay) return c.json({ ok: true, order: replay, qrPayload: '' })

    // Один активный заказ: пока текущий не забран и не оплачен — второй создать нельзя.
    const activeId = findActiveOrderId(userId)
    if (activeId) {
      return c.json({
        ok: false,
        error: 'active_order_exists',
        message: 'У вас уже есть активный заказ. Заберите или отмените его.',
        activeOrderId: activeId,
      }, 409)
    }
    const ban = activeBan(dbOf(c), userId)
    if (ban) {
      return c.json({
        ok: false,
        error: 'preorder_banned',
        message: 'Прошлый заказ не был забран и оплачен. Новый заказ пока недоступен.',
        bannedUntil: new Date(ban.until * 1000).toISOString(),
      }, 403)
    }
    const withBenefit = body as CreateOrderBody & { quoteToken?: string | null }
    let benefitJson: string | null = null
    let quoteTotal: number | null = null
    let reservationId: string | null = null
    let autoBenefit: { kind: 'offer' | 'pass'; title: string; amountRub: number; ref: string } | null = null
    if (withBenefit.quoteToken) {
      const quote = readQuote(withBenefit.quoteToken)
      if (!quote || quote.uid !== userId) {
        return c.json({ ok: false, error: 'quote_stale', message: 'Расчёт устарел — обновите корзину' }, 409)
      }
      // Сумма позиций должна совпасть с quote: иначе цены/состав поменялись.
      const fresh = quoteOrder(dbOf(c), {
        userId,
        storeId: Number(body.storeId),
        items: body.items ?? [],
        benefit: quote.benefit ? { kind: quote.benefit.kind, voucherId: quote.benefit.voucherId ?? null } : null,
        strict,
      })
      // H-02: сверяем расчёт целиком, а не только сумму позиций.
      // Иначе подмеченный ранее quote с бо́льшим бонусом проходил при изменившейся скидке.
      if (
        fresh.subtotal !== quote.subtotal ||
        fresh.total !== quote.total ||
        fresh.discount !== quote.discount ||
        (fresh.benefit?.kind ?? null) !== (quote.benefit?.kind ?? null) ||
        (fresh.benefit?.voucherId ?? null) !== (quote.benefit?.voucherId ?? null) ||
        (fresh.autoBenefit?.kind ?? null) !== (quote.autoBenefit?.kind ?? null) ||
        (fresh.autoBenefit?.ref ?? null) !== (quote.autoBenefit?.ref ?? null) ||
        (fresh.autoBenefit?.amountRub ?? 0) !== (quote.autoBenefit?.amountRub ?? 0)
      ) {
        return c.json({ ok: false, error: 'quote_stale', message: 'Состав, цены или бонус изменились — обновите корзину' }, 409)
      }
      if (quote.benefit) {
        benefitJson = JSON.stringify(quote.benefit)
        quoteTotal = quote.total
        reservationId = reserveForOrder(dbOf(c), { userId, storeId: Number(body.storeId), benefit: quote.benefit, total: quote.total })
        pendingReservationId = reservationId
      } else if (quote.autoBenefit) {
        autoBenefit = quote.autoBenefit
        benefitJson = JSON.stringify(autoBenefit.kind === 'pass'
          ? { kind: 'gift', title: autoBenefit.title, amountRub: autoBenefit.amountRub }
          : { kind: 'voucher', title: autoBenefit.title, amountRub: autoBenefit.amountRub, voucherId: null })
        quoteTotal = quote.total
        if (autoBenefit.kind === 'pass') {
          reservationId = reserveForOrder(dbOf(c), {
            userId,
            storeId: Number(body.storeId),
            benefit: { kind: 'gift', title: autoBenefit.title, amountRub: autoBenefit.amountRub },
            total: quote.total,
          })
          pendingReservationId = reservationId
        }
      }
    }
    // Idempotency-Key уже прочитан выше: повторная отправка не создаст второй заказ.
    const { order, qrPayload } = createDraftOrder(dbOf(c), body, { guestUserId: userId, secret: secretOf(), idempotencyKey, strict })
    if (body.paymentChannel) {
      // Колонка из миграции 090; в старой БД просто не пишем — заказ не должен падать.
      try {
        dbOf(c).prepare('UPDATE preorders SET payment_channel=? WHERE id=?').run(body.paymentChannel, order.id)
      } catch { /* миграция не применена */ }
    }
    if (benefitJson || reservationId) {
      db.prepare('UPDATE preorders SET benefit_json=?, reservation_id=?, quote_total=?, quoted_at=? WHERE id=?')
        .run(benefitJson, reservationId, quoteTotal, Math.floor(Date.now() / 1000), order.id)
    }
    pendingReservationId = null
    if (autoBenefit) {
      const applied = autoBenefit.kind === 'offer'
        ? redeemOffer(dbOf(c) as unknown as Parameters<typeof redeemOffer>[0], autoBenefit.ref, Number(body.storeId), order.id)
        : redeemSubscription(dbOf(c) as unknown as Parameters<typeof redeemSubscription>[0], autoBenefit.ref, Number(body.storeId), order.id)
      if (!applied.ok) {
        cancelDraft(dbOf(c), order.id)
        throw new BenefitError('benefit_not_available', 'Бонус уже недоступен — обновите корзину')
      }
    }
    const fresh = getOrder(dbOf(c), order.id)!
    return c.json({ ok: true, order: fresh, qrPayload })
  } catch (e) {
    if (pendingReservationId) releaseReservation(dbOf(c), pendingReservationId)
    const err = e as { code?: string; message?: string }
    const code = err.code || 'error'
    return c.json({ ok: false, error: code, message: err.message || code }, 400)
  }
})

orderGuestRoutes.post('/qr-pay/sessions', zValidator('json', z.object({ storeId: storeIdSchema, amountRub: z.number().int().positive().max(100000) })), async (c) => {
  const p = c.req.valid('json')
  try {
    let session = createQrPaymentSession(dbOf(c) as unknown as Parameters<typeof createQrPaymentSession>[0], { userId: c.get('userId'), storeId: Number(p.storeId), amountRub: p.amountRub })
    if ((process.env.QR_PAYMENT_PROVIDER ?? '').toLowerCase() === 'yookassa' && yookassaConfigured()) {
      try {
        const qr = await createYkQrPayment({ sessionId: session.id, amountRub: p.amountRub, idempotenceKey: session.token, returnUrl: returnUrlFor(session.id) })
        session = attachQrProvider(dbOf(c) as unknown as Parameters<typeof attachQrProvider>[0], session.token, 'yookassa', qr.paymentId, qr.confirmationData)!
      } catch (e) {
        return c.json({ ok: false, error: 'qr_provider_error', message: (e as Error).message || 'Провайдер QR недоступен' }, 502)
      }
    }
    return c.json({ ok: true, session }, 201)
  } catch (e) { return c.json({ ok: false, error: (e as Error).message || 'error', message: 'Не удалось создать QR-сессию' }, 400) }
})
.get('/qr-pay/sessions/:token', (c) => {
  const s = getQrPaymentSession(dbOf(c) as unknown as Parameters<typeof getQrPaymentSession>[0], c.req.param('token'))
  if (!s || s.userId !== c.get('userId')) return c.json({ ok: false, error: 'not_found' }, 404)
  return c.json({ ok: true, session: s })
})
.post('/qr-pay/sessions/:token/cancel', (c) => {
  const s = cancelQrPaymentSession(dbOf(c) as unknown as Parameters<typeof cancelQrPaymentSession>[0], c.req.param('token'), c.get('userId'))
  if (!s) return c.json({ ok: false, error: 'not_found' }, 404)
  return c.json({ ok: true, session: s })
})

orderGuestRoutes.get('/gift-cards', (c) => c.json({ ok: true, giftCards: listGiftCards(dbOf(c) as unknown as Parameters<typeof listGiftCards>[0], c.get('userId')) }))
orderGuestRoutes.post('/gift-cards', zValidator('json', z.object({ amountRub: z.number().int().min(100).max(50000), message: z.string().max(200).nullable().optional() })), (c) => { const p = c.req.valid('json'); return c.json({ ok: true, giftCard: createGiftCard(dbOf(c) as unknown as Parameters<typeof createGiftCard>[0], c.get('userId'), p.amountRub, p.message) }, 201) })
orderGuestRoutes.get('/gift-cards/:code', (c) => { const g = getGiftCard(dbOf(c) as unknown as Parameters<typeof getGiftCard>[0], c.req.param('code')); return g ? c.json({ ok: true, giftCard: g }) : c.json({ ok: false, error: 'not_found' }, 404) })

orderGuestRoutes.post('/gift-cards/:code/cancel', (c) => { const g = cancelGiftCard(dbOf(c) as unknown as Parameters<typeof cancelGiftCard>[0], c.get('userId'), c.req.param('code')); return g ? c.json({ ok: true, giftCard: g }) : c.json({ ok: false, error: 'not_found' }, 404) })

orderGuestRoutes.get('/wallet/status', (c) => c.json({ ok: true, ...walletStatus() }))
orderGuestRoutes.get('/wallet/google', (c) => {
  try {
    const userId = c.get('userId')
    const me = dbOf(c).prepare('SELECT card_code AS cardCode, cashback_balance AS cashback FROM users WHERE id=?').get(userId) as { cardCode: string; cashback: number } | undefined
    const card = dbOf(c).prepare('SELECT paid_total, free_used FROM cards WHERE user_id=?').get(userId) as { paid_total: number; free_used: number } | undefined
    if (!me || !card) return c.json({ ok: false, error: 'no_card' }, 404)
    const cups = Number(card.paid_total) % 7
    const url = googleWalletSaveUrl({ userId, cardCode: me.cardCode, cups, cupsForFree: 7, cashbackRub: Math.round(Number(me.cashback) / 100) })
    return c.json({ ok: true, saveUrl: url })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'wallet_error', message: err.message }, err.code === 'wallet_not_configured' ? 503 : 500)
  }
})

orderGuestRoutes.get('/experiments', (c) => c.json({ ok: true, experiments: experimentsForUser(c.get('userId')) }))
orderGuestRoutes.get('/cart', (c) => {
  const row = dbOf(c).prepare('SELECT store_id AS storeId, lines_json AS linesJson, updated_at AS updatedAt FROM customer_carts WHERE user_id=?').get(c.get('userId')) as { storeId: number | null; linesJson: string; updatedAt: number } | undefined
  if (!row) return c.json({ ok: true, cart: null })
  let lines: unknown[] = []
  try { lines = JSON.parse(row.linesJson) as unknown[] } catch { /* ignore */ }
  return c.json({ ok: true, cart: { storeId: row.storeId, lines, updatedAt: row.updatedAt } })
})
orderGuestRoutes.put('/cart', zValidator('json', z.object({ storeId: z.number().int().positive().nullable().optional(), lines: z.array(z.record(z.string(), z.unknown())).max(100), updatedAt: z.number().int().optional() })), (c) => {
  const body = c.req.valid('json')
  const userId = c.get('userId')
  const db = dbOf(c)
  const existing = db.prepare('SELECT updated_at AS updatedAt FROM customer_carts WHERE user_id=?').get(userId) as { updatedAt: number } | undefined
  if (existing && body.updatedAt != null && body.updatedAt < existing.updatedAt) {
    const row = db.prepare('SELECT store_id AS storeId, lines_json AS linesJson, updated_at AS updatedAt FROM customer_carts WHERE user_id=?').get(userId) as { storeId: number | null; linesJson: string; updatedAt: number }
    return c.json({ ok: true, conflict: true, cart: { storeId: row.storeId, lines: JSON.parse(row.linesJson || '[]'), updatedAt: row.updatedAt } })
  }
  const now = Date.now()
  db.prepare(`INSERT INTO customer_carts(user_id,store_id,lines_json,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET store_id=excluded.store_id, lines_json=excluded.lines_json, updated_at=excluded.updated_at`)
    .run(userId, body.storeId ?? null, JSON.stringify(body.lines), now)
  return c.json({ ok: true, updatedAt: now })
})
orderGuestRoutes.delete('/cart', (c) => {
  dbOf(c).prepare('DELETE FROM customer_carts WHERE user_id=?').run(c.get('userId'))
  return c.json({ ok: true })
})

orderGuestRoutes.get('/loyalty/progress', (c) => c.json({ ok: true, ...loyaltyProgress(dbOf(c) as unknown as Parameters<typeof loyaltyProgress>[0], c.get('userId')) }))

orderGuestRoutes.get('/drops', (c) => c.json({ ok: true, drops: listDrops(dbOf(c) as unknown as Parameters<typeof listDrops>[0], c.get('userId')) }))
orderGuestRoutes.post('/drops/:id/waitlist', (c) => {
  const id = Number(c.req.param('id'))
  if (!Number.isInteger(id) || id <= 0) return c.json({ ok: false, error: 'invalid_id' }, 400)
  try { return c.json(joinDrop(dbOf(c) as unknown as Parameters<typeof joinDrop>[0], id, c.get('userId'))) } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, err.code === 'drop_not_found' ? 404 : 409)
  }
})

orderGuestRoutes.post('/assistant', zValidator('json', z.object({ message: z.string().trim().min(1).max(500) })), (c) => {
  const message = c.req.valid('json').message.toLowerCase()
  const userId = c.get('userId')
  const db = dbOf(c)
  const activeId = findActiveOrderId(userId)
  if (/(заказ|статус|готов|где мой|забрать)/.test(message)) {
    if (!activeId) return c.json({ ok: true, reply: 'Сейчас активного заказа нет. Могу помочь выбрать напиток или повторить любимый заказ.', suggestions: ['Повторить любимый заказ', 'Что посоветуешь?'] })
    const order = getOrder(db, activeId)
    return c.json({ ok: true, reply: `Ваш заказ ${order?.shortCode ?? ''} сейчас: ${order?.status ?? 'неизвестно'}${order?.etaMinutes != null ? `, примерно через ${order.etaMinutes} мин` : ''}.`, order, suggestions: ['Повторить любимый заказ'] })
  }
  if (/(повтор|снова|как в прошлый|любим)/.test(message)) {
    try {
      const row = db.prepare('SELECT id, name, store_id AS storeId, payload_json AS payloadJson FROM customer_order_templates WHERE user_id=? ORDER BY updated_at DESC LIMIT 1').get(userId) as { id: number; name: string; storeId: number; payloadJson: string } | undefined
      if (row) {
        const tpl = { id: row.id, name: row.name, storeId: row.storeId, ...JSON.parse(row.payloadJson) }
        return c.json({ ok: true, reply: `Нашёл любимый заказ «${row.name}». Можно открыть его в корзине и проверить актуальность цен.`, template: tpl, suggestions: ['Открыть любимый заказ', 'Что посоветуешь?'] })
      }
    } catch { /* ignore */ }
    return c.json({ ok: true, reply: 'Сохранённых любимых заказов пока нет. Добавьте напитки в корзину и сохраните заказ в профиле.', suggestions: ['Что посоветуешь?'] })
  }
  const keywords = /(матч|чай|кофе|раф|капучино|латте|сладк|без кофеина|холодн)/.test(message)
  const like = keywords ? message.replace(/[^a-zа-яё0-9 ]/gi, ' ').trim().split(/\s+/).filter((w) => w.length >= 4).slice(0, 3) : []
  let rows: Array<{ id: number; name: string; price: number }> = []
  try {
    if (like.length) {
      const q = `SELECT id, name, price FROM products WHERE available=1 AND (${like.map(() => 'lower(name) LIKE ?').join(' OR ')}) ORDER BY sort_order, id LIMIT 5`
      rows = db.prepare(q).all(...like.map((w) => `%${w.toLowerCase()}%`)) as Array<{ id: number; name: string; price: number }>
    }
    if (!rows.length) rows = db.prepare('SELECT id, name, price FROM products WHERE available=1 ORDER BY sort_order, id LIMIT 3').all() as Array<{ id: number; name: string; price: number }>
  } catch { /* ignore */ }
  const suggestions = rows.map((r) => `${r.name} — ${r.price} ₽`)
  return c.json({ ok: true, reply: rows.length ? 'Вот что можно попробовать из меню. Цены и состав проверятся при добавлении в корзину.' : 'Меню сейчас недоступно, попробуйте открыть его позже.', products: rows, suggestions })
})

orderGuestRoutes.get('/offers', (c) => {
  const res = listOffersForUser(dbOf(c) as unknown as Parameters<typeof listOffersForUser>[0], c.get('userId'))
  return c.json({ ok: true, ...res })
})
orderGuestRoutes.post('/offers/:id/claim', (c) => {
  const r = claimOffer(dbOf(c) as unknown as Parameters<typeof claimOffer>[0], c.get('userId'), Number(c.req.param('id')))
  if (!r) return c.json({ ok: false, error: 'not_found' }, 404)
  if (!r.ok) return c.json(r, 409)
  return c.json(r, 201)
})

orderGuestRoutes.get('/subscriptions/offers', (c) => {
  return c.json({ ok: true, plans: listSubscriptionPlans(dbOf(c) as unknown as Parameters<typeof listSubscriptionPlans>[0]) })
})
orderGuestRoutes.get('/subscriptions/active', (c) => {
  return c.json({ ok: true, subscription: getActiveSubscription(dbOf(c) as unknown as Parameters<typeof getActiveSubscription>[0], c.get('userId')) })
})
orderGuestRoutes.post('/subscriptions', zValidator('json', z.object({ planCode: z.string().min(1).max(40) })), (c) => {
  const p = c.req.valid('json')
  const sub = createSubscription(dbOf(c) as unknown as Parameters<typeof createSubscription>[0], c.get('userId'), p.planCode)
  if (!sub) return c.json({ ok: false, error: 'plan_not_found', message: 'Тариф не найден' }, 404)
  return c.json({ ok: true, subscription: sub }, sub.status === 'active' ? 200 : 201)
})
orderGuestRoutes.post('/subscriptions/:id/cancel', (c) => {
  const sub = cancelSubscription(dbOf(c) as unknown as Parameters<typeof cancelSubscription>[0], c.get('userId'), c.req.param('id'))
  if (!sub) return c.json({ ok: false, error: 'not_found' }, 404)
  return c.json({ ok: true, subscription: sub })
})

// ВАЖНО: /active объявлен до /:id, иначе «active» попадёт в параметр.
orderGuestRoutes.get('/active', (c) => {
  ensurePreorderTables(dbOf(c))
  const userId = c.get('userId')
  // Сначала «проявляем» истёкшие заказы (это может создать бан), и только потом читаем бан.
  const id = findActiveOrderId(userId)
  const ban = activeBan(dbOf(c), userId)
  const bannedUntil = ban ? new Date(ban.until * 1000).toISOString() : null
  if (!id) return c.json({ ok: true, order: null, bannedUntil })
  const order = getOrder(dbOf(c), id)
  return c.json({ ok: true, order: order ?? null, bannedUntil })
})

orderGuestRoutes.get('/:id', async (c) => {
  ensurePreorderTables(dbOf(c))
  ensurePaymentTables(dbOf(c))
  const id = c.req.param('id')
  const owned = ownedOrder(id, c.get('userId'))
  if (!owned) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  // Возврат с оплаты и опрос статуса: если ждём платёж — спрашиваем ЮKassa сами
  // (webhook мог не дойти, а гость уже вернулся в приложение).
  if (yookassaConfigured()) await syncPendingPayment(dbOf(c), id, fetchYkPayment)
  const order = getOrder(dbOf(c), id) ?? owned
  return c.json({ ok: true, order })
})

/**
 * Онлайн-оплата (MVP ЮKassa). Сумма — серверная (`quote_total`/`estimate_total`),
 * клиент присылает только свой заказ. Возвращаем ссылку на страницу оплаты ЮKassa.
 */
orderGuestRoutes.post('/:id/arriving', (c) => {
  try {
    const order = markOrderArriving(dbOf(c) as unknown as Parameters<typeof markOrderArriving>[0], c.req.param('id'), c.get('userId'))
    return c.json({ ok: true, order })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, err.code === 'not_found' ? 404 : 409)
  }
})

orderGuestRoutes.post('/:id/pay', async (c) => {
  ensurePreorderTables(dbOf(c))
  ensurePaymentTables(dbOf(c))
  const userId = c.get('userId')
  if (!allowRequest(`pay:${userId}`, 20, 60_000)) {
    return c.json({ ok: false, error: 'too_many_requests', message: 'Слишком много попыток оплаты. Подождите минуту.' }, 429)
  }
  const id = c.req.param('id')
  if (!ownedOrder(id, userId)) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (!yookassaConfigured()) {
    return c.json({ ok: false, error: 'payments_disabled', message: 'Онлайн-оплата пока недоступна — оплатите на кассе.' }, 503)
  }
  const idemRaw = (c.req.header('idempotency-key') || '').trim().slice(0, 120)
  const idemKey = idemRaw ? `u${userId}:${idemRaw}` : null
  if (idemKey) {
    try {
      const prev = dbOf(c).prepare(`SELECT result_id AS resultId FROM idempotency_keys WHERE key=? AND scope='pay_order' AND user_id=?`)
        .get(idemKey, userId) as { resultId: string } | undefined
      if (prev) {
        const p = dbOf(c).prepare(`SELECT payment_id AS paymentId, confirmation_url AS confirmationUrl, amount FROM preorder_payments WHERE order_id=? AND status='pending' AND confirmation_url IS NOT NULL ORDER BY created_at DESC LIMIT 1`)
          .get(id) as { paymentId: string; confirmationUrl: string; amount: number } | undefined
        if (p) return c.json({ ok: true, orderId: id, paymentId: p.paymentId, confirmationUrl: p.confirmationUrl, amountRub: p.amount, order: getOrder(dbOf(c), id) })
      }
    } catch { /* old DB without idempotency table */ }
  }
  const r = await startOnlinePayment(dbOf(c), {
    orderId: id,
    userId,
    returnUrl: returnUrlFor(id),
    createPayment: (a) => createYkPayment(a),
  })
  if (!r.ok) return c.json(r, r.error === 'not_found' ? 404 : 409)
  if (idemKey) {
    try {
      dbOf(c).prepare(`INSERT OR REPLACE INTO idempotency_keys(key, scope, user_id, result_id, created_at) VALUES(?,?,?,?,?)`)
        .run(idemKey, 'pay_order', userId, id, Math.floor(Date.now() / 1000))
    } catch { /* non-critical */ }
  }
  const order = getOrder(dbOf(c), id)
  return c.json({
    ok: true,
    orderId: id,
    paymentId: r.paymentId,
    confirmationUrl: r.confirmationUrl,
    amountRub: r.amountRub,
    free: 'free' in r ? true : undefined,
    order,
  })
})

orderGuestRoutes.post('/:id/cancel', (c) => {
  ensurePreorderTables(dbOf(c))
  try {
    const id = c.req.param('id')
    const row = db.prepare('SELECT reservation_id AS rid FROM preorders WHERE id=?').get(id) as { rid: string | null } | undefined
    cancelDraft(dbOf(c), id, c.get('userId'))
    // Льгота возвращается гостю: резерв больше не будет предъявлен на кассе.
    releaseReservation(dbOf(c), row?.rid)
    return c.json({ ok: true })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 400)
  }
})

/** «Я забрал»: закрывает активный заказ, не меняя оплату и статус для кассы. */
orderGuestRoutes.post('/:id/received', (c) => {
  ensurePreorderTables(dbOf(c))
  try {
    const order = markPickedUp(dbOf(c), c.req.param('id'), c.get('userId'))
    return c.json({ ok: true, order })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 409)
  }
})

/**
 * Device routes: mounted under /api/devices.
 * Точка определяется deviceStoreAuth: по X-Device-Token (enroll) либо по X-Evotor-Store-Uuid
 * от облака Эвотора (так работает текущий APK). Заказ чужой точки отклоняется проверкой storeId.
 */
export const orderDeviceRoutes = new Hono<DeviceEnv>()

// P0-01: credential проверяет deviceStoreAuth (device token либо валидный прокси-токен).
orderDeviceRoutes.use('/orders/*', deviceStoreAuth)
orderDeviceRoutes.use('/gift-cards/*', deviceStoreAuth)
orderDeviceRoutes.post('/gift-cards/confirm', async (c) => { const b = await c.req.json().catch(() => ({})) as { code?: string }; const g = confirmGiftCard(dbOf(c) as unknown as Parameters<typeof confirmGiftCard>[0], String(b.code || '')); return g ? c.json({ ok: true, giftCard: g }) : c.json({ ok: false, error: 'not_found' }, 404) })
orderDeviceRoutes.post('/gift-cards/redeem', async (c) => { const b = await c.req.json().catch(() => ({})) as { code?: string; userId?: number | null }; const r = redeemGiftCard(dbOf(c) as unknown as Parameters<typeof redeemGiftCard>[0], String(b.code || ''), c.get('storeId'), b.userId ?? null); if (!r.ok) return c.json({ ok: false, error: r.error }, 409); return c.json({ ok: true, giftCard: r.giftCard }) })
orderDeviceRoutes.use('/offers/*', deviceStoreAuth)
orderDeviceRoutes.post('/offers/redeem', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { claimCode?: string; orderId?: string | null }
  const r = redeemOffer(dbOf(c) as unknown as Parameters<typeof redeemOffer>[0], String(body.claimCode || ''), c.get('storeId'), body.orderId ?? null)
  if (!r.ok) return c.json({ ok: false, error: r.error, message: r.error === 'already_used' ? 'Оффер уже использован' : 'Оффер недоступен' }, 409)
  return c.json({ ok: true, redemption: r })
})
orderDeviceRoutes.use('/subscriptions/*', deviceStoreAuth)
orderDeviceRoutes.post('/subscriptions/confirm', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { paymentRef?: string; qrPayload?: string }
  const ref = String(body.paymentRef || body.qrPayload || '').replace(/^scpass:/, '')
  const sub = confirmSubscription(dbOf(c) as unknown as Parameters<typeof confirmSubscription>[0], ref)
  if (!sub) return c.json({ ok: false, error: 'not_found', message: 'Пасс не найден' }, 404)
  return c.json({ ok: true, subscription: sub })
})
orderDeviceRoutes.post('/subscriptions/redeem', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { paymentRef?: string; qrPayload?: string; orderId?: string | null }
  const ref = String(body.paymentRef || body.qrPayload || '').replace(/^scpass:/, '')
  const r = redeemSubscription(dbOf(c) as unknown as Parameters<typeof redeemSubscription>[0], ref, c.get('storeId'), body.orderId ?? null)
  if (!r.ok) return c.json({ ok: false, error: r.error, message: r.error === 'daily_limit' ? 'Лимит на сегодня исчерпан' : r.error === 'period_limit' ? 'Лимит пасса исчерпан' : 'Пасс не активен' }, 409)
  return c.json(r)
})
orderDeviceRoutes.use('/qr-pay/*', deviceStoreAuth)
orderDeviceRoutes.post('/qr-pay/resolve', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { token?: string }
  const token = String(body.token || '')
  const s = getQrPaymentSession(dbOf(c) as unknown as Parameters<typeof getQrPaymentSession>[0], token)
  if (!s) return c.json({ ok: false, error: 'not_found', message: 'QR не найден' }, 404)
  if (s.storeId !== c.get('storeId')) return c.json({ ok: false, error: 'wrong_store', message: 'QR от другой точки' }, 403)
  return c.json({ ok: true, session: s, cardProof: buildCardProof(s.userId) })
})
orderDeviceRoutes.post('/qr-pay/confirm', async (c) => {
  const body = await c.req.json().catch(() => ({})) as { token?: string }
  const r = markQrPaymentPaid(dbOf(c) as unknown as Parameters<typeof markQrPaymentPaid>[0], String(body.token || ''), c.get('storeId'))
  if (!r.ok) return c.json({ ok: false, error: r.error, message: r.error === 'wrong_store' ? 'QR от другой точки' : 'QR недействителен' }, r.error === 'not_found' ? 404 : 409)
  return c.json({ ok: true, session: r.session })
})

orderDeviceRoutes.get('/orders/resolve', async (c) => {
  ensurePreorderTables(dbOf(c))
  const storeId = c.get('storeId')
  const oid = c.req.query('oid')
  const code = c.req.query('code')
  let order = null
  if (oid) order = getOrder(dbOf(c), oid)
  else if (code) order = getOrderByCode(dbOf(c), storeId, code)
  else return c.json({ ok: false, error: 'bad_request', message: 'oid или code обязателен' }, 400)

  if (!order) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (order.storeId !== storeId) {
    return c.json({ ok: false, error: 'wrong_store', message: 'Заказ для другой точки' }, 403)
  }
  if (order.status === 'expired') {
    return c.json({ ok: false, error: 'expired', message: 'Срок заказа истёк' }, 410)
  }
  if (order.status === 'paid') {
    return c.json({ ok: false, error: 'already_paid', message: 'Заказ уже оплачен' }, 409)
  }
  if (order.status === 'rejected' || order.status === 'cancelled') {
    return c.json({ ok: false, error: 'rejected', message: 'Заказ отклонён или отменён' }, 409)
  }
  return c.json({ ok: true, order })
})

orderDeviceRoutes.get('/orders/active', async (c) => {
  ensurePreorderTables(dbOf(c))
  const orders = listActive(dbOf(c), c.get('storeId'))
  return c.json({ ok: true, orders })
})

async function setOrderStatus(c: Context<DeviceEnv, '/orders/:id/status'>) {
  ensurePreorderTables(dbOf(c))
  const storeId = c.get('storeId')
  const body = (await c.req.json()) as { status?: PreorderStatus }
  const next = body.status
  if (!next || !['accepted', 'cooking', 'ready'].includes(next)) {
    return c.json({ ok: false, error: 'bad_request', message: 'Некорректный статус' }, 400)
  }
  const existing = getOrder(dbOf(c), c.req.param('id'))
  if (!existing) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (existing.storeId !== storeId) {
    return c.json({ ok: false, error: 'wrong_store', message: 'Заказ для другой точки' }, 403)
  }
  try {
    const order = transitionStatus(dbOf(c), c.req.param('id'), next)
    return c.json({ ok: true, order })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 409)
  }
}

orderDeviceRoutes.patch('/orders/:id/status', setOrderStatus)
// Касса на Android не умеет PATCH: HttpURLConnection бросает ProtocolException, и APK шлёт
// POST с X-HTTP-Method-Override: PATCH. Без этого алиаса «Принять» получала 404.
orderDeviceRoutes.post('/orders/:id/status', setOrderStatus)

orderDeviceRoutes.post('/orders/:id/eta', async (c) => {
  ensurePreorderTables(dbOf(c))
  const storeId = c.get('storeId')
  const body = (await c.req.json().catch(() => ({}))) as { etaMinutes?: number }
  const minutes = Number(body.etaMinutes)
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) {
    return c.json({ ok: false, error: 'bad_request', message: 'etaMinutes должен быть 1…120' }, 400)
  }
  const existing = getOrder(dbOf(c), c.req.param('id'))
  if (!existing) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (existing.storeId !== storeId) {
    return c.json({ ok: false, error: 'wrong_store', message: 'Заказ для другой точки' }, 403)
  }
  try {
    const order = setOrderEta(dbOf(c), c.req.param('id'), minutes)
    return c.json({ ok: true, order })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 409)
  }
})

orderDeviceRoutes.post('/orders/:id/reject', async (c) => {
  ensurePreorderTables(dbOf(c))
  const storeId = c.get('storeId')
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string }
  const existing = getOrder(dbOf(c), c.req.param('id'))
  if (!existing) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (existing.storeId !== storeId) {
    return c.json({ ok: false, error: 'wrong_store', message: 'Заказ для другой точки' }, 403)
  }
  try {
    rejectOrder(dbOf(c), c.req.param('id'), body.reason || 'Отклонён кассой')
    return c.json({ ok: true })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 409)
  }
})

orderDeviceRoutes.post('/orders/:id/mark-paid', async (c) => {
  ensurePreorderTables(dbOf(c))
  const storeId = c.get('storeId')
  // Необязательный контекст оплаты: если касса его пришлёт, сервер сверит сумму и фискальный номер.
  const pay = (await c.req.json().catch(() => ({}))) as {
    fiscalDocumentNumber?: string | null
    amountRub?: number | string | null
  }
  const existing = getOrder(dbOf(c), c.req.param('id'))
  if (!existing) return c.json({ ok: false, error: 'not_found', message: 'Заказ не найден' }, 404)
  if (existing.storeId !== storeId) {
    return c.json({ ok: false, error: 'wrong_store', message: 'Заказ для другой точки' }, 403)
  }
  try {
    const order = markPaid(dbOf(c), c.req.param('id'), {
      fiscalDocumentNumber: pay.fiscalDocumentNumber ?? null,
      amountRub: pay.amountRub == null ? null : Number(pay.amountRub),
    })
    return c.json({ ok: true, order })
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, 409)
  }
})
