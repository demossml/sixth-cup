/**
 * Публичный webhook ЮKassa: `POST /api/payments/yookassa/webhook`.
 *
 * Телу webhook не доверяем — ЮKassa его не подписывает. Из тела берём только id платежа,
 * а статус, сумму и metadata читаем из API (GET /v3/payments/{id}) с нашими ключами.
 * Так подделка запроса не может «оплатить» заказ: без валидного платежа в API ничего не произойдёт.
 *
 * Ответ всегда 200 для событий, которые нас не касаются: иначе ЮKassa будет ретраить вечно.
 */
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { db } from '../../db'
import { config } from '../../config'
import { clientIp } from '../../lib/clientIp'
import { allowRequest } from '../../lib/rateLimit'
import { applyPaymentResult, ensurePaymentTables } from './service'
import { fetchYkPayment, yookassaConfigured } from './yookassa'
import { markQrPaymentPaidByProvider } from './qrPayments'

export const paymentRoutes = new Hono()

const hookBodyLimit = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ ok: false, error: 'payload_too_large' }, 413),
})

paymentRoutes.use('/yookassa/webhook', hookBodyLimit)

/**
 * Необязательный allowlist IP ЮKassa (`YOOKASSA_WEBHOOK_IPS=185.71.76.0/27,...`).
 * Работает только при `TRUST_PROXY_HEADERS=1` (иначе IP неизвестен) и не заменяет
 * сверку платежа через API — это лишь дополнительный фильтр.
 */
function ipAllowed(ip: string | null): boolean {
  const raw = (config.yookassaWebhookIps || '').trim()
  if (!raw) return true
  if (!ip) return false // allowlist задан, но IP неизвестен — не пропускаем молча (F-23)
  const ranges = raw.split(',').map((s) => s.trim()).filter(Boolean)
  if (ranges.includes(ip)) return true
  const toInt = (s: string) => {
    const p = s.split('.').map((x) => Number(x))
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
  }
  const target = toInt(ip)
  if (target == null) return false
  for (const r of ranges) {
    const [net, bitsRaw] = r.split('/')
    const base = toInt(net)
    if (base == null) continue
    const bits = bitsRaw == null ? 32 : Number(bitsRaw)
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) continue
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    if ((target & mask) >>> 0 === (base & mask) >>> 0) return true
  }
  return false
}

paymentRoutes.post('/yookassa/webhook', async (c) => {
  ensurePaymentTables(db as never)
  if (!yookassaConfigured()) return c.json({ ok: true, ignored: 'payments_disabled' })
  const ip = clientIp(c)
  if (!ipAllowed(ip)) {
    console.warn('[payments] webhook from unexpected ip', ip)
    return c.json({ ok: false, error: 'forbidden' }, 403)
  }
  if (!allowRequest(`yookassa-webhook:${ip ?? 'unknown'}`, 120, 60_000)) {
    return c.json({ ok: false, error: 'rate_limited' }, 429)
  }
  const body = (await c.req.json().catch(() => null)) as
    | { event?: string; object?: { id?: string; status?: string } }
    | null
  const paymentId = String(body?.object?.id ?? '').trim()
  const event = String(body?.event ?? '')
  if (!paymentId || !event.startsWith('payment.')) return c.json({ ok: true, ignored: 'not_payment_event' })

  let payment
  try {
    payment = await fetchYkPayment(paymentId)
  } catch (e) {
    // Сеть/5xx ЮKassa — пусть повторит; 4xx (чужой платёж) — нам он не нужен.
    const status = Number((e as { status?: number })?.status ?? 0)
    if (status >= 400 && status < 500) return c.json({ ok: true, ignored: 'payment_not_found' })
    console.warn('[payments] webhook verify failed', paymentId, String((e as Error)?.message ?? e).slice(0, 120))
    return c.json({ ok: false, error: 'verify_failed' }, 502)
  }

  const qrSessionId = payment.metadata?.qrSessionId
  if (qrSessionId) {
    if (payment.status === 'succeeded' && payment.paid) {
      const qr = markQrPaymentPaidByProvider(db as never, payment.id)
      return c.json({ ok: true, outcome: qr.ok ? 'qr_paid' : 'qr_not_found' })
    }
    return c.json({ ok: true, ignored: 'qr_not_paid' })
  }
  const result = applyPaymentResult(db as never, payment)
  return c.json({ ok: true, outcome: result.outcome, orderId: result.orderId, reason: result.reason })
})
