import { resolve } from 'node:path'

const isDev = process.env.NODE_ENV !== 'production'

export const config = {
  port: Number(process.env.PORT ?? 3000),
  isDev,
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret-change-me',
  adminToken: process.env.ADMIN_TOKEN ?? 'dev-admin',
  dbPath: process.env.DB_PATH ?? './data/sixth-cup.db',
  keysPath: process.env.KEYS_PATH ?? './data/keys.json',
  uploadsDir: process.env.UPLOADS_DIR ?? resolve('./data/uploads'),
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',
  /** TZ новой точки, если админ не задал иное (сеть в Калининграде). */
  defaultStoreTimezone: process.env.DEFAULT_STORE_TIMEZONE ?? 'Europe/Kaliningrad',
  /** Явный id категории «Добавки» (иначе ищется по имени). */
  addonsCategoryId: Number.isInteger(Number(process.env.ADDONS_CATEGORY_ID)) && Number(process.env.ADDONS_CATEGORY_ID) > 0 ? Number(process.env.ADDONS_CATEGORY_ID) : null as number | null,
  /** Доверять X-Forwarded-For только за нашим прокси (иначе IP подделывается). */
  trustProxyHeaders: (process.env.TRUST_PROXY_HEADERS ?? '0') === '1',
  adminHost: process.env.ADMIN_HOST ?? '',
  /** Telegram Mini App. Enabled only when MINI_ENABLED=1; legacy admin is not affected. */
  miniEnabled: (process.env.MINI_ENABLED ?? '0') === '1',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
  telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME ?? '',
  miniAppUrl: (process.env.MINI_APP_URL ?? '').replace(/\/$/, ''),
  miniHost: process.env.MINI_HOST ?? '',
  miniAppShortName: process.env.MINI_APP_SHORT_NAME ?? 'app',
  miniSessionSecret: process.env.MINI_SESSION_SECRET ?? '',
  miniSessionTtlSec: Number(process.env.MINI_SESSION_TTL_SEC ?? 28800),
  miniInitDataMaxAgeSec: Number(process.env.MINI_INITDATA_MAX_AGE_SEC ?? 300),
  /** Griha 3.0 owner control API. Empty URL = «Пульт Гриши» shows setup notice. */
  grihaApiUrl: (process.env.GRIHA_API_URL ?? '').replace(/\/$/, ''),
  grihaApiKey: process.env.GRIHA_API_KEY ?? '',
  /** POST /api/admin/reset. Defaults to allowed outside production; production must opt in with ADMIN_ALLOW_RESET=1. */
  /** Optional second token: read-only admin (GET only). */
  adminViewerToken: process.env.ADMIN_VIEWER_TOKEN || '',
  adminAccountantToken: process.env.ADMIN_ACCOUNTANT_TOKEN || '',
  timesheetReopenSecret: process.env.TIMESHEET_REOPEN_SECRET || '',
  /** Read + content/analytics write, no reset/dangerous ops. */
  adminMarketerToken: process.env.ADMIN_MARKETER_TOKEN || '',
  /**
   * Макет меню v2 (семантические секции, объёмы, шаблоны, AI).
   * Пока только флаг: v1-редактор работает как раньше, новые экраны включаются им.
   */
  menuLayoutV2: process.env.MENU_LAYOUT_V2 === '1',
  /** AI assistant master switch */
  aiAssistant: process.env.AI_ASSISTANT === '1',
  aiApiKey: process.env.AI_API_KEY || '',
  aiBaseUrl: process.env.AI_BASE_URL || 'https://api.deepseek.com',
  aiModel: process.env.AI_MODEL || 'deepseek-chat',
  adminAllowReset: process.env.ADMIN_ALLOW_RESET != null ? process.env.ADMIN_ALLOW_RESET === '1' : isDev,
  cupsForFree: Number(process.env.CUPS_FOR_FREE ?? 5),
  /**
   * BONUS-LOYALTY (вариант B): кэшбэк в процентах вместо «N чашек — подарок».
   * Включён по умолчанию для новых выкладок; `LOYALTY_BONUS_MODE=0` возвращает
   * прежний подарочный контур (free-gift) без миграции данных.
   */
  loyaltyBonusMode: (process.env.LOYALTY_BONUS_MODE ?? '1') === '1',
  cardQrTtlSec: Number(process.env.CARD_QR_TTL_SEC ?? 30 * 86400),
  /** Time a till reservation holds a bonus before it is released. */
  reservationTtlSec: Number(process.env.RESERVATION_TTL_SEC ?? 90),
  referralCashbackPercent: 3,
  /**
   * HMAC-секрет QR предзаказа (`ord1.*`). Пустой — используем JWT_SECRET:
   * отдельный секрет позволяет отзывать коды заказов, не ломая сессии гостей.
   */
  orderQrSecret: process.env.ORDER_QR_SECRET ?? '',
  /**
   * Онлайн-оплата предзаказа (ЮKassa). Ключи только на сервере; пустые = фича выключена,
   * гость платит на кассе как раньше. `YOOKASSA_WEBHOOK_IPS` — необязательный allowlist.
   */
  yookassaShopId: process.env.YOOKASSA_SHOP_ID ?? '',
  yookassaSecretKey: process.env.YOOKASSA_SECRET_KEY ?? '',
  yookassaWebhookIps: process.env.YOOKASSA_WEBHOOK_IPS ?? '',
  currency: 'RUB',
  maxVouchersInCard: 5,
  /** Сколько ваучеров касса получает в resolve (контракт: docs/CONTRACT-VOUCHERS-CASHIER.md). */
  maxVouchersInResolve: 10,
  /** Отдавать ваучеры кассе в POST /api/devices/loyalty/resolve. По умолчанию выключено (D-09). */
  vouchersInResolve: process.env.VOUCHERS_IN_RESOLVE === '1',
  maxUploadBytes: 2 * 1024 * 1024,

  /** Shared secret for Evotor cloud proxy (Authorization header). Empty = warn only. */
  evotorProxyToken: process.env.EVOTOR_PROXY_TOKEN ?? '',
  /** When 1, reject requests without valid proxy token on /api/devices/* */
  evotorProxyEnforce: process.env.EVOTOR_PROXY_ENFORCE === '1',
  logPath: process.env.LOG_PATH ?? '',
  /** Web Push для PWA «заказ готов». Без ключей фича выключена (`503 push_disabled`). */
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? '',
  vapidSubject: process.env.VAPID_SUBJECT ?? 'mailto:owner@67coffee.ru',


}

/**
 * P0-01/P0-04: критические переменные production-контура.
 *
 * В dev всё работает на дефолтах, но в production молчаливый дефолт = открытый
 * или нерабочий контур (например, пустой `EVOTOR_PROXY_TOKEN` до фикса P0-01
 * отключал авторизацию кассовых API). Поэтому старт без этих переменных
 * запрещён: приложение падает на старте с понятным списком.
 */
export const CRITICAL_PROD_ENV = [
  'JWT_SECRET',
  'ADMIN_TOKEN',
  'EVOTOR_PROXY_TOKEN',
  'PUBLIC_BASE_URL',
  'TRUST_PROXY_HEADERS',
] as const

/**
 * Чистая функция проверки конфигурации: возвращает список проблем.
 * Пустой массив = конфигурация полная.
 */
export function productionConfigIssues(env: NodeJS.ProcessEnv): string[] {
  const issues: string[] = []
  const val = (name: string) => String(env[name] ?? '').trim()
  for (const name of CRITICAL_PROD_ENV) {
    if (!val(name)) issues.push(`${name} (не задана)`)
  }
  if (val('JWT_SECRET') === 'dev-secret-change-me') issues.push('JWT_SECRET (=dev-значение)')
  if (val('ADMIN_TOKEN') === 'dev-admin') issues.push('ADMIN_TOKEN (=dev-значение)')
  const tph = val('TRUST_PROXY_HEADERS')
  if (tph && tph !== '0' && tph !== '1') issues.push('TRUST_PROXY_HEADERS (только 0 или 1)')
  const pbu = val('PUBLIC_BASE_URL')
  if (pbu && !/^https?:\/\//i.test(pbu)) issues.push('PUBLIC_BASE_URL (нужен http(s)://)')
  if (val('MINI_ENABLED') === '1') {
    for (const name of ['TELEGRAM_BOT_TOKEN', 'MINI_HOST', 'MINI_APP_URL'] as const) {
      if (!val(name)) issues.push(`${name} (не задана при MINI_ENABLED=1)`)
    }
    const miniUrl = val('MINI_APP_URL')
    if (miniUrl && !/^https:\/\//i.test(miniUrl)) issues.push('MINI_APP_URL (нужен https://)')
  }
  return [...new Set(issues)]
}

if (!isDev) {
  const issues = productionConfigIssues(process.env)
  if (issues.length) {
    throw new Error(
      `Production config incomplete: ${issues.join(', ')}. ` +
      'См. DEPLOYMENT.md и .env.example — без этих переменных контур кассы открыт или нерабочий.',
    )
  }
}

/**
 * Разрешённые CORS-origin (P2-6). Пусто = только dev-хосты localhost/127.0.0.1.
 * Прод отдаёт PWA и админку с того же домена — cross-origin там не нужен.
 */
export const corsOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

/** Evotor Cloud (MASTER-TZ). Empty token = integration disabled until Phase 0. */
export const evotorConfig = {
  apiToken: process.env.EVOTOR_API_TOKEN ?? '',
  apiBaseUrl: (process.env.EVOTOR_API_BASE_URL ?? 'https://api.evotor.ru').replace(/\/$/, ''),
  pollIntervalSec: Number(process.env.EVOTOR_POLL_INTERVAL_SEC ?? 60),
  fastOverlapMin: Number(process.env.EVOTOR_FAST_OVERLAP_MIN ?? 15),
  hourlyWindowHours: Number(process.env.EVOTOR_HOURLY_WINDOW_HOURS ?? 48),
  dailyWindowDays: Number(process.env.EVOTOR_DAILY_WINDOW_DAYS ?? 7),
  silenceHours: Number(process.env.EVOTOR_SILENCE_HOURS ?? 8),
  // Сколько точек опрашиваем одновременно (P2-3). 1 = прежнее последовательное поведение.
  pollConcurrency: Math.max(1, Number(process.env.EVOTOR_POLL_CONCURRENCY ?? 3)),
  appId: process.env.EVOTOR_APP_ID ?? '151071e8-88a4-44f6-b71a-b17c559f9b7d',
  pushExtras: process.env.EVOTOR_PUSH_EXTRAS === '1',
  pushEnabled: process.env.PUSH_ENABLED === '1',
  webhookToken: process.env.EVOTOR_WEBHOOK_TOKEN ?? '',
  proxyUrl: process.env.EVOTOR_PROXY_URL ?? '',
  enabled: Boolean(process.env.EVOTOR_API_TOKEN?.trim()),
}

export const TAX_REGIMES = ['usn_income', 'usn_income_expense', 'osn', 'patent'] as const
export type TaxRegime = (typeof TAX_REGIMES)[number]
