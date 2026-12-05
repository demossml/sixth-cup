/**
 * Какие группы опций показывать в карточке товара и что из них реально продаётся.
 *
 * Модель хранения: `products.visible_addon_groups` / `product_groups.visible_addon_groups`
 * — JSON-массив ключей (`'milk'` + `addon_groups.key`). `NULL` = «не настроено» → все группы.
 *
 * Фильтр здесь — только для презентационных ответов (каталог кассы, configuration, PWA).
 * Валидация заказа (`orders/pricing.ts`) намеренно работает по полной схеме: корзина,
 * собранная секунду назад, должна приниматься, даже если владелец успел снять галку.
 */
import type Database from 'better-sqlite3'
import { ADDON_GROUP_KEYS, normalizeAddonGroupKey, type CatalogTopping } from './addonScheme'

/** Ключ блока схемы молока: молоко живёт отдельно от `addon_groups`, но в UI это такая же «группа». */
export const MILK_GROUP_KEY = 'milk'

/** Все ключи, которые админка может предложить галками. */
export const OPTION_GROUP_KEYS: readonly string[] = [MILK_GROUP_KEY, ...ADDON_GROUP_KEYS]

const canonicalKey = (value: unknown): string | null => {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return null
  if (raw === MILK_GROUP_KEY || raw === 'молоко') return MILK_GROUP_KEY
  // Ключи групп задаёт владелец (`addon_groups`), поэтому принимаем любой готовый slug.
  return normalizeAddonGroupKey(raw)
}

/**
 * Значение из API/тела запроса → список ключей или `null` («все группы»).
 * Неизвестные ключи отбрасываются: мусор в настройке не должен скрывать группы.
 */
export function normalizeVisibleGroups(input: unknown): string[] | null {
  if (input == null) return null
  if (!Array.isArray(input)) return null
  const out: string[] = []
  for (const item of input) {
    const key = canonicalKey(item)
    if (key && !out.includes(key)) out.push(key)
  }
  return out
}

/** JSON из БД → множество ключей; битое/пустое значение трактуем как «не настроено». */
export function parseStoredVisibleGroups(raw: unknown): Set<string> | null {
  if (raw == null) return null
  const text = String(raw).trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as unknown
    const list = normalizeVisibleGroups(parsed)
    return list == null ? null : new Set(list)
  } catch {
    return null
  }
}

/** Обратная операция для записи в БД: `null` = «все группы», иначе JSON-массив. */
export function serializeVisibleGroups(input: unknown): string | null {
  const list = normalizeVisibleGroups(input)
  return list == null ? null : JSON.stringify(list)
}

/**
 * Ключи из справочника `addon_groups`. `null` — справочник недоступен (старая БД,
 * миграция не применена): тогда валидация не блокирует сохранение.
 */
export function knownAddonGroupKeys(db: Database.Database): Set<string> | null {
  try {
    const rows = db.prepare('SELECT key FROM addon_groups').all() as { key: string }[]
    if (!rows.length) return null
    return new Set(rows.map((r) => String(r.key)))
  } catch {
    return null
  }
}

export type VisibleGroupsValidation = { groups: string[] | null; unknown: string[] }

/**
 * Строгая проверка для админских запросов: неизвестные ключи → ошибка (400 на маршруте).
 * Разрешены только `milk` и ключи, реально существующие в `addon_groups`.
 * Синонимы («сироп», «посыпки») приводятся к каноническому ключу справочника.
 */
export function validateVisibleGroups(db: Database.Database, input: unknown): VisibleGroupsValidation {
  if (input == null) return { groups: null, unknown: [] }
  if (!Array.isArray(input)) return { groups: null, unknown: [] }
  const known = knownAddonGroupKeys(db)
  const groups: string[] = []
  const unknown: string[] = []
  for (const item of input) {
    const raw = String(item ?? '').trim()
    if (!raw) continue
    if (raw.toLowerCase() === MILK_GROUP_KEY || raw.toLowerCase() === 'молоко') {
      if (!groups.includes(MILK_GROUP_KEY)) groups.push(MILK_GROUP_KEY)
      continue
    }
    const key = normalizeAddonGroupKey(raw)
    if (known && !known.has(key)) {
      // Ключ из JSON без записи в справочнике не сохраняем: галки = справочник.
      if (!unknown.includes(raw)) unknown.push(raw)
      continue
    }
    if (!groups.includes(key)) groups.push(key)
  }
  return { groups, unknown }
}

/** Входит ли группа в разрешённые. `visible === null` → разрешены все (легаси). */
export function isGroupVisible(visible: Set<string> | null, key: string | null | undefined): boolean {
  if (!visible) return true
  const canonical = canonicalKey(key) ?? 'extra'
  return visible.has(canonical)
}

/**
 * Действующее значение для SKU: своя настройка важнее настройки карточки (как `effectiveSchemeId`).
 * Обе пустые → `null` (все группы).
 */
export function effectiveVisibleGroups(db: Database.Database, productId: number): Set<string> | null {
  try {
    const row = db
      .prepare(
        `SELECT p.visible_addon_groups AS skuGroups, g.visible_addon_groups AS groupGroups
           FROM products p LEFT JOIN product_groups g ON g.id = p.group_id
          WHERE p.id=?`,
      )
      .get(productId) as { skuGroups: string | null; groupGroups: string | null } | undefined
    if (!row) return null
    return parseStoredVisibleGroups(row.skuGroups) ?? parseStoredVisibleGroups(row.groupGroups)
  } catch {
    // Урезанная схема (тесты, старые БД без product_groups): галок нет — «все группы».
    return null
  }
}

/**
 * Значение для строки из выборки каталога: те же колонки уже пришли в SELECT
 * (`p.visible_addon_groups AS visibleAddonGroups`, `g.visible_addon_groups AS groupVisibleAddonGroups`).
 */
export function visibleGroupsFromRow(row: {
  visibleAddonGroups?: string | null
  groupVisibleAddonGroups?: string | null
}): Set<string> | null {
  return parseStoredVisibleGroups(row.visibleAddonGroups) ?? parseStoredVisibleGroups(row.groupVisibleAddonGroups)
}

export type OptionChannel = 'devices' | 'directory'

export type SaleContext = {
  channel: OptionChannel
  /** Разрешённые галками группы; `null` — все. */
  visible: Set<string> | null
  /**
   * `devices`: uuid товара на запрошенной точке. Платная опция без uuid не продаётся
   * (её уже пометил `available:false` билдер схемы, здесь только отбрасываем).
   */
  uuidByProduct?: Map<number, string>
  /**
   * `directory`: товары, которые реально продаются на выбранной точке
   * (`guestMenuConfig.sellableProducts`). `null` — точка неизвестна, ограничиваем только глобальным флагом.
   */
  sellable?: Set<number> | null
}

const priceOf = (t: { priceRub?: number; price?: number }): number =>
  Number(t.priceRub ?? t.price ?? 0) || 0

/**
 * Показывать ли добавку/топпинг.
 *  • группа не отмечена галкой → нет (включая zero-option этой группы);
 *  • zero-option («Без сиропа») в отмеченной группе → да, всегда;
 *  • касса: доверяем `available` из билдера (там уже учтены uuid и флаг товара);
 *  • PWA: платное — только если товар продаётся на точке; бесплатное — по глобальной доступности.
 */
export function isToppingVisible(t: CatalogTopping, ctx: SaleContext): boolean {
  if (!isGroupVisible(ctx.visible, t.groupKey)) return false
  if (t.zeroOption) return true
  if (ctx.channel === 'devices') return t.available !== false
  if (t.notReadyReason === 'unavailable') return false
  const paid = priceOf(t) > 0
  if (!paid) return true
  if (t.productId == null) return true
  return ctx.sellable ? ctx.sellable.has(Number(t.productId)) : true
}

export function filterToppings(list: CatalogTopping[], ctx: SaleContext): CatalogTopping[] {
  return list.filter((t) => isToppingVisible(t, ctx))
}

/**
 * Вариант молока: бесплатный (`isFree`, без чека) не требует uuid и остаётся всегда,
 * платный отдаётся, только если `available` (uuid на точке / продаваемость в PWA).
 * Если группа «Молоко» снята галкой — блок не отдаётся целиком (вызывает код выше).
 */
export function filterMilkOptions<T extends { available: boolean }>(
  list: T[],
  ctx: Pick<SaleContext, 'visible'>,
): T[] {
  if (!isGroupVisible(ctx.visible, MILK_GROUP_KEY)) return []
  return list.filter((o) => o.available)
}
