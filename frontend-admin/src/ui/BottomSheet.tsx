import { useEffect, useRef, type ReactNode } from 'react'

export function BottomSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    closeRef.current?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; prev?.focus?.() }
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="chart-bottom-sheet" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="chart-bottom-sheet__panel" role="dialog" aria-modal="true" aria-label={title}>
        <div className="chart-bottom-sheet__head">
          <h2>{title}</h2>
          <button ref={closeRef} type="button" className="st-icon-btn st-icon-btn--sm" aria-label="Закрыть" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  )
}
