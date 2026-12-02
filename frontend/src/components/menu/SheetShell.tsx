import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'

/**
 * Лист рендерится в `document.body`, а не внутри `.app-sheet`:
 * иначе родительский `scale(.94)` + `blur(6px)` (эффект «меню под листом»)
 * применился бы и к самому листу.
 */
export default function SheetShell({ children, label, busy }: { children: ReactNode; label?: string; busy?: boolean }) {
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="product-sheet" role="dialog" aria-modal="true" aria-label={label} aria-busy={busy || undefined}>
      <div className="product-sheet__paper">{children}</div>
    </div>,
    document.body,
  )
}
