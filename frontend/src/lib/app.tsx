import { createContext, useCallback, useContext, useEffect, useState, useRef, type ReactNode } from 'react'
import { getJwt } from '../api'
import { computeBest, syncCustomer, type Best } from './customer'
import { kvGet } from './db'
import { loadDirectory, refreshDirectory } from './directory'
import { getStored } from './storage'
import type { Directory, Me } from './types'

type Ctx = {
  dir: Directory | null
  me: Me | null
  best: Best | null
  syncing: boolean
  lastSync: number
  /** Данные обновляются: сеть есть И последний sync не вернул offline. */
  online: boolean
  sync: () => Promise<string>
  reload: () => Promise<void>
}
const AppCtx = createContext<Ctx>(null!)
export const useApp = () => useContext(AppCtx)

/** Stable fingerprint of Me fields that affect card/UI. */
function meFingerprint(m: Me | null): string | null {
  if (!m) return null
  return JSON.stringify({
    id: m.id,
    cardId: m.cardId,
    cardCode: m.cardCode,
    nickname: m.nickname,
    inviteCode: m.inviteCode,
    cashbackBalance: m.cashbackBalance,
    cupsTowardFree: m.cupsTowardFree ?? null,
    freeAvailable: m.freeAvailable ?? null,
    cupsForFree: m.cupsForFree ?? null,
    bonusMode: m.bonusMode ?? null,
    fromFriendsRub: m.fromFriendsRub ?? null,
    fromFriendsKopecks: m.fromFriendsKopecks ?? null,
    friendsCount: m.friendsCount ?? null,
    vouchers: m.vouchers ?? null,
  })
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [dir, setDir] = useState<Directory | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [best, setBest] = useState<Best | null>(null)
  const [syncing, setSyncing] = useState(false)
  // Офлайн — это не только navigator.onLine: если запросы не проходят, данные устарели.
  const [netOk, setNetOk] = useState(true)
  const [navOnline, setNavOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  const syncFlight = useRef<Promise<string> | null>(null)
  const [lastSync, setLastSync] = useState(Number(getStored('sc-last-sync') ?? 0))
  const dirAt = useRef<number | null>(null)
  const meKey = useRef<string | null>(null)

  const reload = useCallback(async () => {
    const d = (await loadDirectory()) ?? null
    const m = (await kvGet<Me>('me')) ?? null

    let dirChanged = false
    let meChanged = false

    const nextDirAt = d?.generatedAt ?? null
    if (nextDirAt !== dirAt.current) {
      dirAt.current = nextDirAt
      setDir(d)
      dirChanged = true
    }

    const nextMeKey = meFingerprint(m)
    if (nextMeKey !== meKey.current) {
      meKey.current = nextMeKey
      setMe(m)
      meChanged = true
    }

    if (dirChanged || meChanged) {
      // Use latest objects we just decided to publish (or current state if only one side changed).
      const dirForBest = dirChanged ? d : d // d is always the freshly loaded catalog
      const meForBest = meChanged ? m : m
      setBest(dirForBest && meForBest ? await computeBest(dirForBest, meForBest) : null)
    }

    setLastSync(Number(getStored('sc-last-sync') ?? 0))
  }, [])

  const sync = useCallback(async () => {
    if (syncFlight.current) return syncFlight.current
    const task = (async () => {
      try {
        if (!getJwt()) {
          const d = await refreshDirectory()
          await reload()
          setNetOk(Boolean(d))
          return d ? 'noauth' : 'offline'
        }
        setSyncing(true)
        const r = await syncCustomer()
        await reload()
        setNetOk(r !== 'offline')
        return r
      } finally { setSyncing(false); syncFlight.current = null }
    })()
    syncFlight.current = task
    return task
  }, [reload])

  useEffect(() => {
    const onUp = () => setNavOnline(true)
    const onDown = () => setNavOnline(false)
    window.addEventListener('online', onUp)
    window.addEventListener('offline', onDown)
    return () => { window.removeEventListener('online', onUp); window.removeEventListener('offline', onDown) }
  }, [])

  useEffect(() => {
    reload().then(() => sync()).catch(() => { /* storage sync error must not crash */ })
    let timer: ReturnType<typeof setTimeout> | null = null
    let delay = 60_000
    const canFetch = () => typeof navigator === 'undefined' || navigator.onLine !== false
    /**
     * Фоновое обновление раз в минуту. Аудит PWA 15.11.2026 видел в консоли
     * `ERR_NAME_NOT_RESOLVED` каждые 60 секунд: опрос шёл даже в офлайне и в скрытой
     * вкладке, а после неудачи бил с той же частотой. Теперь:
     *  • офлайн и скрытая вкладка не опрашиваются вовсе;
     *  • после неудачи пауза удваивается до 8 минут и возвращается к минуте при успехе.
     */
    const run = async () => {
      if (document.hidden || !canFetch()) return
      try {
        const r = await sync()
        delay = r === 'offline' || r === 'error' ? Math.min(8 * 60_000, delay * 2) : 60_000
      } catch {
        delay = Math.min(8 * 60_000, delay * 2)
      }
    }
    const tick = () => {
      timer = setTimeout(async () => {
        await run()
        tick()
      }, delay)
    }
    tick()
    const onVisible = () => { if (!document.hidden) void run() }
    window.addEventListener('online', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
      if (timer) clearTimeout(timer)
    }
  }, [reload, sync])

  return <AppCtx.Provider value={{ dir, me, best, syncing, lastSync, online: navOnline && netOk, sync, reload }}>{children}</AppCtx.Provider>
}
