import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Каталог кладём в память: тест про запросы к серверу, а не про IndexedDB.
const store = new Map<string, unknown>()
vi.mock('./db', () => ({
  kvGet: async (k: string) => store.get(k) ?? undefined,
  kvSet: async (k: string, v: unknown) => { store.set(k, v) },
}))

const { loadDirectory, refreshDirectory } = await import('./directory')

const ls = new Map<string, string>()
const calls: string[] = []

const reply = (body: unknown) => Promise.resolve({ ok: true, json: async () => body } as unknown as Response)

const dirWith = (stores: { id: number }[]) => ({ generatedAt: 1, stores, products: [], productGroups: [] })

beforeEach(() => {
  store.clear()
  calls.length = 0
  ls.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, v) },
    removeItem: (k: string) => { ls.delete(k) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('каталог для точки гостя', () => {
  it('точка выбрана — сразу грузим с storeId и кладём в её кеш', async () => {
    ls.set('sc_store_id', '5')
    vi.stubGlobal('fetch', (url: string) => { calls.push(String(url)); return reply(dirWith([{ id: 5 }])) })

    await refreshDirectory()
    expect(calls).toEqual(['/api/directory?storeId=5'])
    expect(store.has('directory:v2:5')).toBe(true)
  })

  it('единственная кофейня: запоминаем точку и перезапрашиваем витрину с ней', async () => {
    vi.stubGlobal('fetch', (url: string) => {
      calls.push(String(url))
      return reply(dirWith([{ id: 7 }]))
    })

    await refreshDirectory()
    expect(calls).toEqual(['/api/directory', '/api/directory?storeId=7'])
    expect(ls.get('sc_store_id')).toBe('7')
    expect(store.has('directory:v2:7')).toBe(true)
  })

  it('несколько кофеен и точка не выбрана — не угадываем, оставляем как есть', async () => {
    vi.stubGlobal('fetch', (url: string) => {
      calls.push(String(url))
      return reply(dirWith([{ id: 1 }, { id: 2 }]))
    })

    await refreshDirectory()
    expect(calls).toEqual(['/api/directory'])
    expect(ls.get('sc_store_id')).toBeUndefined()
  })

  it('кеш прошлой версии не подсовывает непродаваемые позиции', async () => {
    ls.set('sc_store_id', '5')
    store.set('directory:5', { generatedAt: 1, stores: [{ id: 5 }], products: [{ id: 1, soldOut: true }], productGroups: [] })
    vi.stubGlobal('fetch', (url: string) => { calls.push(String(url)); return reply(dirWith([{ id: 5 }])) })

    // Старый ключ игнорируем — ключ версионирован, иначе в витрине остались бы серые плитки.
    expect(await loadDirectory()).toBeNull()
    await refreshDirectory()
    expect(store.has('directory:v2:5')).toBe(true)
  })

  it('офлайн: старый общий ключ остаётся фолбэком, чтобы витрина не была пустой', async () => {
    store.set('directory', { generatedAt: 1, stores: [{ id: 5 }], products: [{ id: 1 }], productGroups: [] })
    vi.stubGlobal('navigator', { onLine: false })
    const d = await loadDirectory(5)
    expect(d?.generatedAt).toBe(1)
  })
})
