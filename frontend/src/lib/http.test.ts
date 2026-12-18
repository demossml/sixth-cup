import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchWithTimeout } from './http'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('fetchWithTimeout', () => {
  it('propagates caller AbortSignal', async () => {
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e) })
    })))
    const ctl = new AbortController()
    const p = fetchWithTimeout('http://example.test', { signal: ctl.signal, timeoutMs: 5000 })
    ctl.abort()
    await expect(p).rejects.toThrow(/abort/i)
  })

  it('aborts on timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => { const e = new Error('timeout'); e.name = 'AbortError'; rej(e) })
    })))
    await expect(fetchWithTimeout('http://example.test', { timeoutMs: 10 })).rejects.toThrow(/timeout|abort/i)
  })
})
