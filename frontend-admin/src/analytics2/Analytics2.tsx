import { useMemo, useState } from 'react'
import { Banner, Card, DataTable, ErrorBox, PageHeader, Spinner, Tabs } from '../ui/kit'
import { downloadCsv, csvName } from '../lib/csv'
import { fmtKop, fmtNum, fmtDateTime } from '../lib/format'
import { EChart } from './EChart'
import { FilterBar } from './FilterBar'
import { KpiCard } from './KpiCard'
import { heatmapOption, paretoOption, revenueOption } from './charts'
import { useReport } from './useReport'
import { DEFAULT_FILTERS, filtersToQuery } from './types'
import type { Filters, HeatResp, ProductsResp, QualityResp, SeriesResp, StoresResp, SummaryResp } from './types'

type Tab = 'pulse' | 'menu' | 'stores' | 'quality'
const B = '/analytics/v2'

export default function Analytics2() {
  const [f, setF] = useState<Filters>(DEFAULT_FILTERS)
  const [tab, setTab] = useState<Tab>('pulse')
  const q = filtersToQuery(f)
  const stores = useReport<StoresResp>(`${B}/stores?${filtersToQuery({ ...f, stores: [], compare: 'none' })}`)
  const storeList = useMemo(() => (stores.data?.rows ?? []).map((r) => ({ uuid: r.uuid, name: r.name })), [stores.data])
  return (
    <div>
      <PageHeader title="Аналитика (новая)" subtitle="Данные из каждого чека кассы, время по часам точки" />
      <FilterBar value={f} onChange={setF} stores={storeList} />
      <div style={{ height: 12 }} />
      <Tabs<Tab> value={tab} onChange={setTab} items={[
        { key: 'pulse', label: 'Пульс' }, { key: 'menu', label: 'Меню' }, { key: 'stores', label: 'Точки' }, { key: 'quality', label: 'Качество данных' },
      ]} />
      <div style={{ height: 12 }} />
      {tab === 'pulse' && <Pulse q={q} />}
      {tab === 'menu' && <MenuTab q={q} />}
      {tab === 'stores' && <StoresTab data={stores.data} error={stores.error} />}
      {tab === 'quality' && <QualityTab q={q} />}
    </div>
  )
}

function Pulse({ q }: { q: string }) {
  const s = useReport<SummaryResp>(`${B}/summary?${q}`)
  const t = useReport<SeriesResp>(`${B}/timeseries?${q}`)
  const h = useReport<HeatResp>(`${B}/heatmap?${q.replace(/&?compare=[^&]*/, '')}`)
  const opt = useMemo(() => (t.data ? revenueOption(t.data) : null), [t.data])
  const hopt = useMemo(() => (h.data ? heatmapOption(h.data) : null), [h.data])
  if (s.error) return <ErrorBox message={s.error} onRetry={s.reload} />
  if (!s.data) return <Spinner />
  const m = s.data.meta
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {m.coverage.coveragePct != null && m.coverage.coveragePct < 98 && (
        <Banner tone="warn">Данные неполные: в аналитике {m.coverage.receipts} из {m.coverage.sourceDocs} чеков периода. Откройте «Качество данных».</Banner>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
        {s.data.kpis.map((k) => <KpiCard key={k.key} k={k} meta={m} />)}
      </div>
      <Card>{opt ? <EChart option={opt} /> : <Spinner />}</Card>
      <Card>{hopt ? <EChart option={hopt} height={300} /> : <Spinner />}</Card>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        Период {m.range.from} — {m.range.to} · часовой пояс {m.timezone} · обновлено {fmtDateTime(m.asOf)}
      </div>
    </div>
  )
}

function MenuTab({ q }: { q: string }) {
  const p = useReport<ProductsResp>(`${B}/products?${q}&limit=200`)
  const opt = useMemo(() => (p.data ? paretoOption(p.data.rows) : null), [p.data])
  if (p.error) return <ErrorBox message={p.error} onRetry={p.reload} />
  if (!p.data) return <Spinner />
  const rows = p.data.rows
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card>{opt && <EChart option={opt} height={340} />}</Card>
      <div><button className="btn" onClick={() => downloadCsv(csvName('menu-abc'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Доля %', 'ABC'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, r.share, r.abc]))}>Скачать CSV</button></div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'name', header: 'Позиция', render: (r) => r.name },
          { key: 'cat', header: 'Группа', render: (r) => r.category },
          { key: 'qty', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'share', header: 'Доля', align: 'right', render: (r) => `${r.share}%` },
          { key: 'abc', header: 'ABC', render: (r) => r.abc },
        ]}
      />
    </div>
  )
}

function StoresTab({ data, error }: { data: StoresResp | null; error: string }) {
  if (error) return <ErrorBox message={error} />
  if (!data) return <Spinner />
  return (
    <DataTable
      rows={data.rows}
      rowKey={(r) => r.uuid}
      columns={[
        { key: 'n', header: 'Точка', render: (r) => r.name },
        { key: 'r', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
        { key: 'c', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
        { key: 'a', header: 'Средний чек, ₽', align: 'right', render: (r) => fmtKop(r.avgCheck) },
        { key: 'u', header: 'Чашки', align: 'right', render: (r) => fmtNum(r.cups) },
      ]}
    />
  )
}

function QualityTab({ q }: { q: string }) {
  const d = useReport<QualityResp>(`${B}/quality?${q}`)
  if (d.error) return <ErrorBox message={d.error} onRetry={d.reload} />
  if (!d.data) return <Spinner />
  const x = d.data
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <Card>Чеков в аналитике: <b>{fmtNum(x.receipts)}</b> из <b>{fmtNum(x.sourceDocs)}</b> документов кассы · покрытие {x.coveragePct ?? '—'}%</Card>
      {x.missingReceipts > 0 && <Banner tone="warn">Не хватает {x.missingReceipts} чеков — запустите дозаполнение (POST /api/admin/analytics/v2/backfill) или импорт из Эвотор Cloud.</Banner>}
      {x.receiptsWithoutLines > 0 && <Banner tone="warn">У {x.receiptsWithoutLines} чеков нет позиций: отчёт по меню неполный.</Banner>}
      <Card>Выручка по картам лояльности: {fmtKop(x.cardRevenueKop)} ₽ из {fmtKop(x.totalSellRevenueKop)} ₽ ({x.cardSharePct ?? '—'}%)</Card>
      {x.cardExceedsTotal && <Banner tone="bad">Выручка по картам больше общей выручки — проверьте масштаб денег точки.</Banner>}
      <Card>Первый чек: {fmtDateTime(x.firstAt)} · последний: {fmtDateTime(x.lastAt)} · граница дня: {x.dayStartHour}:00</Card>
    </div>
  )
}
