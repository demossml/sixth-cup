import { useEffect, useRef, useState } from 'react'
import type { PickerOption } from './invoiceModel'

export default function ProductPicker({
  value, options, onChange, disabled, error, autoFocus, onEnter,
}: {
  value: string
  options: PickerOption[]
  onChange: (id: string) => void
  disabled?: boolean
  error?: string
  autoFocus?: boolean
  onEnter?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const selected = options.find((o) => String(o.id) === value) ?? null
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(selected?.label ?? '')
  useEffect(() => {
    if (!open) setQuery(selected?.label ?? '')
  }, [selected?.label, open])
  useEffect(() => {
    if (!autoFocus) return
    inputRef.current?.focus()
  }, [autoFocus])
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const q = query.trim().toLowerCase()
  const filtered = q && q !== selected?.label.toLowerCase()
    ? options.filter((o) => o.label.toLowerCase().includes(q)).slice(0, 80)
    : options.slice(0, 80)
  const choose = (o: PickerOption) => {
    onChange(String(o.id))
    setQuery(o.label)
    setOpen(false)
  }
  if (disabled) {
    return <div className="inv-readonly-value">{selected?.label ?? '—'}</div>
  }
  return (
    <div className={`inv-picker${error ? ' has-error' : ''}`} ref={rootRef}>
      <input
        ref={inputRef}
        className="st-input inv-picker__input"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-invalid={error ? true : undefined}
        aria-label="Товар"
        value={open ? query : (selected?.label ?? '')}
        placeholder="Найти товар..."
        onFocus={() => { setOpen(true); setQuery('') }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { setOpen(false); e.stopPropagation(); return }
          if (e.key === 'Enter') {
            if (open && filtered.length) { e.preventDefault(); choose(filtered[0]); return }
            if (onEnter) { e.preventDefault(); onEnter() }
          }
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) }
        }}
      />
      {open && (
        <div className="inv-picker__list" role="listbox" aria-label="Товары">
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
        </div>
      )}
      {error && <div className="inv-row-error">{error}</div>}
    </div>
  )
}
