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
import { defaultMaxCount, type AddonGroup, type SchemeOptionDraft } from '../lib/addonScheme'
import { Button, Check, ErrorBox, Field, Input, Select, useToast } from '../ui/kit'

type AddonProduct = { id: number; name: string; price: number }

export function AddonsEditor({
  productId, options, groups, addonProducts, onSaved,
}: {
  productId: number | undefined
  options: SchemeOptionDraft[]
  groups: AddonGroup[]
  addonProducts: AddonProduct[]
  onSaved: () => void
}) {
  const toast = useToast()
  const [rows, setRows] = useState<SchemeOptionDraft[]>(options)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [dirty, setDirty] = useState(false)

  useEffect(() => { setRows(options); setDirty(false) }, [options])

  const patch = (idx: number, p: Partial<SchemeOptionDraft>) => {
    setRows((list) => list.map((r, i) => (i === idx ? { ...r, ...p } : r)))
    setDirty(true)
  }
  const add = () => {
    setRows((list) => [...list, {
      kind: 'product', productId: null, modifierId: null, name: '',
      groupKey: groups[0]?.key ?? 'extra', isDefault: false, required: false,
      maxCount: defaultMaxCount(groups[0]?.key ?? 'extra'), priceOverride: null,
    }])
    setDirty(true)
  }
  const remove = (idx: number) => { setRows((list) => list.filter((_, i) => i !== idx)); setDirty(true) }

  const save = async () => {
    if (!productId) { setErr('Сначала сохраните товар — потом добавки'); return }
    if (rows.some((r) => r.kind === 'product' && r.productId == null)) { setErr('Выберите товар-добавку для каждой платной позиции'); return }
    if (rows.some((r) => (r.kind === 'zero' ? !r.name.trim() : false))) { setErr('У позиции «без добавки» должно быть название'); return }
    setBusy(true); setErr('')
    try {
      const res = await api<{ cloned: boolean }>(`/products/${productId}/addons`, {
        method: 'POST',
        body: {
          options: rows.map((r, idx) => ({
            kind: r.kind,
            productId: r.kind === 'zero' ? null : r.productId,
            modifierId: null,
            name: r.name.trim() || null,
            groupKey: r.groupKey,
            isDefault: r.isDefault,
            required: r.required,
            maxCount: r.maxCount || 1,
            priceOverride: r.kind === 'zero' ? null : r.priceOverride,
            sortOrder: idx,
          })),
        },
      })
      toast.push(res.cloned ? 'Сохранено в копии схемы (общая схема не тронута)' : 'Добавки сохранены')
      setDirty(false)
      onSaved()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось сохранить добавки') } finally { setBusy(false) }
  }

  return (
    <div className="mb-3 rounded-xl border border-line p-3">
      <div className="text-[15px] font-semibold">Добавки в карточке</div>
      <p className="mt-0.5 mb-2 text-xs text-ink-secondary">
        Группы задают секции, позиции — что внутри. На кассе и в приложении показываем только то, что продаётся на точке.
        Если схема общая с другими товарами, при сохранении она скопируется для этого товара.
      </p>
      {err && <ErrorBox message={err} />}
      {!groups.length && <p className="py-2 text-[13px] text-ink-secondary">Сначала создайте группы добавок в разделе «Группы».</p>}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="rounded-lg border border-line p-2 space-y-1">
            <div className="flex items-center gap-2">
              <Select className="flex-1" value={r.groupKey} onChange={(e) => patch(i, { groupKey: e.target.value, maxCount: defaultMaxCount(e.target.value) })}>
                {groups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
              </Select>
              <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить позицию ${i + 1}`} onClick={() => remove(i)} />
            </div>
            <Check checked={r.kind === 'zero'} label="Zero-option («Без сиропа», цена 0, без чека)" onChange={(v) => patch(i, {
              kind: v ? 'zero' : 'product', productId: v ? null : r.productId, name: v ? (r.name || 'Без добавки') : '', maxCount: 1,
            })} />
            {r.kind === 'zero' ? (
              <Input value={r.name} placeholder="Без сиропа" maxLength={60} onChange={(e) => patch(i, { name: e.target.value })} />
            ) : (
              <Select value={r.productId ?? ''} onChange={(e) => patch(i, { productId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">— выберите добавку —</option>
                {addonProducts.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.price} ₽</option>)}
              </Select>
            )}
            <div className="flex items-center gap-3">
              <Check checked={r.required} label="Обязательно выбрать" onChange={(v) => patch(i, { required: v })} />
              <Field label="Макс. разных"><Input type="number" min={1} className="w-20" value={r.maxCount} onChange={(e) => patch(i, { maxCount: Math.max(1, Number(e.target.value) || 1) })} /></Field>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={add} disabled={!groups.length}><Plus size={16} /> Добавить позицию</Button>
        <Button type="button" onClick={save} loading={busy} disabled={!productId || !dirty}>Сохранить добавки</Button>
        {!productId && <span className="text-[12px] text-ink-secondary">Сначала сохраните товар</span>}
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
