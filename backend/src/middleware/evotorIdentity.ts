/**
 * Идентификация запроса через Эвотор Cloud.
 *
 * Эвотор Cloud сам добавляет:
 *   X-Evotor-Store-Uuid, X-Evotor-Device-UUID, X-Evotor-User-Id, Authorization.
 * Никакой локальной регистрации кассы нет: эти данные — уже существующие сущности Эвотора.
 * Локальный кэш evotor_devices не является воротами доступа.
 */
import { createMiddleware } from 'hono/factory'
import { config } from '../config'
import { db } from '../db'
import { bad } from '../lib/errors'
import { proxyCredentialValid } from './evotorProxy'

export type EvotorIdentity = {
  storeUuid: string | null
  deviceUuid: string | null
  userId: string | null
  storeId: number | null
}

type ReqLike = {
  req: {
    header: (name: string) => string | undefined
    query: (name: string) => string | undefined
  }
}

function clean(value: string | undefined): string | null {
  const s = (value ?? '').trim()
  return s ? s.slice(0, 80) : null
}

export function evotorStoreUuidFrom(c: ReqLike): string | null {
  const header = clean(c.req.header('X-Evotor-Store-Uuid'))
  const query = clean(c.req.query('storeUuid'))
  if (header) {
    const list = header.split(',').map((x) => x.trim()).filter(Boolean)
    if (query && list.includes(query)) return query
    return list[0] ?? null
  }
  return query
}

export function evotorDeviceUuidFrom(c: ReqLike): string | null {
  return clean(
    c.req.header('X-Evotor-Device-UUID') ||
      c.req.header('X-Evotor-Device-Uuid') ||
      c.req.header('X-Device-Uuid'),
  )
}

export function evotorUserIdFrom(c: ReqLike): string | null {
  return clean(c.req.header('X-Evotor-User-Id') || c.req.header('X-User-Id'))
}

function onlyStoreId(): number | null {
  try {
    const rows = db.prepare('SELECT id FROM stores ORDER BY id LIMIT 2').all() as { id: number }[]
    return rows.length === 1 ? Number(rows[0]!.id) : null
  } catch {
    return null
  }
}

export function evotorLocalStoreId(storeUuid: string | null): number | null {
  if (!storeUuid) return onlyStoreId()
  try {
    const row = db.prepare('SELECT local_store_id AS id FROM evotor_stores WHERE store_uuid=?')
      .get(storeUuid) as { id: number | null } | undefined
    if (row?.id) return Number(row.id)
  } catch { /* */ }
  try {
    const row = db.prepare('SELECT id FROM stores WHERE evotor_uuid=? OR uuid=? LIMIT 1')
      .get(storeUuid, storeUuid) as { id: number } | undefined
    if (row?.id) return Number(row.id)
  } catch { /* */ }
  return onlyStoreId()
}

export function resolveEvotorIdentity(
  c: ReqLike,
  opts: { authErrorStatus?: 401 | 403; authErrorCode?: string; requireStore?: boolean } = {},
): EvotorIdentity {
  if (!config.evotorProxyToken) throw bad('proxy_not_configured', 503)
  if (!proxyCredentialValid(c.req.header('Authorization'))) {
    throw bad(opts.authErrorCode ?? 'proxy_forbidden', opts.authErrorStatus ?? 403)
  }
  const storeUuid = evotorStoreUuidFrom(c)
  if (opts.requireStore && !storeUuid) throw bad('store_uuid_required', 400)
  const deviceUuid = evotorDeviceUuidFrom(c)
  const userId = evotorUserIdFrom(c)
  const storeId = evotorLocalStoreId(storeUuid)
  // Обновляем last_seen только у уже синхронизированной из Эвотора кассы (не регистрируем новую).
  if (deviceUuid) {
    try {
      db.prepare(`
        UPDATE evotor_devices
        SET last_seen_at=?, evotor_user_id=COALESCE(?, evotor_user_id), updated_at=?
        WHERE device_uuid=?
      `).run(Date.now(), userId, Date.now(), deviceUuid)
    } catch { /* кэш может быть ещё не создан миграцией */ }
  }
  return { storeUuid, deviceUuid, userId, storeId }
}

export const evotorIdentity = createMiddleware(async (c, next) => {
  const identity = resolveEvotorIdentity(c)
  const ctx = c as unknown as { set: (k: string, v: unknown) => void }
  ctx.set('evotorIdentity', identity)
  ctx.set('evotorStoreUuid', identity.storeUuid)
  ctx.set('evotorDeviceUuid', identity.deviceUuid)
  ctx.set('evotorUserId', identity.userId)
  await next()
})
