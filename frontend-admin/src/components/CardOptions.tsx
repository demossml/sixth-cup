/**
 * Добавки и молоко прямо в карточке товара.
 *
 * Владельцу не нужно открывать разделы «Схемы добавок» и «Схемы молока»: он правит состав
 * на карточке. Схемы остаются общими на сервере — при сохранении общая схема клонируется
 * (copy-on-write), поэтому соседние товары не меняются.
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import type { MilkVariant } from '../api/types'
import type { AddonGroup } from '../lib/addonScheme'
import { Button, Check, ErrorBox, Field, Input, Select, useToast } from '../ui/kit'

type AddonProduct = { id: number; name: string; price: number }

/**
 * Допы из «настоящих» групп каталога: группа = «Каталог → Группы», состав — её товары.
 * Своя группа товара в списке не показывается.
 */
type CategoryGood = { id: number; name: string; price: number }
type CategoryChoice = {
  id: number; name: string; sortOrder: number; count: number; goodsList: string[]
  goods?: CategoryGood[]; milkConflict?: boolean; isMilkGroup?: boolean
}

export function CategoryPicker({
  productId, selected, onChange, onSaved,
}: {
  productId: number | undefined
  selected: number[]
  onChange?: (ids: number[]) => void
  onSaved: () => void
}) {
  const toast = useToast()
  const { data, error, loading, reload } = useApi<{
    ownCategoryId: number | null
    selected: number[]
    defaults?: Record<string, number>
    /** Зафиксированное решение «входит / за доплату» по молочным группам. */
    basePricing?: Record<string, 'included' | 'extra'>
    groupPathEnabled?: boolean
    milkConflicts?: string[]
    categories: CategoryChoice[]
  }>(productId ? `/products/${productId}/addon-categories` : null)
  const [picked, setPicked] = useState<number[]>(selected)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [dirty, setDirty] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])
  const [openPreview, setOpenPreview] = useState<number | null>(null)
  /** Дефолтная опция по группам: `categoryId → productId`. */
  const [defaults, setDefaults] = useState<Record<number, number | null>>({})
  /** Решение по молочной группе: `categoryId → included | extra`. */
  const [pricing, setPricing] = useState<Record<number, 'included' | 'extra' | null>>({})

  useEffect(() => { setPicked(selected); setDirty(false) }, [selected])
  useEffect(() => {
    if (!data) return
    setPicked(data.selected ?? [])
    setDefaults(Object.fromEntries(Object.entries(data.defaults ?? {}).map(([k, v]) => [Number(k), Number(v)])))
    setPricing(Object.fromEntries(Object.entries(data.basePricing ?? {}).map(([k, v]) => [Number(k), v])))
  }, [data])

  const toggle = (id: number) => {
    setPicked((list) => {
      const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
      onChange?.(next)
      return next
    })
    if (picked.includes(id)) setDefaults((d) => ({ ...d, [id]: null }))
    setDirty(true)
  }

  const save = async () => {
    if (!productId) { setErr('Сначала сохраните товар — потом группы'); return }
    setBusy(true); setErr('')
    try {
      const res = await api<{ categories: number[]; warnings?: string[] }>(`/products/${productId}/addon-categories`, {
        method: 'POST',
        body: {
          categories: picked,
          defaults: picked.map((cid) => ({ categoryId: cid, productId: defaults[cid] ?? null })),
          basePricing: picked
            .filter((cid) => pricing[cid] !== undefined)
            .map((cid) => ({ categoryId: cid, basePricing: pricing[cid] ?? null })),
        },
      })
      setWarnings(res.warnings ?? [])
      toast.push('Допы сохранены')
      setDirty(false)
      reload()
      onSaved()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить допы') } finally { setBusy(false) }
  }

  const categories = data?.categories ?? []
  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="text-[15px] font-semibold">Допы: группы товаров</div>
      <p className="mt-0.5 mb-2 text-xs text-ink-secondary">
        Группы — те же, что в «Каталог → Группы». Отметили группу → <b>все её товары</b> станут допами
        к этому товару на кассе и в приложении. Группа, в которой лежит сам товар, в списке не показывается.
      </p>
      {loading && !data ? <p className="py-2 text-[13px] text-ink-secondary">Загружаем группы…</p> : null}
      {error ? <ErrorBox message={error} /> : null}
      {err && <ErrorBox message={err} />}
      {warnings.map((w) => (
        <p key={w} className="mb-2 rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">{w}</p>
      ))}
      {(data?.milkConflicts ?? []).map((name) => (
        <p key={name} className="mb-2 rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">
          Группа «{name}» дублирует молоко из схемы — снимите её из допов.
        </p>
      ))}
      {!productId ? <p className="py-2 text-[13px] text-ink-secondary">Сначала сохраните товар.</p> : null}
      {data && data.groupPathEnabled === false && Object.keys(data.basePricing ?? {}).length ? (
        <p className="mb-2 rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">
          Решение сохранено, но групповой путь молока выключен на сервере (MILK_GROUP_PATH) — касса пока работает по схеме.
        </p>
      ) : null}
      {!loading && data && !categories.length ? (
        <p className="py-2 text-[13px] text-ink-secondary">Групп нет — создайте их в «Каталог → Группы».</p>
      ) : null}
      <div className="space-y-1">
        {[...categories]
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
          .map((c) => (
            <div key={c.id} className="flex items-start justify-between gap-3 rounded-lg px-1 py-1.5 hover:bg-canvas">
              <Check
                checked={picked.includes(c.id)}
                onChange={() => { if (!c.milkConflict) toggle(c.id) }}
                label={(
                  <span>
                    {c.name}
                    <span className="ml-2 text-[12px] text-ink-secondary">
                      {c.count > 0 ? `${c.count} тов.` : 'нет товаров'}
                    </span>
                    {c.milkConflict ? (
                      <span className="ml-2 text-[12px] text-warn">молоко уже из схемы — нельзя</span>
                    ) : null}
                  </span>
                )}
              />
              {c.count > 0 ? (
                <button
                  type="button"
                  className="text-[11px] underline text-ink-secondary shrink-0"
                  onClick={() => setOpenPreview(openPreview === c.id ? null : c.id)}
                >
                  {openPreview === c.id ? 'скрыть' : 'состав'}
                </button>
              ) : null}
              {picked.includes(c.id) && c.count > 0 ? (
                <div className="mt-1 w-40 shrink-0">
                  <Select
                    aria-label={`Опция по умолчанию: ${c.name}`}
                    value={defaults[c.id] ?? ''}
                    onChange={(e) => { setDefaults((d) => ({ ...d, [c.id]: e.target.value ? Number(e.target.value) : null })); setDirty(true) }}
                  >
                    <option value="">без выбора</option>
                    {(c.goods ?? []).map((g) => (
                      <option key={g.id} value={g.id}>{g.price ? `${g.name} · ${g.price} ₽` : `${g.name} · 0 ₽`}</option>
                    ))}
                  </Select>
                </div>
              ) : null}
              {picked.includes(c.id) && c.isMilkGroup ? (
                <div className="mt-1 w-56 shrink-0">
                  <Select
                    aria-label={`Как молоко входит в цену: ${c.name}`}
                    value={pricing[c.id] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value === 'included' || e.target.value === 'extra' ? e.target.value : null
                      setPricing((m) => ({ ...m, [c.id]: v }))
                      setDirty(true)
                    }}
                  >
                    <option value="">не решено (как сейчас)</option>
                    <option value="included">Входит в цену</option>
                    <option value="extra">За доплату</option>
                  </Select>
                  <BaseProposalHint productId={productId} categoryId={c.id} />
                </div>
              ) : null}
            </div>
          ))}
      </div>
      {openPreview ? (
        <div className="mt-1 rounded-lg border border-line px-2 py-1.5 text-[12px] text-ink-secondary">
          <span className="font-medium text-ink">{categories.find((c) => c.id === openPreview)?.name}: </span>
          {(categories.find((c) => c.id === openPreview)?.goodsList ?? []).join(', ') || 'товаров нет'}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" onClick={save} loading={busy} disabled={!productId || !dirty}>Сохранить допы</Button>
        <span className="text-[12px] text-ink-secondary">Отмечено групп: {picked.length}</span>
      </div>
    </div>
  )
}

type BaseProposal = {
  kind: 'included' | 'extra' | 'ambiguous' | 'no_data'
  baseProductId: number | null
  baseProductName: string | null
  baseQty: number | null
  reason: string
}

/**
 * Предложение по техкарте (только чтение, фаза 5): «молоко входит / за доплату».
 * Решение фиксирует владелец — здесь только показываем, что говорит состав.
 */
export function BaseProposalHint({ productId, categoryId }: { productId: number | undefined; categoryId: number }) {
  const { data, error, loading } = useApi<{ proposal: BaseProposal | null }>(
    productId ? `/products/${productId}/base-proposal?categoryId=${categoryId}` : null,
  )
  if (!productId) return null
  if (loading && !data) return <p className="mt-1 text-[11px] text-ink-secondary">Сверяем с техкартой…</p>
  if (error) return <p className="mt-1 text-[11px] text-warn">Техкарта не проверена: {error}</p>
  const p = data?.proposal
  if (!p) return null
  const tone = p.kind === 'included' ? 'text-ok' : p.kind === 'no_data' ? 'text-ink-secondary' : 'text-warn'
  return (
    <p className={`mt-1 text-[11px] ${tone}`}>
      По техкарте: {p.kind === 'included' ? p.reason : p.kind === 'extra' ? p.reason : p.reason}
    </p>
  )
}

type SizeTechcardRow = {
  productId: number
  label: string
  price: number
  techCardId: number | null
  techCardStatus: string | null
  lines: number
  baseMilkQty: number | null
  baseMilkItem: string | null
  costRub: number | null
}

/**
 * «Размеры и техкарты» — основное место работы с техкартой.
 * Не отдельный раздел меню: привязка и создание только к SKU карточки, без дублей.
 */
export function SizeTechcardsBlock({ productId, onChanged }: { productId: number | undefined; onChanged?: () => void }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { data, error, loading, reload } = useApi<{ rows: SizeTechcardRow[]; notes: string[] }>(
    productId ? `/products/${productId}/size-techcards` : null,
  )
  const unlinked = useApi<{ cards: { id: number; name: string; productId: number | null }[] }>(
    productId ? '/cost/tech-cards?unlinked=1' : null,
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [linkFor, setLinkFor] = useState<number | null>(null)
  const [pickId, setPickId] = useState<string>('')

  if (!productId) return null
  if (loading && !data) {
    return <div className="mb-3 rounded-xl border border-line p-3 text-[13px] text-ink-secondary">Считаем техкарты размеров…</div>
  }
  if (error) return <div className="mb-3"><ErrorBox message={error} /></div>

  const rows = data?.rows ?? []
  const freeCards = (unlinked.data?.cards ?? []).filter((c) => !c.productId)

  const createFor = async (skuId: number, label: string) => {
    setBusy(`create-${skuId}`)
    try {
      const res = await api<{ techCardId: number; scaledFrom?: { cardName: string; sourceSize: number; targetSize: number; factor: number } }>(`/products/${skuId}/tech-card`, {
        method: 'POST',
        body: { action: 'create', name: label },
      })
      toast.push(res.scaledFrom
        ? `Техкарта создана пропорционально от «${res.scaledFrom.cardName}» (${res.scaledFrom.sourceSize} → ${res.scaledFrom.targetSize}) — проверьте и опубликуйте`
        : 'Техкарта создана и привязана к этому размеру — проверьте и опубликуйте')
      reload()
      unlinked.reload()
      onChanged?.()
      if (res.techCardId) navigate(`/cost?card=${res.techCardId}`)
    } catch (e: unknown) {
      toast.push(String((e as Error)?.message ?? e), 'bad')
    } finally {
      setBusy(null)
    }
  }

  const linkTo = async (skuId: number, techCardId: number) => {
    setBusy(`link-${skuId}`)
    try {
      await api(`/products/${skuId}/tech-card`, {
        method: 'POST',
        body: { action: 'link', techCardId },
      })
      toast.push('Техкарта привязана к размеру')
      setLinkFor(null)
      setPickId('')
      reload()
      unlinked.reload()
      onChanged?.()
    } catch (e: unknown) {
      toast.push(String((e as Error)?.message ?? e), 'bad')
    } finally {
      setBusy(null)
    }
  }

  const unlinkFrom = async (skuId: number, techCardId: number) => {
    setBusy(`unlink-${skuId}`)
    try {
      await api(`/products/${skuId}/tech-card`, {
        method: 'POST',
        body: { action: 'unlink', techCardId },
      })
      toast.push('Техкарта отвязана от размера')
      reload()
      unlinked.reload()
      onChanged?.()
    } catch (e: unknown) {
      toast.push(String((e as Error)?.message ?? e), 'bad')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="mb-1 flex items-center justify-between gap-2">
        <div>
          <div className="text-[15px] font-semibold">Техкарта состава</div>
          <p className="text-[12px] text-ink-secondary">
            Состав и списание живут здесь, на размере карточки. Отдельной закладки «Техкарты» в меню нет.
          </p>
        </div>
        <button type="button" className="text-[11px] underline text-ink-secondary shrink-0" onClick={() => { reload(); unlinked.reload() }}>
          обновить
        </button>
      </div>
      {(data?.notes ?? []).map((n) => (
        <p key={n} className="mb-1 text-[12px] text-warn">{n}</p>
      ))}
      <div className="mb-2 text-[12px] font-medium text-ink-secondary">
        Привязано {rows.filter((r) => r.techCardId).length} из {rows.length} техкарт по размерам
      </div>
      <table className="w-full text-[12px]">
        <thead className="text-left text-ink-secondary">
          <tr>
            <th className="py-1">Размер</th>
            <th className="py-1">Техкарта</th>
            <th className="py-1 text-right">Молоко</th>
            <th className="py-1 text-right">Себест.</th>
            <th className="py-1 text-right">Действия</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.productId} className="border-t border-line align-top" style={!r.techCardId ? { background: '#fff4e5' } : r.techCardStatus === 'draft' ? { background: '#fff9db' } : undefined}>
              <td className="py-2">{r.label} · {r.price} ₽</td>
              <td className="py-2">
                {r.techCardId ? (
                  <span>
                    #{r.techCardId}
                    {r.lines ? `, ${r.lines} стр.` : ', строк нет'}
                    {r.techCardStatus ? ` · ${r.techCardStatus}` : ''}
                  </span>
                ) : (
                  <span className="text-warn">нет</span>
                )}
              </td>
              <td className="py-2 text-right">
                {r.baseMilkQty == null ? '—' : `${Math.round(r.baseMilkQty)}${r.baseMilkItem ? ` (${r.baseMilkItem})` : ''}`}
              </td>
              <td className="py-2 text-right">{r.costRub == null ? '—' : `${r.costRub} ₽`}</td>
              <td className="py-2 text-right">
                <div className="flex flex-col items-end gap-1">
                  {r.techCardId ? (
                    <>
                      <a
                        className="text-[11px] font-semibold text-brand underline"
                        href={`#/cost?card=${r.techCardId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Состав / правка
                      </a>
                      <button
                        type="button"
                        className="text-[11px] underline text-ink-tertiary disabled:opacity-50"
                        disabled={busy === `unlink-${r.productId}`}
                        onClick={() => void unlinkFrom(r.productId, r.techCardId!)}
                      >
                        Отвязать
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="text-[11px] font-semibold text-brand underline disabled:opacity-50"
                        disabled={busy === `create-${r.productId}`}
                        onClick={() => void createFor(r.productId, r.label)}
                      >
                        {busy === `create-${r.productId}` ? '…' : 'Создать техкарту'}
                      </button>
                      <button
                        type="button"
                        className="text-[11px] underline text-ink-secondary"
                        onClick={() => { setLinkFor(r.productId); setPickId('') }}
                      >
                        Привязать существующую
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {linkFor != null && (
        <div className="mt-3 rounded-lg border border-line bg-surface p-3">
          <div className="mb-2 text-[13px] font-semibold">Привязать техкарту к размеру #{linkFor}</div>
          <p className="mb-2 text-[12px] text-ink-secondary">
            Только карты без товара — чтобы не перепривязать чужую карточку и не создать дубль.
          </p>
          {freeCards.length === 0 ? (
            <p className="text-[12px] text-ink-secondary">Свободных техкарт нет. Создайте новую на размере.</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Свободная техкарта">
                <Select value={pickId} onChange={(e) => setPickId(e.target.value)}>
                  <option value="">— выберите —</option>
                  {freeCards.map((c) => (
                    <option key={c.id} value={String(c.id)}>{c.name} (#{c.id})</option>
                  ))}
                </Select>
              </Field>
              <Button
                type="button"
                disabled={!pickId || busy === `link-${linkFor}`}
                loading={busy === `link-${linkFor}`}
                onClick={() => void linkTo(linkFor, Number(pickId))}
              >
                Привязать
              </Button>
              <Button type="button" variant="secondary" onClick={() => setLinkFor(null)}>Отмена</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

type StockItemOption = { id: number; name: string; unit?: string | null }

/**
 * Роли товара для BOM: монопродукт (техкарта не нужна) и связь с ингредиентом склада.
 * Касса эти поля не читает — они нужны админке, отчёту покрытия и будущей базе молока.
 */
export function RolesEditor({
  productId, isMono, groupIsMono, stockItemId, onSaved,
}: {
  productId: number | undefined
  isMono?: number | null
  groupIsMono?: number | null
  stockItemId?: number | null
  onSaved: () => void
}) {
  const toast = useToast()
  const items = useApi<{ items: StockItemOption[] }>('/stock/items?active=1')
  const [mono, setMono] = useState<string>(isMono == null ? 'group' : isMono ? 'yes' : 'no')
  const [item, setItem] = useState<number | null>(stockItemId ?? null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    setMono(isMono == null ? 'group' : isMono ? 'yes' : 'no')
    setItem(stockItemId ?? null)
  }, [isMono, stockItemId, productId])

  const save = async () => {
    if (!productId) { setErr('Сначала сохраните товар'); return }
    setBusy(true); setErr('')
    try {
      await api(`/products/${productId}`, {
        method: 'PATCH',
        body: {
          isMono: mono === 'group' ? null : mono === 'yes',
          stockItemId: item,
        },
      })
      toast.push('Роли сохранены')
      onSaved()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить роли') } finally { setBusy(false) }
  }

  const groupLabel = groupIsMono == null ? 'не настроено' : groupIsMono ? 'да' : 'нет'

  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="text-[15px] font-semibold">Роль и ингредиент</div>
      <p className="mt-0.5 mb-2 text-xs text-ink-secondary">
        Монопродукт — товар, которому техкарта не нужна (молоко, упаковка). Ингредиент связывает товар
        с сырьём склада: из него берётся название базового молока и списание.
      </p>
      {err && <ErrorBox message={err} />}
      <Field label={`Монопродукт (по группе: ${groupLabel})`}>
        <Select value={mono} onChange={(e) => setMono(e.target.value)}>
          <option value="group">Как у группы</option>
          <option value="yes">Да — техкарта не нужна</option>
          <option value="no">Нет — техкарта обязательна</option>
        </Select>
      </Field>
      <Field label="Ингредиент склада" hint="Для монопродукта: из этого названия касса возьмёт подпись базы">
        <Select value={item ?? ''} onChange={(e) => setItem(e.target.value ? Number(e.target.value) : null)}>
          <option value="">— не выбран —</option>
          {(items.data?.items ?? []).map((it) => (
            <option key={it.id} value={it.id}>{it.name}{it.unit ? `, ${it.unit}` : ''}</option>
          ))}
        </Select>
      </Field>
      <Button type="button" onClick={save} loading={busy} disabled={!productId}>Сохранить роли</Button>
    </div>
  )
}

type MilkRow = Pick<MilkVariant, 'productId' | 'label' | 'isDefault' | 'isFree' | 'sendToReceipt'> & { active?: boolean }

export function MilkEditor({
  productId, variants, products, required, onSaved,
}: {
  productId: number | undefined
  variants: MilkRow[]
  products: AddonProduct[]
  /** Обязателен ли выбор молока в этой схеме (undefined — как настроено в схеме). */
  required?: boolean
  onSaved: () => void
}) {
  const toast = useToast()
  const [rows, setRows] = useState<MilkRow[]>(variants)
  const [mustChoose, setMustChoose] = useState<boolean | undefined>(required)
  useEffect(() => { setMustChoose(required) }, [required])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [dirty, setDirty] = useState(false)

  useEffect(() => { setRows(variants); setDirty(false) }, [variants])

  const patch = (idx: number, p: Partial<MilkRow>) => {
    setRows((list) => list.map((r, i) => (i === idx ? { ...r, ...p } : r)))
    setDirty(true)
  }

  const save = async () => {
    if (!productId) { setErr('Сначала сохраните товар — потом молоко'); return }
    if (!rows.length) { setErr('Добавьте хотя бы один вариант молока'); return }
    if (rows.some((r) => !r.label.trim())) { setErr('У каждого варианта должно быть название'); return }
    if (rows.some((r) => r.sendToReceipt && r.productId == null)) { setErr('Для платного варианта выберите товар Эвотор'); return }
    setBusy(true); setErr('')
    try {
      const res = await api<{ cloned: boolean }>(`/products/${productId}/milk`, {
        method: 'POST',
        body: {
          required: mustChoose,
          variants: rows.map((r, i) => ({
            productId: r.productId,
            label: r.label.trim(),
            isDefault: r.isDefault,
            isFree: r.isFree,
            sendToReceipt: r.sendToReceipt,
            sortOrder: i,
            active: r.active !== false,
          })),
        },
      })
      toast.push(res.cloned ? 'Сохранено в копии схемы молока' : 'Молоко сохранено')
      setDirty(false)
      onSaved()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить молоко') } finally { setBusy(false) }
  }

  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="text-[15px] font-semibold">Молоко в карточке</div>
      <p className="mt-0.5 mb-2 text-xs text-ink-secondary">
        «Обычное молоко» — бесплатно и без чека. Платное (кокосовое, овсяное) пробивается отдельным товаром Эвотор.
      </p>
      <div className="mb-2">
        <Check
          checked={mustChoose !== false}
          onChange={(v) => { setMustChoose(v); setDirty(true) }}
          label="Выбор молока обязателен (снимите для напитков, которые бывают без молока)"
        />
      </div>
      {err && <ErrorBox message={err} />}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="rounded-lg border border-line p-2 space-y-1">
            <div className="flex items-center gap-2">
              <Input className="flex-1" value={r.label} placeholder="Обычное молоко" maxLength={60} onChange={(e) => patch(i, { label: e.target.value })} />
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить молоко ${i + 1}`} onClick={() => { setRows((l) => l.filter((_, j) => j !== i)); setDirty(true) }} />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Check checked={r.isFree} label="Бесплатно (без чека)" onChange={(v) => patch(i, { isFree: v, sendToReceipt: v ? false : r.sendToReceipt })} />
              <Check checked={r.sendToReceipt} label="Пробивать в чек" onChange={(v) => patch(i, { sendToReceipt: v, isFree: v ? false : r.isFree })} />
              <Check checked={r.isDefault} label="По умолчанию" onChange={(v) => patch(i, { isDefault: v })} />
            </div>
            {r.sendToReceipt && (
              <Select value={r.productId ?? ''} onChange={(e) => patch(i, { productId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">— товар Эвотор —</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.price} ₽</option>)}
              </Select>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={() => { setRows((l) => [...l, { productId: null, label: '', isDefault: l.length === 0, isFree: false, sendToReceipt: true, active: true }]); setDirty(true) }}>
          <Plus size={16} /> Добавить молоко
        </Button>
        <Button type="button" onClick={save} loading={busy} disabled={!productId || !dirty}>Сохранить молоко</Button>
        {!productId && <span className="text-[12px] text-ink-secondary">Сначала сохраните товар</span>}
      </div>
    </div>
  )
}
