/**
 * Конфигурация товара для карточки меню: запрос к `/api/directory/config/:id`,
 * расчёт цены выбранной комбинации и сборка строки корзины.
 *
 * Всё, что здесь есть, приходит из админки: объёмы (схема объёмов или SKU-группа),
 * молоко (схема молока), обязательный выбор без цены и добавки (схема добавок).
 */
import type { CartChoice, CartModifier, CartLine } from './preorderApi'

/** Тот же базовый URL, что у остальных запросов PWA (см. `preorderApi`). */
const base = () => (import.meta as { env?: { VITE_API_BASE?: string } }).env?.VITE_API_BASE || ''

export type VolumeOption = {
  id: string
  label: string
  sizeValue: number | null
  sizeUnit: string | null
  priceRub: number
  available: boolean
  isDefault: boolean
  skuProductId: number | null
  calories?: number | null
  proteinG?: number | null
  fatG?: number | null
  carbsG?: number | null
  caffeineMg?: number | null
}

export type MilkOption = { id: number; label: string; priceRub: number; isDefault: boolean; available: boolean }

export type AddonOption = {
  id: number
  name: string
  priceRub: number
  maxCount: number
  required: boolean
  isDefault: boolean
  available: boolean
  /** «Без сиропа» — вариант «ничего не добавлять»: в цене и составе не участвует. */
  zeroOption?: boolean
  /** Фото топпинга для сетки. */
  imageUrl?: string | null
}

export type AddonGroup = {
  key: string
  label: string
  required: boolean
  selectionMode?: 'single' | 'multiple'
  sortOrder?: number
  iconKey?: string
  options: AddonOption[]
}

export type ChoiceOption = { id: number; label: string; isDefault: boolean }

export type ProductConfig = {
  ok: true
  productId: number
  name: string
  description: string | null
  imageUrl: string | null
  mediaType?: 'image' | 'video'
  videoUrl?: string | null
  posterUrl?: string | null
  priceRub: number
  available: boolean
  calories: number | null
  proteinG: number | null
  fatG: number | null
  carbsG: number | null
  caffeineMg?: number | null
  isDecaf?: boolean
  prepMinutes?: number | null
  /** id товаров «вместе вкуснее» для этой позиции. */
  upsellProductIds?: number[]
  /** Активные офферы Кофепасса. */
  coffeePass?: Array<{ id: number; title: string; subtitle: string | null; price: number; drinksCount: number; productId: number | null }>
  volumes: VolumeOption[]
  milk: { required: boolean; options: MilkOption[] } | null
  /** Обязательный выбор без цены (корица). `schemeId` приходит с сервера для канонического `choices`. */
  choice: { schemeId?: number | null; title: string; options: ChoiceOption[] } | null
  addons: AddonGroup[] | null
}

export type Selection = {
  volumeId: string
  /** `null` — молоко не выбрано (схемы нет). */
  milkId: number | null
  choiceId: number | null
  /** id добавки → количество. */
  addons: Record<number, number>
}

const CHOICE_ADDON_TERMS = ['кориц', 'сахар']

/** Не показывать платную добавку, если тот же выбор уже задан отдельной схемой. */
export function isChoiceAddon(cfg: ProductConfig, name: string): boolean {
  const normalizedName = name.toLocaleLowerCase('ru-RU')
  return CHOICE_ADDON_TERMS.some(
    (term) =>
      normalizedName.includes(term) &&
      !!cfg.choice?.options.some((option) => option.label.toLocaleLowerCase('ru-RU').includes(term)),
  )
}

export function displayVolumeLabel(
  volume: Pick<VolumeOption, 'label' | 'sizeValue' | 'sizeUnit'> | null | undefined,
): string {
  if (!volume) return ''
  const value = volume.sizeValue
  const unit = volume.sizeUnit?.toLocaleLowerCase('ru-RU')
  if (value != null && value > 0 && unit) {
    const large = value >= 1000
    const amount = large ? (value / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : String(value)
    const suffix =
      unit === 'ml' ? (large ? 'л' : 'мл') :
      unit === 'g' ? (large ? 'кг' : 'г') :
      unit
    return `${amount} ${suffix}`
  }
  return volume.label.trim()
}

const defaultOf = <T extends { isDefault?: boolean }>(list: T[]): T | null =>
  list.find((x) => x.isDefault) ?? list[0] ?? null

/** Стартовый выбор: первый объём, дефолтное молоко, дефолтный вариант корицы. */
export function initialSelection(cfg: ProductConfig): Selection {
  const volume = defaultOf(cfg.volumes.filter((v) => v.available)) ?? defaultOf(cfg.volumes)
  const milk = cfg.milk ? defaultOf(cfg.milk.options.filter((o) => o.available)) ?? defaultOf(cfg.milk.options) : null
  const choice = cfg.choice
    ? cfg.choice.options.find((o) => o.isDefault) ??
      cfg.choice.options.find((o) => /^без(?:\s|$)/i.test(o.label.trim()) || /^обычн/i.test(o.label)) ??
      null
    : null
  const addons: Record<number, number> = {}
  for (const group of cfg.addons ?? []) {
    const defaults = group.options.filter(
      (o) => o.isDefault && o.available && !o.zeroOption && !isChoiceAddon(cfg, o.name),
    )
    const chosen = group.selectionMode === 'single' ? defaults.slice(0, 1) : defaults
    for (const option of chosen) addons[option.id] = 1
  }
  return {
    volumeId: volume?.id ?? 'base',
    milkId: milk?.id ?? null,
    choiceId: choice?.id ?? null,
    addons,
  }
}

export type SelectionCheck = { ok: boolean; reason?: string }

/**
 * Можно ли положить позицию в заказ: выбран доступный объём и, если схема обязательна,
 * доступное молоко. Добавки необязательны всегда.
 */
export function validateSelection(cfg: ProductConfig, sel: Selection): SelectionCheck {
  if (!cfg.available) return { ok: false, reason: 'Позиция недоступна' }
  const volume = cfg.volumes.find((v) => v.id === sel.volumeId)
  if (!volume) return { ok: false, reason: 'Выберите объём' }
  if (!volume.available) return { ok: false, reason: 'Этого объёма нет в наличии' }
  if (cfg.milk?.required) {
    const milk = cfg.milk.options.find((o) => o.id === sel.milkId)
    if (!milk) return { ok: false, reason: 'Выберите молоко' }
    if (!milk.available) return { ok: false, reason: 'Это молоко закончилось' }
  }
  for (const group of cfg.addons ?? []) {
    const options = group.options.filter((option) => !isChoiceAddon(cfg, option.name))
    if (!options.length) continue
    const selected = options.filter((o) => (sel.addons[o.id] ?? 0) > 0)
    if (group.selectionMode === 'single' && selected.length > 1) {
      return { ok: false, reason: `Выберите один вариант: ${group.label}` }
    }
    if (group.required && !selected.length && !options.some((o) => o.zeroOption && o.available)) {
      return { ok: false, reason: `Выберите вариант: ${group.label}` }
    }
  }
  return { ok: true }
}

export function selectedVolume(cfg: ProductConfig, sel: Selection): VolumeOption | null {
  return cfg.volumes.find((v) => v.id === sel.volumeId) ?? null
}

export function selectedMilk(cfg: ProductConfig, sel: Selection): MilkOption | null {
  return cfg.milk?.options.find((o) => o.id === sel.milkId) ?? null
}

/** Итоговая оценка позиции: объём + молоко + добавки. Касса считает финально. */
export function selectionPrice(cfg: ProductConfig, sel: Selection): number {
  const volume = selectedVolume(cfg, sel)
  const milk = selectedMilk(cfg, sel)
  let sum = volume?.priceRub ?? cfg.priceRub
  if (milk) sum += milk.priceRub
  for (const [id, qty] of Object.entries(sel.addons)) {
    const option = findAddon(cfg, Number(id))
    if (option && !option.zeroOption && !isChoiceAddon(cfg, option.name) && qty > 0) {
      sum += option.priceRub * qty
    }
  }
  return sum
}

function findAddon(cfg: ProductConfig, id: number): AddonOption | null {
  for (const g of cfg.addons ?? []) {
    const found = g.options.find((o) => o.id === id)
    if (found) return found
  }
  return null
}

/** Увеличить/уменьшить добавку: 0…maxCount, не больше доступного. */
/** Сбросить все добавки группы (выбор «Без …»). */
export function clearAddonGroup(cfg: ProductConfig, sel: Selection, groupKey: string): Selection {
  const group = (cfg.addons ?? []).find((g) => g.key === groupKey)
  if (!group) return sel
  const addons = { ...sel.addons }
  for (const o of group.options) delete addons[o.id]
  return { ...sel, addons }
}

export function bumpAddon(cfg: ProductConfig, sel: Selection, id: number, delta: number): Selection {
  const option = findAddon(cfg, id)
  if (!option || !option.available || option.zeroOption || isChoiceAddon(cfg, option.name)) return sel
  const next = Math.max(0, Math.min(option.maxCount, (sel.addons[id] ?? 0) + delta))
  const addons = { ...sel.addons }
  if (next === 0) delete addons[id]
  else addons[id] = next
  return { ...sel, addons }
}

/** Выбрать вариант группы: single переключает один вариант, multiple добавляет количество. */
export function chooseAddonOption(cfg: ProductConfig, sel: Selection, groupKey: string, id: number): Selection {
  const group = (cfg.addons ?? []).find((g) => g.key === groupKey)
  const option = group?.options.find((o) => o.id === id)
  if (!group || !option || !option.available || isChoiceAddon(cfg, option.name)) return sel
  if (option.zeroOption) return clearAddonGroup(cfg, sel, groupKey)

  if (group.selectionMode === 'single') {
    const alreadySelected = (sel.addons[id] ?? 0) > 0
    const addons = { ...sel.addons }
    for (const item of group.options) delete addons[item.id]
    if (!alreadySelected) addons[id] = 1
    else if (group.required) addons[id] = 1
    return { ...sel, addons }
  }
  return bumpAddon(cfg, sel, id, 1)
}

/** У выбранной single-группы снимаем опцию только если группа необязательная. */
export function toggleAddonOption(cfg: ProductConfig, sel: Selection, groupKey: string, id: number): Selection {
  const group = (cfg.addons ?? []).find((g) => g.key === groupKey)
  if (!group || group.selectionMode !== 'single') return chooseAddonOption(cfg, sel, groupKey, id)
  const option = group.options.find((o) => o.id === id)
  if (!option || !option.available || isChoiceAddon(cfg, option.name)) return sel
  if ((sel.addons[id] ?? 0) > 0 && !group.required) return clearAddonGroup(cfg, sel, groupKey)
  return chooseAddonOption(cfg, sel, groupKey, id)
}

/** Подпись состава «300 мл · Кокосовое · Корица · Ваниль» — как в корзине эталона. */
export function selectionText(cfg: ProductConfig, sel: Selection): string {
  const parts: string[] = []
  const volume = selectedVolume(cfg, sel)
  const volumeLabel = displayVolumeLabel(volume)
  if (volumeLabel) parts.push(volumeLabel)
  const milk = selectedMilk(cfg, sel)
  if (milk && (cfg.milk?.options.length ?? 0) > 1) parts.push(milk.label)
  const choice = cfg.choice?.options.find((o) => o.id === sel.choiceId)
  if (choice && !/^без(?:\s|$)/i.test(choice.label.trim()) && !/^обычн/i.test(choice.label)) {
    parts.push(choice.label)
  }
  for (const g of cfg.addons ?? []) {
    for (const o of g.options) {
      if (o.zeroOption || isChoiceAddon(cfg, o.name)) continue
      const qty = sel.addons[o.id] ?? 0
      if (qty > 0) parts.push(qty > 1 ? `${o.name} ×${qty}` : o.name)
    }
  }
  return parts.join(' · ')
}

/** Модификаторы для заказа: только молоко и платные добавки. Выбор — в `selectionChoices`. */
export function selectionModifiers(cfg: ProductConfig, sel: Selection): CartModifier[] {
  const out: CartModifier[] = []
  const milk = selectedMilk(cfg, sel)
  if (milk && milk.priceRub > 0) {
    out.push({ groupKey: 'milk', modifierId: String(milk.id), name: milk.label, price: milk.priceRub })
  }
  // ВАЖНО: обязательный выбор НЕ едет в modifiers — его id совпадает с id сиропов и его тарифицировало.
  for (const [id, qty] of Object.entries(sel.addons)) {
    const option = findAddon(cfg, Number(id))
    if (!option || option.zeroOption || isChoiceAddon(cfg, option.name) || qty <= 0) continue
    for (let i = 0; i < qty; i += 1) {
      out.push({ groupKey: 'addon', modifierId: String(option.id), name: option.name, price: option.priceRub })
    }
  }
  return out
}

/** Обязательный выбор отдельным полем: `{ schemeId, optionId }`, цена всегда 0. */
export function selectionChoices(cfg: ProductConfig, sel: Selection): CartChoice[] {
  const choice = cfg.choice?.options.find((o) => o.id === sel.choiceId)
  if (!choice) return []
  return [{ schemeId: cfg.choice?.schemeId ?? null, optionId: String(choice.id) }]
}

/** Ключ строки: одинаковый товар с разной конфигурацией не схлопывается. */
export function selectionKey(cfg: ProductConfig, sel: Selection): string {
  const addons = Object.entries(sel.addons)
    .filter(([id, qty]) => {
      const option = findAddon(cfg, Number(id))
      return qty > 0 && !!option && !isChoiceAddon(cfg, option.name)
    })
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([id, qty]) => `${id}x${qty}`)
    .join(',')
  return [cfg.productId, sel.volumeId, sel.milkId ?? '-', sel.choiceId ?? '-', addons].join('|')
}

/** Заголовок строки: объём добавляется только если его нет в названии (иначе «Капучино 250 мл 250 мл»). */
export function lineTitle(name: string, volumeLabel?: string | null): string {
  const base = String(name ?? '').trim()
  const label = String(volumeLabel ?? '').trim()
  if (!label) return base
  if (!base) return label
  return base.toLowerCase().includes(label.toLowerCase()) ? base : `${base} ${label}`
}

/** Строка корзины из карточки товара. */
export function toCartLine(cfg: ProductConfig, sel: Selection, quantity = 1, productName = cfg.name): CartLine {
  const volume = selectedVolume(cfg, sel)
  const label = displayVolumeLabel(volume)
  return {
    key: selectionKey(cfg, sel),
    productId: String(cfg.productId),
    name: lineTitle(productName, label),
    quantity,
    volumeId: volume?.skuProductId != null ? String(volume.skuProductId) : undefined,
    volumeLabel: label || undefined,
    unitPriceEstimate: selectionPrice(cfg, sel),
    modifiers: selectionModifiers(cfg, sel),
    choices: selectionChoices(cfg, sel),
    configText: selectionText(cfg, sel),
  }
}

export type ConfigResult = ProductConfig | { ok: false; error: string }

export async function fetchProductConfig(productId: number | string): Promise<ConfigResult> {
  try {
    // Точка в запросе: с ней сервер отдаёт только продаваемые размеры (как на кассе),
    // иначе карточка предлагала снятые с продажи 200/250 мл.
    let storeId: number | null = null
    try {
      const raw = Number(localStorage.getItem('sc_store_id'))
      storeId = Number.isInteger(raw) && raw > 0 ? raw : null
    } catch { storeId = null }
    const q = storeId ? `?storeId=${encodeURIComponent(String(storeId))}` : ''
    const res = await fetch(`${base()}/api/directory/config/${encodeURIComponent(String(productId))}${q}`)
    const data = (await res.json()) as ConfigResult
    if (res.ok && data && (data as ProductConfig).ok) return data as ProductConfig
    return { ok: false, error: String((data as { message?: string })?.message || 'Товар не найден') }
  } catch {
    return { ok: false, error: 'Нет соединения' }
  }
}

// —— Quote корзины: сумма, скидка по бонусу и подписанный расчёт ——

export type BenefitKind = 'gift' | 'voucher' | 'cashback'

export type BenefitChoice = { kind: BenefitKind; voucherId?: number | null } | null

export type QuoteAvailable = {
  gift: boolean
  cashbackRub: number
  vouchers: { id: number; title: string; kind: 'p' | 'f'; value: number; expiresDay: number }[]
}

export type QuoteResponse = {
  ok: true
  subtotal: number
  discount: number
  total: number
  benefit: { kind: BenefitKind; title: string; amountRub: number; voucherId?: number | null } | null
  autoBenefit?: { kind: 'offer' | 'pass'; title: string; amountRub: number; ref: string } | null
  available: QuoteAvailable
  quoteToken: string
  expiresAt: string
}

export type QuoteResult = QuoteResponse | { ok: false; error: string; message?: string }

/** Серверный расчёт корзины. `error` — человеческий текст или код (`benefit_stale` и т.п.). */
export async function fetchQuote(
  storeId: number,
  items: Array<{
    productId: string
    quantity: number
    volumeId?: string | null
    modifiers?: { modifierId: string }[]
    choices?: CartChoice[]
  }>,
  benefit: BenefitChoice,
): Promise<QuoteResult> {
  try {
    const res = await fetch(`${base()}/api/orders/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenOf()}` },
      body: JSON.stringify({ storeId, items, benefit }),
    })
    const data = (await res.json()) as QuoteResult
    if (res.ok && (data as QuoteResponse).ok) return data as QuoteResponse
    return { ok: false, error: String((data as { error?: string }).error || 'quote_failed'), message: (data as { message?: string }).message }
  } catch {
    return { ok: false, error: 'offline', message: 'Нет соединения' }
  }
}

const tokenOf = () => {
  try { return localStorage.getItem('sc-jwt') || '' } catch { return '' }
}

/** Человеческий текст бонуса для строки корзины/заказа. */
export function benefitLabel(b: { kind: BenefitKind | 'offer' | 'pass'; title: string; amountRub: number } | null): string {
  if (!b) return 'Без бонуса'
  if (b.kind === 'gift') return b.title || 'Подарок'
  if (b.kind === 'cashback') return `Кэшбэк −${b.amountRub} ₽`
  return `${b.title} −${b.amountRub} ₽`
}

/**
 * Восстановить выбор на карточке из строки корзины (кнопка «Изменить»).
 * Если чего-то уже нет в схеме (молоко убрали, объём кончился) — позиция открывается
 * с дефолтами, а не падает: гость увидит актуальные варианты.
 */
export function restoreSelection(cfg: ProductConfig, line: CartLine): Selection | null {
  if (!line) return null
  const base = initialSelection(cfg)
  const volume =
    (line.volumeId ? cfg.volumes.find((v) => v.skuProductId != null && String(v.skuProductId) === String(line.volumeId)) : null) ??
    cfg.volumes.find((v) => v.available) ??
    null
  const mods = line.modifiers ?? []
  const milkId = mods.find((m) => m.groupKey === 'milk')?.modifierId
  // Новые строки: выбор в `choices`; старые корзины в localStorage — в modifiers с groupKey 'choice'.
  const choiceId = line.choices?.[0]?.optionId ?? mods.find((m) => m.groupKey === 'choice')?.modifierId
  const addons: Record<number, number> = {}
  for (const m of mods) {
    if (m.groupKey !== 'addon') continue
    const id = Number(m.modifierId)
    if (!Number.isFinite(id)) continue
    const option = findAddon(cfg, id)
    if (!option || isChoiceAddon(cfg, option.name)) continue
    addons[id] = (addons[id] ?? 0) + 1
  }
  const milk = milkId != null ? cfg.milk?.options.find((o) => String(o.id) === String(milkId)) : null
  const choice = choiceId != null ? cfg.choice?.options.find((o) => String(o.id) === String(choiceId)) : null
  return {
    volumeId: volume?.id ?? base.volumeId,
    milkId: milk ? milk.id : base.milkId,
    choiceId: choice ? choice.id : base.choiceId,
    addons,
  }
}
