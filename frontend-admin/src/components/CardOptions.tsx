/**
 * Добавки и молоко прямо в карточке товара.
 *
 * Владельцу не нужно открывать разделы «Схемы добавок» и «Схемы молока»: он правит состав
 * на карточке. Схемы остаются общими на сервере — при сохранении общая схема клонируется
 * (copy-on-write), поэтому соседние товары не меняются.
 */
import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import type { MilkVariant } from '../api/types'
import type { AddonGroup } from '../lib/addonScheme'
import { Button, Check, ErrorBox, Field, Input, Select, useToast } from '../ui/kit'

type AddonProduct = { id: number; name: string; price: number }

/**
 * Галки групп: «Сиропы» = все сиропы справочника, «Топпинги» = все топпинги.
 * Состав схемы собирает сервер из реальных добавок группы, поэтому руками
 * перечислять позиции не нужно.
 */
export function GroupsEditor({
  productId, groups, selected, onChange, onSaved,
}: {
  productId: number | undefined
  groups: AddonGroup[]
  selected: string[]
  /** Родитель держит те же галки: основная кнопка «Сохранить» тоже их применяет. */
  onChange?: (groups: string[]) => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [picked, setPicked] = useState<string[]>(selected)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [dirty, setDirty] = useState(false)
  const [warnings, setWarnings] = useState<string[]>([])
  const [openPreview, setOpenPreview] = useState<string | null>(null)

  useEffect(() => { setPicked(selected); setDirty(false) }, [selected])

  const toggle = (key: string) => {
    setPicked((list) => {
      const next = list.includes(key) ? list.filter((k) => k !== key) : [...list, key]
      onChange?.(next)
      return next
    })
    setDirty(true)
  }

  const save = async () => {
    if (!productId) { setErr('Сначала сохраните товар — потом группы'); return }
    setBusy(true); setErr('')
    try {
      const res = await api<{ cloned: boolean; options: number; warnings?: string[] }>(`/products/${productId}/option-groups`, {
        method: 'POST',
        body: { groups: picked },
      })
      setWarnings(res.warnings ?? [])
      toast.push(
        res.cloned
          ? `Сохранено в копии схемы: ${res.options} поз.`
          : `Группы сохранены: ${res.options} поз.`,
      )
      setDirty(false)
      onSaved()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить группы') } finally { setBusy(false) }
  }

  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="text-[15px] font-semibold">Дополнительные группы для этого товара</div>
      <p className="mt-0.5 mb-2 text-xs text-ink-secondary">
        Товар <b>ссылается</b> на группы — их состав не копируется. Добавили или убрали позицию в группе —
        это сразу видно во всех товарах, где группа отмечена, без повторного сохранения карточки.
        Порядок, обязательность, «максимум разных» и «без …» задаются в «Каталог → Группы → Группы добавок».
        Здесь показываются только группы с признаком «используется как добавка».
      </p>
      {err && <ErrorBox message={err} />}
      {picked.length > 0 && picked.every((k) => Number(groups.find((g) => g.key === k)?.goods ?? 0) === 0) && (
        <p className="mb-2 rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">
          В отмеченных группах нет добавок — на кассе и в приложении секции будут пустыми.
        </p>
      )}
      {warnings.map((w) => (
        <p key={w} className="mb-2 rounded-lg bg-warn/10 px-2 py-1 text-[12px] text-warn">{w}</p>
      ))}
      {!groups.length && (
        <p className="py-2 text-[13px] text-ink-secondary">Групп нет — создайте их в «Каталог → Группы → Группы добавок».</p>
      )}
      <div className="space-y-1">
        {[...groups]
          .filter((g) => g.isAddon === undefined || Number(g.isAddon) !== 0)
          .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0))
          .map((g) => {
          const goods = Number(g.goods ?? 0)
          return (
            <div key={g.key} className="flex items-start justify-between gap-3 rounded-lg px-1 py-1.5 hover:bg-canvas">
              <Check
                checked={goods > 0 && picked.includes(g.key)}
                onChange={() => (goods > 0 ? toggle(g.key) : undefined)}
                label={(
                  <span>
                    {g.label}
                    <span className="ml-2 text-[12px] text-ink-secondary">
                      {goods > 0 ? `${goods} шт.` : 'нет добавок в группе'}
                    </span>
                    {Number(g.minSelect ?? 0) > 0 ? <span className="ml-1 text-[12px] text-warn">обязательно</span> : null}
                    {Number(g.maxSelect ?? 0) > 1 ? <span className="ml-1 text-[12px] text-ink-secondary">до {g.maxSelect}</span> : null}
                    {g.active ? null : <span className="ml-1 text-[12px] text-warn">(группа выключена)</span>}
                  </span>
                )}
              />
              <div className="flex shrink-0 items-center gap-2">
                {g.zeroLabel ? <span className="text-[11px] text-ink-tertiary">zero: «{g.zeroLabel}»</span> : null}
                {goods > 0 ? (
                  <button
                    type="button"
                    className="text-[11px] underline text-ink-secondary"
                    onClick={() => setOpenPreview(openPreview === g.key ? null : g.key)}
                  >
                    {openPreview === g.key ? 'скрыть' : 'состав'}
                  </button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
      {openPreview ? (
        <div className="mt-1 rounded-lg border border-line px-2 py-1.5 text-[12px] text-ink-secondary">
          <span className="font-medium text-ink">{groups.find((g) => g.key === openPreview)?.label}: </span>
          {(groups.find((g) => g.key === openPreview)?.goodsList ?? []).join(', ') || 'позиций нет'}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" onClick={save} loading={busy} disabled={!productId || !dirty}>
          Сохранить группы
        </Button>
        {!productId && <span className="text-[12px] text-ink-secondary">Сначала сохраните товар</span>}
        <span className="text-[12px] text-ink-secondary">
          Отмечено групп: {picked.length}
        </span>
      </div>
    </div>
  )
}

type MilkRow = Pick<MilkVariant, 'productId' | 'label' | 'isDefault' | 'isFree' | 'sendToReceipt'> & { active?: boolean }

export function MilkEditor({
  productId, variants, products, onSaved,
}: {
  productId: number | undefined
  variants: MilkRow[]
  products: AddonProduct[]
  onSaved: () => void
}) {
  const toast = useToast()
  const [rows, setRows] = useState<MilkRow[]>(variants)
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
