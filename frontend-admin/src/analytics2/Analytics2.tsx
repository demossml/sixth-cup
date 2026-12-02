import { useEffect, useMemo, useState } from 'react'
import { Banner, Button, Card, DataTable, ErrorBox, Input, PageHeader, Spinner, Tabs, useToast } from '../ui/kit'
import { downloadCsv, csvName } from '../lib/csv'
import { fmtKop, fmtNum, fmtDateTime, fmtPct } from '../lib/format'
import { api } from '../api/client'
import { EChart } from './EChart'
import { FilterBar } from './FilterBar'
import { KpiCard } from './KpiCard'
import { ReceiptsPanel } from './ReceiptsPanel'
import { hBarOption, heatmapOption, paretoOption, revenueOption, withGoalLine } from './charts'
import { useReport } from './useReport'
import { DEFAULT_FILTERS, filtersFromSearch, filtersToQuery } from './types'
import type {
  AlertsResp, CustomersResp, Filters, Goals, HeatResp, MarginResp, ProductsResp, QualityResp,
  SeriesResp, StoresResp, SummaryResp,
} from './types'

type Tab = 'pulse' | 'menu' | 'margin' | 'customers' | 'stores' | 'quality'
const B = '/analytics/v2'

function initialFilters(): Filters {
  const hash = window.location.hash
  const q = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
  return q ? filtersFromSearch(q) : DEFAULT_FILTERS
}

export default function Analytics2() {
  const [f, setF] = useState<Filters>(initialFilters)
  const [tab, setTab] = useState<Tab>('pulse')
  const q = filtersToQuery(f)

  // Фильтры живут в адресе страницы: ссылкой можно поделиться, F5 не сбрасывает период.
  useEffect(() => {
    const next = `#/analytics-v2?${q}`
    if (window.location.hash !== next) window.history.replaceState(null, '', next)
  }, [q])

  const stores = useReport<StoresResp>(`${B}/stores?${filtersToQuery({ ...f, stores: [], compare: 'none' })}`)
  const storeList = useMemo(() => (stores.data?.rows ?? []).map((r) => ({ uuid: r.uuid, name: r.name })), [stores.data])

  return (
    <div>
      <PageHeader title="Аналитика (новая)" subtitle="Данные из каждого чека кассы, время по часам точки" />
      <FilterBar value={f} onChange={setF} stores={storeList} />
      <div style={{ height: 12 }} />
      <div className="an2-tabs">
        <Tabs<Tab>
          value={tab}
          onChange={setTab}
          items={[
            { key: 'pulse', label: 'Пульс' },
            { key: 'menu', label: 'Меню' },
            { key: 'margin', label: 'Прибыль' },
            { key: 'customers', label: 'Гости' },
            { key: 'stores', label: 'Точки' },
            { key: 'quality', label: 'Качество данных' },
          ]}
        />
      </div>
      <div style={{ height: 12 }} />
      {tab === 'pulse' && <Pulse q={q} onGo={setTab} />}
      {tab === 'menu' && <MenuTab q={q} />}
      {tab === 'margin' && <MarginTab q={q} />}
      {tab === 'customers' && <CustomersTab q={q} />}
      {tab === 'stores' && <StoresTab data={stores.data} error={stores.error} />}
      {tab === 'quality' && <QualityTab q={q} />}
    </div>
  )
}

/* ───────── Пульс ───────── */

function Pulse({ q, onGo }: { q: string; onGo: (t: Tab) => void }) {
  const s = useReport<SummaryResp>(`${B}/summary?${q}`)
  const t = useReport<SeriesResp>(`${B}/timeseries?${q}`)
  const h = useReport<HeatResp>(`${B}/heatmap?${q.replace(/&?compare=[^&]*/, '')}`)
  const a = useReport<AlertsResp>(`${B}/alerts?${q}`)
  const g = useReport<Goals>(`${B}/goals`)
  const [goalInput, setGoalInput] = useState('')
  const [goalBusy, setGoalBusy] = useState(false)
  const { push } = useToast()

  const goalDay = g.data?.dayRevenueKop ?? null
  useEffect(() => {
    setGoalInput(goalDay ? String(Math.round(goalDay / 100)) : '')
  }, [goalDay])

  const opt = useMemo(() => {
    if (!t.data) return null
    const base = revenueOption(t.data)
    return goalDay ? withGoalLine(base, Math.round(goalDay) / 100, t.data.points) : base
  }, [t.data, goalDay])

  const hopt = useMemo(() => (h.data ? heatmapOption(h.data) : null), [h.data])

  const saveGoal = async () => {
    const rub = Number(goalInput.replace(',', '.'))
    if (!Number.isFinite(rub) || rub < 0) return
    setGoalBusy(true)
    try {
      const d = await api<Goals>(`${B}/goals`, { method: 'PUT', body: { dayRevenueKop: Math.round(rub * 100) } })
      push(d.dayRevenueKop ? 'Цель сохранена' : 'Цель снята')
      g.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось сохранить цель', 'bad')
    } finally {
      setGoalBusy(false)
    }
  }

  if (s.error) return <ErrorBox message={s.error} onRetry={s.reload} />
  if (!s.data) return <Spinner />
  const m = s.data.meta
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      {a.data?.rows.map((x) => (
        <Banner key={x.code} tone={x.level === 'bad' ? 'bad' : x.level === 'warn' ? 'warn' : 'neutral'}>
          <b>{x.title}.</b> {x.detail}{' '}
          {x.tab && x.tab !== 'pulse' && (
            <Button variant="ghost" size="sm" onClick={() => onGo(x.tab as Tab)}>Открыть</Button>
          )}
        </Banner>
      ))}
      <div className="an2-kpi">
        {s.data.kpis.map((k) => <KpiCard key={k.key} k={k} meta={m} />)}
      </div>
      <Card>{opt ? <EChart option={opt} /> : <Spinner />}</Card>
      <Card>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Цель по выручке за день, ₽</span>
            <Input
              inputMode="decimal"
              aria-label="Цель по выручке за день"
              style={{ width: 180 }}
              value={goalInput}
              onChange={(e) => setGoalInput(e.target.value)}
            />
          </label>
          <Button variant="secondary" size="sm" loading={goalBusy} onClick={() => void saveGoal()}>Сохранить цель</Button>
          <span style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>
            {goalDay ? 'Линия цели показывается на графике выручки.' : 'Цель не задана.'}
          </span>
        </div>
      </Card>
      <Card>{hopt ? <EChart option={hopt} height={300} /> : <Spinner />}</Card>
      <ReceiptsPanel q={q} />
      <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>
        Период {m.range.from} — {m.range.to} · часовой пояс {m.timezone} · обновлено {fmtDateTime(m.asOf)}
      </div>
    </div>
  )
}

/* ───────── Меню ───────── */

function MenuTab({ q }: { q: string }) {
  const p = useReport<ProductsResp>(`${B}/products?${q}&limit=200`)
  const opt = useMemo(() => (p.data ? paretoOption(p.data.rows) : null), [p.data])
  if (p.error) return <ErrorBox message={p.error} onRetry={p.reload} />
  if (!p.data) return <Spinner />
  const rows = p.data.rows
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <Card>{opt && <EChart option={opt} height={340} />}</Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('menu-abc'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Доля %', 'ABC'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, r.share, r.abc]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'name', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'cat', header: 'Группа', render: (r) => r.category },
          { key: 'qty', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'share', header: 'Доля', align: 'right', hideOnPhone: true, render: (r) => fmtPct(r.share) },
          { key: 'abc', header: 'ABC', render: (r) => r.abc },
        ]}
      />
    </div>
  )
}

/* ───────── Прибыль (маржа) ───────── */

function MarginTab({ q }: { q: string }) {
  const m = useReport<MarginResp>(`${B}/margin?${q}&limit=200`)
  const opt = useMemo(
    () => (m.data ? hBarOption(m.data.rows.map((r) => ({ name: r.name, value: r.profit ?? 0 })), { money: true, label: 'Прибыль' }) : null),
    [m.data],
  )
  if (m.error) return <ErrorBox message={m.error} onRetry={m.reload} />
  if (!m.data) return <Spinner />
  const { totals, rows, rowsWithoutCost } = m.data
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div className="an2-kpi">
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Выручка с себестоимостью</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.pricedRevenue)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>покрытие {fmtPct(totals.costCoveragePct)} выручки</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Себестоимость</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.cost)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>по техкартам склада</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Валовая прибыль</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtKop(totals.grossProfit)} ₽</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>выручка − себестоимость</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Маржинальность</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPct(totals.marginPct)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>без постоянных расходов</div>
        </Card>
      </div>
      {totals.costCoveragePct != null && totals.costCoveragePct < 90 && (
        <Banner tone="warn">
          Себестоимость известна только для {totals.costCoveragePct}% выручки: {totals.rowsWithoutCost} позиций без техкарты.
          Маржа по ним не считается, чтобы не показывать ложные 100%.
        </Banner>
      )}
      <Card>{opt && <EChart option={opt} height={360} />}</Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('margin'), ['Позиция', 'Группа', 'Шт', 'Выручка ₽', 'Себестоимость ₽', 'Прибыль ₽', 'Маржа %', 'Наценка %'], rows.map((r) => [r.name, r.category, r.qty, r.revenue / 100, (r.cost ?? 0) / 100, (r.profit ?? 0) / 100, r.marginPct ?? '', r.markupPct ?? '']))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
          { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
          { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'cost', header: 'Себест., ₽', align: 'right', hideOnPhone: true, render: (r) => (r.cost == null ? '—' : fmtKop(r.cost)) },
          { key: 'profit', header: 'Прибыль, ₽', align: 'right', render: (r) => (r.profit == null ? '—' : fmtKop(r.profit)) },
          { key: 'margin', header: 'Маржа', align: 'right', render: (r) => fmtPct(r.marginPct) },
        ]}
      />
      {rowsWithoutCost.length > 0 && (
        <Card>
          <b>Без техкарты — маржа не считается</b>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', margin: '4px 0 10px' }}>
            Добавьте техкарту в разделе «Себестоимость», и эти позиции попадут в маржу автоматически.
          </div>
          <DataTable
            rows={rowsWithoutCost}
            rowKey={(r) => r.key}
            columns={[
              { key: 'n', header: 'Позиция', primary: true, render: (r) => r.name },
              { key: 'q', header: 'Шт', align: 'right', render: (r) => fmtNum(r.qty) },
              { key: 'rev', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
            ]}
          />
        </Card>
      )}
    </div>
  )
}

/* ───────── Гости ───────── */

function CustomersTab({ q }: { q: string }) {
  const c = useReport<CustomersResp>(`${B}/customers?${q}&limit=200`)
  const visitsOpt = useMemo(() => (c.data ? hBarOption(c.data.byVisits.map((b) => ({ name: b.label, value: b.value })), { label: 'Гостей' }) : null), [c.data])
  const recencyOpt = useMemo(() => (c.data ? hBarOption(c.data.byRecency.map((b) => ({ name: b.label, value: b.value })), { label: 'Гостей' }) : null), [c.data])
  if (c.error) return <ErrorBox message={c.error} onRetry={c.reload} />
  if (!c.data) return <Spinner />
  const { totals: t, top } = c.data
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div className="an2-kpi">
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Гостей с картой</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtNum(t.cards)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>из {fmtNum(t.receipts)} чеков ({fmtPct(t.identifiedPct)} с картой)</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Новые / вернувшиеся</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtNum(t.newCards)} / {fmtNum(t.returningCards)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>новый — первый чек в этом периоде</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Повторные визиты</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPct(t.repeatPct)}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>в среднем {fmtNum(t.avgVisits)} чеков на гостя</div>
        </Card>
        <Card>
          <div style={{ fontSize: 12, color: 'var(--c-fg-secondary)' }}>Средний чек гостя с картой</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{t.avgCardCheck == null ? '—' : `${fmtKop(t.avgCardCheck)} ₽`}</div>
          <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>{fmtPct(t.cardRevenueSharePct)} выручки по картам</div>
        </Card>
      </div>
      {t.identifiedPct != null && t.identifiedPct < 40 && (
        <Banner tone="neutral">
          Карту показывают {t.identifiedPct}% чеков — остальные гости обезличены. Попросите бариста пробивать карту: это главный источник данных о гостях.
        </Banner>
      )}
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        <Card>
          <b>Сколько раз приходят</b>
          {visitsOpt && <EChart option={visitsOpt} height={220} />}
        </Card>
        <Card>
          <b>Как давно были</b>
          {recencyOpt && <EChart option={recencyOpt} height={220} />}
        </Card>
      </div>
      <Card>
        <b>Сегменты</b>
        <DataTable
          rows={c.data.segments}
          rowKey={(s) => s.name}
          columns={[
            { key: 'n', header: 'Сегмент', primary: true, render: (s) => s.name },
            { key: 'c', header: 'Гостей', align: 'right', render: (s) => fmtNum(s.cards) },
            { key: 'r', header: 'Выручка, ₽', align: 'right', render: (s) => fmtKop(s.revenue) },
            { key: 's', header: 'Доля', align: 'right', render: (s) => fmtPct(s.sharePct) },
          ]}
        />
      </Card>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('guests'), ['Карта', 'Чеков', 'Выручка ₽', 'Средний чек ₽', 'Последний визит', 'Дней назад', 'Новый', 'Сегмент'], top.map((g) => [g.cardMasked, g.visits, g.revenue / 100, g.avgCheck / 100, fmtDateTime(g.lastAt), g.recencyDays, g.isNew ? 'да' : 'нет', g.segment]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={top}
        rowKey={(g) => g.cardId}
        columns={[
          { key: 'card', header: 'Карта', primary: true, render: (g) => g.cardMasked },
          { key: 'v', header: 'Чеков', align: 'right', render: (g) => fmtNum(g.visits) },
          { key: 'r', header: 'Выручка, ₽', align: 'right', render: (g) => fmtKop(g.revenue) },
          { key: 'a', header: 'Средний чек, ₽', align: 'right', hideOnPhone: true, render: (g) => fmtKop(g.avgCheck) },
          { key: 'l', header: 'Был', align: 'right', render: (g) => `${g.recencyDays} дн. назад` },
          { key: 'seg', header: 'Сегмент', render: (g) => g.segment },
        ]}
      />
    </div>
  )
}

/* ───────── Точки ───────── */

function StoresTab({ data, error }: { data: StoresResp | null; error: string }) {
  if (error) return <ErrorBox message={error} />
  if (!data) return <Spinner />
  return (
    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadCsv(csvName('stores'), ['Точка', 'Выручка ₽', 'Чеки', 'Средний чек ₽', 'Чашки'], data.rows.map((r) => [r.name, r.revenue / 100, r.checks, r.avgCheck / 100, r.cups]))}
        >
          Скачать CSV
        </Button>
      </div>
      <DataTable
        rows={data.rows}
        rowKey={(r) => r.uuid}
        columns={[
          { key: 'n', header: 'Точка', primary: true, render: (r) => r.name },
          { key: 'r', header: 'Выручка, ₽', align: 'right', render: (r) => fmtKop(r.revenue) },
          { key: 'c', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
          { key: 'a', header: 'Средний чек, ₽', align: 'right', render: (r) => fmtKop(r.avgCheck) },
          { key: 'u', header: 'Чашки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.cups) },
        ]}
      />
    </div>
  )
}

/* ───────── Качество данных ───────── */

function QualityTab({ q }: { q: string }) {
  const d = useReport<QualityResp>(`${B}/quality?${q}`)
  if (d.error) return <ErrorBox message={d.error} onRetry={d.reload} />
  if (!d.data) return <Spinner />
  const x = d.data
  return (
    <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'minmax(0, 1fr)' }}>
      <Card>Чеков в аналитике: <b>{fmtNum(x.receipts)}</b> из <b>{fmtNum(x.sourceDocs)}</b> документов кассы · покрытие {fmtPct(x.coveragePct)}</Card>
      {x.missingReceipts > 0 && <Banner tone="warn">Не хватает {x.missingReceipts} чеков — запустите дозаполнение (POST /api/admin/analytics/v2/backfill) или импорт из Эвотор Cloud.</Banner>}
      {x.receiptsWithoutLines > 0 && <Banner tone="warn">У {x.receiptsWithoutLines} чеков нет позиций: отчёт по меню неполный.</Banner>}
      <Card>Выручка по картам лояльности: {fmtKop(x.cardRevenueKop)} ₽ из {fmtKop(x.totalSellRevenueKop)} ₽ ({fmtPct(x.cardSharePct)})</Card>
      {x.cardExceedsTotal && <Banner tone="bad">Выручка по картам больше общей выручки — проверьте масштаб денег точки.</Banner>}
      <Card>Первый чек: {fmtDateTime(x.firstAt)} · последний: {fmtDateTime(x.lastAt)} · граница дня: {x.dayStartHour}:00</Card>
      <ReceiptsPanel q={`${q}&type=PAYBACK`} title="Возвраты периода" />
    </div>
  )
}
