import { createHmac, timingSafeEqual } from 'node:crypto'

export type TelegramInitDataUser = {
  id: number
  first_name?: string
  last_name?: string
  username?: string
  language_code?: string
  is_premium?: boolean
  photo_url?: string
}

export type TelegramInitData = {
  user: TelegramInitDataUser
  authDate: number
  queryId?: string
  startParam?: string
  raw: string
}

export class TelegramInitDataError extends Error {
  readonly code = 'mini_auth_invalid'
  constructor(message = 'mini_auth_invalid') {
    super(message)
    this.name = 'TelegramInitDataError'
  }
}

function hmacHex(key: string | Buffer, data: string): string {
  return createHmac('sha256', key).update(data).digest('hex')
}

function safeHashEquals(expectedHex: string, actual: string): boolean {
  const a = Buffer.from(expectedHex, 'utf8')
  const b = Buffer.from(actual.toLowerCase(), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Проверка Telegram.WebApp.initData по алгоритму Bot API:
 * secret = HMAC_SHA256(key="WebAppData", data=botToken)
 * hash = HMAC_SHA256(key=secret, data=data_check_string)
 */
export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  opts: { maxAgeSec?: number; now?: number; futureSkewSec?: number } = {},
): TelegramInitData {
  if (!botToken) throw new TelegramInitDataError()
  if (typeof initData !== 'string' || initData.length === 0 || initData.length > 16 * 1024) {
    throw new TelegramInitDataError()
  }

  const params = new URLSearchParams(initData)
  const hash = params.get('hash')
  const authDateRaw = params.get('auth_date')
  const userRaw = params.get('user')
  if (!hash || !authDateRaw || !userRaw) throw new TelegramInitDataError()

  const dataCheckString = [...params.keys()]
    .filter((key) => key !== 'hash')
    .sort()
    .map((key) => `${key}=${params.get(key) ?? ''}`)
    .join('\n')

  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest()
  const expected = hmacHex(secret, dataCheckString)
  if (!safeHashEquals(expected, hash)) throw new TelegramInitDataError()

  const authDate = Number(authDateRaw)
  if (!Number.isFinite(authDate) || authDate <= 0 || !/^\d+$/.test(authDateRaw)) {
    throw new TelegramInitDataError()
  }
  const nowSec = opts.now ?? Math.floor(Date.now() / 1000)
  const maxAgeSec = opts.maxAgeSec ?? 300
  const futureSkewSec = opts.futureSkewSec ?? 60
  if (nowSec - authDate > maxAgeSec) throw new TelegramInitDataError()
  if (authDate - nowSec > futureSkewSec) throw new TelegramInitDataError()

  let parsedUser: unknown
  try {
    parsedUser = JSON.parse(userRaw)
  } catch {
    throw new TelegramInitDataError()
  }
  if (!parsedUser || typeof parsedUser !== 'object' || Array.isArray(parsedUser)) {
    throw new TelegramInitDataError()
  }
  const user = parsedUser as Partial<TelegramInitDataUser>
  if (!Number.isSafeInteger(user.id) || Number(user.id) <= 0) {
    throw new TelegramInitDataError()
  }

  return {
    user: {
      id: Number(user.id),
      first_name: typeof user.first_name === 'string' ? user.first_name : undefined,
      last_name: typeof user.last_name === 'string' ? user.last_name : undefined,
      username: typeof user.username === 'string' ? user.username : undefined,
      language_code: typeof user.language_code === 'string' ? user.language_code : undefined,
      is_premium: typeof user.is_premium === 'boolean' ? user.is_premium : undefined,
      photo_url: typeof user.photo_url === 'string' ? user.photo_url : undefined,
    },
    authDate,
    queryId: params.get('query_id') ?? undefined,
    startParam: params.get('start_param') ?? undefined,
    raw: initData,
  }
}
