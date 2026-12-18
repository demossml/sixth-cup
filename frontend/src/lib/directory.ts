import { api, unwrap } from '../api'
import { kvGet, kvSet } from './db'
import type { Directory } from './types'
import { getStored, setStored } from './storage'

const base = () => (import.meta as { env?: { VITE_API_BASE?: string } }).env?.VITE_API_BASE || ''

/** Локальная точка из выбора гостя (`sc_store_id` = stores.id, не uuid Эвотора). */
export function selectedStoreId(): number | null {
  try {
    const id = Number(getStored('sc_store_id'))
    return Number.isInteger(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

/** Кеш каталога — свой на точку: после смены кофейни нельзя показывать чужую доступность. */
const cacheKey = (storeId: number | null) => `directory:v2:${storeId ?? 0}`

export async function loadDirectory(storeId: number | null = selectedStoreId()): Promise<Directory | null> {
  const own = await kvGet<Directory>(cacheKey(storeId))
  if (own) return own
  // Каталог прошлой версии под общим ключом — только офлайн-фолбэк «лучше, чем пустой экран».
  // Онлайн его не показываем: после выкладки фильтрации по точке в нём ещё висят серые
  // «Нет в наличии», а свежие данные придут через refreshDirectory за доли секунды.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return (await kvGet<Directory>('directory')) ?? null
  }
  return null
}

async function fetchDirectory(storeId: number | null): Promise<Directory> {
  if (storeId) {
    const res = await fetch(`${base()}/api/directory?storeId=${encodeURIComponent(String(storeId))}`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`directory ${res.status}`)
    return (await res.json()) as Directory
  }
  return (await unwrap(api.api.directory.$get())) as unknown as Directory
}

/**
 * Обновить каталог для точки гостя. storeId уходит на сервер: он сам находит uuid точки
 * и считает доступность/цены так же, как касса (иначе витрина показывала снятые размеры).
 *
 * Если гость точку ещё не выбирал, но она одна, — запоминаем её и перезапрашиваем витрину
 * уже с точкой: иначе «от N ₽» считался бы по размерам, снятым с продажи.
 */
export async function refreshDirectory(storeId: number | null = selectedStoreId()): Promise<Directory | null> {
  try {
    let d = await fetchDirectory(storeId)
    if (!storeId) {
      const only = d.stores?.length === 1 ? d.stores[0].id : null
      if (only != null) {
        try { setStored('sc_store_id', String(only)) } catch { /* private mode */ }
        d = await fetchDirectory(only)
        await kvSet(cacheKey(only), d)
        return d
      }
    }
    await kvSet(cacheKey(storeId), d)
    return d
  } catch {
    return null
  }
}
