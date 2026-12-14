/**
 * Серверный расчёт позиции заказа: цена и название добавок берутся из каталога, а не от клиента.
 *
 * Клиент присылает только выбор — `modifierId` (id опции схемы, как в `/api/directory/config`)
 * и `groupKey`. Всё остальное (цена, название, привязка товара для UUID) резолвится здесь.
 *
 * Один резолвер для quote и для создания заказа: иначе корзина обещает одну сумму,
 * а заказ получает другую (это и был дефект B-07 из аудита).
 */
import type Database from 'better-sqlite3'
import { type CatalogTopping } from '../catalog/addonScheme'
import { addonOptionsForProduct } from '../catalog/productAddons'
import { addonCategoryIdsForProduct, categoryOptionRules } from '../catalog/categoryAddons'
import { effectiveVisibleGroups } from '../catalog/visibleAddonGroups'
import { resolveMilkForSku } from '../catalog/milkResolver'
import { getMilkScheme } from '../catalog/milkScheme'
import { choiceForProduct, ensureChoiceSchemeSchema } from '../catalog/choiceScheme'

/** enough of better-sqlite3 for the price lookups; тестовые обёртки не обязаны быть полным Database. */
type Db = Database.Database

export type ModifierInLike = {
  groupKey?: string | null
  modifierId: string | number
  /** Игнорируются: цена и имя всегда серверные. Оставлены в типе для совместимости входа. */
  name?: string | null
  priceRub?: number | null
  productId?: number | null
}

export type ResolvedModifier = {
  groupKey: string
  /** id опции (то, что прислал клиент) — по нему касса и админка сверяют состав. */
  optionId: string
  name: string
  priceRub: number
  /** Товар, который знает касса: нужен для `evotorUuid`. */
  productId: number | null
  zeroOption: boolean
}

export type ResolvedItem = {
  modifiers: ResolvedModifier[]
  /** Цена одной единицы позиции: SKU + платные добавки (молоко, сиропы, топпинги). */
  unitPrice: number
  warnings: string[]
}

export class ModifierError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Обязательный выбор без цены: `{ schemeId, optionId }` — единое имя на API и клиенте. */
export type ChoiceInLike = { schemeId?: number | null; optionId: string | number }

/**
 * Единый вход для резолвера: обязательный выбор и платные добавки в одном списке.
 * Выбор всегда идёт с `groupKey: 'choice'`, поэтому его id не может быть принят за сироп.
 */
export function modifierInputs(item: { modifiers?: ModifierInLike[]; choices?: ChoiceInLike[] }): ModifierInLike[] {
  return [
    ...(item.modifiers ?? []),
    ...(item.choices ?? []).map((c) => ({ modifierId: c.optionId, groupKey: 'choice' as const })),
  ]
}

/**
 * Схема добавок, действующая для SKU: своя схема важнее схемы группы (как в витрине).
 * Таблицы `product_groups` может не быть в старых базах — тогда читаем только схему товара.
 */
function addonSchemeForProduct(db: Db, productId: number): number | null {
  try {
    const row = db
      .prepare(
        `SELECT p.modifier_scheme_id AS skuScheme, pg.modifier_scheme_id AS groupScheme
           FROM products p LEFT JOIN product_groups pg ON pg.id = p.group_id
          WHERE p.id=?`,
      )
      .get(productId) as { skuScheme: number | null; groupScheme: number | null } | undefined
    return row ? row.skuScheme ?? row.groupScheme ?? null : null
  } catch {
    try {
      const row = db.prepare('SELECT modifier_scheme_id AS id FROM products WHERE id=?').get(productId) as
        | { id: number | null }
        | undefined
      return row?.id ?? null
    } catch {
      // Совсем старая схема БД без схем добавок: добавок нет, заказ принимаем как есть.
      return null
    }
  }
}

function milkSchemeForProduct(db: Db, productId: number): number | null {
  try {
    const row = db.prepare('SELECT milk_scheme_id AS id FROM products WHERE id=?').get(productId) as
      | { id: number | null }
      | undefined
    return row?.id ?? null
  } catch {
    // Старая схема БД без схем молока — молока в заказе просто нет.
    return null
  }
}

function choiceSchemeForProduct(db: Db, productId: number): number | null {
  try {
    const row = db.prepare('SELECT choice_scheme_id AS id FROM products WHERE id=?').get(productId) as
      | { id: number | null }
      | undefined
    return row?.id ?? null
  } catch {
    return null
  }
}

/** Все допустимые опции позиции: добавки, молоко (с ценами), обязательный выбор (без цены). */
function allowedOptions(db: Db, productId: number): {
  addons: Map<number, CatalogTopping>
  milk: Map<number, { label: string; priceRub: number; productId: number | null }>
  choices: Map<number, { label: string }>
  /** Лимиты секций допов из групп каталога: `groupKey → { maxSelect, minSelect }`. */
  sections: Map<string, { maxSelect: number; minSelect: number }>
  milkRequired: boolean
} {
  const addons = new Map<number, CatalogTopping>()
  const sections = new Map<string, { maxSelect: number; minSelect: number }>()
  for (const r of categoryOptionRules(db as Database.Database, addonCategoryIdsForProduct(db as Database.Database, productId))) {
    sections.set(String(r.categoryId), { maxSelect: r.maxSelect, minSelect: r.minSelect })
  }
  // Тот же билдер, что у каталога/кассы: групповые опции и легаси-схема в одном списке.
  const schemeId = addonSchemeForProduct(db, productId)
  for (const t of addonOptionsForProduct(db as Database.Database, productId, schemeId, new Map())) {
    addons.set(Number(t.id), t)
  }

  const milk = new Map<number, { label: string; priceRub: number; productId: number | null }>()
  const milkSchemeId = milkSchemeForProduct(db, productId)
  /**
   * Молоко — из единого резолвера в режиме `order`: он не требует uuid (заказ проверяем по данным,
   * а не по готовности точки) и понимает оба пути — схему и молочную группу.
   */
  const resolvedMilk = resolveMilkForSku(db as Database.Database, productId, {
    schemeId: milkSchemeId != null ? Number(milkSchemeId) : null,
    visible: effectiveVisibleGroups(db as Database.Database, productId),
    channel: 'order',
  })
  const milkRequired = Boolean(resolvedMilk.required) && resolvedMilk.options.length > 0
  // Обязательный выбор (корица) — отдельная схема без цен. Его id НЕЛЬЗЯ путать с id добавок:
  // именно эта путаница накручивала 40–50 ₽ за «С корицей» (аудит PWA 15.11.2026).
  const choices = new Map<number, { label: string }>()
  try {
    ensureChoiceSchemeSchema(db as Database.Database)
    const ch = choiceForProduct(db as Database.Database, choiceSchemeForProduct(db, productId))
    for (const o of ch?.options ?? []) choices.set(Number(o.id), { label: o.label })
  } catch {
    /* старая БД без схем выбора — блока просто нет */
  }
  for (const v of resolvedMilk.options) {
    const price = v.isFree ? 0 : productPrice(db, v.productId)
    milk.set(Number(v.id), { label: String(v.label), priceRub: price, productId: v.productId })
  }
  return { addons, milk, choices, sections, milkRequired }
}

function productPrice(db: Db, productId: number | null): number {
  if (productId == null) return 0
  const row = db.prepare('SELECT price FROM products WHERE id=?').get(productId) as { price: number } | undefined
  return Number(row?.price) || 0
}

function singleSelectAddonGroups(db: Db): Set<string> {
  try {
    const rows = db.prepare(
      "SELECT key FROM addon_groups WHERE active=1 AND selection_mode='single'",
    ).all() as { key: string }[]
    return new Set(rows.map((row) => row.key))
  } catch {
    return new Set()
  }
}

/**
 * Резолв добавок позиции.
 * Неизвестная опция (чужая схема, опечатка, подделка) → `ModifierError('modifier_not_allowed')`.
 * Превышение `max_count` → `ModifierError('modifier_limit')`.
 */
export function resolveItemModifiers(
  db: Db,
  skuProductId: number,
  basePrice: number,
  modifiers: ModifierInLike[] = [],
  strict = false,
): ResolvedItem {
  const { addons, milk, choices, sections, milkRequired } = allowedOptions(db, skuProductId)
  const out: ResolvedModifier[] = []
  const warnings: string[] = []
  const counts = new Map<string, number>()
  /** Выбранные опции по секциям групп каталога (для лимита max_select). */
  const sectionPicks = new Map<string, Set<string>>()
  const selectedSingleGroups = new Set<string>()
  const singleGroups = singleSelectAddonGroups(db)
  let unitPrice = Number(basePrice) || 0
  let choiceTaken = false
  let milkTaken = 0

  const pushChoice = (id: string) => {
    const c = choices.get(Number(id))
    if (!c) return false
    if (choiceTaken) return true // второй вариант одной схемы игнорируем, цену он не меняет
    choiceTaken = true
    out.push({
      groupKey: 'choice',
      optionId: id,
      name: c.label,
      priceRub: 0,
      productId: null,
      zeroOption: true,
    })
    return true
  }

  for (const m of modifiers) {
    const id = String(m.modifierId ?? '')
    if (!id) throw new ModifierError('modifier_not_allowed', 'Пустой id добавки')
    const group = String(m.groupKey ?? '')

    if (group === 'milk') {
      const v = milk.get(Number(id))
      if (!v) throw new ModifierError('modifier_not_allowed', `Молоко недоступно для этой позиции: ${id}`)
      milkTaken += 1
      if (strict && milkTaken > 1) throw new ModifierError('milk_limit', 'Можно выбрать только один вариант молока')
      unitPrice += v.priceRub
      out.push({
        groupKey: 'milk',
        optionId: id,
        name: v.label,
        priceRub: v.priceRub,
        productId: v.productId,
        zeroOption: v.priceRub === 0,
      })
      continue
    }

    // Обязательный выбор без цены (корица): цена не меняется, даже если его id совпадает с id сиропа.
    if (group === 'choice') {
      if (!pushChoice(id)) throw new ModifierError('choice_not_allowed', `Вариант выбора недоступен: ${id}`)
      continue
    }

    // Без groupKey id неоднозначен: у старого клиента выбор и сироп могли иметь одинаковый id.
    // При совпадении трактуем как выбор: лучше недобрать в оценке, чем взять 40 ₽ за «С корицей».
    if (!group && choices.has(Number(id))) {
      pushChoice(id)
      continue
    }

    const t = addons.get(Number(id))
    if (!t) {
      // Совместимость: старый клиент шлёт выбор без groupKey — не тарифицируем его как сироп.
      if (pushChoice(id)) continue
      throw new ModifierError('modifier_not_allowed', `Добавка недоступна для этой позиции: ${id}`)
    }

    const seen = (counts.get(id) ?? 0) + 1
    if (seen > Math.max(1, Number(t.maxCount) || 1)) {
      throw new ModifierError('modifier_limit', `«${t.name}» можно добавить не больше ${t.maxCount} раз`)
    }
    const addonGroupKey = String(t.groupKey || group || 'extra')
    // Категорийные секции: «сиропов не больше 2» — лимит на разные опции секции, а не на повтор.
    const section = sections.get(addonGroupKey)
    if (section) {
      const picked = sectionPicks.get(addonGroupKey) ?? new Set<string>()
      if (!picked.has(id) && picked.size >= section.maxSelect) {
        throw new ModifierError('modifier_limit', `В этой группе можно выбрать не больше ${section.maxSelect}`)
      }
      picked.add(id)
      sectionPicks.set(addonGroupKey, picked)
    }
    if (singleGroups.has(addonGroupKey)) {
      if (selectedSingleGroups.has(addonGroupKey)) {
        throw new ModifierError('modifier_limit', `В группе «${addonGroupKey}» можно выбрать только один вариант`)
      }
      selectedSingleGroups.add(addonGroupKey)
    }
    counts.set(id, seen)
    const price = t.zeroOption ? 0 : Number(t.priceRub) || 0
    unitPrice += price
    if (!t.zeroOption && price > 0 && t.productId == null) {
      warnings.push(`modifier_without_product:${t.name}`)
    }
    out.push({
      groupKey: addonGroupKey,
      optionId: id,
      name: String(t.name),
      priceRub: price,
      productId: t.productId ?? null,
      zeroOption: !!t.zeroOption,
    })
  }

  if (strict && milkRequired && milkTaken === 0) {
    throw new ModifierError('milk_required', 'Выберите молоко для этой позиции')
  }
  if (strict && choices.size > 0 && !choiceTaken) {
    throw new ModifierError('choice_required', 'Выберите обязательный вариант')
  }
  // Минимум по секции: старым клиентам оставляем warning, новому контракту — отказ.
  for (const [key, rule] of sections) {
    if (rule.minSelect <= 0) continue
    const picked = sectionPicks.get(key)?.size ?? 0
    if (picked < rule.minSelect) {
      if (strict) throw new ModifierError('group_min_not_met', `В группе «${key}» нужно выбрать минимум ${rule.minSelect}`)
      warnings.push(`group_min_not_met:${key}`)
    }
  }

  return { modifiers: out, unitPrice, warnings }
}

/** id модификатора справочника по опции схемы — для обратной совместимости со старыми экранами. */
export function modifierIdForOption(db: Db, productId: number, optionId: string): number | null {
  const schemeId = addonSchemeForProduct(db, productId)
  if (schemeId == null) return null
  try {
    const row = db
      .prepare('SELECT modifier_id AS id FROM modifier_scheme_options WHERE scheme_id=? AND id=?')
      .get(schemeId, Number(optionId)) as { id: number | null } | undefined
    if (row?.id != null) return Number(row.id)
    const legacy = db
      .prepare('SELECT modifier_id AS id FROM modifier_scheme_items WHERE scheme_id=? AND id=?')
      .get(schemeId, Number(optionId)) as { id: number | null } | undefined
    return legacy?.id != null ? Number(legacy.id) : null
  } catch {
    return null
  }
}
