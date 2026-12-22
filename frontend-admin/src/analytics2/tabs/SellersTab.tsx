import { useMemo } from 'react'
import { useReport } from '../useReport'
import { Button, Card, DataTable, ErrorBox, Skeleton } from '../../ui/kit'
import { download } from '../../api/client'
import { fmtKop, fmtNum } from '../../lib/format'

const B = '/analytics/v2'

type SellerRow = {
  rank?: number
  sellerKey: string
  sellerName: string
  salesCount: number
  sellRevenueKop: number
  sellRevenueRub: number
  avgCheckRub: number
  itemsQty: number
  positionsCount: number
  itemsPerCheck: number
  dessertQty: number
  dessertPositionsCount: number
  dessertAttachPct: number
  dessertQtySharePct: number
  cardSalesCount: number
  cardSalesSharePct: number
  newCardsCount: number
  newCardsAttributedCount: number
  newCardsUnattributedCount: number
  newCardsPer100Checks: number
  refundRatePct: number
}

type Resp = {
  ok: boolean
  storeUuid: string
  storeName: string
  from: string
  to: string
  sellers: SellerRow[]
  totals: SellerRow
  unattributed: SellerRow | null
  newCardsAttributedCount: number
  newCardsUnattributedCount: number
  newCardsAttributionCoveragePct: number
}

export default function SellersTab({ q }: { q: string }) {
  const stores = useMemo(() => (new URLSearchParams(q).get('stores') ?? '').split(',').filter(Boolean), [q])
  const one = stores.length === 1
  const params = new URLSearchParams(q)
  if (one) params.set('storeUuid', stores[0])
  const path = one ? `${B}/sellers?${params.toString()}` : null
  const { data, error, loading, reload } = useReport<Resp>(path)

  if (!one) return <Card><div style={{ fontSize: 14 }}>Для отчёта по продавцам выберите одну точку в фильтре выше.</div></Card>
  if (error) return <ErrorBox message={error} onRetry={reload} />
  if (!data && loading) return <Card><Skeleton style={{ height: 160 }} /></Card>
  if (!data) return <Card>Нет данных</Card>

  const rows = [...data.sellers, ...(data.unattributed ? [data.unattributed] : [])]
  const exportBase = `${B}/sellers/export?${params.toString()}`
  const t = data.totals

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card>
        <div className="card-head">
          <div>
            <div className="card-title">Продавцы · {data.storeName}</div>
            <div className="card-sub">{data.from} — {data.to} · {data.sellers.length} продавцов</div>
          </div>
          <div className="right" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" onClick={() => void download(`${exportBase}&format=csv`, `sellers-${data.from}-${data.to}.csv`)}>CSV</Button>
            <Button size="sm" variant="secondary" onClick={() => void download(`${exportBase}&format=pdf`, `sellers-${data.from}-${data.to}.pdf`)}>PDF</Button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginTop: 10 }}>
          <Kpi label="Чеков" value={fmtNum(t.salesCount)} />
          <Kpi label="Позиций" value={fmtNum(t.itemsQty)} />
          <Kpi label="Поз/чек" value={String(t.itemsPerCheck)} />
          <Kpi label="Десерты, шт" value={fmtNum(t.dessertQty)} />
          <Kpi label="Десерты, % чеков" value={`${t.dessertAttachPct}%`} />
          <Kpi label="Новые карты" value={`${t.newCardsAttributedCount}`} />
          <Kpi label="Без продавца" value={`${t.newCardsUnattributedCount}`} />
          <Kpi label="Выручка" value={`${fmtKop(t.sellRevenueKop)} ₽`} />
        </div>
        {data.newCardsUnattributedCount > 0 && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--c-fg-muted)' }}>
            Часть новых карт создана без продавца (PWA/старые регистрации): {data.newCardsUnattributedCount} из {t.newCardsCount}. Покрытие атрибуции карт: {data.newCardsAttributionCoveragePct}%.
          </div>
        )}
      </Card>

      <Card>
        <DataTable
          rows={rows}
          rowKey={(r) => r.sellerKey}
          columns={[
            { key: 'name', header: 'Продавец', primary: true, render: (r) => `${r.rank ?? '—'} · ${r.sellerName}` },
            { key: 'sales', header: 'Чеков', align: 'right', render: (r) => fmtNum(r.salesCount) },
            { key: 'items', header: 'Позиций', align: 'right', render: (r) => fmtNum(r.itemsQty) },
            { key: 'upt', header: 'Поз/чек', align: 'right', render: (r) => fmtNum(r.itemsPerCheck) },
            { key: 'dessert', header: 'Десерты', align: 'right', render: (r) => `${fmtNum(r.dessertQty)} / ${r.dessertAttachPct}%` },
            { key: 'cards', header: 'Карты', align: 'right', render: (r) => `${r.cardSalesCount} / ${r.cardSalesSharePct}%` },
            { key: 'newCards', header: 'Новые карты', align: 'right', render: (r) => `${r.newCardsAttributedCount}${r.newCardsUnattributedCount ? ` (+${r.newCardsUnattributedCount} без)` : ''}` },
            { key: 'revenue', header: 'Выручка', align: 'right', render: (r) => `${fmtNum(r.sellRevenueRub)} ₽` },
            { key: 'avg', header: 'Средний чек', align: 'right', render: (r) => `${fmtNum(r.avgCheckRub)} ₽` },
            { key: 'refund', header: 'Возвраты', align: 'right', render: (r) => `${r.refundRatePct}%` },
          ]}
        />
      </Card>
    </div>
  )
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ border: '1px solid var(--c-border)', borderRadius: 10, padding: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{value}</div>
    </div>
  )
}
