import { useEffect, useState } from 'react'

export type Breakpoint = 'mobile' | 'tablet' | 'desktop'
const get = (): Breakpoint => {
  if (typeof window === 'undefined') return 'desktop'
  const w = window.innerWidth
  return w < 600 ? 'mobile' : w < 1024 ? 'tablet' : 'desktop'
}

/** Один источник правды для адаптива графиков: CSS и ECharts-опции видят одинаковый брейкпоинт. */
export function useBreakpoint(): Breakpoint {
  const [bp, setBp] = useState<Breakpoint>(get)
  useEffect(() => {
    const onResize = () => setBp(get())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return bp
}
