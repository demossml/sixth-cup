import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import type { Category, Modifier, Product, Scheme } from '../api/types'
import { fmtNum } from '../lib/format'
import { Button, Check, ConfirmDialog, DataTable, Drawer, EmptyState, ErrorBox, Field, Input, Select, Spinner, Toggle, useToast } from '../ui/kit'
import type { Column } from '../ui/kit'
import { GROUP_KEY_NOTE, defaultMaxCount, draftToOptions, requiredGroups, schemeToDraft, type AddonGroup, type SchemeOptionDraft } from '../lib/addonScheme'


function useSave(reload: () => void) {
  const toast = useToast()
  return async (fn: () => Promise<unknown>, okText: string) => {
    try { await fn(); toast.push(okText); reload(); return true }
    catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad'); return false }
  }
}

/* ───────── groups ───────── */
function Groups({ products }: { products: Product[] }) {
  const { data, error, loading, reload } = useApi<{ categories: Category[] }>('/categories')
  const save = useSave(reload)
  const [edit, setEdit] = useState<Partial<Category> | null>(null)
  const [preview, setPreview] = useState<{ scheme: { id: number; name: string }; items: any[]; products: any[] } | null>(null)
  const [del, setDel] = useState<Category | null>(null)
  const used = (id: number) => products.filter((p) => p.categoryId === id).length
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />
  const cols: Column<Category>[] = [
    { key: 'name', header: 'Группа', primary: true, render: (c) => c.name },
    { key: 'n', header: 'Товаров', align: 'right', render: (c) => fmtNum(used(c.id)) },
    { key: 'av', header: 'Показывать', render: (c) => <span onClick={(e) => e.stopPropagation()}><Toggle checked={!!c.available} label={`Показывать: ${c.name}`} onChange={(v) => save(() => api(`/categories/${c.id}`, { method: 'PATCH', body: { available: v } }), 'Сохранено')} /></span> },
    { key: 'ord', header: 'Порядок', align: 'right', render: (c) => c.sortOrder },
    { key: 'rules', header: 'Если допы', render: (c) => (c.selectionMode === 'single'
      ? `один${Number(c.minSelect ?? 0) > 0 ? ', обязательный' : ''}`
      : `до ${Number(c.maxSelect ?? 1) || 1}${Number(c.minSelect ?? 0) > 0 ? `, минимум ${Number(c.minSelect)}` : ''}`) },
    {
      key: 'x', header: '', align: 'right',
      render: (c) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={used(c.id) > 0} title={used(c.id) ? 'Сначала перенесите товары в другую группу' : 'Удалить группу'} aria-label={`Удалить ${c.name}`} onClick={() => setDel(c)} />
        </span>
      ),
    },
  ]
  return (
    <>
      <div className="mb-3"><Button icon={<Plus size={16} />} onClick={() => setEdit({ name: '', sortOrder: (data?.categories.length ?? 0) + 1, available: 1, selectionMode: 'multiple', minSelect: 0, maxSelect: 1 })}>Новая группа</Button></div>
      <DataTable rows={data?.categories ?? []} columns={cols} rowKey={(c) => c.id} onRowClick={(c) => setEdit(c)} empty={<EmptyState title="Групп пока нет" />} />
      <Drawer open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Группа' : 'Новая группа'}
        footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Отмена</Button><Button disabled={!edit?.name?.trim()} onClick={async () => {
          if (!edit) return
          const body = {
            name: edit.name!.trim(), sortOrder: Number(edit.sortOrder) || 0, available: !!edit.available,
            parentId: edit.parentId ?? null, decafFilter: !!edit.decafFilter,
            selectionMode: edit.selectionMode === 'single' ? 'single' : 'multiple',
            minSelect: Math.max(0, Number(edit.minSelect ?? 0) || 0),
            maxSelect: Math.max(1, Number(edit.maxSelect ?? 1) || 1),
            zeroLabel: edit.zeroLabel?.trim() || null,
            defaultIsMono: edit.defaultIsMono == null ? null : !!edit.defaultIsMono,
          }
          if (await save(() => (edit.id ? api(`/categories/${edit.id}`, { method: 'PATCH', body }) : api('/categories', { method: 'POST', body })), 'Группа сохранена')) setEdit(null)
        }}>Сохранить</Button></>}>
        <Field label="Название"><Input value={edit?.name ?? ''} maxLength={60} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label="Порядок в списке"><Input type="number" value={edit?.sortOrder ?? 0} onChange={(e) => setEdit({ ...edit, sortOrder: Number(e.target.value) })} /></Field>
        <Field label="Подкатегория" hint="Родительская категория: на экране категории появятся чипы подкатегорий.">
          <Select value={edit?.parentId ?? ''} onChange={(e) => setEdit({ ...edit, parentId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Верхний уровень</option>
            {(data?.categories ?? []).filter((c) => c.id !== edit?.id).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
        <div className="mt-3 rounded-xl border border-line p-3">
          <p className="text-sm font-semibold text-ink">Если группа выбрана как допы</p>
          <p className="mb-2 text-[13px] text-ink-secondary">Товары группы = опции; цена 0 ₽ — без доплаты.</p>
          <Field label="Режим выбора">
            <Select
              value={edit?.selectionMode === 'single' ? 'single' : 'multiple'}
              onChange={(e) => setEdit({ ...edit, selectionMode: e.target.value === 'single' ? 'single' : 'multiple', ...(e.target.value === 'single' ? { maxSelect: 1 } : {}) })}
            >
              <option value="multiple">Несколько вариантов</option>
              <option value="single">Только один</option>
            </Select>
          </Field>
          <div className="flex gap-2">
            <Field label="Минимум" hint="1 — обязательный выбор">
              <Input type="number" min={0} value={edit?.minSelect ?? 0} onChange={(e) => setEdit({ ...edit, minSelect: Number(e.target.value) })} />
            </Field>
            <Field label="Максимум">
              <Input type="number" min={1} disabled={edit?.selectionMode === 'single'} value={edit?.maxSelect ?? 1} onChange={(e) => setEdit({ ...edit, maxSelect: Number(e.target.value) })} />
            </Field>
          </div>
          <Field label="Подпись «без добавки» (необязательно)" hint="Например «Без сахара». Пусто — такой опции не будет.">
            <Input value={edit?.zeroLabel ?? ''} maxLength={40} onChange={(e) => setEdit({ ...edit, zeroLabel: e.target.value })} />
          </Field>
        </div>
        <Check
          checked={edit?.defaultIsMono === 1}
          onChange={(v) => setEdit({ ...edit, defaultIsMono: v ? 1 : 0 })}
          label="Группа из ингредиентов: техкарта товарам не нужна"
        />
        <p className="mb-2 text-[12px] text-ink-secondary">
          Для «молока», упаковки и прочих монопродуктов. У отдельного товара можно переопределить.
        </p>
        <Check checked={!!edit?.decafFilter} onChange={(v) => setEdit({ ...edit, decafFilter: v ? 1 : 0 })} label="Показывать фильтр «без кофеина»" />
        <Check checked={!!edit?.available} onChange={(v) => setEdit({ ...edit, available: v ? 1 : 0 })} label="Показывать в клиентском приложении" />
      </Drawer>
      <ConfirmDialog open={!!del} title="Удалить группу?" danger confirmLabel="Удалить" onCancel={() => setDel(null)}
        onConfirm={async () => { if (del) await save(() => api(`/categories/${del.id}`, { method: 'DELETE' }), 'Группа удалена'); setDel(null) }}>«{del?.name}» будет удалена. В ней нет товаров.</ConfirmDialog>
    </>
  )
}


/* ───────── группы топпингов (Drinkit) ───────── */
type ToppingGroup = {
  key: string
  label: string
  sortOrder: number
  active: number
  isAddon?: number
  minSelect?: number
  maxSelect?: number
  zeroLabel?: string | null
  goods?: number
}

function ToppingGroups() {
  const { data, error, loading, reload } = useApi<{ groups: ToppingGroup[] }>('/addon-groups/all')
  const save = useSave(reload)
  const [create, setCreate] = useState<{ label: string; key: string } | null>(null)
  const [del, setDel] = useState<ToppingGroup | null>(null)
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />
  const groups = data?.groups ?? []
  return (
    <div className="mb-4 rounded-2xl border border-line bg-white p-3">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">Группы добавок</p>
          <p className="text-[13px] text-ink-secondary">
            Ваши рубрики («Молоко», «Сиропы», «Посыпки»…). Из них владелец выбирает галками, что показывать в карточке товара.
          </p>
        </div>
        <Button size="sm" icon={<Plus size={14} />} onClick={() => setCreate({ label: '', key: '' })}>Новая группа</Button>
      </div>
      {!groups.length && (
        <p className="py-2 text-[13px] text-ink-secondary">Групп пока нет — создайте первую кнопкой «Новая группа».</p>
      )}
      <div className="space-y-2">
        {groups.map((g) => (
          <div key={g.key} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={g.key}>
                <Input defaultValue={g.label} maxLength={60}
                  onBlur={(e) => {
                    const label = e.target.value.trim()
                    if (label && label !== g.label) void save(() => api(`/addon-groups/${encodeURIComponent(g.key)}`, { method: 'PATCH', body: { label } }), 'Группа обновлена')
                  }} />
              </Field>
            </div>
            <Field label="Порядок слева→направо">
              <Input type="number" defaultValue={g.sortOrder} className="w-24"
                onBlur={(e) => {
                  const sortOrder = Number(e.target.value)
                  if (Number.isFinite(sortOrder) && sortOrder !== g.sortOrder) void save(() => api(`/addon-groups/${encodeURIComponent(g.key)}`, { method: 'PATCH', body: { sortOrder } }), 'Порядок сохранён')
                }} />
            </Field>
            <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить группу ${g.label}`} onClick={() => setDel(g)} />
            <div className="flex flex-wrap items-center gap-3 pl-1 pb-2">
              <Check
                checked={Number(g.isAddon ?? 1) !== 0}
                label="Используется как добавка"
                onChange={(v) => void save(() => api(`/addon-groups/${encodeURIComponent(g.key)}`, { method: 'PATCH', body: { isAddon: v } }), v ? 'Группа доступна в карточках' : 'Группа убрана из карточек')}
              />
              <Check
                checked={Number(g.minSelect ?? 0) > 0}
                label="Обязательно выбрать"
                onChange={(v) => void save(() => api(`/addon-groups/${encodeURIComponent(g.key)}`, { method: 'PATCH', body: { minSelect: v ? 1 : 0 } }), 'Правило сохранено')}
              />
              <Field label="Макс. разных">
                <Input type="number" min={1} defaultValue={g.maxSelect ?? 1} className="w-20"
                  onBlur={(e) => {
                    const maxSelect = Math.max(1, Number(e.target.value) || 1)
                    if (maxSelect !== (g.maxSelect ?? 1)) void save(() => api(`/addon-groups/${encodeURIComponent(g.key)}`, { method: 'PATCH', body: { maxSelect } }), 'Лимит сохранён')
                  }} />
              </Field>
              <span className="text-[12px] text-ink-secondary">{Number(g.goods ?? 0)} добавок</span>
            </div>
          </div>
        ))}
      </div>
      <Drawer open={!!create} onClose={() => setCreate(null)} title="Новая группа добавок"
        footer={<><Button variant="secondary" onClick={() => setCreate(null)}>Отмена</Button>
          <Button disabled={!create?.label.trim()} onClick={async () => {
            if (!create) return
            if (await save(() => api('/addon-groups', { method: 'POST', body: { label: create.label.trim(), key: create.key.trim() || undefined } }), 'Группа создана')) setCreate(null)
          }}>Создать</Button></>}>
        <Field label="Название" hint="Видно гостю в приложении и бариста на кассе.">
          <Input value={create?.label ?? ''} maxLength={60} placeholder="Например «Топпинги»" onChange={(e) => setCreate({ ...create!, label: e.target.value })} />
        </Field>
        <Field label="Ключ (необязательно)" hint="Латиницей, если нужно совпадение с выгрузкой в Эвотор. Пусто — сгенерируем из названия.">
          <Input value={create?.key ?? ''} maxLength={32} placeholder="toppings" onChange={(e) => setCreate({ ...create!, key: e.target.value })} />
        </Field>
      </Drawer>
      <ConfirmDialog open={!!del} title="Удалить группу?" danger confirmLabel="Удалить" onCancel={() => setDel(null)}
        onConfirm={async () => { if (del) await save(() => api(`/addon-groups/${encodeURIComponent(del.key)}`, { method: 'DELETE' }), 'Группа удалена'); setDel(null) }}>
        «{del?.label}» будет удалена. Если в группе есть добавки или она отмечена в карточках — удаление отклонится.
      </ConfirmDialog>
    </div>
  )
}

/* ───────── modifiers ───────── */
function Modifiers({ schemes, products }: { schemes: Scheme[]; products: Product[] }) {
  const { data, error, loading, reload } = useApi<{ modifiers: Modifier[] }>('/modifiers')
  const save = useSave(reload)
  const [edit, setEdit] = useState<Partial<Modifier> | null>(null)
  const [preview, setPreview] = useState<{ scheme: { id: number; name: string }; items: any[]; products: any[] } | null>(null)
  const [del, setDel] = useState<Modifier | null>(null)
  const groupsApi = useApi<{ groups: AddonGroup[] }>('/addon-groups/all')
  // Справочник групп — единственный источник; fallback-список в UI запрещён.
  const groups: AddonGroup[] = groupsApi.data?.groups ?? []
  const labelOf = (key: string) => groups.find((g) => g.key === key)?.label ?? `${key} → extra`
  const inSchemes = (id: number) => schemes.filter((s) => (s.options ?? s.items).some((i) => i.modifierId === id)).length
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBox message={error} onRetry={reload} />
  const cols: Column<Modifier>[] = [
    { key: 'name', header: 'Добавка', primary: true, render: (m) => m.name },
    { key: 'g', header: 'Тип', render: (m) => labelOf(m.groupKey) },
    { key: 'p', header: 'Цена, ₽', align: 'right', render: (m) => fmtNum(m.price) },
    { key: 's', header: 'В схемах', align: 'right', render: (m) => inSchemes(m.id) },
    { key: 'av', header: 'Доступна', render: (m) => <span onClick={(e) => e.stopPropagation()}><Toggle checked={!!m.available} label={`Доступна: ${m.name}`} onChange={(v) => save(() => api('/modifiers', { method: 'POST', body: { id: m.id, name: m.name, price: m.price, groupKey: m.groupKey, available: v, sortOrder: m.sortOrder } }), 'Сохранено')} /></span> },
    { key: 'x', header: '', align: 'right', render: (m) => <span onClick={(e) => e.stopPropagation()}><Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Удалить ${m.name}`} onClick={() => setDel(m)} /></span> },
  ]
  return (
    <>
      <ToppingGroups />
      <div className="mb-3"><Button icon={<Plus size={16} />} onClick={() => setEdit({ name: '', price: 0, groupKey: 'extra', available: 1, sortOrder: 0 })}>Новая добавка</Button></div>
      <DataTable rows={data?.modifiers ?? []} columns={cols} rowKey={(m) => m.id} onRowClick={(m) => setEdit(m)} empty={<EmptyState title="Добавок пока нет" />} />
      <Drawer open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Добавка' : 'Новая добавка'}
        footer={<><Button variant="secondary" onClick={() => setEdit(null)}>Отмена</Button><Button disabled={!edit?.name?.trim()} onClick={async () => {
          if (!edit) return
          if (await save(() => api('/modifiers', { method: 'POST', body: { id: edit.id, name: edit.name!.trim(), price: Math.max(0, Math.round(Number(edit.price) || 0)), groupKey: edit.groupKey ?? 'extra', available: !!edit.available, sortOrder: Number(edit.sortOrder) || 0, imageUrl: edit.imageUrl ?? null, linkedProductId: edit.linkedProductId ?? null } }), 'Добавка сохранена')) setEdit(null)
        }}>Сохранить</Button></>}>
        <Field label="Название"><Input value={edit?.name ?? ''} maxLength={60} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label="Цена, ₽"><Input type="number" min={0} value={edit?.price ?? 0} onChange={(e) => setEdit({ ...edit, price: Number(e.target.value) })} /></Field>
        <Field label="Тип"><Select value={edit?.groupKey ?? 'extra'} onChange={(e) => setEdit({ ...edit, groupKey: e.target.value })}>
          {!groups.some((g) => g.key === (edit?.groupKey ?? 'extra')) && <option value={edit?.groupKey ?? ''}>{labelOf(edit?.groupKey ?? '')}</option>}
          {groups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
        </Select></Field>
        <Field label="Фото топпинга" hint="Ссылка на фото для сетки карточек. Пусто — показывается первая буква названия.">
          <Input value={edit?.imageUrl ?? ''} onChange={(e) => setEdit({ ...edit, imageUrl: e.target.value })} placeholder="/uploads/..." maxLength={500} />
        </Field>
        <Field label="Товар Эвотор (для uuid на кассе)">
          <Select value={edit?.linkedProductId ?? ''} onChange={(e) => setEdit({ ...edit, linkedProductId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">— не привязан —</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name} (#{p.id})</option>)}
          </Select>
        </Field>
        <Field label="Порядок"><Input type="number" value={edit?.sortOrder ?? 0} onChange={(e) => setEdit({ ...edit, sortOrder: Number(e.target.value) })} /></Field>
        <Check checked={!!edit?.available} onChange={(v) => setEdit({ ...edit, available: v ? 1 : 0 })} label="Доступна" />
      </Drawer>
      <ConfirmDialog open={!!del} title="Удалить добавку?" danger confirmLabel="Удалить" onCancel={() => setDel(null)}
        onConfirm={async () => { if (del) await save(() => api(`/modifiers/${del.id}`, { method: 'DELETE' }), 'Добавка удалена'); setDel(null) }}>
        «{del?.name}» {del && inSchemes(del.id) ? `входит в схем: ${inSchemes(del.id)} и пропадёт из них, ` : ''}товары, где она использовалась, обновятся на кассе.
      </ConfirmDialog>
    </>
  )
}

/* ───────── schemes ───────── */


type Section = 'groups' | 'modifiers'

/** Вкладки «Меню»: группы товаров и справочник добавок (легаси). Допы настраиваются в карточке. */
export default function MenuGroups({ section }: { section: Section | string }) {
  const products = useApi<{ products: Product[] }>('/products')
  const schemes = useApi<{ schemes: Scheme[] }>('/modifier-schemes')
  const list = products.data?.products ?? []

  if (section === 'modifiers') return <Modifiers schemes={schemes.data?.schemes ?? []} products={list} />
  return <Groups products={list} />
}
