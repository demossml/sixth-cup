import { config } from '../../config'
import { MINI_START_ROUTES } from './startRoutes'

export type MiniAppChatType = 'private' | 'group' | 'supergroup' | 'channel' | string

export type MiniAppButton = {
  text: string
  web_app?: { url: string }
  url?: string
}

function routeFromCode(code: string): string | undefined {
  return MINI_START_ROUTES[code]
}

function codeFromRoute(route: string | undefined): string {
  if (!route) return 'today'
  const path = route.split('?')[0]
  const found = Object.entries(MINI_START_ROUTES).find(([, value]) => value === path)
  return found?.[0] ?? 'today'
}

/** Прямая ссылка на конкретную страницу Mini App (для web_app-кнопки в личке). */
export function buildMiniAppUrl(route = '/', params?: Record<string, string | number | null | undefined>): string {
  const base = (config.miniAppUrl || '').replace(/\/$/, '')
  const cleanRoute = route.startsWith('/') ? route : (routeFromCode(route) ?? '/')
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null || value === undefined || value === '') continue
    query.set(key, String(value))
  }
  const qs = query.toString()
  const hashPath = cleanRoute.startsWith('/') ? cleanRoute : `/${cleanRoute}`
  return `${base}/#${hashPath}${qs ? `?${qs}` : ''}`
}

/** Универсальная ссылка t.me/<bot>/<app>?startapp=<code> (работает и в группах). */
export function buildTelegramMiniAppLink(startapp = 'today'): string {
  const username = config.telegramBotUsername.trim().replace(/^@/, '')
  const shortName = config.miniAppShortName.trim() || 'app'
  if (!username) return (config.miniAppUrl || '').replace(/\/$/, '') + '/'
  return `https://t.me/${username}/${shortName}?startapp=${encodeURIComponent(startapp)}`
}

/**
 * Кнопка для сообщения бота:
 *  • private → inline web_app (Bot API разрешает только в личке);
 *  • группа/канал → URL-кнопка на t.me-ссылку с startapp.
 */
export function buildMiniAppButton(input: {
  text: string
  route?: string
  startapp?: string
  params?: Record<string, string | number | null | undefined>
  chatType?: MiniAppChatType
}): MiniAppButton {
  const code = input.startapp ?? codeFromRoute(input.route)
  if (input.chatType === 'private') {
    return { text: input.text, web_app: { url: buildMiniAppUrl(input.route ?? code, input.params) } }
  }
  return { text: input.text, url: buildTelegramMiniAppLink(code) }
}

/** Payload для setChatMenuButton (личка/меню бота). */
export function buildChatMenuButtonPayload(text = '6.7 Coffee') {
  return {
    menu_button: {
      type: 'web_app' as const,
      text,
      web_app: { url: `${(config.miniAppUrl || '').replace(/\/$/, '')}/` },
    },
  }
}
