/**
 * Конфигурация товара для витрины гостя (PWA).
 *
 * Отличия от `buildProductConfiguration` (касса):
 *  • не зависит от `product_store_links`/UUID — гостю нужны цены и доступность, а не фискальные связи;
 *  • молоко отдаётся с доплатой (цена привязанного товара), а не только флагом «бесплатно»;
 *  • добавки сгруппированы по `group_key` с человеческими подписями;
 *  • объёмы: если товар — SKU группы, берём её членов; иначе схему объёмов; иначе один базовый объём.
 *
 * Источник данных — те же таблицы, что правятся в админке (`products`, `volume_schemes`,
 * `milk_schemes`, `modifier_schemes`, `choice_schemes`), поэтому «что в админке — то и в меню».
 */
import type Database from 'better-sqlite3'
import { effectiveSchemeId, type CatalogTopping } from './addonScheme'
import { addonGroupKeysForProduct, addonOptionsForProduct } from './productAddons'
import { addonCategoryIdsForProduct } from './categoryAddons'
import { milkSchemeRequired } from './milkScheme'
import { milkProductIdsOf, withoutMilkProducts } from './milkDedup'
import { choiceForProduct } from './choiceScheme'
import { volumesForProduct } from './volumeScheme'
import { effectiveVisibleGroups, filterMilkOptions, filterToppings } from './visibleAddonGroups'

/** Подписи групп добавок — те же, что в PWA (`frontend/src/lib/menuModel.ts`). */
const GROUP_LABEL: Record<string, string> = {
  milk: 'Молоко',
  syrup: 'Сиропы',
  sugar: 'Сахар',
  topping: 'Добавки',
  // 'extra' — исторический ключ «прочих добавок» в справочнике: гостю показываем «Добавки», а не машинный ключ.
  extra: 'Добавки',
  other: 'Другое',
}

/** Подпись группы: известный ключ → человеческий текст, иначе «Добавки» (не сырой ключ из БД). */
const groupLabel = (key: string): string => GROUP_LABEL[key] ?? (key && /^[a-z_-]+$/i.test(key) ? 'Добавки' : key)

export type GuestVolume = {
  /** `sku:<productId>` для SKU-группы, `vol:<itemId>` для схемы объёмов, `base` — базовая цена. */
  id: string
  label: string
  sizeValue: number | null
  sizeUnit: string | null
  priceRub: number
  available: boolean
  isDefault: boolean
  /** Реальный товар-объём: уходит в заказ как `volumeId`, чтобы касса нашла SKU. */
  skuProductId: number | null
  calories?: number | null
  proteinG?: number | null
  fatG?: number | null
  carbsG?: number | null
  caffeineMg?: number | null
}

export type GuestMilkOption = {
  id: number
  /** Товар Эвотор за вариантом (null — бесплатное «обычное молоко»). */
  productId: number | null
  label: string
  /** Доплата, ₽ (0 — бесплатно). */
  priceRub: number
  isDefault: boolean
  available: boolean
}

export type GuestAddonOption = {
  id: number
  name: string
  priceRub: number
  maxCount: number
  required: boolean
  isDefault: boolean
  available: boolean
  /** «Без сиропа»: вариант «ничего не добавлять», а не добавка. */
  zeroOption: boolean
  /** Фото топпинга для сетки карточек. */
  imageUrl: string | null
}

export type GuestAddonGroup = {
  key: string
  label: string
  sortOrder: number
  selectionMode: 'single' | 'multiple'
  iconKey: string
  /** Обязательно выбрать хотя бы одну опцию группы. */
  required: boolean
  options: GuestAddonOption[]
}

export type GuestChoice = {
  /** id схемы выбора: клиент шлёт его в `choices`, чтобы сервер не угадывал схему по id опции. */
  schemeId: number | null
  title: string
  options: { id: number; label: string; isDefault: boolean }[]
}

export type GuestMenuConfig = {
  ok: true
  productId: number
  name: string
  description: string | null
  imageUrl: string | null
  /** Медиа карточки: фото (`imageUrl`) или видео (`videoUrl`) с кадром-обложкой (`posterUrl`). */
  mediaType: 'image' | 'video'
  videoUrl: string | null
  posterUrl: string | null
  priceRub: number
  available: boolean
  calories: number | null
  proteinG: number | null
  fatG: number | null
  carbsG: number | null
  caffeineMg: number | null
  isDecaf: boolean
  prepMinutes: number | null
  volumes: GuestVolume[]
  milk: { required: boolean; options: GuestMilkOption[] } | null
  choice: GuestChoice | null
  addons: GuestAddonGroup[] | null
}

type ProductRow = {
  id: number
  name: string
  price: number
  available: number
  description: string | null
  image_url: string | null
  media_type: string | null
  video_url: string | null
  poster_url: string | null
  calories: number | null
  protein_g: number | null
  fat_g: number | null
  carbs_g: number | null
  caffeine_mg: number | null
  is_decaf: number | null
  recipe_seconds: number | null
  group_id: number | null
  variant_label: string | null
  variant_sort: number | null
  size_value: number | null
  size_unit: string | null
  milk_scheme_id: number | null
  choice_scheme_id: number | null
  volume_scheme_id: number | null
  modifier_scheme_id: number | null
}

const num = (v: unknown): number | null => (v == null ? null : Number(v))

/**
 * Товары, которые касса реально продаст в этой точке: доступность + привязка к Эвотору (uuid).
 * null — точка неизвестна, ограничивать нечем.
 */
type StoreProductCatalog = { ids: Set<number>; uuids: Map<number, string> }

function sellableProducts(db: Database.Database, storeUuid: string | null | undefined): StoreProductCatalog | null {
  if (!storeUuid) return null
  try {
    const rows = db
      .prepare(
        `SELECT l.product_id AS productId, l.evotor_uuid AS uuid, COALESCE(l.enabled, 1) AS enabled,
                COALESCE(a.available, p.available, 1) AS available
           FROM product_store_links l
           JOIN products p ON p.id = l.product_id
           LEFT JOIN product_store_availability a
                  ON a.product_id = l.product_id AND a.store_uuid = l.store_uuid
          WHERE l.store_uuid = ?`,
      )
      .all(storeUuid) as { productId: number; uuid: string | null; enabled: number; available: number }[]
    const ids = new Set<number>()
    const uuids = new Map<number, string>()
    for (const r of rows) {
      if (!String(r.uuid ?? '').trim()) continue
      if (Number(r.enabled) === 0) continue
      if (Number(r.available) === 0) continue
      const id = Number(r.productId)
      ids.add(id)
      uuids.set(id, String(r.uuid))
    }
    return { ids, uuids }
  } catch {
    return null
  }
}

/** Список объёмов: SKU группы → схема объёмов → базовая цена. */
function buildVolumes(db: Database.Database, p: ProductRow, sellable?: Set<number> | null): GuestVolume[] {
  const skus = p.group_id != null
    ? (db
        .prepare(
          `SELECT id, name, price, available, variant_label, variant_sort, size_value, size_unit,
                  calories, protein_g AS proteinG, fat_g AS fatG, carbs_g AS carbsG, caffeine_mg AS caffeineMg
             FROM products
            WHERE group_id=? AND COALESCE(is_group,0)=0
            ORDER BY COALESCE(variant_sort,0), id`,
        )
        .all(p.group_id) as Array<{
        id: number
        name: string
        price: number
        available: number
        variant_label: string | null
        variant_sort: number | null
        size_value: number | null
        size_unit: string | null
        calories: number | null
        proteinG: number | null
        fatG: number | null
        carbsG: number | null
        caffeineMg: number | null
      }>)
    : []

  if (skus.length > 1) {
    const rows = sellable ? skus.filter((s) => sellable.has(Number(s.id))) : skus
    // Точка известна — показываем только продаваемые размеры (как на кассе);
    // если не продаётся ничего, оставляем список, чтобы карточка не осталась пустой.
    const visible = rows.length ? rows : skus
    return visible.map((s, i) => ({
      id: `sku:${s.id}`,
      label: s.variant_label || s.name,
      sizeValue: num(s.size_value),
      sizeUnit: s.size_unit ?? null,
      priceRub: Number(s.price) || 0,
      available: Number(s.available) !== 0 && (!sellable || sellable.has(Number(s.id))),
      isDefault: i === 0,
      skuProductId: Number(s.id),
      calories: num(s.calories),
      proteinG: num(s.proteinG),
      fatG: num(s.fatG),
      carbsG: num(s.carbsG),
      caffeineMg: num(s.caffeineMg),
    }))
  }

  // Фолбэк только для карточек без размеров-SKU: объёмы задаются размерами (см. блок skus выше).
  const schemeVolumes = volumesForProduct(db, p.volume_scheme_id, p.id, Number(p.price) || 0)
  if (schemeVolumes.length > 1) {
    return schemeVolumes.map((v, i) => ({
      id: `vol:${v.itemId}`,
      label: v.label,
      sizeValue: num(v.sizeValue),
      sizeUnit: v.sizeUnit ?? null,
      priceRub: v.price,
      available: Number(p.available) !== 0 && (!sellable || sellable.has(Number(p.id))),
      isDefault: v.isDefault ?? i === 0,
      // Схема объёмов не создаёт SKU: в заказ уходит сам товар + подпись объёма,
      // точную цену всё равно ставит касса.
      skuProductId: Number(p.id),
    }))
  }

  return [
    {
      id: 'base',
      label: '',
      sizeValue: num(p.size_value),
      sizeUnit: p.size_unit ?? null,
      priceRub: Number(p.price) || 0,
      available: Number(p.available) !== 0,
      isDefault: true,
      skuProductId: Number(p.id),
    },
  ]
}

/** Молоко: варианты схемы + доплата из цены привязанного товара. */
function buildMilk(
  db: Database.Database,
  schemeId: number | null,
  sellable: Set<number> | null | undefined,
  visible: Set<string> | null,
): { required: boolean; options: GuestMilkOption[] } | null {
  if (schemeId == null) return null
  const rows = db
    .prepare(
      `SELECT v.id, v.label, v.product_id AS productId, v.is_default AS isDefault, v.is_free AS isFree,
              v.active AS active, COALESCE(p.price, 0) AS productPrice, COALESCE(p.available, 1) AS productAvailable
         FROM milk_scheme_variants v
         JOIN milk_schemes s ON s.id = v.scheme_id
         LEFT JOIN products p ON p.id = v.product_id
        WHERE v.scheme_id=? AND s.active=1
        ORDER BY v.sort_order, v.id`,
    )
    .all(schemeId) as Array<{
    id: number
    label: string
    productId: number | null
    isDefault: number
    isFree: number
    active: number
    productPrice: number
    productAvailable: number
  }>
  const options = filterMilkOptions(rows
    .filter((r) => r.active === 1)
    .map((r) => ({
      id: Number(r.id),
      productId: r.productId != null ? Number(r.productId) : null,
      label: r.label,
      priceRub: r.isFree === 1 ? 0 : Number(r.productPrice) || 0,
      isDefault: r.isDefault === 1,
      // Бесплатное молоко доступно всегда; при выбранной точке проверяем кассовую связку.
      available:
        r.isFree === 1
          ? true
          : r.productId == null
            ? true
            : sellable
              ? sellable.has(Number(r.productId))
              : Number(r.productAvailable) !== 0,
    })), { visible })
  // Всё, что нельзя продать на точке, не отдаём вовсе (а не серым): остаётся только выбор.
  if (!options.length) return null
  // Первый вариант — дефолт, если админка не отметила ни одного.
  if (!options.some((o) => o.isDefault)) options[0].isDefault = true
  return { required: milkSchemeRequired(db, schemeId), options }
}

type GroupMeta = {
  label: string
  sort: number
  selectionMode: 'single' | 'multiple'
  minSelect: number
  maxSelect: number
  iconKey: string
  active: boolean
}

/**
 * Подписи групп каталога (`categories`): когда допы приходят из «настоящих» групп,
 * `groupKey` опции = id группы, а подпись/порядок нужно взять из самой группы.
 */
function loadCategoryMeta(db: Database.Database): Map<string, GroupMeta> {
  try {
    const rows = db.prepare(
      `SELECT id, name, sort_order AS sort, selection_mode AS selectionMode,
              min_select AS minSelect, max_select AS maxSelect
         FROM categories WHERE available=1`,
    ).all() as { id: number; name: string; sort: number; selectionMode?: string | null; minSelect?: number | null; maxSelect?: number | null }[]
    return new Map(rows.map((r) => [String(r.id), {
      label: String(r.name),
      sort: Number(r.sort) || 0,
      selectionMode: r.selectionMode === 'single' ? 'single' as const : 'multiple' as const,
      minSelect: Math.max(0, Number(r.minSelect ?? 0) || 0),
      maxSelect: Math.max(1, Number(r.maxSelect ?? 1) || 1),
      iconKey: 'Coffee',
      active: true,
    }]))
  } catch {
    // Старая БД без колонок правил: работаем по умолчанию (ничего не выбрано обязательно).
    try {
      const rows = db.prepare(`SELECT id, name, sort_order AS sort FROM categories WHERE available=1`).all() as { id: number; name: string; sort: number }[]
      return new Map(rows.map((r) => [String(r.id), {
        label: String(r.name), sort: Number(r.sort) || 0, selectionMode: 'multiple' as const,
        minSelect: 0, maxSelect: 1, iconKey: 'Coffee', active: true,
      }]))
    } catch {
      return new Map()
    }
  }
}

/** Подписи, порядок и поведение групп из админки; неизвестный ключ — фолбэк на константы. */
function loadGroupMeta(db: Database.Database): Map<string, GroupMeta> {
  try {
    const rows = db.prepare(
      `SELECT key, label, sort_order AS sort, selection_mode AS selectionMode,
              min_select AS minSelect, max_select AS maxSelect,
              icon_key AS iconKey, active
         FROM addon_groups`,
    ).all() as {
      key: string
      label: string
      sort: number
      selectionMode: string
      minSelect: number
      maxSelect: number
      iconKey: string
      active: number
    }[]
    return new Map(rows.map((r) => [r.key, {
      label: r.label,
      sort: Number(r.sort) || 0,
      selectionMode: r.selectionMode === 'single' ? 'single' : 'multiple',
      minSelect: Math.max(0, Number(r.minSelect ?? 0) || 0),
      maxSelect: Math.max(1, Number(r.maxSelect ?? 1) || 1),
      iconKey: r.iconKey || 'Coffee',
      active: Number(r.active) !== 0,
    }]))
  } catch {
    return new Map()
  }
}

/** Добавки: плоский список каталога → группы по `group_key`. */
function buildAddons(
  db: Database.Database,
  productId: number,
  schemeId: number | null,
  sellable: Set<number> | null | undefined,
  uuidByProduct: Map<number, string> = new Map(),
  visible: Set<string> | null = null,
  /** Товары блока молока: в допах их не дублируем. */
  milkProductIds: Set<number> = new Set(),
): GuestAddonGroup[] | null {
  const keys = addonGroupKeysForProduct(db, productId)
  const catIds = addonCategoryIdsForProduct(db, productId)
  if (schemeId == null && !keys.length && !catIds.length) return null
  const toppings: CatalogTopping[] = addonOptionsForProduct(db, productId, schemeId, uuidByProduct, sellable ?? undefined)
  const meta = new Map([...loadCategoryMeta(db), ...loadGroupMeta(db)])
  // Скрытые галками группы и позиции, которых нет в продаже на точке, гостю не показываем.
  const usable = withoutMilkProducts(
    filterToppings(toppings, { channel: 'directory', visible, sellable: sellable ?? null }),
    milkProductIds,
  ).filter((t) => (t.name || '').trim().length > 0 && meta.get(t.groupKey || 'other')?.active !== false)
  if (!usable.length) return null

  // Фото топпинга — фото связанного товара: так админка правит его в одном месте.
  const productIds = [...new Set(usable.map((t) => t.productId).filter((id): id is number => id != null))]
  const images = new Map<number, string | null>()
  if (productIds.length) {
    try {
      const rows = db
        .prepare(`SELECT id, image_url AS imageUrl FROM products WHERE id IN (${productIds.map(() => '?').join(',')})`)
        .all(...productIds) as { id: number; imageUrl: string | null }[]
      for (const r of rows) images.set(Number(r.id), r.imageUrl)
    } catch {
      /* колонки может не быть в старой БД — сетка просто без фото */
    }
  }

  const byKey = new Map<string, GuestAddonOption[]>()
  for (const t of usable) {
    const key = t.groupKey || 'other'
    const list = byKey.get(key) ?? []
    list.push({
      id: Number(t.id),
      name: t.name,
      priceRub: Number(t.priceRub) || 0,
      maxCount: Math.max(1, Number(t.maxCount) || 1),
      required: !!t.required,
      isDefault: !!t.isDefault,
      // Отфильтрованные выше опции все продаются: недоступные в ответ не попадают.
      available: true,
      zeroOption: !!t.zeroOption,
      imageUrl: t.productId != null ? images.get(Number(t.productId)) ?? null : null,
    })
    byKey.set(key, list)
  }
  return [...byKey.entries()]
    .map(([key, options]) => ({
      key,
      label: meta.get(key)?.label ?? groupLabel(key),
      sort: meta.get(key)?.sort ?? 100,
      selectionMode: meta.get(key)?.selectionMode ?? 'multiple',
      minSelect: meta.get(key)?.minSelect ?? 0,
      maxSelect: meta.get(key)?.maxSelect ?? 1,
      iconKey: meta.get(key)?.iconKey ?? 'Coffee',
      active: meta.get(key)?.active ?? true,
      required: options.some((o) => o.required),
      options,
    }))
    .sort((a, b) => a.sort - b.sort)
    .map(({ sort, active: _active, ...group }) => ({ ...group, sortOrder: sort }))
}

export function guestMenuConfig(db: Database.Database, productId: number, storeUuid?: string | null): GuestMenuConfig | null {
  const p = db
    .prepare(
      `SELECT id, name, price, available, description, image_url,
              media_type, video_url, poster_url, calories, protein_g, fat_g, carbs_g,
              caffeine_mg, is_decaf, recipe_seconds,
              group_id, variant_label, variant_sort, size_value, size_unit,
              milk_scheme_id, choice_scheme_id, volume_scheme_id, modifier_scheme_id
         FROM products WHERE id=?`,
    )
    .get(productId) as ProductRow | undefined
  if (!p) return null

  const groupSchemeId =
    p.group_id != null
      ? ((db.prepare('SELECT modifier_scheme_id AS s FROM product_groups WHERE id=?').get(p.group_id) as
          | { s: number | null }
          | undefined)?.s ?? null)
      : null
  const addonSchemeId = effectiveSchemeId(db, p.modifier_scheme_id, groupSchemeId)
  // Продаваемость и кассовые UUID считаем один раз: они нужны размерам и вариантам.
  const storeProducts = sellableProducts(db, storeUuid)
  const sellable = storeProducts?.ids ?? null
  // Группы, отмеченные галками на карточке: null — все группы (легаси).
  const visibleGroups = effectiveVisibleGroups(db, Number(p.id))
  const choice = choiceForProduct(db, p.choice_scheme_id != null ? Number(p.choice_scheme_id) : null)

  const milkBlock = buildMilk(db, p.milk_scheme_id != null ? Number(p.milk_scheme_id) : null, sellable, visibleGroups)
  return {
    ok: true,
    productId: Number(p.id),
    name: p.name,
    description: p.description ?? null,
    imageUrl: p.image_url ?? null,
    mediaType: p.media_type === 'video' ? 'video' : 'image',
    videoUrl: p.video_url ?? null,
    posterUrl: p.poster_url ?? null,
    priceRub: Number(p.price) || 0,
    available: Number(p.available) !== 0 && (!sellable || sellable.has(Number(p.id))),
    calories: num(p.calories),
    proteinG: num(p.protein_g),
    fatG: num(p.fat_g),
    carbsG: num(p.carbs_g),
    caffeineMg: num(p.caffeine_mg),
    isDecaf: Number(p.is_decaf ?? 0) === 1,
    prepMinutes: p.recipe_seconds != null && Number(p.recipe_seconds) > 0
      ? Math.max(1, Math.round(Number(p.recipe_seconds) / 60))
      : null,
    volumes: buildVolumes(db, p, sellable),
    milk: milkBlock,
    choice:
      choice && choice.options.length >= 2
        ? {
            schemeId: p.choice_scheme_id != null ? Number(p.choice_scheme_id) : null,
            title: choice.title || 'Выберите вариант',
            options: choice.options.map((o) => ({ id: Number(o.id), label: o.label, isDefault: !!o.isDefault })),
          }
        : null,
    addons: buildAddons(db, Number(p.id), addonSchemeId, sellable, storeProducts?.uuids, visibleGroups, milkProductIdsOf(milkBlock?.options ?? [])),
  }
}
