/**
 * Комбо — одна продаваемая позиция кассы (`sellAs = single_product`).
 * Состав собирается только из существующих товаров; сами товары здесь не создаются.
 */
import { useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import type { Category, Product } from '../api/types'
import { fmtNum } from '../lib/format'
import {
  Badge, Button, Card, Check, ConfirmDialog, DataTable, Drawer, EmptyState, ErrorBox,
  Field, Input, PageHeader, Select, Spinner, useToast,
} from '../ui/kit'
import type { Column } from '../ui/kit'

type ComboComponent = { productId: number; qty: number; sortOrder: number; name?: string; evotorUuid?: string | null }
type Combo = {
  productId: number
  name: string
  priceRub: number
  categoryId: number | null
  categoryName: string | null
  imageUrl: string | null
  active: boolean
  autoApply: boolean
  components: ComboComponent[]
  evotorUuid: string | null
  ready: boolean
  notReadyReason: string | null
}

type Line = { productId: number | null; qty: number }
type Draft = {
  productId?: number
  name: string
  priceRub: number
  categoryId: number | null
  autoApply: boolean
  lines: Line[]
}

const REASON: Record<string, string> = {
  no_components: 'не задан состав',
  no_evotor_uuid: 'у комбо нет uuid на этой точке',
  component_no_evotor_uuid: 'у товара в составе нет uuid на этой точке',
  no_store_link: 'нет связи с точкой',
}

export default function Combos() {
  const { data, error, loading, reload } = useApi<{ combos: Combo[] }>('/combos')
  const products = useApi<{ products: Product[] }>('/products')
  const categories = useApi<{ categories: Category[] }>('/categories')
  const toast = useToast()
  const [edit, setEdit] = useState<Draft | null>(null)
  const [del, setDel] = useState<Combo | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  /** Только существующие обычные товары: не комбо, не служебные, не группы. */
  const candidates = useMemo(
    () => (products.data?.products ?? []).filter((p) =>
      !p.isCombo && !p.isModifier && !(p as unknown as { isGroup?: boolean }).isGroup),
    [products.data],
  )
  const nameOf = (id: number | null) => (id == null ? '—' : candidates.find((p) => p.id === id)?.name ?? `#${id}`)

  const openNew = () => setEdit({
    name: '', priceRub: 0, categoryId: null, autoApply: true,
    lines: [{ productId: null, qty: 1 }, { productId: null, qty: 1 }],
  })
  const openEdit = (c: Combo) => setEdit({
    productId: c.productId,
    name: c.name,
    priceRub: c.priceRub,
    categoryId: c.categoryId,
    autoApply: c.autoApply,
    lines: c.components.map((x) => ({ productId: x.productId, qty: x.qty })),
  })

  const patchLine = (idx: number, p: Partial<Line>) =>
    setEdit((d) => (d ? { ...d, lines: d.lines.map((l, i) => (i === idx ? { ...l, ...p } : l)) } : d))

  const save = async () => {
    if (!edit) return
    const items = edit.lines
      .filter((l) => l.productId != null)
      .map((l, i) => ({ productId: Number(l.productId), qty: Math.max(1, Math.trunc(l.qty) || 1), sortOrder: i }))
    if (items.length < 2) { setErr('В комбо нужно минимум два товара'); return }
    if (!edit.name.trim()) { setErr('Укажите название'); return }
    setBusy(true); setErr('')
    try {
      if (edit.productId) {
        await api(`/combos/${edit.productId}`, {
          method: 'PUT',
          body: { name: edit.name.trim(), priceRub: edit.priceRub, categoryId: edit.categoryId, autoApply: edit.autoApply },
        })
        await api(`/combos/${edit.productId}/components`, { method: 'PUT', body: { items } })
      } else {
        await api('/combos', {
          method: 'POST',
          body: { name: edit.name.trim(), priceRub: edit.priceRub, categoryId: edit.categoryId, autoApply: edit.autoApply, items },
        })
      }
      toast.push('Комбо сохранено')
      setEdit(null)
      reload()
      products.reload()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось сохранить')
    } finally { setBusy(false) }
  }

  const cols: Column<Combo>[] = [
    { key: 'name', header: 'Комбо', primary: true, render: (c) => c.name },
    { key: 'price', header: 'Цена', align: 'right', render: (c) => `${fmtNum(c.priceRub)} ₽` },
    { key: 'group', header: 'Группа', render: (c) => c.categoryName ?? <span className="text-warn">не задана</span> },
    { key: 'items', header: 'Состав', render: (c) => c.components.map((x) => `${x.name ?? `#${x.productId}`}${x.qty > 1 ? ` ×${x.qty}` : ''}`).join(', ') || '—' },
    { key: 'auto', header: 'Автосборка', render: (c) => (c.autoApply ? 'да' : 'нет') },
    {
      key: 'ready', header: 'Готовность',
      render: (c) => (c.ready
        ? <Badge tone="ok">готова</Badge>
        : <Badge tone="warn">{REASON[c.notReadyReason ?? ''] ?? c.notReadyReason ?? 'не готова'}</Badge>),
    },
    { key: 'active', header: 'Активно', render: (c) => (c.active ? 'да' : 'нет') },
    {
      key: 'x', header: '', align: 'right',
      render: (c) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Убрать ${c.name}`}
            title="Убрать комбо из продажи (история и uuid сохраняются)" onClick={() => setDel(c)} />
        </span>
      ),
    },
  ]

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />

  return (
    <div>
      <PageHeader
        title="Комбо"
        subtitle="Одна позиция на кассе: в чек уходит uuid комбо, состав не разбирается. autoApply — предлагать, когда все компоненты в корзине."
        actions={<Button icon={<Plus size={16} />} onClick={openNew}>Новое комбо</Button>}
      />
      {!data?.combos.length ? (
        <EmptyState title="Комбо пока нет" text="Соберите первое из существующих товаров — новые товары здесь не создаются." />
      ) : (
        <DataTable rows={data.combos} columns={cols} rowKey={(c) => c.productId} onRowClick={openEdit} />
      )}

      <Drawer
        open={!!edit} onClose={() => setEdit(null)} wide
        title={edit?.productId ? 'Комбо' : 'Новое комбо'}
        footer={<>
          <Button variant="secondary" onClick={() => setEdit(null)}>Отмена</Button>
          <Button onClick={save} loading={busy} disabled={!edit?.name.trim()}>Сохранить</Button>
        </>}
      >
        {err ? <ErrorBox message={err} /> : null}
        <Field label="Название"><Input value={edit?.name ?? ''} maxLength={60} onChange={(e) => setEdit({ ...edit!, name: e.target.value })} /></Field>
        <Field label="Цена, ₽"><Input type="number" min={0} value={edit?.priceRub ?? 0} onChange={(e) => setEdit({ ...edit!, priceRub: Number(e.target.value) })} /></Field>
        <Field label="Группа" hint="Без группы касса не покажет плитку: чипы кассы строятся по группам">
          <Select
            value={edit?.categoryId ?? ''}
            onChange={(e) => setEdit({ ...edit!, categoryId: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">— не задана —</option>
            {(categories.data?.categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
        <Check checked={!!edit?.autoApply} onChange={(v) => setEdit({ ...edit!, autoApply: v })} label="Автосборка: предлагать комбо, когда все товары в корзине" />

        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between">
            <div className="text-[13px] font-medium">Состав (минимум 2 товара)</div>
            <Button size="sm" variant="ghost" icon={<Plus size={14} />}
              onClick={() => setEdit({ ...edit!, lines: [...edit!.lines, { productId: null, qty: 1 }] })}>Товар</Button>
          </div>
          <div className="space-y-2">
            {edit?.lines.map((line, i) => (
              <div key={i} className="flex items-end gap-2">
                <div className="flex-1">
                  <Select
                    aria-label={`Товар ${i + 1}`}
                    value={line.productId ?? ''}
                    onChange={(e) => patchLine(i, { productId: e.target.value ? Number(e.target.value) : null })}
                  >
                    <option value="">— выберите товар —</option>
                    {candidates.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} · {p.price} ₽</option>
                    ))}
                  </Select>
                </div>
                <div className="w-20">
                  <Input type="number" min={1} value={line.qty} aria-label={`Количество ${i + 1}`}
                    onChange={(e) => patchLine(i, { qty: Number(e.target.value) })} />
                </div>
                <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить строку ${i + 1}`}
                  onClick={() => setEdit({ ...edit!, lines: edit!.lines.filter((_, x) => x !== i) })} />
              </div>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-ink-secondary">
            Выбрано: {edit?.lines.filter((l) => l.productId != null).map((l) => nameOf(l.productId)).join(', ') || 'ничего'}
          </p>
        </div>
      </Drawer>

      <ConfirmDialog
        open={!!del} title="Убрать комбо из продажи?" confirmLabel="Убрать" danger
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return
          try {
            await api(`/combos/${del.productId}`, { method: 'DELETE' })
            toast.push('Комбо убрано из продажи')
            reload()
          } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
          setDel(null)
        }}
      >
        «{del?.name}» станет недоступно на кассе. Состав и uuid сохранятся.
      </ConfirmDialog>
    </div>
  )
}
