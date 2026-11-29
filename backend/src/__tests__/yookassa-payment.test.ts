/**
 * P2 (MVP ЮKassa): создание платежа, webhook, сверка и идемпотентность.
 *
 * Сети и реальных ключей нет: HTTP-транспорт ЮKassa подменяется фейком, поэтому проверяем
 * именно нашу логику — какую сумму отправляем, что делаем с `succeeded`/`canceled`,
 * что происходит при повторе webhook и при расхождении суммы.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-yookassa-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'
process.env.PUBLIC_BASE_URL = 'https://app.test'
process.env.YOOKASSA_SHOP_ID = 'test-shop'
process.env.YOOKASSA_SECRET_KEY = 'test-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { ensureCard } = await import('../modules/loyalty/proof')
const { ensurePreorderTables } = await import('../modules/orders/service')
const { ensurePaymentTables } = await import('../modules/payments/service')
const { yookassaInternals } = await import('../modules/payments/yookassa')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }
const JSONH = { 'content-type': 'application/json' }

type FakeYk = {
  id: string
  status: string
  amount: { value: string; currency: string }
  paid: boolean
  metadata: { orderId: string }
  confirmation: { type: string; confirmation_url: string }
}

const paymentsById = new Map<string, FakeYk>()
const calls: { method: string; url: string; idempotenceKey: string | null; body: Record<string, unknown> | null }[] = []
let seq = 0

/** Фейковая ЮKassa: POST создаёт платёж, GET отдаёт текущее состояние (его и «подкручивают» тесты). */
yookassaInternals.setTransport(async (input, init) => {
  const method = String(init?.method ?? 'GET')
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
  const headers = (init?.headers ?? {}) as Record<string, string>
  calls.push({ method, url: String(input), idempotenceKey: headers['Idempotence-Key'] ?? null, body })
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })

  if (method === 'POST' && String(input).endsWith('/payments')) {
    const id = `yk-${++seq}`
    const amount = (body?.amount ?? {}) as { value?: string; currency?: string }
    const payment: FakeYk = {
      id,
      status: 'pending',
      paid: false,
      amount: { value: String(amount.value), currency: 'RUB' },
      metadata: (body?.metadata ?? {}) as { orderId: string },
      confirmation: { type: 'redirect', confirmation_url: `https://yoomoney.test/checkout/${id}` },
    }
    paymentsById.set(id, payment)
    return json(payment)
  }
  const id = String(input).split('/').pop()!
  const found = paymentsById.get(id)
  if (!found) return new Response('{"type":"error","code":"not_found"}', { status: 404 })
  return json(found)
})

let uniqSeq = 0
const uniq = (p: string) => `${p}-${++uniqSeq}`

async function guest(): Promise<{ token: string; userId: number }> {
  const r = await app.request('/api/auth/guest', { method: 'POST', headers: JSONH, body: '{}' })
  const { token } = (await r.json()) as { token: string }
  const me = await app.request('/api/loyalty/card', { headers: { Authorization: `Bearer ${token}` } })
  const j = (await me.json()) as { cardCode?: string }
  const row = db.prepare('SELECT id FROM users WHERE card_code=?').get(String(j.cardCode)) as { id: number }
  ensureCard(row.id)
  return { token, userId: Number(row.id) }
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` })

async function deviceToken(storeId: number): Promise<string> {
  const r = await app.request('/api/admin/devices', {
    method: 'POST', headers: H_ADMIN, body: JSON.stringify({ storeId, name: uniq('term') }),
  })
  const { enrollCode } = (await r.json()) as { enrollCode: string }
  const e = await app.request('/api/devices/enroll', {
    method: 'POST', headers: JSONH, body: JSON.stringify({ code: enrollCode }),
  })
  return ((await e.json()) as { deviceToken: string }).deviceToken
}

async function createOrder(token: string, storeId: number, productId: number, qty = 1) {
  const r = await app.request('/api/orders', {
    method: 'POST',
    headers: { ...JSONH, ...auth(token) },
    body: JSON.stringify({ storeId, items: [{ productId: String(productId), quantity: qty }] }),
  })
  const body = (await r.json()) as { order: { id: string; estimateTotal: number; paymentStatus: string | null } }
  return body.order
}

const pay = (token: string, id: string) =>
  app.request(`/api/orders/${id}/pay`, { method: 'POST', headers: { ...JSONH, ...auth(token) }, body: '{}' })

const webhook = (paymentId: string, event = 'payment.succeeded') =>
  app.request('/api/payments/yookassa/webhook', {
    method: 'POST',
    headers: JSONH,
    body: JSON.stringify({ type: 'notification', event, object: { id: paymentId } }),
  })

const orderRow = (id: string) =>
  db.prepare('SELECT status, payment_method, payment_status, paid_amount, payment_id FROM preorders WHERE id=?').get(id) as {
    status: string
    payment_method: string | null
    payment_status: string | null
    paid_amount: number | null
    payment_id: string | null
  }

const activeOrders = async (dev: string) => {
  const r = await app.request('/api/devices/orders/active', { headers: { 'X-Device-Token': dev } })
  return ((await r.json()) as { orders: { id: string; status: string }[] }).orders
}

const STORE = 1
const PRODUCT = 950
const EVOTOR_UUID = 'evo-uuid-950'
const EVOTOR_STORE_UUID = 'evotor-store-1'
const PRICE = 260

beforeEach(() => {
  ensurePreorderTables(db as never)
  ensurePaymentTables(db as never)
  db.prepare(`DELETE FROM app_settings WHERE key LIKE 'preorder%'`).run()
  db.prepare(`DELETE FROM preorders`).run()
  db.prepare(`DELETE FROM preorder_payments`).run()
  db.prepare(`DELETE FROM preorder_bans`).run()
  paymentsById.clear()
  calls.length = 0
  const t = Date.now()
  db.prepare(`INSERT OR REPLACE INTO stores(id,name,address) VALUES(?,?,?)`).run(STORE, 'Тестовая', 'ул. Тест, 1')
  db.prepare(`INSERT OR REPLACE INTO evotor_stores(store_uuid,name,local_store_id,updated_at) VALUES(?,?,?,?)`)
    .run(EVOTOR_STORE_UUID, 'Тестовая (Эвотор)', STORE, t)
  db.prepare(
    `INSERT OR REPLACE INTO products(id,name,price,available,icon,counts_as_cup,recipe_seconds,sort_order,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(PRODUCT, 'Капучино 300', PRICE, 1, 'Coffee', 1, 120, 1, t, t)
  db.prepare(`INSERT OR REPLACE INTO product_store_links(product_id,store_uuid,evotor_uuid,enabled,updated_at) VALUES(?,?,?,?,?)`)
    .run(PRODUCT, EVOTOR_STORE_UUID, EVOTOR_UUID, 1, t)
})

describe('P2: создание платежа', () => {
  it('создаёт платёж на серверную сумму, с Idempotence-Key и return_url на заказ', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT, 2)
    const r = await pay(g.token, order.id)
    expect(r.status).toBe(200)
    const body = (await r.json()) as { ok: boolean; confirmationUrl: string; paymentId: string; amountRub: number }
    expect(body.ok).toBe(true)
    expect(body.amountRub).toBe(PRICE * 2)
    expect(body.confirmationUrl).toContain('yoomoney.test/checkout/')

    const created = calls.find((c) => c.method === 'POST')!
    expect(created.idempotenceKey).toBe(`ord-${order.id}-1`)
    expect((created.body?.amount as { value: string }).value).toBe(`${PRICE * 2}.00`)
    expect((created.body?.confirmation as { return_url: string }).return_url)
      .toBe(`https://app.test/cart?order=${order.id}&paid=1`)
    expect((created.body?.metadata as { orderId: string }).orderId).toBe(order.id)

    const row = orderRow(order.id)
    expect(row.payment_status).toBe('pending')
    expect(row.payment_method).toBe('online')
    expect(row.payment_id).toBe(body.paymentId)
  })

  it('повторное «Оплатить» переиспользует живой платёж, а не создаёт второй', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT)
    const first = (await (await pay(g.token, order.id)).json()) as { paymentId: string; confirmationUrl: string }
    const second = (await (await pay(g.token, order.id)).json()) as { paymentId: string; confirmationUrl: string }
    expect(second.paymentId).toBe(first.paymentId)
    expect(second.confirmationUrl).toBe(first.confirmationUrl)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('неоплаченный онлайн-черновик касса не видит', async () => {
    const g = await guest()
    const dev = await deviceToken(STORE)
    const order = await createOrder(g.token, STORE, PRODUCT)
    await pay(g.token, order.id)
    expect((await activeOrders(dev)).some((o) => o.id === order.id)).toBe(false)
  })
})

describe('P2: webhook', () => {
  it('payment.succeeded → заказ оплачен и сразу принят в работу кассой', async () => {
    const g = await guest()
    const dev = await deviceToken(STORE)
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }

    paymentsById.get(paymentId)!.status = 'succeeded'
    paymentsById.get(paymentId)!.paid = true
    const hook = await webhook(paymentId)
    expect(hook.status).toBe(200)
    expect(((await hook.json()) as { outcome: string }).outcome).toBe('paid')

    const row = orderRow(order.id)
    expect(row.status).toBe('accepted')
    expect(row.payment_status).toBe('paid')
    expect(row.paid_amount).toBe(PRICE)

    const active = await activeOrders(dev)
    expect(active.find((o) => o.id === order.id)?.status).toBe('accepted')

    const mine = await app.request(`/api/orders/${order.id}`, { headers: auth(g.token) })
    const j = (await mine.json()) as { order: { paymentStatus: string; status: string; paymentMethod: string } }
    expect(j.order.paymentStatus).toBe('paid')
    expect(j.order.paymentMethod).toBe('online')
  })

  it('повтор webhook идемпотентен: статусы не дублируются и не откатываются', async () => {
    const g = await guest()
    const dev = await deviceToken(STORE)
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }
    paymentsById.get(paymentId)!.status = 'succeeded'
    paymentsById.get(paymentId)!.paid = true

    await webhook(paymentId)
    // Касса уже начала готовить — повтор webhook не должен ничего ломать.
    await app.request(`/api/devices/orders/${order.id}/status`, {
      method: 'PATCH', headers: { ...JSONH, 'X-Device-Token': dev }, body: JSON.stringify({ status: 'cooking' }),
    })
    const again = await webhook(paymentId)
    expect(((await again.json()) as { outcome: string }).outcome).toBe('paid')

    expect(orderRow(order.id).status).toBe('cooking')
    const rows = db.prepare('SELECT COUNT(*) AS c FROM preorder_payments WHERE order_id=?').get(order.id) as { c: number }
    expect(rows.c).toBe(1)
  })

  it('телу webhook не доверяем: в API платёж ещё pending — заказ не оплачен', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }
    // В теле — succeeded, но источник истины (GET /v3/payments) говорит pending.
    const r = await app.request('/api/payments/yookassa/webhook', {
      method: 'POST', headers: JSONH,
      body: JSON.stringify({ event: 'payment.succeeded', object: { id: paymentId, status: 'succeeded' } }),
    })
    expect(((await r.json()) as { outcome: string }).outcome).toBe('pending')
    expect(orderRow(order.id).payment_status).toBe('pending')
    expect(orderRow(order.id).status).toBe('draft')
  })

  it('сумма платежа ≠ сумме заказа: не принимаем и помечаем на ручной возврат', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }
    paymentsById.get(paymentId)!.status = 'succeeded'
    paymentsById.get(paymentId)!.paid = true
    paymentsById.get(paymentId)!.amount = { value: '1.00', currency: 'RUB' }

    const r = await webhook(paymentId)
    expect(((await r.json()) as { outcome: string; reason: string }).reason).toBe('amount_mismatch')
    const row = orderRow(order.id)
    expect(row.status).toBe('draft')
    expect(row.payment_status).toBe('refund_needed')
  })

  it('payment.canceled → платёж провален, заказ остаётся черновиком', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }
    paymentsById.get(paymentId)!.status = 'canceled'
    const r = await webhook(paymentId, 'payment.canceled')
    expect(((await r.json()) as { outcome: string }).outcome).toBe('failed')
    expect(orderRow(order.id).payment_status).toBe('failed')
    expect(orderRow(order.id).status).toBe('draft')
  })

  it('чужой/неизвестный платёж не трогает заказы', async () => {
    const r = await webhook('unknown-payment')
    expect(r.status).toBe(200)
    expect(((await r.json()) as { ignored?: string }).ignored).toBe('payment_not_found')
  })
})

describe('P2: сверка при потерянном webhook', () => {
  it('GET /api/orders/:id сам спрашивает ЮKassa и закрывает оплату', async () => {
    const g = await guest()
    const order = await createOrder(g.token, STORE, PRODUCT)
    const { paymentId } = (await (await pay(g.token, order.id)).json()) as { paymentId: string }
    // Гость оплатил, но webhook до нас не дошёл.
    paymentsById.get(paymentId)!.status = 'succeeded'
    paymentsById.get(paymentId)!.paid = true

    const r = await app.request(`/api/orders/${order.id}`, { headers: auth(g.token) })
    const j = (await r.json()) as { order: { paymentStatus: string; status: string } }
    expect(j.order.paymentStatus).toBe('paid')
    expect(j.order.status).toBe('accepted')
  })
})

describe('P2: выключенная онлайн-оплата', () => {
  it('без ключей /pay отвечает 503 и заказ не меняется', async () => {
    const shop = process.env.YOOKASSA_SHOP_ID
    const secret = process.env.YOOKASSA_SECRET_KEY
    delete process.env.YOOKASSA_SHOP_ID
    delete process.env.YOOKASSA_SECRET_KEY
    try {
      const g = await guest()
      const order = await createOrder(g.token, STORE, PRODUCT)
      const r = await pay(g.token, order.id)
      expect(r.status).toBe(503)
      expect(((await r.json()) as { error: string }).error).toBe('payments_disabled')
      expect(orderRow(order.id).payment_status).toBeNull()
    } finally {
      process.env.YOOKASSA_SHOP_ID = shop
      process.env.YOOKASSA_SECRET_KEY = secret
    }
  })
})
