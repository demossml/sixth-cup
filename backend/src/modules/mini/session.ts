import { sign, verify } from 'hono/jwt'
import { getCookie } from 'hono/cookie'
import { config } from '../../config'
import { findAppUserById, type AppUserRow, type StaffRole } from '../staff/appUsers'

export const MINI_SESSION_COOKIE = 'sixth_mini_session'

export type MiniAdminRole = 'owner' | 'manager' | null
export type MiniMode = 'admin' | 'barista'

export type MiniSessionPayload = {
  typ: 'mini'
  sub: string
  role: StaffRole
  store: string | null
  ver: number
  iat: number
  exp: number
}

export type MiniSession = {
  user: AppUserRow
  adminRole: MiniAdminRole
  mode: MiniMode
}

function miniSecret(): string {
  return config.miniSessionSecret || config.jwtSecret
}

export function miniAdminRole(role: StaffRole): MiniAdminRole {
  if (role === 'owner') return 'owner'
  // Админ приложения получает роль manager, а не owner: без reset/wipe/staff/app-users.
  if (role === 'admin') return 'manager'
  return null
}

export function miniModeFor(role: StaffRole): MiniMode {
  return role === 'barista' ? 'barista' : 'admin'
}

export function miniPermissionsFor(user: AppUserRow) {
  const adminRole = miniAdminRole(user.role)
  const admin = adminRole !== null
  return {
    admin,
    adminRole,
    canWrite: adminRole === 'owner' || adminRole === 'manager',
    canManageStaff: adminRole === 'owner',
    canUseBarista: user.active === 1,
  }
}

export async function signMiniToken(user: AppUserRow, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const ttl = Number.isFinite(config.miniSessionTtlSec) && config.miniSessionTtlSec > 0 ? config.miniSessionTtlSec : 28800
  return sign(
    {
      typ: 'mini',
      sub: String(user.id),
      role: user.role,
      store: user.store_uuid ?? null,
      ver: Number(user.token_version ?? 0),
      iat: now,
      exp: now + ttl,
    },
    miniSecret(),
    'HS256',
  )
}

export async function verifyMiniToken(token: string): Promise<MiniSessionPayload | null> {
  try {
    const raw = await verify(token, miniSecret(), 'HS256')
    if (!raw || typeof raw !== 'object') return null
    if (raw.typ !== 'mini') return null
    const id = Number(raw.sub)
    if (!Number.isSafeInteger(id) || id <= 0) return null
    const row = findAppUserById(id)
    if (!row || row.active !== 1) return null
    if (Number(raw.ver ?? -1) !== Number(row.token_version ?? 0)) return null
    return {
      typ: 'mini',
      sub: String(row.id),
      role: row.role,
      store: row.store_uuid ?? null,
      ver: Number(raw.ver),
      iat: Number(raw.iat ?? 0),
      exp: Number(raw.exp ?? 0),
    }
  } catch {
    return null
  }
}

/**
 * Возвращает активного пользователя mini-сессии по cookie или null.
 * Роль всегда читается из БД, а не из JWT: смена роли/деактивация действуют сразу.
 */
export async function resolveMiniSession(c: { req: { header: (name: string) => string | undefined } }): Promise<MiniSession | null> {
  if (!config.miniEnabled) return null
  const token = getCookie(c as never, MINI_SESSION_COOKIE)
  if (!token) return null
  const payload = await verifyMiniToken(token)
  if (!payload) return null
  const user = findAppUserById(Number(payload.sub))
  if (!user || user.active !== 1) return null
  return { user, adminRole: miniAdminRole(user.role), mode: miniModeFor(user.role) }
}

/**
 * CSRF-проверка для мутаций по mini-cookie: Origin (если он есть) должен совпадать с Host.
 * Запросы без Origin (curl, серверные вызовы) не ломаем; SameSite=Lax уже закрывает cross-site.
 */
export function isMiniMutationOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true
  if (!host) return false
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase()
  } catch {
    return false
  }
}
