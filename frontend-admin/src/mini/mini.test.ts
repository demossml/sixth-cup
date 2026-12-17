import { afterEach, describe, expect, it, vi } from 'vitest'
import { isTelegramMiniApp, getTelegramWebApp } from './telegram'
import { MINI_START_ROUTES, resolveStartRoute, extractStartParam } from './routeMap'
import { authenticateMini, isMiniActive, logoutMini, MiniAuthError } from './bootstrap'

function stubTelegram(initData = '', startParam: string | undefined = undefined) {
  vi.stubGlobal('window', {
    location: { search: '', hash: '', pathname: '/' },
    history: { length: 1, back: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    Telegram: {
      WebApp: {
        initData,
        initDataUnsafe: { user: { id: 1 }, start_param: startParam },
        ready: vi.fn(),
        expand: vi.fn(),
        close: vi.fn(),
        onEvent: vi.fn(),
        offEvent: vi.fn(),
      },
    },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Telegram detection', () => {
  it('isTelegramMiniApp требует initData и user.id', () => {
    stubTelegram('auth_date=1&user=%7B%22id%22%3A1%7D&hash=abc')
    expect(isTelegramMiniApp()).toBe(true)
    expect(getTelegramWebApp()?.initData).toContain('auth_date=1')

    stubTelegram('')
    expect(isTelegramMiniApp()).toBe(false)

    vi.stubGlobal('window', { Telegram: { WebApp: { initData: 'x', initDataUnsafe: {} } } })
    expect(isTelegramMiniApp()).toBe(false)
  })

  it('без window возвращает false и null', () => {
    vi.stubGlobal('window', undefined)
    expect(isTelegramMiniApp()).toBe(false)
    expect(getTelegramWebApp()).toBeNull()
  })
})

describe('startapp route map', () => {
  it('содержит все коды и мапит на hash-маршруты', () => {
    expect(Object.keys(MINI_START_ROUTES)).toContain('today')
    expect(Object.keys(MINI_START_ROUTES)).toContain('timesheet_settings')
    expect(Object.keys(MINI_START_ROUTES)).toContain('app_users')
    expect(Object.keys(MINI_START_ROUTES)).toContain('barista')
    for (const [code, route] of Object.entries(MINI_START_ROUTES)) {
      expect(resolveStartRoute(code), code).toBe(route)
    }
    expect(resolveStartRoute('unknown')).toBe('/')
    expect(resolveStartRoute(null)).toBe('/')
  })

  it('extractStartParam берёт start_param из initData', () => {
    stubTelegram('')
    const initData = new URLSearchParams({ user: '{"id":1}', start_param: 'payroll' }).toString()
    expect(extractStartParam(initData)).toBe('payroll')
  })

  it('extractStartParam берёт start_param из initDataUnsafe', () => {
    stubTelegram('auth_date=1&user=%7B%22id%22%3A1%7D&hash=abc', 'cash')
    expect(extractStartParam(null)).toBe('cash')
  })
})

describe('mini bootstrap auth', () => {
  const validResponse = {
    ok: true,
    user: { id: 1, login: 'owner', displayName: 'Owner', role: 'owner', storeUuid: null, telegramId: '111111111', active: true, adminRole: 'owner' },
    mode: 'admin',
    adminRole: 'owner',
    permissions: { admin: true, adminRole: 'owner', canWrite: true, canManageStaff: true, canUseBarista: true },
    startRoute: '/timesheet',
    staffToken: 'a.b.c',
  }

  it('POST /api/mini/auth с initData, затем logout сбрасывает состояние', async () => {
    stubTelegram('auth_date=1&user=%7B%22id%22%3A1%7D&hash=abc', 'timesheet')
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(validResponse), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await authenticateMini()
    expect(result.startRoute).toBe('/timesheet')
    expect(isMiniActive()).toBe(true)
    const firstCall = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(firstCall[0]).toBe('/api/mini/auth')
    expect(firstCall[1].credentials).toBe('include')
    expect(String(firstCall[1].body)).toContain('auth_date=1')

    await logoutMini()
    expect(isMiniActive()).toBe(false)
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/mini/logout')
  })

  it('401/403 превращаются в MiniAuthError с кодом', async () => {
    stubTelegram('auth_date=1&user=%7B%22id%22%3A1%7D&hash=abc')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'mini_no_access' }), { status: 403, headers: { 'content-type': 'application/json' } }),
    ))
    await expect(authenticateMini()).rejects.toMatchObject({ status: 403, code: 'mini_no_access' })
    await expect(authenticateMini()).rejects.toBeInstanceOf(MiniAuthError)
  })
})
