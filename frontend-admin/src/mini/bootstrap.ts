import { extractStartParam } from './routeMap'
import { getTelegramWebApp, type TelegramWebApp } from './telegram'

export type MiniAuthUser = {
  id: number
  login: string
  displayName: string | null
  role: 'owner' | 'admin' | 'barista'
  storeUuid: string | null
  telegramId: string | null
  active: boolean
  adminRole: 'owner' | 'manager' | null
}

export type MiniPermissions = {
  admin: boolean
  adminRole: 'owner' | 'manager' | null
  canWrite: boolean
  canManageStaff: boolean
  canUseBarista: boolean
}

export type MiniAuthResult = {
  ok: true
  user: MiniAuthUser
  mode: 'admin' | 'barista'
  adminRole: 'owner' | 'manager' | null
  permissions: MiniPermissions
  startRoute: string
  staffToken: string
}

export class MiniAuthError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.name = 'MiniAuthError'
    this.status = status
    this.code = code
  }
}

let current: MiniAuthResult | null = null

export function getMiniAuth(): MiniAuthResult | null {
  return current
}

/** true после успешного bootstrap; используется api-клиентом и App вместо ADMIN_TOKEN. */
export function isMiniActive(): boolean {
  return current !== null
}

export function saveStaffToken(token: string): void {
  try {
    localStorage.setItem('barista_staff_token', token)
  } catch {
    /* private mode */
  }
}

export async function authenticateMini(): Promise<MiniAuthResult> {
  const wa = getTelegramWebApp()
  if (!wa || !wa.initData) throw new MiniAuthError(0, 'mini_not_in_telegram')
  const startParam = extractStartParam(wa.initData)
  const res = await fetch('/api/mini/auth', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ initData: wa.initData, startParam: startParam ?? undefined }),
  })
  const body: unknown = await res.json().catch(() => ({}))
  if (!res.ok) {
    const errorCode = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : 'mini_auth_failed'
    throw new MiniAuthError(res.status, errorCode)
  }
  if (!body || typeof body !== 'object' || !('user' in body) || !('mode' in body)) {
    throw new MiniAuthError(502, 'mini_auth_bad_response')
  }
  const result = body as MiniAuthResult
  current = result
  return result
}

export async function logoutMini(): Promise<void> {
  try {
    await fetch('/api/mini/logout', { method: 'POST', credentials: 'include' })
  } catch {
    /* logout is best-effort; local state still cleared */
  } finally {
    current = null
    try {
      localStorage.removeItem('barista_staff_token')
    } catch {
      /* private mode */
    }
  }
}

function updateTelegramInsets(wa: TelegramWebApp): void {
  if (typeof document === 'undefined') return
  const safe = wa.safeAreaInset ?? {}
  const content = wa.contentSafeAreaInset ?? {}
  const root = document.documentElement
  root.style.setProperty('--tg-safe-top', `${(safe.top ?? 0) + (content.top ?? 0)}px`)
  root.style.setProperty('--tg-safe-bottom', `${(safe.bottom ?? 0) + (content.bottom ?? 0)}px`)
  root.style.setProperty('--tg-safe-left', `${(safe.left ?? 0) + (content.left ?? 0)}px`)
  root.style.setProperty('--tg-safe-right', `${(safe.right ?? 0) + (content.right ?? 0)}px`)
  if (wa.viewportStableHeight) root.style.setProperty('--tg-viewport-height', `${wa.viewportStableHeight}px`)
}

/** ready/expand, цвета Telegram, тема и safe-area CSS-переменные. Возвращает cleanup. */
export function applyTelegramChrome(wa: TelegramWebApp | null = getTelegramWebApp()): () => void {
  if (!wa) return () => {}
  if (typeof document !== 'undefined') {
    document.body.classList.add('tg-mini')
    document.documentElement.dataset.tgColorScheme = wa.colorScheme ?? 'light'
  }
  try {
    wa.ready()
    wa.expand()
    wa.setHeaderColor?.('#0f172a')
    wa.setBackgroundColor?.('#f4f5f7')
  } catch {
    /* unsupported methods on older clients */
  }
  updateTelegramInsets(wa)
  const onViewport = () => updateTelegramInsets(wa)
  const onTheme = () => {
    if (typeof document === 'undefined') return
    document.documentElement.dataset.tgColorScheme = wa.colorScheme ?? 'light'
    try {
      wa.setHeaderColor?.(wa.colorScheme === 'dark' ? '#020617' : '#0f172a')
      wa.setBackgroundColor?.(wa.colorScheme === 'dark' ? '#020617' : '#f4f5f7')
    } catch {
      /* ignore */
    }
  }
  wa.onEvent?.('viewportChanged', onViewport)
  wa.onEvent?.('safeAreaChanged', onViewport)
  wa.onEvent?.('contentSafeAreaChanged', onViewport)
  wa.onEvent?.('themeChanged', onTheme)
  return () => {
    wa.offEvent?.('viewportChanged', onViewport)
    wa.offEvent?.('safeAreaChanged', onViewport)
    wa.offEvent?.('contentSafeAreaChanged', onViewport)
    wa.offEvent?.('themeChanged', onTheme)
  }
}

/**
 * BackButton: видна вне корня; клик — назад по истории, на корне — закрыть Mini App.
 */
export function setupTelegramBackButton(wa: TelegramWebApp | null = getTelegramWebApp()): () => void {
  const bb = wa?.BackButton
  if (!wa || !bb) return () => {}
  const currentRoute = (): string => {
    if (typeof window === 'undefined') return '/'
    const hashPath = window.location.hash.replace(/^#/, '')
    return hashPath || window.location.pathname || '/'
  }
  const isRoot = () => {
    const route = currentRoute().split('?')[0]
    return route === '/' || route === ''
  }
  const sync = () => {
    try {
      if (isRoot()) bb.hide()
      else bb.show()
    } catch {
      /* ignore */
    }
  }
  const onClick = () => {
    if (isRoot()) {
      try { wa.close() } catch { /* ignore */ }
      return
    }
    if (typeof window !== 'undefined' && window.history.length > 1) window.history.back()
    else if (typeof window !== 'undefined') window.location.hash = '#/'
  }
  bb.onClick(onClick)
  sync()
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
  }
  return () => {
    bb.offClick?.(onClick)
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
    }
  }
}
