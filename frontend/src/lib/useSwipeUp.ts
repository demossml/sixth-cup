import { useEffect, useRef } from 'react'

export type SwipeUpOptions = {
  /** Зона старта у нижнего края, px. */
  edgePx?: number
  /** Минимальный подъём, px. */
  threshold?: number
  /** Слишком долгий жест — это скролл, а не свайп. */
  maxDurationMs?: number
  enabled?: boolean
}

/**
 * Свайп вверх от нижнего края экрана открывает полное меню.
 * Жест слушается на `window`, поэтому работает поверх любого экрана;
 * обычный скролл не блокируем — реагируем только на старт в нижней кромке.
 */
export function useSwipeUp(onOpen: () => void, opts: SwipeUpOptions = {}) {
  const cb = useRef(onOpen)
  cb.current = onOpen
  const { edgePx = 28, threshold = 48, maxDurationMs = 700, enabled = true } = opts

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    let startY: number | null = null
    let startedAt = 0

    const reset = () => {
      startY = null
      startedAt = 0
    }
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return reset()
      // В открытом листе/модалке свайп принадлежит листу, а не навигации.
      if (document.querySelector('[aria-modal="true"]')) return reset()
      const y = e.touches[0].clientY
      if (y < window.innerHeight - edgePx) return reset()
      startY = y
      startedAt = Date.now()
    }
    const onEnd = (e: TouchEvent) => {
      if (startY == null) return
      const dy = e.changedTouches[0].clientY - startY
      const elapsed = Date.now() - startedAt
      const ok = dy <= -threshold && elapsed <= maxDurationMs
      reset()
      if (ok) cb.current()
    }

    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchend', onEnd, { passive: true })
    window.addEventListener('touchcancel', reset, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', reset)
    }
  }, [enabled, edgePx, threshold, maxDurationMs])
}
