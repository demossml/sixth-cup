import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Лист рендерится в `document.body`, а не внутри `.app-sheet`:
 * иначе родительский `scale(.94)` + `blur(6px)` (эффект «меню под листом»)
 * применился бы и к самому листу.
 */
export default function SheetShell({ children, label, busy, onClose }: { children: ReactNode; label?: string; busy?: boolean; onClose?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const prevFocus = useRef<Element | null>(null)
  useEffect(() => {
    if (typeof document === 'undefined') return
    prevFocus.current = document.activeElement
    const oldOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const first = ref.current?.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) { e.preventDefault(); onClose(); return }
      if (e.key !== 'Tab' || !ref.current) return
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      if (!items.length) { e.preventDefault(); return }
      const firstEl = items[0], lastEl = items[items.length - 1]
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus() }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = oldOverflow
      try { (prevFocus.current as HTMLElement | null)?.focus?.() } catch { /* ignore */ }
    }
  }, [onClose])
  if (typeof document === 'undefined') return null
  return createPortal(
    <div ref={ref} className="product-sheet" role="dialog" aria-modal="true" aria-label={label} aria-busy={busy || undefined}>
      <div className="product-sheet__paper">{children}</div>
    </div>,
    document.body,
  )
}
