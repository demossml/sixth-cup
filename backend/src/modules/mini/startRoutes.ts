/**
 * Allowlist кодов startapp → hash-маршруты frontend-admin.
 * Коды ограничены Telegram Bot API: [A-Za-z0-9_-], до 512 символов.
 */
export const MINI_START_ROUTES: Record<string, string> = {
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
}

export function resolveMiniStartRoute(startParam?: string | null): string {
  if (!startParam) return '/'
  return MINI_START_ROUTES[startParam] ?? '/'
}
