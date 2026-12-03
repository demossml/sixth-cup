import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useApp } from '../lib/app'
import { buildMenuItems, type MenuDirectory, type MenuItem } from '../lib/menuModel'
import ProductCard from '../components/menu/ProductCard'
import StateBlock from '../components/StateBlock'

/** Экран категории Drinkit: подкатегории-чипы, фильтр «без кофеина», сетка 2 колонки. */
export default function CategoryPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const { dir: rawDir } = useApp()
  const dir = rawDir as MenuDirectory | null
  const [decafOnly, setDecafOnly] = useState(false)

  const categories = dir?.categories ?? []
  const cat = categories.find((c) => c.id === Number(id)) ?? null
  const parent = cat?.parentId != null ? categories.find((c) => c.id === cat.parentId) ?? cat : cat
  const subcats = parent ? categories.filter((c) => c.parentId === parent.id) : []
  const scopeIds = useMemo(() => {
    if (!parent) return []
    return [parent.id, ...subcats.map((c) => c.id)]
  }, [parent, subcats])

  const items = useMemo(() => (dir ? buildMenuItems(dir) : []), [dir])
  const visible = useMemo(() => {
    const list = items.filter((i) => i.product.categoryId != null && scopeIds.includes(i.product.categoryId))
    return decafOnly ? list.filter((i) => i.product.isDecaf) : list
  }, [items, scopeIds, decafOnly])

  const showDecaf = !!(cat?.decafFilter || parent?.decafFilter)
  const openItem = (item: MenuItem) => nav(`/menu/${item.product.id}`)

  return (
    <main className="pb-28">
      <div className="px-4" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => nav(-1)} aria-label="Назад" className="st-icon-btn st-icon-btn--sm shrink-0">
            <ArrowLeft size={18} strokeWidth={1.75} />
          </button>
          <h1 className="text-[28px] leading-8 font-semibold text-ink tracking-[-0.02em] truncate">
            {parent?.name ?? 'Категория'}
          </h1>
        </div>

        {subcats.length > 0 && (
          <div className="mt-3 flex gap-2 overflow-x-auto scrollbar-none -mx-4 px-4">
            <button
              type="button"
              onClick={() => parent && nav(`/menu/category/${parent.id}`)}
              aria-pressed={cat?.id === parent?.id}
              className={`shrink-0 min-h-10 rounded-full px-4 text-[15px] leading-5 border-2 ${
                cat?.id === parent?.id ? 'bg-brand text-white border-brand' : 'bg-white text-ink border-line'
              }`}
            >
              Все
            </button>
            {subcats.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => nav(`/menu/category/${c.id}`)}
                aria-pressed={cat?.id === c.id}
                className={`shrink-0 min-h-10 rounded-full px-4 text-[15px] leading-5 border-2 ${
                  cat?.id === c.id ? 'bg-brand text-white border-brand' : 'bg-white text-ink border-line'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        {showDecaf && (
          <label className="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-white border border-line px-3.5 py-2.5">
            <span className="text-[15px] leading-5 text-ink">Без кофеина</span>
            <input
              type="checkbox"
              role="switch"
              checked={decafOnly}
              onChange={(e) => setDecafOnly(e.target.checked)}
              className="w-11 h-6 accent-[color:var(--c-cta)]"
            />
          </label>
        )}
      </div>

      <div className="px-4 mt-4">
        {!dir ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => <div key={i} className="st-skeleton h-52" />)}
          </div>
        ) : visible.length > 0 ? (
          <div className="grid grid-cols-2 gap-3">
            {visible.map((it, i) => (
              <ProductCard key={it.product.id} item={it} onSelect={openItem} eager={i < 2} defer={i >= 6} />
            ))}
          </div>
        ) : (
          <StateBlock
            title={decafOnly ? 'Без кофеина пока нет' : 'Скоро обновим'}
            body={decafOnly ? 'Попробуйте выключить фильтр — в категории есть другие напитки.' : 'В этой категории пока нет позиций.'}
            actionLabel={decafOnly ? 'Показать все' : undefined}
            onAction={decafOnly ? () => setDecafOnly(false) : undefined}
          />
        )}
      </div>
    </main>
  )
}
