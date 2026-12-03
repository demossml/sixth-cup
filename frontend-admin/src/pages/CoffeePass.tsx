import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { fmtNum } from '../lib/format'
import { Button, Check, ConfirmDialog, DataTable, Drawer, EmptyState, ErrorBox, Field, Input, PageHeader, Spinner, Toggle, useToast } from '../ui/kit'
import type { Column } from '../ui/kit'

type Offer = {
  id: number
  title: string
  subtitle: string | null
  price: number
  drinksCount: number
  productId: number | null
  storeId: number | null
  active: number
  sortOrder: number
}

const empty = (): Offer => ({
  id: 0, title: 'Кофепасс', subtitle: '10 любых напитков', price: 3690, drinksCount: 10,
  productId: null, storeId: null, active: 1, sortOrder: 0,
})

/** Кофепасс: оффер подписки. Продаётся скрытым SKU, поэтому строка заказа обычная. */
export default function CoffeePass() {
  const { data, error, loading, reload } = useApi<{ offers: Offer[] }>('/coffee-pass')
  const toast = useToast()
  const [edit, setEdit] = useState<Offer | null>(null)
  const [del, setDel] = useState<Offer | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try { await fn(); toast.push(ok); reload() }
    catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
    finally { setBusy(false) }
  }

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />

  const cols: Column<Offer>[] = [
    { key: 'title', header: 'Оффер', primary: true, render: (o) => o.title },
    { key: 'drinks', header: 'Напитков', align: 'right', render: (o) => fmtNum(o.drinksCount) },
    { key: 'price', header: 'Цена, ₽', align: 'right', render: (o) => fmtNum(o.price) },
    { key: 'pid', header: 'SKU', align: 'right', render: (o) => (o.productId ? `#${o.productId}` : '—') },
    {
      key: 'a', header: 'Активен',
      render: (o) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Toggle checked={!!o.active} label={`Кофепасс: ${o.title}`}
            onChange={(v) => run(() => api('/coffee-pass', { method: 'POST', body: { ...o, active: v } }), 'Сохранено')} />
        </span>
      ),
    },
    {
      key: 'x', header: '', align: 'right',
      render: (o) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить ${o.title}`} onClick={() => setDel(o)} />
        </span>
      ),
    },
  ]

  return (
    <>
      <PageHeader
        title="Кофепасс"
        subtitle="Оффер подписки на карточке товара: «10 любых напитков за 3 690 ₽». При сохранении создаётся скрытый SKU для заказа."
      />
      <div className="mb-3">
        <Button icon={<Plus size={16} />} onClick={() => setEdit(empty())}>Новый оффер</Button>
      </div>
      <DataTable rows={data?.offers ?? []} columns={cols} rowKey={(o) => o.id} onRowClick={(o) => setEdit({ ...o })} empty={<EmptyState title="Офферов пока нет" />} />

      <Drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={edit?.id ? 'Кофепасс' : 'Новый Кофепасс'}
        footer={<>
          <Button variant="secondary" onClick={() => setEdit(null)}>Отмена</Button>
          <Button disabled={busy || !edit?.title?.trim()} onClick={async () => {
            if (!edit) return
            await run(() => api('/coffee-pass', {
              method: 'POST',
              body: {
                id: edit.id || undefined,
                title: edit.title.trim(),
                subtitle: edit.subtitle?.trim() || null,
                price: Math.max(0, Math.round(Number(edit.price) || 0)),
                drinksCount: Math.max(1, Math.round(Number(edit.drinksCount) || 1)),
                storeId: edit.storeId ?? null,
                active: !!edit.active,
                sortOrder: Number(edit.sortOrder) || 0,
              },
            }), 'Оффер сохранён')
            setEdit(null)
          }}>Сохранить</Button>
        </>}
      >
        <Field label="Название"><Input value={edit?.title ?? ''} maxLength={60} onChange={(e) => setEdit(edit ? { ...edit, title: e.target.value } : edit)} /></Field>
        <Field label="Подзаголовок"><Input value={edit?.subtitle ?? ''} maxLength={200} onChange={(e) => setEdit(edit ? { ...edit, subtitle: e.target.value } : edit)} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Цена, ₽"><Input type="number" min={0} value={edit?.price ?? 0} onChange={(e) => setEdit(edit ? { ...edit, price: Number(e.target.value) } : edit)} /></Field>
          <Field label="Напитков"><Input type="number" min={1} max={100} value={edit?.drinksCount ?? 1} onChange={(e) => setEdit(edit ? { ...edit, drinksCount: Number(e.target.value) } : edit)} /></Field>
        </div>
        <Field label="Точка" hint="Пусто — оффер показывается во всех кофейнях.">
          <Input type="number" min={1} value={edit?.storeId ?? ''} onChange={(e) => setEdit(edit ? { ...edit, storeId: e.target.value ? Number(e.target.value) : null } : edit)} />
        </Field>
        <Field label="Порядок"><Input type="number" value={edit?.sortOrder ?? 0} onChange={(e) => setEdit(edit ? { ...edit, sortOrder: Number(e.target.value) } : edit)} /></Field>
        <Check checked={!!edit?.active} onChange={(v) => setEdit(edit ? { ...edit, active: v ? 1 : 0 } : edit)} label="Показывать гостям" />
      </Drawer>

      <ConfirmDialog open={!!del} title="Удалить оффер?" danger confirmLabel="Удалить" onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (del) await run(() => api(`/coffee-pass/${del.id}`, { method: 'DELETE' }), 'Оффер удалён')
          setDel(null)
        }}>
        «{del?.title}» исчезнет из приложения, скрытый SKU будет снят с продажи.
      </ConfirmDialog>
    </>
  )
}
