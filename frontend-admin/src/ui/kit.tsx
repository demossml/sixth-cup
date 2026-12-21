import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactElement, ReactNode, ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes, CSSProperties } from 'react'
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle, CircleDashed } from 'lucide-react'

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')

/* ───────── Button ───────── */
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
  loading?: boolean
  icon?: ReactNode
}
export function Button({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, ...rest }: BtnProps) {
  const v = {
    primary: 'st-btn st-btn--primary',
    secondary: 'st-btn st-btn--secondary',
    ghost: 'st-btn st-btn--ghost',
    danger: 'st-btn st-btn--danger',
  }[variant]
  const s = size === 'sm' ? 'st-btn--sm' : ''
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx(v, s, className)}
    >
      {loading ? <Loader2 size={16} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  )
}

/* ───────── Badge / status (color + icon + word, never color alone) ───────── */
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral' | 'brand'
const TONE: Record<Tone, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  neutral: 'bg-surface-2 text-ink-secondary',
  brand: 'bg-brand-soft text-brand',
}
const TONE_ICON: Record<Tone, ReactNode> = {
  ok: <CheckCircle2 size={13} aria-hidden />,
  warn: <AlertTriangle size={13} aria-hidden />,
  bad: <XCircle size={13} aria-hidden />,
  neutral: <CircleDashed size={13} aria-hidden />,
  brand: <Info size={13} aria-hidden />,
}
export function Badge({ tone = 'neutral', children, icon = true }: { tone?: Tone; children: ReactNode; icon?: boolean }) {
  const cls: Record<Tone, string> = {
    ok: 'st-tag st-tag--sm st-tag--ok',
    warn: 'st-tag st-tag--sm st-tag--warn',
    bad: 'st-tag st-tag--sm st-tag--bad',
    neutral: 'st-tag st-tag--sm',
    brand: 'st-tag st-tag--sm st-tag--blue',
  }
  return (
    <span className={cls[tone]} style={{ minHeight: 24 }}>
      {icon ? TONE_ICON[tone] : null}
      {children}
    </span>
  )
}

const DOT: Record<string, string> = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', off: 'bg-ink-tertiary' }
export function StatusDot({ level, label }: { level: 'ok' | 'warn' | 'bad' | 'off'; label?: string }) {
  return <span className={cx('inline-block h-2.5 w-2.5 rounded-full', DOT[level])} role="img" aria-label={label ?? level} />
}

/* ───────── Card / header / tabs ───────── */
export function Card({ children, className, pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <div className={cx('st-card', className)} style={pad ? undefined : { padding: 0 }}>{children}</div>
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-h" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 16, flexWrap: 'wrap' }}>
      <div className="min-w-0">
        <h1 style={{ margin: 0, fontSize: 'var(--ui-h1)', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--c-fg-ink)', lineHeight: 'var(--ui-h1-lh)' }}>{title}</h1>
        {subtitle && <p style={{ margin: '4px 0 0', fontSize: 'var(--ui-meta)', lineHeight: 'var(--ui-meta-lh)', color: 'var(--c-fg-secondary)', maxWidth: 620 }}>{subtitle}</p>}
      </div>
      {actions && <div className="page-h-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>{actions}</div>}
    </div>
  )
}

export type TabItem<K extends string> = { key: K; label: string; count?: number | null }
export function Tabs<K extends string>({ items, value, onChange }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="st-tabs" role="tablist" style={{ marginBottom: 14 }}>
      {items.map((it) => {
        const on = it.key === value
        return (
          <button
            key={String(it.key)}
            type="button"
            role="tab"
            aria-selected={on}
            className={cx('st-tabs__tab', on && 'is-active')}
            onClick={() => onChange(it.key)}
          >
            {it.label}
            {it.count != null && it.count > 0 && <span className="st-tabs__count num">{it.count}</span>}
          </button>
        )
      })}
    </div>
  )
}

/* ───────── Form fields ───────── */
export function Field({ label, hint, children, error }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  const id = useId()
  // Bind the label to the control itself when there is exactly one (input/select/textarea);
  // for composite content (several controls) fall back to a labelled group.
  const only = Children.count(children) === 1 && isValidElement(children) ? (children as ReactElement<{ id?: string }>) : null
  const single = only && typeof only.type !== 'string' ? true : only && ['input', 'select', 'textarea'].includes(only.type as string)
  const control = single && only ? cloneElement(only, { id: only.props.id ?? id }) : null
  return (
    <div className="st-field" style={{ marginBottom: 12 }}>
      <label id={`${id}-l`} htmlFor={control ? (only!.props.id ?? id) : undefined} className="st-field__label">{label}</label>
      {control ?? <div role="group" aria-labelledby={`${id}-l`}>{children}</div>}
      {hint && !error && <p className="st-field__hint">{hint}</p>}
      {error && <p className="st-field__error">{error}</p>}
    </div>
  )
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx('st-input', props.className)} />
}
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx('st-select', props.className)} />
}
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="st-toggle"
      style={disabled ? { opacity: 0.5 } : undefined}
    />
  )
}
export function Check({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: ReactNode
  hint?: ReactNode
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5" style={{ minHeight: 44, fontSize: 'var(--ui-body)' }}>
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0"
        style={{ accentColor: 'var(--c-blue)' }}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0">
        {label}
        {hint && <span className="block" style={{ marginTop: 2, fontSize: 'var(--ui-caption)', lineHeight: '16px', color: 'var(--c-fg-secondary)' }}>{hint}</span>}
      </span>
    </label>
  )
}

/* ───────── States ───────── */
/** Steel §9: спиннеров нет — загрузка рисуется скелетоном тех же размеров. */
export function Spinner({ label = 'Загрузка…' }: { label?: string }) {
  return (
    <div className="flex flex-col gap-2 py-6" role="status" aria-label={label}>
      <div className="st-skeleton" style={{ height: 20, width: '40%' }} />
      <div className="st-skeleton" style={{ height: 44, width: '100%' }} />
      <div className="st-skeleton" style={{ height: 44, width: '100%' }} />
    </div>
  )
}
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={cx('st-skeleton', className)} style={style} />
}
export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="st-banner st-banner--bad">
      <XCircle size={18} aria-hidden />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Повторить</Button>}
    </div>
  )
}
export function EmptyState({ title, text, action }: { title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="st-empty">
      <div className="st-empty__title">{title}</div>
      {text && <div className="st-empty__text">{text}</div>}
      {action}
    </div>
  )
}
export function Banner({ tone = 'warn', children }: { tone?: Tone; children: ReactNode }) {
  const cls: Record<Tone, string> = {
    ok: 'st-banner st-banner--ok',
    warn: 'st-banner',
    bad: 'st-banner st-banner--bad',
    neutral: 'st-banner st-banner--info',
    brand: 'st-banner st-banner--info',
  }
  return (
    <div className={cx(cls[tone], 'mb-3')} role={tone === 'bad' ? 'alert' : 'status'}>
      <span>{TONE_ICON[tone]}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

export function KpiTile({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  const color = tone === 'bad' ? 'var(--c-fg-red)' : tone === 'warn' ? 'var(--c-fg-warn)' : 'var(--c-fg-ink)'
  return (
    <div className="st-kpi" style={{ minWidth: 0 }}>
      <div className="st-kpi__label">{label}</div>
      <div className="st-kpi__value num" style={{ color }}>{value}</div>
      {sub && <div className="st-kpi__sub">{sub}</div>}
    </div>
  )
}

/* ───────── Drawer (right panel on desktop, bottom sheet on phone) ───────── */
export function Drawer({
  open, onClose, title, children, footer, wide, centered, layer = 50,
}: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean
  centered?: boolean
  /** z-index подложки: нужен выше фиксированных панелей страницы (мобильный бар, sheet), но ниже модалок. */
  layer?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Keep the latest onClose without re-running the effect: a parent re-render must not steal focus from a field.
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closeRef.current(); return }
      if (e.key !== 'Tab' || !ref.current) return
      const items = [...ref.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])')]
      if (!items.length) { e.preventDefault(); return }
      const first = items[0], last = items[items.length - 1]
      const cur = document.activeElement
      if (e.shiftKey && (cur === first || cur === ref.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    ref.current?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      prev?.focus?.()
    }
  }, [open])
  if (!open) return null
  return (
    <>
      <div className="st-drawer-backdrop" style={{ zIndex: layer }} onMouseDown={onClose} aria-hidden="true" />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx('st-drawer', wide && 'st-drawer--wide')}
        style={{ zIndex: layer + 1 }}
      >
        <header className="st-drawer__head">
          <h2 className="st-drawer__title truncate">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Закрыть" className="st-icon-btn st-icon-btn--sm">
            <X size={20} />
          </button>
        </header>
        <div className="st-drawer__body">{children}</div>
        {footer && <footer className="st-drawer__foot">{footer}</footer>}
      </div>
    </>
  )
}

/* ───────── Confirm dialog (optional typed confirmation) ───────── */
export function ConfirmDialog({
  open, title, children, confirmLabel = 'Подтвердить', danger, typed, busy, onConfirm, onCancel,
}: {
  open: boolean; title: string; children?: ReactNode; confirmLabel?: string; danger?: boolean
  typed?: string; busy?: boolean; onConfirm: () => void; onCancel: () => void
}) {
  const [text, setText] = useState('')
  useEffect(() => { if (open) setText('') }, [open])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCancel()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onCancel])
  if (!open) return null
  const ok = !typed || text.trim().toLowerCase() === typed.toLowerCase()
  return (
    <div className="st-confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="st-confirm">
        <h2 className="st-confirm__title">{title}</h2>
        {children && <div className="st-confirm__text">{children}</div>}
        {typed && (
          <div className="st-field" style={{ marginTop: 12 }}>
            <label className="st-field__label">Для подтверждения введите <b>{typed}</b></label>
            <Input value={text} onChange={(e) => setText(e.target.value)} autoFocus autoComplete="off" />
          </div>
        )}
        <div className="st-confirm__actions">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>Отмена</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={!ok} loading={busy}>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  )
}

/* ───────── Toast ───────── */
type ToastItem = { id: number; tone: 'ok' | 'bad' | 'neutral'; text: string }
const ToastCtx = createContext<{ push: (text: string, tone?: ToastItem['tone']) => void }>({ push: () => {} })
export const useToast = () => useContext(ToastCtx)
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const push = useCallback((text: string, tone: ToastItem['tone'] = 'ok') => {
    const id = Date.now() + Math.random()
    setItems((x) => [...x, { id, tone, text }])
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), tone === 'bad' ? 7000 : 3500)
  }, [])
  const value = useMemo(() => ({ push }), [push])
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex flex-col items-center gap-2 px-4 sm:bottom-6" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={cx('st-toast', t.tone === 'ok' && 'st-toast--ok', t.tone === 'bad' && 'st-toast--error')} style={{ pointerEvents: 'auto', position: 'static', transform: 'none' }}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

/* ───────── Responsive table: table on desktop, card list on phone ───────── */
export type Column<T> = {
  key: string
  header: string
  render: (row: T) => ReactNode
  className?: string
  /** shown as the card title on phone */
  primary?: boolean
  /** hidden in phone cards */
  hideOnPhone?: boolean
  align?: 'right'
  sortKey?: string
}
export function DataTable<T>({
  rows, columns, rowKey, onRowClick, selection, onSelectionChange, sort, onSort, empty, rowClassName,
}: {
  rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string | number
  onRowClick?: (r: T) => void
  /** Доп. классы строки (и карточки на телефоне): например, подсветка незаполненных позиций. */
  rowClassName?: (r: T) => string | undefined
  selection?: Set<string | number>; onSelectionChange?: (s: Set<string | number>) => void
  sort?: { key: string; dir: 'asc' | 'desc' }; onSort?: (key: string) => void
  empty?: ReactNode
}) {
  const selectable = !!selection && !!onSelectionChange
  const allSel = selectable && rows.length > 0 && rows.every((r) => selection!.has(rowKey(r)))
  const toggle = (k: string | number) => {
    const n = new Set(selection)
    n.has(k) ? n.delete(k) : n.add(k)
    onSelectionChange!(n)
  }
  const toggleAll = () => {
    const n = new Set(selection)
    if (allSel) rows.forEach((r) => n.delete(rowKey(r)))
    else rows.forEach((r) => n.add(rowKey(r)))
    onSelectionChange!(n)
  }
  if (!rows.length) return <Card>{empty ?? <EmptyState title="Ничего не найдено" />}</Card>
  const primary = columns.find((c) => c.primary) ?? columns[0]
  const rest = columns.filter((c) => c !== primary && !c.hideOnPhone)
  return (
    <>
      {/* desktop / tablet */}
      <div className="st-table-wrap hidden md:block">
        <table className="st-table">
          <thead>
            <tr>
              {selectable && (
                <th style={{ width: 44 }}><input type="checkbox" aria-label="Выбрать все" className="h-4 w-4" style={{ accentColor: 'var(--c-blue)' }} checked={allSel} onChange={toggleAll} /></th>
              )}
              {columns.map((c) => (
                <th key={c.key} scope="col" aria-sort={c.sortKey && sort?.key === c.sortKey ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} className={cx('whitespace-nowrap', c.align === 'right' && 'text-right', c.className)}>
                  {c.sortKey && onSort ? (
                    <button type="button" className="inline-flex items-center gap-1" style={{ color: 'inherit' }} onClick={() => onSort(c.sortKey!)}>
                      {c.header}{sort?.key === c.sortKey && (sort.dir === 'asc' ? ' ↑' : ' ↓')}
                    </button>
                  ) : c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const k = rowKey(r)
              return (
                <tr
                  key={k}
                  onClick={onRowClick ? () => onRowClick(r) : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={onRowClick ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onRowClick(r) } } : undefined}
                  className={cx(onRowClick && 'cursor-pointer', selection?.has(k) && 'is-selected', rowClassName?.(r))}
                >
                  {selectable && (
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label="Выбрать строку" className="h-4 w-4" style={{ accentColor: 'var(--c-blue)' }} checked={selection!.has(k)} onChange={() => toggle(k)} />
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c.key} className={cx(c.align === 'right' && 'is-num', c.className)}>{c.render(r)}</td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {/* phone */}
      <ul className="space-y-2 md:hidden">
        {rows.map((r) => {
          const k = rowKey(r)
          return (
            <li
              key={k}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={onRowClick ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onRowClick(r) } } : undefined}
              className={cx('st-card', onRowClick && 'cursor-pointer', rowClassName?.(r))}
              style={selection?.has(k) ? { boxShadow: 'inset 0 0 0 1px var(--c-blue-ring)' } : undefined}
            >
              <div className="flex items-start gap-2.5">
                {selectable && (
                  <input type="checkbox" aria-label="Выбрать" className="mt-1 h-5 w-5 accent-[var(--c-blue)]" checked={selection!.has(k)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(k)} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{primary.render(r)}</div>
                  <dl className="mt-1.5 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm">
                    {rest.map((c) => (
                      <div key={c.key} className="contents">
                        <dt style={{ color: 'var(--c-fg-secondary)' }}>{c.header}</dt>
                        <dd className="min-w-0 text-right">{c.render(r)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}
