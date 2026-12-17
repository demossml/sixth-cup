/**
 * BFF between the owner Mini App and Griha's control API.
 *
 * The browser never sees GRIHA_API_KEY: it authenticates with the Mini App
 * cookie / admin token, then this route calls Griha server-to-server.
 */
import { Hono } from 'hono'
import { config } from '../../config'
import { bad } from '../../lib/errors'
import { log } from '../../lib/logBuffer'

type Env = { Variables: { adminRole: string } }
type Init = { method?: string; body?: unknown; actor?: string }

const ALLOWED_STATUS = new Set([400, 401, 403, 404, 409, 429, 500, 502, 503])

function requireOwner(c: { get: (k: 'adminRole') => string }): void {
  if (c.get('adminRole') !== 'owner') throw bad('Управление Гришей доступно только владельцу', 403)
}

async function callGriha<T>(path: string, init: Init = {}): Promise<T> {
  if (!config.grihaApiUrl || !config.grihaApiKey) {
    throw bad('Griha API не настроен: задайте GRIHA_API_URL и GRIHA_API_KEY', 503)
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-API-Key': config.grihaApiKey,
    'X-Griha-Actor': init.actor ?? 'mini-owner',
  }
  let res: Response
  try {
    res = await fetch(`${config.grihaApiUrl}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (e) {
    log.warn('griha api unreachable', { path, reason: e instanceof Error ? e.message : String(e) })
    throw bad('Griha API недоступен. Проверьте, что control API запущен.', 503)
  }
  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const code = parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
      ? parsed.error
      : res.statusText || `Ошибка ${res.status}`
    const status = ALLOWED_STATUS.has(res.status) ? res.status : 502
    log.warn('griha api error', { path, status: res.status, code })
    throw bad(code, status as 400)
  }
  return parsed as T
}

export const adminGrihaRoutes = new Hono<Env>()
  .use('*', async (c, next) => {
    requireOwner(c)
    await next()
  })

  .get('/status', async (c) => c.json(await callGriha('/api/status')))
  .get('/settings', async (c) => c.json(await callGriha('/api/settings')))
  .get('/settings/audit', async (c) => c.json(await callGriha('/api/settings/audit')))
  .patch('/settings', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      throw bad('Некорректный JSON', 400)
    }
    return c.json(await callGriha('/api/settings', {
      method: 'PATCH',
      body,
      actor: 'mini-owner',
    }))
  })
  .get('/groups', async (c) => c.json(await callGriha('/api/groups')))
  .get('/memory', async (c) => c.json(await callGriha('/api/memory')))
  .patch('/memory/:id', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      throw bad('Некорректный JSON', 400)
    }
    const id = encodeURIComponent(c.req.param('id'))
    return c.json(await callGriha(`/api/memory/${id}`, { method: 'PATCH', body, actor: 'mini-owner' }))
  })
  .get('/diagnostics', async (c) => c.json(await callGriha('/api/diagnostics')))
  .get('/approvals', async (c) => c.json(await callGriha('/api/approvals')))
  .get('/usage', async (c) => c.json(await callGriha('/api/usage')))
  .get('/proposals', async (c) => c.json(await callGriha('/api/learning/proposals')))
  .post('/proposals/:id/:action', async (c) => {
    const action = c.req.param('action')
    if (action !== 'approve' && action !== 'reject') throw bad('Действие должно быть approve или reject', 400)
    const id = encodeURIComponent(c.req.param('id'))
    return c.json(await callGriha(`/api/learning/proposals/${id}/${action}`, {
      method: 'POST',
      body: {},
      actor: 'mini-owner',
    }))
  })
