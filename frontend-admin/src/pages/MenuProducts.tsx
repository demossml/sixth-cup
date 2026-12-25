import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Archive, Download, Plus, Pencil } from 'lucide-react'
import { api, download, uploadFile } from '../api/client'
import { useApi } from '../api/useApi'
import type { BulkPlan, Category, ChoiceScheme, EvotorStore, MilkScheme, Product, Scheme } from '../api/types'
import { useSyncStores } from '../api/useStores'
import { FIELD_LABEL, filterProducts, showChangeValue, sortProducts, syncState, tabCounts } from '../lib/menu'
import type { MenuTab, SortKey } from '../lib/menu'
import { fmtNum } from '../lib/format'
import { newProductDefaults } from '../lib/productDefaults'
import { schemeToDraft, type AddonGroup, type SchemeOptionDraft } from '../lib/addonScheme'
import { CategoryPicker, MilkEditor, RolesEditor, SizeTechcardsBlock } from '../components/CardOptions'
import { parseVisibleGroups, type VisibleGroupsState } from '../lib/visibleGroups'
import { techCardBadge, techCardConflictProducts, techCardsByProduct } from '../lib/techCardSummary'
import { manualNormWarning, normSourceBadge } from '../lib/stockItemCard'
import ProductCostSourcePanel from '../components/ProductCostSourcePanel'
import type { TechCardLike } from '../lib/techCardSummary'
import { setParams } from '../lib/query'
import { Badge, Banner, Button, Card, Check, ConfirmDialog, DataTable, Drawer, ErrorBox, Field, Input, Select, Spinner, Tabs, Toggle, useToast } from '../ui/kit'
import type { Column } from '../ui/kit'

const SYNC: Record<string, { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string }> = {
  ok: { tone: 'ok', label: 'В кассе' },
  pending: { tone: 'warn', label: 'Ждёт выгрузки' },
  error: { tone: 'bad', label: 'Ошибка выгрузки' },
  none: { tone: 'neutral', label: 'Не на кассе' },
}

type Draft = Partial<Product> & { name: string; price: number; storeUuids: string[] }

function techCardNotRequired(p: Product): boolean {
  return p.isMono === 1 || (p.isMono == null && p.groupIsMono === 1) || p.isCombo === 1 || p.isModifier === true
}

/** Строка размера в карточке: цена и объём собственные, остальное наследуется от карточки. */
type VariantDraft = { id?: number; label: string; price: number; sizeValue: number | null; sizeUnit: 'g' | 'ml'; available: boolean }

/* ───────── single product drawer ───────── */
function ProductDrawer({ draft, onClose, onSaved, categories, schemes, milkSchemes, choiceSchemes, stores, products }: {
  draft: Draft | null; onClose: () => void; onSaved: () => void; categories: Category[]; schemes: Scheme[]
  milkSchemes: MilkScheme[]; choiceSchemes: ChoiceScheme[]; stores: EvotorStore[]; products: Product[]
}) {
  const [d, setD] = useState<Draft | null>(draft)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [groupId, setGroupId] = useState<number | null>(draft?.groupId ?? null)
  /**
   * Менял ли пользователь медиа. Сохранение без правки фото не должно отправлять imageUrl:
   * сервер трактует отсутствие поля как «оставить как было», иначе фото карточки/размера стиралось.
   */
  const [mediaDirty, setMediaDirty] = useState(false)
  /** Осознанное удаление медиа: на сервер уходит clearMedia (просто null там = «не трогать»). */
  const [clearMedia, setClearMedia] = useState(false)
  // Фото группы нужно только когда карточка открыта: лишний запрос на списке не делаем.
  const groupsApi = useApi<{ groups: { id: number; name: string; imageUrl: string | null }[] }>(draft ? '/product-groups' : null)
  // Справочник групп опций — единственный источник подписей и ключей для галок.
  // Fallback-список здесь запрещён: галка существует только для группы владельца.
  const optionGroupsApi = useApi<{ groups: AddonGroup[] }>(draft ? '/addon-groups/all' : null)
  const optionGroups: AddonGroup[] = optionGroupsApi.data?.groups ?? []
  /** Флаг «Комбо»: карточка схлопывается до полей комбо. */
  const [isCombo, setIsCombo] = useState(!!draft?.isCombo)
  /** Автосборка комбо (по умолчанию включена). */
  const [comboAuto, setComboAuto] = useState(draft?.comboAutoApply !== 0)
  /** Состав комбо: только существующие товары, минимум два. */
  const [comboLines, setComboLines] = useState<{ productId: number | null; qty: number }[]>([])
  const [comboLoading, setComboLoading] = useState(false)
  /** Состав комбо подгружаем только для существующего комбо. */
  useEffect(() => {
    if (!isCombo || !d?.id) { setComboLines([]); return }
    let alive = true
    setComboLoading(true)
    api<{ combo: { components: { productId: number; qty: number }[] } }>(`/combos/${d.id}`)
      .then((r) => { if (alive) setComboLines((r.combo.components ?? []).map((c) => ({ productId: c.productId, qty: c.qty }))) })
      .catch(() => { if (alive) setComboLines([]) })
      .finally(() => { if (alive) setComboLoading(false) })
    return () => { alive = false }
  }, [isCombo, d?.id])

  /** Галки «какие группы опций показывать». `null` — все группы (легаси). */
  const [visibleGroups, setVisibleGroups] = useState<VisibleGroupsState>(() => parseVisibleGroups(draft?.visibleAddonGroups))
  /** Что было при открытии: галки отправляем только если их реально меняли. */
  const [initialGroups, setInitialGroups] = useState<VisibleGroupsState>(() => parseVisibleGroups(draft?.visibleAddonGroups))
  /** id групп каталога, отмеченных как допы (null — ещё не загружены). */
  const [addonCategories, setAddonCategories] = useState<number[] | null>(null)
  /** Платные позиции добавок и молока — товары каталога (для селектов в карточке). */
  const addonProducts = useMemo(
    () => products.map((p) => ({ id: p.id, name: p.name, price: p.price })),
    [products],
  )
  /** Варианты молока из назначенной схемы (null — блока нет). */
  const milkVariantDraft = useMemo(() => {
    const scheme = d?.milkSchemeId != null ? milkSchemes.find((sc) => sc.id === d.milkSchemeId) ?? null : null
    return (scheme?.variants ?? []).map((v) => ({
      productId: v.productId, label: v.label, isDefault: v.isDefault,
      isFree: v.isFree, sendToReceipt: v.sendToReceipt, active: v.active,
    }))
  }, [d?.milkSchemeId, milkSchemes])
  const [variants, setVariants] = useState<VariantDraft[] | null>(null)
  const toast = useToast()
  // re-seed when a different product is opened
  const key = draft ? `${draft.id ?? 'new'}` : ''
  const [seen, setSeen] = useState(key)
  if (key !== seen) {
    setSeen(key)
    // У варианта в name склеено «Карточка + объём» — в заголовке карточки показываем имя группы.
    const label = draft?.variantLabel ?? ''
    const groupName = draft && label && draft.name.endsWith(` ${label}`)
      ? draft.name.slice(0, -(label.length + 1))
      : draft?.name
    setD(draft && groupName && groupName !== draft.name ? { ...draft, name: groupName } : draft)
    setErr('')
    setMediaDirty(false)
    setClearMedia(false)
    setGroupId(draft?.groupId ?? null)
    setIsCombo(!!draft?.isCombo)
    setComboAuto(draft?.comboAutoApply !== 0)
    setComboLines([])
    const initialGroups = parseVisibleGroups(draft?.visibleAddonGroups)
    setVisibleGroups(initialGroups)
    setInitialGroups(initialGroups)
    // Размеры берём из уже загруженного списка: они обычные товары этой же группы.
    setVariants(
      draft?.groupId
        ? products
            .filter((p) => p.groupId === draft.groupId)
            .sort((a, b) => (a.variantSort ?? 0) - (b.variantSort ?? 0) || a.id - b.id)
            .map((p) => ({
              id: p.id,
              label: p.variantLabel ?? '',
              price: p.price,
              sizeValue: p.sizeValue ?? null,
              sizeUnit: p.sizeUnit ?? 'ml',
              available: !!p.available,
            }))
        : null,
    )
  }
  
  /** Кого можно положить в комбо: обычные товары, без комбо и модификаторов-добавок. */
  const comboCandidates = useMemo(
    () => products.filter((p) => !p.isCombo && !p.isModifier && p.id !== d?.id).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    [products, d?.id],
  )

  const [storeAvail, setStoreAvail] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (!draft?.id) { setStoreAvail({}); return }
    let cancelled = false
    api<{ rows: { storeUuid: string; available: number }[] }>(`/products/${draft.id}/availability`)
      .then((r) => {
        if (cancelled) return
        const m: Record<string, boolean> = {}
        for (const row of r.rows) m[row.storeUuid] = !!row.available
        setStoreAvail(m)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [draft?.id])

  // P10: `source` — откуда норма, `techCardName` — имя техкарты этого товара (если есть).
  type StockNormRow = {
    id: number
    stockItemId: number
    qty: number
    itemName?: string
    unit?: string
    source?: 'techcard' | 'manual' | null
    techCardName?: string | null
  }
  type StockItemOpt = { id: number; name: string; unit: string }
  const [stockNorms, setStockNorms] = useState<StockNormRow[]>([])
  const [stockItems, setStockItems] = useState<StockItemOpt[]>([])
  const [normItemId, setNormItemId] = useState('')
  const [normQty, setNormQty] = useState('18')
  const [normBusy, setNormBusy] = useState(false)

  useEffect(() => {
    if (!draft?.id) { setStockNorms([]); return }
    let cancelled = false
    api<{ norms: StockNormRow[] }>(`/stock/norms?productId=${draft.id}`)
      .then((r) => { if (!cancelled) setStockNorms(r.norms ?? []) })
      .catch(() => { if (!cancelled) setStockNorms([]) })
    return () => { cancelled = true }
  }, [draft?.id])

  useEffect(() => {
    let cancelled = false
    api<{ items: StockItemOpt[] }>('/stock/items?active=1')
      .then((r) => { if (!cancelled) setStockItems((r.items ?? []).map((i) => ({ id: i.id, name: i.name, unit: i.unit }))) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  const addNorm = async () => {
    if (!d?.id || !normItemId) return
    setNormBusy(true)
    try {
      await api('/stock/norms', {
        method: 'POST',
        body: { productId: d.id, stockItemId: Number(normItemId), qty: Number(normQty) || 0 },
      })
      toast.push('Норма склада сохранена')
      const r = await api<{ norms: StockNormRow[] }>(`/stock/norms?productId=${d.id}`)
      setStockNorms(r.norms ?? [])
      setNormItemId('')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка нормы', 'bad')
    } finally { setNormBusy(false) }
  }

  const removeNorm = async (id: number) => {
    if (!d?.id) return
    setNormBusy(true)
    try {
      await api(`/stock/norms/${id}`, { method: 'DELETE' })
      setStockNorms((rows) => rows.filter((x) => x.id !== id))
      toast.push('Норма удалена')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setNormBusy(false) }
  }

if (!d) return <Drawer open={false} onClose={onClose} title="" children={null} />
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v })
  /** Правка медиа: помечаем, что поле надо отправить (иначе сервер его не трогает). */
  const setMedia = <K extends keyof Draft>(k: K, v: Draft[K]) => { setMediaDirty(true); set(k, v) }

  /** Тело сохранения: медиа отправляем только если пользователь его реально менял. */
  /** Галки групп изменились — основная кнопка «Сохранить» отправляет их вместе с товаром. */
  const groupsChanged = JSON.stringify(visibleGroups) !== JSON.stringify(initialGroups)
  const withGroups = (body: Record<string, unknown>): Record<string, unknown> => {
    const withCats = addonCategories ? { addonCategoryIds: addonCategories } : {}
    return groupsChanged
      ? { ...body, ...withCats, visibleAddonGroups: visibleGroups }
      : { ...body, ...withCats }
  }
  const withMedia = (body: Record<string, unknown>): Record<string, unknown> => {
    if (!mediaDirty) return body
    return {
      ...body,
      // null в этих полях сервер понимает как «оставить как было», поэтому удаление — флагом.
      ...(clearMedia ? { clearMedia: true } : { mediaType: d.mediaType ?? 'image', videoUrl: d.videoUrl ?? null, posterUrl: d.posterUrl ?? null }),
    }
  }
  /** Фото группы: у варианта своего фото может не быть, а карточка показывает общее. */
  const groupImage = groupId != null ? groupsApi.data?.groups.find((g) => g.id === groupId)?.imageUrl ?? null : null
  const currentImage = d.imageUrl ?? groupImage

  const save = async () => {
    if (!d.name.trim()) { setErr('Введите название'); return }
    // Режим размеров: одна карточка → несколько SKU (по позиции на кассе). У комбо размеров нет.
    if (!isCombo && variants && variants.length > 0) {
      const rows = variants.map((v) => ({ ...v, label: v.label.trim() }))
      if (rows.some((v) => !v.label)) { setErr('У каждого размера должен быть объём (например «200 мл»)'); return }
      if (new Set(rows.map((v) => v.label.toLowerCase())).size !== rows.length) { setErr('Размеры не должны повторяться'); return }
      if (rows.some((v) => !Number.isInteger(v.price) || v.price < 0)) { setErr('Цена каждого размера — целое число рублей'); return }
      setBusy(true)
      setErr('')
      try {
        const r = await api<{ id: number }>('/product-groups', {
          method: 'POST',
          body: withGroups(withMedia({
            id: groupId ?? undefined,
            name: d.name.trim(), icon: d.icon || 'Coffee', description: d.description || null,
            categoryId: d.categoryId ?? null, sortOrder: d.sortOrder ?? 0,
            // imageUrl шлём только при правке медиа и только если он есть: null там = «не трогать».
            ...(mediaDirty && !clearMedia && d.imageUrl ? { imageUrl: d.imageUrl } : {}),
            // null = снять назначение схемы молока (независимо от схемы добавок)
            milkSchemeId: d.milkSchemeId ?? null,
            choiceSchemeId: d.choiceSchemeId ?? null,
            countsAsCup: !!d.countsAsCup, freeEligible: !!d.freeEligible,
            tax: d.tax || undefined, measure: d.measure || undefined,
            variants: rows.map((v) => ({
              id: v.id, label: v.label, price: v.price,
              sizeValue: v.sizeValue ?? null, sizeUnit: v.sizeValue ? v.sizeUnit : null,
              available: v.available,
            })),
          })),
        })
        setGroupId(r.id)
        toast.push(groupId ? 'Размеры сохранены' : 'Товар создан с размерами')
        onSaved()
        onClose()
      } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить') } finally { setBusy(false) }
      return
    }
    if (!Number.isInteger(d.price) || d.price < 0) { setErr('Цена — целое число рублей, не меньше 0'); return }
    setBusy(true)
    setErr('')
    try {
      // POST /products rewrites the whole row, so every field is sent back (unchanged ones keep their value).
      const r = await api<{ id: number }>('/products', {
        method: 'POST',
        body: withGroups(withMedia({
          id: d.id, expectedUpdatedAt: d.id ? (d.updatedAt ?? null) : undefined, name: d.name.trim(), price: d.price, icon: d.icon || 'Coffee', available: !!d.available,
          description: d.description || null, categoryId: d.categoryId ?? null,
          // Фото — только при реальной правке и только если URL есть; удаление — флагом clearMedia.
          ...((mediaDirty && !clearMedia && d.imageUrl) || (!d.id && d.imageUrl) ? { imageUrl: d.imageUrl } : {}),
          sortOrder: d.sortOrder ?? 0, milkSchemeId: d.milkSchemeId ?? null, choiceSchemeId: d.choiceSchemeId ?? null,
          recipeText: d.recipeText ?? null, recipeCostRub: d.recipeCostRub ?? null, recipeSeconds: d.recipeSeconds ?? null,
          countsAsCup: !!d.countsAsCup, freeEligible: !!d.freeEligible,
          sizeValue: d.sizeValue ?? null, sizeUnit: d.sizeValue ? (d.sizeUnit ?? 'g') : null, calories: d.calories ?? null,
          proteinG: d.proteinG ?? null, fatG: d.fatG ?? null, carbsG: d.carbsG ?? null,
          isPopular: !!d.isPopular, isDessert: !!d.isDessert, badge: d.badge ?? null,
          tax: d.tax || undefined, measure: d.measure || undefined, costPriceKopecks: d.costPriceKopecks ?? undefined,
          seasonStartAt: d.seasonStartAt ?? null, seasonEndAt: d.seasonEndAt ?? null, evotorExtraJson: d.evotorExtraJson ?? null,
          // Комбо: флаг + состав сохраняются вместе с карточкой. При снятии флага состав очищается на бэкенде.
          isCombo,
          ...(isCombo
            ? {
                comboAutoApply: comboAuto,
                comboComponents: comboLines
                  .filter((l): l is { productId: number; qty: number } => typeof l.productId === 'number')
                  .map((l, i) => ({ productId: l.productId, qty: l.qty, sortOrder: i })),
              }
            : {}),
        })),
      })
      await api(`/products/${r.id}/stores`, { method: 'PUT', body: { storeUuids: d.storeUuids } })
      toast.push(d.id ? 'Товар сохранён' : 'Товар создан')
      onSaved()
      onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить') } finally { setBusy(false) }
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={d.id ? 'Товар' : 'Новый товар'}
      footer={<><Button variant="secondary" onClick={onClose}>Отмена</Button><Button onClick={save} loading={busy}>Сохранить</Button></>}
    >
      {err && <ErrorBox message={err} />}
      <div className="mt-3" />
      <Field label="Название"><Input value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={60} /></Field>
      <div className="mb-3 rounded-xl border border-line px-3 py-2">
        <Check
          label="Комбо (одна позиция на кассе)"
          checked={isCombo}
          onChange={(v) => { setIsCombo(v); if (!v) setComboLines([]) }}
        />
        <p className="mt-1 text-[12px] text-ink-secondary">
          {isCombo
            ? 'Карточка комбо: цена одна, состав — из уже существующих товаров. На кассу уходит одной позицией.'
            : 'Включите, если это набор из нескольких товаров по одной цене.'}
        </p>
        {isCombo && (
          <div className="mt-3">
            <Check label="Собирать автоматически при добавлении компонента" checked={comboAuto} onChange={setComboAuto} />
            <p className="mt-3 mb-1 text-[13px] font-semibold">Состав комбо</p>
            {comboLoading && <p className="text-[12px] text-ink-secondary">Загружаем состав…</p>}
            <div className="space-y-2">
              {comboLines.map((line, i) => (
                <div key={i} className="flex gap-2">
                  <Select
                    className="flex-1"
                    value={line.productId ?? ''}
                    onChange={(e) => {
                      const v = e.target.value ? Number(e.target.value) : null
                      setComboLines(comboLines.map((x, j) => (j === i ? { ...x, productId: v } : x)))
                    }}
                  >
                    <option value="">Выберите товар</option>
                    {comboCandidates.map((p) => (
                      <option key={p.id} value={p.id} disabled={comboLines.some((x, j) => j !== i && x.productId === p.id)}>
                        {p.name} · {fmtNum(p.price)} ₽
                      </option>
                    ))}
                  </Select>
                  <Input
                    type="number" inputMode="numeric" min={1} className="w-20"
                    value={line.qty}
                    onChange={(e) => {
                      const q = Math.max(1, Math.floor(Number(e.target.value) || 1))
                      setComboLines(comboLines.map((x, j) => (j === i ? { ...x, qty: q } : x)))
                    }}
                  />
                  <Button type="button" variant="secondary" onClick={() => setComboLines(comboLines.filter((_, j) => j !== i))}>
                    Убрать
                  </Button>
                </div>
              ))}
            </div>
            <Button
              type="button" variant="secondary" className="mt-2"
              disabled={comboLines.length >= 10}
              onClick={() => setComboLines([...comboLines, { productId: null, qty: 1 }])}
            >
              <Plus size={16} /> Добавить товар
            </Button>
            {comboLines.filter((l) => l.productId != null).length < 2 && (
              <p className="mt-1 text-[12px] text-ink-secondary">Нужно минимум два товара в составе.</p>
            )}
          </div>
        )}
      </div>
      {isCombo ? null : variants ? (
        <div className="mb-3 rounded-xl border border-line p-3">
          <div className="text-[15px] font-semibold">Размеры и объёмы</div>
          <p className="text-xs text-ink-secondary mt-0.5 mb-2">
            На кассе каждый размер — отдельная позиция со своей ценой. Гость в приложении и бариста видят одну карточку.
          </p>
          <div className="grid grid-cols-[1fr_84px_58px_24px] gap-2 text-[12px] text-ink-tertiary mb-1">
            <span>Объём</span><span>Цена, ₽</span><span>Ед.</span><span />
          </div>
          <div className="space-y-2">
            {variants.map((v, i) => (
              <div key={v.id ?? `new-${i}`} className="grid grid-cols-[1fr_84px_58px_24px] items-center gap-2">
                <Input
                  value={v.label}
                  placeholder="200 мл"
                  maxLength={24}
                  onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                />
                <Input
                  type="number" inputMode="numeric" min={0}
                  value={Number.isFinite(v.price) ? v.price : ''}
                  onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, price: e.target.value === '' ? NaN : Number(e.target.value) } : x)))}
                />
                <Select
                  value={v.sizeUnit}
                  onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, sizeUnit: e.target.value as 'g' | 'ml' } : x)))}
                >
                  <option value="ml">мл</option>
                  <option value="g">г</option>
                </Select>
                <button
                  type="button"
                  aria-label={`Удалить размер ${v.label || i + 1}`}
                  className="text-ink-tertiary hover:text-bad"
                  onClick={() => setVariants(variants.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              type="button" variant="secondary"
              onClick={() => setVariants([...variants, { label: '', price: d.price, sizeValue: null, sizeUnit: 'ml', available: true }])}
            >
              <Plus size={16} /> Добавить размер
            </Button>
            <Button
              type="button" variant="ghost"
              onClick={async () => {
                if (!groupId) { setVariants(null); return }
                setBusy(true)
                try {
                  await api(`/product-groups/${groupId}`, { method: 'DELETE' })
                  toast.push('Размеры разъединены в отдельные товары')
                  onSaved()
                  onClose()
                } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') } finally { setBusy(false) }
              }}
            >
              Разъединить
            </Button>
          </div>
          <p className="text-xs text-ink-secondary mt-2">
            На кассе: {variants.slice(0, 3).map((v) => `«${d.name.trim()} ${v.label.trim() || '…'}»`).join(', ')}
            {variants.length > 3 ? ' и т.д.' : ''}
          </p>
        </div>
      ) : (
        <Button
          type="button" variant="secondary" className="mb-3"
          onClick={() => setVariants([{
            id: d.id,
            label: d.sizeValue ? `${d.sizeValue} ${d.sizeUnit === 'g' ? 'г' : 'мл'}` : '200 мл',
            price: d.price,
            sizeValue: d.sizeValue ?? null,
            sizeUnit: d.sizeUnit ?? 'ml',
            available: !!d.available,
          }])}
        >
          <Plus size={16} /> Добавить размеры
        </Button>
      )}
      {!variants && (
        <Field label="Цена, ₽"><Input type="number" inputMode="numeric" min={0} value={Number.isFinite(d.price) ? d.price : ''} onChange={(e) => set('price', e.target.value === '' ? NaN : Number(e.target.value))} /></Field>
      )}
      <Field label="Группа">
        <Select value={d.categoryId ?? ''} onChange={(e) => set('categoryId', e.target.value ? Number(e.target.value) : null)}>
          <option value="">Без группы</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      <div className="mb-3 rounded-xl border border-line p-3">
        <div className="mb-1 flex items-center justify-between gap-3"><span className="text-[15px]">В продаже</span><Toggle checked={!!d.available} onChange={(v) => set('available', v ? 1 : 0)} label="В продаже" /></div>
        {d.id && stores.length > 0 && (
          <div className="mb-3 rounded-xl border border-line p-3">
            <div className="text-sm font-semibold mb-2">Доступность по точкам (приложение 6.7; не скрывает позицию в меню Эвотор)</div>
            <p className="text-xs text-ink-secondary mb-2">Если не задано — действует глобальный «В продаже». На кассу Эвотор это не пушится автоматически.</p>
            <div className="space-y-2">
              {stores.filter((s) => s.sync_enabled !== 0).map((s) => {
                const uuid = String(s.uuid || s.storeUuid || s.id)
                const checked = storeAvail[uuid] !== undefined ? storeAvail[uuid] : !!d.available
                return (
                  <div key={String(uuid)} className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate">{s.name || uuid}</span>
                    <Toggle
                      checked={checked}
                      label={s.name || uuid}
                      onChange={async (v) => {
                        setStoreAvail((m) => ({ ...m, [uuid]: v }))
                        try {
                          await api(`/products/${d.id}/availability`, { method: 'PUT', body: { storeUuid: uuid, available: v } })
                        } catch (e) {
                          toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
                        }
                      }}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <Check checked={!!d.countsAsCup} onChange={(v) => set('countsAsCup', v ? 1 : 0)} label="Считается чашкой (идёт в счётчик лояльности)" />
        <Check
          checked={!!d.freeEligible}
          onChange={(v) => set('freeEligible', v ? 1 : 0)}
          label="Можно выдать бесплатно по лояльности (иначе касса не предложит подарок на эту позицию)"
        />
      </div>
      <Field label="На каких точках продаётся" hint={stores.length ? 'Показаны только точки с включённой синхронизацией' : 'Нет точек с включённой синхронизацией — см. раздел «Касса»'}>
        <div className="rounded-xl border border-line px-3">
          {stores.map((s) => (
            <Check key={s.uuid} label={s.name ?? s.uuid.slice(0, 8)} checked={d.storeUuids.includes(s.uuid)}
              onChange={(v) => set('storeUuids', v ? [...d.storeUuids, s.uuid] : d.storeUuids.filter((x) => x !== s.uuid))} />
          ))}
          {!stores.length && <p className="py-3 text-sm text-ink-secondary">—</p>}
        </div>
      </Field>
      {!isCombo && (
        <>
      <CategoryPicker
        productId={d.id}
        selected={addonCategories ?? []}
        onChange={setAddonCategories}
        onSaved={onSaved}
      />
      <SizeTechcardsBlock productId={d.id} onChanged={onSaved} />
      <RolesEditor
        productId={d.id}
        isMono={d.isMono ?? null}
        groupIsMono={d.groupIsMono ?? null}
        stockItemId={d.stockItemId ?? null}
        onSaved={onSaved}
      />
      <MilkEditor
        productId={d.id}
        variants={milkVariantDraft}
        products={products.map((p) => ({ id: p.id, name: p.name, price: p.price }))}
        required={d.milkSchemeId != null ? milkSchemes.find((sc) => sc.id === d.milkSchemeId)?.required : undefined}
        onSaved={onSaved}
      />
      <details className="mb-3 rounded-xl border border-line px-3 py-2">
        <summary className="cursor-pointer text-[13px] text-ink-secondary">Легаси: назначить готовую схему молока</summary>
      <Field
        label="Схема молока"
        hint={
          milkSchemes.length
            ? 'Отдельная схема: обычное молоко — бесплатно и без чека, платное пробивается отдельным товаром. Схемы добавок не касается.'
            : 'Схем молока ещё нет — создайте их в разделе «Схемы молока».'
        }
      >
        <Select value={d.milkSchemeId ?? ''} onChange={(e) => set('milkSchemeId', e.target.value ? Number(e.target.value) : null)}>
          <option value="">Без схемы молока</option>
          {milkSchemes.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (выключена)'}</option>)}
        </Select>
      </Field>
      </details>
      <Field
        label="Обязательный выбор (без цены)"
        hint={
          choiceSchemes.length
            ? 'Например, «с корицей / без корицы»: гость обязан выбрать, сумма не меняется, бариста видит выбор на чеке. Без схемы — блока на кассе нет.'
            : 'Схем выбора ещё нет — создайте их в разделе «Обязательный выбор».'
        }
      >
        <Select value={d.choiceSchemeId ?? ''} onChange={(e) => set('choiceSchemeId', e.target.value ? Number(e.target.value) : null)}>
          <option value="">Без обязательного выбора</option>
          {choiceSchemes.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (выключена)'}</option>)}
        </Select>
      </Field>
      <Field label="Вес или объём" hint="Необязательно. Гость видит на карточке меню, например «250 мл».">
        <div className="flex gap-2">
          <Input type="number" inputMode="numeric" min={1} className="flex-1" value={d.sizeValue ?? ''} placeholder="250"
            onChange={(e) => set('sizeValue', e.target.value === '' ? null : Number(e.target.value))} />
          <Select className="w-28" value={d.sizeUnit ?? 'g'} onChange={(e) => set('sizeUnit', e.target.value as 'g' | 'ml')}>
            <option value="g">г</option>
            <option value="ml">мл</option>
          </Select>
        </div>
      </Field>
      <Field label="Калорийность, ккал" hint="Необязательно. На порцию; гость видит по нажатию на «i» в меню и плиткой на карточке.">
        <Input type="number" inputMode="numeric" min={0} value={d.calories ?? ''} placeholder="120"
          onChange={(e) => set('calories', e.target.value === '' ? null : Number(e.target.value))} />
      </Field>
      <Field label="Кофеин, мг на порцию" hint="Drinkit-карточка показывает кофеин и пересчитывает его на количество.">
        <Input type="number" inputMode="numeric" min={0} value={d.caffeineMg ?? ''} placeholder="258"
          onChange={(e) => set('caffeineMg', e.target.value === '' ? null : Number(e.target.value))} />
      </Field>
      <Field label="Без кофеина" hint="Напиток попадает в фильтр «без кофеина» на экране категории.">
        <label className="inline-flex items-center gap-2 text-[15px]">
          <input type="checkbox" checked={!!d.isDecaf} onChange={(e) => set('isDecaf', e.target.checked ? 1 : 0)} />
          Декаф
        </label>
      </Field>
      <Field label="КБЖУ на порцию" hint="Белки, жиры и углеводы в граммах — плитки на карточке товара в меню. Пусто — блок не показывается.">
        <div className="grid grid-cols-3 gap-2">
          <Input type="number" inputMode="decimal" min={0} step="0.1" value={d.proteinG ?? ''} placeholder="Белки"
            aria-label="Белки, г" onChange={(e) => set('proteinG', e.target.value === '' ? null : Number(e.target.value))} />
          <Input type="number" inputMode="decimal" min={0} step="0.1" value={d.fatG ?? ''} placeholder="Жиры"
            aria-label="Жиры, г" onChange={(e) => set('fatG', e.target.value === '' ? null : Number(e.target.value))} />
          <Input type="number" inputMode="decimal" min={0} step="0.1" value={d.carbsG ?? ''} placeholder="Углеводы"
            aria-label="Углеводы, г" onChange={(e) => set('carbsG', e.target.value === '' ? null : Number(e.target.value))} />
        </div>
      </Field>
      <Field label="Бейдж в меню" hint="Один бейдж на карточке: «Хит», «Сезон» или «Новинка».">
        <Select value={d.badge ?? ''} onChange={(e) => set('badge', (e.target.value || null) as Product['badge'])}>
          <option value="">Без бейджа</option>
          <option value="hit">Хит</option>
          <option value="seasonal">Сезон</option>
          <option value="new">Новинка</option>
        </Select>
      </Field>
      <Field label="Блок «Популярное»" hint="Попадает в подборку «Популярное» на экране меню (до 4 позиций, по порядку сортировки).">
        <label className="inline-flex items-center gap-2 text-[15px]">
          <input type="checkbox" checked={!!d.isPopular} onChange={(e) => set('isPopular', e.target.checked ? 1 : 0)} />
          Показывать в «Популярном»
        </label>
      </Field>
      <Field label="Десерт / выпечка" hint="Используется в отчёте по продавцам для метрики «десерты». Если выключено — десерт определяется только резервно по категории/названию.">
        <label className="inline-flex items-center gap-2 text-[15px]">
          <input type="checkbox" checked={!!d.isDessert} onChange={(e) => set('isDessert', e.target.checked ? 1 : 0)} />
          Считать десертом в аналитике
        </label>
      </Field>
      <Field label="Описание"><Input value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} maxLength={500} /></Field>
      <Field label="Рецепт (для бариста)" hint="Текст виден на кассе и в админке">
        <textarea
          className="w-full rounded-xl border border-line px-3 py-2 text-[15px] min-h-[88px]"
          value={d.recipeText ?? ''}
          onChange={(e) => set('recipeText', e.target.value)}
          maxLength={4000}
        />
      </Field>
        </>
      )}
      <Field label="Медиа товара" hint="Фото или видео 4:5 — то, что гость видит в меню. Видео играет без звука на карточке товара.">
        <div className="mb-2 flex gap-1 rounded-full border border-line bg-white p-0.5 w-fit" role="group" aria-label="Тип медиа">
          {(['image', 'video'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setMedia('mediaType', k)}
              aria-pressed={(d.mediaType ?? 'image') === k}
              className={`min-h-8 px-3 rounded-full text-[13px] font-semibold transition-colors ${
                (d.mediaType ?? 'image') === k ? 'bg-brand text-white' : 'text-ink-secondary'
              }`}
            >
              {k === 'image' ? 'Фото' : 'Видео'}
            </button>
          ))}
        </div>
        {(() => {
          const poster = d.posterUrl || currentImage
          if (!poster && !d.videoUrl) {
            return <p className="text-sm text-ink-secondary mb-2">Медиа ещё нет — в меню будет нейтральная заглушка.</p>
          }
          return (
            <div className="mb-2 flex items-start gap-3">
              {d.mediaType === 'video' && d.videoUrl ? (
                <video src={d.videoUrl} poster={poster ?? undefined} muted loop playsInline className="h-20 w-16 rounded-xl object-cover border border-line bg-surface-secondary" />
              ) : (
                <img src={poster ?? ''} alt="" className="h-20 w-16 rounded-xl object-cover border border-line bg-surface-secondary" />
              )}
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setMediaDirty(true)
                    setClearMedia(true)
                    setD({ ...d, imageUrl: null, videoUrl: null, posterUrl: null, mediaType: 'image' })
                  }}
                >
                  Удалить медиа
                </Button>
              </div>
            </div>
          )
        })()}
        <Input
          value={d.mediaType === 'video' ? (d.videoUrl ?? '') : (d.imageUrl ?? groupImage ?? '')}
          onChange={(e) => setMedia(d.mediaType === 'video' ? 'videoUrl' : 'imageUrl', e.target.value || null)}
          placeholder="https://… или /uploads/…"
          aria-label={d.mediaType === 'video' ? 'Адрес видео' : 'Адрес фото'}
        />
        {d.mediaType === 'video' ? (
          <div className="mt-2">
            <Field label="Кадр-обложка" hint="Показывается в сетке меню и до старта видео">
              <Input value={d.posterUrl ?? ''} onChange={(e) => setMedia('posterUrl', e.target.value || null)} placeholder="/uploads/…" />
            </Field>
          </div>
        ) : null}
      </Field>
      <Field label={d.mediaType === 'video' ? 'Загрузить видео' : 'Загрузить фото'}>
        <input
          type="file"
          accept={d.mediaType === 'video' ? 'video/mp4,video/webm' : 'image/jpeg,image/png,image/webp'}
          className="block w-full text-sm"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (!f) return
            setBusy(true)
            setErr('')
            try {
              const j = await uploadFile(f)
              if (f.type.startsWith('video/')) {
                setMedia('videoUrl', j.url)
                setMedia('mediaType', 'video')
                if (!d.posterUrl && (d.imageUrl || groupImage)) setMedia('posterUrl', (d.imageUrl ?? groupImage) as string)
              } else {
                setMedia('imageUrl', j.url)
                if (d.mediaType === 'video' && !d.posterUrl) setMedia('posterUrl', j.url)
              }
              toast.push(f.type.startsWith('video/') ? 'Видео загружено' : 'Фото загружено')
            } catch (err) {
              setErr(err instanceof Error ? err.message : 'Ошибка загрузки')
            } finally {
              setBusy(false)
              e.target.value = ''
            }
          }}
        />
        {d.mediaType === 'video' ? (
          <p className="mt-1 text-[12px] text-ink-secondary">MP4/WebM до 20 МБ. Обложку лучше загрузить фото — она показывается в сетке.</p>
        ) : (
          <p className="mt-1 text-[12px] text-ink-secondary">JPEG/PNG/WebP до 2 МБ. Пропорция 4:5 — так карточка не обрежется.</p>
        )}
      </Field>
      {!isCombo && (
      <details className="mb-3">
        <summary className="cursor-pointer text-sm font-semibold text-brand">Дополнительно</summary>
        <div className="mt-3">
          <Field label="Иконка в приложении"><Input value={d.icon ?? 'Coffee'} onChange={(e) => set('icon', e.target.value)} maxLength={24} /></Field>
          <Field label="Порядок сортировки"><Input type="number" value={d.sortOrder ?? 0} onChange={(e) => set('sortOrder', Number(e.target.value) || 0)} /></Field>
          <Field label="Налог"><Input value={d.tax ?? ''} onChange={(e) => set('tax', e.target.value)} placeholder="NO_VAT" /></Field>
          <Field label="Единица измерения"><Input value={d.measure ?? ''} onChange={(e) => set('measure', e.target.value)} placeholder="шт" /></Field>
          <Field label="Себестоимость, ₽"><Input type="number" min={0} value={d.recipeCostRub ?? ''} onChange={(e) => set('recipeCostRub', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Время приготовления, сек"><Input type="number" min={0} value={d.recipeSeconds ?? ''} onChange={(e) => set('recipeSeconds', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        </div>
      </details>
      )}
      {d.id && d.evotorLinks && d.evotorLinks.some((l) => l.lastError) && (
        <Banner tone="bad">Последняя выгрузка в Эвотор: {d.evotorLinks.find((l) => l.lastError)?.lastError}</Banner>
      )}

      {!isCombo && (d.id ? (
        <details className="rounded-xl border border-line open:shadow-sm">
          <summary className="cursor-pointer px-3 py-2.5 text-[14px] font-semibold">Списание со склада (нормы)</summary>
          <div className="space-y-3 border-t border-line px-3 py-3">
            <p className="text-[12px] text-ink-secondary">
              Сколько сырья списывать с одной продажи. Без нормы SELL не уменьшает остаток.
            </p>
            {stockNorms.length > 0 && (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {stockNorms.map((n) => (
                  <li key={n.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <span>
                      <span className="font-medium">{n.itemName ?? n.stockItemId}</span>
                      <span className="ml-2 font-mono text-ink-secondary">{n.qty} {n.unit ?? ''}</span>
                      {(() => {
                        const src = normSourceBadge(n.source ?? null, n.techCardName ?? null)
                        return <span className="ml-2" title={src.title}><Badge tone={src.tone} icon={false}>{src.label}</Badge></span>
                      })()}
                    </span>
                    <Button size="sm" variant="ghost" loading={normBusy} onClick={() => removeNorm(n.id)}>Удалить</Button>
                  </li>
                ))}
              </ul>
            )}
            {!stockNorms.length && (
              <p className="text-[12px] text-warn">Норм нет — позиция в риске на складе.</p>
            )}
            {/* P10: не блокируем правку — только предупреждаем про перезапись картой. */}
            {(() => {
              const warn = manualNormWarning(stockNorms[0]?.techCardName ?? null)
              return warn ? <Banner tone="warn">{warn}</Banner> : null
            })()}
            <div className="grid gap-2 sm:grid-cols-3">
              <Field label="Позиция склада">
                <Select value={normItemId} onChange={(e) => setNormItemId(e.target.value)}>
                  <option value="">—</option>
                  {stockItems.map((it) => (
                    <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>
                  ))}
                </Select>
              </Field>
              <Field label="Кол-во на 1 шт.">
                <Input type="number" min={0} step="any" value={normQty} onChange={(e) => setNormQty(e.target.value)} />
              </Field>
              <div className="flex items-end">
                <Button size="sm" loading={normBusy} disabled={!normItemId || !stockItems.length} onClick={addNorm}>Добавить</Button>
              </div>
            </div>
            {!stockItems.length && (
              <p className="text-[12px] text-ink-secondary">Сначала заведите номенклатуру в разделе «Склад».</p>
            )}
          </div>
        </details>
      ) : (
        <p className="text-[12px] text-ink-secondary">Сохраните товар, чтобы задать нормы списания.</p>
      ))}
      {d.id && <ProductCostSourcePanel productId={d.id} />}
    </Drawer>
  )
}

/* ───────── bulk drawer ───────── */
function BulkDrawer({ ids, onClose, onDone, categories, stores }: { ids: number[]; onClose: () => void; onDone: () => void; categories: Category[]; stores: EvotorStore[] }) {
  const toast = useToast()
  const [mode, setMode] = useState<'none' | 'price' | 'delta' | 'percent'>('none')
  const [amount, setAmount] = useState('')
  const [available, setAvailable] = useState('')
  const [cat, setCat] = useState('')
  const [cup, setCup] = useState('')
  const [free, setFree] = useState('')
  const [storeEnable, setStoreEnable] = useState('')
  const [storeDisable, setStoreDisable] = useState('')
  const [plan, setPlan] = useState<BulkPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const body = (dryRun: boolean) => {
    const patch: Record<string, unknown> = {}
    const n = Number(amount)
    if (mode !== 'none') {
      if (amount === '' || !Number.isFinite(n)) throw new Error('Введите число для цены')
      if (mode === 'price') patch.price = n
      if (mode === 'delta') patch.priceDelta = n
      if (mode === 'percent') patch.pricePercent = n
    }
    if (available) patch.available = available === '1'
    if (cat) patch.categoryId = cat === 'none' ? null : Number(cat)
    if (cup) patch.countsAsCup = cup === '1'
    if (free) patch.freeEligible = free === '1'
    return {
      ids, dryRun,
      patch: Object.keys(patch).length ? patch : undefined,
      stores: storeEnable || storeDisable ? { enable: storeEnable ? [storeEnable] : [], disable: storeDisable ? [storeDisable] : [] } : undefined,
    }
  }
  const run = async (dryRun: boolean) => {
    setBusy(true); setErr('')
    try {
      const r = await api<BulkPlan & { stores?: { enable: string[]; disable: string[] } }>('/products/bulk', { method: 'POST', body: body(dryRun) })
      if (dryRun) setPlan(r)
      else { toast.push(`Изменено товаров: ${r.changedProducts}`); onDone(); onClose() }
    } catch (e) { setErr(e instanceof Error ? e.message : 'Ошибка') } finally { setBusy(false) }
  }
  const touched = () => { setPlan(null) }
  const sel = (v: string, f: (x: string) => void, children: React.ReactNode) => (
    <Select value={v} onChange={(e) => { f(e.target.value); touched() }}>{children}</Select>
  )
  const yn = <><option value="">Не менять</option><option value="1">Да</option><option value="0">Нет</option></>
  return (
    <Drawer open onClose={onClose} title={`Изменить товары: ${ids.length}`} wide
      footer={<>
        <Button variant="secondary" onClick={onClose}>Отмена</Button>
        {!plan ? <Button onClick={() => run(true)} loading={busy}>Показать, что изменится</Button>
          : <Button onClick={() => run(false)} loading={busy} disabled={!plan.changedProducts && !storeEnable && !storeDisable}>Применить</Button>}
      </>}>
      {err && <ErrorBox message={err} />}
      <Field label="Цена">
        <div className="grid grid-cols-[1fr_1fr] gap-2">
          {sel(mode, (v) => setMode(v as typeof mode), <><option value="none">Не менять</option><option value="price">Задать цену, ₽</option><option value="delta">Прибавить / убавить, ₽</option><option value="percent">Изменить на, %</option></>)}
          <Input type="number" disabled={mode === 'none'} value={amount} onChange={(e) => { setAmount(e.target.value); touched() }} placeholder={mode === 'percent' ? 'например 10 или −5' : 'число'} />
        </div>
      </Field>
      <Field label="В продаже">{sel(available, setAvailable, yn)}</Field>
      <Field label="Группа">{sel(cat, setCat, <><option value="">Не менять</option><option value="none">Без группы</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</>)}</Field>
      <Field label="Считается чашкой">{sel(cup, setCup, yn)}</Field>
      <Field label="Бесплатная позиция">{sel(free, setFree, yn)}</Field>
      <Field label="Включить на точке">{sel(storeEnable, setStoreEnable, <><option value="">—</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name ?? s.uuid.slice(0, 8)}</option>)}</>)}</Field>
      <Field label="Убрать с точки">{sel(storeDisable, setStoreDisable, <><option value="">—</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name ?? s.uuid.slice(0, 8)}</option>)}</>)}</Field>
      {plan && (
        <div className="mt-4">
          <Banner tone={plan.changedProducts ? 'brand' : 'neutral'}>Изменится товаров: <b>{plan.changedProducts}</b> из {plan.products}. Проверьте и нажмите «Применить».</Banner>
          <ul className="max-h-72 divide-y divide-line overflow-auto rounded-xl border border-line text-sm">
            {plan.plan.filter((p) => p.changes.length).map((p) => (
              <li key={p.id} className="px-3 py-2">
                <div className="font-semibold">{p.name}</div>
                {p.changes.map((c) => (
                  <div key={c.field} className="text-ink-secondary">{FIELD_LABEL[c.field] ?? c.field}: {showChangeValue(c.field, c.from, categories)} → <b className="text-ink">{showChangeValue(c.field, c.to, categories)}</b></div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Drawer>
  )
}

/* ───────── products tab ───────── */
export default function MenuProducts() {
  const [sp, setSp] = useSearchParams()
  const toast = useToast()
  const products = useApi<{ products: Product[] }>('/products')
  const cats = useApi<{ categories: Category[] }>('/categories')
  const schemes = useApi<{ schemes: Scheme[] }>('/modifier-schemes')
  const milkSchemes = useApi<{ schemes: MilkScheme[] }>('/milk-schemes')
  const choiceSchemes = useApi<{ schemes: ChoiceScheme[] }>('/choice-schemes')
  // P05: «техкарта / фудкост / маржа» — только чтение существующего расчёта себестоимости.
  // Ошибка/пустота здесь не должна мешать каталогу: колонка показывает «—».
  const techCards = useApi<{ cards: TechCardLike[] }>('/cost/tech-cards')
  const { stores: syncStores } = useSyncStores()
  const tab = (sp.get('tab') ?? 'all') as MenuTab
  const q = sp.get('q') ?? ''
  const group = sp.get('group') ?? 'all'
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'order', dir: 'asc' })
  const [sel, setSel] = useState<Set<string | number>>(new Set())
  const [edit, setEdit] = useState<Draft | null>(null)
  const [bulk, setBulk] = useState(false)
  const [archive, setArchive] = useState<Product | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const patch = (p: Record<string, string | null>) => setSp(setParams(sp, p), { replace: true })

  const all = products.data?.products ?? []
  const categories = cats.data?.categories ?? []
  const cardByProduct = useMemo(() => techCardsByProduct(techCards.data?.cards), [techCards.data])
  const counts = useMemo(() => tabCounts(all), [all])
  const [techFilter, setTechFilter] = useState<'all' | 'no_techcard' | 'tech_issues'>('all')
  const conflictProducts = useMemo(() => techCardConflictProducts(techCards.data?.cards), [techCards.data])
  const statusByProduct = useMemo(() => new Map(all.map((p) => {
    if (techCardNotRequired(p)) return [p.id, 'not_required' as const]
    if (conflictProducts.has(p.id)) return [p.id, 'conflict' as const]
    return [p.id, techCardBadge(cardByProduct.get(p.id)).status]
  })), [all, cardByProduct, conflictProducts])
  const groupSummary = useMemo(() => {
    const out = new Map<number, { total: number; linked: number }>()
    for (const p of all) {
      if (p.groupId == null || techCardNotRequired(p)) continue
      const g = out.get(p.groupId) ?? { total: 0, linked: 0 }
      g.total += 1
      if (statusByProduct.get(p.id) && statusByProduct.get(p.id) !== 'missing') g.linked += 1
      out.set(p.groupId, g)
    }
    return out
  }, [all, statusByProduct])
  const baseRows = useMemo(
    () => sortProducts(filterProducts(all, { tab, q, categoryId: group === 'all' ? 'all' : Number(group) }), sort.key, sort.dir),
    [all, tab, q, group, sort],
  )
  const techCounts = useMemo(() => ({
    no_techcard: baseRows.filter((p) => statusByProduct.get(p.id) === 'missing').length,
    tech_issues: baseRows.filter((p) => ['draft', 'no_price', 'conflict'].includes(statusByProduct.get(p.id) ?? '')).length,
  }), [baseRows, statusByProduct])
  const rows = useMemo(() => baseRows.filter((p) => {
    const st = statusByProduct.get(p.id)
    if (techFilter === 'no_techcard') return st === 'missing'
    if (techFilter === 'tech_issues') return st === 'draft' || st === 'no_price' || st === 'conflict'
    return true
  }), [baseRows, techFilter, statusByProduct])

  const quick = async (p: Product, body: Record<string, unknown>) => {
    setBusyId(p.id)
    try {
      await api(`/products/${p.id}`, { method: 'PATCH', body: { ...body, expectedUpdatedAt: p.updatedAt } })
      products.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось сохранить', 'bad')
      products.reload()
    } finally { setBusyId(null) }
  }
  const openEdit = (p: Product) => setEdit({ ...p, storeUuids: p.evotorLinks.filter((l) => l.enabled !== 0).map((l) => l.storeUuid) })
  // ?product=<id> — открыть карточку товара сразу (переход из конструктора «Меню и Ценники» по цене из базы)
  const deepLink = sp.get('product')
  useEffect(() => {
    if (!deepLink || !products.data) return
    const p = all.find((x) => x.id === Number(deepLink))
    if (p) openEdit(p)
    else toast.push('Товар не найден — возможно, его удалили', 'bad')
    patch({ product: null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLink, products.data])
  const doArchive = async () => {
    if (!archive) return
    try { await api(`/products/${archive.id}`, { method: 'DELETE' }); toast.push('Товар убран из продажи'); products.reload() }
    catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
    setArchive(null)
  }

  const cols: Column<Product>[] = [
    {
      key: 'photo',
      header: '',
      hideOnPhone: true,
      render: (row) => row.imageUrl
        ? <img src={row.imageUrl} alt="" className="h-10 w-10 rounded-lg object-cover bg-surface-secondary" />
        : <div className="h-10 w-10 rounded-lg bg-surface-secondary text-[12px] text-brand/40 flex items-center justify-center font-semibold">6.7</div>,
    },
    { key: 'name', header: 'Название', primary: true, sortKey: 'name', render: (p) => <span className={p.available ? '' : 'text-ink-tertiary'}>{p.name}{p.variantLabel ? <span className="text-ink-tertiary"> · {p.variantLabel}</span> : null}</span> },
    { key: 'group', header: 'Группа', sortKey: 'category', render: (p) => p.categoryName ?? <span className="text-ink-tertiary">—</span> },
    {
      key: 'price', header: 'Цена, ₽', align: 'right', sortKey: 'price',
      render: (p) => <PriceCell p={p} busy={busyId === p.id} onSave={(v) => quick(p, { price: v })} />,
    },
    {
      key: 'sale', header: 'В продаже',
      render: (p) => <span onClick={(e) => e.stopPropagation()}><Toggle checked={!!p.available} disabled={busyId === p.id} label={`В продаже: ${p.name}`} onChange={(v) => quick(p, { available: v })} /></span>,
    },
    { key: 'cup', header: 'Чашка', hideOnPhone: true, render: (p) => (p.countsAsCup ? <Badge tone="brand" icon={false}>считается</Badge> : <span className="text-ink-tertiary">нет</span>) },
    {
      // P05: данные уже считает сервер (`/cost/tech-cards`); клиент ничего не пересчитывает.
      // Нет карты/цены — «—», это норма, а не ошибка.
      key: 'techcard', header: 'Техкарта · фудкост', hideOnPhone: true,
      render: (p) => {
        const b = techCardBadge(cardByProduct.get(p.id))
        const g = p.groupId != null ? groupSummary.get(p.groupId) : undefined
        const st = statusByProduct.get(p.id)
        const badge = st === 'not_required'
          ? <span title="Техкарта не требуется: монопродукт/комбо/модификатор" className="text-ink-tertiary">не требуется</span>
          : st === 'conflict'
            ? <Badge tone="bad" icon={false}>конфликт карт</Badge>
            : st === 'missing'
              ? <Badge tone="warn" icon={false}>нет техкарты</Badge>
              : st === 'draft'
                ? <Badge tone="warn" icon={false}>черновик</Badge>
                : st === 'no_price'
                  ? <Badge tone="bad" icon={false}>нет цены</Badge>
                  : <Badge tone={b.tone === 'ok' ? 'ok' : b.tone === 'warn' ? 'warn' : 'neutral'} icon={false}>{b.label}</Badge>
        return <span title={b.title} className="inline-flex items-center gap-1">{badge}{g && g.total > 1 ? <span className="text-[11px] text-ink-tertiary">{g.linked}/{g.total}</span> : null}</span>
      },
    },
    { key: 'sync', header: 'Касса', render: (p) => { const s = SYNC[syncState(p)]; return <Badge tone={s.tone}>{s.label}</Badge> } },
    {
      key: 'act', header: '', align: 'right',
      render: (p) => (
        <span className="inline-flex gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" aria-label={`Изменить ${p.name}`} icon={<Pencil size={14} />} onClick={() => openEdit(p)}>Изменить</Button>
          {p.available ? <Button size="sm" variant="ghost" aria-label={`Убрать ${p.name} из продажи`} icon={<Archive size={14} />} onClick={() => setArchive(p)} /> : null}
        </span>
      ),
    },
  ]

  const selIds = [...sel].map(Number)
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button icon={<Plus size={16} />} onClick={() => setEdit(newProductDefaults(syncStores.map((s) => s.uuid)))}>Новый товар</Button>
        <Button variant="secondary" icon={<Download size={14} />} onClick={() => download('/products.csv', 'products.csv').catch((e) => toast.push(String(e.message ?? e), 'bad'))}>CSV</Button>
      </div>
      <Tabs
        items={[
          { key: 'all', label: 'Все', count: counts.all }, { key: 'on', label: 'В продаже', count: counts.on }, { key: 'hidden', label: 'Скрытые', count: counts.hidden },
          { key: 'errors', label: 'Ошибки кассы', count: counts.errors }, { key: 'nogroup', label: 'Без группы', count: counts.nogroup },
        ]}
        value={tab}
        onChange={(k) => patch({ tab: k === 'all' ? null : k })}
      />
      <div className="mb-3 grid gap-2 sm:grid-cols-[1fr_auto]">
        <Input value={q} onChange={(e) => patch({ q: e.target.value })} placeholder="Поиск по названию" aria-label="Поиск товара" />
        <Select value={group} onChange={(e) => patch({ group: e.target.value === 'all' ? null : e.target.value })} aria-label="Группа">
          <option value="all">Все группы</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" variant={techFilter === 'all' ? 'secondary' : 'ghost'} onClick={() => setTechFilter('all')}>Все техкарты</Button>
        <Button size="sm" variant={techFilter === 'no_techcard' ? 'secondary' : 'ghost'} onClick={() => setTechFilter('no_techcard')}>Без техкарты ({techCounts.no_techcard})</Button>
        <Button size="sm" variant={techFilter === 'tech_issues' ? 'secondary' : 'ghost'} onClick={() => setTechFilter('tech_issues')}>Проблемные ({techCounts.tech_issues})</Button>
      </div>
      {sel.size > 0 && (
        <div className="sticky top-14 z-20 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-brand p-3 text-white shadow-soft">
          <span className="text-sm font-semibold">Выбрано: {sel.size}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setBulk(true)}>Изменить выбранные</Button>
            <Button size="sm" variant="ghost" className="!text-white hover:!bg-white/20" onClick={() => setSel(new Set())}>Снять</Button>
          </div>
        </div>
      )}
      {products.error && <ErrorBox message={products.error} onRetry={products.reload} />}
      {products.loading && !products.data && <Spinner />}
      {tab === 'errors' && products.data && rows.length === 0 && (
        <Banner tone="ok">
          Ошибок кассы нет: у всех товаров есть связь с Эвотором. Ошибки обработки чеков — в разделе «Сегодня».
        </Banner>
      )}
      {products.data && (tab !== 'errors' || rows.length > 0) && (
        <DataTable
          rows={rows}
          columns={cols}
          rowKey={(p) => p.id}
          selection={sel}
          onSelectionChange={setSel}
          sort={sort}
          onSort={(k) => setSort((s) => ({ key: k as SortKey, dir: s.key === k && s.dir === 'asc' ? 'desc' : 'asc' }))}
          onRowClick={openEdit}
          rowClassName={(p) => {
            const st = statusByProduct.get(p.id)
            return st === 'conflict' ? 'an2-row-conflict' : st === 'missing' ? 'an2-row-missing' : st === 'draft' ? 'an2-row-draft' : st === 'no_price' ? 'an2-row-noprice' : undefined
          }}
        />
      )}
      <p className="mt-3 text-xs text-ink-secondary">Показано {fmtNum(rows.length)} из {fmtNum(all.length)}. «Убрать из продажи» скрывает товар, а не удаляет: история чеков остаётся целой.</p>

      <ProductDrawer draft={edit} onClose={() => setEdit(null)} onSaved={() => { products.reload(); techCards.reload() }} categories={categories}
        schemes={schemes.data?.schemes ?? []} milkSchemes={milkSchemes.data?.schemes ?? []} choiceSchemes={choiceSchemes.data?.schemes ?? []}
        stores={syncStores} products={all} />
      {bulk && <BulkDrawer ids={selIds} onClose={() => setBulk(false)} onDone={() => { setSel(new Set()); products.reload() }} categories={categories} stores={syncStores} />}
      <ConfirmDialog open={!!archive} title="Убрать из продажи?" confirmLabel="Убрать" danger onConfirm={doArchive} onCancel={() => setArchive(null)}>
        «{archive?.name}» исчезнет из приложения и с кассы на включённых точках. Вернуть можно переключателем «В продаже».
      </ConfirmDialog>
    </>
  )
}

function PriceCell({ p, onSave, busy }: { p: Product; onSave: (v: number) => void; busy: boolean }) {
  const [v, setV] = useState<string | null>(null)
  if (v === null) {
    return <button type="button" disabled={busy} onClick={(e) => { e.stopPropagation(); setV(String(p.price)) }} className="min-h-[36px] rounded-lg px-2 font-semibold tabular-nums hover:bg-brand-soft" aria-label={`Изменить цену: ${p.name}`}>{fmtNum(p.price)}</button>
  }
  const commit = () => {
    const n = Number(v)
    setV(null)
    if (v !== '' && Number.isInteger(n) && n >= 0 && n !== p.price) onSave(n)
  }
  return (
    <input
      autoFocus type="number" inputMode="numeric" min={0} value={v} aria-label={`Цена: ${p.name}`}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setV(null) }}
      className="min-h-[36px] w-24 rounded-lg border border-brand-mid px-2 text-right tabular-nums"
    />
  )
}
