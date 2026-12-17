export type TelegramWebApp = {
  initData: string
  initDataUnsafe?: {
    user?: { id?: number; first_name?: string; last_name?: string; username?: string; language_code?: string }
    start_param?: string
  }
  colorScheme?: 'light' | 'dark'
  themeParams?: Record<string, string>
  viewportStableHeight?: number
  safeAreaInset?: { top?: number; bottom?: number; left?: number; right?: number }
  contentSafeAreaInset?: { top?: number; bottom?: number; left?: number; right?: number }
  ready(): void
  expand(): void
  close(): void
  setHeaderColor?(color: string): void
  setBackgroundColor?(color: string): void
  onEvent?(event: string, cb: () => void): void
  offEvent?(event: string, cb: () => void): void
  BackButton?: {
    isVisible?: boolean
    show(): void
    hide(): void
    onClick(cb: () => void): void
    offClick?(cb: () => void): void
  }
  HapticFeedback?: {
    impactOccurred?(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void
    notificationOccurred?(type: 'error' | 'success' | 'warning'): void
  }
  disableVerticalSwipes?(): void
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp }
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null
  return window.Telegram?.WebApp ?? null
}

/** true только когда страница реально открыта Telegram WebView с подписанным initData. */
export function isTelegramMiniApp(): boolean {
  const wa = getTelegramWebApp()
  return Boolean(wa && typeof wa.initData === 'string' && wa.initData.length > 0 && wa.initDataUnsafe?.user?.id)
}

export function tgHaptic(kind: 'light' | 'medium' | 'heavy' = 'light'): void {
  const wa = getTelegramWebApp()
  if (!wa?.HapticFeedback?.impactOccurred) return
  try {
    wa.HapticFeedback.impactOccurred(kind)
  } catch {
    /* haptics are best-effort */
  }
}

export function closeTelegramMiniApp(): void {
  const wa = getTelegramWebApp()
  try {
    wa?.close()
  } catch {
    /* closing is best-effort outside Telegram */
  }
}
