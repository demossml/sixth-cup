/**
 * Сводка «техкарта / фудкост / маржа» для списка товаров каталога (P05).
 *
 * Только чтение: берём то, что уже посчитал сервер (`GET /api/admin/cost/tech-cards`),
 * ничего не пересчитываем на клиенте и ничего не записываем.
 *
 * Правила отображения:
 *  • карты нет → «—» (это нормально: не всё меню ведётся через техкарты);
 *  • карта-черновик без опубликованной версии → «черновик»: нормы ещё не проецировались;
 *  • опубликованная карта без цены закупки → «нет цены»: фудкост посчитать нечем;
 *  • иначе → «фудкост X % · маржа Y ₽» из полей сервера.
 */

/** Поля карточки, которые приходят из `/cost/tech-cards` (нужные нам). */
export type TechCardLike = {
  id: number
  name: string
  kind?: string | null
  status?: string | null
  productId: number | null
  foodCostPct?: number | null
  marginRub?: number | null
  costPerUnitRub?: number | null
  retailRub?: number | null
  version?: { id: number; validFrom: string } | null
}

export type TechCardBadge = {
  /** Короткий текст для колонки. */
  label: string
  /** Подсказка с полным контекстом (наведение). */
  title: string
  tone: 'neutral' | 'ok' | 'warn'
  /** Статус для подсветки списка. */
  status: 'ok' | 'missing' | 'draft' | 'no_price' | 'conflict'
  /** Карта опубликована и есть расчёт — можно показывать как «есть карта». */
  hasCard: boolean
}

const dash = (): TechCardBadge => ({
  label: '—',
  title: 'Техкарты нет — продажи этой позиции не списывают склад',
  tone: 'neutral',
  hasCard: false,
  status: 'missing',
})

/** Формат процента без лишних нулей: 24.3 → «24,3 %», 25 → «25 %». */
export function formatPct(v: number): string {
  const n = Math.round(v * 10) / 10
  return `${n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}\u00A0%`
}

/** Формат рублей: 137.4 → «137 ₽» (в списке нужна краткость). */
export function formatRub(v: number): string {
  return `${Math.round(v).toLocaleString('ru-RU')}\u00A0₽`
}

/** Одна карточка → бейдж. Значения берём с сервера, не пересчитываем. */
export function techCardBadge(card: TechCardLike | null | undefined): TechCardBadge {
  if (!card) return dash()
  if (card.status === 'draft') {
    return {
      label: 'черновик',
      title: `«${card.name}» — черновик техкарты: нормы появятся на складе после публикации`,
      tone: 'warn',
      hasCard: true,
      status: 'draft',
    }
  }
  const published = !!card.version
  if (!published) {
    return {
      label: 'черновик',
      title: `«${card.name}» — черновик техкарты: нормы появятся на складе после публикации`,
      tone: 'warn',
      hasCard: true,
      status: 'draft',
    }
  }
  const fc = card.foodCostPct
  if (fc == null || !Number.isFinite(fc)) {
    return {
      label: 'нет цены',
      title: `«${card.name}» — карта опубликована, но нет закупочной цены: фудкост не считается`,
      tone: 'warn',
      hasCard: true,
      status: 'no_price',
    }
  }
  const margin = card.marginRub
  const parts = [`фудкост ${formatPct(fc)}`]
  if (margin != null && Number.isFinite(margin)) parts.push(`маржа ${formatRub(margin)}`)
  return {
    label: parts.join(' · '),
    title: `«${card.name}»: себестоимость ${card.costPerUnitRub != null ? formatRub(card.costPerUnitRub) : '—'}, цена ${card.retailRub != null ? formatRub(card.retailRub) : '—'}`,
    tone: fc <= 30 ? 'ok' : 'warn',
    hasCard: true,
    status: 'ok',
  }
}

/**
 * Карты → карта «товар → карта». Позиция меню должна иметь одну карту; если их несколько
 * (например, блюдо и заготовка на том же товаре), приоритет: опубликованная, затем более поздняя.
 */
export function techCardsByProduct(cards: TechCardLike[] | null | undefined): Map<number, TechCardLike> {
  const out = new Map<number, TechCardLike>()
  for (const c of cards ?? []) {
    if (c.productId == null) continue
    const prev = out.get(c.productId)
    if (!prev) {
      out.set(c.productId, c)
      continue
    }
    const prevPublished = !!prev.version
    const nextPublished = !!c.version
    if (nextPublished && !prevPublished) out.set(c.productId, c)
  }
  return out
}

/** Товары, у которых больше одной активной техкарты. */
export function techCardConflictProducts(cards: TechCardLike[] | null | undefined): Set<number> {
  const counts = new Map<number, number>()
  for (const c of cards ?? []) {
    if (c.productId == null) continue
    const active = c.status === 'active' || (!c.status && !!c.version)
    if (!active) continue
    counts.set(c.productId, (counts.get(c.productId) ?? 0) + 1)
  }
  const out = new Set<number>()
  for (const [id, n] of counts) if (n > 1) out.add(id)
  return out
}
