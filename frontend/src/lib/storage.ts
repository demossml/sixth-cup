/** Safe browser storage wrappers: private mode/quota/blocked storage must never crash the app. */
export type StorageKind = 'local' | 'session'

function store(kind: StorageKind): Storage | null {
  try {
    const g = globalThis as { localStorage?: Storage; sessionStorage?: Storage }
    return kind === 'local' ? (g.localStorage ?? null) : (g.sessionStorage ?? null)
  } catch { return null }
}

export function getStored(key: string, kind: StorageKind = 'local'): string | null {
  try { return store(kind)?.getItem(key) ?? null } catch { return null }
}

export function setStored(key: string, value: string, kind: StorageKind = 'local'): boolean {
  try {
    const s = store(kind)
    if (!s) return false
    s.setItem(key, value)
    return true
  } catch { return false }
}

export function removeStored(key: string, kind: StorageKind = 'local'): void {
  try { store(kind)?.removeItem(key) } catch { /* ignore */ }
}

export function getJson<T>(key: string, kind: StorageKind = 'local'): T | null {
  const raw = getStored(key, kind)
  if (!raw) return null
  try { return JSON.parse(raw) as T } catch { return null }
}

export function setJson(key: string, value: unknown, kind: StorageKind = 'local'): boolean {
  try { return setStored(key, JSON.stringify(value), kind) } catch { return false }
}
