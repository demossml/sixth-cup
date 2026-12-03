/**
 * Галки «какие группы опций показывать на карточке».
 *
 * `null` — «не настроено» → все группы (легаси). Массив — ровно отмеченные ключи.
 * Ключ `milk` — блок схемы молока, остальные — `addon_groups.key`.
 */
export const MILK_GROUP = 'milk'

export type VisibleGroupsState = string[] | null

/** Ответ API: JSON-строка из БД (или массив, если сервер уже распарсил). */
export function parseVisibleGroups(raw: unknown): VisibleGroupsState {
  if (raw == null) return null
  if (Array.isArray(raw)) return raw.map(String)
  const text = String(raw).trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as unknown
    return Array.isArray(parsed) ? parsed.map(String) : null
  } catch {
    return null
  }
}

/** Отмечена ли группа. `null` (не настроено) — отмечены все. */
export function isGroupChecked(state: VisibleGroupsState, key: string): boolean {
  return state == null ? true : state.includes(key)
}

/** Сколько групп отмечено — для подписи «Показаны все группы» / «N из M». */
export function checkedCount(state: VisibleGroupsState, allKeys: string[]): number {
  return state == null ? allKeys.length : allKeys.filter((k) => state.includes(k)).length
}

/**
 * Переключение галки. Возвращает новое состояние или `null`, если отмечены все группы
 * (так хранится легаси-«показываем всё» и новые товары не плодят JSON).
 */
export function toggleGroup(state: VisibleGroupsState, key: string, allKeys: string[]): VisibleGroupsState {
  const current = state == null ? [...allKeys] : [...state]
  const next = current.includes(key) ? current.filter((k) => k !== key) : [...current, key]
  const unique = allKeys.filter((k) => next.includes(k))
  return unique.length === allKeys.length ? null : unique
}
