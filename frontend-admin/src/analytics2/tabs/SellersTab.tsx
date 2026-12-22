import { useMemo, useState } from 'react'
import { useReport } from '../useReport'
import { Button, Card, DataTable, ErrorBox, Skeleton } from '../../ui/kit'
import { download } from '../../api/client'
import { fmtKop, fmtNum } from '../../lib/format'
import { ChartFrame } from '../ChartFrame'
import { EChart } from '../EChart'
import { useBreakpoint } from '../useBreakpoint'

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
  cardSalesShareOfRevenuePct?: number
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

type MetricDef = { key: keyof SellerRow; label: string; unit: 'number' | 'decimal' | 'money' | 'percent' }

const METRICS: MetricDef[] = [
  { key: 'salesCount', label: 'Чеки', unit: 'number' },
  { key: 'itemsQty', label: 'Позиции', unit: 'number' },
  { key: 'positionsCount', label: 'Строки', unit: 'number' },
  { key: 'itemsPerCheck', label: 'Поз/чек', unit: 'decimal' },
  { key: 'dessertQty', label: 'Десерты', unit: 'number' },
  { key: 'dessertAttachPct', label: 'Десерты % чеков', unit: 'percent' },
  { key: 'newCardsAttributedCount', label: 'Новые карты', unit: 'number' },
  { key: 'cardSalesSharePct', label: 'Чеки с картой %', unit: 'percent' },
  { key: 'sellRevenueRub', label: 'Выручка', unit: 'money' },
  { key: 'avgCheckRub', label: 'Средний чек', unit: 'money' },
  { key: 'refundRatePct', label: 'Возвраты %', unit: 'percent' },
]

const DEFAULT_METRICS = ['itemsQty', 'dessertQty', 'newCardsAttributedCount', 'sellRevenueRub']
const COLORS = ['#2b6bff', '#2bb673', '#f0a020', '#a855f7', '#e5484d', '#0891b2', '#64748b', '#db2777', '#16a34a', '#9333ea', '#ea580c']

const metricValue = (row: SellerRow, key: keyof SellerRow): number => Number(row[key] ?? 0) || 0

function metricText(value: number, unit: MetricDef['unit']): string {
  if (unit === 'money') return `${fmtNum(value)} ₽`
  if (unit === 'percent') return `${String(value).replace('.', ',')}%`
  if (unit === 'decimal') return String(value).replace('.', ',')
  return fmtNum(value)
}

function sellerChartOption(rows: SellerRow[], metricKeys: string[], normalized: boolean) {
  const selected = METRICS.filter((m) => metricKeys.includes(String(m.key)))
  if (!selected.length) return null
  const names = rows.map((r) => r.sellerName)
  const series = selected.map((m, index) => {
    const values = rows.map((r) => metricValue(r, m.key))
    const max = Math.max(1, ...values.map((v) => Math.abs(v)))
    return {
      name: m.label,
      type: 'bar',
      barMaxWidth: 22,
      yAxisIndex: 0,
      itemStyle: { borderRadius: [2, 2, 0, 0] },
      data: values.map((v, rowIndex) => ({
        value: normalized ? Math.round((v / max) * 1000) / 10 : v,
        raw: v,
        metric: String(m.key),
        seller: names[rowIndex],
      })),
      color: COLORS[index % COLORS.length],
    }
  })
  const axisUnit = selected.length === 1 ? selected[0].unit : 'percent'
  return {
    animation: false,
    color: COLORS,
    grid: { left: 8, right: 14, top: 40, bottom: names.length > 6 ? 70 : 34, containLabel: true },
    legend: { top: 0, type: 'scroll', textStyle: { fontSize: 11 }, data: series.map((s) => s.name) },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params as Array<{ name?: string; seriesName?: string; data?: { raw?: number }; value?: number; marker?: string }> : []
        if (!list.length) return ''
        const lines = list.map((p) => {
          const def = METRICS.find((m) => m.label === p.seriesName)
          const raw = p.data?.raw ?? p.value ?? 0
          return `${p.marker ?? ''}${p.seriesName ?? ''}: ${def ? metricText(Number(raw), def.unit) : raw}`
        })
        return `${list[0].name ?? ''}<br/>${lines.join('<br/>')}`
      },
    },
    xAxis: {
      type: 'category',
      data: names,
      axisLabel: { fontSize: 10, interval: 0, rotate: names.length > 6 ? 30 : 0, width: 100, overflow: 'truncate' },
    },
    yAxis: {
      type: 'value',
      min: 0,
      axisLabel: {
        fontSize: 10,
        formatter: (v: number) => (axisUnit === 'percent' ? `${v}%` : axisUnit === 'money' ? (v >= 1000 ? `${Math.round(v / 1000)}k ₽` : `${v} ₽`) : String(v)),
      },
    },
    series,
  }
}

export default function SellersTab({ q }: { q: string }) {
  const stores = useMemo(() => (new URLSearchParams(q).get('stores') ?? '').split(',').filter(Boolean), [q])
  const one = stores.length === 1
  const params = new URLSearchParams(q)
  if (one) params.set('storeUuid', stores[0])
  const path = one ? `${B}/sellers?${params.toString()}` : null
  const { data, error, loading, reload } = useReport<Resp>(path)
  const bp = useBreakpoint()
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>(DEFAULT_METRICS)

  if (!one) return <Card><div style={{ fontSize: 14 }}>Для отчёта по продавцам выберите одну точку в фильтре выше.</div></Card>
  if (error) return <ErrorBox message={error} onRetry={reload} />
  if (!data && loading) return <Card><Skeleton style={{ height: 160 }} /></Card>
  if (!data) return <Card>Нет данных</Card>

  const rows = [...data.sellers, ...(data.unattributed ? [data.unattributed] : [])]
  const exportBase = `${B}/sellers/export?${params.toString()}`
  const t = data.totals
  const normalized = selectedMetrics.length > 1
  const chartOption = sellerChartOption(rows, selectedMetrics, normalized)
  const allSelected = selectedMetrics.length === METRICS.length
  const toggleMetric = (key: string) => setSelectedMetrics((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])
  const selectedDefs = METRICS.filter((m) => selectedMetrics.includes(String(m.key)))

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
        <div className="card-head">
          <div>
            <div className="card-title">График по метрикам</div>
            <div className="card-sub">Выберите одну, несколько или все метрики. При нескольких метриках столбцы нормированы к максимуму (100%), в подсказке — реальные значения.</div>
          </div>
          <div className="right">
            <Button size="sm" variant="secondary" onClick={() => setSelectedMetrics(allSelected ? [] : METRICS.map((m) => String(m.key)))}>
              {allSelected ? 'Снять все' : 'Все метрики'}
            </Button>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          {METRICS.map((m) => {
            const key = String(m.key)
            const checked = selectedMetrics.includes(key)
            return (
              <label key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', border: '1px solid var(--c-border)', borderRadius: 999, padding: '5px 9px', opacity: checked ? 1 : 0.7 }}>
                <input type="checkbox" checked={checked} onChange={() => toggleMetric(key)} />
                {m.label}
              </label>
            )
          })}
        </div>
      </Card>

      <ChartFrame
        title="Сравнение продавцов"
        subtitle={selectedDefs.length ? `${selectedDefs.map((m) => m.label).join(' · ')}${normalized ? ' · нормировано к максимуму' : ''}` : 'Метрики не выбраны'}
        ariaLabel="График сравнения продавцов по выбранным метрикам"
        size="lg"
        height={bp === 'mobile' ? 320 : 360}
        mobileHeight={320}
        table={(
          <DataTable
            rows={rows}
            rowKey={(r) => r.sellerKey}
            columns={[
              { key: 'name', header: 'Продавец', primary: true, render: (r) => r.sellerName },
              ...selectedDefs.map((m) => ({ key: String(m.key), header: m.label, align: 'right' as const, render: (r: SellerRow) => metricText(metricValue(r, m.key), m.unit) })),
            ]}
          />
        )}
        csv={selectedDefs.length ? {
          filename: `sellers-chart-${data.from}-${data.to}.csv`,
          headers: ['Продавец', ...selectedDefs.map((m) => m.label)],
          rows: rows.map((r) => [r.sellerName, ...selectedDefs.map((m) => metricValue(r, m.key))]),
        } : undefined}
      >
        {chartOption ? <EChart option={chartOption} height={bp === 'mobile' ? 320 : 360} ariaLabel="График сравнения продавцов по метрикам" /> : <div style={{ padding: 20, fontSize: 13, color: 'var(--c-fg-muted)' }}>Выберите хотя бы одну метрику для графика.</div>}
      </ChartFrame>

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
