/**
 * Конфигурация одной карточки для кассы: объёмы + молоко + выбор без цены + добавки.
 *
 * Единственный источник правды для нового проксированного маршрута
 * `GET /api/devices/products/:productId/configuration`.
 * Каталог (`/catalog`) отдаёт те же блоки плоско — для старых сборок APK.
 *
 * Правила:
 *  • объёмы — реальные SKU группы (`product_groups`) с UUID своей точки;
 *  • молоко — только из `milk_schemes` (`products.milk_scheme_id`);
 *  • выбор без цены (корица) — только из `choice_schemes` (`products.choice_scheme_id`); не товар Эвотор:
 *    ни uuid, ни цены, в чек фискальной позицией не идёт (касса печатает служебную строку);
 *  • добавки — только из `modifier_schemes`, никогда не обязательны;
 *  • UUID берутся исключительно из `product_store_links` запрошенной точки.
 */
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import { effectiveSchemeId, ensureAddonSchemeSchema } from './addonScheme'
import { addonOptionsForProduct } from './productAddons'
import { addonCategoryIdsForProduct, categoryOptionRules } from './categoryAddons'
import { milkProductIdsOf, withoutMilkProducts } from './milkDedup'
import { resolveMilkForSku } from './milkResolver'
import { ensureMilkSchemeSchema } from './milkScheme'
import { choiceForProduct, ensureChoiceSchemeSchema } from './choiceScheme'
import { effectiveVisibleGroups, filterToppings } from './visibleAddonGroups'

export const PRODUCT_CONFIG_SCHEMA_VERSION = 1

export type ConfigVolume = {
  productId: number
  evotorUuid: string | null
  name: string
  label: string | null
  sizeValue: number | null
  sizeUnit: string | null
  priceRub: number
  available: boolean
}

export type ConfigMilkOption = {
  id: number
  productId: number | null
  label: string
  evotorUuid: string | null
  isDefault: boolean
  isFree: boolean
  sendToReceipt: boolean
  sortOrder: number
  available: boolean
  notReadyReason: 'no_evotor_uuid' | null
}

export type ConfigMilkBlock = {
  /** null — схема объёму не назначена (`options: []`). */
  schemeId: number | null
  options: ConfigMilkOption[]
  /** Схема назначена и активна, но вариантов нет — касса не должна обходить обязательный выбор. */
  error?: 'empty_scheme'
}

export type ConfigChoiceOption = {
  /** `choice_scheme_options.id` — своё пространство id (пересекается с молоком и добавками). */
  id: number
  label: string
  isDefault: boolean
}

export type ConfigChoiceBlock = {
  /** null — схема объёму не назначена (`options: []`, блок не рисуется). */
  schemeId: number | null
  /** Заголовок блока на кассе («Корица»). */
  title: string
  options: ConfigChoiceOption[]
  /** Схема активна, но вариантов меньше двух — касса не должна обходить обязательный выбор. */
  error?: 'invalid_scheme'
}

export type ConfigAddonOption = {
  id: number
  productId: number | null
  name: string
  groupKey: string
  evotorUuid: string | null
  priceRub: number
  required: boolean
  maxCount: number
  isDefault: boolean
  zeroOption: boolean
  available: boolean
  sendToReceipt: boolean
}

export type ConfigAddonsBlock = {
  /** null — схема объёму не назначена (`options: []`). */
  schemeId: number | null
  options: ConfigAddonOption[]
}

/** Коды `configErrors`; см. `docs/DEVICES-PRODUCT-CONFIGURATION.md`. */
export type ProductConfigErrorCode = 'links' | 'milk_scheme_empty' | 'choice_scheme_invalid'

/** Правила секции допов (аддитивный блок для следующей версии кассы и админки). */
export type ConfigAdditionGroup = {
  /** `groupKey`, которым помечены опции этой секции. */
  key: string
  label: string
  selectionMode: 'single' | 'multiple'
  minSelect: number
  maxSelect: number
  /** `minSelect > 0` — секцию обязательно закрыть выбором. */
  required: boolean
}

export type ProductConfiguration = {
  ok: true
  schemaVersion: number
  /** Хэш конфигурации без generatedAt: новый APK инвалидирует кэш по нему. */
  configHash: string
  storeUuid: string
  productId: number
  generatedAt: number
  volumes: ConfigVolume[]
  milk: { required: boolean; byProductId: Record<string, ConfigMilkBlock | null> } | null
  /** Обязательный выбор без цены; `null` — ни у одного объёма схема не назначена. Ключ добавлен аддитивно. */
  choices: { required: true; byProductId: Record<string, ConfigChoiceBlock> } | null
  /** `required` = есть секция с `min_select > 0` (касса не пропустит без выбора). */
  additions: { required: boolean; byProductId: Record<string, ConfigAddonsBlock | null> } | null
  /**
   * Правила секций допов (`key` = `groupKey` опций). Ключ добавлен аддитивно:
   * старые сборки APK его не читают и продолжают работать по `required`/`maxCount` опций.
   */
  additionGroups: ConfigAdditionGroup[]
  /**
   * Коды проблем контракта — массив строк, как парсит APK 151 (`List<String>`):
   *  • `links` — есть объём или платная опция без `product_store_links.evotor_uuid` на этой точке;
   *  • `milk_scheme_empty` — схема молока назначена и активна, но вариантов для выбора нет;
   *  • `choice_scheme_invalid` — схема выбора активна, но активных вариантов меньше двух.
   * Пустой массив — конфигурация полная.
   */
  configErrors: ProductConfigErrorCode[]
}

type SkuRow = {
  id: number
  name: string
  price: number
  available: number
  groupId: number | null
  variantLabel: string | null
  variantSort: number | null
  sizeValue: number | null
  sizeUnit: string | null
  modifierSchemeId: number | null
  milkSchemeId: number | null
  choiceSchemeId: number | null
}

const SKU_COLUMNS = `
  p.id, p.name, p.price, p.available, p.group_id AS groupId,
  p.variant_label AS variantLabel, p.variant_sort AS variantSort,
  p.size_value AS sizeValue, p.size_unit AS sizeUnit,
  p.modifier_scheme_id AS modifierSchemeId, p.milk_scheme_id AS milkSchemeId,
  p.choice_scheme_id AS choiceSchemeId
`

/** UUID только этой точки, только включённые связи. */
export function uuidMapForStore(db: Database.Database, storeUuid: string) {
  const map = new Map<number, string>()
  const rows = db
    .prepare(
      `SELECT product_id AS productId, evotor_uuid AS evotorUuid FROM product_store_links
       WHERE store_uuid=? AND evotor_uuid IS NOT NULL AND TRIM(evotor_uuid) <> ''
         AND COALESCE(enabled, 1) = 1`,
    )
    .all(storeUuid) as { productId: number; evotorUuid: string }[]
  for (const r of rows) map.set(Number(r.productId), String(r.evotorUuid))
  return map
}

/**
 * Приведение идентификатора точки, который присылает касса, к `store_uuid` в БД.
 *
 * APK может положить в `?storeUuid=`/`X-Evotor-Store-Uuid` как полный uuid
 * (`20261017-AD69-40F0-80D2-3C027B1A4BF8`), так и короткий номер магазина (`2026`).
 * Матчим: точное совпадение (без регистра) → уникальный префикс → ничего.
 */
export function resolveStoreUuid(db: Database.Database, raw: string): string | null {
  const value = String(raw ?? '').trim()
  if (!value) return null
  const exact = db
    .prepare('SELECT store_uuid AS s FROM product_store_links WHERE LOWER(store_uuid)=LOWER(?) LIMIT 1')
    .get(value) as { s: string } | undefined
  if (exact) return String(exact.s)
  // Короткий идентификатор (номер магазина): только уникальный префикс, иначе — неоднозначно.
  const byPrefix = db
    .prepare('SELECT DISTINCT store_uuid AS s FROM product_store_links WHERE LOWER(store_uuid) LIKE LOWER(?) || \'%\'')
    .all(value) as { s: string }[]
  return byPrefix.length === 1 ? String(byPrefix[0].s) : null
}

/**
 * Какую точку считать точкой запроса.
 *
 * `echo` — значение, которое вернём клиенту в `storeUuid` (APK сверяет ответ со своим магазином),
 * `dbStore` — реальный `store_uuid` из `product_store_links`, по которому берём UUID.
 *
 * Приоритет: первая точка из `?storeUuid=` (запрос клиента), если она известна базе; иначе —
 * первая известная из заголовка (терминал присылает список своих магазинов через запятую).
 */
export function pickStoreUuid(
  db: Database.Database,
  productId: number,
  candidates: string[],
): { echo: string; dbStore: string | null; reason: 'query' | 'header' | 'unknown' } | null {
  const raw: string[] = []
  for (const c of candidates) {
    const v = String(c ?? '').trim()
    if (v && !raw.some((u) => u.toLowerCase() === v.toLowerCase())) raw.push(v)
  }
  if (!raw.length) return null
  const echo = raw[0]
  for (let i = 0; i < raw.length; i += 1) {
    const resolved = resolveStoreUuid(db, raw[i])
    if (resolved) return { echo, dbStore: resolved, reason: i === 0 ? 'query' : 'header' }
  }
  // Ни одно значение не найдено в связях — отдаём как есть, объёмы будут unavailable.
  void productId
  return { echo, dbStore: null, reason: 'unknown' }
}

/**
 * Возвращает `null`, если товара нет. Не бросает исключений: маршрут сам решает, что отдать.
 */
export function buildProductConfiguration(
  db: Database.Database,
  productId: number,
  storeUuid: string,
  now = Date.now(),
): ProductConfiguration | null {
  ensureMilkSchemeSchema(db)
  ensureChoiceSchemeSchema(db)
  ensureAddonSchemeSchema(db)

  const product = db.prepare(`SELECT ${SKU_COLUMNS} FROM products p WHERE p.id=?`).get(productId) as SkuRow | undefined
  if (!product) return null

  const skus: SkuRow[] = product.groupId != null
    ? (db
        .prepare(
          `SELECT ${SKU_COLUMNS} FROM products p
           WHERE p.group_id=? AND COALESCE(p.is_group, 0) = 0
           ORDER BY COALESCE(p.variant_sort, 0), p.id`,
        )
        .all(product.groupId) as SkuRow[])
    : [product]
  // Запрошенный товар обязан присутствовать в списке объёмов (он может быть отдельной карточкой).
  if (!skus.some((s) => s.id === product.id)) skus.unshift(product)

  const uuidByProduct = uuidMapForStore(db, storeUuid)
  const groupSchemeId = product.groupId != null
    ? ((db.prepare('SELECT modifier_scheme_id AS s FROM product_groups WHERE id=?').get(product.groupId) as { s: number | null } | undefined)?.s ?? null)
    : null

  const errorCodes = new Set<ProductConfigErrorCode>()
  const milkBySku: Record<string, ConfigMilkBlock | null> = {}
  const addonsBySku: Record<string, ConfigAddonsBlock | null> = {}
  const choicesBySku: Record<string, ConfigChoiceBlock> = {}
  let hasChoices = false
  /** Схема молока назначена хотя бы одному объёму — блок отдаём. */
  let milkAssigned = false
  /** Нужно ли обязательно выбрать вариант (флаг схемы; капучино — да, платное молоко — нет). */
  let milkSelectionRequired = false
  let hasAddons = false
  /** Правила секций допов: собираются по SKU, порядок — как галки на карточке. */
  const additionGroups: ConfigAdditionGroup[] = []
  const seenAdditionGroup = new Set<string>()

  for (const sku of skus) {
    /** Товары молочной схемы этого объёма: в добавках они дублироваться не должны. */
    let milkProductIds = new Set<number>()
    // Группы, отмеченные галками на карточке: null — все группы (легаси).
    const visible = effectiveVisibleGroups(db, sku.id)

    // Молоко: единый резолвер (схема → группа → ничего). Пока работает только схема.
    const milk = resolveMilkForSku(db, sku.id, {
      schemeId: sku.milkSchemeId != null ? Number(sku.milkSchemeId) : null,
      visible,
      channel: 'devices',
      uuidByProduct,
    })
    // Молоко: схема SKU или молочная группа (group-путь, только при включённом флаге).
    if (milk.source === 'none') {
      // Ключ присутствует у каждого объёма: пустые options = схемы нет (касса блок не рисует).
      // Галка «Молоко» снята — секции нет и выбор не обязателен.
      milkBySku[String(sku.id)] = { schemeId: null, options: [] }
    } else {
      milkAssigned = true
      milkSelectionRequired = milk.required
      const options = milk.options
      if (!options.length) {
        milkBySku[String(sku.id)] = { schemeId: milk.schemeId, options: [], error: 'empty_scheme' }
        // Пустая схема — проблема данных. Пустая молочная группа — тоже (нет товаров в продаже).
        errorCodes.add('milk_scheme_empty')
      } else {
        // Платное молоко без UUID этой точки касса пробить не сможет.
        if (options.some((o) => o.sendToReceipt && !o.evotorUuid)) errorCodes.add('links')
        milkProductIds = milkProductIdsOf(options)
        milkBySku[String(sku.id)] = {
          schemeId: milk.schemeId,
          options: options.map((o) => ({
            id: o.id,
            productId: o.productId,
            label: o.label,
            evotorUuid: o.evotorUuid,
            isDefault: o.isDefault,
            isFree: o.isFree,
            sendToReceipt: o.sendToReceipt,
            sortOrder: o.sortOrder,
            available: o.available,
            notReadyReason: o.notReadyReason,
          })),
        }
      }
    }

    // Выбор без цены: только собственное назначение SKU (как у молока), без uuid и цен.
    const choice = choiceForProduct(db, sku.choiceSchemeId != null ? Number(sku.choiceSchemeId) : null)
    if (!choice) {
      choicesBySku[String(sku.id)] = { schemeId: null, title: '', options: [] }
    } else {
      hasChoices = true
      if (choice.options.length < 2) {
        choicesBySku[String(sku.id)] = { schemeId: choice.schemeId, title: choice.title, options: [], error: 'invalid_scheme' }
        errorCodes.add('choice_scheme_invalid')
      } else {
        choicesBySku[String(sku.id)] = {
          schemeId: choice.schemeId,
          title: choice.title,
          options: choice.options.map((o) => ({ id: o.id, label: o.label, isDefault: o.isDefault })),
        }
      }
    }

    // Добавки: схема SKU приоритетнее схемы группы (та же логика, что в каталоге).
    const schemeId = effectiveSchemeId(db, sku.modifierSchemeId, groupSchemeId)
    {
      const categoryIds = addonCategoryIdsForProduct(db, sku.id)
      if (categoryIds.length) {
        for (const r of categoryOptionRules(db, categoryIds)) {
          const key = String(r.categoryId)
          if (seenAdditionGroup.has(key)) continue
          seenAdditionGroup.add(key)
          additionGroups.push({
            key,
            label: r.label,
            selectionMode: r.selectionMode,
            minSelect: r.minSelect,
            maxSelect: r.maxSelect,
            required: r.required,
          })
        }
      }
      // Опции: отмеченные группы товара, иначе легаси-схема; только продаваемое на точке.
      const toppings = withoutMilkProducts(
        filterToppings(addonOptionsForProduct(db, sku.id, schemeId, uuidByProduct), {
          channel: 'devices',
          visible,
          uuidByProduct,
        }),
        milkProductIds,
      )
      if (!toppings.length) {
        addonsBySku[String(sku.id)] = { schemeId, options: [] }
      } else {
        hasAddons = true
        addonsBySku[String(sku.id)] = {
          schemeId,
          // Блок добавок необязателен всегда: кассир может не выбрать ни одной.
          options: toppings.map((t) => ({
            id: t.id,
            productId: t.productId,
            name: t.name,
            groupKey: t.groupKey,
            evotorUuid: t.evotorUuid,
            priceRub: t.priceRub,
            // Группа может быть обязательной («выберите сироп»): флаг приходит из справочника групп.
            required: !!t.required,
            maxCount: t.maxCount,
            isDefault: t.isDefault,
            zeroOption: t.zeroOption,
            available: t.available,
            sendToReceipt: !t.zeroOption && t.price > 0,
          })),
        }
      }
    }
  }

  // Объём без UUID на этой точке касса не пробьёт: это проблема данных, а не схем.
  if (skus.some((s) => !uuidByProduct.get(s.id))) errorCodes.add('links')

  const configBody = {
    ok: true as const,
    schemaVersion: PRODUCT_CONFIG_SCHEMA_VERSION,
    storeUuid,
    productId: product.id,
    generatedAt: Math.floor(now / 1000),
    volumes: skus.map((s) => {
      const uuid = uuidByProduct.get(s.id) ?? null
      return {
        productId: s.id,
        evotorUuid: uuid,
        name: s.name,
        label: s.variantLabel ?? null,
        sizeValue: s.sizeValue ?? null,
        sizeUnit: s.sizeUnit ?? null,
        priceRub: Number(s.price) || 0,
        available: Number(s.available) !== 0 && uuid != null,
      }
    }),
    milk: milkAssigned ? { required: milkSelectionRequired, byProductId: milkBySku } : null,
    choices: hasChoices ? { required: true as const, byProductId: choicesBySku } : null,
    additions: hasAddons ? { required: additionGroups.some((g) => g.required), byProductId: addonsBySku } : null,
    additionGroups,
    configErrors: [...errorCodes],
  }
  return {
    ...configBody,
    configHash: createHash('sha256').update(JSON.stringify({ ...configBody, generatedAt: 0 })).digest('hex').slice(0, 32),
  }
}
