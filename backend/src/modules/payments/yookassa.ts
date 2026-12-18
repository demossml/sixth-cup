/**
 * ЮKassa API v3 — минимальный клиент для оплаты предзаказа.
 *
 * Ключи живут только на сервере (`YOOKASSA_SHOP_ID` / `YOOKASSA_SECRET_KEY`), в PWA их нет.
 * Клиент намеренно тонкий: create payment (redirect) + чтение платежа. Чтение — это
 * источник истины и для return_url, и для webhook: телу webhook не доверяем, всегда
 * перепроверяем платёж запросом к API (у ЮKassa webhook не подписывается).
 */

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** Подменяется в тестах: реальных ключей и сети в CI нет. */
let transport: FetchLike = (input, init) => fetch(input, init)
export const yookassaInternals = {
  setTransport(fn: FetchLike | null) {
    transport = fn ?? ((input, init) => fetch(input, init))
  },
}

export type YkAmount = { value: string; currency: string }

export type YkPayment = {
  id: string
  status: 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled' | string
  paid: boolean
  amount: YkAmount
  created_at?: string
  paid_at?: string | null
  description?: string | null
  confirmation?: { type?: string; confirmation_url?: string; confirmation_data?: string } | null
  metadata?: Record<string, string> | null
  cancellation_details?: { party?: string; reason?: string } | null
}

export type CreatePaymentArgs = {
  orderId: string
  /** Сумма в рублях (в проекте все цены — целые рубли). */
  amountRub: number
  /** Ключ идемпотентности: повтор того же запроса вернёт тот же платёж. */
  idempotenceKey: string
  /** Куда ЮKassa вернёт гостя после оплаты (страница статуса заказа). */
  returnUrl: string
  description?: string
}

/** `300` → `"300.00"` (ЮKassa требует строку с двумя знаками). */
export function formatAmount(rub: number): string {
  const n = Math.round(Number(rub) * 100) / 100
  if (!Number.isFinite(n) || n < 0) return '0.00'
  return n.toFixed(2)
}

/** `"300.00"` → `300`. Пустое/битое/отрицательное значение → null (сумму не принимаем). */
export function parseAmountRub(value: unknown): number | null {
  const s = String(value ?? '').trim()
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

function credentials(): { shopId: string; secretKey: string } | null {
  const shopId = (process.env.YOOKASSA_SHOP_ID ?? '').trim()
  const secretKey = (process.env.YOOKASSA_SECRET_KEY ?? '').trim()
  if (!shopId || !secretKey) return null
  return { shopId, secretKey }
}

/** Онлайн-оплата включена только когда заданы оба ключа. */
export function yookassaConfigured(): boolean {
  return credentials() != null
}

function authHeader(shopId: string, secretKey: string): string {
  return `Basic ${Buffer.from(`${shopId}:${secretKey}`, 'utf8').toString('base64')}`
}

async function request<T>(path: string, init: RequestInit & { idempotenceKey?: string }): Promise<T> {
  const creds = credentials()
  if (!creds) throw Object.assign(new Error('payments_disabled'), { code: 'payments_disabled' })
  const res = await transport(`https://api.yookassa.ru/v3${path}`, {
    method: init.method ?? 'GET',
    body: init.body,
    signal: init.signal ?? AbortSignal.timeout(7000),
    headers: {
      Authorization: authHeader(creds.shopId, creds.secretKey),
      'Content-Type': 'application/json',
      ...(init.idempotenceKey ? { 'Idempotence-Key': init.idempotenceKey } : {}),
    },
  })
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = { raw: text }
  }
  if (!res.ok) {
    const err = body as { type?: string; description?: string; code?: string } | null
    throw Object.assign(new Error(err?.description || `yookassa_error_${res.status}`), {
      code: 'yookassa_error',
      status: res.status,
      detail: err,
    })
  }
  return body as T
}

/** Создать платёж с redirect-подтверждением. Возвращает ссылку, на которую уходит гость. */
export async function createYkPayment(
  args: CreatePaymentArgs,
): Promise<{ paymentId: string; confirmationUrl: string; status: string }> {
  const idempotenceKey = args.idempotenceKey.trim()
  if (!idempotenceKey) throw Object.assign(new Error('idempotence_key_required'), { code: 'idempotence_key_required' })
  const payment = await request<YkPayment>('/payments', {
    method: 'POST',
    idempotenceKey,
    body: JSON.stringify({
      amount: { value: formatAmount(args.amountRub), currency: 'RUB' },
      capture: true,
      // redirect: карта/СБП — на стороне ЮKassa, карточные данные не проходят через PWA.
      confirmation: { type: 'redirect', return_url: args.returnUrl },
      description: (args.description ?? `Заказ ${args.orderId}`).slice(0, 128),
      // orderId в metadata — для сверки и ручного разбора в личном кабинете.
      metadata: { orderId: args.orderId },
    }),
  })
  const confirmationUrl = payment.confirmation?.confirmation_url
  if (!confirmationUrl) throw Object.assign(new Error('no_confirmation_url'), { code: 'no_confirmation_url' })
  return { paymentId: payment.id, confirmationUrl, status: payment.status }
}

/** Прочитать платёж: единственный достоверный источник статуса. */

/** Создать QR-платёж (СБП/QR) через ЮKassa. */
export async function createYkQrPayment(args: {
  sessionId: string
  amountRub: number
  idempotenceKey: string
  returnUrl: string
  description?: string
}): Promise<{ paymentId: string; confirmationData: string; status: string }> {
  const payment = await request<YkPayment>('/payments', {
    method: 'POST',
    idempotenceKey: args.idempotenceKey,
    body: JSON.stringify({
      amount: { value: formatAmount(args.amountRub), currency: 'RUB' },
      capture: true,
      confirmation: { type: 'qr', return_url: args.returnUrl },
      description: (args.description ?? `QR-оплата ${args.sessionId}`).slice(0, 128),
      metadata: { qrSessionId: args.sessionId },
    }),
  })
  const confirmationData = payment.confirmation?.confirmation_data ?? payment.confirmation?.confirmation_url ?? ''
  if (!confirmationData) throw Object.assign(new Error('no_confirmation_data'), { code: 'no_confirmation_data' })
  return { paymentId: payment.id, confirmationData, status: payment.status }
}

export async function fetchYkPayment(paymentId: string): Promise<YkPayment> {
  return request<YkPayment>(`/payments/${encodeURIComponent(paymentId)}`, { method: 'GET' })
}
