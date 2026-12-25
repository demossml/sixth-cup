import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, X } from 'lucide-react'
import { api } from '../../api/client'
import { useApi } from '../../api/useApi'
import { Badge, ConfirmDialog, EmptyState, ErrorBox, Skeleton, useToast } from '../../ui/kit'
import InvoiceHeader from './InvoiceHeader'
import InvoiceLinesTable from './InvoiceLinesTable'
import InvoiceFooter from './InvoiceFooter'
import StockItemModal from './StockItemModal'
import {
  linesDirtySignature, linesToRows, localDate, rowsDirtySignature, rowsQty, rowsTotalKop,
  validateRowFields, validateRows, type InvoiceDetail, type InvoiceLine, type PickerOption, type RowDraft, type StockItemOption, type StoreOption,
} from './invoiceModel'

const statusBadge = (s: string) => s === 'posted' ? <Badge tone="ok">проведена</Badge> : s === 'draft' ? <Badge tone="neutral">черновик</Badge> : s === 'cancelled' ? <Badge tone="bad">отменена</Badge> : <Badge tone="neutral">{s}</Badge>

export default function InvoiceEditor({
  invoiceId, onClose, onChanged,
}: { invoiceId: number | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const detail = useApi<{ invoice: InvoiceDetail; lines: InvoiceLine[] }>(invoiceId ? `/purchases/invoices/${invoiceId}` : null)
  const items = useApi<{ items: StockItemOption[] }>(invoiceId ? '/stock/items?active=1' : null)
  const catalog = useApi<{ products: Array<{ id: number; name: string; sku: string | null; unit: string; groupId: number | null; groupName: string | null; stockItemId: number | null; stockItemActive?: boolean | null }> }>(invoiceId ? '/stock/catalog-products' : null)
  const stores = useApi<{ stores: StoreOption[] }>(invoiceId ? '/stock/stores' : null)
  const groups = useApi<{ groups: Array<{ id: number; uuid: string | null; name: string; parentId: number | null; parentUuid: string | null }> }>(invoiceId ? '/stock/groups' : null)
  const [dateValue, setDateValue] = useState('')
  const [number, setNumber] = useState('')
  const [storeUuid, setStoreUuid] = useState('')
  const [notes, setNotes] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [rows, setRows] = useState<RowDraft[]>([])
  const [showErrors, setShowErrors] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [touched, setTouched] = useState<Set<string>>(() => new Set())
  const [createdItems, setCreatedItems] = useState<PickerOption[]>([])
  const [createItem, setCreateItem] = useState<{ key: string; query: string; groupId?: number | null } | null>(null)
  const modalOpenRef = useRef(false)
  modalOpenRef.current = !!createItem
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef<() => void>(() => {})
  const prevFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!invoiceId) return
    detail.reload(); items.reload(); stores.reload(); groups.reload(); catalog.reload()
    setBusy(''); setShowErrors(false); setConfirmClose(false); setFocusKey(null); setTouched(new Set())
  }, [invoiceId])

  useEffect(() => {
    const inv = detail.data?.invoice
    if (!inv) return
    setDateValue(inv.invoiceDate || localDate(inv.createdAt))
    setNumber(inv.number || '')
    setStoreUuid(inv.storeUuid || '')
    setNotes(inv.notes || '')
    setDueDate(localDate(inv.dueAt))
    setRows(linesToRows(detail.data?.lines ?? []))
  }, [detail.data])

  const inv = detail.data?.invoice
  const lines = detail.data?.lines ?? []
  const editable = Boolean(inv && inv.status === 'draft' && (inv.canEditDraft ?? Number(inv.acceptancesCount ?? 0) === 0))
  const debt = inv ? Math.max(0, inv.debtKop ?? inv.totalKop - inv.paidKop) : 0
  const errors = useMemo(() => validateRows(rows), [rows])
  const fieldErrors = useMemo(() => validateRowFields(rows), [rows])
  const visibleFieldErrors = useMemo(() => {
    if (showErrors) return fieldErrors
    return Object.fromEntries(Object.entries(fieldErrors).filter(([k]) => touched.has(k)))
  }, [fieldErrors, showErrors, touched])
  const dateError = !dateValue ? 'Укажите дату накладной' : ''
  const dirty = Boolean(editable && inv && (
    dateValue !== (inv.invoiceDate || localDate(inv.createdAt)) ||
    number !== (inv.number || '') ||
    storeUuid !== (inv.storeUuid || '') ||
    notes !== (inv.notes || '') ||
    dueDate !== localDate(inv.dueAt) ||
    rowsDirtySignature(rows) !== linesDirtySignature(lines)
  ))
  const totalPreview = rowsTotalKop(rows)
  const qty = rowsQty(rows)
  const hasRowErrors = Object.keys(fieldErrors).length > 0
  const canPost = rows.length > 0 && !dateError && !hasRowErrors
  const postDisabledReason = dirty ? 'Сначала сохраните черновик' : !rows.length ? 'Добавьте хотя бы одну строку' : dateError || (hasRowErrors ? 'Исправьте ошибки в строках' : undefined)

  const itemOptions: PickerOption[] = useMemo(() => {
    const map = new Map<number, PickerOption>()
    for (const it of items.data?.items ?? []) map.set(it.id, { id: it.id, label: `${it.name} (${it.unit})`, unit: it.unit, sku: it.sku ?? null, groupId: it.groupId ?? null, groupName: it.groupName ?? null })
    for (const l of lines) if (!map.has(l.stockItemId)) map.set(l.stockItemId, { id: l.stockItemId, label: `${l.itemName} (${l.unit})`, unit: l.unit, inactive: true })
    for (const it of createdItems) if (!map.has(it.id)) map.set(it.id, it)
    for (const p of catalog.data?.products ?? []) {
      if (p.stockItemId != null) {
        if (!map.has(p.stockItemId)) map.set(p.stockItemId, { id: p.stockItemId, label: `${p.name} (${p.unit})`, unit: p.unit, sku: p.sku, groupId: p.groupId, groupName: p.groupName, catalogProductId: p.id, inactive: p.stockItemActive === false })
      } else if (!map.has(-p.id)) {
        map.set(-p.id, { id: -p.id, label: `${p.name} (${p.unit})`, unit: p.unit, sku: p.sku, groupId: p.groupId, groupName: p.groupName, catalogProductId: p.id, unlinked: true })
      }
    }
    return [...map.values()]
  }, [items.data, lines, createdItems, catalog.data])

  const lockedReason = !inv ? undefined
    : inv.status !== 'draft' ? `Накладная ${inv.status === 'posted' ? 'проведена' : 'отменена'} — редактирование недоступно.`
      : Number(inv.acceptancesCount ?? 0) > 0 ? 'По накладной уже есть частичная приёмка — дата и состав заблокированы.'
        : undefined

  const requestClose = () => {
    if (editable && dirty) setConfirmClose(true)
    else onClose()
  }
  closeRef.current = requestClose

  useEffect(() => {
    if (!invoiceId) return
    prevFocus.current = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (modalOpenRef.current) return
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); return }
      if (e.key !== 'Tab' || !ref.current) return
      const list = [...ref.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
      if (!list.length) { e.preventDefault(); return }
      const first = list[0], last = list[list.length - 1]
      const cur = document.activeElement
      if (e.shiftKey && (cur === first || cur === ref.current)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    ref.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      prevFocus.current?.focus?.()
    }
  }, [invoiceId])

  const updateRow = (key: string, patch: Partial<RowDraft>) => {
    setRows((all) => all.map((r) => r.key === key ? { ...r, ...patch } : r))
    setTouched((prev) => new Set(prev).add(key))
    setFocusKey(null)
  }
  const removeRow = (key: string) => {
    setRows((all) => all.filter((r) => r.key !== key))
    setTouched((prev) => { const n = new Set(prev); n.delete(key); return n })
  }
  const addRow = () => {
    const r: RowDraft = { key: `n-${Date.now()}-${Math.random().toString(36).slice(2)}`, stockItemId: '', qty: '1', costRub: '0', expiresDate: '', lotCode: '' }
    setRows((all) => [...all, r])
    setTouched((prev) => new Set(prev).add(r.key))
    setFocusKey(r.key)
    setShowErrors(false)
  }
  const ensureCatalogProduct = async (rowKey: string, productId: number) => {
    try {
      const r = await api<{ id: number; item: { id: number; name: string; unit: string } }>('/stock/items/from-product', { method: 'POST', body: { productId } })
      const item = r.item
      const opt: PickerOption = { id: item.id, label: `${item.name} (${item.unit})`, unit: item.unit, catalogProductId: productId }
      setCreatedItems((all) => all.some((x) => x.id === opt.id) ? all : [...all, opt])
      updateRow(rowKey, { stockItemId: String(opt.id), lineId: undefined })
      items.reload(); catalog.reload()
      toast.push(`Позиция «${item.name}» привязана к складу`)
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось создать складскую позицию', 'bad')
    }
  }

  const selectCreatedItem = (rowKey: string, item: PickerOption) => {
    setRows((all) => all.map((r) => r.key === rowKey ? { ...r, stockItemId: String(item.id), lineId: undefined } : r))
    setTouched((prev) => new Set(prev).add(rowKey))
    setCreateItem(null)
    setFocusKey(null)
    items.reload()
  }
  const handleCreated = (item: PickerOption) => {
    if (!createItem) return
    setCreatedItems((all) => all.some((x) => x.id === item.id) ? all : [...all, item])
    selectCreatedItem(createItem.key, item)
    toast.push(`Позиция «${item.label}» создана и выбрана`)
  }

  const saveDraft = async () => {
    if (!inv) return
    setShowErrors(true)
    if (dateError || hasRowErrors) {
      toast.push(dateError || 'Исправьте ошибки в строках накладной', 'bad')
      return
    }
    setBusy('save')
    try {
      await api(`/purchases/invoices/${inv.id}/draft`, {
        method: 'PUT',
        body: {
          invoiceDate: dateValue,
          number: number || null,
          storeUuid: storeUuid || null,
          notes: notes || null,
          dueAt: dueDate ? new Date(dueDate + 'T12:00:00').getTime() : null,
          expectedUpdatedAt: inv.updatedAt,
          lines: rows.map((r) => ({
            lineId: r.lineId,
            stockItemId: Number(r.stockItemId),
            qty: Number(String(r.qty).replace(',', '.')),
            unitCostKop: Math.round((Number(String(r.costRub).replace(',', '.')) || 0) * 100),
            expiresAt: r.expiresDate ? new Date(r.expiresDate + 'T12:00:00').getTime() : null,
            lotCode: r.lotCode.trim() || null,
          })),
        },
      })
      toast.push('Черновик сохранён')
      setShowErrors(false)
      detail.reload(); onChanged()
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Ошибка сохранения'
      toast.push(msg.includes('stale') ? 'Документ изменён другим сеансом — обновите данные' : msg, 'bad')
    } finally { setBusy('') }
  }

  const post = async () => {
    if (!inv || dirty || !canPost) return
    setBusy('post')
    try {
      await api(`/purchases/invoices/${inv.id}/post`, { method: 'POST' })
      toast.push('Накладная проведена — остаток увеличен')
      detail.reload(); onChanged()
    } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка проведения', 'bad') }
    finally { setBusy('') }
  }

  const pay = async () => {
    if (!inv || debt <= 0) return
    setBusy('pay')
    try {
      await api('/purchases/payments', { method: 'POST', body: { supplierId: inv.supplierId, amountKop: debt, allocations: [{ invoiceId: inv.id, amountKop: debt }] } })
      toast.push('Оплата привязана к накладной')
      detail.reload(); onChanged()
    } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка оплаты', 'bad') }
    finally { setBusy('') }
  }

  if (!invoiceId) return null
  const title = inv ? `Накладная ${inv.number || `#${inv.id}`}` : 'Накладная'
  return createPortal(
    <>
      <div className="inv-editor-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }} aria-hidden="true" />
      <div ref={ref} className="inv-editor" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="inv-topbar">
          <div className="inv-topbar__left">
            <button type="button" className="inv-back-btn" onClick={requestClose} aria-label="Назад к закупкам"><ArrowLeft size={18} /></button>
            <div className="inv-topbar__title">
              <div className="inv-breadcrumb">Закупки / Накладная</div>
              <h2>{title}</h2>
              {inv && <div className="inv-topbar__meta">{inv.supplierName} · {inv.storeName || inv.storeUuid || 'Общий склад'}</div>}
            </div>
          </div>
          <div className="inv-topbar__right">
            {inv && statusBadge(inv.status)}
            {dirty && <Badge tone="warn">Не сохранено</Badge>}
            <button type="button" className="inv-icon-btn" onClick={requestClose} aria-label="Закрыть накладную"><X size={20} /></button>
          </div>
        </header>
        <div className="inv-body">
          {detail.loading && !detail.data && <div className="inv-loading"><Skeleton className="h-24" /><Skeleton className="h-48" /><Skeleton className="h-32" /></div>}
          {detail.error && !detail.data && <ErrorBox message={detail.error} onRetry={detail.reload} />}
          {detail.data && inv && (
            <div className="inv-content">
              <InvoiceHeader
                inv={inv}
                editable={editable}
                dateValue={dateValue}
                number={number}
                storeUuid={storeUuid}
                dueDate={dueDate}
                notes={notes}
                stores={stores.data?.stores ?? []}
                dateError={dateError}
                lockedReason={lockedReason}
                onDate={setDateValue}
                onNumber={setNumber}
                onStore={setStoreUuid}
                onDue={setDueDate}
                onNotes={setNotes}
              />
              {(!editable && rows.length === 0)
                ? <EmptyState title="В накладной нет позиций" text="Состав накладной пуст." />
                : (
                  <InvoiceLinesTable
                    rows={rows}
                    options={itemOptions}
                    groups={groups.data?.groups ?? []}
                    editable={editable}
                    errors={visibleFieldErrors}
                    dirty={dirty}
                    focusKey={focusKey}
                    onChange={updateRow}
                    onRemove={removeRow}
                    onAdd={addRow}
                    onCreate={(key, query, groupId) => setCreateItem({ key, query, groupId })}
                    onCreateFromCatalog={ensureCatalogProduct}
                  />
                )}
            </div>
          )}
        </div>
        {detail.data && inv && (
          <InvoiceFooter
            editable={editable}
            status={inv.status}
            rowsCount={rows.length}
            qty={qty}
            totalKop={editable ? totalPreview : inv.totalKop}
            paidKop={inv.paidKop}
            debtKop={debt}
            busy={busy}
            dirty={dirty}
            canPost={canPost}
            postDisabledReason={postDisabledReason}
            onSave={() => void saveDraft()}
            onPost={() => void post()}
            onPay={() => void pay()}
          />
        )}
      </div>
      <StockItemModal
        open={!!createItem}
        initialName={createItem?.query ?? ''}
        defaultSupplierId={inv?.supplierId ?? null}
        groups={groups.data?.groups ?? []}
        initialGroupId={createItem?.groupId ?? null}
        onClose={() => setCreateItem(null)}
        onCreated={handleCreated}
        onGroupCreated={() => groups.reload()}
        onExisting={(item) => { if (createItem) selectCreatedItem(createItem.key, item); toast.push('Выбрана существующая позиция') }}
      />
      <ConfirmDialog
        open={confirmClose}
        title="Закрыть накладную без сохранения?"
        confirmLabel="Закрыть без сохранения"
        danger
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => { setConfirmClose(false); onClose() }}
      >В накладной есть несохранённые изменения. Они будут потеряны.</ConfirmDialog>
    </>,
    document.body,
  )
}
