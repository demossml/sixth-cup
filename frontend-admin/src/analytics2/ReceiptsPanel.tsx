import { useState } from 'react'
import { Badge, Card, DataTable, Drawer, ErrorBox, Spinner, EmptyState } from '../ui/kit'
import { fmtDateTime, fmtKop, fmtNum } from '../lib/format'
import { useReport } from './useReport'
import { api } from '../api/client'
import type { ReceiptResp, ReceiptRow, ReceiptsResp } from './types'

/** Список чеков периода: клик открывает карточку с позициями (разбор «почему такой средний чек»). */
export function ReceiptsPanel({ q, title = 'Чеки периода' }: { q: string; title?: string }) {
  const list = useReport<ReceiptsResp>(`/analytics/v2/receipts?${q}&limit=30`)
  const [open, setOpen] = useState<ReceiptRow | null>(null)
  const [detail, setDetail] = useState<ReceiptResp | null>(null)
  const [detailError, setDetailError] = useState('')

  const show = (r: ReceiptRow) => {
    setOpen(r)
    setDetail(null)
    setDetailError('')
    api<ReceiptResp>(`/analytics/v2/receipt/${encodeURIComponent(r.storeUuid)}/${encodeURIComponent(r.docId)}`)
      .then(setDetail)
      .catch((e: unknown) => setDetailError(e instanceof Error ? e.message : String(e)))
  }

  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />
  if (!list.data) return <Spinner />

  return (
    <Card>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
        <b>{title}</b>
        <span style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>нажмите на чек, чтобы увидеть позиции</span>
      </div>
      {list.data.rows.length === 0 ? (
        <EmptyState title="Чеков нет" text="За выбранный период касса не передала ни одного чека." />
      ) : (
        <DataTable
          rows={list.data.rows}
          rowKey={(r) => `${r.storeUuid}:${r.docId}`}
          onRowClick={show}
          columns={[
            { key: 't', header: 'Время', primary: true, render: (r) => fmtDateTime(r.closedAt) },
            { key: 's', header: 'Точка', render: (r) => r.storeName },
            { key: 'type', header: 'Тип', render: (r) => (r.type === 'PAYBACK' ? <Badge tone="bad">Возврат</Badge> : <Badge tone="ok">Продажа</Badge>) },
            { key: 'sum', header: 'Сумма, ₽', align: 'right', render: (r) => fmtKop(r.netKop) },
            { key: 'qty', header: 'Позиции', align: 'right', render: (r) => fmtNum(r.qty) },
            { key: 'card', header: 'Карта', hideOnPhone: true, render: (r) => (r.cardId ? 'да' : '—') },
          ]}
        />
      )}

      <Drawer open={!!open} onClose={() => setOpen(null)} title={open ? `Чек ${fmtDateTime(open.closedAt)}` : 'Чек'}>
        {detailError && <ErrorBox message={detailError} />}
        {!detail && !detailError && <Spinner />}
        {detail && (
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div><div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Сумма</div><b>{fmtKop(detail.receipt.netKop)} ₽</b></div>
              <div><div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Скидка</div><b>{fmtKop(detail.receipt.discountKop)} ₽</b></div>
              <div><div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Позиции</div><b>{fmtNum(detail.receipt.qty)}</b></div>
              <div><div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Точка</div><b>{detail.receipt.storeName}</b></div>
            </div>
            {detail.lines.length === 0 ? (
              <EmptyState title="Позиций нет" text="Касса передала чек без строк — проверьте «Качество данных»." />
            ) : (
              <DataTable
                rows={detail.lines}
                rowKey={(l) => l.productUuid}
                columns={[
                  { key: 'n', header: 'Позиция', primary: true, render: (l) => l.name },
                  { key: 'q', header: 'Кол-во', align: 'right', render: (l) => fmtNum(l.qty) },
                  { key: 'p', header: 'Цена, ₽', align: 'right', hideOnPhone: true, render: (l) => (l.unitPriceKop == null ? '—' : fmtKop(l.unitPriceKop)) },
                  { key: 's', header: 'Сумма, ₽', align: 'right', render: (l) => fmtKop(l.sumKop) },
                ]}
              />
            )}
          </div>
        )}
      </Drawer>
    </Card>
  )
}
