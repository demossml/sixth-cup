import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import type { Product } from '../api/types'
import { fmtNum } from '../lib/format'
import { Button, Check, ConfirmDialog, DataTable, Drawer, EmptyState, ErrorBox, Field, Input, PageHeader, Select, Spinner, Toggle, useToast } from '../ui/kit'
import type { Column } from '../ui/kit'

type Item = {
  id?: number
  productId: number | null
  title: string | null
  subtitle: string | null
  imageUrl: string | null
  priceOverride: number | null
  sortOrder: number
}
type Section = {
  id: number
  key: string
  title: string
  subtitle: string | null
  kind: 'rail' | 'combo' | 'folk' | 'promo'
  sortOrder: number
  active: number
  items: Item[]
}

const KINDS: Array<{ value: Section['kind']; label: string }> = [
  { value: 'rail', label: 'Рейл (горизонтальные карточки)' },
  { value: 'combo', label: 'Комбо' },
  { value: 'folk', label: 'Народное творчество' },
  { value: 'promo', label: 'Промо-карточка' },
]

const empty = (): Section => ({
  id: 0, key: '', title: '', subtitle: null, kind: 'rail', sortOrder: 0, active: 1, items: [],
})

/** Секции главного экрана Drinkit: китбокс, популярные, комбо, народное творчество, промо. */
export default function HomeSections() {
  const { data, error, loading, reload } = useApi<{ sections: Section[] }>('/home-sections')
  const productsApi = useApi<{ products: Product[] }>('/products')
  const toast = useToast()
  const [edit, setEdit] = useState<Section | null>(null)
  const [del, setDel] = useState<Section | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try { await fn(); toast.push(ok); reload() }
    catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
    finally { setBusy(false) }
  }

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />
  const products = productsApi.data?.products ?? []

  const cols: Column<Section>[] = [
    { key: 'title', header: 'Секция', primary: true, render: (s) => s.title },
    { key: 'key', header: 'Ключ', render: (s) => s.key },
    { key: 'kind', header: 'Тип', render: (s) => KINDS.find((k) => k.value === s.kind)?.label ?? s.kind },
    { key: 'n', header: 'Позиций', align: 'right', render: (s) => fmtNum(s.items.length) },
    { key: 'ord', header: 'Порядок', align: 'right', render: (s) => s.sortOrder },
    {
      key: 'a', header: 'Активна',
      render: (s) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Toggle checked={!!s.active} label={`Секция: ${s.title}`}
            onChange={(v) => run(() => api('/home-sections', {
              method: 'POST',
              body: { id: s.id, key: s.key, title: s.title, subtitle: s.subtitle, kind: s.kind, sortOrder: s.sortOrder, active: v, items: s.items },
            }), 'Сохранено')} />
        </span>
      ),
    },
    {
      key: 'x', header: '', align: 'right',
      render: (s) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить ${s.title}`} onClick={() => setDel(s)} />
        </span>
      ),
    },
  ]

  const setItem = (idx: number, patch: Partial<Item>) => {
    if (!edit) return
    setEdit({ ...edit, items: edit.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) })
  }

  return (
    <>
      <PageHeader
        title="Секции главной"
        subtitle="Порядок блоков на главном экране приложения: китбокс, популярные напитки, комбо, народное творчество, промо."
      />
      <div className="mb-3">
        <Button icon={<Plus size={16} />} onClick={() => setEdit(empty())}>Новая секция</Button>
      </div>
      <DataTable rows={data?.sections ?? []} columns={cols} rowKey={(s) => s.id} onRowClick={(s) => setEdit({ ...s })} empty={<EmptyState title="Секций пока нет" />} />

      <Drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Секция' : 'Новая секция'}
        footer={<>
          <Button variant="secondary" onClick={() => setEdit(null)}>Отмена</Button>
          <Button disabled={busy || !edit?.title?.trim() || !edit?.key?.trim()} onClick={async () => {
            if (!edit) return
            await run(() => api('/home-sections', {
              method: 'POST',
              body: {
                id: edit.id || undefined,
                key: edit.key.trim(),
                title: edit.title.trim(),
                subtitle: edit.subtitle?.trim() || null,
                kind: edit.kind,
                sortOrder: Number(edit.sortOrder) || 0,
                active: !!edit.active,
                items: edit.items.map((it, idx) => ({
                  productId: it.productId ?? null,
                  title: it.title?.trim() || null,
                  subtitle: it.subtitle?.trim() || null,
                  imageUrl: it.imageUrl?.trim() || null,
                  priceOverride: it.priceOverride ?? null,
                  sortOrder: Number(it.sortOrder) || idx,
                })),
              },
            }), 'Секция сохранена')
            setEdit(null)
          }}>Сохранить</Button>
        </>}
      >
        <Field label="Заголовок"><Input value={edit?.title ?? ''} maxLength={80} onChange={(e) => setEdit(edit ? { ...edit, title: e.target.value } : edit)} /></Field>
        <Field label="Ключ" hint="Латиницей: kitbox, popular, combo, folk, promo. По ключу секция узнаётся в коде.">
          <Input value={edit?.key ?? ''} maxLength={40} onChange={(e) => setEdit(edit ? { ...edit, key: e.target.value } : edit)} />
        </Field>
        <Field label="Подзаголовок"><Input value={edit?.subtitle ?? ''} maxLength={200} onChange={(e) => setEdit(edit ? { ...edit, subtitle: e.target.value } : edit)} /></Field>
        <Field label="Тип">
          <Select value={edit?.kind ?? 'rail'} onChange={(e) => setEdit(edit ? { ...edit, kind: e.target.value as Section['kind'] } : edit)}>
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </Select>
        </Field>
        <Field label="Порядок"><Input type="number" value={edit?.sortOrder ?? 0} onChange={(e) => setEdit(edit ? { ...edit, sortOrder: Number(e.target.value) } : edit)} /></Field>
        <Check checked={!!edit?.active} onChange={(v) => setEdit(edit ? { ...edit, active: v ? 1 : 0 } : edit)} label="Показывать на главной" />

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-semibold text-ink">Позиции</p>
            <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => edit && setEdit({
              ...edit,
              items: [...edit.items, { productId: null, title: null, subtitle: null, imageUrl: null, priceOverride: null, sortOrder: edit.items.length }],
            })}>Добавить</Button>
          </div>
          <div className="space-y-2">
            {(edit?.items ?? []).map((it, idx) => (
              <div key={idx} className="rounded-xl border border-line p-2.5 space-y-2">
                <div className="flex items-center gap-2">
                  <Select value={it.productId ?? ''} onChange={(e) => setItem(idx, { productId: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">— без товара (промо) —</option>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.price} ₽</option>)}
                  </Select>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label="Удалить позицию"
                    onClick={() => edit && setEdit({ ...edit, items: edit.items.filter((_, i) => i !== idx) })} />
                </div>
                <Input value={it.title ?? ''} placeholder="Заголовок (для промо)" maxLength={120} onChange={(e) => setItem(idx, { title: e.target.value })} />
                <Input value={it.subtitle ?? ''} placeholder="Подзаголовок" maxLength={200} onChange={(e) => setItem(idx, { subtitle: e.target.value })} />
                <div className="grid grid-cols-2 gap-2">
                  <Input type="number" min={0} value={it.priceOverride ?? ''} placeholder="Цена, ₽" onChange={(e) => setItem(idx, { priceOverride: e.target.value === '' ? null : Number(e.target.value) })} />
                  <Input type="number" value={it.sortOrder} placeholder="Порядок" onChange={(e) => setItem(idx, { sortOrder: Number(e.target.value) })} />
                </div>
                <Input value={it.imageUrl ?? ''} placeholder="Фото, URL" maxLength={500} onChange={(e) => setItem(idx, { imageUrl: e.target.value })} />
              </div>
            ))}
            {!edit?.items.length && <p className="text-sm text-ink-secondary">Пока пусто — добавьте товары или промо-позицию.</p>}
          </div>
        </div>
      </Drawer>

      <ConfirmDialog open={!!del} title="Удалить секцию?" danger confirmLabel="Удалить" onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (del) await run(() => api(`/home-sections/${del.id}`, { method: 'DELETE' }), 'Секция удалена')
          setDel(null)
        }}>
        «{del?.title}» исчезнет с главной.
      </ConfirmDialog>
    </>
  )
}
