import { Hono } from 'hono'
import { db } from '../../db'
import { config, evotorConfig } from '../../config'
import { buildSellerPayload, sellerFallbackText } from './seller'

function setting(key: string, fallback: string): string {
  try {
    const row = db.prepare('SELECT value FROM app_settings WHERE key=?').get(key) as { value?: string } | undefined
    if (row?.value && String(row.value).trim()) return String(row.value)
  } catch { /* */ }
  return fallback
}

// L-14′: порог берётся из config.cupsForFree, а не «шестой» хардкодом.
const loyaltyFallback = () =>
  `Подходящие напитки копят стаканы: ${config.cupsForFree} оплаченных — следующий бесплатно (по правилам программы). Начисления делает сервер после покупки на кассе. Карта выдаётся без номера телефона.`

/**
 * Активное юрлицо с заполненным ИНН — источник реквизитов для клиентского приложения.
 * Берём первое по id (у сети обычно одно); ошибки чтения не должны ломать публичные роуты.
 */
function activeOrganization(): Record<string, unknown> | null {
  try {
    const row = db
      .prepare(
        `SELECT name, legal_name AS legalName, inn, ogrn, kpp, legal_address AS legalAddress,
                phone, email, website, bank_details AS bankDetails,
                tax_regime AS taxRegime, vat_rate AS vatRate
           FROM organizations
          WHERE COALESCE(active,1)=1 AND TRIM(COALESCE(inn,'')) <> ''
          ORDER BY id LIMIT 1`,
      )
      .get() as Record<string, unknown> | undefined
    return row ?? null
  } catch {
    return null
  }
}

/** Реквизиты для приложения: справочник → свободный текст → заглушка. */
export function sellerForClient(): ReturnType<typeof buildSellerPayload> {
  let freeText = ''
  try {
    const row = db.prepare(`SELECT value FROM app_settings WHERE key='seller_info'`).get() as { value?: string } | undefined
    freeText = String(row?.value ?? '')
  } catch {
    freeText = ''
  }
  return buildSellerPayload(activeOrganization(), freeText)
}

const fallbacks = {
  legal_loyalty: loyaltyFallback(),
  legal_privacy: 'Мы храним идентификатор карты, историю покупок по программе и служебные данные синхронизации. Телефон для входа не требуется.',
  seller_info: sellerFallbackText,
  home_banner: '',
  install_hint: 'Добавьте 6.7 Coffee на экран Домой для быстрого QR у кассы.',
}

export const publicRoutes = new Hono().get('/content', (c) =>
  c.json({
    legal_loyalty: setting('legal_loyalty', loyaltyFallback()),
    legal_privacy: setting('legal_privacy', fallbacks.legal_privacy),
    // Совместимость: старые сборки PWA показывают этот текст. Если юрлицо заполнено —
    // отдаём собранные реквизиты, иначе свободный текст или заглушку.
    seller_info: sellerForClient().text,
    home_banner: setting('home_banner', fallbacks.home_banner),
    install_hint: setting('install_hint', fallbacks.install_hint),
    // L-16: флаг живёт в evotorConfig; раньше читался из config, где его нет → всегда false.
    pushEnabled: evotorConfig.pushEnabled,
  }),
)

/**
 * Реквизиты продавца для клиентского приложения (ст. 10 ЗоЗПП).
 * Публичный: это информация, которую продавец обязан показывать покупателю.
 */
export const publicLegalRoutes = new Hono().get('/legal', (c) => {
  const payload = sellerForClient()
  return c.json({ ok: true, ...payload })
})
