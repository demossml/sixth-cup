/**
 * Реквизиты продавца для клиентского приложения (закон: ст. 10 ЗоЗПП).
 *
 * Источник — справочник юрлиц (`organizations`), который уже используется кассой (ИНН, СНО, НДС).
 * Здесь только чтение и сборка человекочитаемого текста: вводится всё в админке
 * (Система → Юрлица), в приложении показывается как есть.
 *
 * Если юрлицо ещё не заполнено — отдаём свободный текст `app_settings.seller_info`
 * (старый механизм) и только если его нет — понятную заглушку. Старые сборки PWA читают
 * `/api/public/content.seller_info`, поэтому там текст тоже собирается из реквизитов.
 */

export const TAX_REGIME_LABEL: Record<string, string> = {
  usn_income: 'УСН, доходы',
  usn_income_expense: 'УСН, доходы минус расходы',
  osn: 'Общая система налогообложения',
  patent: 'Патентная система налогообложения',
}

export type SellerRequisites = {
  /** Короткое название («ИП Иванов И. И.») — для заголовка. */
  name: string | null
  /** Полное наименование — как в ЕГРИП/ЕГРЮЛ. */
  legalName: string | null
  inn: string | null
  /** ОГРН (13) или ОГРНИП (15). */
  ogrn: string | null
  kpp: string | null
  legalAddress: string | null
  phone: string | null
  email: string | null
  website: string | null
  bankDetails: string | null
  taxRegime: string | null
  taxRegimeLabel: string | null
  vatRate: number | null
}

export type SellerPayload = {
  /** Структурированные реквизиты; null — юрлицо не заведено. */
  seller: SellerRequisites | null
  /** Готовый текст для отображения (несколько строк). */
  text: string
  /** Откуда взяты данные: справочник / свободный текст / заглушка. */
  source: 'organization' | 'text' | 'fallback'
}

const FALLBACK_TEXT = 'Реквизиты продавца уточняйте в кофейне 6.7 Coffee или у администратора сети.'

type OrgRow = {
  name?: unknown
  legalName?: unknown
  inn?: unknown
  ogrn?: unknown
  kpp?: unknown
  legalAddress?: unknown
  phone?: unknown
  email?: unknown
  website?: unknown
  bankDetails?: unknown
  taxRegime?: unknown
  vatRate?: unknown
}

const str = (v: unknown): string | null => {
  const s = String(v ?? '').trim()
  return s || null
}

/** Строка из БД → реквизиты. Возвращает null, если юрлицо не заполнено (нет ИНН). */
export function sellerFromRow(row: OrgRow | null | undefined): SellerRequisites | null {
  if (!row) return null
  const inn = str(row.inn)
  if (!inn) return null
  const taxRegime = str(row.taxRegime)
  return {
    name: str(row.name),
    legalName: str(row.legalName),
    inn,
    ogrn: str(row.ogrn),
    kpp: str(row.kpp),
    legalAddress: str(row.legalAddress),
    phone: str(row.phone),
    email: str(row.email),
    website: str(row.website),
    bankDetails: str(row.bankDetails),
    taxRegime,
    taxRegimeLabel: taxRegime ? TAX_REGIME_LABEL[taxRegime] ?? taxRegime : null,
    vatRate: row.vatRate == null ? null : Number(row.vatRate),
  }
}

/**
 * Текст реквизитов: «ИП Иванов И. И. · ИНН 123456789012 · ОГРНИП 123456789012345»,
 * затем адрес и контакты отдельными строками. Пустые поля не выводятся.
 */
export function sellerText(s: SellerRequisites | null): string {
  if (!s) return ''
  const head: string[] = []
  const who = s.legalName ?? s.name
  if (who) head.push(who)
  const ids: string[] = []
  if (s.inn) ids.push(`ИНН ${s.inn}`)
  if (s.kpp) ids.push(`КПП ${s.kpp}`)
  if (s.ogrn) ids.push(`ОГРН${s.ogrn.replace(/\D/g, '').length === 15 ? 'ИП' : ''} ${s.ogrn}`)
  const first = [head.join(', '), ids.join(' · ')].filter(Boolean).join(' · ')
  const lines: string[] = []
  if (first) lines.push(first)
  if (s.legalAddress) lines.push(`Адрес: ${s.legalAddress}`)
  const contacts = [s.phone ? `тел. ${s.phone}` : null, s.email].filter(Boolean).join(' · ')
  if (contacts) lines.push(contacts)
  if (s.website) lines.push(s.website)
  if (s.bankDetails) lines.push(s.bankDetails)
  if (s.taxRegimeLabel) lines.push(`СНО: ${s.taxRegimeLabel}`)
  return lines.join('\n')
}

/** Итоговый ответ для PWA: структура + текст + источник. */
export function buildSellerPayload(
  row: OrgRow | null | undefined,
  freeText: string | null | undefined,
): SellerPayload {
  const seller = sellerFromRow(row)
  if (seller) return { seller, text: sellerText(seller), source: 'organization' }
  const text = String(freeText ?? '').trim()
  if (text) return { seller: null, text, source: 'text' }
  return { seller: null, text: FALLBACK_TEXT, source: 'fallback' }
}

export const sellerFallbackText = FALLBACK_TEXT
