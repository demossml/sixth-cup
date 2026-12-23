import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type Database from 'better-sqlite3'
import { config } from '../../config'

type Db = Database.Database
const now = () => Date.now()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const secretKey = () => createHash('sha256').update(config.jwtSecret || 'sixth-cup-webhook').digest()

export type EventTypeDef = { type: string; version: number; description: string; schema: Record<string, unknown> }

const EVENT_TYPE_NAMES: Array<[string, string]> = [
  ['shift.opened', 'Смена открыта'],
  ['shift.closed', 'Смена закрыта'],
  ['shift.updated', 'Смена изменена'],
  ['receipt.created', 'Чек создан'],
  ['receipt.paid', 'Чек оплачен'],
  ['receipt.refunded', 'Чек возврата'],
  ['receipt.cancelled', 'Чек отменён'],
  ['receipt.printed', 'Чек напечатан'],
  ['order.created', 'Заказ создан'],
  ['order.accepted', 'Заказ принят'],
  ['order.cooking', 'Заказ готовится'],
  ['order.ready', 'Заказ готов'],
  ['order.eta_changed', 'Изменён ETA заказа'],
  ['order.arriving', 'Гость подходит'],
  ['order.paid', 'Заказ оплачен'],
  ['order.picked_up', 'Заказ выдан'],
  ['order.cancelled', 'Заказ отменён'],
  ['order.rejected', 'Заказ отклонён'],
  ['order.expired', 'Заказ истёк'],
  ['payment.created', 'Платёж создан'],
  ['payment.succeeded', 'Платёж успешен'],
  ['payment.failed', 'Платёж не прошёл'],
  ['payment.refunded', 'Платёж возвращён'],
  ['qr_payment.pending', 'QR-платёж ожидает'],
  ['qr_payment.paid', 'QR-платёж оплачен'],
  ['qr_payment.expired', 'QR-платёж истёк'],
  ['qr_payment.cancelled', 'QR-платёж отменён'],
  ['customer.created', 'Клиент создан'],
  ['card.issued', 'Карта выдана'],
  ['loyalty.cashback_accrued', 'Начислен кэшбэк'],
  ['loyalty.cashback_spent', 'Списан кэшбэк'],
  ['loyalty.voucher_issued', 'Ваучер выдан'],
  ['loyalty.voucher_used', 'Ваучер использован'],
  ['loyalty.voucher_expired', 'Ваучер истёк'],
  ['loyalty.level_changed', 'Уровень лояльности изменён'],
  ['offer.claimed', 'Оффер получен'],
  ['offer.redeemed', 'Оффер погашен'],
  ['subscription.activated', 'Подписка активирована'],
  ['subscription.cancelled', 'Подписка отменена'],
  ['subscription.expired', 'Подписка истекла'],
  ['subscription.redeemed', 'Напиток по подписке получен'],
  ['gift_card.created', 'Сертификат создан'],
  ['gift_card.activated', 'Сертификат активирован'],
  ['gift_card.redeemed', 'Сертификат погашен'],
  ['gift_card.cancelled', 'Сертификат отменён'],
  ['referral.completed', 'Реферал завершён'],
  ['drop.waitlisted', 'Запись в лист ожидания'],
  ['game.quest_completed', 'Игровой квест выполнен'],
  ['catalog.product_created', 'Товар создан'],
  ['catalog.product_updated', 'Товар изменён'],
  ['catalog.product_archived', 'Товар архивирован'],
  ['catalog.price_changed', 'Цена изменена'],
  ['catalog.stop_list_updated', 'Стоп-лист изменён'],
  ['catalog.combo_updated', 'Комбо изменено'],
  ['catalog.menu_published', 'Меню опубликовано'],
  ['catalog.sync_failed', 'Синхронизация каталога не прошла'],
  ['catalog.drift_detected', 'Обнаружено расхождение каталога'],
  ['stock.movement_created', 'Движение склада'],
  ['stock.balance_changed', 'Остаток склада изменён'],
  ['stock.low', 'Низкий остаток'],
  ['stock.negative', 'Отрицательный остаток'],
  ['invoice.created', 'Накладная создана'],
  ['invoice.updated', 'Накладная изменена'],
  ['invoice.posted', 'Накладная проведена'],
  ['invoice.accepted', 'Накладная принята частично'],
  ['invoice.cancelled', 'Накладная отменена'],
  ['purchase_order.status_changed', 'Статус заказа поставщику изменён'],
  ['supplier_price_list.updated', 'Прайс-лист обновлён'],
  ['cost.updated', 'Себестоимость обновлена'],
  ['timesheet.plan_published', 'План табеля опубликован'],
  ['timesheet.fact_updated', 'Факт табеля обновлён'],
  ['timesheet.override_created', 'Корректировка табеля создана'],
  ['timesheet.override_deleted', 'Корректировка табеля удалена'],
  ['timesheet.override_approved', 'Корректировка табеля подтверждена'],
  ['timesheet.override_rejected', 'Корректировка табеля отклонена'],
  ['period.closed', 'Период закрыт'],
  ['period.reopened', 'Период переоткрыт'],
  ['period.posted', 'Период проведён'],
  ['payroll.updated', 'Зарплата обновлена'],
  ['deduction.updated', 'Удержание обновлено'],
  ['device.registered', 'Устройство зарегистрировано'],
  ['device.revoked', 'Устройство отозвано'],
  ['staff.created', 'Сотрудник создан'],
  ['staff.updated', 'Сотрудник изменён'],
  ['feature_flag.changed', 'Feature flag изменён'],
  ['period_lock.changed', 'Блокировка периода изменена'],
  ['backup.completed', 'Резервная копия создана'],
  ['backup.failed', 'Резервная копия не создана'],
  ['approval.requested', 'Запрошено подтверждение'],
  ['approval.confirmed', 'Подтверждение получено'],
  ['approval.rejected', 'Подтверждение отклонено'],
  ['webhook.test', 'Тестовая доставка webhook'],
]

const baseSchema = {
  type: 'object',
  additionalProperties: true,
  required: ['id', 'type', 'version', 'occurredAt'],
  properties: {
    id: { type: 'string' },
    type: { type: 'string' },
    version: { type: 'integer' },
    occurredAt: { type: 'string', format: 'date-time' },
    storeUuid: { type: ['string', 'null'] },
    sequence: { type: 'integer' },
    actor: { type: 'object', additionalProperties: true },
    data: { type: 'object', additionalProperties: true },
  },
}

export function eventTypeDefinitions(): EventTypeDef[] {
  return EVENT_TYPE_NAMES.map(([type, description]) => ({ type, version: 1, description, schema: baseSchema }))
}

export function ensureWebhookTables(db: Db): void {
  // Tables are created by migration 164; this is a safe fallback for old/dev DBs.
  db.exec(`CREATE TABLE IF NOT EXISTS event_types (type TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, description TEXT, schema_json TEXT, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, PRIMARY KEY (type, version));
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, type TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, store_uuid TEXT, sequence INTEGER NOT NULL, occurred_at INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS webhook_subscriptions (id TEXT PRIMARY KEY, key_id INTEGER NOT NULL, url TEXT NOT NULL, secret_enc TEXT NOT NULL, event_types_json TEXT NOT NULL, store_uuids_json TEXT, active INTEGER NOT NULL DEFAULT 1, description TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS webhook_deliveries (id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, event_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL, last_status INTEGER, last_error TEXT, created_at INTEGER NOT NULL, delivered_at INTEGER, UNIQUE(subscription_id, event_id));
CREATE TABLE IF NOT EXISTS webhook_delivery_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, delivery_id TEXT NOT NULL, attempt INTEGER NOT NULL, status TEXT NOT NULL, response_status INTEGER, duration_ms INTEGER, error TEXT, created_at INTEGER NOT NULL)`)
  const ins = db.prepare('INSERT OR IGNORE INTO event_types(type,version,description,schema_json,active,created_at) VALUES(?,?,?,?,1,?)')
  const t = now()
  for (const e of eventTypeDefinitions()) ins.run(e.type, e.version, e.description, JSON.stringify(e.schema), t)
}

function encryptSecret(secret: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secretKey(), iv)
  const ct = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, ct]).toString('base64url')
}
function decryptSecret(enc: string): string {
  const raw = Buffer.from(enc, 'base64url')
  const iv = raw.subarray(0, 12)
  const tag = raw.subarray(12, 28)
  const ct = raw.subarray(28)
  const decipher = createDecipheriv('aes-256-gcm', secretKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8')
}

function isPrivateAddress(host: string): boolean {
  const ip = host.toLowerCase()
  if (ip === 'localhost' || ip === '::1' || ip.startsWith('127.')) return true
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true
  if (isIP(ip) === 6 && (ip === '::' || ip.startsWith('::ffff:127.') || ip.startsWith('::ffff:10.') || ip.startsWith('::ffff:192.168.') || ip.startsWith('::ffff:172.'))) return true
  return false
}

export function assertSafeWebhookUrl(raw: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new Error('invalid_webhook_url') }
  if (u.username || u.password) throw new Error('webhook_url_credentials_forbidden')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  const devLocal = Boolean(config.isDev && local)
  if (u.protocol !== 'https:' && !devLocal) throw new Error('webhook_https_required')
  if (isPrivateAddress(host) && !devLocal) throw new Error('webhook_private_address_forbidden')
  if (u.port && !['443'].includes(u.port) && !devLocal) throw new Error('webhook_port_forbidden')
  if (u.href.length > 2048) throw new Error('webhook_url_too_long')
  return u
}

export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

function parseJsonArray(v: unknown): string[] {
  try { const a = JSON.parse(String(v ?? '[]')); return Array.isArray(a) ? a.map(String) : [] } catch { return [] }
}
function isKnownType(db: Db, type: string): boolean {
  const r = db.prepare('SELECT 1 AS ok FROM event_types WHERE type=? AND active=1').get(type) as { ok?: number } | undefined
  return Boolean(r?.ok)
}
function publicSub(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    keyId: Number(row.key_id),
    url: String(row.url),
    eventTypes: parseJsonArray(row.event_types_json),
    storeUuids: parseJsonArray(row.store_uuids_json),
    active: Boolean(row.active),
    description: bodyText(row.description),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}
function bodyText(v: unknown): string | null { return v == null ? null : String(v) }

export function createWebhookSubscription(db: Db, keyId: number, input: { url: string; eventTypes?: string[]; storeUuids?: string[]; description?: string; active?: boolean }) {
  ensureWebhookTables(db)
  assertSafeWebhookUrl(input.url)
  const types = [...new Set((input.eventTypes ?? []).map(String).filter(Boolean))]
  if (!types.length) throw new Error('event_types_required')
  for (const t of types) if (!isKnownType(db, t)) throw new Error(`unknown_event_type:${t}`)
  const rawSecret = `whsec_${randomBytes(24).toString('base64url')}`
  const id = `wh_${randomUUID()}`
  const t = now()
  db.prepare(`INSERT INTO webhook_subscriptions(id,key_id,url,secret_enc,event_types_json,store_uuids_json,active,description,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, keyId, input.url, encryptSecret(rawSecret), JSON.stringify(types), input.storeUuids?.length ? JSON.stringify([...new Set(input.storeUuids.map(String))]) : null, input.active === false ? 0 : 1, input.description ?? null, t, t)
  const row = db.prepare('SELECT * FROM webhook_subscriptions WHERE id=?').get(id) as Record<string, unknown>
  return { subscription: publicSub(row), secret: rawSecret }
}

export function listWebhookSubscriptions(db: Db, keyId: number) {
  ensureWebhookTables(db)
  const rows = db.prepare('SELECT * FROM webhook_subscriptions WHERE key_id=? ORDER BY created_at DESC').all(keyId) as Record<string, unknown>[]
  return rows.map(publicSub)
}
export function getWebhookSubscription(db: Db, keyId: number, id: string) {
  ensureWebhookTables(db)
  const row = db.prepare('SELECT * FROM webhook_subscriptions WHERE id=? AND key_id=?').get(id, keyId) as Record<string, unknown> | undefined
  return row ? publicSub(row) : null
}
export function updateWebhookSubscription(db: Db, keyId: number, id: string, input: { url?: string; eventTypes?: string[]; storeUuids?: string[] | null; description?: string | null; active?: boolean }) {
  ensureWebhookTables(db)
  const row = db.prepare('SELECT * FROM webhook_subscriptions WHERE id=? AND key_id=?').get(id, keyId) as Record<string, unknown> | undefined
  if (!row) return null
  if (input.url !== undefined) assertSafeWebhookUrl(input.url)
  const types = input.eventTypes === undefined ? parseJsonArray(row.event_types_json) : [...new Set(input.eventTypes.map(String).filter(Boolean))]
  if (!types.length) throw new Error('event_types_required')
  for (const t of types) if (!isKnownType(db, t)) throw new Error(`unknown_event_type:${t}`)
  const storeUuids = input.storeUuids === undefined ? row.store_uuids_json : (input.storeUuids && input.storeUuids.length ? JSON.stringify([...new Set(input.storeUuids.map(String))]) : null)
  const t = now()
  db.prepare('UPDATE webhook_subscriptions SET url=?, event_types_json=?, store_uuids_json=?, description=?, active=?, updated_at=? WHERE id=? AND key_id=?')
    .run(input.url ?? row.url, JSON.stringify(types), storeUuids, input.description === undefined ? row.description : input.description, input.active === undefined ? row.active : (input.active ? 1 : 0), t, id, keyId)
  const updated = db.prepare('SELECT * FROM webhook_subscriptions WHERE id=? AND key_id=?').get(id, keyId) as Record<string, unknown>
  return publicSub(updated)
}
export function deleteWebhookSubscription(db: Db, keyId: number, id: string): boolean {
  ensureWebhookTables(db)
  const r = db.prepare('UPDATE webhook_subscriptions SET active=0, updated_at=? WHERE id=? AND key_id=?').run(now(), id, keyId)
  return Number(r.changes) > 0
}
export function rotateWebhookSecret(db: Db, keyId: number, id: string): string | null {
  ensureWebhookTables(db)
  const row = db.prepare('SELECT id FROM webhook_subscriptions WHERE id=? AND key_id=?').get(id, keyId)
  if (!row) return null
  const secret = `whsec_${randomBytes(24).toString('base64url')}`
  db.prepare('UPDATE webhook_subscriptions SET secret_enc=?, updated_at=? WHERE id=? AND key_id=?').run(encryptSecret(secret), now(), id, keyId)
  return secret
}

export function emitEvent(db: Db, input: { type: string; storeUuid?: string | null; data?: Record<string, unknown>; actor?: Record<string, unknown>; traceId?: string | null; occurredAt?: number }) {
  ensureWebhookTables(db)
  const t = input.occurredAt ?? now()
  if (!isKnownType(db, input.type)) throw new Error(`unknown_event_type:${input.type}`)
  const id = `evt_${randomUUID()}`
  const seqRow = db.prepare('SELECT COALESCE(MAX(sequence),0)+1 AS n FROM events WHERE store_uuid IS ?').get(input.storeUuid ?? null) as { n: number }
  const sequence = Number(seqRow?.n ?? 1)
  const payload = {
    id,
    type: input.type,
    version: 1,
    occurredAt: new Date(t).toISOString(),
    storeUuid: input.storeUuid ?? null,
    sequence,
    actor: input.actor ?? { type: 'system' },
    data: input.data ?? {},
    traceId: input.traceId ?? null,
  }
  const expiresAt = t + 90 * 86_400_000
  db.prepare('INSERT INTO events(id,type,version,store_uuid,sequence,occurred_at,payload_json,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, input.type, 1, input.storeUuid ?? null, sequence, t, JSON.stringify(payload), now(), expiresAt)
  const subs = db.prepare('SELECT * FROM webhook_subscriptions WHERE active=1').all() as Record<string, unknown>[]
  const insertDelivery = db.prepare(`INSERT OR IGNORE INTO webhook_deliveries(id,subscription_id,event_id,status,attempts,next_attempt_at,created_at) VALUES(?,?,?,'pending',0,?,?)`)
  const createdDeliveries: string[] = []
  for (const s of subs) {
    const types = parseJsonArray(s.event_types_json)
    const stores = parseJsonArray(s.store_uuids_json)
    if (!types.includes(input.type)) continue
    if (stores.length && (!input.storeUuid || !stores.includes(input.storeUuid))) continue
    const did = `dlv_${randomUUID()}`
    insertDelivery.run(did, String(s.id), id, now(), now())
    createdDeliveries.push(did)
  }
  return { event: payload, deliveryIds: createdDeliveries }
}

export function createTestWebhookDelivery(db: Db, keyId: number, subscriptionId: string) {
  ensureWebhookTables(db)
  const row = db.prepare('SELECT * FROM webhook_subscriptions WHERE id=? AND key_id=?').get(subscriptionId, keyId) as Record<string, unknown> | undefined
  if (!row) return null
  const { event } = emitEvent(db, { type: 'webhook.test', storeUuid: null, data: { test: true, source: 'webhook.test', subscriptionId }, actor: { type: 'external_agent', keyId } })
  // emitEvent created deliveries for all matching subscriptions; keep only this subscription's delivery for the test.
  const did = `dlv_${randomUUID()}`
  db.prepare(`INSERT OR IGNORE INTO webhook_deliveries(id,subscription_id,event_id,status,attempts,next_attempt_at,created_at) VALUES(?,?,?,'pending',0,?,?)`)
    .run(did, subscriptionId, event.id, now(), now())
  return { event, deliveryId: did }
}

export function listWebhookDeliveries(db: Db, keyId: number, subscriptionId: string, limit = 50) {
  ensureWebhookTables(db)
  const sub = db.prepare('SELECT id FROM webhook_subscriptions WHERE id=? AND key_id=?').get(subscriptionId, keyId)
  if (!sub) return null
  const rows = db.prepare(`SELECT d.*, e.type, e.occurred_at FROM webhook_deliveries d JOIN events e ON e.id=d.event_id WHERE d.subscription_id=? ORDER BY d.created_at DESC LIMIT ?`).all(subscriptionId, Math.max(1, Math.min(200, limit))) as Record<string, unknown>[]
  return rows.map((r) => ({ id: String(r.id), subscriptionId: String(r.subscription_id), eventId: String(r.event_id), type: String(r.type), status: String(r.status), attempts: Number(r.attempts), lastStatus: r.last_status ?? null, lastError: r.last_error ?? null, createdAt: Number(r.created_at), deliveredAt: r.delivered_at ?? null }))
}
export function replayWebhookDelivery(db: Db, keyId: number, deliveryId: string): boolean {
  ensureWebhookTables(db)
  const row = db.prepare(`SELECT d.id FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id WHERE d.id=? AND s.key_id=?`).get(deliveryId, keyId)
  if (!row) return false
  db.prepare(`UPDATE webhook_deliveries SET status='pending', attempts=0, next_attempt_at=?, last_error=NULL WHERE id=?`).run(now(), deliveryId)
  return true
}
export function listEvents(db: Db, filter: { storeUuids?: string[]; since?: number; until?: number; types?: string[]; limit?: number; cursor?: string | null }) {
  ensureWebhookTables(db)
  const where: string[] = []
  const args: unknown[] = []
  if (filter.since != null) { where.push('occurred_at >= ?'); args.push(filter.since) }
  if (filter.until != null) { where.push('occurred_at <= ?'); args.push(filter.until) }
  if (filter.storeUuids?.length) { where.push(`LOWER(store_uuid) IN (${filter.storeUuids.map(() => '?').join(',')})`); args.push(...filter.storeUuids.map((s) => s.toLowerCase())) }
  if (filter.types?.length) { where.push(`type IN (${filter.types.map(() => '?').join(',')})`); args.push(...filter.types) }
  if (filter.cursor) { where.push('id > ?'); args.push(filter.cursor) }
  const limit = Math.max(1, Math.min(500, filter.limit ?? 100))
  const sql = `SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY occurred_at ASC, id ASC LIMIT ?`
  const rows = db.prepare(sql).all(...args, limit) as Record<string, unknown>[]
  return rows.map((r) => ({ id: String(r.id), type: String(r.type), version: Number(r.version), storeUuid: r.store_uuid ?? null, sequence: Number(r.sequence), occurredAt: Number(r.occurred_at), payload: (() => { try { return JSON.parse(String(r.payload_json)) } catch { return null } })(), createdAt: Number(r.created_at) }))
}

async function assertSafeResolvedUrl(u: URL): Promise<void> {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || isIP(host)) { assertSafeWebhookUrl(u.href); return }
  const addrs = await lookup(host, { all: true }).catch(() => [])
  if (!addrs.length) throw new Error('webhook_dns_failed')
  for (const a of addrs) {
    if (isPrivateAddress(a.address)) throw new Error('webhook_private_address_forbidden')
  }
}

const RETRY_DELAYS = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 86_400_000, 86_400_000, 86_400_000]

export async function processPendingWebhookDeliveries(db: Db, opts: { limit?: number; fetchImpl?: typeof fetch } = {}) {
  ensureWebhookTables(db)
  const f = opts.fetchImpl ?? fetch
  const rows = db.prepare(`SELECT d.*, s.url, s.secret_enc, e.payload_json, e.type, e.id AS event_id
    FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id JOIN events e ON e.id=d.event_id
    WHERE d.status IN ('pending','failed') AND d.next_attempt_at<=? AND s.active=1 ORDER BY d.next_attempt_at ASC LIMIT ?`).all(now(), Math.max(1, Math.min(100, opts.limit ?? 20))) as Record<string, unknown>[]
  let sent = 0, failed = 0
  for (const r of rows) {
    const deliveryId = String(r.id)
    const attempt = Number(r.attempts) + 1
    const t = now()
    const body = String(r.payload_json)
    let status = 0, error: string | null = null
    const started = now()
    try {
      const u = assertSafeWebhookUrl(String(r.url))
      await assertSafeResolvedUrl(u)
      const secret = decryptSecret(String(r.secret_enc))
      const ts = Math.floor(t / 1000)
      const res = await f(u.href, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': '6.7-Coffee-Webhooks/1.0',
          'X-6.7-Event-Id': String(r.event_id),
          'X-6.7-Event-Type': String(r.type),
          'X-6.7-Delivery-Id': deliveryId,
          'X-6.7-Timestamp': String(ts),
          'X-6.7-Signature': `t=${ts},v1=${signWebhook(secret, ts, body)}`,
          'X-6.7-Attempt': String(attempt),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      })
      status = res.status
      if (status < 200 || status >= 300) error = `http_${status}`
    } catch (e) {
      error = String((e as Error)?.message ?? e).slice(0, 300)
    }
    const ok = status >= 200 && status < 300
    const final = ok || attempt >= RETRY_DELAYS.length
    db.prepare('INSERT INTO webhook_delivery_attempts(delivery_id,attempt,status,response_status,duration_ms,error,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(deliveryId, attempt, ok ? 'succeeded' : 'failed', status || null, now() - started, error, now())
    if (ok) {
      db.prepare(`UPDATE webhook_deliveries SET status='succeeded', attempts=?, last_status=?, last_error=NULL, delivered_at=? WHERE id=?`).run(attempt, status, now(), deliveryId)
      sent++
    } else {
      const next = now() + (RETRY_DELAYS[Math.min(attempt - 1, RETRY_DELAYS.length - 1)])
      db.prepare(`UPDATE webhook_deliveries SET status=?, attempts=?, next_attempt_at=?, last_status=?, last_error=? WHERE id=?`)
        .run(final ? 'dead' : 'failed', attempt, next, status || null, error, deliveryId)
      failed++
    }
  }
  return { processed: rows.length, sent, failed }
}
