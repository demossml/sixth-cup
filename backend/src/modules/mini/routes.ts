/**
 * Telegram Mini App auth: обмен initData на HttpOnly cookie-сессию.
 *
 * Контракт: POST /api/mini/auth { initData, startParam? } → cookie `sixth_mini_session` + профиль.
 * initData и токен бота никогда не логируются.
 */
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, setCookie } from 'hono/cookie'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { config } from '../../config'
import { bad } from '../../lib/errors'
import { log } from '../../lib/logBuffer'
import { allowRequest } from '../../lib/rateLimit'
import { clientIpKey } from '../../lib/clientIp'
import { TelegramInitDataError, verifyTelegramInitData, type TelegramInitData } from '../../lib/telegramInitData'
import { findAppUserByTelegramId, toPublicUser, type AppUserRow } from '../staff/appUsers'
import { signStaffToken } from '../../middleware/staffAuth'
import { resolveMiniStartRoute } from './startRoutes'
import {
  MINI_SESSION_COOKIE,
  miniAdminRole,
  miniModeFor,
  miniPermissionsFor,
  resolveMiniSession,
  signMiniToken,
} from './session'

const authBodyLimit = bodyLimit({
  maxSize: 16 * 1024,
  onError: (c) => c.json({ error: 'payload_too_large' }, 413),
})

const authSchema = z.object({
  initData: z.string().min(1).max(16 * 1024),
  startParam: z.string().max(512).optional(),
})

function sessionCookieOptions() {
  const ttl = Number.isFinite(config.miniSessionTtlSec) && config.miniSessionTtlSec > 0 ? config.miniSessionTtlSec : 28800
  return {
    httpOnly: true,
    secure: !config.isDev,
    sameSite: 'Lax' as const,
    path: '/',
    maxAge: ttl,
  }
}

async function authPayload(user: AppUserRow, startParam?: string | null) {
  const adminRole = miniAdminRole(user.role)
  const mode = miniModeFor(user.role)
  const staffToken = await signStaffToken(user)
  return {
    ok: true,
    user: {
      ...toPublicUser(user),
      adminRole,
    },
    mode,
    adminRole,
    permissions: miniPermissionsFor(user),
    startRoute: resolveMiniStartRoute(startParam),
    staffToken,
  }
}

export const miniRoutes = new Hono()
  .get('/health', (c) => c.json({ ok: true, enabled: config.miniEnabled, mode: 'mini' }))

  .get('/bootstrap', (c) => {
    const startParam = c.req.query('startapp') ?? c.req.query('start_param') ?? null
    return c.json({ ok: true, startRoute: resolveMiniStartRoute(startParam) })
  })

  .post('/auth', authBodyLimit, zValidator('json', authSchema), async (c) => {
    if (!config.miniEnabled) throw bad('mini_disabled', 503)
    const ipKey = clientIpKey(c, 'mini-auth-ip')
    if (ipKey && !allowRequest(ipKey, 20, 15 * 60_000)) {
      log.warn('mini auth denied', { reason: 'rate_limit' })
      throw bad('Слишком много попыток. Попробуйте позже.', 429)
    }
    if (!config.telegramBotToken) throw bad('mini_not_configured', 503)

    const { initData, startParam } = c.req.valid('json')
    let verified: TelegramInitData
    try {
      verified = verifyTelegramInitData(initData, config.telegramBotToken, {
        maxAgeSec: config.miniInitDataMaxAgeSec,
      })
    } catch (e) {
      if (e instanceof TelegramInitDataError) {
        log.warn('mini auth denied', { reason: 'invalid_init_data' })
        throw bad('mini_auth_invalid', 401)
      }
      throw e
    }

    const user = findAppUserByTelegramId(String(verified.user.id))
    if (!user || user.active !== 1) {
      log.warn('mini auth denied', { reason: user ? 'inactive' : 'unknown_telegram_id' })
      throw bad('mini_no_access', 403)
    }

    const token = await signMiniToken(user)
    setCookie(c, MINI_SESSION_COOKIE, token, sessionCookieOptions())
    const body = await authPayload(user, startParam ?? verified.startParam)
    log.info('mini auth', { appUserId: user.id, role: user.role, action: 'login' })
    return c.json(body)
  })

  .get('/me', async (c) => {
    const session = await resolveMiniSession(c)
    if (!session) throw bad('Unauthorized', 401)
    const startParam = c.req.query('startapp') ?? c.req.query('start_param') ?? null
    return c.json(await authPayload(session.user, startParam))
  })

  .post('/logout', async (c) => {
    const session = await resolveMiniSession(c)
    deleteCookie(c, MINI_SESSION_COOKIE, { path: '/' })
    if (session) log.info('mini auth', { appUserId: session.user.id, action: 'logout' })
    return c.json({ ok: true })
  })
