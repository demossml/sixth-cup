import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useApi } from '../../api/useApi'
import { Badge, Button, DataTable, Drawer, EmptyState, ErrorBox, Field, Input, Select, Skeleton, useToast } from '../../ui/kit'
import { fmtDateTime, fmtNum } from '../../lib/format'

type InvoiceDetail = {
  id: number; supplierId: number; supplierName: string; storeUuid: string | null; storeName?: string | null
  number: string | null; invoiceDate?: string | null; status: string; totalKop: number; paidKop: number; debtKop?: number
  dueAt: number | null; postedAt: number | null; notes: string | null; acceptancesCount?: number; canEditDraft?: boolean
  createdAt: number; updatedAt: number; linesCount?: number; totalQty?: number
}
type InvoiceLine = {
  id: number; stockItemId: number; itemName: string; unit: string
  qty: number; unitCostKop: number; lineTotalKop?: number
  expiresAt: number | null; lotCode: string | null; batchId: number | null
}
type StockItemOption = { id: number; name: string; unit: string; packageQty?: number | null }
type StoreOption = { uuid: string; name: string }
type RowDraft = { key: string; lineId?: number; stockItemId: string; qty: string; costRub: string; expiresDate: string; lotCode: string }

const money = (kop: number) => new Intl.NumberFormat('ru-RU').format(Math.round((Number(kop) || 0) / 100)) + ' ₽'
const date = (ms: number | null | undefined) => ms == null ? '—' : fmtDateTime(ms)
const statusBadge = (s: string) => s === 'posted' ? <Badge tone="ok">проведена</Badge> : s === 'draft' ? <Badge tone="neutral">черновик</Badge> : s === 'cancelled' ? <Badge tone="bad">отменена</Badge> : <Badge tone="neutral">{s}</Badge>
const localDate = (ms: number | null | undefined) => ms == null ? '' : new Date(ms).toLocaleDateString('sv-SE')
const emptyRow = (): RowDraft => ({ key: String(Date.now()) + Math.random(), stockItemId: '', qty: '1', costRub: '0', expiresDate: '', lotCode: '' })

export default function InvoiceDetailDrawer({
  invoiceId, onClose, onChanged,
}: { invoiceId: number | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const detail = useApi<{ invoice: InvoiceDetail; lines: InvoiceLine[] }>(invoiceId ? `/purchases/invoices/${invoiceId}` : null)
  const items = useApi<{ items: StockItemOption[] }>(invoiceId ? '/stock/items?active=1' : null)
  const stores = useApi<{ stores: StoreOption[] }>(invoiceId ? '/stock/stores' : null)
  const [dateValue, setDateValue] = useState('')
  const [number, setNumber] = useState('')
  const [storeUuid, setStoreUuid] = useState('')
  const [notes, setNotes] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [rows, setRows] = useState<RowDraft[]>([])
  useEffect(() => { if (!invoiceId) return; detail.reload(); items.reload(); stores.reload() }, [invoiceId])
  useEffect(() => {
    const inv = detail.data?.invoice
    if (!inv) return
    setDateValue(inv.invoiceDate || localDate(inv.createdAt))
    setNumber(inv.number || '')
    setStoreUuid(inv.storeUuid || '')
    setNotes(inv.notes || '')
    setDueDate(localDate(inv.dueAt))
    setRows((detail.data?.lines ?? []).map((l) => ({
      key: `l-${l.id}`, lineId: l.id, stockItemId: String(l.stockItemId), qty: String(l.qty), costRub: String(Number(l.unitCostKop || 0) / 100),
      expiresDate: localDate(l.expiresAt), lotCode: l.lotCode || '',
    })))
  }, [detail.data])
  const inv = detail.data?.invoice
  const lines = detail.data?.lines ?? []
  const debt = inv ? Math.max(0, (inv.debtKop ?? inv.totalKop - inv.paidKop)) : 0
  const editable = Boolean(inv && inv.status === 'draft' && (inv.canEditDraft ?? Number(inv.acceptancesCount ?? 0) === 0))
  const totalPreview = rows.reduce((s, r) => s + Math.round((Number(r.qty) || 0) * Math.round((Number(r.costRub) || 0) * 100)), 0)
  const itemOptions = (() => {
    const map = new Map<number, string>()
    for (const it of items.data?.items ?? []) map.set(it.id, `${it.name} (${it.unit})`)
    for (const l of lines) if (!map.has(l.stockItemId)) map.set(l.stockItemId, `${l.itemName} (${l.unit}) — неактивен`)
    return [...map.entries()]
  })()
  const dirty = Boolean(editable && inv && (
    dateValue !== (inv.invoiceDate || localDate(inv.createdAt)) ||
    number !== (inv.number || '') ||
    storeUuid !== (inv.storeUuid || '') ||
    notes !== (inv.notes || '') ||
    dueDate !== localDate(inv.dueAt) ||
    JSON.stringify(rows.map((r) => [r.lineId ?? null, r.stockItemId, r.qty, r.costRub, r.expiresDate, r.lotCode])) !== JSON.stringify(lines.map((l) => [l.id, String(l.stockItemId), String(l.qty), String(Number(l.unitCostKop || 0) / 100), localDate(l.expiresAt), l.lotCode || '']))
  ))

  const saveDraft = async () => {
    if (!inv) return
    if (!dateValue) { toast.push('Укажите дату накладной', 'bad'); return }
    const invalid = rows.find((r) => (Number(r.stockItemId) > 0 || Number(r.qty) > 0) && (!(Number(r.stockItemId) > 0) || !(Number(r.qty) > 0)))
    if (invalid) { toast.push('Заполните товар и количество во всех строках или удалите пустую строку', 'bad'); return }
    const payloadLines = rows.filter((r) => Number(r.stockItemId) > 0 && Number(r.qty) > 0)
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
          lines: payloadLines.map((r) => ({
            lineId: r.lineId,
            stockItemId: Number(r.stockItemId),
            qty: Number(r.qty),
            unitCostKop: Math.round((Number(r.costRub) || 0) * 100),
            expiresAt: r.expiresDate ? new Date(r.expiresDate + 'T12:00:00').getTime() : null,
            lotCode: r.lotCode.trim() || null,
          })),
        },
      })
      toast.push('Черновик сохранён')
      detail.reload(); onChanged()
    } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка сохранения', 'bad') }
    finally { setBusy('') }
  }
  const post = async () => {
    if (!inv) return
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

  return (
    <Drawer open={invoiceId != null} onClose={onClose} title={inv ? `Накладная ${inv.number || `#${inv.id}`}` : 'Накладная'} wide>
      {detail.loading && !detail.data && <div style={{ display: 'grid', gap: 10 }}><Skeleton className="h-24" /><Skeleton className="h-40" /></div>}
      {detail.error && <ErrorBox message={detail.error} onRetry={detail.reload} />}
      {detail.data && inv && (
        <div style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'grid', gap: 4 }}>
              <div style={{ fontWeight: 700 }}>{inv.supplierName}</div>
              <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>{inv.storeName || inv.storeUuid || 'Общий склад'} · дата {inv.invoiceDate || '—'} · создана {date(inv.createdAt)}</div>
            </div>
            {statusBadge(inv.status)}
          </div>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Сумма</div><b>{money(editable ? totalPreview : inv.totalKop)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Оплачено</div><b>{money(inv.paidKop)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Долг</div><b style={{ color: debt > 0 ? 'var(--an2-warn)' : undefined }}>{money(debt)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Позиций / количество</div><b>{editable ? rows.length : (inv.linesCount ?? lines.length)} / {editable ? fmtNum(rows.reduce((s, r) => s + Number(r.qty || 0), 0)) : fmtNum(inv.totalQty ?? lines.reduce((s, l) => s + Number(l.qty || 0), 0))}</b></div>
          </div>
          {!editable && inv.status === 'draft' && Number(inv.acceptancesCount ?? 0) > 0 && (
            <div className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">По накладной уже есть частичная приёмка — дата и состав заблокированы.</div>
          )}
          {!editable && inv.status !== 'draft' && (
            <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Накладная {inv.status === 'posted' ? 'проведена' : 'отменена'} — редактирование недоступно.</div>
          )}
          {editable && (
            <div className="rounded-2xl border border-line p-3 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Дата накладной *"><Input type="date" value={dateValue} onChange={(e) => setDateValue(e.target.value)} required /></Field>
                <Field label="Номер"><Input value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
                <Field label="Точка прихода"><Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}><option value="">Общий склад</option>{(stores.data?.stores ?? []).map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
                <Field label="Срок оплаты"><Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
                <Field label="Заметка"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
              </div>
              <div className="text-[12px] font-medium text-ink-secondary">Состав черновика</div>
              <div className="space-y-2">
                {rows.map((r) => (
                  <div key={r.key} className="grid gap-2 rounded-xl border border-line p-2 sm:grid-cols-6">
                    <Field label="Товар"><Select value={r.stockItemId} onChange={(e) => setRows((all) => all.map((x) => x.key === r.key ? { ...x, stockItemId: e.target.value, lineId: e.target.value === x.stockItemId ? x.lineId : undefined } : x))}><option value="">—</option>{itemOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Select></Field>
                    <Field label="Кол-во"><Input type="number" min={0} step="any" value={r.qty} onChange={(e) => setRows((all) => all.map((x) => x.key === r.key ? { ...x, qty: e.target.value } : x))} /></Field>
                    <Field label="Цена, ₽"><Input type="number" min={0} step="any" value={r.costRub} onChange={(e) => setRows((all) => all.map((x) => x.key === r.key ? { ...x, costRub: e.target.value } : x))} /></Field>
                    <Field label="Годен до"><Input type="date" value={r.expiresDate} onChange={(e) => setRows((all) => all.map((x) => x.key === r.key ? { ...x, expiresDate: e.target.value } : x))} /></Field>
                    <Field label="Партия"><Input value={r.lotCode} onChange={(e) => setRows((all) => all.map((x) => x.key === r.key ? { ...x, lotCode: e.target.value } : x))} /></Field>
                    <div className="flex items-end"><Button size="sm" variant="ghost" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}>Удалить</Button></div>
                  </div>
                ))}
              </div>
              <Button size="sm" variant="secondary" onClick={() => setRows((all) => [...all, emptyRow()])}>+ Добавить товар</Button>
              <div className="flex flex-wrap gap-2">
                <Button loading={busy === 'save'} disabled={!!busy || !dateValue} onClick={() => void saveDraft()}>Сохранить черновик</Button>
                <Button variant="secondary" loading={busy === 'post'} disabled={!!busy || dirty || !rows.length || !dateValue} title={dirty ? 'Сначала сохраните черновик' : undefined} onClick={() => void post()}>Провести накладную</Button>
                {dirty && <span className="self-center text-xs text-warn">Есть несохранённые изменения — сначала сохраните черновик</span>}
              </div>
            </div>
          )}
          {!editable && inv.status === 'draft' && <Button loading={busy === 'post'} disabled={!!busy} onClick={() => void post()}>Провести накладную</Button>}
          {inv.status === 'posted' && debt > 0 && <Button loading={busy === 'pay'} disabled={!!busy} onClick={() => void pay()}>Оплатить долг {money(debt)}</Button>}
          {!editable && (lines.length === 0 ? <EmptyState title="В накладной нет позиций" text="Состав накладной пуст." /> : (
            <DataTable
              rows={lines}
              rowKey={(l) => l.id}
              columns={[
                { key: 'item', header: 'Товар', primary: true, render: (l) => <div><div style={{ fontWeight: 600 }}>{l.itemName}</div><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{l.unit}</div></div> },
                { key: 'qty', header: 'Количество', align: 'right', render: (l) => fmtNum(l.qty) },
                { key: 'cost', header: 'Цена', align: 'right', render: (l) => money(l.unitCostKop) },
                { key: 'sum', header: 'Сумма', align: 'right', render: (l) => money(l.lineTotalKop ?? Math.round(l.qty * l.unitCostKop)) },
                { key: 'exp', header: 'Срок', render: (l) => date(l.expiresAt), hideOnPhone: true },
                { key: 'lot', header: 'Партия', render: (l) => l.lotCode || (l.batchId != null ? `#${l.batchId}` : '—'), hideOnPhone: true },
              ]}
            />
          ))}
        </div>
      )}
    </Drawer>
  )
}
