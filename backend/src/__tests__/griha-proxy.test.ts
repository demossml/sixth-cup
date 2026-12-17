import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-griha-proxy-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.ADMIN_MARKETER_TOKEN = 'test-manager'
process.env.NODE_ENV = 'development'
process.env.TRUST_PROXY_HEADERS = '1'
process.env.GRIHA_API_URL = 'http://griha.internal:8787'
process.env.GRIHA_API_KEY = 'griha-internal-key'

const { app } = await import('../app')
const { db } = await import('../db')

const OWNER = { 'X-Admin-Token': 'test-admin' }
const MANAGER = { 'X-Admin-Token': 'test-manager' }
const SETTINGS = {
  ok: true,
  settings: {
    revision: 'abc',
    provider: 'deepseek',
    model: 'deepseek-chat',
    aclMode: 'closed',
    ownerUserId: '111111111',
    style: { tone: 'neutral', length: 'balanced', language: 'auto', emoji: 'normal', address: 'you' },
    documents: { provider: 'stub', defaultCurrency: 'RUB' },
    secrets: { providerApiKeyConfigured: true, telegramBotTokenConfigured: true, adminApiKeyConfigured: true, visionApiKeyConfigured: false, learningApiKeyConfigured: false },
  },
}

beforeEach(() => {
  db.prepare('DELETE FROM rate_limits').run()
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Griha control BFF', () => {
  it('proxies settings with server-side API key and owner-only access', async () => {
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      const u = String(url)
      if (u.endsWith('/api/settings')) return new Response(JSON.stringify(SETTINGS), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const res = await app.request('/api/admin/griha/settings', { headers: OWNER })
    expect(res.status).toBe(200)
    expect((await res.json() as { settings: { provider: string } }).settings.provider).toBe('deepseek')
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(call[0]).toBe('http://griha.internal:8787/api/settings')
    expect((call[1].headers as Record<string, string>)['X-API-Key']).toBe('griha-internal-key')

    const blocked = await app.request('/api/admin/griha/settings', { headers: MANAGER })
    expect(blocked.status).toBe(403)

    const anon = await app.request('/api/admin/griha/settings')
    expect(anon.status).toBe(403)
  })

  it('forwards patch with revision and actor, and maps upstream errors', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ...SETTINGS, changed: ['style'], restartRequired: false, restartKeys: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await app.request('/api/admin/griha/settings', {
      method: 'PATCH',
      headers: { ...OWNER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ style: { tone: 'friendly' }, revision: 'abc' }),
    })
    expect(res.status).toBe(200)
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(call[1].method).toBe('PATCH')
    expect(String(call[1].body)).toContain('friendly')
    expect((call[1].headers as Record<string, string>)['X-Griha-Actor']).toBe('mini-owner')

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'settings_conflict' }), { status: 409, headers: { 'content-type': 'application/json' } })))
    const conflict = await app.request('/api/admin/griha/settings', {
      method: 'PATCH',
      headers: { ...OWNER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ style: { tone: 'business' } }),
    })
    expect(conflict.status).toBe(409)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
    const down = await app.request('/api/admin/griha/status', { headers: OWNER })
    expect(down.status).toBe(503)
  })

  it('forwards memory forget and proposal decisions', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url)
      if (u.includes('/api/memory/m1')) return new Response(JSON.stringify({ ok: true, item: { id: 'm1', status: 'superseded' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (u.includes('/api/learning/proposals/p1/approve')) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({ ok: true }), { status: init?.method === 'POST' ? 200 : 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const mem = await app.request('/api/admin/griha/memory/m1', {
      method: 'PATCH',
      headers: { ...OWNER, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'superseded' }),
    })
    expect(mem.status).toBe(200)

    const bad = await app.request('/api/admin/griha/proposals/p1/nope', { method: 'POST', headers: OWNER })
    expect(bad.status).toBe(400)

    const ok = await app.request('/api/admin/griha/proposals/p1/approve', { method: 'POST', headers: OWNER })
    expect(ok.status).toBe(200)
  })
})
