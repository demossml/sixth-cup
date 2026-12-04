/**
 * Молоко показывается отдельным блоком (`milk` в configuration/каталоге), а не добавками.
 * Если владелец отметил группу, в которую попали те же товары-молоко, из допов их убираем:
 * на кассе позиция не должна появляться дважды.
 *
 * Правило опирается только на данные (товары молочной схемы), без имён групп и хардкода.
 */
export function milkProductIdsOf(options: { productId: number | null }[]): Set<number> {
  const ids = new Set<number>()
  for (const o of options) {
    if (o.productId != null) ids.add(Number(o.productId))
  }
  return ids
}

/** Убрать из опций допов те товары, которые уже есть в блоке молока. */
export function withoutMilkProducts<T extends { productId: number | null }>(list: T[], milkProductIds: Set<number>): T[] {
  if (!milkProductIds.size) return list
  return list.filter((o) => o.productId == null || !milkProductIds.has(Number(o.productId)))
}
