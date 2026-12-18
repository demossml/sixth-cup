/** Shared fetch timeout + caller-signal support. */
export type TimedFetchOptions = RequestInit & { timeoutMs?: number }

export async function fetchWithTimeout(input: RequestInfo | URL, init: TimedFetchOptions = {}): Promise<Response> {
  const { timeoutMs = 8000, signal: callerSignal, ...rest } = init
  const ctl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const onAbort = () => ctl.abort()
  if (callerSignal) {
    if (callerSignal.aborted) ctl.abort()
    else callerSignal.addEventListener('abort', onAbort, { once: true })
  }
  timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    return await fetch(input, { ...rest, signal: ctl.signal })
  } finally {
    if (timer) clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onAbort)
  }
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message))
}
