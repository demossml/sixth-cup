/**
 * Реквизиты продавца в клиентском приложении (ст. 10 ЗоЗПП).
 *
 * Данные приходят с сервера (`GET /api/public/legal`), где их вводит владелец в админке.
 * Здесь только отображение: ничего не считаем и не досочиняем.
 */

export type SellerRequisites = {
  name: string | null
  legalName: string | null
  inn: string | null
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

export type LegalPayload = {
  ok: boolean
  seller: SellerRequisites | null
  /** Готовый текст с сервера (несколько строк) — резерв, если структуры нет. */
  text: string
  source: 'organization' | 'text' | 'fallback'
}

export type RequisiteRow = { label: string; value: string; href?: string }

/** «ОГРН» для 13 цифр, «ОГРНИП» для 15 — как в документах. */
export function ogrnLabel(ogrn: string | null | undefined): string {
  const digits = String(ogrn ?? '').replace(/\D/g, '')
  return digits.length === 15 ? 'ОГРНИП' : 'ОГРН'
}

/** Строки для списка реквизитов: только заполненные поля, в порядке, привычном для документов. */
export function requisiteRows(seller: SellerRequisites | null | undefined): RequisiteRow[] {
  if (!seller) return []
  const rows: RequisiteRow[] = []
  const who = seller.legalName ?? seller.name
  if (who) rows.push({ label: 'Продавец', value: who })
  if (seller.inn) rows.push({ label: 'ИНН', value: seller.inn })
  if (seller.kpp) rows.push({ label: 'КПП', value: seller.kpp })
  if (seller.ogrn) rows.push({ label: ogrnLabel(seller.ogrn), value: seller.ogrn })
  if (seller.legalAddress) rows.push({ label: 'Адрес', value: seller.legalAddress })
  if (seller.phone) rows.push({ label: 'Телефон', value: seller.phone, href: `tel:${seller.phone.replace(/[^\d+]/g, '')}` })
  if (seller.email) rows.push({ label: 'E-mail', value: seller.email, href: `mailto:${seller.email}` })
  if (seller.website) {
    const url = /^https?:\/\//i.test(seller.website) ? seller.website : `https://${seller.website}`
    rows.push({ label: 'Сайт', value: seller.website, href: url })
  }
  if (seller.taxRegimeLabel) rows.push({ label: 'СНО', value: seller.taxRegimeLabel })
  if (seller.bankDetails) rows.push({ label: 'Банк', value: seller.bankDetails })
  return rows
}

/** Есть ли что показывать как реквизиты (ИНН — минимум по закону). */
export function hasRequisites(seller: SellerRequisites | null | undefined): boolean {
  return !!seller && !!String(seller.inn ?? '').trim()
}
