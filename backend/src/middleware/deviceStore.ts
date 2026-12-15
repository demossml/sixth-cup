import { createMiddleware } from 'hono/factory'
import { db } from '../db'
import { bad } from '../lib/errors'
import { hashToken } from './device'
import type { DeviceEnv } from './device'
import { config } from '../config'
import { proxyCredentialValid } from './evotorProxy'
import { resolveEvotorIdentity } from './evotorIdentity'

/** Точка кассы по uuid Эвотора: основная связь — `evotor_stores.local_store_id`. */
/** Единственная точка в системе (одноточечная установка) — принимается, только если она одна. */
function onlyStoreId(): number | null {
  try {
    const rows = db.prepare('SELECT id FROM stores ORDER BY id LIMIT 2').all() as { id: number }[]
    return rows.length === 1 ? Number(rows[0]!.id) : null
  } catch {
    return null
  }
}

export function storeIdFromEvotorUuid(storeUuid: string): number | null {
  try {
    const row = db.prepare('SELECT local_store_id AS id FROM evotor_stores WHERE store_uuid=?')
      .get(storeUuid) as { id: number | null } | undefined
    if (row?.id) return Number(row.id)
  } catch { /* таблицы может не быть в минимальной БД */ }
  try {
    const row = db.prepare('SELECT id FROM stores WHERE evotor_uuid=? OR uuid=? LIMIT 1')
      .get(storeUuid, storeUuid) as { id: number } | undefined
    if (row?.id) return Number(row.id)
  } catch { /* колонок может не быть */ }
  // Связь касса↔точка в админке могла не создаваться: в одноточечной установке берём эту точку.
  return onlyStoreId()
}

/**
 * Авторизация кассы для экрана заказов предзаказа.
 *
 * Касса ходит двумя путями:
 *  1) `X-Device-Token` — токен после enroll (смоук, новые сборки);
 *  2) `X-Evotor-Store-Uuid` + `Authorization`, который подставляет облако Эвотора.
 *     Именно так APK зовёт все остальные `/api/devices/*`; enroll в APK нет вообще.
 *
 * P0-01: `X-Evotor-Store-Uuid` — это маршрутизация, а не пароль. Раньше один этот
 * заголовок открывал экран заказов и смену статусов. Теперь нужен реальный
 * credential: либо device token, либо валидный `EVOTOR_PROXY_TOKEN` в `Authorization`.
 */
export const deviceStoreAuth = createMiddleware<DeviceEnv>(async (c, next) => {
  // Legacy direct-smoke token остаётся только для старых сборок; приоритет — Эвотор Cloud.
  if (!c.req.header('Authorization') && c.req.header('X-Device-Token')) {
    const token = c.req.header('X-Device-Token')!
    const d = db.prepare('SELECT id, store_id, revoked FROM devices WHERE token_hash=?')
      .get(hashToken(token)) as { id: number; store_id: number; revoked: number } | undefined
    if (!d || d.revoked) throw bad('Invalid device', 401)
    c.set('deviceId', d.id)
    c.set('storeId', d.store_id)
    await next()
    return
  }
  // Касса через Эвотор Cloud: Authorization + X-Evotor-Store-Uuid/X-Evotor-Device-UUID.
  // Никакой локальной регистрации кассы не требуется; точка берётся из данных Эвотора.
  const identity = resolveEvotorIdentity(c, { authErrorStatus: 401, authErrorCode: 'Unauthorized' })
  const storeId = identity.storeId
  if (!storeId) throw bad(identity.storeUuid ? 'unknown_store' : 'Unauthorized', identity.storeUuid ? 404 : 401)
  c.set('deviceId', 0)
  c.set('storeId', storeId)
  await next()
})
