import { getTelegramWebApp } from './telegram'

/**
 * Allowlist startapp-кодов Telegram → hash-маршруты админки.
 * Дублирует backend/src/modules/mini/startRoutes.ts: неизвестный код всегда fallback '/'.
 */
export const MINI_START_ROUTES = {
  today: '/',
  griha: '/griha',
  timesheet: '/timesheet',
  timesheet_settings: '/timesheet/settings',
  payroll: '/payroll',
  analytics: '/analytics',
  operations: '/operations',
  customers: '/customers',
  menu: '/menu',
  milk_schemes: '/milk-schemes',
  choice_schemes: '/choice-schemes',
  cash: '/cash',
  stock: '/stock',
  cost: '/cost',
  techcard_coverage: '/techcard-coverage',
  milk_proposals: '/milk-proposals',
  purchases: '/purchases',
  inventory: '/inventory',
  preorders: '/preorders',
  staff: '/staff',
  app_users: '/app-users',
  combos: '/combos',
  menu_layouts: '/menu-layouts',
  marketing: '/marketing',
  home_sections: '/home-sections',
  coffee_pass: '/coffee-pass',
  payment_methods: '/payment-methods',
  referrals: '/referrals',
  loyalty: '/loyalty',
  events: '/events',
  assistant: '/assistant',
  system: '/system',
  help: '/help',
  barista: '/barista',
} as const

export type MiniStartCode = keyof typeof MINI_START_ROUTES

export function resolveStartRoute(startParam?: string | null): string {
  if (!startParam) return '/'
  const code = startParam.trim()
  return (MINI_START_ROUTES as Record<string, string>)[code] ?? '/'
}

export function codeFromRoute(route: string): MiniStartCode | null {
  const path = route.split('?')[0]
  const found = Object.entries(MINI_START_ROUTES).find(([, value]) => value === path)
  return (found?.[0] as MiniStartCode | undefined) ?? null
}

/** start_param приходит: из initDataUnsafe, из initData URLSearchParams или из query URL. */
export function extractStartParam(initData?: string | null): string | null {
  const wa = getTelegramWebApp()
  const fromUnsafe = wa?.initDataUnsafe?.start_param
  if (typeof fromUnsafe === 'string' && fromUnsafe) return fromUnsafe
  if (initData) {
    try {
      const fromInit = new URLSearchParams(initData).get('start_param')
      if (fromInit) return fromInit
    } catch {
      /* malformed initData is handled by backend */
    }
  }
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const fromQuery = params.get('tgWebAppStartParam') ?? params.get('startapp')
    if (fromQuery) return fromQuery
  }
  return null
}
