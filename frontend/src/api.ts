import { hc } from 'hono/client'
import type { AppType } from '@sixth-cup/backend'
import { getStored, removeStored, setStored } from './lib/storage'
import { fetchWithTimeout } from './lib/http'

export const getJwt = () => getStored('sc-jwt')
export const setJwt = (t: string | null) => { if (t) setStored('sc-jwt', t); else removeStored('sc-jwt') }

const timedFetch: typeof fetch = async (input, init) => {
  const res = await fetchWithTimeout(input, init)
  if (res.status === 401 && getJwt()) {
    try { window.dispatchEvent(new CustomEvent('sc-auth-expired')) } catch { /* ignore */ }
  }
  return res
}

const apiBase = (import.meta as { env?: { VITE_API_BASE?: string } }).env?.VITE_API_BASE || '/'

export const api = hc<AppType>(apiBase, {
  fetch: timedFetch,
  headers: (): Record<string, string> => {
    const t = getJwt()
    return { 'X-Contract-Version': '2', ...(t ? { Authorization: `Bearer ${t}` } : {}) }
  },
})

/** Ошибка API с HTTP-статусом: по нему UI отличает кривой код (400) от лимита (429). */
export type ApiError = Error & { status?: number }

export async function unwrap<T>(p: Promise<{ ok: boolean; json: () => Promise<T>; status?: number }>): Promise<T> {
  const res = await p
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as unknown as { error?: string }
    const err = new Error(body.error ?? 'Ошибка запроса') as ApiError
    err.status = res.status
    throw err
  }
  return res.json()
}
