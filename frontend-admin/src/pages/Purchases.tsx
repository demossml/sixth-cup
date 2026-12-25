import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useApi } from '../api/useApi'
import { api } from '../api/client'
import {
  PageHeader, Card, EmptyState, Badge, Button, Input, Select, Field,
  ErrorBox, Skeleton, Tabs, useToast, cx, ConfirmDialog, DataTable,
} from '../ui/kit'
import { Plus, RefreshCw, Truck } from 'lucide-react'
import { HelpLink } from '../components/HelpLink'
import { deactivatedHint, entityStatusLabel } from '../lib/format'
import BankTab from './purchases/BankTab'
import ReconTab from './purchases/ReconTab'
import OrdersTab from './purchases/OrdersTab'
import { csvName, downloadCsv } from '../lib/csv'
import { StorePicker, defaultStoreUuid, type StoreOption } from './shared'
import { setParams } from '../lib/query'
import ReturnsTab from './purchases/ReturnsTab'
import InvoiceEditor from './purchases/InvoiceEditor'
import ProductPicker from './purchases/ProductPicker'
import StockItemModal from './purchases/StockItemModal'
import type { PickerOption } from './purchases/invoiceModel'
import Stage2Tab from './purchases/Stage2Tab'

type Supplier = { id: number; name: string; inn: string | null; contact: string | null; phone?: string | null; email?: string | null; notes?: string | null; active: number }
type Invoice = {
  id: number; supplierId: number; supplierName: string; number: string | null; invoiceDate?: string | null
  status: string; totalKop: number; paidKop: number; dueAt: number | null; postedAt: number | null
}
type StockItem = { id: number; name: string; unit: string; packageQty: number | null; groupId?: number | null; groupName?: string | null }
type Debt = { supplierId: number; supplierName: string; debtKop: number; openInvoices: number }

const money = (kop: number) =>
  new Intl.NumberFormat('ru-RU').format(Math.round(kop / 100)) + ' ₽'

function statusBadge(s: string) {
  if (s === 'posted') return <Badge tone="ok">проведена</Badge>
  if (s === 'draft') return <Badge tone="neutral">черновик</Badge>
  if (s === 'cancelled') return <Badge tone="bad">отменена</Badge>
  return <Badge tone="neutral">{s}</Badge>
}

type PurchasesTab = 'invoices' | 'orders' | 'returns' | 'suppliers' | 'debt' | 'bank' | 'recon' | 'v2'
const PURCHASES_TABS: PurchasesTab[] = ['invoices', 'orders', 'returns', 'suppliers', 'debt', 'bank', 'recon', 'v2']

export default function Purchases() {
  const toast = useToast()
  // Tab lives in the address (?tab=orders), like Меню и Операции — so «Заказы» можно открыть ссылкой.
  const [sp, setSp] = useSearchParams()
  const tabParam = sp.get('tab') as PurchasesTab | null
  const tab: PurchasesTab = tabParam && PURCHASES_TABS.includes(tabParam) ? tabParam : 'invoices'
  const setTab = (next: PurchasesTab) =>
    setSp(setParams(sp, { tab: next === 'invoices' ? null : next }), { replace: true })
  const [showInvoice, setShowInvoice] = useState(false)
  const selectedInvoiceId = Number(sp.get('invoice')) || null
  const openInvoice = (id: number) => setSp(setParams(sp, { invoice: String(id) }), { replace: false })
  const closeInvoice = () => setSp(setParams(sp, { invoice: null }), { replace: true })
  const [busy, setBusy] = useState(false)
  // R-03: правка и удаление поставщика без SQL.
  type SupplierForm = { id?: number; name: string; inn: string; contact: string; bankDetails: string; paymentDelayDays: string; active: boolean }
  const emptySupplier = (): SupplierForm => ({ name: '', inn: '', contact: '', bankDetails: '', paymentDelayDays: '0', active: true })
  const [sForm, setSForm] = useState<SupplierForm | null>(null)
  const [sDel, setSDel] = useState<Supplier | null>(null)

  // invoice form (multi-line per audit)
  const [supplierId, setSupplierId] = useState('')
  const [supplierQuery, setSupplierQuery] = useState('')
  const [number, setNumber] = useState('')
  const todayLocal = () => new Date().toLocaleDateString('sv-SE')
  const [invoiceDate, setInvoiceDate] = useState(todayLocal())
  type LineDraft = { key: string; stockItemId: string; qty: string; costRub: string; expiresDate: string }
  const emptyLine = (): LineDraft => ({
    key: String(Date.now()) + Math.random(),
    stockItemId: '',
    qty: '1',
    costRub: '0',
    expiresDate: '',
  })
  const [lines, setLines] = useState<LineDraft[]>([emptyLine()])
  const [createdItems, setCreatedItems] = useState<StockItem[]>([])
  const [createItem, setCreateItem] = useState<{ key: string; query: string; groupId?: number | null } | null>(null)

  const invoices = useApi<{ invoices: Invoice[]; summary: { openDebt: number } }>('/purchases/invoices')
  const suppliers = useApi<{ suppliers: Supplier[] }>('/suppliers')
  const filteredSuppliers = useMemo(() => {
    const q = supplierQuery.trim().toLowerCase().replace(/ё/g, 'е')
    const list = suppliers.data?.suppliers ?? []
    if (!q) return list
    const tokens = q.split(/\s+/).filter(Boolean)
    return list.filter((s) => {
      const hay = [s.name, s.inn, s.contact, s.phone, s.email, s.notes].filter(Boolean).join(' ').toLowerCase().replace(/ё/g, 'е')
      return tokens.every((t) => hay.includes(t))
    })
  }, [suppliers.data, supplierQuery])
  const debt = useApi<{ debts: Debt[] }>('/purchases/debt')
  const items = useApi<{ items: StockItem[] }>('/stock/items?active=1')
  const catalog = useApi<{ products: Array<{ id: number; name: string; sku: string | null; unit: string; groupId: number | null; groupName: string | null; stockItemId: number | null; stockItemActive?: boolean | null }> }>('/stock/catalog-products')
  const groups = useApi<{ groups: Array<{ id: number; uuid: string | null; name: string; parentId: number | null; parentUuid: string | null }> }>('/stock/groups')
  // D-19: точка прихода. Пусто — «общий склад».
  const stores = useApi<{ stores: StoreOption[] }>('/stock/stores')
  const [storeUuid, setStoreUuid] = useState('')
  const storeTouched = useRef(false)
  // D-19: единственная точка выбирается сама; выбор «Общий склад» пользователем не перебиваем.
  useEffect(() => {
    if (storeTouched.current || storeUuid) return
    const def = defaultStoreUuid(stores.data?.stores ?? [])
    if (def) setStoreUuid(def)
  }, [stores.data, storeUuid])
  const allItems = useMemo<StockItem[]>(() => {
    const map = new Map<number, StockItem>()
    for (const it of items.data?.items ?? []) map.set(it.id, it)
    for (const it of createdItems) if (!map.has(it.id)) map.set(it.id, it)
    return [...map.values()]
  }, [items.data, createdItems])
  const itemOptions = useMemo<PickerOption[]>(() => {
    const options: PickerOption[] = allItems.map((it) => ({
      id: it.id,
      label: `${it.name} (${it.packageQty && it.packageQty > 1 ? `${it.packageQty} ${it.unit} / упак.` : it.unit})`,
      unit: it.unit,
      groupId: it.groupId ?? null,
      groupName: it.groupName ?? null,
    }))
    const byId = new Map(options.map((o) => [o.id, o]))
    for (const p of catalog.data?.products ?? []) {
      if (p.stockItemId != null) {
        if (!byId.has(p.stockItemId)) {
          const opt: PickerOption = { id: p.stockItemId, label: `${p.name} (${p.unit})`, unit: p.unit, sku: p.sku, groupId: p.groupId, groupName: p.groupName, catalogProductId: p.id, inactive: p.stockItemActive === false }
          options.push(opt); byId.set(opt.id, opt)
        }
      } else if (!byId.has(-p.id)) {
        const opt: PickerOption = { id: -p.id, label: `${p.name} (${p.unit})`, unit: p.unit, sku: p.sku, groupId: p.groupId, groupName: p.groupName, catalogProductId: p.id, unlinked: true }
        options.push(opt); byId.set(opt.id, opt)
      }
    }
    return options
  }, [allItems, catalog.data])
  const selectedItem = (stockItemId: string) =>
    allItems.find((it) => String(it.id) === stockItemId)
  const packQty = (stockItemId: string) => {
    const item = selectedItem(stockItemId)
    return item?.packageQty && item.packageQty > 0 ? item.packageQty : 1
  }

  const reloadAll = () => { invoices.reload(); suppliers.reload(); debt.reload(); items.reload(); catalog.reload() }

  const selectLineItem = (rowKey: string, item: PickerOption) => {
    setLines((all) => all.map((x) => x.key === rowKey ? { ...x, stockItemId: String(item.id) } : x))
  }
  const ensureCatalogProduct = async (rowKey: string, productId: number) => {
    try {
      const r = await api<{ id: number; item: { id: number; name: string; unit: string } }>('/stock/items/from-product', { method: 'POST', body: { productId } })
      const item = r.item
      setCreatedItems((all) => all.some((x) => x.id === item.id) ? all : [...all, { id: item.id, name: item.name, unit: item.unit, packageQty: null, groupId: null }])
      setLines((all) => all.map((x) => x.key === rowKey ? { ...x, stockItemId: String(item.id) } : x))
      items.reload(); catalog.reload()
      toast.push(`Позиция «${item.name}» привязана к складу`)
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось создать складскую позицию', 'bad')
    }
  }
  const handleCreated = (item: PickerOption) => {
    if (!createItem) return
    const end = item.label.lastIndexOf(' (')
    const name = end > 0 ? item.label.slice(0, end) : item.label
    setCreatedItems((all) => all.some((x) => x.id === item.id) ? all : [...all, { id: item.id, name, unit: item.unit, packageQty: null, groupId: item.groupId ?? null }])
    selectLineItem(createItem.key, item)
    setCreateItem(null)
    items.reload()
    toast.push(`Позиция «${name}» создана и выбрана`)
  }

  const createInvoice = async () => {
    const parsed = lines
      .map((l) => ({
        stockItemId: Number(l.stockItemId),
        qty: (Number(l.qty) || 0) * packQty(l.stockItemId),
        unitCostKop: Math.round((Number(l.costRub) || 0) * 100) / packQty(l.stockItemId),
        expiresAt: l.expiresDate ? new Date(l.expiresDate + 'T12:00:00').getTime() : null,
      }))
      .filter((l) => l.stockItemId > 0 && l.qty > 0)
    if (!supplierId || !parsed.length || !invoiceDate) {
      toast.push('Укажите дату накладной, поставщика и хотя бы одну строку', 'bad')
      return
    }
    setBusy(true)
    try {
      const res = await api<{ id: number }>('/purchases/invoices', {
        method: 'POST',
        body: {
          supplierId: Number(supplierId),
          storeUuid: storeUuid || null,
          number: number || null,
          invoiceDate,
          lines: parsed,
        },
      })
      toast.push(`Накладная №${res.id} · ${parsed.length} поз. (черновик)`)
      setShowInvoice(false)
      setLines([emptyLine()])
      setCreatedItems([])
      setStoreUuid('')
      setInvoiceDate(todayLocal())
      invoices.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setBusy(false) }
  }

  const postInvoice = async (id: number) => {
    setBusy(true)
    try {
      await api(`/purchases/invoices/${id}/post`, { method: 'POST' })
      toast.push('Накладная проведена — остаток увеличен')
      reloadAll(); items.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setBusy(false) }
  }

  const payInvoice = async (inv: Invoice) => {
    const rest = inv.totalKop - inv.paidKop
    if (rest <= 0) return
    setBusy(true)
    try {
      await api('/purchases/payments', {
        method: 'POST',
        body: {
          supplierId: inv.supplierId,
          amountKop: rest,
          allocations: [{ invoiceId: inv.id, amountKop: rest }],
        },
      })
      toast.push('Оплата привязана к накладной')
      reloadAll()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally { setBusy(false) }
  }

  const openSupplier = (s?: Supplier) => {
    setSForm(s
      ? {
          id: s.id,
          name: s.name,
          inn: s.inn ?? '',
          contact: s.contact ?? '',
          bankDetails: '',
          paymentDelayDays: '0',
          active: !!s.active,
        }
      : emptySupplier())
  }

  const saveSupplier = async () => {
    if (!sForm || !sForm.name.trim()) return
    setBusy(true)
    try {
      const body = {
        name: sForm.name.trim(),
        inn: sForm.inn.trim() || null,
        contact: sForm.contact.trim() || null,
        bankDetails: sForm.bankDetails.trim() || null,
        paymentDelayDays: Number(sForm.paymentDelayDays) || 0,
        active: sForm.active,
      }
      if (sForm.id) await api(`/suppliers/${sForm.id}`, { method: 'PATCH', body })
      else await api('/suppliers', { method: 'POST', body })
      toast.push(sForm.id ? 'Поставщик сохранён' : 'Поставщик создан')
      setSForm(null)
      suppliers.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const deleteSupplier = async () => {
    if (!sDel) return
    setBusy(true)
    try {
      const res = await api<{ deleted?: boolean; deactivated?: boolean; reason?: string; reasonCode?: string }>(`/suppliers/${sDel.id}`, { method: 'DELETE' })
      toast.push(res.deactivated ? (res.reason ?? 'Поставщик выключен') : 'Поставщик удалён')
      setSDel(null)
      reloadAll()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(false)
    }
  }

  const tabs = useMemo(() => [
    { key: 'invoices' as const, label: 'Накладные', count: invoices.data?.invoices.length },
    { key: 'orders' as const, label: 'Заказы' },
    { key: 'returns' as const, label: 'Возвраты' },
    { key: 'suppliers' as const, label: 'Поставщики', count: suppliers.data?.suppliers.length },
    { key: 'debt' as const, label: 'Долги', count: debt.data?.debts.length },
    { key: 'bank' as const, label: 'Банк' },
    { key: 'recon' as const, label: 'Сверки' },
    { key: 'v2' as const, label: 'Закупки v2' },
  ], [invoices.data, suppliers.data, debt.data])

  const openDebt = invoices.data?.summary.openDebt ?? 0

  return (
    <section className="view is-active" data-view="purchases">
      <div className="page-head">
        <div>
          <h1>Закупки</h1>
          <p className="page-sub">Поставщики, накладные, оплаты с привязкой к документам</p>
        </div>
        <div className="head-actions">
          <HelpLink article="scenario-receipt" />
          <button type="button" className="btn btn-ghost" onClick={reloadAll}>Обновить</button>
          <button type="button" className="btn btn-ghost" onClick={() => openSupplier()}>Поставщик</button>
          <button type="button" className="btn btn-primary" onClick={() => setShowInvoice((v) => !v)}>Накладная</button>
        </div>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-[12px] font-medium font-medium text-ink-tertiary">Накладных</div>
          <div className="mt-1 font-mono text-2xl font-bold">{invoices.data?.invoices.length ?? '—'}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-[12px] font-medium font-medium text-ink-tertiary">
            <Truck size={12} /> С долгом
          </div>
          <div className={cx('mt-1 font-mono text-2xl font-bold', openDebt ? 'text-warn' : '')}>{openDebt}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[12px] font-medium font-medium text-ink-tertiary">Поставщиков</div>
          <div className="mt-1 font-mono text-2xl font-bold">{suppliers.data?.suppliers.filter((s) => s.active).length ?? '—'}</div>
        </Card>
      </div>

      {sForm && (
        <Card className="mb-4">
          <div className="mb-3 text-[14px] font-semibold">{sForm.id ? 'Поставщик' : 'Новый поставщик'}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Название">
              <Input value={sForm.name} onChange={(e) => setSForm({ ...sForm, name: e.target.value })} placeholder="ООО Поставщик" />
            </Field>
            <Field label="ИНН">
              <Input value={sForm.inn} onChange={(e) => setSForm({ ...sForm, inn: e.target.value })} placeholder="опционально" />
            </Field>
            <Field label="Контакт">
              <Input value={sForm.contact} onChange={(e) => setSForm({ ...sForm, contact: e.target.value })} placeholder="Имя, телефон" />
            </Field>
            <Field label="Реквизиты для акта">
              <Input value={sForm.bankDetails} onChange={(e) => setSForm({ ...sForm, bankDetails: e.target.value })} placeholder="р/с, банк" />
            </Field>
            <Field label="Отсрочка, дней">
              <Input type="number" min={0} value={sForm.paymentDelayDays} onChange={(e) => setSForm({ ...sForm, paymentDelayDays: e.target.value })} />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button loading={busy} onClick={saveSupplier} disabled={!sForm.name.trim()}>Сохранить</Button>
            <Button variant="ghost" onClick={() => setSForm(null)}>Отмена</Button>
          </div>
        </Card>
      )}

      <ConfirmDialog
        open={!!sDel}
        danger
        busy={busy}
        title="Удалить поставщика?"
        confirmLabel="Удалить"
        onCancel={() => setSDel(null)}
        onConfirm={deleteSupplier}
      >
        {sDel && `«${sDel.name}» будет удалён. Если по нему есть документы — запись не удалится, а перейдёт в статус «выключен»: история и долги сохранятся.`}
      </ConfirmDialog>

      {showInvoice && (
        <Card className="mb-4">
          <div className="mb-3 text-[14px] font-semibold">Новая накладная (черновик, несколько строк)</div>
          {!suppliers.data?.suppliers.length && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-warn">
              <span>Сначала создайте поставщика — без него накладную не создать.</span>
              <Button size="sm" variant="secondary" onClick={() => openSupplier()}>Создать поставщика</Button>
            </div>
          )}
          {!items.data?.items.length && (
            <p className="mb-2 text-sm text-warn">Позиций на складе пока нет — их можно создать прямо в строке накладной.</p>
          )}
          <div className="mb-3 grid gap-3 sm:grid-cols-2">
            <Field label="Поставщик">
              <Input value={supplierQuery} onChange={(e) => setSupplierQuery(e.target.value)} placeholder="Поиск поставщика: название, ИНН, контакт" aria-label="Поиск поставщика" className="mb-1" />
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">—</option>
                {filteredSuppliers.filter((s) => s.active).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Дата накладной *">
              <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} required />
            </Field>
            <Field label="Номер">
              <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="опционально" />
            </Field>
            <StorePicker
              stores={stores.data?.stores ?? []}
              value={storeUuid}
              onChange={(v) => { storeTouched.current = true; setStoreUuid(v) }}
              label="Точка прихода"
            />
          </div>
          <div className="mb-2 text-[12px] font-medium text-ink-secondary">Строки · единица склада и «Годен до» на каждой</div>
          <div className="space-y-3">
            {lines.map((line, idx) => (
              <div key={line.key} className="grid gap-2 rounded-xl border border-line bg-surface-2/50 p-3 sm:grid-cols-5">
                <Field label={idx === 0 ? 'Позиция' : '\u00a0'}>
                  <ProductPicker
                    value={line.stockItemId}
                    options={itemOptions}
                    onChange={(id) => setLines((all) => all.map((x) => x.key === line.key ? { ...x, stockItemId: id } : x))}
                    onCreate={(query, groupId) => setCreateItem({ key: line.key, query, groupId })}
                    onCreateFromCatalog={(productId) => void ensureCatalogProduct(line.key, productId)}
                    groups={groups.data?.groups ?? []}
                  />
                </Field>
                <Field
                  label={
                    idx === 0
                      ? `Кол-во упаковок${selectedItem(line.stockItemId) ? ` (${packQty(line.stockItemId)} ${selectedItem(line.stockItemId)?.unit})` : ''}`
                      : '\u00a0'
                  }
                >
                  <Input
                    type="number" min={0} step="any" value={line.qty}
                    onChange={(e) => setLines((all) => all.map((x) => x.key === line.key ? { ...x, qty: e.target.value } : x))}
                  />
                </Field>
                <Field label={idx === 0 ? 'Цена упаковки, ₽' : '\u00a0'}>
                  <Input
                    type="number" min={0} step="any" value={line.costRub}
                    onChange={(e) => setLines((all) => all.map((x) => x.key === line.key ? { ...x, costRub: e.target.value } : x))}
                  />
                </Field>
                <Field label={idx === 0 ? 'Годен до' : '\u00a0'}>
                  <Input
                    type="date" value={line.expiresDate}
                    onChange={(e) => setLines((all) => all.map((x) => x.key === line.key ? { ...x, expiresDate: e.target.value } : x))}
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    size="sm" variant="ghost"
                    disabled={lines.length <= 1}
                    onClick={() => setLines((all) => all.filter((x) => x.key !== line.key))}
                  >
                    Удалить
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="mt-2 text-[13px] font-semibold text-ink-secondary hover:text-ink"
            onClick={() => setLines((all) => [...all, emptyLine()])}
          >
            + Ещё строка
          </button>
          <div className="mt-3 flex gap-2">
            <Button loading={busy} onClick={createInvoice} disabled={!supplierId}>Создать черновик</Button>
            <Button variant="ghost" onClick={() => setShowInvoice(false)}>Отмена</Button>
          </div>
        </Card>
      )}

      <Tabs items={tabs} value={tab} onChange={setTab} />

      <StockItemModal
        open={!!createItem}
        initialName={createItem?.query ?? ''}
        defaultSupplierId={Number(supplierId) || null}
        groups={groups.data?.groups ?? []}
        initialGroupId={createItem?.groupId ?? null}
        onClose={() => setCreateItem(null)}
        onCreated={handleCreated}
        onGroupCreated={() => groups.reload()}
        onExisting={(item) => {
          if (!createItem) return
          selectLineItem(createItem.key, item)
          setCreateItem(null)
          toast.push('Выбрана существующая позиция')
        }}
      />

      {tab === 'invoices' && (
        <Card pad={false}>
          {invoices.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {invoices.error && <div className="p-4"><ErrorBox message={invoices.error} /></div>}
          {invoices.data && !invoices.data.invoices.length && (
            <EmptyState
              title="Накладных пока нет"
              text="Черновик не двигает остаток. После «Провести» создаётся партия и приход на склад; появляется долг поставщику."
              action={<Button size="sm" onClick={() => setShowInvoice(true)}>Новая накладная</Button>}
            />
          )}
          {!!invoices.data?.invoices.length && (
            <DataTable
              rows={invoices.data.invoices}
              rowKey={(inv) => inv.id}
              onRowClick={(inv) => openInvoice(inv.id)}
              columns={[
                { key: 'num', header: '№', primary: true, render: (inv) => <span className="num">{inv.number || inv.id}</span> },
                { key: 'supplier', header: 'Поставщик', render: (inv) => <span className="font-medium">{inv.supplierName}</span> },
                { key: 'date', header: 'Дата', hideOnPhone: true, render: (inv) => inv.invoiceDate || '—' },
                { key: 'status', header: 'Статус', render: (inv) => statusBadge(inv.status) },
                { key: 'total', header: 'Сумма', align: 'right', render: (inv) => money(inv.totalKop) },
                { key: 'paid', header: 'Оплачено', align: 'right', hideOnPhone: true, render: (inv) => money(inv.paidKop) },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: (inv) => (
                    <>
                      {inv.status === 'draft' && (
                        <Button size="sm" variant="secondary" loading={busy} onClick={(e) => { e.stopPropagation(); void postInvoice(inv.id) }}>
                          Провести
                        </Button>
                      )}
                      {inv.status === 'posted' && inv.paidKop < inv.totalKop && (
                        <Button size="sm" variant="secondary" loading={busy} onClick={(e) => { e.stopPropagation(); void payInvoice(inv) }}>
                          Оплатить долг
                        </Button>
                      )}
                    </>
                  ),
                },
              ]}
            />
          )}
        </Card>
      )}

      <InvoiceEditor invoiceId={selectedInvoiceId} onClose={closeInvoice} onChanged={() => { reloadAll(); items.reload() }} />

      {tab === 'suppliers' && (
        <Card pad={false}>
          <div className="border-b border-line p-4">
            <Input value={supplierQuery} onChange={(e) => setSupplierQuery(e.target.value)} placeholder="Поиск поставщика: название, ИНН, контакт, телефон, email, заметка" aria-label="Поиск поставщика" />
          </div>
          {suppliers.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {suppliers.error && <div className="p-4"><ErrorBox message={suppliers.error} /></div>}
          {suppliers.data && !suppliers.data.suppliers.length && (
            <div className="p-6 text-center">
              <EmptyState
                title="Нет поставщиков"
                text="Справочник, не свободный текст. Создайте контрагента перед накладной."
                action={<Button onClick={() => openSupplier()}>Создать поставщика</Button>}
              />
            </div>
          )}
          {!!suppliers.data?.suppliers.length && !filteredSuppliers.length && (
            <div className="p-4"><EmptyState title="Поставщики не найдены" text="Измените поисковый запрос." /></div>
          )}
          {!!filteredSuppliers.length && (
            <ul className="divide-y divide-line">
              {filteredSuppliers.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="font-medium">{s.name}</div>
                    <div className="text-[12px] text-ink-secondary">{s.contact || s.inn || '—'}</div>
                    {!s.active && <div className="text-[12px] text-ink-tertiary">{deactivatedHint()}</div>}
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={entityStatusLabel(s.active).tone}>{entityStatusLabel(s.active).label}</Badge>
                    <Button size="sm" variant="secondary" aria-label={`Изменить поставщика ${s.name}`} onClick={() => openSupplier(s)}>
                      Изменить
                    </Button>
                    <Button size="sm" variant="ghost" aria-label={`Удалить поставщика ${s.name}`} onClick={() => setSDel(s)}>
                      Удалить
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {tab === 'orders' && (
        <OrdersTab
          suppliers={suppliers.data?.suppliers ?? []}
          items={items.data?.items ?? []}
          onInvoiceCreated={() => { invoices.reload(); debt.reload() }}
        />
      )}
      {tab === 'v2' && <Stage2Tab suppliers={suppliers.data?.suppliers ?? []} items={items.data?.items ?? []} stores={stores.data?.stores ?? []} />}
      {tab === 'returns' && <ReturnsTab suppliers={suppliers.data?.suppliers ?? []} items={items.data?.items ?? []} />}
      {tab === 'bank' && <BankTab onPaid={reloadAll} />}
      {tab === 'recon' && <ReconTab suppliers={suppliers.data?.suppliers ?? []} />}

      {tab === 'debt' && (
        <Card pad={false}>
          {!!debt.data?.debts.length && (
            <div className="flex justify-end border-b border-line px-4 py-2">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  downloadCsv(
                    csvName('debt'),
                    ['Поставщик', 'Долг, ₽', 'Открытых накладных'],
                    (debt.data?.debts ?? []).map((d) => [d.supplierName, (d.debtKop / 100).toFixed(2).replace('.', ','), d.openInvoices]),
                  )
                }
              >
                CSV
              </button>
            </div>
          )}
          {debt.loading && <div className="p-4"><Skeleton className="h-24" /></div>}
          {debt.error && <div className="p-4"><ErrorBox message={debt.error} /></div>}
          {debt.data && !debt.data.debts.length && (
            <EmptyState title="Долгов нет" text="Формула: сумма проведённых накладных − оплаты с привязкой к накладным." />
          )}
          {!!debt.data?.debts.length && (
            <ul className="divide-y divide-line">
              {debt.data.debts.map((d) => (
                <li key={d.supplierId} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="font-medium">{d.supplierName}</div>
                    <div className="text-[12px] text-ink-secondary">открытых накладных: {d.openInvoices}</div>
                  </div>
                  <div className="font-mono text-[15px] font-semibold text-warn">{money(d.debtKop)}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </section>
  )
}
