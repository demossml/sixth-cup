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

export type GroupChoice = { key: string; label: string; active: boolean; kind: 'milk' | 'addon' }

/** Подпись синтетической галки молока: это отдельная схема, а не запись `addon_groups`. */
export const MILK_LABEL = 'Молоко (схема молока)'

/**
 * Список галок = справочник `addon_groups` из API + отдельная галка молока.
 * **Без fallback**: если владелец не завёл групп, выдуманных ключей быть не должно.
 */
export function buildGroupChoices(
  groups: ReadonlyArray<{ key: string; label: string; active?: boolean }> | null | undefined,
  opts: { includeMilk?: boolean; onlyKeys?: ReadonlySet<string> | null } = {},
): GroupChoice[] {
  const choices: GroupChoice[] = []
  if (opts.includeMilk !== false) {
    choices.push({ key: MILK_GROUP, label: MILK_LABEL, active: true, kind: 'milk' })
  }
  const seen = new Set<string>([MILK_GROUP])
  for (const group of groups ?? []) {
    const key = String(group.key ?? '').trim()
    if (!key || seen.has(key)) continue
    // Галка имеет смысл только для группы, которая есть у этого товара (в его схеме добавок)
    // либо уже отмечена — иначе это «группа из справочника», которую владелец не заводил.
    if (opts.onlyKeys && !opts.onlyKeys.has(key)) continue
    seen.add(key)
    choices.push({ key, label: String(group.label ?? key), active: group.active !== false, kind: 'addon' })
  }
  return choices
}

/**
 * Ключи групп, которые реально есть в схеме добавок товара (канон `options` или легаси `items`).
 * Пустое множество — в схеме нет опций, галок по группам быть не должно.
 */
export function collectSchemeGroupKeys(
  scheme: { options?: Array<{ groupKey?: string | null }>; items?: Array<{ groupKey?: string | null }> } | null | undefined,
): Set<string> {
  const rows = scheme?.options?.length ? scheme.options : scheme?.items ?? []
  const keys = new Set<string>()
  for (const row of rows) {
    const key = String(row.groupKey ?? '').trim()
    // Молоко в схемах добавок — легаси-строки, каталог их не отдаёт: галка молока отдельная.
    if (!key || key === MILK_GROUP || key === 'молоко') continue
    keys.add(key)
  }
  return keys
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
