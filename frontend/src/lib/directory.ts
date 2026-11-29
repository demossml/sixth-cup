import { api, unwrap } from '../api'
import { kvGet, kvSet } from './db'
import type { Directory } from './types'

const base = () => (import.meta as { env?: { VITE_API_BASE?: string } }).env?.VITE_API_BASE || ''

/** Локальная точка из выбора гостя (`sc_store_id` = stores.id, не uuid Эвотора). */
export function selectedStoreId(): number | null {
  try {
    const id = Number(localStorage.getItem('sc_store_id'))
    return Number.isInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

/** Кеш каталога — свой на точку: после смены кофейни нельзя показывать чужую доступность. */
const cacheKey = (storeId: number | null) => `directory:${storeId ?? 0}`

export async function loadDirectory(storeId: number | null = selectedStoreId()): Promise<Directory | null> {
  const own = await kvGet<Directory>(cacheKey(storeId))
  if (own) return own
  // Каталог, сохранённый прошлой версией под общим ключом, — лучше, чем пустой экран.
  return (await kvGet<Directory>('directory')) ?? null
}

/**
 * Обновить каталог для точки гостя. storeId уходит на сервер: он сам находит uuid точки
 * и считает доступность/цены так же, как касса (иначе витрина показывала снятые размеры).
 */
export async function refreshDirectory(storeId: number | null = selectedStoreId()): Promise<Directory | null> {
  try {
    let d: Directory
    if (storeId) {
      const res = await fetch(`${base()}/api/directory?storeId=${encodeURIComponent(String(storeId))}`, {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`directory ${res.status}`)
      d = (await res.json()) as Directory
    } else {
      d = (await unwrap(api.api.directory.$get())) as unknown as Directory
    }
    await kvSet(cacheKey(storeId), d)
    return d
  } catch {
    return null
  }
}
