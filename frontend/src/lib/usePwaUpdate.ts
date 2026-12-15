import { useEffect, useSyncExternalStore } from 'react'
import {
  getPwaUpdateSnapshot,
  setPwaUpdateBlocked,
  subscribePwaUpdate,
} from './pwaUpdate'

export function usePwaUpdateState() {
  return useSyncExternalStore(subscribePwaUpdate, getPwaUpdateSnapshot, getPwaUpdateSnapshot)
}

/** Пока компонент смонтирован, плановое обновление не перезагружает страницу. */
export function usePwaUpdateBlock(reason: string): void {
  useEffect(() => {
    setPwaUpdateBlocked(reason, true)
    return () => setPwaUpdateBlocked(reason, false)
  }, [reason])
}
