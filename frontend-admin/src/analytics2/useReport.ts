import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'

/** GET отчёта; при смене параметров прошлые данные остаются на экране (keepPrevious), пока грузятся новые. */
export function useReport<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(path !== null)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    if (path === null) return
    const id = ++seq.current
    const ac = new AbortController()
    setLoading(true)
    api<T>(path, { signal: ac.signal })
      .then((d) => { if (id === seq.current) { setData(d); setError('') } })
      .catch((e: unknown) => { if (!ac.signal.aborted && id === seq.current) setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (id === seq.current) setLoading(false) })
    return () => ac.abort()
  }, [path, tick])
  return { data, error, loading, reload: () => setTick((n) => n + 1) }
}
