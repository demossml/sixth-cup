import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Minus, Plus } from 'lucide-react'
import AddonsSheet from '../components/menu/AddonsSheet'
import ProductPhoto from '../components/menu/ProductPhoto'
import Badge from '../components/menu/Badge'
import { useApp } from '../lib/app'
import {
  fetchProductConfig,
  initialSelection,
  selectionPrice,
  selectionText,
  toCartLine,
  validateSelection,
  type ProductConfig,
  type Selection,
} from '../lib/menuConfig'
import { buildMenuItems, isOrderable, type MenuDirectory } from '../lib/menuModel'
import { formatPrice } from '../lib/menuModel'
import { saveCart, loadCart, type CartLine } from '../lib/preorderApi'
import { restoreSelection } from '../lib/menuConfig'
import Odometer from '../components/menu/Odometer'
import SheetShell from '../components/menu/SheetShell'
import { hapticSyncOk } from '../lib/haptics'

const KBJU = [
  { key: 'calories', label: 'ккал', digits: 0 },
  { key: 'proteinG', label: 'белки', digits: 1 },
  { key: 'fatG', label: 'жиры', digits: 1 },
  { key: 'carbsG', label: 'углеводы', digits: 1 },
] as const

const fmtNum = (v: number, digits: number) =>
  digits === 0 ? String(Math.round(v)) : v.toLocaleString('ru-RU', { maximumFractionDigits: digits })

/**
 * Карточка товара: фото 4:5, КБЖУ, объём, молоко, добавки и sticky-кнопка «В заказ».
 * Число позиции в кнопке — подпись как в макете: «В заказ · 370 ₽».
 */
export default function ProductPage() {
  const { productId } = useParams()
  const [params] = useSearchParams()
  const lineKey = params.get('line')
  const nav = useNavigate()
  const { dir: rawDir } = useApp()
  const dir = rawDir as MenuDirectory | null
  const [cfg, setCfg] = useState<ProductConfig | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<Selection | null>(null)
  /** Пока лист открыт, меню под ним уезжает на scale(.94) и расфокусируется (§6.1). */
  useEffect(() => {
    const root = document.documentElement
    root.dataset.sheet = 'open'
    return () => {
      delete root.dataset.sheet
    }
  }, [])

  const [quantity, setQuantity] = useState(1)
  const [addonsOpen, setAddonsOpen] = useState(false)

  useEffect(() => {
    let alive = true
    setCfg(null)
    setError(null)
    void fetchProductConfig(String(productId)).then((r) => {
      if (!alive) return
      if ((r as ProductConfig).ok) {
        const c = r as ProductConfig
        setCfg(c)
        // «Изменить» из корзины: поднимаем прежний выбор (объём/молоко/корица/добавки).
        const line = lineKey ? loadCart().find((l) => l.key === lineKey) : null
        const restored = line ? restoreSelection(c, line) : null
        setSel(restored ?? initialSelection(c))
        if (line) setQuantity(line.quantity)
      } else {
        setError((r as { error: string }).error)
      }
    })
    return () => { alive = false }
  }, [productId, lineKey])

  const item = useMemo(() => {
    if (!dir || !cfg) return null
    return buildMenuItems(dir).find((i) => i.product.id === cfg.productId) ?? null
  }, [dir, cfg])

  const soldOut = cfg?.available === false || !isOrderable(item)
  const check = cfg && sel ? validateSelection(cfg, sel) : { ok: false }
  const price = cfg && sel ? selectionPrice(cfg, sel) : 0
  const addonCount = sel ? Object.values(sel.addons).reduce((s, n) => s + n, 0) : 0
  const addonSum = cfg && sel ? price - (cfg.volumes.find((v) => v.id === sel.volumeId)?.priceRub ?? cfg.priceRub) - (cfg.milk?.options.find((o) => o.id === sel.milkId)?.priceRub ?? 0) : 0

  const add = () => {
    if (!cfg || !sel || !check.ok) return
    const line = toCartLine(cfg, sel, quantity)
    const prev = loadCart()
    // Правка существующей строки: заменяем её, а не плодим дубликат.
    const next: CartLine[] = lineKey
      ? prev.map((l) => (l.key === lineKey ? { ...line, quantity } : l))
      : prev.some((l) => l.key === line.key)
        ? prev.map((l) => (l.key === line.key ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) } : l))
        : [...prev, line]
    saveCart(next)
    nav('/cart')
  }

  const pad = { paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }

  if (error) {
    return (
      <SheetShell label="Товар недоступен">
          <div className="px-4 py-4" style={pad}>
            <button type="button" onClick={() => nav(-1)} aria-label="Назад" className="st-icon-btn st-icon-btn--sm mb-4">
              <ArrowLeft size={18} strokeWidth={1.75} />
            </button>
            <div className="st-card text-center">
              <h1 className="text-[19px] leading-6 font-semibold text-ink">Товар недоступен</h1>
              <p className="mt-2 text-[17px] leading-[22px] text-ink-secondary">{error}</p>
            </div>
          </div>
      </SheetShell>
    )
  }

  if (!cfg || !sel) {
    return (
      <SheetShell busy>
          <div className="px-4 py-4" style={pad}>
            <div className="flex items-center gap-3">
              <div className="st-skeleton w-12 h-12" />
              <div className="st-skeleton w-16 h-16" />
              <div className="flex-1 space-y-2">
                <div className="st-skeleton h-7 w-2/3" />
                <div className="st-skeleton h-4 w-1/3" />
              </div>
            </div>
            <div className="st-skeleton mt-4 h-24 w-full" />
          </div>
      </SheetShell>
    )
  }

  const volume = cfg.volumes.find((v) => v.id === sel.volumeId) ?? null
  const kbju = KBJU.map((k) => ({ ...k, value: cfg[k.key as keyof ProductConfig] as number | null })).filter(
    (k) => k.value != null && Number(k.value) >= 0,
  )

  return (
    <SheetShell label={cfg.name}>
      <div className="px-4" style={pad}>
        {/* Шапка листа (§8.8): высота 76, картинка 64, название 28/500, цена справа. */}
        <div className="st-sheet__head !h-auto gap-3 py-1">
          <button
            type="button"
            onClick={() => nav(-1)}
            aria-label="Назад"
            className="st-icon-btn st-icon-btn--sm shrink-0"
          >
            <ArrowLeft size={20} strokeWidth={1.75} />
          </button>
          <div className="w-16 h-16 shrink-0 rounded-[var(--r-control)] overflow-hidden bg-white">
            <ProductPhoto
              name={cfg.name}
              icon={item?.product.icon ?? 'Coffee'}
              imageUrl={cfg.imageUrl}
              mediaType={cfg.mediaType ?? null}
              videoUrl={cfg.videoUrl ?? null}
              posterUrl={cfg.posterUrl ?? null}
              ratio="square"
              eager
            />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[28px] leading-8 font-medium text-[color:var(--c-fg-ink)] break-words">{cfg.name}</h1>
            <p className="mt-0.5 text-[17px] leading-5 text-[color:var(--c-fg-secondary)] num">{formatPrice(price)}</p>
          </div>
          {item?.badge ? <Badge kind={item.badge} /> : null}
        </div>

        {cfg.description ? <p className="mt-3 text-[17px] leading-[22px] text-ink-secondary">{cfg.description}</p> : null}

        {kbju.length > 0 && (
          <div className="mt-4 grid grid-cols-4 gap-2 rounded-2xl border border-line bg-white px-3 py-3">
            {kbju.map((k) => (
              <div key={k.label} className="text-center">
                <div className="font-display text-[17px] leading-[22px] font-semibold num text-ink" aria-label={`${k.label}: ${fmtNum(Number(k.value), k.digits)}${k.digits === 1 ? ' грамма' : ''}`}>
                  {fmtNum(Number(k.value), k.digits)}
                  {k.digits === 1 ? ' г' : ''}
                </div>
                <div className="text-[12px] leading-4 text-ink-secondary" aria-hidden="true">{k.label}</div>
              </div>
            ))}
          </div>
        )}

        {cfg.volumes.length > 1 && (
          <section className="mt-5" aria-label="Объём">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label"><span className="st-group__num" aria-hidden="true">1</span>Объём</h2>
              <span className="text-[14px] leading-4 text-ink-secondary">обязательно</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cfg.volumes.map((v) => {
                const active = sel.volumeId === v.id
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!v.available}
                    onClick={() => setSel({ ...sel, volumeId: v.id })}
                    className={`rounded-full min-h-[60px] px-4 text-[19px] leading-6 border-2 num transition-colors disabled:opacity-45 ${
                      active ? 'bg-white text-ink border-[color:var(--c-blue-ring)] [box-shadow:inset_0_0_0_1px_var(--c-blue-ring)]' : 'bg-white text-ink border-line active:bg-brand-tint'
                    }`}
                  >
                    {v.label || 'Стандарт'}
                    <span className={active ? 'text-white/80' : 'text-ink-secondary'}>{` · ${formatPrice(v.priceRub)}`}</span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {cfg.milk && cfg.milk.options.length > 0 && (
          <section className="mt-5" aria-label="Молоко">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label"><span className="st-group__num" aria-hidden="true">2</span>Молоко</h2>
              <span className="text-[14px] leading-4 text-ink-secondary">обязательно</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cfg.milk.options.map((o) => {
                const active = sel.milkId === o.id
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!o.available}
                    onClick={() => setSel({ ...sel, milkId: o.id })}
                    className={`rounded-[var(--r-pill)] min-h-[60px] px-4 py-2 text-[19px] leading-6 border-2 text-left transition-colors disabled:opacity-45 ${
                      active ? 'bg-white text-ink border-[color:var(--c-blue-ring)] [box-shadow:inset_0_0_0_1px_var(--c-blue-ring)]' : 'bg-white text-ink border-line active:bg-brand-tint'
                    }`}
                  >
                    <span className="block">{o.label}</span>
                    <span className={`block text-[12px] leading-4 num ${active ? 'text-white/80' : 'text-ink-secondary'}`}>
                      {o.priceRub > 0 ? `+${o.priceRub} ₽` : '0 ₽'}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {(cfg.addons?.length || cfg.choice) && (
          <section className="mt-5" aria-label="Добавки">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label"><span className="st-group__num" aria-hidden="true">3</span>Добавки</h2>
              <span className="text-[14px] leading-4 text-ink-secondary">по желанию</span>
            </div>
            <button
              type="button"
              onClick={() => setAddonsOpen(true)}
              className="mt-2 w-full flex items-center justify-between gap-3 rounded-2xl border border-line bg-white px-3.5 py-3 text-left"
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-full bg-brand-tint text-brand flex items-center justify-center shrink-0">
                  <Plus size={16} strokeWidth={2} />
                </span>
                <span className="text-[14px] leading-5 text-ink truncate">
                  {addonCount > 0 ? `${addonCount} выбрано` : optionSummary(cfg)}
                </span>
              </span>
              <span className="text-[13px] leading-4 num text-ink-secondary shrink-0">
                {addonSum > 0 ? `+${addonSum} ₽` : 'от 0 ₽'}
              </span>
            </button>
          </section>
        )}


        <section className="mt-5" aria-label="Количество">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="st-group__label"><span className="st-group__num" aria-hidden="true">4</span>Количество</h2>
            <span className="text-[14px] leading-4 text-ink-secondary">{quantity} шт.</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={quantity === n}
                onClick={() => { setQuantity(n); hapticSyncOk() }}
                className={`rounded-full min-h-[60px] w-[60px] text-[19px] leading-6 border-2 num transition-colors ${
                  quantity === n
                    ? 'bg-white text-ink border-[color:var(--c-blue-ring)] [box-shadow:inset_0_0_0_1px_var(--c-blue-ring)]'
                    : 'bg-white text-ink border-line'
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </section>
        {soldOut ? (
          <div className="mt-4 rounded-2xl border border-line bg-pale px-3.5 py-3">
            <p className="text-[14px] leading-5 font-semibold text-ink">Сейчас нет в наличии</p>
            <p className="mt-0.5 text-[13px] leading-[18px] text-ink-secondary">
              Позиция закончилась на этой точке. Выберите другую кофейню или вернитесь позже.
            </p>
          </div>
        ) : null}
        <p className="mt-4 text-[13px] leading-[18px] text-ink-secondary">
          Оплата на кассе. Платные добавки касса добавит отдельными позициями.
        </p>
        {!check.ok && check.reason ? (
          <p className="mt-2 text-[13px] leading-[18px] text-bad">{check.reason}</p>
        ) : null}
        {volume && selectionText(cfg, sel) ? (
          <p className="mt-2 text-[12px] leading-4 text-ink-tertiary">{selectionText(cfg, sel)}</p>
        ) : null}
      </div>

      <AddonsSheet cfg={cfg} sel={sel} visible={addonsOpen} onChange={setSel} onClose={() => setAddonsOpen(false)} />

      <div className="product-sheet__foot">
        <div className="guest-foot product-sheet__bar">
          <button
            type="button"
            onClick={add}
            disabled={!check.ok || soldOut}
            className="st-price-btn min-w-0"
            style={{ height: 64 }}
          >
            <span className="text-[15px] leading-4 opacity-80 whitespace-nowrap shrink-0">
              {lineKey ? 'Сохранить' : 'В заказ'}
            </span>
            <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(price * quantity)} />
            {quantity > 1 && (
              <span className="text-[15px] leading-4 opacity-80 whitespace-nowrap shrink-0">×{quantity}</span>
            )}
          </button>
          <button
            type="button"
            aria-label="Добавить ещё одну"
            onClick={() => {
              hapticSyncOk()
              setQuantity((q) => Math.min(20, q + 1))
            }}
            className="st-icon-btn shrink-0"
            style={{ height: 64, width: 64 }}
          >
            <span style={{ font: '500 24px/1 var(--font-ui)' }}>+1</span>
          </button>
        </div>
      </div>
    </SheetShell>
  )
}

/** «Корица, сиропы, добавки» — подсказка, пока ничего не выбрано. */
function optionSummary(cfg: ProductConfig): string {
  const names = [
    ...(cfg.choice ? cfg.choice.options.map((o) => o.label) : []),
    ...(cfg.addons ?? []).flatMap((g) => g.options.filter((o) => !o.zeroOption).slice(0, 2).map((o) => o.name)),
  ]
  if (!names.length) return 'Добавки'
  return names.slice(0, 3).join(', ')
}
