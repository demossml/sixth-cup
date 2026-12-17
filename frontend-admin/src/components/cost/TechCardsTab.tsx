/**
 * F5: вкладка «Техкарты» — список с бейджами и редактор карты.
 *
 * Двунаправленный ввод: брутто + % потерь, либо брутто + нетто, либо брутто + выход.
 * Правки уходят на сервер целиком (PUT), версии — отдельной кнопкой.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Drawer,
  EmptyState,
  ErrorBox,
  Field,
  Input,
  Select,
  Skeleton,
  Spinner,
  cx,
  useToast,
} from '../../ui/kit'
import { Plus, RefreshCw, Search, Trash2, Layers, ArrowLeft, History, Sparkles, Copy, Printer, Upload } from 'lucide-react'

import {
  costApi,
  type CardLine,
  type CardListItem,
  type CardPayload,
  type CardKind,
  type CostItem,
  type PortionMode,
  type RetailMode,
  type TechCard,
  type Unit,
  type WriteOffMode,
} from '../../lib/costApi'
import { api } from '../../api/client'
import {
  RETAIL_MODE_LABELS,
  foodCostPercent,
  marginRub,
  priceFromMarkup,
  resolveRetailPrice,
} from '../../lib/retailPrice'
import TechCardWorkbookImport from './TechCardWorkbookImport'
import {
  COST_SOURCE_LABELS,
  KIND_LABELS,
  OVERHEAD_KIND_LABELS,
  UNIT_LABELS,
  WRITE_OFF_LABELS,
  lineCostRub,
  lineNumbers,
  money,
  pct,
} from '../../lib/costMath'

type DraftLine = {
  key: string
  stockItemId: number | null
  childCardId: number | null
  qtyBrutto: number
  lossColdPct: number
  lossHotPct: number
  nettoInput: number | null
  yieldInput: number | null
  lineRole: 'base' | 'optional'
  priceMode: 'auto' | 'manual'
  manualUnitCostKop: number | null
}

const key = () => Math.random().toString(36).slice(2, 9)

function isEspressoCardName(name: string): boolean {
  const normalized = name.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, '')
  return normalized === 'espresso' || normalized === 'эспрессо'
}

function draftFromLine(l: CardLine): DraftLine {
  return {
    key: key(),
    stockItemId: l.stockItemId,
    childCardId: l.childCardId,
    qtyBrutto: l.qtyBrutto,
    lossColdPct: l.lossColdPct,
    lossHotPct: l.lossHotPct,
    nettoInput: null,
    yieldInput: null,
    lineRole: l.lineRole,
    priceMode: l.priceMode ?? 'auto',
    manualUnitCostKop: l.manualUnitCostKop ?? null,
  }
}

function draftPayload(lines: DraftLine[]): CardPayload['lines'] {
  return lines.map((l) => {
    const n = lineNumbers({
      brutto: l.qtyBrutto,
      lossColdPct: l.lossColdPct,
      lossHotPct: l.lossHotPct,
      netto: l.nettoInput,
      yieldQty: l.yieldInput,
    })
    return {
      stockItemId: l.stockItemId,
      childCardId: l.childCardId,
      qtyBrutto: l.qtyBrutto,
      lossColdPct: n.lossColdPct,
      lossHotPct: n.lossHotPct,
      lineRole: l.lineRole,
      priceMode: l.priceMode,
      manualUnitCostKop: l.priceMode === 'manual' ? l.manualUnitCostKop : null,
    }
  })
}

export default function TechCardsTab({
  onOpenSignals,
  onOpenOverheads,
  initialCardId,
}: {
  onOpenSignals?: () => void
  /** Переход во вкладку «Расходы»: аренда, зарплата, электричество, налоги. */
  onOpenOverheads?: () => void
  /** Открыть конкретную карту сразу (переход из «Сигналов»). */
  initialCardId?: number
}) {
  const toast = useToast()
  const [list, setList] = useState<CardListItem[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [q, setQ] = useState('')
  const [problemsOnly, setProblemsOnly] = useState(false)
  const [editing, setEditing] = useState<number | 'new' | null>(initialCardId ?? null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [totals, setTotals] = useState<{ cards: number; problems: number; withoutProduct: number } | null>(null)
  const [linking, setLinking] = useState(false)

  const load = useCallback(() => {
    setError(null)
    costApi
      .cards({ q: q, problems: problemsOnly })
      .then((r) => {
        setList(r.cards)
        setTotals(r.totals)
      })
      .catch((e) => setError(e instanceof Error ? e : new Error('Не удалось загрузить техкарты')))
  }, [q, problemsOnly])

  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  if (editing != null) {
    return (
      <TechCardEditor
        cardId={editing}
        onOpenOverheads={onOpenOverheads}
        onClose={() => {
          setEditing(null)
          load()
        }}
      />
    )
  }

  /** Меню — необязательное. Связываем по точному названию; спорные остаются человеку. */
  const linkByNames = async () => {
    setLinking(true)
    try {
      const plan = await api<{
        applied: number
        matched: { cardName: string; productName: string }[]
        unresolved: { cardName: string; reason: string }[]
      }>('/cost/tech-cards/link-products?dry=0', { method: 'POST', body: {} })
      if (plan.matched.length) {
        toast.push(
          `Связано ${plan.matched.length}${plan.unresolved.length ? `, вручную: ${plan.unresolved.length}` : ''}`,
          plan.unresolved.length ? 'neutral' : 'ok',
        )
      } else {
        toast.push('Однозначных совпадений нет — привяжите товар в карте вручную', 'neutral')
      }
      load()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось связать карты', 'bad')
    } finally {
      setLinking(false)
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-tertiary" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти техкарту" className="pl-8" aria-label="Поиск техкарты" />
        </div>
        <Button variant={problemsOnly ? 'primary' : 'secondary'} onClick={() => setProblemsOnly((v) => !v)}>
          Только проблемные
        </Button>
        <Button variant="secondary" onClick={load} aria-label="Обновить список">
          <RefreshCw size={14} />
        </Button>
        <Button onClick={() => setEditing('new')}>
          <Plus size={14} /> Новая карта
        </Button>
        <Button variant="secondary" onClick={() => setBulkOpen(true)}>
          <Copy size={14} /> Заменить ингредиент
        </Button>
        <Button variant="secondary" onClick={() => setImportOpen(true)}>
          <Upload size={14} /> Импорт Excel
        </Button>
      </div>

      {error && <ErrorBox message={error.message} />}
      {!list && !error && <Skeleton />}

      {totals && totals.withoutProduct > 0 && (
        <div className="mb-3">
          <Banner tone="warn">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1">
                {totals.withoutProduct} карт без товара каталога: фудкост и маржа считаются по цене в карте,
                а не по меню. Можно связать по названию — однозначные совпадения подтянутся сами.
              </span>
              <Button variant="secondary" loading={linking} onClick={() => void linkByNames()}>
                Связать по названию
              </Button>
            </div>
          </Banner>
        </div>
      )}

      {list && list.length === 0 && (
        <EmptyState
          title="Техкарт пока нет"
          text="Заведите карту на блюдо или заготовку — себестоимость посчитается из склада."
          action={<Button onClick={() => setEditing('new')}>Новая карта</Button>}
        />
      )}

      <div className="grid gap-2">
        {(list ?? []).map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setEditing(c.id)}
            className={cx(
              'flex w-full flex-col gap-1 rounded-xl border p-3 text-left transition hover:border-brand/40 hover:shadow-soft',
              c.importReviewCount > 0 ? 'border-amber-300 bg-amber-50/60' : 'border-line bg-white',
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-ink">{c.name}</span>
              <Badge tone="neutral">{KIND_LABELS[c.kind] ?? c.kind}</Badge>
              {c.status === 'draft' && <Badge tone="warn">черновик</Badge>}
              {c.importReviewCount > 0 && <Badge tone="brand">Проверить импорт · {c.importReviewCount}</Badge>}
              {c.version && <span className="text-[12px] text-ink-tertiary">версия от {new Date(c.version.validFrom).toLocaleDateString('ru-RU')}</span>}
              <span className="ml-auto text-sm font-semibold">
                {money(c.portionMode === 'whole_batch' ? c.costRub : c.costPerUnitRub)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[12px] text-ink-secondary">
              <span>{c.portionMode === 'whole_batch' ? 'партия' : 'норма'}: {c.outputQty} {UNIT_LABELS[c.outputUnit]}</span>
              <span>цена: {money(c.retailRub)}</span>
              {c.productName && <span>товар: {c.productName}</span>}
              <span className={cx(c.foodCostPct != null && c.foodCostPct > 35 ? 'text-bad' : '')}>фудкост: {pct(c.foodCostPct)}</span>
              <span>маржа: {money(c.marginRub)}</span>
              <span>строк: {c.linesCount}</span>
              {c.insights.length > 0 && (
                <span className="flex flex-wrap gap-1">
                  {c.insights.map((i) => (
                    <Badge key={i.code} tone={i.tone === 'bad' ? 'bad' : 'warn'}>
                      {i.text}
                    </Badge>
                  ))}
                </span>
              )}
            </div>
          </button>
        ))}
      </div>

      {onOpenSignals && (
        <div className="mt-4">
          <Button variant="secondary" onClick={onOpenSignals}>
            <Sparkles size={14} /> Все сигналы по картам
          </Button>
        </div>
      )}

      <BulkReplaceDrawer open={bulkOpen} onClose={() => { setBulkOpen(false); load() }} />
      {importOpen && (
        <TechCardWorkbookImport
          onClose={() => setImportOpen(false)}
          onSaved={(result) => {
            setImportOpen(false)
            load()
            const created = result.cards.filter((card) => card.changeKind === 'created').length
            const updated = result.cards.length - created
            toast.push(`Сохранено: новых карт ${created}, обновлено ${updated}. Изменённые карты отмечены для проверки.`, 'ok')
          }}
        />
      )}
    </div>
  )
}

/* ─────────────────────────── редактор карты ─────────────────────────── */

function TechCardEditor({
  cardId,
  onClose,
  onOpenOverheads,
}: {
  cardId: number | 'new'
  onClose: () => void
  onOpenOverheads?: () => void
}) {
  const toast = useToast()
  const isNew = cardId === 'new'
  const [card, setCard] = useState<TechCard | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<CardKind>('dish')
  const [outputQty, setOutputQty] = useState(1)
  const [outputUnit, setOutputUnit] = useState<Unit>('pcs')
  const [portionMode, setPortionMode] = useState<PortionMode>('proportional')
  const [writeOffMode, setWriteOffMode] = useState<WriteOffMode>('ingredients')
  const [productId, setProductId] = useState<number | ''>('')
  const [products, setProducts] = useState<{ id: number; name: string; price?: number }[]>([])
  const [createProductOpen, setCreateProductOpen] = useState(false)
  const [newProductName, setNewProductName] = useState('')
  const [newProductPrice, setNewProductPrice] = useState('')
  const [creatingProduct, setCreatingProduct] = useState(false)
  const [retail, setRetail] = useState<number | ''>('')
  const [retailMode, setRetailMode] = useState<RetailMode>('catalog')
  const [markupPct, setMarkupPct] = useState<number>(300)
  const [methodText, setMethodText] = useState('')
  const [lines, setLines] = useState<DraftLine[]>([])
  const [items, setItems] = useState<CostItem[]>([])
  const [semiCards, setSemiCards] = useState<CardListItem[]>([])
  const [picker, setPicker] = useState<false | 'item' | 'semi'>(false)
  const [busy, setBusy] = useState(false)
  const [unlinkBusy, setUnlinkBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [usage, setUsage] = useState<{ cardId: number; name: string; qty: number; costPerUnitRub: number | null }[] | null>(null)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [newVersionDate, setNewVersionDate] = useState('')

  useEffect(() => {
    costApi.items().then((r) => setItems(r.items)).catch(() => setItems([]))
    costApi.cards()
      .then((r) => setSemiCards(r.cards.filter((candidate) => candidate.kind === 'semi' || isEspressoCardName(candidate.name))))
      .catch(() => setSemiCards([]))
    api<{ products: { id: number; name: string }[] }>('/products')
      .then((r) => setProducts(r.products ?? []))
      .catch(() => setProducts([]))
  }, [])

  useEffect(() => {
    if (isNew) return
    costApi
      .card(cardId as number)
      .then(({ card }) => {
        setCard(card)
        setName(card.name)
        setKind(card.kind)
        setOutputQty(card.outputQty)
        setOutputUnit(card.outputUnit)
        setPortionMode(card.portionMode ?? 'proportional')
        setWriteOffMode(card.writeOffMode)
        setProductId(card.productId ?? '')
        setRetail(card.retailPriceRub ?? '')
        setRetailMode(card.retailMode ?? 'catalog')
        setMarkupPct(card.markupPct ?? 300)
        setMethodText(card.methodText ?? '')
        setLines(card.lines.map(draftFromLine))
      })
      .catch((e) => setError(e instanceof Error ? e : new Error('Карта не загрузилась')))
  }, [cardId, isNew])

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const semiById = useMemo(() => new Map(semiCards.map((s) => [s.id, s])), [semiCards])

  /** Цена товара каталога: сервер считает фудкост/маржу именно от неё. */
  const catalogPrice = typeof productId === 'number' ? products.find((p) => p.id === productId)?.price ?? null : null

  /** Локальный расчёт строк и итогов: сервер пересчитает то же самое после сохранения. */
  const computed = useMemo(() => {
    let total = 0
    let missing = false
    const rows = lines.map((l) => {
      const n = lineNumbers({ brutto: l.qtyBrutto, lossColdPct: l.lossColdPct, lossHotPct: l.lossHotPct, netto: l.nettoInput, yieldQty: l.yieldInput })
      let cost: number | null = null
      if (l.childCardId) {
        const childCard = semiById.get(l.childCardId)
        if (childCard?.portionMode === 'whole_batch') {
          cost = childCard.costRub != null
            ? Math.ceil(l.qtyBrutto / childCard.outputQty) * childCard.costRub
            : null
        } else {
          cost = childCard?.costPerUnitRub != null ? l.qtyBrutto * childCard.costPerUnitRub : null
        }
      } else if (l.stockItemId) {
        const manualRub = l.priceMode === 'manual' && l.manualUnitCostKop != null ? l.manualUnitCostKop / 100 : null
        const unitCost = manualRub ?? itemById.get(l.stockItemId)?.costRub ?? null
        cost = lineCostRub(n.netto > 0 ? l.qtyBrutto : l.qtyBrutto, unitCost)
      }
      if (cost == null) {
        if (l.lineRole !== 'optional') missing = true
      }
      else if (l.lineRole !== 'optional') total += cost
      return { ...l, numbers: n, cost }
    })
    const perUnit = outputQty > 0 ? total / outputQty : null
    // Та же формула, что на сервере: режим задаёт, что важнее — меню, своя цена или наценка.
    const retailNum = resolveRetailPrice({
      mode: retailMode,
      catalogPriceRub: catalogPrice,
      manualPriceRub: typeof retail === 'number' ? retail : null,
      markupPct,
      costPerUnitRub: perUnit,
    })
    return {
      rows,
      total,
      perUnit,
      missing,
      foodCost: foodCostPercent(perUnit, retailNum),
      retailNum,
      margin: marginRub(perUnit, retailNum),
      markupPrice: priceFromMarkup(perUnit, markupPct),
    }
  }, [lines, itemById, semiById, outputQty, retail, retailMode, markupPct, catalogPrice])

  /** Блюдо и модификатор без товара каталога не сохраняем — иначе маржа врёт. */
  const canSave = kind === 'semi' || typeof productId === 'number'

  const createCatalogProduct = async () => {
    const productName = newProductName.trim()
    const price = Number(newProductPrice)
    if (!productName || productName.length > 60) {
      toast.push('Укажите название товара до 60 символов', 'bad')
      return
    }
    if (!newProductPrice.trim() || !Number.isInteger(price) || price < 0) {
      toast.push('Укажите целую цену в рублях, не меньше 0', 'bad')
      return
    }

    const existing = products.find((product) => product.name.trim().toLocaleLowerCase('ru-RU') === productName.toLocaleLowerCase('ru-RU'))
    if (existing) {
      setProductId(existing.id)
      setCreateProductOpen(false)
      toast.push(`Товар «${existing.name}» уже есть в каталоге и выбран`)
      return
    }

    setCreatingProduct(true)
    try {
      const created = await api<{ id: number }>('/products', {
        method: 'POST',
        body: { name: productName, price, icon: 'Coffee', available: true },
      })
      setProducts((current) => [...current, { id: created.id, name: productName, price }])
      setProductId(created.id)
      setCreateProductOpen(false)
      toast.push(`Товар «${productName}» создан и выбран. Сохраните техкарту, чтобы закрепить связь.`)
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось создать товар каталога', 'bad')
    } finally {
      setCreatingProduct(false)
    }
  }

  const save = async (opts: { publish?: boolean } = {}) => {
    if (!name.trim()) {
      toast.push('Дайте карте название', 'bad')
      return
    }
    if (!canSave) {
      toast.push('Выберите товар каталога: без него карта не связана с меню', 'bad')
      return
    }
    setBusy(true)
    try {
      const body: CardPayload = {
        name: name.trim(),
        kind,
        outputQty,
        outputUnit,
        portionMode: kind === 'semi' ? portionMode : 'proportional',
        writeOffMode,
        productId: typeof productId === 'number' ? productId : null,
        // Снимок цены пишем всегда: по нему считаются план продаж и постоянные расходы,
        // но действующую цену всё равно выбирает retailMode.
        retailPriceRub: computed.retailNum,
        retailMode,
        markupPct,
        methodText: methodText.trim() ? methodText : null,
        lines: draftPayload(lines),
      }
      const res = isNew ? await costApi.create(body) : await costApi.update(cardId as number, body)
      if (opts.publish) {
        let pub
        try {
          pub = await costApi.publish(res.card.id)
        } catch (e) {
          if (e instanceof Error && /ручная рецептура/i.test(e.message) && window.confirm('Публикация техкарты заменит ручную рецептуру товара. Продолжить?')) {
            pub = await costApi.publish(res.card.id, { confirmOverwriteManual: true })
          } else {
            throw e
          }
        }
        toast.push(
          `Карта опубликована: нормы ушли на склад (${pub.projection.norms}), себестоимость ${money(pub.card.costPerUnitRub)}`,
          'ok',
        )
      } else {
        toast.push('Техкарта сохранена')
      }
      setCard(res.card)
      if (isNew) onClose()
      else {
        setLines(res.card.lines.map(draftFromLine))
        setRetail(res.card.retailPriceRub ?? '')
        setRetailMode(res.card.retailMode ?? 'catalog')
        setMarkupPct(res.card.markupPct ?? 300)
        setMethodText(res.card.methodText ?? '')
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось сохранить карту', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const createVersion = async () => {
    if (!card) return
    setBusy(true)
    try {
      const validFrom = newVersionDate ? new Date(`${newVersionDate}T00:00:00`).getTime() : Date.now()
      await costApi.newVersion(card.id, { validFrom, note: newVersionDate ? `с ${newVersionDate}` : 'новая версия' })
      toast.push(`Новая версия с ${new Date(validFrom).toLocaleDateString('ru-RU')} — правьте состав и сохраняйте`)
      setVersionsOpen(false)
      const fresh = await costApi.card(card.id)
      setCard(fresh.card)
      setLines(fresh.card.lines.map(draftFromLine))
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось создать версию', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const markImportReviewed = async () => {
    if (!card || card.importReviewCount < 1) return
    setBusy(true)
    try {
      await api(`/cost/tech-cards/${card.id}/import-reviewed`, { method: 'POST', body: {} })
      const fresh = await costApi.card(card.id)
      setCard(fresh.card)
      toast.push('Проверка импортированных изменений отмечена')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось отметить карту проверенной', 'bad')
    } finally {
      setBusy(false)
    }
  }

  // F13: печатная карта открывается в новой вкладке — кухня печатает и уходит.
  const openPrint = (mode: 'cost' | 'barista' = 'cost') => {
    if (!card) return
    const suffix = mode === 'barista' ? '?mode=barista' : ''
    window.open(`${window.location.pathname}#/cost/card/${card.id}/print${suffix}`, '_blank', 'noopener')
  }

  const openUsage = async () => {
    if (!card) return
    try {
      const r = await costApi.usage(card.id)
      setUsage(r.usage)
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось получить вхождение', 'bad')
    }
  }

  if (error) return <ErrorBox message={error.message} />
  if (!isNew && !card) return <Skeleton />

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={onClose} aria-label="Назад к списку">
          <ArrowLeft size={14} /> К списку
        </Button>
        <span className="text-sm font-semibold">{isNew ? 'Новая техкарта' : card?.name}</span>
        {card && card.insights.map((i) => <Badge key={i.code} tone={i.tone === 'bad' ? 'bad' : 'warn'}>{i.text}</Badge>)}
        <div className="ml-auto flex flex-wrap gap-2">
          {!isNew && (
            <>
              <Button variant="secondary" onClick={() => setVersionsOpen(true)}>
                <History size={14} /> Версии
              </Button>
              <Button variant="secondary" onClick={openUsage}>
                <Layers size={14} /> Вхождение
              </Button>
              <Button variant="secondary" onClick={() => openPrint('cost')} aria-label="Печатная техкарта (ТТК)">
                <Printer size={14} /> ТТК
              </Button>
              <Button variant="secondary" onClick={() => openPrint('barista')} aria-label="Печать техкарты для бариста">
                <Printer size={14} /> Для бариста
              </Button>
              <Button variant="secondary" onClick={() => setConfirmDelete(true)} aria-label="Удалить карту">
                <Trash2 size={14} />
              </Button>
            </>
          )}
          <Button variant="secondary" loading={busy} disabled={!canSave} onClick={() => void save()}>
            Сохранить
          </Button>
          <Button loading={busy} disabled={!canSave} onClick={() => void save({ publish: true })}>
            Опубликовать
          </Button>
        </div>
      </div>

      {card && card.importReviewCount > 0 && (
        <Banner tone="warn">
          В эту техкарту импортированы изменения. Проверьте состав и сопоставления; действующую карту можно опубликовать отдельно.
          <Button className="ml-2" variant="secondary" loading={busy} onClick={() => void markImportReviewed()}>
            Отметить проверенной
          </Button>
        </Banner>
      )}

      <Card className="mb-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Название">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Капучино 250 мл" />
          </Field>
          <Field label="Тип">
            <Select
              value={kind}
              onChange={(e) => {
                const nextKind = e.target.value as CardKind
                setKind(nextKind)
                if (nextKind !== 'semi') setPortionMode('proportional')
              }}
            >
              <option value="dish">Блюдо</option>
              <option value="semi">Заготовка</option>
              <option value="modifier">Модификатор</option>
            </Select>
          </Field>
          <Field label="Норма закладки">
            <div className="flex gap-2">
              <Input
                type="number"
                step="0.001"
                min="0.001"
                value={outputQty}
                onChange={(e) => setOutputQty(Number(e.target.value) || 0)}
                aria-label="Норма закладки"
              />
              <Select value={outputUnit} onChange={(e) => setOutputUnit(e.target.value as Unit)} aria-label="Единица нормы">
                {Object.entries(UNIT_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
          </Field>
          <Field label="Списание со склада">
            <Select value={writeOffMode} onChange={(e) => setWriteOffMode(e.target.value as WriteOffMode)}>
              {Object.entries(WRITE_OFF_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          {kind === 'semi' && (
            <Field
              label="Расход при использовании"
              hint={
                portionMode === 'whole_batch'
                  ? isEspressoCardName(name)
                    ? '18 г кофе дают 36 г эспрессо (2 шота). Использование 1–2 шотов списывает 18 г, 3–4 шотов — 36 г.'
                    : `Списываются целые партии: от 1 до ${outputQty} ${UNIT_LABELS[outputUnit]} — одна партия, дальше округление вверх.`
                  : 'Расход компонентов рассчитывается пропорционально использованному количеству.'
              }
            >
              <Select
                value={portionMode}
                onChange={(e) => setPortionMode(e.target.value as PortionMode)}
                aria-label="Расход при использовании"
              >
                <option value="proportional">Пропорционально количеству</option>
                <option value="whole_batch">Только целыми партиями</option>
              </Select>
            </Field>
          )}
          <Field
            label="Товар каталога"
            hint={
              kind === 'semi'
                ? 'Заготовке товар не нужен: она живёт внутри себестоимости'
                : 'Обязателен: по его цене считаются фудкост и маржа'
            }
          >
            <Select
              value={productId}
              onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : '')}
              aria-label="Товар каталога"
            >
              <option value="">— выберите товар —</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {typeof cardId === 'number' && productId !== '' && (
              <div className="mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  loading={unlinkBusy}
                  disabled={unlinkBusy}
                  onClick={async () => {
                    setUnlinkBusy(true)
                    try {
                      await api(`/products/${productId}/tech-card`, { method: 'POST', body: { action: 'unlink', techCardId: cardId } })
                      setProductId('')
                      toast.push('Техкарта отвязана от товара')
                    } catch (e) {
                      toast.push(e instanceof Error ? e.message : 'Не удалось отвязать', 'bad')
                    } finally {
                      setUnlinkBusy(false)
                    }
                  }}
                >
                  Отвязать от товара
                </Button>
              </div>
            )}
            {kind !== 'semi' && (
              <div className="mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setNewProductName(name.trim())
                    setNewProductPrice(typeof retail === 'number' ? String(retail) : '')
                    setCreateProductOpen((open) => !open)
                  }}
                >
                  {createProductOpen ? 'Отменить создание' : 'Создать товар каталога'}
                </Button>
              </div>
            )}
          </Field>
          {createProductOpen && kind !== 'semi' && (
            <div className="rounded-xl border border-line bg-surface-1 p-3 sm:col-span-2 lg:col-span-4">
              <div className="mb-2 text-sm font-semibold">Новый товар каталога</div>
              <p className="mb-3 text-xs text-ink-secondary">
                Товар будет создан в каталоге и выбран для этой техкарты. После этого сохраните техкарту, чтобы закрепить связь.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Название товара">
                  <Input
                    value={newProductName}
                    onChange={(e) => setNewProductName(e.target.value)}
                    maxLength={60}
                    placeholder="Например, Флэт уайт 200 мл"
                    aria-label="Название нового товара"
                  />
                </Field>
                <Field label="Цена продажи, ₽" hint="Целое число рублей. Цена каталога будет источником фудкоста.">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={newProductPrice}
                    onChange={(e) => setNewProductPrice(e.target.value)}
                    placeholder="Например, 220"
                    aria-label="Цена нового товара"
                  />
                </Field>
              </div>
              <div className="mt-3 flex justify-end">
                <Button type="button" loading={creatingProduct} onClick={() => void createCatalogProduct()}>
                  Создать и выбрать товар
                </Button>
              </div>
            </div>
          )}
        </div>
        <div className="mt-3">
          <Field
            label="Технология приготовления"
            hint="Опишите шаги: температура, время, посуда, порядок сборки и подача. Это уйдёт на лист бариста."
          >
            <textarea
              value={methodText}
              onChange={(e) => setMethodText(e.target.value)}
              rows={7}
              maxLength={8000}
              placeholder={"1. ...\n2. ...\n3. ..."}
              aria-label="Технология приготовления"
              className="w-full rounded-xl border border-line bg-surface-1 px-3 py-2 text-sm"
            />
          </Field>
        </div>
      </Card>

      {card?.costIncomplete && (
        <Banner tone="warn">
          <div className="text-sm font-semibold">Себестоимость неполная: есть нулевые или отсутствующие цены</div>
          <div className="mt-1 text-xs">
            {(card.priceIssues ?? []).map((x) => `${x.name}: ${x.status === 'zero' ? 'цена 0' : 'нет цены'}`).join(' · ')}
          </div>
        </Banner>
      )}
      <Card className="mb-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold">Состав</span>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setPicker('item')}>
              <Plus size={14} /> Ингредиент
            </Button>
            <Button variant="secondary" onClick={() => setPicker('semi')}>
              <Plus size={14} /> Техкарта
            </Button>
          </div>
        </div>

        {lines.length === 0 && <p className="text-sm text-ink-secondary">Пока пусто: добавьте ингредиент или техкарту.</p>}

        <div className="grid gap-2">
          {computed.rows.map((row, idx) => {
            const item = row.stockItemId ? itemById.get(row.stockItemId) : null
            const childCard = row.childCardId ? semiById.get(row.childCardId) : null
            const unit = item ? UNIT_LABELS[item.unit] : childCard ? UNIT_LABELS[childCard.outputUnit] : ''
            return (
              <div key={row.key} className="rounded-xl border border-line p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{item?.name ?? childCard?.name ?? '—'}</span>
                  {item && <span className="text-[12px] text-ink-tertiary">{COST_SOURCE_LABELS[item.costSource]} · {money(item.costRub)}/{UNIT_LABELS[item.unit]}</span>}
                  {childCard && (
                    <span className="text-[12px] text-ink-tertiary">
                      {childCard.kind === 'semi' ? 'заготовка' : 'техкарта'} · {
                        childCard.portionMode === 'whole_batch'
                          ? `целая партия ${childCard.outputQty} ${UNIT_LABELS[childCard.outputUnit]} · ${money(childCard.costRub)}`
                          : `${money(childCard.costPerUnitRub)}/${UNIT_LABELS[childCard.outputUnit]}`
                      }
                    </span>
                  )}
                  {(card?.lines?.[idx]?.priceStatus === 'missing' || card?.lines?.[idx]?.priceStatus === 'zero') && (
                    <span className="rounded bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">
                      {card.lines[idx]?.priceStatus === 'zero' ? 'Цена 0' : 'Нет цены'}
                    </span>
                  )}
                  <Select
                    className="ml-auto w-auto"
                    value={row.lineRole}
                    onChange={(e) =>
                      setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, lineRole: e.target.value as 'base' | 'optional' } : l)))
                    }
                    aria-label="Роль строки"
                  >
                    <option value="base">в себестоимость</option>
                    <option value="optional">опция</option>
                  </Select>
                  <Button
                    variant="secondary"
                    onClick={() => setLines((ls) => ls.filter((l) => l.key !== row.key))}
                    aria-label={`Убрать строку ${idx + 1}`}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <Field label={`Брутто, ${unit}`}>
                    <Input
                      type="number"
                      step="0.001"
                      min="0.001"
                      value={row.qtyBrutto}
                      onChange={(e) =>
                        setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, qtyBrutto: Number(e.target.value) || 0 } : l)))
                      }
                      aria-label={`Брутто строки ${idx + 1}`}
                    />
                  </Field>
                  <Field label="Потери хол., %">
                    <Input
                      type="number"
                      step="0.1"
                      value={row.lossColdPct}
                      onChange={(e) =>
                        setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, lossColdPct: Number(e.target.value) || 0, nettoInput: null } : l)))
                      }
                      aria-label={`Потери холодной обработки строки ${idx + 1}`}
                    />
                  </Field>
                  <Field label={`Нетто, ${unit}`}>
                    <Input
                      type="number"
                      step="0.001"
                      value={row.numbers.netto}
                      onChange={(e) =>
                        setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, nettoInput: Number(e.target.value) || 0 } : l)))
                      }
                      aria-label={`Нетто строки ${idx + 1}`}
                    />
                  </Field>
                  <Field label="Потери гор., %">
                    <Input
                      type="number"
                      step="0.1"
                      value={row.lossHotPct}
                      onChange={(e) =>
                        setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, lossHotPct: Number(e.target.value) || 0, yieldInput: null } : l)))
                      }
                      aria-label={`Потери горячей обработки строки ${idx + 1}`}
                    />
                  </Field>
                  <Field label={`Выход, ${unit}`}>
                    <Input
                      type="number"
                      step="0.001"
                      value={row.numbers.yieldQty}
                      onChange={(e) =>
                        setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, yieldInput: Number(e.target.value) || 0 } : l)))
                      }
                      aria-label={`Выход строки ${idx + 1}`}
                    />
                  </Field>
                  <Field label="Цена за ед., ₽">
                    <div className="flex items-center gap-1">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={row.priceMode !== 'manual'}
                        value={row.priceMode === 'manual' && row.manualUnitCostKop != null ? row.manualUnitCostKop / 100 : (itemById.get(row.stockItemId ?? -1)?.costRub ?? '')}
                        onChange={(e) =>
                          setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, priceMode: 'manual', manualUnitCostKop: Math.max(0, Math.round((Number(e.target.value) || 0) * 100)) } : l)))
                        }
                        aria-label={`Ручная цена строки ${idx + 1}`}
                      />
                      <button type="button" onClick={() => setLines((ls) => ls.map((l) => (l.key === row.key ? { ...l, priceMode: l.priceMode === 'manual' ? 'auto' : 'manual', manualUnitCostKop: l.priceMode === 'manual' ? null : l.manualUnitCostKop } : l)))} style={{ fontSize: 10, border: '1px solid #e5e7eb', borderRadius: 6, padding: '4px 5px', cursor: 'pointer', background: row.priceMode === 'manual' ? '#111827' : '#fff', color: row.priceMode === 'manual' ? '#fff' : '#374151' }}>{row.priceMode === 'manual' ? 'ручная' : 'авто'}</button>
                    </div>
                  </Field>
                  <Field label="Сумма">
                    <div className="flex h-10 items-center text-sm font-semibold">{money(row.cost)}</div>
                  </Field>
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-ink-tertiary">Цена продажи</span>
          <div className="seg-wrap" role="group" aria-label="Как задаётся цена продажи">
            {(Object.keys(RETAIL_MODE_LABELS) as RetailMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setRetailMode(mode)}
                aria-pressed={retailMode === mode}
                className={cx('seg-item', retailMode === mode && 'is-on')}
              >
                {RETAIL_MODE_LABELS[mode]}
              </button>
            ))}
          </div>
          <span className="text-xs text-ink-secondary">
            в расчёте: {money(computed.retailNum)}
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {retailMode === 'catalog' ? (
            <Field
              label="Цена из меню, ₽"
              hint={
                catalogPrice && catalogPrice > 0
                  ? 'Меняется в «Меню → Товары». Переключите режим, чтобы задать свою цену или наценку.'
                  : 'У товара каталога нет цены — укажите её в «Меню → Товары» или выберите другой режим.'
              }
            >
              <div className="flex h-10 items-center font-semibold">
                {catalogPrice && catalogPrice > 0 ? money(catalogPrice) : '— не задана —'}
              </div>
            </Field>
          ) : retailMode === 'manual' ? (
            <Field
              label="Своя цена, ₽"
              hint="Цена карты: важнее цены меню, сразу пересчитывает фудкост и маржу."
            >
              <Input
                type="number"
                step="0.01"
                min="0"
                value={retail}
                onChange={(e) => setRetail(e.target.value === '' ? '' : Number(e.target.value))}
                placeholder={computed.perUnit != null ? (computed.perUnit * 4).toFixed(2) : ''}
                aria-label="Цена продажи"
              />
            </Field>
          ) : (
            <Field
              label="Наценка, %"
              hint={`Себестоимость × (1 + %). Цена получится ${money(computed.markupPrice)}.`}
            >
              <Input
                type="number"
                step="1"
                min="0"
                value={Number.isFinite(markupPct) ? markupPct : ''}
                onChange={(e) => setMarkupPct(e.target.value === '' ? 0 : Number(e.target.value))}
                aria-label="Наценка, %"
              />
            </Field>
          )}
          <div>
            <div className="text-[12px] font-medium text-ink-tertiary">
              {kind === 'semi' && portionMode === 'whole_batch' ? 'Себестоимость партии' : 'Себестоимость порции'}
            </div>
            <div className="text-lg font-bold">
              {money(kind === 'semi' && portionMode === 'whole_batch' ? computed.total : computed.perUnit)}
            </div>
            {kind === 'semi' && portionMode === 'whole_batch' && (
              <div className="text-[12px] text-ink-tertiary">
                {outputQty} {UNIT_LABELS[outputUnit]} в партии · {money(computed.perUnit)} за единицу выхода
              </div>
            )}
            <div className="text-[12px] text-ink-tertiary">{computed.missing ? 'часть сырья без цены' : 'все цены есть'}</div>
          </div>
          <div>
            <div className="text-[12px] font-medium text-ink-tertiary">Фудкост</div>
            <div className={cx('text-lg font-bold', computed.foodCost != null && computed.foodCost > 35 && 'text-bad')}>{pct(computed.foodCost)}</div>
          </div>
          <div>
            <div className="text-[12px] font-medium text-ink-tertiary">Маржа</div>
            <div className="text-lg font-bold">{money(computed.margin)}</div>
          </div>
        </div>
        {card && onOpenOverheads && (!card.overheadEnabled || card.overheadPerUnitRub == null) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12px] text-ink-secondary">
            <span>
              Аренда, зарплата, электричество и налоги не учтены — себестоимость только по сырью.
            </span>
            <button type="button" className="underline" onClick={onOpenOverheads}>
              Указать суммы за месяц
            </button>
          </div>
        )}
        {card?.overheadEnabled && card.overheadPerUnitRub != null && (
          <div className="mt-3 grid gap-2 border-t border-line pt-3 sm:grid-cols-4">
            <div>
              <div className="text-[12px] font-medium text-ink-tertiary">Постоянные на порцию</div>
              <div className="text-sm font-semibold">{money(card.overheadPerUnitRub)}</div>
            </div>
            <div>
              <div className="text-[12px] font-medium text-ink-tertiary">Полная себестоимость</div>
              <div className="text-sm font-semibold">{money(card.fullCostPerUnitRub)}</div>
            </div>
            <div>
              <div className="text-[12px] font-medium text-ink-tertiary">Полный фудкост</div>
              <div className="text-sm font-semibold">{pct(card.fullFoodCostPct)}</div>
            </div>
            <div>
              <div className="text-[12px] font-medium text-ink-tertiary">Маржа с расходами</div>
              <div className="text-sm font-semibold">{money(card.fullMarginRub)}</div>
            </div>
            {(card.overheadBreakdownRub.length > 0 || card.overheadSharePct != null) && (
              <div className="text-[12px] text-ink-tertiary sm:col-span-4">
                {card.overheadSharePct != null && <>доля позиции в продажах {pct(card.overheadSharePct)} · </>}
                {card.overheadBreakdownRub
                  .map((b) => `${OVERHEAD_KIND_LABELS[b.kind] ?? b.kind} ${money(b.perUnitRub)}`)
                  .join(' · ')}
              </div>
            )}
          </div>
        )}
      </Card>

      <PickerDrawer
        open={picker}
        onClose={() => setPicker(false)}
        mode={picker || 'item'}
        items={items}
        semis={semiCards.filter((s) => s.id !== (typeof cardId === 'number' ? cardId : -1))}
        onPick={(pick) => {
          setLines((ls) => [
            ...ls,
            {
              key: key(),
              stockItemId: pick.stockItemId ?? null,
              childCardId: pick.childCardId ?? null,
              qtyBrutto: pick.defaultQty,
              lossColdPct: 0,
              lossHotPct: 0,
              nettoInput: null,
              yieldInput: null,
              lineRole: 'base',
              priceMode: 'auto',
              manualUnitCostKop: null,
            },
          ])
          setPicker(false)
        }}
      />

      <Drawer open={versionsOpen} onClose={() => setVersionsOpen(false)} title="Версии техкарты">
        <p className="mb-3 text-sm text-ink-secondary">
          Новая версия нужна, когда меняется состав. Версия вступает в силу с даты и не переписывает прошлое.
        </p>
        <Field label="Действует с">
          <Input type="date" value={newVersionDate} onChange={(e) => setNewVersionDate(e.target.value)} />
        </Field>
        <Button className="mt-3" loading={busy} onClick={() => void createVersion()}>
          Создать версию
        </Button>
        <div className="mt-4 grid gap-2">
          {(card?.versions ?? []).map((v) => (
            <div key={v.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <span>{new Date(v.validFrom).toLocaleDateString('ru-RU')}</span>
              <span className="text-ink-tertiary">{v.note ?? '—'}</span>
              {v.active && <Badge tone="ok">действует</Badge>}
            </div>
          ))}
        </div>
      </Drawer>

      <Drawer open={usage !== null} onClose={() => setUsage(null)} title="Где используется">
        {usage && usage.length === 0 && <p className="text-sm text-ink-secondary">Заготовка пока никуда не входит.</p>}
        <div className="grid gap-2">
          {(usage ?? []).map((u) => (
            <div key={u.cardId} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
              <span className="font-medium">{u.name}</span>
              <span className="text-ink-tertiary">× {u.qty}</span>
              <span className="ml-auto">{money(u.costPerUnitRub)}</span>
            </div>
          ))}
        </div>
      </Drawer>

      <ConfirmDialog
        open={confirmDelete}
        title="Удалить техкарту?"
        danger
        confirmLabel="Удалить"
        busy={busy}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={async () => {
          if (typeof cardId !== 'number') return
          setBusy(true)
          try {
            await costApi.remove(cardId)
            toast.push('Техкарта удалена')
            setConfirmDelete(false)
            onClose()
          } catch (e) {
            toast.push(e instanceof Error ? e.message : 'Не удалось удалить', 'bad')
          } finally {
            setBusy(false)
          }
        }}
      >
        Карта и её версии исчезнут. Если она входит в другие карты, сервер откажет.
      </ConfirmDialog>
    </div>
  )
}

/* ─────────────────────────── выбор ингредиента ─────────────────────────── */

function PickerDrawer({
  open,
  onClose,
  mode,
  items,
  semis,
  onPick,
}: {
  open: false | 'item' | 'semi'
  onClose: () => void
  mode: 'item' | 'semi'
  items: CostItem[]
  semis: CardListItem[]
  onPick: (p: { stockItemId?: number; childCardId?: number; defaultQty: number }) => void
}) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (mode === 'semi') return semis.filter((s) => !needle || s.name.toLowerCase().includes(needle))
    return items.filter((i) => !needle || i.name.toLowerCase().includes(needle))
  }, [q, items, semis, mode])

  return (
    <Drawer open={!!open} onClose={onClose} title={mode === 'semi' ? 'Добавить техкарту' : 'Добавить ингредиент'}>
      <div className="relative mb-3">
        <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-tertiary" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск" className="pl-8" autoFocus />
      </div>
      <div className="grid gap-1.5">
        {filtered.slice(0, 60).map((row) =>
          mode === 'semi' ? (
            <button
              key={`semi-${row.id}`}
              type="button"
              onClick={() => onPick({ childCardId: row.id, defaultQty: 1 })}
              className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-left text-sm hover:border-brand/40"
            >
              <span className="font-medium">{(row as CardListItem).name}</span>
              <span className="text-[12px] text-ink-tertiary">
                {(row as CardListItem).kind === 'semi' ? 'заготовка' : 'техкарта'}
              </span>
              <span className="text-[12px] text-ink-tertiary">
                {(row as CardListItem).outputQty} {(row as CardListItem).outputUnit}
              </span>
              <span className="ml-auto">
                {money(
                  (row as CardListItem).portionMode === 'whole_batch'
                    ? (row as CardListItem).costRub
                    : (row as CardListItem).costPerUnitRub,
                )}
              </span>
            </button>
          ) : (
            <button
              key={`item-${row.id}`}
              type="button"
              onClick={() => onPick({ stockItemId: row.id, defaultQty: 1 })}
              className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-left text-sm hover:border-brand/40"
            >
              <span className="font-medium">{(row as CostItem).name}</span>
              <span className="text-[12px] text-ink-tertiary">
                {money((row as CostItem).costRub)}/{UNIT_LABELS[(row as CostItem).unit]}
              </span>
              {(row as CostItem).problems.length > 0 && <Badge tone="warn">{(row as CostItem).problems[0]}</Badge>}
            </button>
          ),
        )}
        {filtered.length === 0 && <p className="text-sm text-ink-secondary">Ничего не найдено</p>}
      </div>
      {open && mode === 'item' && <p className="mt-3 text-[12px] text-ink-tertiary">Нет нужного? Добавьте позицию в «Складе» — она появится здесь.</p>}
    </Drawer>
  )
}

/* ─────────────────────────── массовая замена ─────────────────────────── */

function BulkReplaceDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast()
  const [items, setItems] = useState<CostItem[]>([])
  const [from, setFrom] = useState<number | ''>('')
  const [to, setTo] = useState<number | ''>('')
  const [factor, setFactor] = useState(1)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    costApi.items().then((r) => setItems(r.items)).catch(() => setItems([]))
  }, [open])

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Заменить ингредиент во всех картах"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Отмена
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              if (typeof from !== 'number' || typeof to !== 'number') {
                toast.push('Выберите, что на что менять', 'bad')
                return
              }
              setBusy(true)
              try {
                let r
                try {
                  r = await costApi.bulkReplace({ fromStockItemId: from, toStockItemId: to, factor })
                } catch (e) {
                  if (e instanceof Error && /рецептур/i.test(e.message) && window.confirm('Есть ручная или legacy-рецептура. Заменить её во всех выбранных картах?')) {
                    r = await costApi.bulkReplace({ fromStockItemId: from, toStockItemId: to, factor, confirmOverwriteManual: true })
                  } else {
                    throw e
                  }
                }
                toast.push(`Заменено в картах: ${r.cards}, строк: ${r.lines}`, 'ok')
                onClose()
              } catch (e) {
                toast.push(e instanceof Error ? e.message : 'Не удалось заменить', 'bad')
              } finally {
                setBusy(false)
              }
            }}
          >
            Заменить
          </Button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-ink-secondary">
        Пригодится, когда поставщик сменил позицию: количество пересчитается на коэффициент, карты останутся рабочими.
      </p>
      <Field label="Заменить">
        <Select value={from} onChange={(e) => setFrom(e.target.value ? Number(e.target.value) : '')}>
          <option value="">— выберите —</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({UNIT_LABELS[i.unit]})
            </option>
          ))}
        </Select>
      </Field>
      <Field label="На">
        <Select value={to} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : '')}>
          <option value="">— выберите —</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({UNIT_LABELS[i.unit]})
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Коэффициент количества">
        <Input type="number" step="0.01" min="0.01" value={factor} onChange={(e) => setFactor(Number(e.target.value) || 1)} />
      </Field>
      {busy && <Spinner />}
    </Drawer>
  )
}
