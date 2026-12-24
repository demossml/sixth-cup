import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PickerOption } from './invoiceModel'

type Rect = { top: number; left: number; width: number }

export default function ProductPicker({
  value, options, onChange, disabled, error, autoFocus, onEnter, onCreate,
}: {
  value: string
  options: PickerOption[]
  onChange: (id: string) => void
  disabled?: boolean
  error?: string
  autoFocus?: boolean
  onEnter?: () => void
  onCreate?: (query: string) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const selected = options.find((o) => String(o.id) === value) ?? null
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(selected?.label ?? '')
  const [rect, setRect] = useState<Rect | null>(null)

  useEffect(() => {
    if (!open) setQuery(selected?.label ?? '')
  }, [selected?.label, open])
  useEffect(() => {
    if (!autoFocus) return
    inputRef.current?.focus()
  }, [autoFocus])

  useLayoutEffect(() => {
    if (!open || !inputRef.current) return
    const update = () => {
      const r = inputRef.current!.getBoundingClientRect()
      setRect({ top: r.bottom + 4, left: r.left, width: Math.max(180, r.width) })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!rootRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const q = query.trim().toLowerCase()
  const filtered = q && q !== selected?.label.toLowerCase()
    ? options.filter((o) => o.label.toLowerCase().includes(q)).slice(0, 80)
    : options.slice(0, 80)
  const exactQuery = options.some((o) => {
    const base = o.label.replace(/\s*\([^)]*\)$/, '').toLowerCase()
    return base === q || o.label.toLowerCase() === q
  })
  const choose = (o: PickerOption) => {
    onChange(String(o.id))
    setQuery(o.label)
    setOpen(false)
  }
  if (disabled) {
    return <div className="inv-readonly-value">{selected?.label ?? '—'}</div>
  }
  const list = open && rect ? createPortal(
    <div
      ref={listRef}
      className="inv-picker__list"
      role="listbox"
      aria-label="Товары"
      style={{ position: 'fixed', top: rect.top, left: rect.left, width: rect.width, zIndex: 90 }}
    >
      {filtered.length === 0 && <div className="inv-picker__empty">Ничего не найдено</div>}
      {filtered.map((o) => (
        <button
          key={o.id}
          type="button"
          role="option"
          aria-selected={String(o.id) === value}
          className={`inv-picker__option${String(o.id) === value ? ' is-selected' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => choose(o)}
        >
          <span>{o.label}</span>
          {o.inactive && <span className="inv-picker__note">неактивен</span>}
        </button>
      ))}
      {onCreate && q && !exactQuery && (
        <button
          type="button"
          className="inv-picker__create"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const text = query.trim(); setOpen(false); onCreate(text) }}
        >
          + Создать позицию «{query.trim()}»
        </button>
      )}
    </div>,
    document.body,
  ) : null
  return (
    <div className={`inv-picker${error ? ' has-error' : ''}`} ref={rootRef}>
      <input
        ref={inputRef}
        className="st-input inv-picker__input"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={open ? undefined : undefined}
        aria-invalid={error ? true : undefined}
        aria-label="Товар"
        value={open ? query : (selected?.label ?? '')}
        placeholder="Найти товар..."
        onFocus={() => {
          setOpen(true)
          setQuery(selected?.label ?? '')
          inputRef.current?.select()
        }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); return }
          if (e.key === 'Enter') {
            if (open && filtered.length) { e.preventDefault(); e.stopPropagation(); choose(filtered[0]); return }
            if (onEnter) { e.preventDefault(); e.stopPropagation(); onEnter() }
          }
          if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setOpen(true) }
        }}
      />
      {list}
      {error && <div className="inv-row-error">{error}</div>}
    </div>
  )
}
