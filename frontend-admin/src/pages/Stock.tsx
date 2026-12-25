import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { api } from '../api/client'
import {
  PageHeader, Card, EmptyState, Badge, Banner, Button, Input, Select, Field,
  ErrorBox, Skeleton, Tabs, useToast, cx, ConfirmDialog, DataTable } from '../ui/kit'
import { AlertTriangle, Clock, Plus, RefreshCw } from 'lucide-react'
import { StockItemCard } from '../components/stock/StockItemCard'
import { manualNormWarning, normSourceBadge } from '../lib/stockItemCard'
import { HelpLink } from '../components/HelpLink'
import { csvName, downloadCsv } from '../lib/csv'
import { deactivatedHint, entityStatusLabel } from '../lib/format'
import RecipesTab from './stock/RecipesTab'
import { stockGroupOptions, type StockGroup } from '../lib/stockGroups'
import WriteoffsTab from './stock/WriteoffsTab'
import StockGroupCreateModal from '../components/StockGroupCreateModal'

type StockItem = {
  id: number; name: string; sku: string | null; kind: string; unit: string
  minQty: number; expectedQty: number; batchQtyLeft: number; level: 'ok' | 'low' | 'out'
  active: number
  groupId?: number | null
  groupName?: string | null
  parentGroupName?: string | null
  groupUuid?: string | null
  parentGroupId?: number | null
  parentGroupUuid?: string | null
  defaultSupplierName?: string | null
}
type BalanceResp = {
  balances: StockItem[]
  summary: { total: number; critical: number }
  /** Запущен ли учёт: без проведённых приходов нули — это не пропажа (аудит 14.11.2026). */
  accounting?: { suppliers: number; postedInvoices: number; draftInvoices: number; started: boolean }
}
type ExpiryBatch = {
  id: number; itemName: string; unit: string; lotCode: string | null
  qtyLeft: number; expiresAt: number; daysLeft: number; urgency: 'expired' | 'urgent' | 'soon'
  supplierName: string | null
}
type ExpiryResp = { batches: ExpiryBatch[]; summary: { expired: number; urgent: number; soon: number } }
type NoNorm = { id: number; name: string }

function levelBadge(level: string) {
  if (level === 'out') return <Badge tone="bad">нет</Badge>
  if (level === 'low') return <Badge tone="warn">мало</Badge>
  return <Badge tone="ok">норма</Badge>
}

function urgencyBadge(u: string) {
  if (u === 'expired') return <Badge tone="bad">просрочено</Badge>
  if (u === 'urgent') return <Badge tone="bad">срочно</Badge>
  return <Badge tone="warn">скоро</Badge>
}

export default function Stock() {
  const toast = useToast()
  const navigate = useNavigate()
  const [tab, setTab] = useState<'balances' | 'expiry' | 'items' | 'groups' | 'norms' | 'recipes' | 'writeoffs' | 'risk'>('balances')
  // P07: read-only карточка позиции (остатки/партии · движения · где используется).
  const [cardItem, setCardItem] = useState<{ id: number; name: string; groupName?: string | null } | null>(null)
  const [itemQuery, setItemQuery] = useState('')
  const [itemQueryInput, setItemQueryInput] = useState('')
  const [itemGroupId, setItemGroupId] = useState('')
  const [itemKind, setItemKind] = useState('')
  const [itemUnit, setItemUnit] = useState('')
  const [itemSupplierId, setItemSupplierId] = useState('')
  const [itemStatus, setItemStatus] = useState('')
  const [itemActive, setItemActive] = useState('')
  const [itemIncludeChildren, setItemIncludeChildren] = useState(true)
  const [groupQueryInput, setGroupQueryInput] = useState('')
  const [groupCreate, setGroupCreate] = useState<{ open: boolean; parentId?: number | null; target?: 'tab' | 'new' | 'item' }>({ open: false })
  useEffect(() => {
    const timer = window.setTimeout(() => setItemQuery(itemQueryInput), 180)
    return () => window.clearTimeout(timer)
  }, [itemQueryInput])
  const [newGroupId, setNewGroupId] = useState('')
  const [selectedItemIds, setSelectedItemIds] = useState<number[]>([])
  const [bulkGroupId, setBulkGroupId] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [groupBusyId, setGroupBusyId] = useState<number | null>(null)
  const [moveGroup, setMoveGroup] = useState<StockGroup | null>(null)
  const [moveTargetId, setMoveTargetId] = useState('')
  const [groupNote, setGroupNote] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'raw' | 'unit'>('raw')
  const [unit, setUnit] = useState('kg')
  const [minQty, setMinQty] = useState('0')
  const [busy, setBusy] = useState(false)
  const [normProductId, setNormProductId] = useState('')
  const [normItemId, setNormItemId] = useState('')
  const [normQty, setNormQty] = useState('18')

  // R-08: правка и удаление позиции номенклатуры.
  type ItemForm = { id?: number; name: string; kind: 'raw' | 'unit'; unit: string; groupId: number | null; minQty: string; sku: string }
  const [itemForm, setItemForm] = useState<ItemForm | null>(null)
  const [itemDel, setItemDel] = useState<{ id: number; name: string } | null>(null)
  const [itemBusy, setItemBusy] = useState(false)

  const balances = useApi<BalanceResp>('/stock/balances')
  const expiry = useApi<ExpiryResp>('/stock/expiry?days=14')
  const items = useApi<{ items: StockItem[] }>('/stock/items?active=1')
  // Список номенклатуры показывает и выключенные позиции: после «Удалить» со связями
  // запись остаётся в базе, и владелец должен это видеть, а не искать пропажу.
  const groups = useApi<{ groups: StockGroup[] }>('/stock/groups')
  const suppliers = useApi<{ suppliers: Array<{ id: number; name: string }> }>('/suppliers')
  const groupOptions = useMemo(() => stockGroupOptions(groups.data?.groups ?? []), [groups.data])
  const filteredGroups = useMemo(() => {
    const q = groupQueryInput.trim().toLowerCase().replace(/ё/g, 'е')
    if (!q) return groups.data?.groups ?? []
    const tokens = q.split(/\s+/).filter(Boolean)
    return (groups.data?.groups ?? []).filter((g) => {
      const hay = `${g.name} ${g.parentName ?? ''}`.toLowerCase().replace(/ё/g, 'е')
      return tokens.every((t) => hay.includes(t))
    })
  }, [groups.data, groupQueryInput])
  const allItemsPath = useMemo(() => {
    const params = new URLSearchParams()
    if (itemQuery.trim()) params.set('q', itemQuery.trim())
    if (itemGroupId) params.set('groupId', itemGroupId)
    if (itemGroupId && !itemIncludeChildren) params.set('includeChildren', '0')
    if (itemKind) params.set('kind', itemKind)
    if (itemUnit) params.set('unit', itemUnit)
    if (itemSupplierId) params.set('supplierId', itemSupplierId)
    if (itemStatus) params.set('status', itemStatus)
    if (itemActive) params.set('active', itemActive)
    const qs = params.toString()
    return `/stock/items${qs ? `?${qs}` : ''}`
  }, [itemQuery, itemGroupId, itemIncludeChildren, itemKind, itemUnit, itemSupplierId, itemStatus, itemActive])
  const allItems = useApi<{ items: StockItem[] }>(allItemsPath)
  // D-14: количество нормы задаётся в единице выбранной позиции — показываем её рядом с полем.
  const normUnit = (items.data?.items ?? []).find((it) => String(it.id) === normItemId)?.unit ?? ''
  const risk = useApi<{ products: NoNorm[] }>('/stock/products-without-norms')
  // P10: `source` — откуда норма ('techcard'|'manual'|null), `techCardName` — карта товара.
  const norms = useApi<{
    norms: {
      id: number
      productId: number
      stockItemId: number
      qty: number
      productName?: string
      itemName?: string
      unit?: string
      source?: 'techcard' | 'manual' | null
      techCardName?: string | null
    }[]
  }>('/stock/norms')
  const productsList = useApi<{ products: { id: number; name: string }[] }>('/products')

  const reloadAll = () => {
    balances.reload(); expiry.reload(); items.reload(); risk.reload(); norms.reload(); allItems.reload(); groups.reload()
  }

  const createItem = async () => {
    if (!name.trim()) return
    setBusy(true)
    try {
      await api('/stock/items', {
        method: 'POST',
        body: { name: name.trim(), kind, unit, minQty: Number(minQty) || 0, groupId: newGroupId ? Number(newGroupId) : null },
      })
      toast.push('Позиция добавлена')
      setName(''); setNewGroupId(''); setShowForm(false); reloadAll()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const critical = balances.data?.summary.critical ?? 0
  const expSum = expiry.data?.summary

  const tabs = useMemo(() => [
    { key: 'balances' as const, label: 'Остатки', count: balances.data?.summary.total },
    { key: 'expiry' as const, label: 'Сроки', count: (expSum?.expired ?? 0) + (expSum?.urgent ?? 0) || null },
    { key: 'items' as const, label: 'Номенклатура', count: items.data?.items.length },
    { key: 'groups' as const, label: 'Группы', count: groups.data?.groups.length },
    { key: 'norms' as const, label: 'Нормы', count: norms.data?.norms.length },
    { key: 'recipes' as const, label: 'Рецептуры' },
    { key: 'writeoffs' as const, label: 'Списания' },
    { key: 'risk' as const, label: 'Без нормы', count: risk.data?.products.length },
  ], [balances.data, expSum, items.data, norms.data, risk.data, groups.data])

  const saveItem = async () => {
    if (!itemForm || !itemForm.name.trim()) return
    setItemBusy(true)
    try {
      const body = {
        name: itemForm.name.trim(),
        kind: itemForm.kind,
        unit: itemForm.unit,
        groupId: itemForm.groupId,
        minQty: Number(itemForm.minQty) || 0,
        sku: itemForm.sku.trim() || null,
      }
      if (itemForm.id) await api(`/stock/items/${itemForm.id}`, { method: 'PATCH', body })
      else await api('/stock/items', { method: 'POST', body })
      toast.push(itemForm.id ? 'Позиция сохранена' : 'Позиция создана')
      setItemForm(null)
      reloadAll()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setItemBusy(false)
    }
  }

  const removeItem = async () => {
    if (!itemDel) return
    setItemBusy(true)
    try {
      const res = await api<{ deleted?: boolean; deactivated?: boolean; reason?: string }>(`/stock/items/${itemDel.id}`, { method: 'DELETE' })
      toast.push(res.deactivated ? (res.reason ?? 'Позиция выключена') : 'Позиция удалена')
      setItemDel(null)
      reloadAll()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setItemBusy(false)
    }
  }

  const saveNorm = async () => {
    if (!normProductId || !normItemId) return
    setBusy(true)
    try {
      await api('/stock/norms', {
        method: 'POST',
        body: {
          productId: Number(normProductId),
          stockItemId: Number(normItemId),
          qty: Number(normQty) || 0,
        },
      })
      toast.push('Норма сохранена')
      norms.reload(); risk.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setBusy(false) }
  }

  const deleteNorm = async (id: number) => {
    setBusy(true)
    try {
      await api(`/stock/norms/${id}`, { method: 'DELETE' })
      toast.push('Норма удалена')
      norms.reload(); risk.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setBusy(false) }
  }

  const removeGroup = async (g: StockGroup) => {
    setGroupBusyId(g.id); setGroupNote(null)
    try {
      await api(`/stock/groups/${g.id}`, { method: 'DELETE' })
      toast.push('Группа удалена')
      setMoveGroup(null); groups.reload(); allItems.reload(); items.reload()
    } catch (e) {
      setGroupNote(e instanceof Error ? e.message : 'Не удалось удалить группу')
    } finally { setGroupBusyId(null) }
  }

  const moveGroupItems = async () => {
    if (!moveGroup) return
    setGroupBusyId(moveGroup.id); setGroupNote(null)
    try {
      await api(`/stock/groups/${moveGroup.id}/move`, { method: 'POST', body: { toGroupId: moveTargetId ? Number(moveTargetId) : null } })
      toast.push('Товары переназначены')
      setMoveGroup(null); setMoveTargetId(''); groups.reload(); allItems.reload(); items.reload()
    } catch (e) {
      setGroupNote(e instanceof Error ? e.message : 'Не удалось переназначить товары')
    } finally { setGroupBusyId(null) }
  }

  return (
    <section className="view is-active" data-view="stock">
      <div className="page-head">
        <div>
          <h1>Склад и списания</h1>
          <p className="page-sub">Остатки, партии FEFO, нормы списания на товар меню</p>
        </div>
        <div className="head-actions">
          <HelpLink article="logic-fefo" />
          <button type="button" className="btn btn-ghost" onClick={reloadAll}>Обновить</button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!balances.data?.balances.length}
            onClick={() =>
              downloadCsv(
                csvName('stock'),
                ['Позиция', 'Ед.', 'Минимум', 'Ожидаемый остаток', 'В партиях', 'Уровень'],
                (balances.data?.balances ?? []).map((b) => [b.name, b.unit, b.minQty, b.expectedQty, b.batchQtyLeft, b.level]),
              )
            }
          >
            CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={() => { setNewGroupId(itemGroupId && itemGroupId !== 'none' ? itemGroupId : ''); setShowForm((v) => !v) }}>Позиция</button>
        </div>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-[12px] font-medium font-medium text-ink-tertiary">Позиций</div>
          <div className="mt-1 font-mono text-2xl font-bold">{balances.data?.summary.total ?? '—'}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-[12px] font-medium font-medium text-ink-tertiary">
            <AlertTriangle size={12} className="text-bad" /> Критично
          </div>
          <div className={cx('mt-1 font-mono text-2xl font-bold', critical ? 'text-bad' : '')}>{critical}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-[12px] font-medium font-medium text-ink-tertiary">
            <Clock size={12} className="text-warn" /> Сроки (14 дн.)
          </div>
          <div className="mt-1 font-mono text-2xl font-bold text-warn">
            {expSum ? expSum.expired + expSum.urgent + expSum.soon : '—'}
          </div>
        </Card>
      </div>

      {showForm && (
        <Card className="mb-4">
          <div className="mb-3 text-[14px] font-semibold">Новая позиция склада</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Название">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Кофе зерно / Стакан 300" />
            </Field>
            <Field label="Тип">
              <Select value={kind} onChange={(e) => setKind(e.target.value as 'raw' | 'unit')}>
                <option value="raw">Сырьё</option>
                <option value="unit">Штука</option>
              </Select>
            </Field>
            <Field label="Единица">
              <Select value={unit} onChange={(e) => setUnit(e.target.value)}>
                {['kg', 'l', 'pcs', 'g', 'ml'].map((u) => <option key={u} value={u}>{u}</option>)}
              </Select>
            </Field>
            <Field label="Группа Эвотор" hint="необязательно">
              <div className="flex gap-2">
                <Select value={newGroupId} onChange={(e) => setNewGroupId(e.target.value)}>
                  <option value="">Без группы</option>
                  {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
                <Button size="sm" variant="secondary" onClick={() => setGroupCreate({ open: true, parentId: newGroupId ? Number(newGroupId) : null, target: 'new' })}>Создать группу</Button>
              </div>
            </Field>
            <Field label="Минимум">
              <Input type="number" min={0} step="any" value={minQty} onChange={(e) => setMinQty(e.target.value)} />
            </Field>
          </div>
          <div className="mt-3 flex gap-2">
            <Button loading={busy} onClick={createItem} disabled={!name.trim()}>Сохранить</Button>
            <Button variant="ghost" onClick={() => setShowForm(false)}>Отмена</Button>
          </div>
        </Card>
      )}

      {itemForm && (
        <Card className="mb-4">
          <div className="mb-3 text-[14px] font-semibold">{itemForm.id ? 'Позиция склада' : 'Новая позиция склада'}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Название">
              <Input value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} />
            </Field>
            <Field label="Артикул" hint="необязательно">
              <Input value={itemForm.sku} onChange={(e) => setItemForm({ ...itemForm, sku: e.target.value })} />
            </Field>
            <Field label="Тип">
              <Select value={itemForm.kind} onChange={(e) => setItemForm({ ...itemForm, kind: e.target.value as 'raw' | 'unit' })}>
                <option value="raw">Сырьё</option>
                <option value="unit">Штука</option>
              </Select>
            </Field>
            <Field label="Единица">
              <Select value={itemForm.unit} onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}>
                {['kg', 'l', 'pcs', 'g', 'ml'].map((u) => <option key={u} value={u}>{u}</option>)}
              </Select>
            </Field>
            <Field label="Группа Эвотор" hint="необязательно">
              <div className="flex gap-2">
                <Select value={itemForm.groupId == null ? '' : String(itemForm.groupId)} onChange={(e) => setItemForm({ ...itemForm, groupId: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Без группы</option>
                  {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
                <Button size="sm" variant="secondary" onClick={() => setGroupCreate({ open: true, parentId: itemForm.groupId, target: 'item' })}>Создать группу</Button>
              </div>
            </Field>
            <Field label="Минимум">
              <Input type="number" min={0} step="any" value={itemForm.minQty} onChange={(e) => setItemForm({ ...itemForm, minQty: e.target.value })} />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button loading={itemBusy} onClick={saveItem} disabled={!itemForm.name.trim()}>Сохранить</Button>
            <Button variant="ghost" onClick={() => setItemForm(null)}>Отмена</Button>
          </div>
        </Card>
      )}

      {/* P07: карточка позиции учёта — только чтение (движения, партии, где используется). */}
      <StockItemCard item={cardItem} onClose={() => setCardItem(null)} />

      <ConfirmDialog
        open={!!itemDel}
        danger
        busy={itemBusy}
        title="Удалить позицию склада?"
        confirmLabel="Удалить"
        onCancel={() => setItemDel(null)}
        onConfirm={removeItem}
      >
        {itemDel && `«${itemDel.name}» будет удалена. Если по ней есть движения или документы — позиция выключится, история остатков сохранится.`}
      </ConfirmDialog>

      <Tabs items={tabs} value={tab} onChange={setTab} />

      {balances.data?.accounting && !balances.data.accounting.started && (
        <div className="mb-3">
          <Banner tone="warn">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1">
                Учёт склада не запущен: поставщиков — {balances.data.accounting.suppliers}, проведённых
                приходов — {balances.data.accounting.postedInvoices}. Нулевые остатки здесь — не «пропажа»,
                а отсутствие документов: пока нет приходов, списывать и считать нечего.
              </span>
              <Button variant="secondary" onClick={() => navigate('/purchases')}>Открыть закупки</Button>
            </div>
          </Banner>
        </div>
      )}

      {tab === 'balances' && (
        <Card pad={false}>
          {balances.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {balances.error && <div className="p-4"><ErrorBox message={balances.error} /></div>}
          {balances.data && !balances.data.balances.length && (
            <EmptyState
              title="Склад пуст"
              text="Добавьте номенклатуру (сырьё или штуки). Остаток появляется только после проведённой накладной или инвентаризации — не правкой в ячейке."
              action={<Button size="sm" onClick={() => setShowForm(true)}>Добавить позицию</Button>}
            />
          )}
          {!!balances.data?.balances.length && (
            <DataTable
              rows={balances.data.balances}
              rowKey={(b) => b.id}
              columns={[
                { key: 'name', header: 'Позиция', primary: true, render: (b) => <span className="font-medium">{b.name}</span> },
                { key: 'kind', header: 'Тип', render: (b) => <span className="text-ink-secondary">{b.kind === 'raw' ? 'сырьё' : 'штука'}</span> },
                { key: 'qty', header: 'Ожидаемо', align: 'right', render: (b) => b.expectedQty },
                { key: 'unit', header: 'Ед.', hideOnPhone: true, render: (b) => <span className="text-ink-secondary">{b.unit}</span> },
                { key: 'status', header: 'Статус', render: (b) => levelBadge(b.level) },
              ]}
            />
          )}
        </Card>
      )}

      {tab === 'expiry' && (
        <Card pad={false}>
          {expiry.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {expiry.error && <div className="p-4"><ErrorBox message={expiry.error} /></div>}
          {expiry.data && !expiry.data.batches.length && (
            <EmptyState title="Нет партий с истекающим сроком" text="Партии появляются при проведении накладной с полем «Годен до»." />
          )}
          {!!expiry.data?.batches.length && (
            <DataTable
              rows={expiry.data.batches}
              rowKey={(b) => b.id}
              columns={[
                { key: 'name', header: 'Позиция', primary: true, render: (b) => <span className="font-medium">{b.itemName}</span> },
                { key: 'lot', header: 'Лот', hideOnPhone: true, render: (b) => <span className="text-ink-secondary">{b.lotCode || '—'}</span> },
                { key: 'left', header: 'Остаток', align: 'right', render: (b) => `${b.qtyLeft} ${b.unit}` },
                { key: 'days', header: 'Дней', align: 'right', hideOnPhone: true, render: (b) => b.daysLeft },
                { key: 'status', header: 'Статус', render: (b) => urgencyBadge(b.urgency) },
              ]}
            />
          )}
        </Card>
      )}

      {tab === 'items' && (
        <Card pad={false}>
          <div className="border-b border-line p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
              <Field label="Поиск: название, SKU, заметка, поставщик">
                <Input value={itemQueryInput} onChange={(e) => setItemQueryInput(e.target.value)} placeholder="Например: сироп, SKU, поставщик" />
              </Field>
              <Field label="Группа Эвотор">
                <Select value={itemGroupId} onChange={(e) => setItemGroupId(e.target.value)}>
                  <option value="">Все группы</option>
                  <option value="none">Без группы</option>
                  {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
              </Field>
              <Field label="Тип">
                <Select value={itemKind} onChange={(e) => setItemKind(e.target.value)}>
                  <option value="">Все типы</option>
                  <option value="raw">Сырьё</option>
                  <option value="unit">Штука</option>
                </Select>
              </Field>
              <Field label="Единица">
                <Select value={itemUnit} onChange={(e) => setItemUnit(e.target.value)}>
                  <option value="">Все единицы</option>
                  {['kg', 'l', 'pcs', 'g', 'ml'].map((u) => <option key={u} value={u}>{u}</option>)}
                </Select>
              </Field>
              <Field label="Поставщик">
                <Select value={itemSupplierId} onChange={(e) => setItemSupplierId(e.target.value)}>
                  <option value="">Все поставщики</option>
                  <option value="none">Без поставщика</option>
                  {(suppliers.data?.suppliers ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
              <Field label="Остаток">
                <Select value={itemStatus} onChange={(e) => setItemStatus(e.target.value)}>
                  <option value="">Любой</option>
                  <option value="out">Нет в наличии</option>
                  <option value="low">Мало</option>
                  <option value="ok">Норма</option>
                </Select>
              </Field>
              <Field label="Активность">
                <Select value={itemActive} onChange={(e) => setItemActive(e.target.value)}>
                  <option value="">Все</option>
                  <option value="1">Активные</option>
                  <option value="0">Выключенные</option>
                </Select>
              </Field>
              <label className="flex items-center gap-2 pb-2 text-[13px] text-ink-secondary">
                <input type="checkbox" checked={itemIncludeChildren} onChange={(e) => setItemIncludeChildren(e.target.checked)} />
                включая подгруппы
              </label>
            </div>
            {selectedItemIds.length > 0 && (
              <div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl bg-surface-2 p-3">
                <span className="text-[13px] text-ink-secondary">Выбрано: {selectedItemIds.length}</span>
                <Select value={bulkGroupId} onChange={(e) => setBulkGroupId(e.target.value)} aria-label="Назначить группу">
                  <option value="">Без группы</option>
                  {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
                <Button size="sm" loading={bulkBusy} onClick={async () => {
                  setBulkBusy(true)
                  try {
                    const res = await api<{ updated: number; missingIds?: number[] }>('/stock/items/bulk-group', { method: 'POST', body: { ids: selectedItemIds, groupId: bulkGroupId ? Number(bulkGroupId) : null } })
                    toast.push(res.missingIds?.length ? `Обновлено ${res.updated}, не найдено ${res.missingIds.length}` : `Группа назначена: ${res.updated}`)
                    setSelectedItemIds([]); setBulkGroupId(''); reloadAll()
                  } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBulkBusy(false) }
                }}>Назначить группу</Button>
              </div>
            )}
          </div>
          {allItems.loading && !allItems.data && <div className="p-4"><Skeleton className="h-24" /></div>}
          {allItems.error && <div className="p-4"><ErrorBox message={allItems.error} onRetry={allItems.reload} /></div>}
          {allItems.data && !allItems.data.items.length && (
            <EmptyState title="Номенклатура пуста" text="Сырьё (кг/л) и штуки. Остаток не правят вручную — только документами." />
          )}
          {!!allItems.data?.items.length && (
            <ul className="divide-y divide-line">
              {allItems.data.items.map((it) => (
                <li key={it.id} className={it.active ? 'flex items-center justify-between gap-3 px-4 py-3' : 'flex items-center justify-between gap-3 px-4 py-3 opacity-60'}>
                  <input type="checkbox" aria-label={`Выбрать ${it.name}`} checked={selectedItemIds.includes(it.id)} onChange={(e) => setSelectedItemIds((ids) => e.target.checked ? [...ids, it.id] : ids.filter((x) => x !== it.id))} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{it.name}</span>
                      {!it.active && <Badge tone={entityStatusLabel(it.active, 'f').tone}>{entityStatusLabel(it.active, 'f').label}</Badge>}
                    </div>
                    <div className="text-[12px] text-ink-secondary">
                      {it.kind === 'raw' ? 'сырьё' : 'штука'} · {it.unit} · мин. {it.minQty} · {it.groupName ? (it.parentGroupName ? `${it.parentGroupName} / ${it.groupName}` : it.groupName) : 'Без группы'} · {it.defaultSupplierName ? `поставщик: ${it.defaultSupplierName}` : 'без поставщика'}
                    </div>
                    {!it.active && <div className="text-[12px] text-ink-tertiary">{deactivatedHint('f')}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {levelBadge(it.level)}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Открыть карточку позиции ${it.name}`}
                      onClick={() => setCardItem({ id: Number(it.id), name: it.name, groupName: it.groupName ?? null })}
                    >
                      Карточка
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Изменить позицию ${it.name}`}
                      onClick={() => setItemForm({ id: it.id, name: it.name, kind: it.kind === 'raw' ? 'raw' : 'unit', unit: it.unit, groupId: it.groupId ?? null, minQty: String(it.minQty), sku: '' })}
                    >
                      Изменить
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Удалить позицию ${it.name}`} onClick={() => setItemDel({ id: it.id, name: it.name })}>
                      Удалить
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'groups' && (
        <Card pad={false}>
          <div className="border-b border-line p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[13px] text-ink-secondary">
                Группы создаются здесь и синхронизируются в Эвотор. Удалить группу можно только после переноса всех товаров, складских позиций и дочерних групп.
              </div>
              <Button size="sm" variant="primary" onClick={() => setGroupCreate({ open: true, parentId: null, target: 'tab' })}>Создать группу</Button>
            </div>
            <Input value={groupQueryInput} onChange={(e) => setGroupQueryInput(e.target.value)} placeholder="Поиск группы по названию или родителю" aria-label="Поиск группы" />
          </div>
          {groups.loading && !groups.data && <div className="p-4"><Skeleton className="h-24" /></div>}
          {groups.error && <div className="p-4"><ErrorBox message={groups.error} onRetry={groups.reload} /></div>}
          {groups.data && !groups.data.groups.length && <EmptyState title="Групп пока нет" text="Создайте группу здесь, в карточке товара или в разделе «Каталог и касса»." />}
          {!!groups.data?.groups.length && !filteredGroups.length && (
            <div className="p-4"><EmptyState title="Группы не найдены" text="Измените поисковый запрос." /></div>
          )}
          {!!filteredGroups.length && (
            <ul className="divide-y divide-line">
              {filteredGroups.map((g) => (
                <li key={g.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{g.name}</div>
                    <div className="text-[12px] text-ink-secondary">
                      {g.parentName ? `Родитель: ${g.parentName} · ` : ''}UUID точек: {g.uuidsByStore?.length ?? 0}
                    </div>
                    <label className="mt-1 flex items-center gap-2 text-[12px] text-ink-secondary">
                      <input
                        type="checkbox"
                        checked={g.showInClient !== false}
                        aria-label={`Показывать ${g.name} в клиентском приложении`}
                        onChange={(e) => {
                          const checked = e.target.checked
                          setGroupBusyId(g.id)
                          void api(`/stock/groups/${g.id}`, { method: 'PATCH', body: { showInClient: checked } })
                            .then(() => groups.reload())
                            .catch(() => toast.push('Не удалось изменить видимость группы', 'bad'))
                            .finally(() => setGroupBusyId(null))
                        }}
                      />
                      Показывать в клиентском приложении
                    </label>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => { setMoveGroup(g); setMoveTargetId(''); setGroupNote(null) }}>Переназначить</Button>
                    <Button size="sm" variant="ghost" loading={groupBusyId === g.id} onClick={() => void removeGroup(g)}>Удалить</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {groupNote && <div className="border-t border-line p-4"><Banner tone="warn">{groupNote}</Banner></div>}
      {moveGroup && (
            <div className="border-t border-line p-4">
              <div className="mb-2 text-[13px] font-medium">Перенести товары из «{moveGroup.name}» в группу:</div>
              <div className="flex flex-wrap items-end gap-2">
                <Select value={moveTargetId} onChange={(e) => setMoveTargetId(e.target.value)} aria-label="Целевая группа">
                  <option value="">Без группы</option>
                  {groupOptions.filter((g) => g.id !== moveGroup.id).map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </Select>
                <Button loading={groupBusyId === moveGroup.id} onClick={() => void moveGroupItems()}>Перенести</Button>
                <Button variant="ghost" onClick={() => { setMoveGroup(null); setMoveTargetId(''); setGroupNote(null) }}>Отмена</Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {tab === 'norms' && (
        <Card pad={false}>
          <div className="border-b border-line p-4">
            <div className="mb-2 text-[13px] text-ink-secondary">
              Рецепт на продажу: сколько сырья списывается с одной единицы товара (например 18 г кофе). Без нормы продажи не списывают склад.
            </div>
            <div className="grid gap-2 sm:grid-cols-4">
              <Field label="Товар меню">
                <Select value={normProductId} onChange={(e) => setNormProductId(e.target.value)}>
                  <option value="">—</option>
                  {(productsList.data?.products ?? []).map((pr) => (
                    <option key={pr.id} value={pr.id}>{pr.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Позиция склада">
                <Select value={normItemId} onChange={(e) => setNormItemId(e.target.value)}>
                  <option value="">—</option>
                  {(items.data?.items ?? []).map((it) => (
                    <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>
                  ))}
                </Select>
              </Field>
              <Field label={`Кол-во на 1 шт.${normUnit ? `, ${normUnit}` : ''}`}>
                <Input type="number" min={0} step="any" value={normQty} onChange={(e) => setNormQty(e.target.value)} />
              </Field>
              <div className="flex items-end">
                <Button loading={busy} onClick={saveNorm} disabled={!normProductId || !normItemId}>Сохранить</Button>
              </div>
            </div>
            {/* P10: не блокируем, только предупреждаем — норму перезапишет публикация карты. */}
            {(() => {
              const warn = manualNormWarning(
                norms.data?.norms.find((n) => String(n.productId) === normProductId)?.techCardName ?? null,
              )
              return warn ? <Banner tone="warn">{warn}</Banner> : null
            })()}
          </div>
          {norms.loading && <div className="p-4"><Skeleton className="h-20" /></div>}
          {norms.error && <div className="p-4"><ErrorBox message={norms.error} /></div>}
          {norms.data && !norms.data.norms.length && (
            <EmptyState title="Норм пока нет" text="Пока нет норм — продажи не уменьшают остаток (риск по дизайн-проекту)." />
          )}
          {!!norms.data?.norms.length && (
            <ul className="divide-y divide-line">
              {norms.data.norms.map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div>
                    <span className="font-medium">{n.productName ?? n.productId}</span>
                    <span className="text-ink-tertiary"> → </span>
                    <span>{n.itemName ?? n.stockItemId}</span>
                    <span className="ml-2 font-mono text-ink-secondary">{n.qty} {n.unit ?? ''}</span>
                    {(() => {
                      const b = normSourceBadge(n.source ?? null, n.techCardName ?? null)
                      return <span className="ml-2" title={b.title}><Badge tone={b.tone} icon={false}>{b.label}</Badge></span>
                    })()}
                  </div>
                  <Button size="sm" variant="ghost" loading={busy} onClick={() => deleteNorm(n.id)}>Удалить</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'recipes' && <RecipesTab items={items.data?.items ?? []} onItemsImported={reloadAll} />}

      {tab === 'writeoffs' && <WriteoffsTab items={items.data?.items ?? []} />}

      <StockGroupCreateModal
        open={groupCreate.open}
        groups={groups.data?.groups ?? []}
        initialParentId={groupCreate.parentId ?? null}
        onClose={() => setGroupCreate({ open: false })}
        onCreated={(g) => {
          groups.reload()
          if (groupCreate.target === 'new') setNewGroupId(String(g.id))
          if (groupCreate.target === 'item') setItemForm((f) => f ? { ...f, groupId: g.id } : f)
          toast.push(`Группа «${g.name}» создана`)
        }}
      />
      {tab === 'risk' && (
        <Card pad={false}>
          {risk.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {risk.error && <div className="p-4"><ErrorBox message={risk.error} /></div>}
          {risk.data && !risk.data.products.length && (
            <EmptyState title="У всех доступных товаров есть нормы" text="Продажа будет списывать сырьё по норме." />
          )}
          {!!risk.data?.products.length && (
            <>
              <div className="border-b border-line px-4 py-2 text-[12px] text-ink-secondary">
                Без нормы списания нет — позиция видна как риск (по дизайн-проекту).
              </div>
              <ul className="divide-y divide-line">
                {risk.data.products.map((p) => (
                  <li key={p.id} className="px-4 py-2.5 text-[13px] font-medium">{p.name}</li>
                ))}
              </ul>
            </>
          )}
        </Card>
      )}
    </section>
  )
}
