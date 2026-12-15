/** Admin view + synchronization for Evotor Cloud catalog. */
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { db } from '../../db'
import { EvotorClient } from '../../integrations/evotor/client/EvotorClient'
import { ProductPushService } from '../../integrations/evotor/sync/ProductPushService'
import { evotorConfig } from '../../config'
import { PollService } from '../../integrations/evotor/sync/PollService'
import { bad } from '../../lib/errors'
import { lockKey, lockedBy, tryLock, unlock } from '../../lib/storeLocks'
import {
  anyTokenConfigured,
  clientForStore,
  listActivePlainTokens,
} from '../../integrations/evotor/tokenStore'
import { ensureShowcaseForEvotorStore, refreshEvotorSnapshot } from './storeShowcase'
import { ensureEvotorDirectoryFresh, persistEvotorEmployees, syncEvotorDirectory } from '../../integrations/evotor/directorySync'


/**
 * Одна тяжёлая операция на точку за раз. Параллельный wipe/sync/push по одному storeUuid
 * удаляет и создаёт одни и те же товары одновременно → Эвотор отвечает 400 на отдельные позиции.
 */
function acquireStoreLock(kind: string, storeUuid: string) {
  const key = lockKey(storeUuid)
  if (!tryLock(key, kind)) {
    const busy = lockedBy(key)
    throw bad(
      busy
        ? `Операция с точкой уже идёт (${busy.op}). Дождитесь завершения и повторите.`
        : 'Операция с точкой уже идёт. Дождитесь завершения и повторите.',
      409,
    )
  }
  return key
}

function persistEmployees(items: Record<string, unknown>[]) {
  persistEvotorEmployees(db, items)
}

function asArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    for (const k of ['items', 'stores', 'employees', 'products', 'data']) {
      if (Array.isArray(o[k])) return o[k].filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    }
  }
  return []
}

/** Prefer admin-managed tokens; env EVOTOR_API_TOKEN remains fallback via tokenStore. */
function requireAnyToken(): void {
  if (!anyTokenConfigured(db)) throw bad('EVOTOR_API_TOKEN not set', 503)
}

function clientFor(storeUuid: string): EvotorClient {
  const value = clientForStore(db, storeUuid)
  if (!value.isConfigured) throw bad('EVOTOR_API_TOKEN not set', 503)
  return value
}

/** Aggregate getStores across all active tokens (multi-cabinet). */
async function fetchAllStoresFromCloud(): Promise<Record<string, unknown>[]> {
  requireAnyToken()
  const tokens = listActivePlainTokens(db)
  const byUuid = new Map<string, Record<string, unknown>>()
  const errors: string[] = []
  for (const tok of tokens) {
    try {
      const items = asArray(await new EvotorClient(tok).getStores())
      for (const o of items) {
        const uuid = String(o.uuid ?? o.id ?? '').trim()
        if (uuid) byUuid.set(uuid, o)
      }
    } catch (e) {
      errors.push(String(e).slice(0, 160))
    }
  }
  if (byUuid.size === 0 && errors.length) {
    throw bad(errors[0] || 'Failed to fetch stores', 502)
  }
  return [...byUuid.values()]
}

function ensureStoresSchema() {
  const cols = db.prepare(`PRAGMA table_info(evotor_stores)`).all() as { name: string }[]
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('sync_enabled')) {
    db.exec(`ALTER TABLE evotor_stores ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0`)
  }
}

function enabledStoreUuids(): string[] {
  ensureStoresSchema()
  return (db.prepare(`SELECT store_uuid FROM evotor_stores WHERE COALESCE(sync_enabled,0)=1`).all() as { store_uuid: string }[])
    .map((r) => r.store_uuid)
}


export const adminEvotorCatalog = new Hono()
  .get('/evotor/devices', async (c) => {
    try {
      await ensureEvotorDirectoryFresh(db).catch(() => null)
      const rows = db.prepare(`
        SELECT d.device_uuid AS deviceUuid, d.store_uuid AS storeUuid, d.name, d.evotor_user_id AS evotorUserId,
               d.device_model AS deviceModel, d.serial_number AS serialNumber, d.timezone_offset AS timezoneOffset,
               d.lat, d.lng, d.first_seen_at AS firstSeenAt, d.last_seen_at AS lastSeenAt, d.synced_at AS syncedAt,
               d.revoked, s.name AS storeName, s.address AS storeAddress,
               l.staff_id AS staffId, sm.name AS staffName
        FROM evotor_devices d
        LEFT JOIN evotor_stores s ON s.store_uuid=d.store_uuid
        LEFT JOIN staff_device_link l ON l.device_uuid=d.device_uuid
        LEFT JOIN staff_members sm ON sm.id=l.staff_id
        ORDER BY COALESCE(d.last_seen_at, d.synced_at, d.updated_at) DESC, d.device_uuid
      `).all()
      return c.json({ devices: rows })
    } catch (e) {
      throw bad(String(e), 500)
    }
  })
  .post('/evotor/sync-directory', async (c) => {
    const result = await syncEvotorDirectory(db)
    return c.json(result)
  })
  .get('/evotor/stores', async (c) => {
    try {
      ensureStoresSchema()
      await ensureEvotorDirectoryFresh(db).catch(() => null)
      const items = await fetchAllStoresFromCloud()
      const now = Date.now()
      // Do NOT overwrite sync_enabled on refresh from Cloud
      const upsert = db.prepare(`INSERT INTO evotor_stores(store_uuid,name,address,code,raw_json,updated_at,sync_enabled)
        VALUES(?,?,?,?,?,?,0) ON CONFLICT(store_uuid) DO UPDATE SET name=excluded.name,address=excluded.address,code=excluded.code,raw_json=excluded.raw_json,updated_at=excluded.updated_at`)
      for (const o of items) {
        const uuid = String(o.uuid ?? o.id ?? '').trim()
        if (!uuid) continue
        upsert.run(uuid, o.name ?? null, o.address ?? null, o.code ?? null, JSON.stringify(o), now)
        // Название/адрес в витрине не перезаписываем — только снимок «как в Эвоторе».
        refreshEvotorSnapshot(db as never, uuid)
        db.prepare(`INSERT OR IGNORE INTO evotor_sync_state(store_uuid,last_seen_close_ms) VALUES(?,0)`).run(uuid)
      }
      const flags = new Map(
        (db.prepare(`SELECT store_uuid, COALESCE(sync_enabled,0) AS sync_enabled FROM evotor_stores`).all() as { store_uuid: string; sync_enabled: number }[])
          .map((r) => [r.store_uuid, r.sync_enabled === 1]),
      )
      return c.json({
        stores: items.map((o) => {
          const uuid = String(o.uuid ?? o.id ?? '')
          return {
            uuid,
            name: o.name,
            address: o.address ?? null,
            code: o.code ?? null,
            syncEnabled: flags.get(uuid) === true,
          }
        }),
      })
    } catch (e) {
      // Эвотор недоступен — отдаём точки из кэша, иначе страница «Касса» мертва
      // и настройку меню кассы (у каждой точки своя) не открыть.
      try {
        ensureStoresSchema()
        const rows = db
          .prepare(`SELECT store_uuid AS uuid, name, address, code, COALESCE(sync_enabled,0) AS syncEnabled
                    FROM evotor_stores ORDER BY name COLLATE NOCASE`)
          .all() as { uuid: string; name: string | null; address: string | null; code: string | null; syncEnabled: number }[]
        if (!rows.length) throw bad(String(e), 502)
        return c.json({
          stores: rows.map((r) => ({ ...r, syncEnabled: r.syncEnabled === 1 })),
          stale: true,
          error: String(e),
        })
      } catch (fallbackErr) {
        if (fallbackErr && typeof fallbackErr === 'object' && 'status' in fallbackErr) throw fallbackErr
        throw bad(String(e), 502)
      }
    }
  })

  /**
   * Витрина гостя для облачной точки: создаёт локальную точку (`stores`) и привязывает её,
   * если привязки ещё нет. Повторный вызов возвращает существующую.
   */
  .post('/evotor/stores/:storeUuid/showcase', async (c) => {
    ensureStoresSchema()
    const storeUuid = c.req.param('storeUuid')
    const row = db.prepare('SELECT store_uuid FROM evotor_stores WHERE store_uuid=?').get(storeUuid)
    if (!row) throw bad('Store not found — сначала обновите список точек', 404)
    const made = ensureShowcaseForEvotorStore(db as never, storeUuid, null)
    if (!made) throw bad('Не удалось создать витрину: точка не найдена', 409)
    return c.json({ ok: true, storeId: made.storeId, created: made.created })
  })

  .patch('/evotor/stores/:storeUuid', zValidator('json', z.object({
    syncEnabled: z.boolean(),
  })), async (c) => {
    ensureStoresSchema()
    const storeUuid = c.req.param('storeUuid')
    const { syncEnabled } = c.req.valid('json')
    const row = db.prepare(`SELECT store_uuid FROM evotor_stores WHERE store_uuid=?`).get(storeUuid)
    if (!row) throw bad('Store not found — сначала обновите список точек', 404)
    db.prepare(`UPDATE evotor_stores SET sync_enabled=?, updated_at=? WHERE store_uuid=?`)
      .run(syncEnabled ? 1 : 0, Date.now(), storeUuid)
    return c.json({ ok: true, storeUuid, syncEnabled })
  })

  .get('/evotor/employees', async (c) => {
    try {
      requireAnyToken()
      const tokens = listActivePlainTokens(db)
      const items: Record<string, unknown>[] = []
      const seen = new Set<string>()
      for (const tok of tokens) {
        try {
          for (const o of asArray(await new EvotorClient(tok).getEmployees())) {
            const uuid = String(o.uuid ?? o.id ?? o.employeeUuid ?? '').trim()
            if (!uuid || seen.has(uuid)) continue
            seen.add(uuid)
            items.push(o)
          }
        } catch { /* try next token */ }
      }
      persistEmployees(items)
      return c.json({ employees: items.map((o) => ({
        uuid: o.uuid ?? o.id ?? o.employeeUuid,
        name: o.name ?? o.fullName ?? null,
        phone: o.phone ?? null,
        role: o.role ?? null,
        storeUuid: o.storeUuid ?? o.store_id ?? null,
      })) })
    } catch (e) {
      throw bad(String(e), 502)
    }
  })

  .post('/evotor/sync', zValidator('json', z.object({ storeUuid: z.string().optional() }).default({})), async (c) => {
    try {
      const p = c.req.valid('json')
      requireAnyToken()
      const svc = new ProductPushService(db)
      ensureStoresSchema()
      // Only stores with sync_enabled=1 (unless explicit storeUuid in body)
      const stores = p.storeUuid
        ? [p.storeUuid]
        : enabledStoreUuids()
      if (!stores.length) {
        return c.json({ stores: 0, catalog: [], employees: 0, note: 'Нет магазинов с галочкой sync. Включите точку во вкладке Точки.' })
      }
      const catalog: { storeUuid: string; pulled: unknown; pushed: unknown; failed: number; extrasFailed: number; errors: string[] }[] = []
      for (const storeUuid of stores) {
        const r = await svc.syncStore(storeUuid)
        catalog.push({ storeUuid, pulled: r.pulled, pushed: r.pushed, failed: r.pushed.errors.length, extrasFailed: r.pushed.extrasFailed, errors: r.pushed.errors.slice(0, 5) })
      }
      const failed = catalog.reduce((n, s) => n + s.failed, 0)
      const extrasFailed = catalog.reduce((n, s) => n + s.extrasFailed, 0)
      const result: Record<string, unknown> = { ok: failed === 0, stores: stores.length, catalog, failed, extrasFailed, extrasEnabled: evotorConfig.pushExtras }
      try {
        // Admin-managed tokens: employees are read per active token (env stays a fallback in tokenStore).
        const employeeRaw: Record<string, unknown>[] = []
        const seenEmployees = new Set<string>()
        for (const tok of listActivePlainTokens(db)) {
          try {
            for (const o of asArray(await new EvotorClient(tok).getEmployees())) {
              const uuid = String(o.uuid ?? o.id ?? o.employeeUuid ?? '').trim()
              if (!uuid || seenEmployees.has(uuid)) continue
              seenEmployees.add(uuid)
              employeeRaw.push(o)
            }
          } catch { /* try next token */ }
        }
        persistEmployees(employeeRaw)
        result.employees = employeeRaw.length
      } catch (employeeError) {
        result.employees = 0
        result.employeeError = String(employeeError).slice(0, 300)
      }
      return c.json(result)
    } catch (e) {
      throw bad(String(e), 502)
    }
  })

  .post('/evotor/stores/:storeUuid/sync', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    const lock = acquireStoreLock('sync', storeUuid)
    try {
      ensureStoresSchema()
      const en = db.prepare(`SELECT COALESCE(sync_enabled,0) AS e FROM evotor_stores WHERE store_uuid=?`).get(storeUuid) as { e: number } | undefined
      if (!en || en.e !== 1) throw bad('Магазин не включён для sync (поставьте галочку в Точки)', 403)
      const svc = new ProductPushService(db, clientFor(storeUuid))
      svc.resumeCatalog(storeUuid)
      const r = await svc.syncStore(storeUuid)
      const failed = r.pushed.errors.length
      return c.json({ ok: failed === 0, storeUuid, pulled: r.pulled, pushed: r.pushed.pushed, linked: r.pushed.linked, failed, extrasFailed: r.pushed.extrasFailed, errors: r.pushed.errors.slice(0, 5) })
    } catch (e) {
      if (String(e).includes('403') || String((e as any)?.status) === '403') throw e
      throw bad(String(e), 502)
    } finally {
      unlock(lock)
    }
  })

  .post('/evotor/stores/:storeUuid/push-products', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    const lock = acquireStoreLock('push', storeUuid)
    try {
      const r = await new ProductPushService(db, clientFor(storeUuid)).pushToStore(storeUuid)
      return c.json({ ok: r.errors.length === 0, ...r, failed: r.errors.length, errors: r.errors.slice(0, 5) })
    } catch (e) {
      throw bad(String(e), 502)
    } finally {
      unlock(lock)
    }
  })

  .get('/evotor/stores/:storeUuid/products', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    try {
      const raw = asArray(await clientFor(storeUuid).getProducts(storeUuid))
      const mapped = db.prepare(`SELECT l.product_id AS productId,l.evotor_uuid AS evotorUuid,p.name AS localName,p.catalog_source AS catalogSource
        FROM product_store_links l JOIN products p ON p.id=l.product_id WHERE l.store_uuid=?`).all(storeUuid)
      const byUuid = new Map((mapped as Record<string, unknown>[]).map((r) => [String(r.evotorUuid), r]))
      return c.json({
        count: raw.length,
        products: raw.slice(0, 200).map((o) => {
          const uuid = String(o.uuid ?? o.id ?? '')
          const local = byUuid.get(uuid)
          return { uuid, name: o.name, price: o.price, allowToSell: o.allowToSell ?? o.allow_to_sell, localProductId: local?.productId ?? null, catalogSource: local?.catalogSource ?? null }
        }),
      })
    } catch (e) {
      throw bad(String(e), 502)
    }
  })

  .get('/evotor/stores/:storeUuid/products/drift', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    try {
      return c.json(await new ProductPushService(db, clientFor(storeUuid)).verifyStore(storeUuid))
    } catch (e) {
      throw bad(String(e), 502)
    }
  })

  .get('/evotor/stores/:storeUuid/products/duplicates', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    try {
      return c.json(await new ProductPushService(db, clientFor(storeUuid)).findDuplicates(storeUuid))
    } catch (e) {
      throw bad(String(e), 502)
    }
  })

  
  .post('/evotor/stores/:storeUuid/wipe-catalog', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    const en = db.prepare(`SELECT COALESCE(sync_enabled,0) AS e FROM evotor_stores WHERE store_uuid=?`).get(storeUuid) as { e: number } | undefined
    if (!en || en.e !== 1) {
      throw bad('Store not found or sync disabled — enable the checkbox first', 400)
    }
    const lock = acquireStoreLock('wipe', storeUuid)
    // Wipe = list Cloud → DELETE our sc-* / linked ids → clear links → full push from 6.7.
    // Evotor often returns 400 on individual create/replace (measure/tax/name/parent). That is a
    // per-product validation error, NOT an upstream gateway failure. Returning HTTP 502 for
    // "59 pushed / 16 failed" made the admin look broken after a mostly successful resync.
    //
    // Status policy:
    // - 200 + ok:true  — deleteErrors empty and pushErrors empty
    // - 200 + ok:false + partial:true — operation finished; some products failed (see pushErrors)
    // - 502 — nothing useful happened (list/delete/push all empty with errors) or thrown below
    try {
      const push = new ProductPushService(db)
      const result = await push.wipeCloudAndResync(storeUuid)
      const deleteOk = result.deleteErrors.length === 0
      const pushOk = result.pushErrors.length === 0
      const complete = deleteOk && pushOk
      const nothingDone =
        result.listed === 0 &&
        result.deleted === 0 &&
        result.pushed === 0 &&
        result.linksCleared === 0
      const fatal = nothingDone && (result.deleteErrors.length > 0 || result.pushErrors.length > 0)
      return c.json(
        {
          ok: complete,
          complete,
          partial: !complete && !fatal,
          storeUuid,
          listed: result.listed,
          deleted: result.deleted,
          groups: result.groups,
          groupsDeleted: result.groupsDeleted,
          deleteErrors: result.deleteErrors,
          linksCleared: result.linksCleared,
          pushed: result.pushed,
          pushErrors: result.pushErrors,
          extrasFailed: result.extrasFailed,
          hint: complete
            ? undefined
            : 'Resync finished with per-product Evotor errors. Inspect pushErrors (usually HTTP 400 validation). Fix those SKUs and run push/sync again — this is not a gateway 502.',
        },
        fatal ? 502 : 200,
      )
    } catch (e) {
      throw bad(String(e), 502)
    } finally {
      unlock(lock)
    }
  })

  /**
   * Полное удаление прайса точки: в Эвотор удаляются ВСЕ товары и группы, локальные связи
   * и трекинг чистятся, автовыгрузка каталога ставится на паузу (чеки опрашиваются дальше).
   * Только владелец: операция необратима без повторной выгрузки.
   */
  .post('/evotor/stores/:storeUuid/purge-catalog', async (c) => {
    const storeUuid = c.req.param('storeUuid')
    const role = (c as unknown as { get: (k: string) => string | undefined }).get('adminRole') || 'owner'
    if (role !== 'owner') throw bad('Удаление прайс-листа может делать только владелец', 403)
    const body = await c.req.json().catch(() => ({})) as { confirm?: string }
    if (String(body?.confirm ?? '').trim().toLowerCase() !== 'удалить') {
      throw bad('Подтвердите удаление словом «удалить»', 400)
    }
    const store = db.prepare('SELECT name FROM evotor_stores WHERE store_uuid=?').get(storeUuid) as
      | { name: string | null }
      | undefined
    if (!store) throw bad('Точка не найдена — обновите список точек Эвотор', 404)

    const lock = acquireStoreLock('purge', storeUuid)
    try {
      const svc = new ProductPushService(db, clientFor(storeUuid))
      const result = await svc.purgeCloudCatalog(storeUuid)
      const ok = result.deleteErrors.length === 0
      ;(c as unknown as { set: (k: string, v: unknown) => void }).set('audit', {
        entity: 'evotor-store',
        entityId: storeUuid,
        summary: `Удалён прайс-лист точки «${store.name ?? storeUuid.slice(0, 8)}»: удалено ${result.deleted} из ${result.listed}, ошибок ${result.deleteErrors.length}`,
        after: { deleted: result.deleted, listed: result.listed, groups: result.groups, errors: result.deleteErrors.slice(0, 5), catalogPaused: true },
      })
      // 502 только если не удалось даже получить список: это уже не «частично».
      const listFailed = result.listed === 0 && result.deleteErrors.some((e) => e.startsWith('list:'))
      if (listFailed) {
        return c.json({ ok: false, storeUuid, ...result, hint: 'Не удалось получить список товаров Эвотор — повторите позже.' }, 502)
      }
      return c.json(
        {
          ok,
          storeUuid,
          listed: result.listed,
          deleted: result.deleted,
          groups: result.groups,
          groupsDeleted: result.groupsDeleted,
          errors: result.deleteErrors,
          catalogPaused: true,
          hint: ok
            ? 'Касса пуста. Чеки продолжают синхронизироваться, товары сами не вернутся — выгрузите их кнопкой «Выгрузить товары», когда понадобится.'
            : 'Часть позиций Эвотор не удалил — повторите удаление или проверьте ошибки.',
        },
        200,
      )
    } catch (e) {
      // 503 «нет токена» и прочие HTTPException должны дойти до клиента как есть.
      if (e instanceof HTTPException) throw e
      throw bad(String(e), 502)
    } finally {
      unlock(lock)
    }
  })

  .post('/evotor/poll', async (c) => {
    try { return c.json(await new PollService(db).runFast()) }
    catch (e) { throw bad(String(e), 502) }
  })
