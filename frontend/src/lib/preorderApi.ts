import { fetchWithTimeout } from './http'
import { getStored, setStored, removeStored } from './storage'
/** Guest pre-order API client for PWA */

/** Обязательный выбор без цены (корица): отдельное поле, не модификатор. */
export type CartChoice = { schemeId?: number | null; optionId: string }

export type CartModifier = { groupKey: string; modifierId: string; name?: string; price?: number }

/**
 * Выбор строки для API. Новые корзины хранят его в `choices`, старые (localStorage) —
 * в `modifiers` с `groupKey: 'choice'`; вторые читаем как выбор, а не как добавку.
 */
export function lineChoices(line: { modifiers?: CartModifier[]; choices?: CartChoice[] }): CartChoice[] {
  if (line.choices?.length) return line.choices
  return (line.modifiers ?? [])
    .filter((m) => m.groupKey === 'choice')
    .map((m) => ({ optionId: String(m.modifierId) }))
}
export type CartLine = {
  key: string
  productId: string
  name: string
  quantity: number
  volumeId?: string
  volumeLabel?: string
  unitPriceEstimate: number
  modifiers: CartModifier[]
  /** Обязательный выбор без цены; для старых корзин в localStorage может быть undefined. */
  choices?: CartChoice[]
  configText: string
}

export type OrderOut = {
  id: string
  shortCode: string
  storeId: number
  status: string
  createdAt: string
  expiresAt: string
  /** Когда будет готов (null — ETA ещё не назначен). */
  etaReadyAt?: string | null
  /** Остаток до готовности в минутах на момент ответа. */
  etaMinutes?: number | null
  /** Серверное «сейчас» — обратный отсчёт считаем от него, а не от часов телефона. */
  serverNow?: string
  pickedUpAt?: string | null
  arrivingAt?: string | null
  readyBy?: 'auto' | 'cashier' | null
  /** Онлайн-оплата: способ, статус и момент подтверждённой оплаты. */
  paymentMethod?: 'cash' | 'online' | null
  /** Выбранный на витрине способ оплаты (карта / СБП). */
  paymentChannel?: 'card' | 'sbp' | null
  paymentStatus?: 'pending' | 'paid' | 'failed' | 'refund_needed' | null
  paidAt?: string | null
  /** Итог с учётом бонуса (если бонус был) — столько списывает ЮKassa. */
  quoteTotal?: number | null
  estimateTotal: number
  currency: string
  cardId: string | null
  items: Array<{
    lineId: string
    productId: string
    name: string
    quantity: number
    volumeLabel: string | null
    configText: string
    unitPriceEstimate: number
    evotorProductUuid?: string | null
  }>
}

/** Ответ `GET /api/orders/active`: активный заказ и (если есть) срок бана за невыкуп. */
export type ActiveOrderState = {
  /** ok=false — запрос не прошёл (сеть/сервер), состояние стоит считать устаревшим. */
  ok: boolean
  order: OrderOut | null
  bannedUntil: string | null
}

const base = () => (import.meta as { env?: { VITE_API_BASE?: string } }).env?.VITE_API_BASE || ''

/**
 * Гость авторизован Bearer-JWT (как весь остальной PWA API), поэтому заголовок обязателен:
 * без него заказ не привяжется к карте. `credentials: 'include'` оставлен для прокси.
 */
async function jsonFetch(path: string, init?: RequestInit) {
  const { getJwt } = await import('../api')
  const token = getJwt()
  const res = await fetchWithTimeout(`${base()}${path}`, {
    timeoutMs: 12000,
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  return { res, data }
}

export async function createPreorder(body: {
  storeId: number | string
  cardId?: string | null
  items: Array<{
    productId: string
    quantity: number
    volumeId?: string
    /**
     * Модификаторы строки: молоко и добавки (с ценами каталога).
     * Обязательный выбор сюда НЕ входит — он в `choices` и всегда стоит 0 ₽.
     */
    modifiers?: Array<{ groupKey: string; modifierId: string; name?: string | null; priceRub?: number | null; productId?: number | null }>
    /** Обязательный выбор без цены: `{ schemeId, optionId }`. */
    choices?: CartChoice[]
  }>
  /** Drinkit: выбранный способ оплаты (заглушка, без реального шлюза). */
  paymentChannel?: 'card' | 'sbp' | null
}): Promise<{ ok: true; order: OrderOut; qrPayload: string } | { ok: false; error: string; message: string }> {
  const { res, data } = await jsonFetch('/api/orders', { method: 'POST', body: JSON.stringify(body) })
  if (!res.ok || !data.ok) return { ok: false, error: data.error || 'error', message: data.message || 'Ошибка создания заказа' }
  return { ok: true, order: data.order, qrPayload: data.qrPayload }
}

export async function getPreorder(id: string): Promise<OrderOut | null> {
  const { res, data } = await jsonFetch(`/api/orders/${id}`)
  if (!res.ok || !data.ok) return null
  return data.order as OrderOut
}

export async function cancelPreorder(id: string): Promise<boolean> {
  const { res, data } = await jsonFetch(`/api/orders/${id}/cancel`, { method: 'POST', body: '{}' })
  return res.ok && data.ok
}

/** Активный заказ гостя + срок бана. Сеть/ошибка → null-состояние, экран не падает. */
export async function getActiveOrder(): Promise<ActiveOrderState> {
  try {
    const { res, data } = await jsonFetch('/api/orders/active')
    if (!res.ok || !data.ok) return { ok: false, order: null, bannedUntil: null }
    return { ok: true, order: (data.order as OrderOut) ?? null, bannedUntil: (data.bannedUntil as string) ?? null }
  } catch {
    return { ok: false, order: null, bannedUntil: null }
  }
}

/** «Я забрал»: закрывает активный заказ, оплата и статус для кассы не меняются. */
export async function markArriving(id: string): Promise<OrderOut | null> {
  const { res, data } = await jsonFetch(`/api/orders/${encodeURIComponent(id)}/arriving`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? ((data.order as OrderOut) ?? null) : null
}

export async function markReceived(id: string): Promise<boolean> {
  const { res, data } = await jsonFetch(`/api/orders/${id}/received`, { method: 'POST', body: '{}' })
  return res.ok && Boolean(data.ok)
}

/**
 * Онлайн-оплата заказа: сервер создаёт (или переиспользует) платёж ЮKassa и отдаёт
 * ссылку на её страницу оплаты. Сумму считает сервер — из корзины берутся только позиции.
 */
export async function payPreorder(id: string): Promise<
  | { ok: true; confirmationUrl: string; amountRub: number; free?: boolean; order: OrderOut | null }
  | { ok: false; error: string; message: string }
> {
  const key = `sc_pay_key_${id}`
  const idem = getStored(key) || (() => { const k = (typeof crypto !== 'undefined' && 'randomUUID' in crypto) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`; setStored(key, k); return k })()
  const { res, data } = await jsonFetch(`/api/orders/${encodeURIComponent(id)}/pay`, { method: 'POST', headers: { 'Idempotency-Key': idem }, body: '{}' })
  if (res.ok && data.ok) {
    removeStored(key)
    return {
      ok: true,
      confirmationUrl: String(data.confirmationUrl ?? ''),
      amountRub: Number(data.amountRub ?? 0),
      free: Boolean(data.free),
      order: (data.order as OrderOut) ?? null,
    }
  }
  return { ok: false, error: String(data.error || 'error'), message: String(data.message || 'Не удалось начать оплату') }
}

/** Тип ошибки создания заказа: по нему UI показывает нужный диалог. */
export type CreateFailure = 'active_order_exists' | 'preorder_banned' | 'other'

export type CreateResult =
  | { ok: true; order: OrderOut; qrPayload: string }
  | { ok: false; error: CreateFailure; message: string; activeOrderId?: string; bannedUntil?: string }

/** Создание заказа с расчётом бонуса: quoteToken обязателен, если гость выбрал бонус. */
function newIdemKey(prefix: string): string {
  try {
    const cur = getStored(`sc_${prefix}_key`)
    if (cur) return cur
    const k = (typeof crypto !== 'undefined' && 'randomUUID' in crypto) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    setStored(`sc_${prefix}_key`, k)
    return k
  } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}` }
}

export async function createOrder(
  body: Parameters<typeof createPreorder>[0] & { quoteToken?: string | null },
  _unused?: never,
): Promise<CreateResult> {
  const idem = newIdemKey('create_order')
  const { res, data } = await jsonFetch('/api/orders', { method: 'POST', headers: { 'Idempotency-Key': idem }, body: JSON.stringify(body) })
  if (res.ok && data.ok) { removeStored('sc_create_order_key'); return { ok: true, order: data.order as OrderOut, qrPayload: String(data.qrPayload) } }
  const code = String(data.error || 'error')
  const error: CreateFailure = code === 'active_order_exists' ? 'active_order_exists' : code === 'preorder_banned' ? 'preorder_banned' : 'other'
  return {
    ok: false,
    error,
    message: String(data.message || 'Не удалось создать заказ'),
    activeOrderId: data.activeOrderId ? String(data.activeOrderId) : undefined,
    bannedUntil: data.bannedUntil ? String(data.bannedUntil) : undefined,
  }
}






export type GiftCard = { id: string; code: string; amountRub: number; message?: string | null; status: string; qrPayload: string; createdAt: number; activatedAt: number | null; redeemedAt: number | null; expiresAt: number }
export async function cancelGiftCard(code: string): Promise<GiftCard | null> {
  const { res, data } = await jsonFetch(`/api/orders/gift-cards/${encodeURIComponent(code)}/cancel`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? (data.giftCard as GiftCard) : null
}
export async function listGiftCards(): Promise<GiftCard[]> {
  const { res, data } = await jsonFetch('/api/orders/gift-cards')
  return res.ok && data.ok && Array.isArray(data.giftCards) ? (data.giftCards as GiftCard[]) : []
}
export async function createGiftCard(amountRub: number, message?: string): Promise<GiftCard | null> {
  const { res, data } = await jsonFetch('/api/orders/gift-cards', { method: 'POST', body: JSON.stringify({ amountRub, message: message ?? null }) })
  return res.ok && data.ok ? (data.giftCard as GiftCard) : null
}

export type PersonalOffer = { id: number; code: string; title: string; description?: string | null; discountType: string; value: number; minAmountRub: number; maxPerUser: number; claimed?: boolean }
export type RfmInfo = { segment: string; orders: number; totalRub: number; daysSinceLast: number | null }
export async function listOffers(): Promise<{ offers: PersonalOffer[]; claimed: Array<Record<string, unknown>>; rfm: RfmInfo } | null> {
  const { res, data } = await jsonFetch('/api/orders/offers')
  return res.ok && data.ok ? { offers: data.offers as PersonalOffer[], claimed: data.claimed as Array<Record<string, unknown>>, rfm: data.rfm as RfmInfo } : null
}
export async function claimOffer(id: number): Promise<{ claimCode: string; title?: string } | null> {
  const { res, data } = await jsonFetch(`/api/orders/offers/${id}/claim`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? { claimCode: String(data.claimCode), title: data.title } : null
}

export type SubscriptionPlan = { id: number; code: string; title: string; priceRub: number; periodDays: number; drinksLimit: number; dailyLimit: number; active: number }
export type CustomerSubscription = {
  id: string; planId: number; status: string; paymentRef: string; qrPayload: string; startedAt: number | null; currentPeriodEnd: number | null; autoRenew: boolean; createdAt: number; updatedAt: number
  remainingToday?: number
  remainingPeriod?: number
}
export async function listSubscriptionPlans(): Promise<SubscriptionPlan[]> {
  const { res, data } = await jsonFetch('/api/orders/subscriptions/offers')
  return res.ok && data.ok && Array.isArray(data.plans) ? (data.plans as SubscriptionPlan[]) : []
}
export async function getActiveSubscription(): Promise<CustomerSubscription | null> {
  const { res, data } = await jsonFetch('/api/orders/subscriptions/active')
  return res.ok && data.ok ? ((data.subscription as CustomerSubscription | null) ?? null) : null
}
export async function createSubscription(planCode: string): Promise<CustomerSubscription | null> {
  const { res, data } = await jsonFetch('/api/orders/subscriptions', { method: 'POST', body: JSON.stringify({ planCode }) })
  return res.ok && data.ok ? (data.subscription as CustomerSubscription) : null
}
export async function cancelSubscription(id: string): Promise<CustomerSubscription | null> {
  const { res, data } = await jsonFetch(`/api/orders/subscriptions/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? (data.subscription as CustomerSubscription) : null
}

export type QrPaymentSession = {
  id: string; token: string; status: string; amountRub: number; storeId: number
  qrPayload: string; expiresAt: number; paidAt: number | null
}
export async function createQrPaymentSession(storeId: number, amountRub: number): Promise<QrPaymentSession | null> {
  const { res, data } = await jsonFetch('/api/orders/qr-pay/sessions', { method: 'POST', body: JSON.stringify({ storeId, amountRub }) })
  return res.ok && data.ok ? (data.session as QrPaymentSession) : null
}
export async function getQrPaymentSession(token: string): Promise<QrPaymentSession | null> {
  const { res, data } = await jsonFetch(`/api/orders/qr-pay/sessions/${encodeURIComponent(token)}`)
  return res.ok && data.ok ? (data.session as QrPaymentSession) : null
}
export async function cancelQrPaymentSession(token: string): Promise<QrPaymentSession | null> {
  const { res, data } = await jsonFetch(`/api/orders/qr-pay/sessions/${encodeURIComponent(token)}/cancel`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? (data.session as QrPaymentSession) : null
}

export async function getWalletStatus(): Promise<{ google: boolean; apple: boolean } | null> {
  const { res, data } = await jsonFetch('/api/orders/wallet/status')
  return res.ok && data.ok ? { google: Boolean(data.google), apple: Boolean(data.apple) } : null
}
export async function getGoogleWalletUrl(): Promise<string | null> {
  const { res, data } = await jsonFetch('/api/orders/wallet/google')
  return res.ok && data.ok ? String(data.saveUrl) : null
}

export type CloudCart = { storeId: number | null; lines: CartLine[]; updatedAt: number }
export async function getCloudCart(): Promise<CloudCart | null> {
  const { res, data } = await jsonFetch('/api/orders/cart')
  return res.ok && data.ok && data.cart ? (data.cart as CloudCart) : null
}
export async function putCloudCart(storeId: number | null, lines: CartLine[]): Promise<{ updatedAt: number; conflict?: CloudCart } | null> {
  const { res, data } = await jsonFetch('/api/orders/cart', { method: 'PUT', body: JSON.stringify({ storeId, lines, updatedAt: Date.now() }) })
  if (!res.ok || !data.ok) return null
  return data.conflict ? { updatedAt: 0, conflict: data.cart as CloudCart } : { updatedAt: Number(data.updatedAt ?? 0) }
}
export async function deleteCloudCart(): Promise<void> {
  await jsonFetch('/api/orders/cart', { method: 'DELETE' }).catch(() => undefined)
}

export type LoyaltyProgress = { cups: number; freeUsed: number; current: { code: string; title: string; minCups: number; perks?: string | null } | null; next: { code: string; title: string; minCups: number; perks?: string | null } | null; cupsToNext: number; progress: number; levels: Array<{ code: string; title: string; minCups: number; perks?: string | null }> }
export async function getLoyaltyProgress(): Promise<LoyaltyProgress | null> {
  const { res, data } = await jsonFetch('/api/orders/loyalty/progress')
  return res.ok && data.ok ? (data as unknown as LoyaltyProgress) : null
}

export type LimitedDrop = { id: number; title: string; description?: string | null; productId?: number | null; startsAt: number; endsAt: number; totalLimit?: number | null; waitlisted: number; joined: boolean }
export async function listDrops(): Promise<LimitedDrop[]> {
  const { res, data } = await jsonFetch('/api/orders/drops')
  return res.ok && data.ok && Array.isArray(data.drops) ? (data.drops as LimitedDrop[]) : []
}
export async function joinDrop(id: number): Promise<{ ok: boolean; waitlisted?: number }> {
  const { res, data } = await jsonFetch(`/api/orders/drops/${id}/waitlist`, { method: 'POST', body: '{}' })
  return res.ok && data.ok ? { ok: true, waitlisted: Number(data.waitlisted ?? 0) } : { ok: false }
}

export type AssistantReply = { reply: string; suggestions?: string[]; products?: Array<{ id: number; name: string; price: number }>; template?: OrderTemplate; order?: OrderOut | null }
export async function askAssistant(message: string): Promise<AssistantReply | null> {
  const { res, data } = await jsonFetch('/api/orders/assistant', { method: 'POST', body: JSON.stringify({ message }) })
  return res.ok && data.ok ? (data as unknown as AssistantReply) : null
}

export type OrderTemplate = {
  id: number
  name: string
  storeId: number
  items: Array<Record<string, unknown>>
  cart: CartLine[]
  createdAt: number
  updatedAt: number
}

export async function listOrderTemplates(): Promise<OrderTemplate[]> {
  const { res, data } = await jsonFetch('/api/orders/templates')
  return res.ok && data.ok && Array.isArray(data.templates) ? (data.templates as OrderTemplate[]) : []
}

export async function saveOrderTemplate(input: { name?: string; storeId: number; items: unknown[]; cart?: CartLine[] }): Promise<OrderTemplate | null> {
  const { res, data } = await jsonFetch('/api/orders/templates', { method: 'POST', body: JSON.stringify(input) })
  return res.ok && data.ok ? (data.template as OrderTemplate) : null
}

export async function renameOrderTemplate(id: number, name: string): Promise<OrderTemplate | null> {
  const { res, data } = await jsonFetch(`/api/orders/templates/${id}`, { method: 'PUT', body: JSON.stringify({ name }) })
  return res.ok && data.ok ? (data.template as OrderTemplate) : null
}
export async function deleteOrderTemplate(id: number): Promise<boolean> {
  const { res, data } = await jsonFetch(`/api/orders/templates/${id}`, { method: 'DELETE' })
  return res.ok && Boolean(data.ok)
}

export async function revalidateOrderTemplate(id: number): Promise<{ ok: boolean; quote?: unknown; message?: string }> {
  const { res, data } = await jsonFetch(`/api/orders/templates/${id}/revalidate`, { method: 'POST', body: '{}' })
  return { ok: res.ok && Boolean(data.ok), quote: data.quote, message: data.message }
}

// ── Локальная ссылка на текущий заказ: нужна баннеру после перезагрузки страницы ──
const ORDER_REF_KEY = 'sc_order_current'

export type OrderRef = { orderId: string; qrPayload: string | null; at: number }

export function saveOrderRef(ref: { orderId: string; qrPayload?: string | null }): void {
  setStored(ORDER_REF_KEY, JSON.stringify({ orderId: ref.orderId, qrPayload: ref.qrPayload ?? null, at: Date.now() }))
}

export function loadOrderRef(): OrderRef | null {
  try {
    const raw = getStored(ORDER_REF_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as Partial<OrderRef>
    if (!p?.orderId || typeof p.orderId !== 'string') return null
    return { orderId: p.orderId, qrPayload: typeof p.qrPayload === 'string' ? p.qrPayload : null, at: Number(p.at) || 0 }
  } catch { return null }
}

export function clearOrderRef(): void { removeStored(ORDER_REF_KEY) }

const CART_KEY = '67_preorder_cart_v1'

/** Навигация и бейдж корзины живут в разных компонентах — сообщаем им об изменении. */
export const CART_CHANGED_EVENT = 'sc-cart'
const notifyCartChanged = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CART_CHANGED_EVENT))
}

let memoryCart: CartLine[] = []
export function loadCart(): CartLine[] {
  try {
    const raw = getStored(CART_KEY, 'session')
    if (!raw) return memoryCart
    const parsed = JSON.parse(raw) as CartLine[]
    memoryCart = Array.isArray(parsed) ? parsed : []
    return memoryCart
  } catch { return memoryCart }
}

let cartSyncTimer: ReturnType<typeof setTimeout> | null = null
function scheduleCloudCartSync(lines: CartLine[]) {
  if (typeof window === 'undefined' || !getStored('sc-jwt')) return
  if (cartSyncTimer) clearTimeout(cartSyncTimer)
  cartSyncTimer = setTimeout(() => {
    cartSyncTimer = null
    const storeId = Number(getStored('sc_store_id')) || null
    void putCloudCart(storeId, lines).then((res) => {
      if (res?.conflict) {
        memoryCart = res.conflict.lines
        setStored(CART_KEY, JSON.stringify(res.conflict.lines), 'session')
        notifyCartChanged()
      }
    }).catch(() => undefined)
  }, 700)
}

export function saveCart(lines: CartLine[]) {
  memoryCart = lines
  setStored(CART_KEY, JSON.stringify(lines), 'session')
  scheduleCloudCartSync(lines)
  notifyCartChanged()
}

export function clearCart() {
  if (cartSyncTimer) { clearTimeout(cartSyncTimer); cartSyncTimer = null }
  memoryCart = []
  removeStored(CART_KEY, 'session')
  if (getStored('sc-jwt')) void deleteCloudCart().catch(() => undefined)
  notifyCartChanged()
}

export function cartTotal(lines: CartLine[]) {
  return lines.reduce((s, l) => s + l.unitPriceEstimate * l.quantity, 0)
}
