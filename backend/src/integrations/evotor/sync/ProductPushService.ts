import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { EvotorClient } from '../client/EvotorClient'
import { clientForStore } from '../tokenStore'
import { evotorConfig } from '../../../config'
import { log, shortId } from '../../../lib/logBuffer'
import { buildCatalogToppings, ensureAddonSchemeSchema } from '../../../modules/catalog/addonScheme'
import { groupArticleNumber, productArticleNumber } from '../../../modules/catalog/productIdentity'
import { importEvotorGroups } from '../../../modules/groups/unified'

const UUID_NS = '151071e8-88a4-44f6-b71a-b17c559f9b7d'

function uuidBytes(value: string): Buffer {
  const hex = value.replace(/-/g, '')
  return Buffer.from(hex, 'hex')
}

/** RFC 4122 UUIDv5. Used only for our own ProductExtra UUID; never as Evotor product id. */
export function uuidv5(name: string, namespace = UUID_NS): string {
  const digest = createHash('sha1').update(Buffer.concat([uuidBytes(namespace), Buffer.from(name, 'utf8')])).digest()
  digest[6] = (digest[6] & 0x0f) | 0x50
  digest[8] = (digest[8] & 0x3f) | 0x80
  const h = digest.toString('hex').slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}


export function outboxRetryDelay(attempts: number): number {
  const delays = [60_000, 120_000, 300_000, 900_000, 3_600_000]
  return delays[Math.min(Math.max(0, attempts - 1), delays.length - 1)]
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export type LocalProduct = {
  id: number
  name: string
  price: number
  available: number
  counts_as_cup: number
  evotor_uuid: string | null
  tax: string | null
  measure: string | null
  cost_price_kopecks: number
  free_eligible: number
  season_start_at: number | null
  season_end_at: number | null
  evotor_extra_json: string | null
  modifier_scheme_id: number | null
  recipe_text: string | null
  recipe_cost_rub: number | null
  recipe_seconds: number | null
  catalog_source: 'SIXTH_CUP' | 'EVOTOR_IMPORT'
  /** Evotor group flag: 1 = folder, 0 = sellable product */
  is_group: number
  /** Local FK to parent group product; resolved to parentUuid per store */
  parent_product_id: number | null
}

function activeBySeason(p: LocalProduct, now = Date.now()): boolean {
  return (p.season_start_at == null || p.season_start_at <= now) && (p.season_end_at == null || p.season_end_at >= now)
}

/**
 * Product body deliberately has NO Evotor UUID. The Cloud creates it on POST.
 * The returned Cloud id is stored in product_store_links and is used for PUT thereafter.
 */
/**
 * Build Evotor Cloud product/group body.
 * parentUuid is resolved per-store by the caller (see parentUuidFor).
 * Groups omit price/type sell fields; products send the full NORMAL payload.
 */
export function toEvotorProduct(
  p: LocalProduct,
  _storeUuid: string,
  parentUuid: string | null = null,
): Record<string, unknown> {
  const isGroup = Number(p.is_group) === 1
  if (isGroup) {
    // Группа — это НЕ товар: у Cloud API отдельный ресурс продукт-групп, а products принимает
    // только parent_id на группу. См. toEvotorGroup; сюда попадать не должны.
    throw new Error(`toEvotorProduct got a group product ${p.id}; groups go through product-groups API`)
  }
  const body: Record<string, unknown> = {
    name: p.name,
    type: 'NORMAL',
    measure_name: p.measure || 'шт',
    tax: p.tax || 'NO_VAT',
    allow_to_sell: p.available === 1 && activeBySeason(p),
    // products.price in 6.7 is stored in RUB; Evotor Cloud expects number<float> in RUB.
    price: Math.round(Number(p.price) * 100) / 100,
    cost_price: Math.round(Number(p.cost_price_kopecks)) / 100,
    description: p.recipe_text || '',
    article_number: productArticleNumber(p.id),
  }
  if (parentUuid) body.parent_id = parentUuid
  return body
}

/**
 * Тело группы товаров (POST/PUT /stores/{id}/product-groups).
 * Допустимые поля по доке Cloud API: name (required), parent_id (для вложенности), barcodes, attributes.
 * Никаких tax/price/type — группа не торгуется.
 */
export function toEvotorGroup(p: LocalProduct, parentGroupUuid: string | null = null): Record<string, unknown> {
  const body: Record<string, unknown> = { name: p.name }
  if (parentGroupUuid) body.parent_id = parentGroupUuid
  return body
}

/** Resolve Evotor parentUuid for a local product in a given store. */
export function parentUuidFor(db: import('better-sqlite3').Database, product: LocalProduct, storeUuid: string): string | null {
  let parentGroupId = product.parent_product_id == null ? null : Number(product.parent_product_id)
  if (parentGroupId == null) {
    try {
      const cat = db.prepare('SELECT category_id AS categoryId FROM products WHERE id=?').get(product.id) as { categoryId: number | null } | undefined
      if (cat?.categoryId != null) {
        const mapped = db.prepare('SELECT group_product_id AS groupProductId FROM categories WHERE id=?').get(cat.categoryId) as { groupProductId: number | null } | undefined
        if (mapped?.groupProductId != null) parentGroupId = Number(mapped.groupProductId)
      }
    } catch { /* legacy DB without categories.group_product_id */ }
  }
  if (parentGroupId == null) return null
  const row = db
    .prepare(`SELECT evotor_uuid FROM product_store_links WHERE product_id=? AND store_uuid=? AND evotor_uuid IS NOT NULL`)
    .get(parentGroupId, storeUuid) as { evotor_uuid: string } | undefined
  return row?.evotor_uuid ?? null
}

function remoteId(item: Record<string, unknown>): string | null {
  const value = item.id ?? item.uuid ?? item.productUuid ?? item.product_id
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function remoteArticleNumber(item: Record<string, unknown>): string | null {
  const value = item.articleNumber ?? item.article_number ?? item.article
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function remoteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}

function asArray(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    for (const key of ['items', 'products', 'data']) {
      if (Array.isArray(o[key])) return o[key].filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    }
  }
  return []
}

function parseCreatedProductId(response: unknown): string | null {
  if (response && typeof response === 'object') {
    const o = response as Record<string, unknown>
    const direct = remoteId(o)
    if (direct) return direct
    for (const key of ['product', 'item', 'data']) {
      const nested = o[key]
      if (nested && typeof nested === 'object') {
        const id = remoteId(nested as Record<string, unknown>)
        if (id) return id
      }
    }
  }
  const first = asArray(response)[0]
  return first ? remoteId(first) : null
}

function parseCustomJson(value: string | null | undefined): unknown {
  if (!value?.trim()) return null
  try { return JSON.parse(value) } catch { return null }
}

export class ProductPushService {
  private static readonly runningStores = new Set<string>()

  constructor(
    private readonly db: Database.Database,
    private readonly client = new EvotorClient(),
  ) {}

  /** Prefer token bound to store (admin panel); fall back to constructor/env client. */
  private api(storeUuid: string): EvotorClient {
    const bound = clientForStore(this.db, storeUuid)
    if (bound.isConfigured) return bound
    return this.client
  }

  ensureSchema() {
    const cols = this.db.prepare(`PRAGMA table_info(products)`).all() as { name: string }[]
    const names = new Set(cols.map((c) => c.name))
    if (!names.has('evotor_uuid')) this.db.exec(`ALTER TABLE products ADD COLUMN evotor_uuid TEXT`)
    if (!names.has('tax')) this.db.exec(`ALTER TABLE products ADD COLUMN tax TEXT DEFAULT 'NO_VAT'`)
    if (!names.has('measure')) this.db.exec(`ALTER TABLE products ADD COLUMN measure TEXT DEFAULT 'шт'`)
    if (!names.has('cost_price_kopecks')) this.db.exec(`ALTER TABLE products ADD COLUMN cost_price_kopecks INTEGER NOT NULL DEFAULT 0`)
    if (!names.has('free_eligible')) this.db.exec(`ALTER TABLE products ADD COLUMN free_eligible INTEGER NOT NULL DEFAULT 0`)
    if (!names.has('season_start_at')) this.db.exec(`ALTER TABLE products ADD COLUMN season_start_at INTEGER`)
    if (!names.has('season_end_at')) this.db.exec(`ALTER TABLE products ADD COLUMN season_end_at INTEGER`)
    if (!names.has('evotor_extra_json')) this.db.exec(`ALTER TABLE products ADD COLUMN evotor_extra_json TEXT`)
    if (!names.has('catalog_source')) this.db.exec(`ALTER TABLE products ADD COLUMN catalog_source TEXT NOT NULL DEFAULT 'SIXTH_CUP'`)
    if (!names.has('is_group')) this.db.exec(`ALTER TABLE products ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0`)
    if (!names.has('parent_product_id')) this.db.exec(`ALTER TABLE products ADD COLUMN parent_product_id INTEGER REFERENCES products(id)`)

    // product_store_links.enabled: галочка «продаётся на точке» (R-02). Старые БД её не имеют.
    try {
      const linkCols = this.db.prepare(`PRAGMA table_info(product_store_links)`).all() as { name: string }[]
      if (linkCols.length && !linkCols.some((c) => c.name === 'enabled')) {
        this.db.exec(`ALTER TABLE product_store_links ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`)
      }
    } catch {
      /* таблицы ещё нет — создастся ниже с колонкой */
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS product_store_links (
        product_id INTEGER NOT NULL,
        store_uuid TEXT NOT NULL,
        evotor_uuid TEXT,
        last_pushed_at INTEGER,
        last_error TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (product_id, store_uuid)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_product_store_links_store_evotor
        ON product_store_links(store_uuid, evotor_uuid) WHERE evotor_uuid IS NOT NULL;
    `)
  }

  listLocal(includeImported = true): LocalProduct[] {
    // Groups first so parentUuid exists before children are pushed.
    const rows = this.db.prepare(`
      SELECT id,name,price,available,counts_as_cup,
             evotor_uuid,tax,measure,cost_price_kopecks,free_eligible,
             season_start_at,season_end_at,evotor_extra_json,
             modifier_scheme_id,recipe_text,recipe_cost_rub,recipe_seconds,
             catalog_source,
             COALESCE(is_group, 0) AS is_group,
             parent_product_id
      FROM products
      ${includeImported ? '' : `WHERE catalog_source='SIXTH_CUP'`}
      ORDER BY COALESCE(is_group, 0) DESC, id
    `).all() as LocalProduct[]
    return rows
  }

  /**
   * Галочка «продаётся на точке» (`product_store_links.enabled`, R-02) — единственная семантика:
   * • строки нет → `true` (товар выгружается на все sync-точки, как до R-02);
   * • `enabled=1` → `true` (выгружается);
   * • `enabled=0` → `false`: новые изменения в облако не уходят, уже созданная позиция
   *   не удаляется и `allow_to_sell` не переключается.
   * Ошибка чтения трактуется как `true`, чтобы не остановить выгрузку из-за схемы.
   */
  productEnabledForStore(productId: number, storeUuid: string): boolean {
    try {
      const row = this.db.prepare(
        `SELECT COALESCE(enabled,1) AS enabled FROM product_store_links WHERE product_id=? AND store_uuid=?`,
      ).get(productId, storeUuid) as { enabled: number } | undefined
      return row ? Number(row.enabled) !== 0 : true
    } catch {
      return true
    }
  }

  /**
   * Строки очереди, которые уже нельзя отправлять: товар выключен для этой точки
   * (`product_store_links.enabled = 0`). Помечаем `DONE`, чтобы они не крутились каждый цикл.
   * Возвращает число снятых строк. Публичный, чтобы это можно было проверить тестом
   * без похода в облако (в `pushToStoreInternal` он вызывается перед выборкой `PENDING`).
   */
  pruneDisabledOutbox(storeUuid: string): number {
    this.ensureSchema()
    const rows = this.db.prepare(
      `SELECT id, entity_key FROM evotor_outbox
       WHERE store_uuid=? AND entity='PRODUCT' AND status='PENDING'`,
    ).all(storeUuid) as { id: number; entity_key: string }[]
    const drop = this.db.prepare(`UPDATE evotor_outbox SET status='DONE',last_error=? WHERE id=?`)
    let removed = 0
    for (const row of rows) {
      if (this.productEnabledForStore(Number(row.entity_key), storeUuid)) continue
      drop.run('skipped: product disabled for this store', row.id)
      removed++
    }
    return removed
  }

  private enqueue(storeUuid: string, product: LocalProduct): boolean {
    if (!this.productEnabledForStore(Number(product.id), storeUuid)) return false
    const payloadHash = this.syncHash(product)
    const entityKey = String(product.id)
    const last = this.db.prepare(`SELECT last_hash,status,evotor_uuid FROM evotor_products WHERE product_id=? AND variant='' AND store_uuid=?`)
      .get(product.id, storeUuid) as { last_hash: string | null; status: string; evotor_uuid: string } | undefined
    const pending = this.db.prepare(`SELECT id FROM evotor_outbox WHERE store_uuid=? AND entity='PRODUCT' AND entity_key=? AND status='PENDING' LIMIT 1`)
      .get(storeUuid, entityKey) as { id: number } | undefined
    const needsSync = !last?.evotor_uuid || last.status !== 'SYNCED' || last.last_hash !== payloadHash
    if (!needsSync && !pending) return false
    if (pending) {
      this.db.prepare(`UPDATE evotor_outbox SET payload_hash=?,last_error=NULL WHERE id=?`).run(payloadHash, pending.id)
      return true
    }
    // Группы выгружаем раньше детей: им нужен parent_id на уже существующую группу.
    const priority = Number(product.is_group) === 1 ? 1 : 5
    this.db.prepare(`INSERT INTO evotor_outbox(store_uuid,entity,entity_key,op,payload_hash,priority,status,attempts,next_at)
      VALUES(?,?,?,?,?,?, 'PENDING',0,?)`).run(storeUuid, 'PRODUCT', entityKey, 'UPSERT', payloadHash, priority, Date.now())
    return true
  }

  private buildExtra(product: LocalProduct, productUuid: string): Record<string, unknown> | null {
    ensureAddonSchemeSchema(this.db)
    const toppings = buildCatalogToppings(this.db, product.modifier_scheme_id ?? null, new Map())
    const custom = parseCustomJson(product.evotor_extra_json)
    const data: Record<string, unknown> = {
      schema: '6.7.product.v1',
      productUuid,
      countsAsCup: product.counts_as_cup === 1,
      freeEligible: product.free_eligible === 1,
      recipe: product.recipe_text,
      recipeCostRub: product.recipe_cost_rub,
      recipeSeconds: product.recipe_seconds,
      toppings: toppings.map((m) => ({
        id: m.id,
        productId: m.productId,
        name: m.name,
        priceRub: m.price,
        groupKey: m.groupKey,
        isDefault: m.isDefault,
        zeroOption: m.zeroOption,
      })),
    }
    if (custom !== null) data.custom = custom
    return data
  }

  private syncHash(product: LocalProduct): string {
    // Группа уходит в другой ресурс (product-groups) — хэш считаем по её собственному телу.
    const payload = Number(product.is_group) === 1 ? toEvotorGroup(product) : toEvotorProduct(product, '', null)
    const extra = Number(product.is_group) === 1 ? null : this.buildExtra(product, 'PENDING')
    return hashPayload({ payload, extra })
  }

  private async pushExtras(storeUuid: string, product: LocalProduct, productUuid: string): Promise<void> {
    if (!evotorConfig.pushExtras || !evotorConfig.appId) return
    const data = this.buildExtra(product, productUuid)
    if (!data) return
    await this.api(storeUuid).postProductExtras(storeUuid, [{
      uuid: uuidv5(`${storeUuid}:product-extra:${productUuid}`),
      appId: evotorConfig.appId,
      key: { uuid: productUuid },
      data,
      name: 'sixthcup',
    }])
  }

  private async remoteProducts(storeUuid: string): Promise<Record<string, unknown>[]> {
    return asArray(await this.api(storeUuid).getProducts(storeUuid))
  }

  private async remoteGroups(storeUuid: string): Promise<Record<string, unknown>[]> {
    return asArray(await this.api(storeUuid).getCloudProductGroups(storeUuid))
  }

  /**
   * Группа в Эвотор — отдельная сущность: ищем по сохранённой связи, затем по имени среди групп
   * (articleNumber у групп нет), создаём через product-groups. Возвращает id группы для parent_id детей.
   */
  private async ensureRemoteGroupId(
    storeUuid: string,
    product: LocalProduct,
    remoteGroups: Record<string, unknown>[],
  ): Promise<string> {
    const saved = this.db.prepare(`SELECT evotor_uuid FROM product_store_links WHERE product_id=? AND store_uuid=? AND evotor_uuid IS NOT NULL`)
      .get(product.id, storeUuid) as { evotor_uuid: string } | undefined
    if (saved?.evotor_uuid) {
      if (remoteGroups.some((g) => remoteId(g) === saved.evotor_uuid)) return saved.evotor_uuid
      this.db.prepare(`UPDATE product_store_links SET evotor_uuid=NULL,last_error='Stale Evotor group UUID; recreating' WHERE product_id=? AND store_uuid=?`)
        .run(product.id, storeUuid)
    }
    const sameName = remoteGroups.filter((g) => String(g.name ?? '').trim() === String(product.name).trim())
    if (sameName.length === 1) {
      const found = remoteId(sameName[0])
      if (found) {
        this.link(storeUuid, product, found)
        return found
      }
    }
    const response = await this.api(storeUuid).createCloudProductGroup(
      storeUuid,
      toEvotorGroup(product, parentUuidFor(this.db, product, storeUuid)),
    )
    const id = remoteId((response ?? {}) as Record<string, unknown>) ?? parseCreatedProductId(response)
    if (!id) throw new Error('Evotor Cloud GROUP CREATE returned no group id')
    this.link(storeUuid, product, id)
    remoteGroups.push({ id, name: product.name })
    return id
  }

  private link(storeUuid: string, product: LocalProduct, evotorUuid: string, now = Date.now()) {
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,last_pushed_at,last_error)
        VALUES(?,?,?,?,NULL)
        ON CONFLICT(product_id,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_pushed_at=excluded.last_pushed_at,last_error=NULL`)
        .run(product.id, storeUuid, evotorUuid, now)
      this.db.prepare(`INSERT INTO evotor_products(product_id,variant,store_uuid,evotor_uuid,last_hash,last_synced_at,status,last_error,raw_json)
        VALUES(?,?,?,?,?,?,?,'',NULL)
        ON CONFLICT(product_id,variant,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_synced_at=excluded.last_synced_at,status='SYNCED',last_error=NULL`)
        .run(product.id, '', storeUuid, evotorUuid, '', now, 'SYNCED')
      // products.evotor_uuid is legacy/deprecated; links are the sole source of store-specific IDs.
    })()
  }

  private async ensureRemoteId(storeUuid: string, product: LocalProduct, remote: Record<string, unknown>[]): Promise<string> {
    const saved = this.db.prepare(`SELECT evotor_uuid FROM product_store_links WHERE product_id=? AND store_uuid=? AND evotor_uuid IS NOT NULL`)
      .get(product.id, storeUuid) as { evotor_uuid: string } | undefined
    if (saved?.evotor_uuid) {
      if (remote.some((item) => remoteId(item) === saved.evotor_uuid)) return saved.evotor_uuid
      // Stale store-specific mapping: never PUT to a product that no longer exists.
      this.db.prepare(`UPDATE product_store_links SET evotor_uuid=NULL,last_error='Stale Evotor UUID; recreating' WHERE product_id=? AND store_uuid=?`).run(product.id, storeUuid)
    }

    // Legacy single-store mappings are safe only when the same UUID is present in this store's remote catalog.
    if (product.evotor_uuid && remote.some((item) => remoteId(item) === product.evotor_uuid)) {
      this.link(storeUuid, product, product.evotor_uuid)
      return product.evotor_uuid
    }

    const stableArticle = `sc-${product.id}`
    const articleMatches = remote.filter((item) => remoteArticleNumber(item) === stableArticle)
    if (articleMatches.length > 1) {
      throw new Error(`Ambiguous Evotor catalog: multiple products use articleNumber ${stableArticle}`)
    }
    const foundId = articleMatches[0] ? remoteId(articleMatches[0]) : null
    if (foundId) {
      this.link(storeUuid, product, foundId)
      return foundId
    }

    const response = await this.api(storeUuid).createCloudProduct(storeUuid, toEvotorProduct(product, storeUuid, parentUuidFor(this.db, product, storeUuid)))
    const id = parseCreatedProductId(response)
    if (!id) throw new Error('Evotor Cloud CREATE returned no product id')
    this.link(storeUuid, product, id)
    return id
  }

  private remoteEquivalent(product: LocalProduct, remote: Record<string, unknown>): boolean {
    const allow = remote.allow_to_sell ?? remote.allowToSell
    const expectedAllow = product.available === 1 && activeBySeason(product)
    const remotePrice = remoteNumber(remote.price ?? remote.priceOut ?? remote.price_out)
    const remoteCost = remoteNumber(remote.cost_price ?? remote.costPrice)
    const priceOk = remotePrice == null || Math.abs(remotePrice - Number(product.price)) < 0.01
    const costOk = remoteCost == null || Math.abs(remoteCost - Number(product.cost_price_kopecks) / 100) < 0.01
    const nameOk = String(remote.name ?? '') === product.name
    const allowOk = allow == null || Boolean(allow) === expectedAllow
    const measure = String(remote.measure_name ?? remote.measureName ?? remote.measure ?? '')
    const measureOk = !product.measure || !measure || measure === product.measure
    const tax = String(remote.tax ?? '')
    const taxOk = !product.tax || !tax || tax === product.tax
    const description = String(remote.description ?? '')
    const descriptionOk = description === (product.recipe_text || '')
    return nameOk && priceOk && costOk && allowOk && measureOk && taxOk && descriptionOk
  }

  private async pushToStoreInternal(storeUuid: string): Promise<{ pushed: number; errors: string[]; linked: number; extrasFailed: number }> {
    this.ensureSchema()
    if (!this.api(storeUuid).isConfigured) return { pushed: 0, linked: 0, errors: ['[list] GET products status=0 EVOTOR_API_TOKEN not set'], extrasFailed: 0 }

    // Only products created/managed in 6.7 are outbound masters. Pure Evotor imports stay read-only.
    const products = this.listLocal(false)
    if (!products.length) return { pushed: 0, linked: 0, errors: [], extrasFailed: 0 }
    for (const p of products) this.enqueue(storeUuid, p)

    // Снимаем из очереди то, что было поставлено до снятия галочки «продаётся на точке» (R-02).
    this.pruneDisabledOutbox(storeUuid)
    const ready = this.db.prepare(`SELECT id,entity_key,attempts FROM evotor_outbox
      WHERE store_uuid=? AND entity='PRODUCT' AND status='PENDING' AND next_at<=?
      ORDER BY priority,id LIMIT 200`).all(storeUuid, Date.now()) as { id: number; entity_key: string; attempts: number }[]
    if (!ready.length) return { pushed: 0, linked: 0, errors: [], extrasFailed: 0 }

    const remote = await this.remoteProducts(storeUuid)
    // Группы товаров — отдельный ресурс Cloud API; нужен до первой группы в очереди.
    let remoteGroups: Record<string, unknown>[] = []
    try {
      remoteGroups = await this.remoteGroups(storeUuid)
    } catch (e) {
      log.warn('evotor group list failed', { store: shortId(storeUuid), error: String(e).slice(0, 160) })
    }
    const byId = new Map(products.map((p) => [p.id, p]))
    let pushed = 0
    let linked = 0
    let extrasFailed = 0
    const errors: string[] = []

    for (const item of ready) {
      const p = byId.get(Number(item.entity_key))
      if (!p) continue
      const isGroup = Number(p.is_group) === 1
      try {
        if (isGroup) {
          // Группы идут первыми (listLocal ORDER BY is_group DESC) и живут в отдельном ресурсе.
          const knownGroup = remoteGroups.some((g) => remoteId(g) === (this.db.prepare(`SELECT evotor_uuid FROM product_store_links WHERE product_id=? AND store_uuid=?`).get(p.id, storeUuid) as { evotor_uuid: string | null } | undefined)?.evotor_uuid)
          const groupUuid = await this.ensureRemoteGroupId(storeUuid, p, remoteGroups)
          if (knownGroup) {
            await this.api(storeUuid).replaceCloudProductGroup(storeUuid, groupUuid, toEvotorGroup(p, parentUuidFor(this.db, p, storeUuid)))
          }
          const nowGroup = Date.now()
          this.db.transaction(() => {
            this.db.prepare(`UPDATE evotor_outbox SET status='DONE',attempts=attempts+1,last_error=NULL,next_at=? WHERE id=?`).run(nowGroup, item.id)
            this.db.prepare(`INSERT INTO evotor_products(product_id,variant,store_uuid,evotor_uuid,last_hash,last_synced_at,status,last_error,raw_json)
              VALUES(?,'',?,?,?,?,? ,NULL,NULL)
              ON CONFLICT(product_id,variant,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_hash=excluded.last_hash,last_synced_at=excluded.last_synced_at,status='SYNCED',last_error=NULL`)
              .run(p.id, storeUuid, groupUuid, this.syncHash(p), nowGroup, 'SYNCED')
            this.db.prepare(`UPDATE product_store_links SET evotor_uuid=?,last_pushed_at=?,last_error=NULL WHERE product_id=? AND store_uuid=?`)
              .run(groupUuid, nowGroup, p.id, storeUuid)
          })()
          pushed++
          if (!knownGroup) linked++
          continue
        }
        const knownBefore = remote.some((r) => remoteId(r) === (this.db.prepare(`SELECT evotor_uuid FROM product_store_links WHERE product_id=? AND store_uuid=?`).get(p.id, storeUuid) as { evotor_uuid: string | null } | undefined)?.evotor_uuid)
        const productUuid = await this.ensureRemoteId(storeUuid, p, remote)
        const payload = toEvotorProduct(p, storeUuid, parentUuidFor(this.db, p, storeUuid))
        const existingRemote = remote.find((r) => remoteId(r) === productUuid)
        if (existingRemote || knownBefore) await this.api(storeUuid).replaceCloudProduct(storeUuid, productUuid, payload)
        try {
          await this.pushExtras(storeUuid, p, productUuid)
        } catch (extraError) {
          extrasFailed++
          const warning = `[extras] POST ${evotorConfig.apiBaseUrl}/api/v1/inventories/stores/${storeUuid}/products/extras: ${String(extraError).slice(0, 400)}`
          log.warn('evotor catalog extras failed', { store: shortId(storeUuid), productId: p.id, stage: 'extras', method: 'POST', path: `/api/v1/inventories/stores/${storeUuid}/products/extras`, error: warning })
          this.db.prepare(`UPDATE product_store_links SET last_error=? WHERE product_id=? AND store_uuid=?`).run(warning, p.id, storeUuid)
        }
        const now = Date.now()
        this.db.transaction(() => {
          this.db.prepare(`UPDATE evotor_outbox SET status='DONE',attempts=attempts+1,last_error=NULL,next_at=? WHERE id=?`).run(now, item.id)
          this.db.prepare(`INSERT INTO evotor_products(product_id,variant,store_uuid,evotor_uuid,last_hash,last_synced_at,status,last_error,raw_json)
            VALUES(?,'',?,?,?,?,? ,NULL,NULL)
            ON CONFLICT(product_id,variant,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_hash=excluded.last_hash,last_synced_at=excluded.last_synced_at,status='SYNCED',last_error=NULL`)
            .run(p.id, storeUuid, productUuid, this.syncHash(p), now, 'SYNCED')
          this.db.prepare(`UPDATE product_store_links SET evotor_uuid=?,last_pushed_at=?,last_error=NULL WHERE product_id=? AND store_uuid=?`)
            .run(productUuid, now, p.id, storeUuid)
        })()
        pushed++
        if (!existingRemote) linked++
      } catch (e) {
        const attempts = item.attempts + 1
        const nextAt = Date.now() + outboxRetryDelay(attempts)
        const message = String(e).slice(0, 500)
        this.db.prepare(`UPDATE evotor_outbox SET attempts=?,next_at=?,last_error=? WHERE id=?`).run(attempts, nextAt, message, item.id)
        this.db.prepare(`INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,last_pushed_at,last_error)
          VALUES(?,?,?,?,?) ON CONFLICT(product_id,store_uuid) DO UPDATE SET last_error=excluded.last_error`)
          .run(p.id, storeUuid, p.evotor_uuid, null, message)
        errors.push(`${p.id}: ${message}`)
      }
    }
    log[errors.length ? 'warn' : 'info']('evotor catalog push', { store: shortId(storeUuid), pushed, failed: errors.length, extrasFailed, sampleErrors: errors.slice(0, 5) })
    return { pushed, linked, errors, extrasFailed }
  }

  async pushToStore(storeUuid: string): Promise<{ pushed: number; errors: string[]; linked: number; extrasFailed: number }> {
    if (ProductPushService.runningStores.has(storeUuid)) {
      return { pushed: 0, linked: 0, errors: ['EVOTOR_SYNC_ALREADY_RUNNING'], extrasFailed: 0 }
    }
    ProductPushService.runningStores.add(storeUuid)
    try {
      this.resumeCatalog(storeUuid)
      return await this.pushToStoreInternal(storeUuid)
    } finally {
      ProductPushService.runningStores.delete(storeUuid)
    }
  }

  /**
   * Imports the remote catalog into local DB without creating duplicates.
   * A locally managed product (catalog_source=SIXTH_CUP) keeps our recipe/business data;
   * an imported product mirrors Evotor base fields until an admin edits it.
   */
  async pullFromStore(storeUuid: string): Promise<{ imported: number; updated: number; links: number }> {
    this.ensureSchema()
    if (!this.api(storeUuid).isConfigured) return { imported: 0, updated: 0, links: 0 }
    const remote = await this.remoteProducts(storeUuid)
    try {
      const remoteGroups = await this.remoteGroups(storeUuid)
      importEvotorGroups(storeUuid, remoteGroups)
    } catch { /* product-groups endpoint may be unavailable */ }
    const now = Date.now()
    let imported = 0
    let updated = 0
    let links = 0

    for (const item of remote) {
      const evotorUuid = remoteId(item)
      if (!evotorUuid) continue
      const articleNumber = remoteArticleNumber(item)
      const byLink = this.db.prepare(`SELECT product_id FROM product_store_links WHERE store_uuid=? AND evotor_uuid=? LIMIT 1`)
        .get(storeUuid, evotorUuid) as { product_id: number } | undefined
      let productId = byLink?.product_id ?? null

      if (!productId && articleNumber?.startsWith('sc-')) {
        const id = Number(articleNumber.slice(3))
        if (Number.isInteger(id) && id > 0) {
          const exists = this.db.prepare(`SELECT id FROM products WHERE id=?`).get(id) as { id: number } | undefined
          if (exists) productId = exists.id
        }
      }
      if (!productId) {
        const legacy = this.db.prepare(`SELECT id FROM products WHERE evotor_uuid=? LIMIT 1`).get(evotorUuid) as { id: number } | undefined
        productId = legacy?.id ?? null
      }

      const name = String(item.name ?? '').trim() || `Товар ${evotorUuid.slice(0, 8)}`
      const price = remoteNumber(item.price ?? item.priceOut ?? item.price_out) ?? 0
      const allowToSell = item.allowToSell ?? item.allow_to_sell
      const tax = typeof item.tax === 'string' ? item.tax : 'NO_VAT'
      const measure = typeof item.measureName === 'string' ? item.measureName : (typeof item.measure === 'string' ? item.measure : 'шт')

      // Do NOT auto-import every Evotor SKU into 6.7 (stores can have 1000+ items).
      // Only refresh already linked products or article sc-{id}.
      if (!productId) {
        continue
      }

      const local = this.db.prepare(`SELECT catalog_source FROM products WHERE id=?`).get(productId) as { catalog_source: string } | undefined
      if (local?.catalog_source !== 'SIXTH_CUP') {
        this.db.prepare(`UPDATE products SET name=?,price=?,available=?,tax=?,measure=?,updated_at=? WHERE id=?`)
          .run(name, price, allowToSell === false ? 0 : 1, tax, measure, now, productId)
        updated++
      }

      const linkResult = this.db.prepare(`INSERT INTO product_store_links(product_id,store_uuid,evotor_uuid,last_pulled_at,last_error)
        VALUES(?,?,?,?,NULL)
        ON CONFLICT(product_id,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_pulled_at=excluded.last_pulled_at,last_error=NULL`)
        .run(productId, storeUuid, evotorUuid, now)
      if (linkResult.changes) links++

      const localFull = this.db.prepare(`SELECT * FROM products WHERE id=?`).get(productId) as LocalProduct | undefined
      const managed = localFull?.catalog_source === 'SIXTH_CUP'
      const inSync = managed && localFull ? this.remoteEquivalent(localFull, item) : false
      const storedHash = managed && localFull && inSync ? this.syncHash(localFull) : hashPayload(item)
      const storedStatus = managed && !inSync ? 'PENDING' : 'SYNCED'
      this.db.prepare(`INSERT INTO evotor_products(product_id,variant,store_uuid,evotor_uuid,last_hash,last_synced_at,status,last_error,raw_json)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(product_id,variant,store_uuid) DO UPDATE SET evotor_uuid=excluded.evotor_uuid,last_hash=excluded.last_hash,last_synced_at=excluded.last_synced_at,status=excluded.status,last_error=NULL,raw_json=excluded.raw_json`)
        .run(productId, '', storeUuid, evotorUuid, storedHash, now, storedStatus, null, JSON.stringify(item))
    }
    this.db.prepare(`INSERT INTO evotor_sync_state(store_uuid,last_seen_close_ms,last_products_sync_at)
      VALUES(?,0,?) ON CONFLICT(store_uuid) DO UPDATE SET last_products_sync_at=excluded.last_products_sync_at`).run(storeUuid, now)
    return { imported, updated, links }
  }

  async syncStore(storeUuid: string): Promise<{ pulled: { imported: number; updated: number; links: number }; pushed: { pushed: number; linked: number; errors: string[]; extrasFailed: number } }> {
    if (ProductPushService.runningStores.has(storeUuid)) {
      return { pulled: { imported: 0, updated: 0, links: 0 }, pushed: { pushed: 0, linked: 0, errors: ['EVOTOR_SYNC_ALREADY_RUNNING'], extrasFailed: 0 } }
    }
    ProductPushService.runningStores.add(storeUuid)
    try {
      const pulled = await this.pullFromStore(storeUuid)
      const pushed = await this.pushToStoreInternal(storeUuid)
      return { pulled, pushed }
    } finally {
      ProductPushService.runningStores.delete(storeUuid)
    }
  }

  
  /**
   * Like 1C "clear nomenclature": list all Cloud products → DELETE → clear our links → push from 6.7.
   * Does not delete rows in local `products` table — only Evotor side + link table.
   */
  private async deleteAllRemote(storeUuid: string): Promise<{
    listed: number
    groups: number
    deleted: number
    groupsDeleted: number
    deleteErrors: string[]
  }> {
    const deleteErrors: string[] = []
    let remote: Record<string, unknown>[]
    try {
      remote = await this.remoteProducts(storeUuid)
    } catch (e) {
      return { listed: 0, groups: 0, deleted: 0, groupsDeleted: 0, deleteErrors: [`list: ${String(e).slice(0, 200)}`] }
    }
    let remoteGroups: Record<string, unknown>[] = []
    try {
      remoteGroups = await this.remoteGroups(storeUuid)
    } catch (e) {
      deleteErrors.push(`groups list: ${String(e).slice(0, 200)}`)
    }
    const isGroup = (r: Record<string, unknown>) => r.group === true || r.is_group === true || r.isGroup === true
    const productIds = remote.filter((r) => !isGroup(r)).map((r) => remoteId(r)).filter((id): id is string => Boolean(id))
    const groupIds = remoteGroups.map((r) => remoteId(r)).filter((id): id is string => Boolean(id))
    // Fallback для старого v1-ответа, где группы могли прийти в products[].
    if (!groupIds.length) {
      for (const r of remote) {
        if (!isGroup(r)) continue
        const id = remoteId(r)
        if (id) groupIds.push(id)
      }
    }
    let deleted = 0
    let groupsDeleted = 0
    if (productIds.length) {
      try {
        await this.api(storeUuid).deleteCloudProducts(storeUuid, productIds)
        deleted = productIds.length
      } catch (e) {
        for (const id of productIds) {
          try {
            await this.api(storeUuid).deleteCloudProducts(storeUuid, [id])
            deleted++
          } catch (e2) {
            deleteErrors.push(`${id.slice(0, 8)}: ${String(e2).slice(0, 160)}`)
          }
        }
      }
    }
    if (groupIds.length) {
      try {
        const api = this.api(storeUuid) as unknown as { deleteCloudProductGroups?: (s: string, ids: string[]) => Promise<unknown> }
        if (typeof api.deleteCloudProductGroups !== 'function') throw new Error('deleteCloudProductGroups is not available')
        await api.deleteCloudProductGroups(storeUuid, groupIds)
        groupsDeleted = groupIds.length
      } catch (e) {
        const api = this.api(storeUuid) as unknown as { deleteCloudProductGroups?: (s: string, ids: string[]) => Promise<unknown> }
        if (typeof api.deleteCloudProductGroups !== 'function') {
          deleteErrors.push(`groups delete: ${String(e).slice(0, 200)}`)
        } else {
          for (const id of groupIds) {
            try {
              await api.deleteCloudProductGroups!(storeUuid, [id])
              groupsDeleted++
            } catch (e2) {
              deleteErrors.push(`group ${id.slice(0, 8)}: ${String(e2).slice(0, 160)}`)
            }
          }
        }
      }
    }
    return { listed: remote.length, groups: groupIds.length, deleted, groupsDeleted, deleteErrors }
  }

  /**
   * Полное пересоздание прайса точки как «удалить весь прайс-лист и залить заново»:
   * удаляет ВСЕ товары и группы Эвотор (не только связанные с 6.7), очищает только
   * локальные связи/трекинг и выгружает каталог 6.7 заново. Local `products` не трогает.
   */
  async wipeCloudAndResync(storeUuid: string): Promise<{
    listed: number
    deleted: number
    groups: number
    groupsDeleted: number
    deleteErrors: string[]
    linksCleared: number
    pushed: number
    pushErrors: string[]
    extrasFailed: number
  }> {
    this.ensureSchema()
    const wipe = await this.deleteAllRemote(storeUuid)
    if (wipe.deleteErrors.length > 0) {
      return {
        listed: wipe.listed,
        deleted: wipe.deleted,
        groups: wipe.groups,
        groupsDeleted: wipe.groupsDeleted,
        deleteErrors: wipe.deleteErrors.slice(0, 20),
        linksCleared: 0,
        pushed: 0,
        pushErrors: [],
        extrasFailed: 0,
      }
    }
    const linksCleared = Number(
      this.db.prepare('DELETE FROM product_store_links WHERE store_uuid=?').run(storeUuid).changes ?? 0,
    )
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM evotor_products WHERE store_uuid=?').run(storeUuid)
      this.db.prepare(`DELETE FROM evotor_outbox WHERE store_uuid=? AND entity='PRODUCT'`).run(storeUuid)
      this.db.prepare('UPDATE evotor_stores SET catalog_paused=0 WHERE store_uuid=?').run(storeUuid)
    })()
    const push = await this.pushToStore(storeUuid)
    return {
      listed: wipe.listed,
      deleted: wipe.deleted,
      groups: wipe.groups,
      groupsDeleted: wipe.groupsDeleted,
      deleteErrors: [],
      linksCleared,
      pushed: push.pushed,
      pushErrors: push.errors.slice(0, 20),
      extrasFailed: push.extrasFailed,
    }
  }

  /**
   * Полное удаление прайса точки: в облаке Эвотор удаляются ВСЕ товары и группы,
   * локальные связи и трекинг чистятся, автовыгрузка каталога ставится на паузу
   * (опрос чеков при этом продолжается). Повторная выгрузка — только вручную.
   */
  async purgeCloudCatalog(storeUuid: string): Promise<{
    listed: number
    deleted: number
    groups: number
    groupsDeleted: number
    deleteErrors: string[]
  }> {
    this.ensureSchema()
    if (!this.api(storeUuid).isConfigured) {
      return { listed: 0, deleted: 0, groups: 0, groupsDeleted: 0, deleteErrors: ['[list] GET products status=0 EVOTOR_API_TOKEN not set'] }
    }
    const wipe = await this.deleteAllRemote(storeUuid)
    const listFailed = wipe.deleteErrors.some((e) => e.startsWith('list:'))
    if (!listFailed) {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM product_store_links WHERE store_uuid=?').run(storeUuid)
        this.db.prepare('DELETE FROM evotor_products WHERE store_uuid=?').run(storeUuid)
        this.db.prepare(`DELETE FROM evotor_outbox WHERE store_uuid=? AND entity='PRODUCT' AND status IN ('PENDING','DONE')`).run(storeUuid)
        // Чеки продолжают опрашиваться, но каталог сам не вернётся: пауза снимается только явной выгрузкой.
        this.db.prepare('UPDATE evotor_stores SET catalog_paused=1 WHERE store_uuid=?').run(storeUuid)
      })()
      log.warn('evotor catalog purged', {
        store: shortId(storeUuid), listed: wipe.listed, deleted: wipe.deleted,
        groups: wipe.groups, groupsDeleted: wipe.groupsDeleted, errors: wipe.deleteErrors.length,
      })
    }
    return {
      listed: wipe.listed,
      deleted: wipe.deleted,
      groups: wipe.groups,
      groupsDeleted: wipe.groupsDeleted,
      deleteErrors: wipe.deleteErrors.slice(0, 20),
    }
  }

  /** Точка на паузе автовыгрузки каталога (прайс удалён вручную). */
  catalogPaused(storeUuid: string): boolean {
    try {
      const row = this.db.prepare('SELECT COALESCE(catalog_paused,0) AS p FROM evotor_stores WHERE store_uuid=?')
        .get(storeUuid) as { p: number } | undefined
      return row?.p === 1
    } catch {
      return false
    }
  }

  /** Снять паузу: явная выгрузка/синхронизация возвращает автовыгрузку. */
  resumeCatalog(storeUuid: string): void {
    try {
      this.db.prepare('UPDATE evotor_stores SET catalog_paused=0 WHERE store_uuid=?').run(storeUuid)
    } catch { /* old DB */ }
  }

  /**
   * Диагностика дублей без изменений: товары/группы Эвотор и локальные товары.
   * Нужна перед «полным пересозданием» и после него, чтобы не гадать по экрану кассы.
   */
  async findDuplicates(storeUuid: string): Promise<{
    storeUuid: string
    remoteProducts: number
    remoteGroups: number
    hasDuplicates: boolean
    duplicateRemoteProducts: { key: string; kind: 'article' | 'name'; items: { id: string; name: string; articleNumber: string | null; price: number | null }[] }[]
    duplicateRemoteGroups: { name: string; items: { id: string; name: string; parentId: string | null }[] }[]
    duplicateLocalProducts: { key: string; kind: 'name' | 'group_size'; items: { id: number; name: string; price: number; groupId: number | null; variantLabel: string | null; available: number }[] }[]
    zeroPriceRemote: { id: string; name: string; price: number | null }[]
    remoteUnlinked: { id: string; name: string; articleNumber: string | null }[]
    localWithoutLink: { id: number; name: string; price: number }[]
  }> {
    this.ensureSchema()
    const remote = await this.remoteProducts(storeUuid)
    let remoteGroups: Record<string, unknown>[] = []
    try { remoteGroups = await this.remoteGroups(storeUuid) } catch { /* groups endpoint may be unavailable */ }
    const isGroup = (r: Record<string, unknown>) => r.group === true || r.is_group === true || r.isGroup === true
    const norm = (v: unknown) => String(v ?? '').normalize('NFKC').toLocaleLowerCase('ru-RU')
      .replace(/ё/g, 'е')
      .replace(/(\d)\s*(мл|ml|г|g)(?=\s|$)/g, '$1 $2')
      .replace(/\s+/g, ' ').trim()
    const articleOf = (r: Record<string, unknown>) => {
      const a = remoteArticleNumber(r)
      return a ? a.trim().toLowerCase() : null
    }
    const productItems = remote.filter((r) => !isGroup(r))
    const byArticle = new Map<string, Record<string, unknown>[]>()
    const byName = new Map<string, Record<string, unknown>[]>()
    for (const r of productItems) {
      const a = articleOf(r)
      if (a) byArticle.set(a, [...(byArticle.get(a) ?? []), r])
      const n = norm(r.name)
      if (n) byName.set(n, [...(byName.get(n) ?? []), r])
    }
    const mapItem = (r: Record<string, unknown>) => ({
      id: remoteId(r) ?? '',
      name: String(r.name ?? ''),
      articleNumber: remoteArticleNumber(r),
      price: remoteNumber(r.price ?? r.priceOut ?? r.price_out),
    })
    const duplicateRemoteProducts: { key: string; kind: 'article' | 'name'; items: { id: string; name: string; articleNumber: string | null; price: number | null }[] }[] = []
    for (const [key, list] of byArticle) if (list.length > 1) duplicateRemoteProducts.push({ key, kind: 'article', items: list.map(mapItem) })
    for (const [key, list] of byName) if (list.length > 1) duplicateRemoteProducts.push({ key, kind: 'name', items: list.map(mapItem) })

    const groupsByName = new Map<string, Record<string, unknown>[]>()
    for (const g of remoteGroups) {
      const n = norm(g.name)
      if (n) groupsByName.set(n, [...(groupsByName.get(n) ?? []), g])
    }
    const duplicateRemoteGroups = [...groupsByName.entries()]
      .filter(([, list]) => list.length > 1)
      .map(([name, list]) => ({
        name,
        items: list.map((g) => ({
          id: remoteId(g) ?? '',
          name: String(g.name ?? ''),
          parentId: typeof g.parent_id === 'string' ? g.parent_id : (typeof g.parentId === 'string' ? g.parentId : null),
        })),
      }))

    const local = this.db.prepare(`
      SELECT id, name, price, group_id AS groupId, variant_label AS variantLabel, COALESCE(available,1) AS available
      FROM products WHERE COALESCE(is_group,0)=0
    `).all() as { id: number; name: string; price: number; groupId: number | null; variantLabel: string | null; available: number }[]
    const localByName = new Map<string, typeof local>()
    const localByGroupSize = new Map<string, typeof local>()
    for (const p of local) {
      const n = norm(p.name)
      if (n) localByName.set(n, [...(localByName.get(n) ?? []), p])
      if (p.groupId != null) {
        const k = `${p.groupId}:${norm(p.variantLabel ?? p.name)}`
        localByGroupSize.set(k, [...(localByGroupSize.get(k) ?? []), p])
      }
    }
    const mapLocal = (p: { id: number; name: string; price: number; groupId: number | null; variantLabel: string | null; available: number }) => p
    const duplicateLocalProducts: { key: string; kind: 'name' | 'group_size'; items: { id: number; name: string; price: number; groupId: number | null; variantLabel: string | null; available: number }[] }[] = []
    for (const [key, list] of localByName) if (list.length > 1) duplicateLocalProducts.push({ key, kind: 'name', items: list.map(mapLocal) })
    for (const [key, list] of localByGroupSize) if (list.length > 1) duplicateLocalProducts.push({ key, kind: 'group_size', items: list.map(mapLocal) })

    const links = new Set((this.db.prepare(
      `SELECT evotor_uuid FROM product_store_links WHERE store_uuid=? AND evotor_uuid IS NOT NULL`,
    ).all(storeUuid) as { evotor_uuid: string }[]).map((r) => r.evotor_uuid))
    const localIdsWithLink = new Set((this.db.prepare(
      `SELECT product_id FROM product_store_links WHERE store_uuid=? AND evotor_uuid IS NOT NULL AND TRIM(evotor_uuid) <> ''`,
    ).all(storeUuid) as { product_id: number }[]).map((r) => Number(r.product_id)))
    const remoteUnlinked = productItems
      .filter((r) => {
        const id = remoteId(r)
        return !id || !links.has(id)
      })
      .map((r) => ({ id: remoteId(r) ?? '', name: String(r.name ?? ''), articleNumber: remoteArticleNumber(r) }))
    const localWithoutLink = local
      .filter((p) => !localIdsWithLink.has(Number(p.id)))
      .map((p) => ({ id: Number(p.id), name: String(p.name), price: Number(p.price) }))
    const zeroPriceRemote = productItems
      .map(mapItem)
      .filter((x) => x.price == null || x.price === 0)
      .map((x) => ({ id: x.id, name: x.name, price: x.price }))
    const hasDuplicates = duplicateRemoteProducts.length > 0 || duplicateRemoteGroups.length > 0 || duplicateLocalProducts.length > 0
    return {
      storeUuid,
      remoteProducts: productItems.length,
      remoteGroups: remoteGroups.length,
      hasDuplicates,
      duplicateRemoteProducts,
      duplicateRemoteGroups,
      duplicateLocalProducts,
      zeroPriceRemote,
      remoteUnlinked,
      localWithoutLink: localWithoutLink.slice(0, 200),
    }
  }

  async verifyStore(storeUuid: string): Promise<{ drift: { productId: number; evotorUuid: string; issue: string }[]; count: number }> {
    this.ensureSchema()
    const raw = await this.remoteProducts(storeUuid)
    const actual = new Map(raw.map((x) => [remoteId(x) ?? '', x]))
    const drift: { productId: number; evotorUuid: string; issue: string }[] = []
    let groupIds = new Set<string>()
    try {
      groupIds = new Set((await this.remoteGroups(storeUuid)).map((g) => remoteId(g) ?? '').filter(Boolean))
    } catch { /* группы недоступны — не считаем расхождением */ }
    const links = this.db.prepare(`SELECT p.id AS productId, l.evotor_uuid AS evotorUuid
      FROM product_store_links l JOIN products p ON p.id=l.product_id
      WHERE l.store_uuid=? AND l.evotor_uuid IS NOT NULL`).all(storeUuid) as { productId: number; evotorUuid: string }[]
    for (const link of links) {
      const p = this.db.prepare(`SELECT * FROM products WHERE id=?`).get(link.productId) as LocalProduct | undefined
      if (!p) continue
      if (Number(p.is_group) === 1) {
        if (groupIds.size && !groupIds.has(link.evotorUuid)) {
          drift.push({ productId: p.id, evotorUuid: link.evotorUuid, issue: 'MISSING_IN_EVOTOR' })
        }
        continue
      }
      const remote = actual.get(link.evotorUuid)
      if (!remote) drift.push({ productId: p.id, evotorUuid: link.evotorUuid, issue: 'MISSING_IN_EVOTOR' })
      else if (!this.remoteEquivalent(p, remote)) drift.push({ productId: p.id, evotorUuid: link.evotorUuid, issue: 'FIELDS_DIFFER' })
    }
    return { drift, count: raw.length }
  }
}
