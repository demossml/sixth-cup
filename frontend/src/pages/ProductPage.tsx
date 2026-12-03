import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, Clock, Minus, Plus, ShoppingBag } from 'lucide-react'
import ProductPhoto from '../components/menu/ProductPhoto'
import ProductOptions from '../components/menu/ProductOptions'
import Badge from '../components/menu/Badge'
import PaymentMethodSheet, { type PaymentChannel } from '../components/order/PaymentMethodSheet'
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
import { buildMenuItems, formatPrice, formatSize, isOrderable, type MenuDirectory, type MenuItem } from '../lib/menuModel'
import { saveCart, loadCart, type CartLine } from '../lib/preorderApi'
import { formatNutritionValue, nutritionRows, scaleNutrition } from '../lib/productTotals'
import Odometer from '../components/menu/Odometer'
import SheetShell from '../components/menu/SheetShell'
import { hapticSyncOk } from '../lib/haptics'

const PAY_KEY = 'sc-payment-channel'

const readChannel = (): PaymentChannel => {
  try { return sessionStorage.getItem(PAY_KEY) === 'sbp' ? 'sbp' : 'card' } catch { return 'card' }
}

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
  const [payOpen, setPayOpen] = useState(false)
  const [channel, setChannel] = useState<PaymentChannel>(readChannel)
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

  const add = (payChannel?: PaymentChannel) => {
    if (!cfg || !sel || !check.ok) return
    const line = toCartLine(cfg, sel, quantity, displayName)
    const prev = loadCart()
    const next: CartLine[] = lineKey
      ? prev.map((l) => (l.key === lineKey ? { ...line, quantity } : l))
      : prev.some((l) => l.key === line.key)
        ? prev.map((l) => (l.key === line.key ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) } : l))
        : [...prev, line]
    saveCart(next)
    if (payChannel) {
      try { sessionStorage.setItem(PAY_KEY, payChannel) } catch { /* private mode */ }
      nav(`/cart?pay=${payChannel}`)
    } else {
      nav('/cart')
    }
  }

  const addToCart = () => {
    if (!cfg || !sel || !check.ok) return
    const line = toCartLine(cfg, sel, quantity, displayName)
    const prev = loadCart()
    const next: CartLine[] = lineKey
      ? prev.map((l) => (l.key === lineKey ? { ...line, quantity } : l))
      : prev.some((l) => l.key === line.key)
        ? prev.map((l) => (l.key === line.key ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) } : l))
        : [...prev, line]
    saveCart(next)
    hapticSyncOk()
    showCartFeedback(line.name, quantity)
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
  const sizeLabel = displayVolumeLabel(volume) || (item ? formatSize(item.product) : null)
  const values = scaleNutrition({
    calories: volume?.calories ?? cfg.calories,
    proteinG: volume?.proteinG ?? cfg.proteinG,
    fatG: volume?.fatG ?? cfg.fatG,
    carbsG: volume?.carbsG ?? cfg.carbsG,
    caffeineMg: volume?.caffeineMg ?? cfg.caffeineMg,
  }, quantity)
  const rows = nutritionRows(values)
  const methods = dir?.paymentMethods ?? { card: true, sbp: true }
  // Channel choice is order metadata; CartPage gates actual gateway payments separately.
  const hasPaymentMethods = methods.card || methods.sbp
  const paymentChannel = methods[channel] ? channel : methods.card ? 'card' : 'sbp'
  const channelLabel = paymentChannel === 'sbp' ? 'СБП' : 'Карта'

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

          <section className="product-quantity" aria-label="Количество">
            <span>Количество</span>
            <div className="product-quantity__stepper">
              <button
                type="button"
                aria-label="Уменьшить количество"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              >
                <Minus size={18} strokeWidth={2} />
              </button>
              <span className="num" aria-live="polite">{quantity}</span>
              <button
                type="button"
                aria-label="Увеличить количество"
                disabled={quantity >= 20}
                onClick={() => { hapticSyncOk(); setQuantity((q) => Math.min(20, q + 1)) }}
              >
                <Plus size={18} strokeWidth={2} />
              </button>
            </div>
          </section>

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
            Оплата — заглушка: заказ создаётся без реального списания. Финальная цена и чек — на кассе.
          </p>
          {!check.ok && check.reason ? <p className="mt-2 text-[13px] leading-[18px] text-bad">{check.reason}</p> : null}
          {volume && selectionText(cfg, sel) ? (
            <p className="mt-2 text-[12px] leading-4 text-ink-tertiary">{selectionText(cfg, sel)}</p>
          ) : null}
        </div>
      </div>

      <PaymentMethodSheet
        open={payOpen && hasPaymentMethods}
        value={paymentChannel}
        methods={methods}
        totalLabel={formatPrice(total)}
        onSelect={setChannel}
        onClose={() => setPayOpen(false)}
        onPay={(c) => { setPayOpen(false); add(c) }}
      />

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
        {!lineKey && (
          <div className="product-customizer__foot-meta">
            {hasPaymentMethods && (
              <button type="button" onClick={() => setPayOpen(true)}>
                Способ оплаты · {channelLabel} <ChevronDown size={14} />
              </button>
            )}
            <span>Итого <strong className="num">{formatPrice(total)}</strong></span>
          </div>
        )}
        <div className="product-customizer__purchase">
          <div className="product-customizer__sizes" role="group" aria-label="Объём">
            {cfg.volumes.length > 1 ? cfg.volumes.map((option) => {
              const active = option.id === sel.volumeId
              const size = displayVolumeLabel(option)
              const containsSize =
                !!option.sizeValue && option.label.toLocaleLowerCase('ru-RU').includes(String(option.sizeValue))
              const label = containsSize ? size : option.label || size || 'Стандарт'
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  disabled={!option.available}
                  className={active ? 'is-selected' : ''}
                  onClick={() => setSel({ ...sel, volumeId: option.id })}
                >
                  <span>{label}</span>
                  {size && !containsSize && label !== size && <small>{size}</small>}
                </button>
              )
            }) : (
              <span className="product-customizer__single-size">{sizeLabel || 'Стандарт'}</span>
            )}
          </div>
          <button
            type="button"
            className="product-customizer__add"
            onClick={() => (lineKey ? add() : addToCart())}
            disabled={!check.ok || soldOut}
          >
            {lineKey ? (
              <>
                <span>Сохранить</span>
                <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(total)} />
              </>
            ) : (
              <>
                <Plus size={22} strokeWidth={2} aria-hidden="true" />
                <span className="text-[14px] leading-[18px] whitespace-nowrap">Добавить</span>
                <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(total)} />
              </>
            )}
          </button>
        </div>
        {!lineKey && hasPaymentMethods && (
          <button
            type="button"
            className="product-customizer__pay"
            onClick={() => add(paymentChannel)}
            disabled={!check.ok || soldOut}
          >
            {paymentChannel === 'sbp' ? 'Оплатить с СБП' : 'Оплатить картой'}
          </button>
        )}
      </div>
    </SheetShell>
  )
}
