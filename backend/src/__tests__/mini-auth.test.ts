import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-mini-auth-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.TRUST_PROXY_HEADERS = '1'
process.env.MINI_ENABLED = '1'
process.env.TELEGRAM_BOT_TOKEN = '123456789:MINI_TEST_TOKEN'
process.env.TELEGRAM_BOT_USERNAME = 'sixth_test_bot'
process.env.MINI_APP_URL = 'https://mini.test'
process.env.MINI_HOST = 'mini.test'
process.env.MINI_SESSION_SECRET = 'mini-session-secret-for-tests-0123456789'

const { app, isAdminHost } = await import('../app')
const { db } = await import('../db')
const { createAppUser, updateAppUser } = await import('../modules/staff/appUsers')
const { buildMiniAppButton, buildChatMenuButtonPayload } = await import('../modules/mini/botLinks')

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN
const ADMIN_COOKIE = 'sixth_mini_session'
const OWNER_TG = '111111111'
const ADMIN_TG = '222222222'
const BARISTA_TG = '333333333'
const STORE = 'store-mini-1'

function signInitData(telegramId: string, now = Math.floor(Date.now() / 1000), startParam?: string): string {
  const fields: Record<string, string> = {
    auth_date: String(now),
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: JSON.stringify({ id: Number(telegramId), first_name: 'Mini', username: 'mini_user' }),
  }
  if (startParam) fields.start_param = startParam
  const dataCheckString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key] ?? ''}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
  const hash = createHmac('sha256', secret).update(dataCheckString).digest('hex')
  const params = new URLSearchParams(fields)
  params.set('hash', hash)
  return params.toString()
}

function authRequest(initData: string, ip = '10.0.0.1') {
  return app.request('/api/mini/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ initData }),
  })
}

type AuthBody = {
  ok: boolean
  user: { id: number; login: string; role: string; adminRole: string | null; telegramId: string | null }
  mode: string
  adminRole: string | null
  startRoute: string
  staffToken: string
}

async function loginAs(telegramId: string, ip = '10.0.0.1') {
  const res = await authRequest(signInitData(telegramId, Math.floor(Date.now() / 1000), 'timesheet'), ip)
  const body = (await res.json()) as AuthBody
  const setCookie = res.headers.get('set-cookie') ?? ''
  return { res, body, setCookie, cookie: setCookie.split(';')[0] }
}

beforeEach(() => {
  db.prepare('DELETE FROM app_users').run()
  db.prepare('DELETE FROM rate_limits').run()
})

describe('Telegram Mini App auth', () => {
  it('валидный initData + привязанный owner → 200, cookie и рабочий admin API', async () => {
    await createAppUser({ login: 'owner-mini', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    const { res, body, setCookie, cookie } = await loginAs(OWNER_TG)
    expect(res.status).toBe(200)
    expect(body.user).toMatchObject({ login: 'owner-mini', role: 'owner', adminRole: 'owner', telegramId: OWNER_TG })
    expect(body.mode).toBe('admin')
    expect(body.startRoute).toBe('/timesheet')
    expect(body.staffToken.split('.')).toHaveLength(3)
    expect(setCookie.toLowerCase()).toContain('httponly')
    expect(setCookie.toLowerCase()).toContain('samesite=lax')
    expect(cookie.startsWith(`${ADMIN_COOKIE}=`)).toBe(true)

    const me = await app.request('/api/mini/me', { headers: { Cookie: cookie } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as AuthBody).user.login).toBe('owner-mini')

    const meAdmin = await app.request('/api/admin/me', { headers: { Cookie: cookie } })
    expect(meAdmin.status).toBe(200)
    expect(((await meAdmin.json()) as { role: string }).role).toBe('owner')

    // Legacy X-Admin-Token не сломан.
    const legacy = await app.request('/api/admin/me', { headers: { 'X-Admin-Token': 'test-admin' } })
    expect(legacy.status).toBe(200)
  })

  it('неизвестный Telegram ID → 403 mini_no_access, неактивный → 403', async () => {
    const unknown = await authRequest(signInitData('999999999'))
    expect(unknown.status).toBe(403)
    expect(((await unknown.json()) as { error: string }).error).toBe('mini_no_access')

    const user = await createAppUser({ login: 'inactive-mini', password: 'secret123', role: 'owner', telegramId: '444444444' })
    await updateAppUser(user.id, { active: false })
    const inactive = await authRequest(signInitData('444444444'))
    expect(inactive.status).toBe(403)
  })

  it('неверная/просроченная подпись → 401 mini_auth_invalid', async () => {
    const bad = await authRequest('auth_date=1&user=%7B%22id%22%3A111111111%7D&hash=deadbeef')
    expect(bad.status).toBe(401)
    expect(((await bad.json()) as { error: string }).error).toBe('mini_auth_invalid')

    await createAppUser({ login: 'owner-exp', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    const expired = await authRequest(signInitData(OWNER_TG, Math.floor(Date.now() / 1000) - 400))
    expect(expired.status).toBe(401)
  })

  it('admin приложения получает manager, но не owner-операции', async () => {
    await createAppUser({ login: 'admin-mini', password: 'secret123', role: 'admin', telegramId: ADMIN_TG })
    const { res, cookie } = await loginAs(ADMIN_TG)
    expect(res.status).toBe(200)

    const me = await app.request('/api/admin/me', { headers: { Cookie: cookie } })
    expect(me.status).toBe(200)
    expect(((await me.json()) as { role: string }).role).toBe('manager')

    const blocked = await app.request('/api/admin/app-users', { headers: { Cookie: cookie } })
    expect(blocked.status).toBe(403)
  })

  it('barista: mode=barista, admin API закрыт, staffToken работает', async () => {
    await createAppUser({ login: 'barista-mini', password: 'secret123', role: 'barista', storeUuid: STORE, telegramId: BARISTA_TG })
    const { res, body, cookie } = await loginAs(BARISTA_TG)
    expect(res.status).toBe(200)
    expect(body.mode).toBe('barista')
    expect(body.adminRole).toBeNull()

    const admin = await app.request('/api/admin/me', { headers: { Cookie: cookie } })
    expect(admin.status).toBe(403)

    const staff = await app.request('/api/staff/me', { headers: { Authorization: `Bearer ${body.staffToken}` } })
    expect(staff.status).toBe(200)
    expect(((await staff.json()) as { user: { login: string } }).user.login).toBe('barista-mini')
  })

  it('/api/mini/me без cookie → 401; logout очищает cookie', async () => {
    expect((await app.request('/api/mini/me')).status).toBe(401)

    await createAppUser({ login: 'owner-logout', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    const { cookie } = await loginAs(OWNER_TG)
    const out = await app.request('/api/mini/logout', { method: 'POST', headers: { Cookie: cookie } })
    expect(out.status).toBe(200)
    expect((out.headers.get('set-cookie') ?? '').toLowerCase()).toContain('sixth_mini_session=;')
    expect((await app.request('/api/mini/me')).status).toBe(401)
  })

  it('деактивация и смена Telegram ID сразу отзывают mini-сессию', async () => {
    const created = await createAppUser({ login: 'owner-revoke', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    const { cookie } = await loginAs(OWNER_TG)

    await updateAppUser(created.id, { telegramId: '555555555' })
    expect((await app.request('/api/mini/me', { headers: { Cookie: cookie } })).status).toBe(401)

    const next = await loginAs('555555555')
    expect(next.res.status).toBe(200)
    await updateAppUser(created.id, { active: false })
    expect((await app.request('/api/mini/me', { headers: { Cookie: next.cookie } })).status).toBe(401)
  })

  it('rate limit /api/mini/auth по IP', async () => {
    const ip = '10.9.9.9'
    for (let i = 0; i < 20; i += 1) {
      const res = await authRequest('bad=1', ip)
      expect(res.status).toBe(401)
    }
    const limited = await authRequest('bad=1', ip)
    expect(limited.status).toBe(429)
  })

  it('CSRF origin check для мутаций по cookie', async () => {
    await createAppUser({ login: 'owner-csrf', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    const { cookie } = await loginAs(OWNER_TG)
    const blocked = await app.request('/api/admin/app-users', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Host: 'mini.test',
        Origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    expect(blocked.status).toBe(403)
    const sameOrigin = await app.request('/api/admin/app-users', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Host: 'mini.test',
        Origin: 'https://mini.test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ login: 'from-mini', password: 'secret123', role: 'owner' }),
    })
    expect(sameOrigin.status).toBe(201)
  })

  it('health/bootstrap и host Mini App', async () => {
    const health = await app.request('/api/mini/health', { headers: { Host: 'mini.test' } })
    expect(health.status).toBe(200)
    expect(health.headers.get('referrer-policy')).toBe('no-referrer')
    expect(((await health.json()) as { ok: boolean; enabled: boolean }).enabled).toBe(true)

    const boot = await app.request('/api/mini/bootstrap?startapp=timesheet')
    expect(((await boot.json()) as { startRoute: string }).startRoute).toBe('/timesheet')
    const unknown = await app.request('/api/mini/bootstrap?startapp=../../etc')
    expect(((await unknown.json()) as { startRoute: string }).startRoute).toBe('/')

    expect(isAdminHost('mini.test')).toBe(true)
    expect(isAdminHost('mini.test:443')).toBe(true)
    expect(isAdminHost('app.test')).toBe(false)
  })

  it('Telegram ID валидируется и уникален', async () => {
    await expect(createAppUser({ login: 'bad-tg', password: 'secret123', role: 'owner', telegramId: 'abc' }))
      .rejects.toMatchObject({ status: 400 })
    await createAppUser({ login: 'tg-one', password: 'secret123', role: 'owner', telegramId: OWNER_TG })
    await expect(createAppUser({ login: 'tg-two', password: 'secret123', role: 'owner', telegramId: OWNER_TG }))
      .rejects.toMatchObject({ status: 409 })
  })
})

describe('bot links helper', () => {
  it('private → web_app на конкретную страницу, группа → t.me startapp', () => {
    const privateButton = buildMiniAppButton({
      text: 'Открыть табель',
      route: '/timesheet',
      params: { month: '2026-12' },
      chatType: 'private',
    })
    expect(privateButton.web_app?.url).toBe('https://mini.test/#/timesheet?month=2026-12')
    expect(privateButton.url).toBeUndefined()

    const groupButton = buildMiniAppButton({ text: 'Открыть', route: '/timesheet', chatType: 'group' })
    expect(groupButton.url).toBe('https://t.me/sixth_test_bot/app?startapp=timesheet')
    expect(groupButton.web_app).toBeUndefined()

    const menu = buildChatMenuButtonPayload('6.7 Coffee')
    expect(menu.menu_button.type).toBe('web_app')
    expect(menu.menu_button.web_app.url).toBe('https://mini.test/')
  })
})
