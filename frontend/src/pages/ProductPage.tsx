import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, Clock, Minus, Plus, ShoppingBag } from 'lucide-react'
import AddonsSheet from '../components/menu/AddonsSheet'
import ProductPhoto from '../components/menu/ProductPhoto'
import Badge from '../components/menu/Badge'
import PaymentMethodSheet, { type PaymentChannel } from '../components/order/PaymentMethodSheet'
import { useApp } from '../lib/app'
import {
  fetchProductConfig,
  initialSelection,
  clearAddonGroup,
  bumpAddon,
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
 * Карточка товара Drinkit: фото, время, объём, цена, степпер количества,
 * БЖУ с пересчётом, «вместе вкуснее», Кофепасс и футер «Способ оплаты / Итого / Оплатить».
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
  const [addonsOpen, setAddonsOpen] = useState(false)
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
    const timeout = window.setTimeout(() => setCartFeedback(null), 2600)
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

  // «Вместе вкуснее»: id из настройки апселла → позиции каталога.
  const upsellItems = useMemo(() => {
    if (!dir || !cfg?.upsellProductIds?.length) return []
    const all = buildMenuItems(dir)
    return cfg.upsellProductIds
      .map((id) => all.find((i) => i.product.id === id))
      .filter((i): i is MenuItem => !!i)
  }, [dir, cfg])

  const pass = cfg?.coffeePass?.[0] ?? dir?.coffeePass?.[0] ?? null
  const toppingGroups = cfg
    ? (cfg.addons ?? []).map((g) => ({
        ...g,
        options: g.options.filter((o) => {
          const name = o.name.toLocaleLowerCase('ru-RU')
          return !name.includes('кориц') && !name.includes('сахар')
        }),
      })).filter((g) => g.options.length > 0)
    : []
  const hasToppings = toppingGroups.length > 0
  const sugarOptions = cfg
    ? (cfg.addons ?? []).flatMap((g) => g.options).filter((o) =>
        o.name.toLocaleLowerCase('ru-RU').includes('сахар'),
      )
    : []
  const soldOut = cfg?.available === false || !isOrderable(item)
  const check = cfg && sel ? validateSelection(cfg, sel) : { ok: false }
  const price = cfg && sel ? selectionPrice(cfg, sel) : 0
  const total = price * quantity
  const addonCount = sel ? Object.values(sel.addons).reduce((s, n) => s + n, 0) : 0
  const addonSum = cfg && sel
    ? price - (cfg.volumes.find((v) => v.id === sel.volumeId)?.priceRub ?? cfg.priceRub) - (cfg.milk?.options.find((o) => o.id === sel.milkId)?.priceRub ?? 0)
    : 0

  const add = (payChannel?: PaymentChannel) => {
    if (!cfg || !sel || !check.ok) return
    const line = toCartLine(cfg, sel, quantity)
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
    const line = toCartLine(cfg, sel, quantity)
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
  const sizeLabel = volume?.label || (item ? formatSize(item.product) : null)
  const minVolumePrice = Math.min(...cfg.volumes.map((v) => v.priceRub))
  const values = scaleNutrition(cfg, quantity)
  const rows = nutritionRows(values)
  const methods = dir?.paymentMethods ?? { card: true, sbp: true }
  const channelLabel = channel === 'sbp' ? 'СБП' : 'Карта'

  return (
    <SheetShell label={cfg.name}>
      <div className="px-4" style={pad}>
        <div className="st-sheet__head !h-auto gap-3 py-1">
          <button type="button" onClick={() => nav(-1)} aria-label="Назад" className="st-icon-btn st-icon-btn--sm shrink-0">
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

        {(cfg.prepMinutes || sizeLabel) ? (
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] leading-5 text-ink-secondary">
            {sizeLabel ? <span className="num">{sizeLabel}</span> : null}
            {cfg.prepMinutes ? (
              <span className="inline-flex items-center gap-1.5">
                <Clock size={15} strokeWidth={1.75} />
                приготовим за · {cfg.prepMinutes} мин
              </span>
            ) : null}
          </p>
        ) : null}

        {cfg.description ? <p className="mt-2 text-[15px] leading-[20px] text-ink-secondary">{cfg.description}</p> : null}

        {rows.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Питательность">
            {rows.map((r) => (
              <span key={r.key} className="inline-flex items-baseline gap-1 rounded-full bg-white border border-line px-2.5 py-1 text-[13px] leading-4">
                <span className="font-semibold num text-ink">{formatNutritionValue(r.value, r.digits, r.unit)}</span>
                <span className="text-ink-secondary">{r.label}</span>
              </span>
            ))}
          </div>
        )}

        {cfg.volumes.length > 1 && (
          <section className="mt-5" aria-label="Объём">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label">Объём</h2>
              <span className="text-[13px] leading-4 text-ink-secondary">обязательно</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cfg.volumes.map((v) => {
                const active = sel.volumeId === v.id
                const surcharge = v.priceRub - minVolumePrice
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!v.available}
                    onClick={() => setSel({ ...sel, volumeId: v.id })}
                    className={`rounded-full min-h-[52px] px-4 text-[17px] leading-5 border-2 num transition-colors disabled:opacity-45 ${
                      active ? 'bg-white text-ink border-brand' : 'bg-white text-ink border-line active:bg-brand-tint'
                    }`}
                  >
                    {v.label || 'Стандарт'}
                    <span className={active ? 'text-brand' : 'text-ink-secondary'}>
                      {surcharge > 0 ? ` + ${surcharge} ₽` : ''}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {cfg.milk && cfg.milk.options.length > 0 && (
          <section className="mt-5" aria-label="Молоко">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label">Молоко</h2>
              <span className="text-[13px] leading-4 text-ink-secondary">обязательно</span>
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
                    className={`rounded-full min-h-[52px] px-4 py-1.5 text-[17px] leading-5 border-2 text-left transition-colors disabled:opacity-45 ${
                      active ? 'bg-white text-ink border-brand' : 'bg-white text-ink border-line active:bg-brand-tint'
                    }`}
                  >
                    <span className="block">{o.label}</span>
                    <span className={`block text-[12px] leading-4 num ${active ? 'text-brand' : 'text-ink-secondary'}`}>
                      {o.priceRub > 0 ? `+${o.priceRub} ₽` : '0 ₽'}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {cfg.choice && cfg.choice.options.length > 0 && (
          <section className="mt-5" aria-label={cfg.choice.title}>
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label">{cfg.choice.title}</h2>
              <span className="text-[13px] leading-4 text-ink-secondary">по желанию</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cfg.choice.options.map((o) => {
                const active = sel.choiceId === o.id
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSel({ ...sel, choiceId: o.id })}
                    className={`min-h-[52px] rounded-full px-4 text-[17px] leading-5 border-2 ${
                      active ? 'bg-white text-ink border-brand' : 'bg-white text-ink border-line'
                    }`}
                  >
                    {o.label}
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {sugarOptions.length > 0 && (
          <section className="mt-5" aria-label="Сахар">
            <h2 className="st-group__label">Сахар</h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                { id: null, label: 'Без сахара' },
                ...sugarOptions.map((o) => ({ id: o.id, label: o.name })),
              ].map((o) => {
                const active = o.id == null
                  ? sugarOptions.every((s) => !(sel.addons[s.id] ?? 0))
                  : !!(sel.addons[o.id] ?? 0)
                return (
                  <button
                    key={o.id ?? 'no-sugar'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (o.id == null) {
                        const next = { ...sel, addons: { ...sel.addons } }
                        for (const s of sugarOptions) delete next.addons[s.id]
                        setSel(next)
                        return
                      }
                      let next = sel
                      for (const s of sugarOptions) {
                        if (s.id !== o.id) next = bumpAddon(cfg, next, s.id, -(next.addons[s.id] ?? 0))
                      }
                      next = bumpAddon(cfg, next, o.id, active ? -1 : 1)
                      setSel(next)
                    }}
                    className={`min-h-[52px] rounded-full px-4 text-[17px] leading-5 border-2 ${
                      active ? 'bg-white text-ink border-brand' : 'bg-white text-ink border-line'
                    }`}
                  >
                    {o.label}
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {hasToppings ? (
          <section className="mt-5" aria-label="Топпинги">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="st-group__label">Топпинги</h2>
              <span className="text-[13px] leading-4 text-ink-secondary">по желанию</span>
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
                <span className="text-[15px] leading-5 text-ink truncate">
                  {addonCount > 0 ? `${addonCount} выбрано` : optionSummary(cfg)}
                </span>
              </span>
              <span className="text-[13px] leading-4 num text-ink-secondary shrink-0">
                {addonSum > 0 ? `+${addonSum} ₽` : 'от 0 ₽'}
              </span>
            </button>
          </section>
        ) : null}

        <section className="mt-5" aria-label="Количество">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="st-group__label">Количество</h2>
            <span className="text-[13px] leading-4 text-ink-secondary">{quantity} шт.</span>
          </div>
          <div className="mt-2 inline-flex items-center gap-4 rounded-full border border-line bg-white px-2 py-1">
            <button
              type="button"
              aria-label="Уменьшить количество"
              disabled={quantity <= 1}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              className="w-11 h-11 rounded-full bg-page flex items-center justify-center disabled:opacity-40"
            >
              <Minus size={18} strokeWidth={2} />
            </button>
            <span className="min-w-8 text-center text-[21px] leading-6 font-semibold num" aria-live="polite">{quantity}</span>
            <button
              type="button"
              aria-label="Увеличить количество"
              disabled={quantity >= 20}
              onClick={() => { hapticSyncOk(); setQuantity((q) => Math.min(20, q + 1)) }}
              className="w-11 h-11 rounded-full bg-brand text-white flex items-center justify-center disabled:opacity-40"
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

      <AddonsSheet cfg={cfg} sel={sel} visible={addonsOpen} onChange={setSel} onClose={() => setAddonsOpen(false)} />
      <PaymentMethodSheet
        open={payOpen}
        value={channel}
        methods={methods}
        totalLabel={formatPrice(total)}
        onSelect={setChannel}
        onClose={() => setPayOpen(false)}
        onPay={(c) => { setPayOpen(false); add(c) }}
      />

      {cartFeedback && (
        <div key={cartFeedback.id} className="cart-added-toast st-toast" role="status" aria-live="polite">
          <span className="cart-added-toast__icon" aria-hidden="true"><Check size={18} strokeWidth={2.5} /></span>
          <span className="cart-added-toast__copy">
            <span className="cart-added-toast__title">Добавлено в корзину</span>
            <span className="cart-added-toast__item">
              {cartFeedback.quantity > 1 ? `${cartFeedback.quantity} × ` : ''}{cartFeedback.name}
            </span>
          </span>
          <button type="button" className="cart-added-toast__action" onClick={() => nav('/cart')}>
            <ShoppingBag size={16} aria-hidden="true" />
            Корзина
          </button>
        </div>
      )}

      <div className="product-sheet__foot">
        <div className="guest-foot product-sheet__bar flex-col !items-stretch gap-2">
          {!lineKey && (
            <button
              type="button"
              onClick={() => setPayOpen(true)}
              className="w-full flex items-center justify-between text-[13px] leading-4 text-ink-secondary"
            >
              <span>Способ оплаты · <span className="text-ink font-medium">{channelLabel}</span></span>
              <span className="num">Итого <span className="text-ink font-semibold text-[17px]">{formatPrice(total)}</span></span>
            </button>
          )}
          {lineKey ? (
            <button type="button" onClick={() => add()} disabled={!check.ok || soldOut} className="st-price-btn min-w-0" style={{ height: 64 }}>
              <span className="text-[15px] leading-4 opacity-80">Сохранить</span>
              <Odometer className="st-price-btn__total whitespace-nowrap" value={formatPrice(total)} />
            </button>
          ) : (
            <div className="grid grid-cols-[1fr_1.45fr] gap-2">
              <button
                type="button"
                onClick={addToCart}
                disabled={!check.ok || soldOut}
                className="rounded-full bg-white border border-line text-ink disabled:opacity-45"
                style={{ height: 64, font: '500 17px/22px var(--font-ui)' }}
              >
                В корзину
              </button>
              <button
                type="button"
                onClick={() => add(channel)}
                disabled={!check.ok || soldOut}
                className="rounded-full text-white disabled:opacity-45"
                style={{ height: 64, background: 'var(--c-cta)', font: '500 17px/22px var(--font-ui)' }}
              >
                {channel === 'sbp' ? 'Оплатить с СБП' : 'Оплатить картой'} · {formatPrice(total)}
              </button>
            </div>
          )}
        </div>
      </div>
    </SheetShell>
  )
}

/** «Корица, сиропы, добавки» — подсказка, пока ничего не выбрано. */
function optionSummary(cfg: ProductConfig): string {
  const names = [
    ...(cfg.choice ? cfg.choice.options.map((o) => o.label) : []),
    ...(cfg.addons ?? []).map((g) => g.label),
  ]
  if (!names.length) return 'Топпинги'
  return names.slice(0, 3).join(', ')
}
