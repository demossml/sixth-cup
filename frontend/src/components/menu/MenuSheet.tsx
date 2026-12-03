import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { X } from 'lucide-react'
import { useApp } from '../../lib/app'
import { buildMenuItems, isOrderable, type MenuDirectory, type MenuItem } from '../../lib/menuModel'
import ProductRow from './ProductRow'

type Props = {
  open: boolean
  onClose: () => void
}

/**
 * Полное меню — bottom sheet, который выезжает снизу по свайпу от нижнего края
 * или по тапу на вкладку «Меню». Список сгруппирован по категориям.
 */
export default function MenuSheet({ open, onClose }: Props) {
  const { dir: rawDir } = useApp()
  const dir = rawDir as MenuDirectory | null
  const nav = useNavigate()
  const [catId, setCatId] = useState<number | 'all'>('all')

  const items = useMemo(() => (dir ? buildMenuItems(dir) : []), [dir])
  const categories = dir?.categories ?? []
  const visible = useMemo(
    () => (catId === 'all' ? items : items.filter((i) => i.product.categoryId === catId)),
    [items, catId],
  )

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  // При закрытии сбрасываем фильтр, чтобы следующее открытие начиналось с полного каталога.
  useEffect(() => {
    if (!open) setCatId('all')
  }, [open])

  if (!open) return null

  const openItem = (item: MenuItem) => {
    onClose()
    nav(`/menu/${item.product.id}`)
  }

  const groups = groupsFor(visible, categories)

  const sheet = (
    <div className="fixed inset-0 z-[60] flex items-end bg-ink/35" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Полное меню"
        onClick={(e) => e.stopPropagation()}
        className="menu-sheet w-full max-w-[520px] mx-auto bg-page rounded-t-[28px] overflow-hidden flex flex-col"
      >
        <div className="shrink-0 px-4 pt-2 pb-3 border-b border-line bg-page">
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-[color:var(--c-line-strong)]" aria-hidden="true" />
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[28px] leading-8 font-semibold text-ink">Меню</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть меню"
              className="w-11 h-11 rounded-full bg-white border border-line flex items-center justify-center text-ink shrink-0"
            >
              <X size={20} strokeWidth={1.75} />
            </button>
          </div>
          <div className="mt-3 flex gap-2 overflow-x-auto scrollbar-none -mx-4 px-4">
            <Chip active={catId === 'all'} onClick={() => setCatId('all')}>Все</Chip>
            {categories.map((c) => (
              <Chip key={c.id} active={catId === c.id} onClick={() => setCatId(c.id)}>{c.name}</Chip>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-3" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
          {visible.length === 0 ? (
            <p className="py-10 text-center text-[15px] leading-5 text-ink-secondary">Пока здесь нет позиций</p>
          ) : (
            groups.map((g) => (
              <section key={g.key} className="mb-4" aria-label={g.title}>
                {catId === 'all' && <h3 className="st-section px-1 mb-1.5">{g.title}</h3>}
                <div className="rounded-2xl bg-white border border-line overflow-hidden">
                  {g.items.map((item) => (
                    <div key={item.product.id} className={isOrderable(item) ? '' : 'opacity-60'}>
                      <ProductRow item={item} onSelect={openItem} />
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
  return typeof document === 'undefined' ? null : createPortal(sheet, document.body)
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`shrink-0 min-h-10 px-4 rounded-full text-[15px] leading-5 border transition-colors ${
        active
          ? 'bg-brand text-white border-brand'
          : 'bg-white text-ink border-line active:bg-brand-tint'
      }`}
    >
      {children}
    </button>
  )
}

function groupsFor(items: MenuItem[], categories: { id: number; name: string }[]) {
  const byCat = new Map<number | 'other', MenuItem[]>()
  for (const item of items) {
    const key = item.product.categoryId ?? 'other'
    const list = byCat.get(key) ?? []
    list.push(item)
    byCat.set(key, list)
  }
  const order = categories.map((c) => ({ key: c.id as number | 'other', title: c.name }))
  order.push({ key: 'other', title: 'Другое' })
  return order
    .filter((g) => (byCat.get(g.key)?.length ?? 0) > 0)
    .map((g) => ({ ...g, items: byCat.get(g.key) ?? [] }))
}
