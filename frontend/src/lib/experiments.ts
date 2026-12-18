import { getStored, setStored } from './storage'
import { getJwt } from '../api'
const KEY = 'sc_experiments'
let cache: Record<string, string> | null = null
export async function loadExperiments(): Promise<Record<string, string>> {
  if (cache) return cache
  try { cache = JSON.parse(getStored(KEY) || '{}') as Record<string, string> } catch { cache = {} }
  if (!getJwt()) return cache
  try {
    const res = await fetch('/api/orders/experiments', { headers: { Authorization: `Bearer ${getJwt()}` } })
    if (res.ok) {
      const data = await res.json() as { experiments?: Record<string, string> }
      cache = data.experiments || {}
      setStored(KEY, JSON.stringify(cache))
    }
  } catch { /* offline: keep cached assignment */ }
  return cache
}
export function experimentVariant(key: string, fallback = 'control'): string {
  return cache?.[key] ?? fallback
}
