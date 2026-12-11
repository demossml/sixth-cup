/**
 * Телефон гостя: нормализация РФ и маска для кассы/админки.
 *
 * Кассир вводит номер так, как удобно: `9XXXXXXXXX`, `+7 999 123-45-67`, `8 (999) …`.
 * Внутри — всегда 11 цифр, начиная с `7`. Псевдо-номера гостя без телефона имеют вид
 * `guest:<hex>` (`auth/service.ts`) и настоящими телефонами не считаются.
 */

/** Только цифры из ввода. */
const digitsOf = (input: string) => String(input ?? '').replace(/\D+/g, '')

/** `guest:<hex>` — техническое значение для гостя без телефона. */
export function isGuestPhone(phone: string | null | undefined): boolean {
  return String(phone ?? '').startsWith('guest:')
}

/**
 * Нормализует телефон РФ в 11 цифр (`7XXXXXXXXXX`).
 * Возвращает `null`, если номер не похож на российский мобильный/городской.
 */
export function normalizePhoneRu(input: string | null | undefined): string | null {
  const raw = String(input ?? '').trim()
  if (!raw || isGuestPhone(raw)) return null
  let d = digitsOf(raw)
  if (!d) return null
  // Отбрасываем международный префикс 00.
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 10 && d.startsWith('9')) d = `7${d}`
  else if (d.length === 11 && (d.startsWith('8') || d.startsWith('7'))) d = `7${d.slice(1)}`
  else if (d.length === 11 && !d.startsWith('7')) return null
  if (d.length !== 11 || !d.startsWith('7')) return null
  // Код оператора/города: 3 цифры после 7, не начинается с 0 или 1.
  if (/^[01]/.test(d.slice(1, 4))) return null
  return d
}

/** Маска для показа: `+7 ••• ••• 12 34`. */
export function maskPhone(phone: string | null | undefined): string {
  const norm = normalizePhoneRu(phone)
  if (!norm) return ''
  const rest = norm.slice(1)
  return `+7 ••• ••• ${rest.slice(6, 8)} ${rest.slice(8, 10)}`
}

/** Подпись для гостя, созданного по телефону: `+7 ••• ••• 12 34`. */
export function nicknameFromPhone(phone: string): string {
  return maskPhone(phone) || 'Гость'
}

/** Сравнение номеров без учёта формата ввода. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizePhoneRu(a)
  const nb = normalizePhoneRu(b)
  return na != null && nb != null && na === nb
}

/**
 * Последние 4 цифры телефона — ключ поиска на кассе.
 *
 * Берём хвост строки, а не позиции в нормализованном номере: так поиск работает и для
 * легаси-строк в 10 цифр (`9XXXXXXXXX`), и для канонических 11 (`7XXXXXXXXXX`).
 */
export function phoneSuffix(phone: string | null | undefined): string {
  return digitsOf(String(phone ?? '')).slice(-4)
}

/**
 * Подсказка для выбора из списка найденных номеров: код оператора + последние 4 цифры.
 *
 * Все матчи по суффиксу имеют одинаковый хвост, поэтому маска `maskPhone` их не различает.
 * Код оператора/города (первые 3 цифры после 7) — минимальный признак, по которому клиент
 * узнаёт свой номер; полный номер при этом не раскрывается.
 */
export function phoneHint(phone: string | null | undefined): string {
  const norm = normalizePhoneRu(phone)
  const tail = phoneSuffix(phone)
  if (!tail) return ''
  if (!norm) return `+7 ••• ••• ${tail.slice(0, 2)} ${tail.slice(2)}`
  const rest = norm.slice(1)
  return `+7 ${rest.slice(0, 3)} ••• ${rest.slice(6, 8)} ${rest.slice(8, 10)}`
}

/** Касса ищет клиента только по ровно четырём цифрам. */
export function isPhoneSuffix(input: string | null | undefined): boolean {
  return /^\d{4}$/.test(String(input ?? '').trim())
}

/**
 * SQL-выражение «телефон только цифрами».
 *
 * Нужно и индексу (миграция 106), и запросу: `substr(phone,-4)` на строке
 * `+7 (916) 123-45-67` вернул бы `5-67`, а не `4567`. Выражение обязано совпадать
 * с индексом, иначе SQLite его не использует.
 */
export const PHONE_DIGITS_SQL =
  "replace(replace(replace(replace(replace(replace(phone,' ',''),'-',''),'(',''),')',''),'+',''),'.','')"

/** Последние 4 цифры прямо в SQL (то же выражение, что в индексе). */
export const PHONE_SUFFIX_SQL = `substr(${PHONE_DIGITS_SQL}, -4)`
