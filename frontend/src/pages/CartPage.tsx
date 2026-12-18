import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, Clock, MapPin, Minus, Plus, Ticket, Gift } from 'lucide-react'
import { useApp } from '../lib/app'
import { buildMenuItems, formatPrice, hoursLabel, storeHours, type MenuDirectory } from '../lib/menuModel'
import PaymentMethodSheet, { type PaymentChannel } from '../components/order/PaymentMethodSheet'
import PayConfirmSheet from '../components/order/PayConfirmSheet'
import QrPaySheet from '../components/QrPaySheet'
import {
  clearCart,
  createOrder,
  getPreorder,
  lineChoices,
  loadCart,
  payPreorder,
  getCloudCart,
  saveCart,
  saveOrderRef,
  saveOrderTemplate,
  type CartLine,
  type OrderOut,
} from '../lib/preorderApi'
import { OrderQrScreen } from '../components/order/OrderQrScreen'
import { useActiveOrder } from '../lib/useActiveOrder'
import { banLeftSec, banText } from '../lib/orderBanner'
import { benefitLabel, fetchQuote, type BenefitChoice, type QuoteResponse } from '../lib/menuConfig'
import { useNow } from '../lib/useNow'
import { usePwaUpdateBlock } from '../lib/usePwaUpdate'
import { getStored, setStored, removeStored } from '../lib/storage'
import { track } from '../lib/analytics'

/**
 * Состав заказа отдельным экраном (как в макете): точка выдачи, бонусы, строки с составом,
 * «Изменить»/«Удалить», итог и отправка в кофейню.
 *
 * Бонусы PWA не списывает — касса применяет их при оплате; здесь только показываем, что доступно.
 */
export default function CartPage() {
  usePwaUpdateBlock('cart')
  const [params] = useSearchParams()
  const queryChannel = params.get('pay')
  const payChannel: 'card' | 'sbp' | null = queryChannel === 'card' || queryChannel === 'sbp' ? queryChannel : null
  const nav = useNavigate()
  const { dir: rawDir, me, online } = useApp()
  const dir = rawDir as MenuDirectory | null
  const [lines, setLines] = useState<CartLine[]>(() => loadCart())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [blockNote, setBlockNote] = useState<string | null>(null)
  const [templateNote, setTemplateNote] = useState<string | null>(null)
  const [placed, setPlaced] = useState<{ orderId: string; qrPayload: string | null; order: OrderOut } | null>(null)
  /** Возврат с оплаты ЮKassa (`/cart?order=<id>`): показываем заказ и его статус. */
  const [resumeId, setResumeId] = useState<string | null>(null)
  const [payBusy, setPayBusy] = useState(false)
  const [channel, setChannel] = useState<PaymentChannel>(payChannel ?? 'sbp')
  const [methodOpen, setMethodOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [qrPayOpen, setQrPayOpen] = useState(false)
  const [benefit, setBenefit] = useState<BenefitChoice>(null)
  const [quote, setQuote] = useState<QuoteResponse | null>(null)
  const [quoteErr, setQuoteErr] = useState<string | null>(null)
  const { order: activeOrder, bannedUntil, refresh: refreshOrder } = useActiveOrder()
  const clock = useNow(30_000)
  const banLeft = banLeftSec(bannedUntil, clock)

  const storeId = useMemo(() => {
    try { return Number(getStored('sc_store_id')) || null } catch { return null }
  }, [])
  const store = dir?.stores.find((s) => s.id === storeId) ?? null
  const hours = store ? storeHours(store) : null

  const update = useCallback((next: CartLine[]) => {
    setLines(next)
    if (next.length) saveCart(next)
    else clearCart()
  }, [])

  useEffect(() => {
    if (loadCart().length > 0) return
    let alive = true
    void getCloudCart().then((cloud) => {
      if (!alive || !cloud?.lines?.length) return
      if (cloud.storeId) setStored('sc_store_id', String(cloud.storeId))
      saveCart(cloud.lines)
      setLines(cloud.lines)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (!lines.length && !placed) setError(null)
  }, [lines.length, placed])

  // ЮKassa вернула гостя на `/cart?order=<id>&paid=1`: открываем статус заказа.
  // Адрес чистим, чтобы обновление страницы не открывало экран повторно с пустой корзиной.
  useEffect(() => {
    let id = ''
    try {
      const u = new URL(window.location.href)
      id = u.searchParams.get('order') || ''
      if (id) {
        u.searchParams.delete('order')
        u.searchParams.delete('paid')
        window.history.replaceState({}, '', u.toString())
      }
    } catch { /* старый браузер — просто не резюмируем */ }
    if (!id) return
    setResumeId(id)
    saveOrderRef({ orderId: id })
    // Черновик мог остаться без состава в памяти — заказ целиком есть на сервере.
    void getPreorder(id).catch(() => null)
  }, [])

  // Серверный расчёт: сумма, скидка по бонусу и подпись, которую примет создание заказа.
  useEffect(() => {
    if (!storeId || !lines.length) { setQuote(null); return }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    let alive = true
    const t = setTimeout(() => {
      void fetchQuote(
        storeId,
        lines.map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          volumeId: l.volumeId ?? null,
          // Молоко и платные добавки влияют на сумму — считаем их на сервере, а не на клиенте.
          modifiers: (l.modifiers ?? []).filter((m) => m.groupKey !== 'choice').map((m) => ({ modifierId: String(m.modifierId) })),
          // Обязательный выбор (корица) едет отдельно: он не должен менять сумму.
          choices: lineChoices(l),
        })),
        benefit,
      ).then((r) => {
        if (!alive) return
        if (r.ok) { setQuote(r); setQuoteErr(null) }
        else {
          setQuoteErr(r.message || 'Не удалось пересчитать корзину')
          // Бонус мог устареть (ваучер истёк) — снимаем выбор, чтобы не обещать скидку.
          if (r.error === 'benefit_stale' || r.error === 'benefit_not_available') setBenefit(null)
        }
      })
    }, 150)
    return () => { alive = false; clearTimeout(t) }
  }, [storeId, lines, benefit])

  const total = lines.reduce((s, l) => s + l.unitPriceEstimate * l.quantity, 0)
  const count = lines.reduce((s, l) => s + l.quantity, 0)
  const blocked = activeOrder != null || banLeft > 0 || !store || !online

  const methods = dir?.paymentMethods ?? { card: true, sbp: true }
  const channelValue: PaymentChannel = methods[channel] ? channel : methods.card ? 'card' : 'sbp'
  const channelLabel = channelValue === 'sbp' ? 'СБП' : 'Карта'
  const payLabel = channelValue === 'sbp' ? 'Оплатить с СБП' : 'Оплатить картой'
  const priceLabel = formatPrice(quote ? quote.total : total)

  // Самое долгое приготовление в заказе — его обещаем гостю перед оплатой.
  const prepMinutes = useMemo(() => {
    if (!dir || !lines.length) return null
    const items = buildMenuItems(dir)
    const mins = lines.map((l) => items.find((i) => String(i.product.id) === l.productId)?.product.prepMinutes ?? 0)
    const longest = Math.max(0, ...mins)
    return longest > 0 ? longest : null
  }, [dir, lines])

  const bump = (key: string, delta: number) => {
    update(
      lines
        .map((l) => (l.key === key ? { ...l, quantity: Math.max(0, Math.min(99, l.quantity + delta)) } : l))
        .filter((l) => l.quantity > 0),
    )
  }

  async function submit(mode: 'cash' | 'online' | 'channel', selected?: PaymentChannel) {
    if (!store || !lines.length) return
    setConfirmOpen(false)
    setMethodOpen(false)
    setBusy(true)
    setError(null)
    setBlockNote(null)
    track('start_checkout')
    const r = await createOrder({
      storeId: store.id,
      cardId: me?.cardCode ? String(me.cardCode) : null,
      items: lines.map((l) => ({
        productId: l.productId,
        quantity: l.quantity,
        volumeId: l.volumeId,
        // Только выбор: цену и название добавки считает сервер — клиентская цена не истина.
        modifiers: l.modifiers
          .filter((m) => m.groupKey !== 'choice')
          .map((m) => ({
            groupKey: m.groupKey,
            modifierId: m.modifierId,
          })),
        choices: lineChoices(l),
      })),
      quoteToken: quote?.quoteToken ?? null,
      paymentChannel: mode === 'channel' ? (selected ?? payChannel) : null,
    })
    setBusy(false)
    if (!r.ok) {
      if (r.error === 'active_order_exists') {
        setBlockNote('У вас уже есть активный заказ — сначала заберите его.')
        await refreshOrder()
        return
      }
      if (r.error === 'preorder_banned') {
        setBlockNote(r.message || 'Новый заказ пока недоступен: прошлый не был забран и оплачен.')
        await refreshOrder()
        return
      }
      setError(r.message || 'Не удалось отправить заказ')
      return
    }
    track('order_created', { mode })
    saveOrderRef({ orderId: r.order.id, qrPayload: r.qrPayload })
    update([])
    void refreshOrder()
    // Онлайн: заказ создан черновиком, дальше гость платит на стороне ЮKassa.
    if (mode === 'online' && dir?.onlinePayments) {
      setPayBusy(true)
      track('pay_started')
      const pay = await payPreorder(r.order.id)
      setPayBusy(false)
      if (pay.ok && pay.free) {
        // Бонусы покрыли заказ целиком — платить нечего, заказ уже принят.
        setPlaced({ orderId: r.order.id, qrPayload: r.qrPayload, order: pay.order ?? r.order })
        void refreshOrder()
        return
      }
      if (pay.ok && pay.confirmationUrl) {
        window.location.assign(pay.confirmationUrl)
        return
      }
      // Платёж не начался: заказ остался черновиком, гость может повторить или оплатить на кассе.
      setPlaced({ orderId: r.order.id, qrPayload: r.qrPayload, order: r.order })
      setError(pay.ok ? 'Не удалось открыть оплату — попробуйте ещё раз' : pay.message)
      return
    }
    setPlaced({ orderId: r.order.id, qrPayload: r.qrPayload, order: r.order })
  }

  const saveTemplate = async () => {
    if (!store || !lines.length || !storeId) return
    setTemplateNote(null)
    const items = lines.map((l) => ({
      productId: l.productId, quantity: l.quantity, volumeId: l.volumeId,
      modifiers: l.modifiers.filter((m) => m.groupKey !== 'choice').map((m) => ({ groupKey: m.groupKey, modifierId: m.modifierId })),
      choices: lineChoices(l),
    }))
    const tpl = await saveOrderTemplate({ name: 'Любимый заказ', storeId, items, cart: lines })
    setTemplateNote(tpl ? 'Заказ сохранён в любимые' : 'Не удалось сохранить шаблон')
  }

  const pad = { paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }
  const available = quote?.available ?? null

  return (
    <main className="pb-44">
      <div className="px-4" style={pad}>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => nav('/')}
            aria-label="Назад"
            className="st-icon-btn st-icon-btn--sm shrink-0"
          >
            <ArrowLeft size={18} strokeWidth={1.75} />
          </button>
          <h1 className="text-[32px] leading-[38px] font-semibold text-ink tracking-[-0.02em]">Корзина</h1>
        </div>
        <section className="mt-3 rounded-2xl bg-brand-tint px-3.5 py-3">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 shrink-0 rounded-full bg-white text-brand flex items-center justify-center" aria-hidden="true">
              <MapPin size={19} strokeWidth={2} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[12px] leading-4 font-medium text-ink-secondary">Заказ приготовят здесь</p>
              <p className="text-[17px] leading-[22px] font-semibold text-ink">
                {store ? store.name : 'Кофейня не выбрана'}
              </p>
              {store?.address ? <p className="text-[13px] leading-[18px] text-ink-secondary">{store.address}</p> : null}
              {hours ? <p className="text-[12px] leading-4 text-ink-secondary">{hoursLabel(hours)}</p> : null}
            </div>
            <button
              type="button"
              onClick={() => nav('/pick-store?from=cart')}
              className="shrink-0 text-[13px] font-semibold text-brand underline"
            >
              Изменить
            </button>
          </div>
          {prepMinutes && prepMinutes > 0 ? (
            <p className="mt-2.5 inline-flex items-center gap-1.5 text-[13px] leading-[18px] font-medium text-ink">
              <Clock size={15} strokeWidth={2} aria-hidden="true" />
              Приготовим за {prepMinutes} мин
            </p>
          ) : null}
        </section>

        {lines.length > 0 && (available?.gift || (available?.vouchers.length ?? 0) > 0 || (available?.cashbackRub ?? 0) > 0) && (
          <section className="mt-2 rounded-2xl border border-line bg-white px-3.5 py-3">
            <p className="text-[13px] leading-4 font-medium text-ink-secondary">Скидки и бонусы</p>
            <div className="mt-2 space-y-1.5">
              <BenefitRow
                active={benefit == null}
                icon={<span className="w-5" />}
                title="Без бонуса"
                hint=""
                onClick={() => setBenefit(null)}
              />
              {available?.gift && (
                <BenefitRow
                  active={benefit?.kind === 'gift'}
                  icon={<Gift size={16} strokeWidth={1.75} className="text-brand" aria-hidden="true" />}
                  title="Подарок — 6-й стакан"
                  hint={quote?.benefit?.kind === 'gift' ? `−${quote.benefit.amountRub} ₽` : ''}
                  onClick={() => setBenefit({ kind: 'gift' })}
                />
              )}
              {available?.vouchers.map((v) => (
                <BenefitRow
                  key={v.id}
                  active={benefit?.kind === 'voucher' && benefit.voucherId === v.id}
                  icon={<Ticket size={16} strokeWidth={1.75} className="text-brand" aria-hidden="true" />}
                  title={v.title}
                  hint={v.kind === 'p' ? `−${v.value}%` : `−${v.value} ₽`}
                  onClick={() => setBenefit({ kind: 'voucher', voucherId: v.id })}
                />
              ))}
              {(available?.cashbackRub ?? 0) > 0 && (
                <BenefitRow
                  active={benefit?.kind === 'cashback'}
                  icon={<span className="w-5 text-[12px] font-semibold text-brand">₽</span>}
                  title={`Кэшбэк ${available?.cashbackRub} ₽`}
                  hint=""
                  onClick={() => setBenefit({ kind: 'cashback' })}
                />
              )}
            </div>
            <p className="mt-1.5 text-[12px] leading-4 text-ink-secondary">
              Одно правило за раз. Финально применяет касса при оплате.
            </p>
            {quoteErr && <p className="mt-1 text-[12px] leading-4 text-bad">{quoteErr}</p>}
          </section>
        )}

        <ul className="mt-3 space-y-2">
          {lines.map((l) => (
            <li key={l.key} className="rounded-2xl border border-line bg-white px-3.5 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[19px] leading-6 text-ink truncate">{l.name}</p>
                  {l.configText && l.configText !== l.name ? (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {l.configText.split(/,\s*/).filter(Boolean).map((t) => (
                        <span key={t} className="st-tag st-tag--sm">{t}</span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <span className="text-[21px] leading-6 font-medium num text-ink whitespace-nowrap">
                  {formatPrice(l.unitPriceEstimate * l.quantity)}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Меньше: ${l.name}`}
                    onClick={() => bump(l.key, -1)}
                    className="w-11 h-11 rounded-full border border-line bg-white flex items-center justify-center"
                  >
                    <Minus size={16} strokeWidth={2} />
                  </button>
                  <span className="w-8 text-center text-[17px] num">{l.quantity}</span>
                  <button
                    type="button"
                    aria-label={`Больше: ${l.name}`}
                    onClick={() => bump(l.key, 1)}
                    className="w-11 h-11 rounded-full border border-line bg-white flex items-center justify-center"
                  >
                    <Plus size={16} strokeWidth={2} />
                  </button>
                </div>
                <div className="flex items-center gap-3 text-[13px] leading-4">
                  <button type="button" onClick={() => nav(`/menu/${l.productId}?line=${encodeURIComponent(l.key)}`)} className="font-semibold text-brand underline">
                    Изменить
                  </button>
                  <button type="button" onClick={() => update(lines.filter((x) => x.key !== l.key))} className="font-semibold text-ink-secondary underline">
                    Удалить
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>

        {!lines.length && (
          <div className="mt-4 rounded-2xl border border-line bg-white px-4 py-6 text-center">
            <p className="text-[17px] leading-[22px] font-semibold text-ink">Корзина пуста</p>
            <p className="mt-1 text-[13px] leading-[18px] text-ink-secondary">Добавьте напиток или еду из меню.</p>
            <button type="button" onClick={() => nav('/')} className="btn min-h-11 mt-3 px-5">В меню</button>
          </div>
        )}

        {lines.length > 0 && (
          <section className="mt-3 rounded-2xl border border-line bg-white px-3.5 py-3">
            <div className="flex items-center justify-between text-[14px] leading-5 text-ink-secondary">
              <span>Позиции</span>
              <span className="num">{count}</span>
            </div>
            {quote && quote.discount > 0 && (
              <div className="mt-1 flex items-center justify-between text-[13px] leading-5 text-ok">
                <span>{benefitLabel(quote.autoBenefit ?? quote.benefit)}</span>
                <span className="num">−{formatPrice(quote.discount)}</span>
              </div>
            )}
            <div className="mt-1.5 flex items-baseline justify-between gap-3">
              <span className="text-[17px] leading-[22px] font-semibold text-ink">
                {quote && quote.discount > 0 ? 'Итого со скидкой' : 'Итого — оценка'}
              </span>
              <span className="font-display text-[21px] leading-7 font-semibold num text-ink">
                {formatPrice(quote ? quote.total : total)}
              </span>
            </div>
          </section>
        )}

        {lines.length > 0 && (
          <div className="mt-3 flex justify-center">
            <button type="button" onClick={() => void saveTemplate()} className="text-[13px] font-semibold text-brand underline">
              Сохранить как любимый заказ
            </button>
          </div>
        )}
        {templateNote && <p className="mt-1 text-center text-[12px] text-ink-secondary">{templateNote}</p>}

        {lines.length > 0 && store && (
          <div className="mt-3 flex justify-center">
            <button type="button" onClick={() => setQrPayOpen(true)} className="text-[13px] font-semibold text-brand underline">
              Показать QR для оплаты на кассе
            </button>
          </div>
        )}
        {store && storeId != null && <QrPaySheet open={qrPayOpen} storeId={storeId} amountRub={quote ? quote.total : total} onClose={() => setQrPayOpen(false)} />}

        <p className="mt-3 text-[12px] leading-[18px] text-ink-secondary text-center">
          Финальная цена и чек — на кассе. После создания QR состав не меняется.
        </p>
        {banLeft > 0 && (
          <div role="status" className="mt-2 rounded-2xl bg-warn-bg text-warn px-3.5 py-2.5 text-[13px] leading-[18px]">
            {`Прошлый заказ не был забран и оплачен. Новый заказ будет доступен через ${banText(banLeft)}.`}
          </div>
        )}
        {activeOrder && (
          <div role="status" className="mt-2 rounded-2xl bg-warn-bg text-warn px-3.5 py-2.5 text-[13px] leading-[18px]">
            У вас уже есть активный заказ — сначала заберите его.
          </div>
        )}
        {blockNote && (
          <div role="status" className="mt-2 rounded-2xl bg-warn-bg text-warn px-3.5 py-2.5 text-[13px] leading-[18px]">{blockNote}</div>
        )}
        {error && <p role="alert" className="mt-2 text-[13px] leading-[18px] text-bad text-center">{error}</p>}
        {!online && (
          <p role="status" className="mt-2 text-[13px] leading-[18px] text-ink-secondary text-center">
            Нет сети — заказ можно отправить, когда появится соединение.
          </p>
        )}
      </div>

      {lines.length > 0 && (
        <div
          className="fixed left-0 right-0 max-w-[520px] mx-auto px-4 z-40 space-y-2"
          style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
        >
          {dir?.onlinePayments ? (
            <>
              <button
                type="button"
                onClick={() => void submit('online')}
                disabled={busy || payBusy || blocked}
                className="guest-cta"
              >
                {busy || payBusy ? 'Открываем оплату…' : `Оплатить онлайн${total > 0 ? ` · ${formatPrice(total)}` : ''}`}
              </button>
              <button
                type="button"
                onClick={() => void submit('cash')}
                disabled={busy || payBusy || blocked}
                className="w-full rounded-full bg-white text-[color:var(--c-fg-ink)] border border-line disabled:opacity-60"
                style={{ minHeight: 56, font: '500 17px/22px var(--font-ui)' }}
              >
                Оплатить на кассе
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-white px-3.5 py-2.5 shadow-card">
                <button
                  type="button"
                  onClick={() => setMethodOpen(true)}
                  className="inline-flex min-w-0 items-center gap-1.5 text-[14px] leading-5 text-ink"
                >
                  <span className="text-ink-secondary">Способ оплаты</span>
                  <span className="font-semibold">{channelLabel}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </button>
                <span className="flex items-baseline gap-1.5">
                  <span className="text-[13px] leading-4 text-ink-secondary">Итого</span>
                  <span className="num text-[20px] leading-6 font-semibold text-ink">{priceLabel}</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                disabled={busy || payBusy || blocked}
                className="guest-cta"
              >
                {busy ? 'Создаём заказ…' : `${payLabel}${total > 0 ? ` · ${priceLabel}` : ''}`}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => nav('/')}
            className="w-full rounded-full bg-white text-[color:var(--c-fg-ink)]"
            style={{ minHeight: 56, font: '500 19px/24px var(--font-ui)', boxShadow: '0 1px 2px rgba(0,0,0,.06)' }}
          >
            Добавить ещё
          </button>
        </div>
      )}

      <PaymentMethodSheet
        open={methodOpen}
        value={channelValue}
        methods={methods}
        totalLabel={priceLabel}
        onSelect={(next) => { setChannel(next); setMethodOpen(false) }}
        onClose={() => setMethodOpen(false)}
        onPay={(next) => { setChannel(next); setMethodOpen(false); setConfirmOpen(true) }}
      />

      <PayConfirmSheet
        open={confirmOpen}
        storeName={store?.name ?? null}
        storeAddress={store?.address ?? null}
        prepMinutes={prepMinutes}
        itemCount={count}
        totalLabel={priceLabel}
        channel={channelValue}
        methods={methods}
        busy={busy || payBusy}
        onChangeChannel={setChannel}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void submit('channel', channelValue)}
      />

      {(placed || resumeId) && (
        <OrderQrScreen
          orderId={placed?.orderId ?? String(resumeId)}
          qrPayload={placed?.qrPayload ?? null}
          initial={placed?.order}
          onStatusChange={() => void refreshOrder()}
          onClose={() => { setPlaced(null); setResumeId(null); void refreshOrder() }}
          onOpenLoyalty={() => { setPlaced(null); setResumeId(null); nav('/') }}
        />
      )}
    </main>
  )
}

/** Строка выбора бонуса: радио-стиль, крупная зона нажатия. */
function BenefitRow({
  active,
  icon,
  title,
  hint,
  onClick,
}: {
  active: boolean
  icon: React.ReactNode
  title: string
  hint?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`w-full flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
        active ? 'border-brand bg-brand-tint/40' : 'border-line bg-white'
      }`}
    >
      <span
        className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
          active ? 'border-brand bg-brand text-white' : 'border-line text-transparent'
        }`}
        aria-hidden="true"
      >
        <Check size={13} strokeWidth={3} />
      </span>
      <span className="shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 text-[14px] leading-5 text-ink truncate">{title}</span>
      {hint ? <span className="shrink-0 text-[13px] leading-4 num text-ink-secondary">{hint}</span> : null}
    </button>
  )
}
