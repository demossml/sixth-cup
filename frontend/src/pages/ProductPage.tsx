import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, Clock, Plus, ShoppingBag } from 'lucide-react'
import ProductPhoto from '../components/menu/ProductPhoto'
import ProductOptions from '../components/menu/ProductOptions'
import Badge from '../components/menu/Badge'
import { useApp } from '../lib/app'
import {
  fetchProductConfig,
  displayVolumeLabel,
  initialSelection,
  selectionPrice,
  selectionText,
  toCartLine,
  validateSelection,
  restoreSelection,
  type ProductConfig,
  type Selection,
} from '../lib/menuConfig'
import { buildMenuItems, formatPrice, isOrderable, type MenuDirectory, type MenuItem } from '../lib/menuModel'
import { saveCart, loadCart, type CartLine } from '../lib/preorderApi'
import { formatNutritionValue, nutritionRows, scaleNutrition } from '../lib/productTotals'
import Odometer from '../components/menu/Odometer'
import SheetShell from '../components/menu/SheetShell'
import { hapticSyncOk } from '../lib/haptics'
import { track } from '../lib/analytics'

/** Буквы размеров как в эталоне: объём показываем только у выбранной плитки. */
const SIZE_LETTERS = ['S', 'M', 'L', 'XL', 'XXL']

/**
 * Полноэкранная карточка: фото, показатели, группы добавок и закреплённый выбор объёма/цены.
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
  const [quantity, setQuantity] = useState(1)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [cartFeedback, setCartFeedback] = useState<{ id: number; name: string; quantity: number } | null>(null)
  const feedbackId = useRef(0)

  const showCartFeedback = (name: string, addedQuantity = 1) => {
    feedbackId.current += 1
    setCartFeedback({ id: feedbackId.current, name, quantity: addedQuantity })
  }

  useEffect(() => {
    if (!cartFeedback) return
    const timeout = window.setTimeout(() => setCartFeedback(null), 1800)
    return () => window.clearTimeout(timeout)
  }, [cartFeedback])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.sheet = 'open'
    return () => { delete root.dataset.sheet }
  }, [])

  useEffect(() => { track('open_product', { productId: String(productId) }) }, [productId])
  useEffect(() => {
    let alive = true
    setCfg(null)
    setError(null)
    void fetchProductConfig(String(productId)).then((r) => {
      if (!alive) return
      if ((r as ProductConfig).ok) {
        const c = r as ProductConfig
        setCfg(c)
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
  const displayName =
    cfg && item && (item.variants?.length ?? 0) > 1 ? item.product.name : cfg?.name ?? ''

  // «Вместе вкуснее»: id из настройки апселла → позиции каталога.
  const upsellItems = useMemo(() => {
    if (!dir || !cfg?.upsellProductIds?.length) return []
    const all = buildMenuItems(dir)
    return cfg.upsellProductIds
      .map((id) => all.find((i) => i.product.id === id))
      .filter((i): i is MenuItem => !!i)
  }, [dir, cfg])

  const pass = cfg?.coffeePass?.[0] ?? dir?.coffeePass?.[0] ?? null
  const soldOut = cfg?.available === false || !isOrderable(item)
  const check = cfg && sel ? validateSelection(cfg, sel) : { ok: false }
  const price = cfg && sel ? selectionPrice(cfg, sel) : 0
  const total = price * quantity

  /** Сохранение изменённой строки: гость возвращается в корзину. */
  const saveLine = () => {
    if (!cfg || !sel || !check.ok || !lineKey) return
    const line = toCartLine(cfg, sel, quantity, displayName)
    saveCart(loadCart().map((l) => (l.key === lineKey ? { ...line, quantity } : l)))
    nav('/cart')
  }

  /** «+» сразу кладёт позицию в корзину и возвращает к меню — как в эталоне. */
  const addToCart = () => {
    if (!cfg || !sel || !check.ok) return
    const line = toCartLine(cfg, sel, quantity, displayName)
    const prev = loadCart()
    const next: CartLine[] = prev.some((l) => l.key === line.key)
      ? prev.map((l) => (l.key === line.key ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) } : l))
      : [...prev, line]
    saveCart(next)
    track('add_to_cart', { productId: String(productId), quantity })
    hapticSyncOk()
    nav('/', { replace: true })
  }

  /** Апселл добавляется отдельной строкой: кнопка «+» в секции «вместе вкуснее». */
  const addUpsell = (it: MenuItem) => {
    const p = it.product
    const key = `upsell:${p.id}`
    const prev = loadCart()
    const exist = prev.find((l) => l.key === key)
    const next = exist
      ? prev.map((l) => (l.key === key ? { ...l, quantity: Math.min(99, l.quantity + 1) } : l))
      : [...prev, {
          key,
          productId: String(p.id),
          name: p.name,
          quantity: 1,
          unitPriceEstimate: p.price,
          modifiers: [],
          choices: [],
          configText: '',
        } as CartLine]
    saveCart(next)
    hapticSyncOk()
    showCartFeedback(p.name)
  }

  const addPass = () => {
    if (!pass?.productId) return
    const key = `pass:${pass.id}`
    const prev = loadCart()
    if (prev.some((l) => l.key === key)) return
    saveCart([...prev, {
      key,
      productId: String(pass.productId),
      name: pass.title,
      quantity: 1,
      unitPriceEstimate: pass.price,
      modifiers: [],
      choices: [],
      configText: `Кофепасс · ${pass.drinksCount} напитков`,
    } as CartLine])
    hapticSyncOk()
    showCartFeedback(pass.title)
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
  const values = scaleNutrition({
    calories: volume?.calories ?? cfg.calories,
    proteinG: volume?.proteinG ?? cfg.proteinG,
    fatG: volume?.fatG ?? cfg.fatG,
    carbsG: volume?.carbsG ?? cfg.carbsG,
    caffeineMg: volume?.caffeineMg ?? cfg.caffeineMg,
  }, quantity)
  const rows = nutritionRows(values)
  const sizes = cfg.volumes.map((option, index) => ({
    option,
    letter: SIZE_LETTERS[index] ?? String(index + 1),
    size: displayVolumeLabel(option),
  }))

  return (
    <SheetShell label={displayName}>
      <div className="product-customizer">
        <section className="product-customizer__hero">
          <div className="product-customizer__media">
            <ProductPhoto
              name={displayName}
              icon={item?.product.icon ?? 'Coffee'}
              imageUrl={cfg.imageUrl}
              mediaType={cfg.mediaType ?? null}
              videoUrl={cfg.videoUrl ?? null}
              posterUrl={cfg.posterUrl ?? null}
              ratio="full"
              eager
              drift={cfg.productId}
            />
          </div>
          <div className="product-customizer__overlay" style={pad}>
            <header className="product-customizer__header">
              <button type="button" onClick={() => nav(-1)} aria-label="Назад" className="product-customizer__back">
                <ArrowLeft size={20} strokeWidth={1.75} />
              </button>
              <div className="min-w-0 flex-1">
                <h1 className="product-customizer__title">{displayName}</h1>
                {item?.badge ? <Badge kind={item.badge} /> : null}
              </div>
            </header>

            {rows.length > 0 && (
              <div className="product-customizer__nutrition" aria-label="Питательность">
                {rows.map((row) => (
                  <div key={row.key} className="product-customizer__nutrient">
                    <span className="num">{formatNutritionValue(row.value, row.digits, row.unit)}</span>
                    <span>{row.label}</span>
                  </div>
                ))}
              </div>
            )}

            {(cfg.description || cfg.prepMinutes || cfg.isDecaf) && (
              <button
                type="button"
                className="product-customizer__details"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                Подробнее <ChevronDown size={16} className={detailsOpen ? 'rotate-180' : ''} />
              </button>
            )}
          </div>
        </section>

        <div className="product-customizer__body">
          {detailsOpen && (
            <div className="product-customizer__detail-copy">
              {cfg.description && <p>{cfg.description}</p>}
              {cfg.prepMinutes && (
                <p className="inline-flex items-center gap-1.5">
                  <Clock size={15} /> Приготовим за {cfg.prepMinutes} мин
                </p>
              )}
              {cfg.isDecaf && <p>Без кофеина</p>}
            </div>
          )}

          <ProductOptions cfg={cfg} sel={sel} onChange={setSel} />

          {soldOut ? (
            <div className="mt-4 rounded-2xl border border-line bg-pale px-3.5 py-3">
              <p className="text-[15px] leading-5 font-semibold text-ink">Сейчас нет в наличии</p>
              <p className="mt-0.5 text-[13px] leading-[18px] text-ink-secondary">
                Позиция закончилась на этой точке. Выберите другую кофейню или вернитесь позже.
              </p>
            </div>
          ) : null}

          {upsellItems.length > 0 && (
            <section className="mt-6" aria-label="Вместе вкуснее">
              <h2 className="st-section m-0 mb-2">вместе вкуснее</h2>
              <div className="flex gap-2.5 overflow-x-auto scrollbar-none -mx-4 px-4 pb-1">
                {upsellItems.map((u) => (
                  <div key={u.product.id} className="w-[148px] shrink-0 rounded-2xl bg-white border border-line overflow-hidden">
                    <div className="aspect-[4/3] bg-[color:var(--c-soft)]">
                      <ProductPhoto
                        name={u.product.name}
                        icon={u.product.icon}
                        imageUrl={u.product.imageUrl}
                        mediaType={u.product.mediaType ?? null}
                        videoUrl={u.product.videoUrl ?? null}
                        posterUrl={u.product.posterUrl ?? null}
                        ratio="wide"
                      />
                    </div>
                    <div className="p-2.5">
                      <p className="text-[14px] leading-[18px] text-ink line-clamp-2 min-h-9">{u.product.name}</p>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-[15px] leading-5 font-semibold num">{formatPrice(u.product.price)}</span>
                        <button
                          type="button"
                          onClick={() => addUpsell(u)}
                          aria-label={`Добавить ${u.product.name}`}
                          className="w-9 h-9 rounded-full bg-brand text-white flex items-center justify-center shrink-0"
                        >
                          <Plus size={16} strokeWidth={2.5} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {pass && (
            <section className="mt-6" aria-label="Кофепасс">
              <h2 className="st-section m-0 mb-2">Может Кофепасс?</h2>
              <div className="rounded-2xl bg-white border border-line p-3.5 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[17px] leading-[22px] font-semibold text-ink">{pass.title}</p>
                  <p className="text-[13px] leading-4 text-ink-secondary">{pass.drinksCount} любых напитков</p>
                  <p className="mt-1 text-[19px] leading-6 font-semibold num">{formatPrice(pass.price)}</p>
                </div>
                <button
                  type="button"
                  onClick={addPass}
                  disabled={!pass.productId}
                  className="shrink-0 min-h-10 px-4 rounded-full bg-brand text-white text-[15px] font-medium disabled:opacity-50"
                >
                  Добавить
                </button>
              </div>
            </section>
          )}

          <p className="mt-4 text-[12px] leading-[18px] text-ink-secondary">
            «+» добавит напиток в корзину. Оплата — демонстрационная: заказ сразу уйдёт в кофейню.
          </p>
          {!check.ok && check.reason ? <p className="mt-2 text-[13px] leading-[18px] text-bad">{check.reason}</p> : null}
          {volume && selectionText(cfg, sel) ? (
            <p className="mt-2 text-[12px] leading-4 text-ink-tertiary">{selectionText(cfg, sel)}</p>
          ) : null}
        </div>
      </div>

      {cartFeedback && (
        <div
          key={cartFeedback.id}
          className="cart-added-toast"
          role="status"
          aria-live="polite"
          aria-label={`${cartFeedback.quantity > 1 ? `${cartFeedback.quantity} × ` : ''}${cartFeedback.name} добавлено в корзину`}
        >
          <span className="cart-added-toast__icon" aria-hidden="true"><Check size={18} strokeWidth={2.5} /></span>
          <span className="cart-added-toast__title" aria-hidden="true">В корзине</span>
          <button
            type="button"
            className="cart-added-toast__action"
            aria-label="Перейти в корзину"
            onClick={() => nav('/cart')}
          >
            <ShoppingBag size={16} aria-hidden="true" />
            Корзина
          </button>
        </div>
      )}

      <div className="product-sheet__foot">
        <div className="product-customizer__purchase">
          <div className="product-customizer__sizes" role="group" aria-label="Объём">
            {sizes.map(({ option, letter, size }) => {
              const active = option.id === sel.volumeId
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  aria-label={size ? `${letter}, ${size}` : letter}
                  disabled={!option.available}
                  className={active ? 'is-selected' : ''}
                  onClick={() => setSel({ ...sel, volumeId: option.id })}
                >
                  <span className="product-customizer__size-letter">{letter}</span>
                  {active && size ? <small>{size}</small> : null}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="product-customizer__add"
            onClick={() => (lineKey ? saveLine() : addToCart())}
            disabled={!check.ok || soldOut}
            aria-label={lineKey ? `Сохранить · ${formatPrice(total)}` : `Добавить в корзину · ${formatPrice(total)}`}
          >
            {lineKey ? (
              <>
                <span>Сохранить</span>
                <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(total)} />
              </>
            ) : (
              <>
                <Plus size={22} strokeWidth={2.2} aria-hidden="true" />
                <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(total)} />
              </>
            )}
          </button>
        </div>
      </div>
    </SheetShell>
  )
}
