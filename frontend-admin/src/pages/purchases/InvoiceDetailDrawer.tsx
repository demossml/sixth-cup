import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useApi } from '../../api/useApi'
import { Badge, Button, DataTable, Drawer, EmptyState, ErrorBox, Skeleton, useToast } from '../../ui/kit'
import { fmtDateTime, fmtNum } from '../../lib/format'

type InvoiceDetail = {
  id: number; supplierId: number; supplierName: string; storeUuid: string | null; storeName?: string | null
  number: string | null; status: string; totalKop: number; paidKop: number; debtKop?: number
  dueAt: number | null; postedAt: number | null; notes: string | null
  createdAt: number; updatedAt: number; linesCount?: number; totalQty?: number
}
type InvoiceLine = {
  id: number; stockItemId: number; itemName: string; unit: string
  qty: number; unitCostKop: number; lineTotalKop?: number
  expiresAt: number | null; lotCode: string | null; batchId: number | null
}

const money = (kop: number) => new Intl.NumberFormat('ru-RU').format(Math.round((Number(kop) || 0) / 100)) + ' ₽'
const date = (ms: number | null | undefined) => ms == null ? '—' : fmtDateTime(ms)
const statusBadge = (s: string) => s === 'posted' ? <Badge tone="ok">проведена</Badge> : s === 'draft' ? <Badge tone="neutral">черновик</Badge> : s === 'cancelled' ? <Badge tone="bad">отменена</Badge> : <Badge tone="neutral">{s}</Badge>

export default function InvoiceDetailDrawer({
  invoiceId, onClose, onChanged,
}: { invoiceId: number | null; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const detail = useApi<{ invoice: InvoiceDetail; lines: InvoiceLine[] }>(invoiceId ? `/purchases/invoices/${invoiceId}` : null)
  useEffect(() => { if (!invoiceId) return; detail.reload() }, [invoiceId])
  const inv = detail.data?.invoice
  const lines = detail.data?.lines ?? []
  const debt = inv ? Math.max(0, (inv.debtKop ?? inv.totalKop - inv.paidKop)) : 0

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
              <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>{inv.storeName || inv.storeUuid || 'Общий склад'} · создана {date(inv.createdAt)}</div>
            </div>
            {statusBadge(inv.status)}
          </div>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Сумма</div><b>{money(inv.totalKop)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Оплачено</div><b>{money(inv.paidKop)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Долг</div><b style={{ color: debt > 0 ? 'var(--an2-warn)' : undefined }}>{money(debt)}</b></div>
            <div style={{ border: '1px solid var(--c-line)', borderRadius: 10, padding: 10 }}><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>Позиций / количество</div><b>{inv.linesCount ?? lines.length} / {fmtNum(inv.totalQty ?? lines.reduce((s, l) => s + Number(l.qty || 0), 0))}</b></div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', display: 'grid', gap: 3 }}>
            {inv.postedAt != null && <div>Проведена: <b>{date(inv.postedAt)}</b> · товар принят на склад</div>}
            {inv.dueAt != null && <div>Срок оплаты: <b>{date(inv.dueAt)}</b></div>}
            {inv.notes && <div>Заметка: {inv.notes}</div>}
            {inv.status === 'draft' && <div>Черновик: состав ниже ещё не принят на склад.</div>}
          </div>
          {inv.status === 'draft' && <Button loading={busy === 'post'} disabled={!!busy} onClick={() => void post()}>Провести накладную</Button>}
          {inv.status === 'posted' && debt > 0 && <Button loading={busy === 'pay'} disabled={!!busy} onClick={() => void pay()}>Оплатить долг {money(debt)}</Button>}
          {lines.length === 0 ? <EmptyState title="В накладной нет позиций" text="Состав накладной пуст." /> : (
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
          )}
        </div>
      )}
    </Drawer>
  )
}
