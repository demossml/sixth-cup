import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { useSyncStores } from '../api/useStores'
import { fmtDateTime, fmtKop, fmtNum, fmtPct } from '../lib/format'
import { Button, Banner, Card, DataTable, Drawer, ErrorBox, KpiTile, Select, Skeleton, useToast } from '../ui/kit'
import { BottomSheet } from '../ui/BottomSheet'
import { ChartFrame } from '../analytics2/ChartFrame'
import { EChart } from '../analytics2/EChart'
import { hourlyOption } from '../analytics2/charts'
import { useBreakpoint } from '../analytics2/useBreakpoint'
import type { HourlyResp, LiveResp, ReceiptsResp } from '../analytics2/types'
import { alertRoute, goalProgressText, hourlyCsv, todayLabel } from './todayHelpers'
import ClientFunnelCard from '../components/ClientFunnelCard'

type FailedDoc = { docId: string; storeUuid: string; storeName: string; type: string; at: number; error: string }

export default function Today() {
  const [store, setStore] = useState('')
  const [polling, setPolling] = useState(false)
  const [hour, setHour] = useState<number | null>(null)
  const [metric, setMetric] = useState<'revenue' | 'checks' | 'cups' | 'avg_check'>('revenue')
  const [failedOpen, setFailedOpen] = useState(false)
  const nav = useNavigate()
  const toast = useToast()
  const bp = useBreakpoint()
  const { stores } = useSyncStores()
  const params = new URLSearchParams()
  if (store) params.set('stores', store)
  const q = params.toString()
  const live = useApi<LiveResp>(`/analytics/v2/live?${q}`, { refreshMs: 30_000 })
  const metricPath = metric === 'revenue' || !live.data ? null : `/analytics/v2/hourly?preset=today&compare=same_weekday_avg4&${q}&metric=${metric}`
  const hourlyMetric = useApi<HourlyResp>(metricPath)
  const d = live.data
  const openShifts = d?.cash.openShifts ?? (d?.cash.shift ? [d.cash.shift] : [])
  const hourly = metric === 'revenue' && d ? { ...d.hourly, meta: d.hourly.meta ?? d.meta } : hourlyMetric.data
  const hourlyError = metric === 'revenue' ? '' : hourlyMetric.error
  const hourlyLoading = metric !== 'revenue' && hourlyMetric.loading
  const day = d?.meta.range.from ?? ''
  const receipts = useApi<ReceiptsResp>(hour != null && day ? `/analytics/v2/receipts?preset=today&${q}&day=${encodeURIComponent(day)}&hour=${hour}` : null)
  const failed = useApi<{ docs: FailedDoc[] }>(failedOpen ? `/evotor/failed-docs?limit=50${store ? `&store=${encodeURIComponent(store)}` : ''}` : null)

  const poll = async () => {
    setPolling(true)
    try {
      await api('/evotor/poll', { method: 'POST' })
      toast.push('Опрос кассы запущен')
      live.reload()
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка опроса', 'bad')
    } finally { setPolling(false) }
  }
  const openAnalytics = (tab = 'overview', extra = '') => {
    const p = new URLSearchParams({ preset: 'today', tab })
    if (store) p.set('stores', store)
    nav(`/analytics?${p.toString()}${extra ? `&${extra}` : ''}`)
  }
  const hOpt = useMemo(() => (hourly ? hourlyOption(hourly, { mobile: bp === 'mobile', metric }) : null), [hourly, bp, metric])
  const hourRows = hourly?.hours ?? []
  const csv = hourly && day ? hourlyCsv(day, hourly.hours, hourly.compareHours) : undefined

  return (
    <section className="view is-active" data-view="today">
      <div className="page-head">
        <div>
          <h1>Сегодня</h1>
          <p className="page-sub">{todayLabel(d?.meta)} · живой пульт смены: деньги, гости, касса и склад</p>
        </div>
        <div className="head-actions">
          <Select aria-label="Точка" value={store} onChange={(e) => setStore(e.target.value)}>
            <option value="">Все точки</option>
            {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name ?? s.uuid.slice(0, 8)}</option>)}
          </Select>
          <Button variant="ghost" size="sm" onClick={() => live.reload()}>Обновить</Button>
          <Button variant="primary" size="sm" loading={polling} onClick={() => void poll()}>Опросить кассу</Button>
          <Button variant="secondary" size="sm" onClick={() => openAnalytics('peaks')}>Пики</Button>
          <Button variant="secondary" size="sm" onClick={() => openAnalytics('menu')}>Маржа</Button>
          <Button variant="secondary" size="sm" onClick={() => openAnalytics()}>Открыть аналитику →</Button>
        </div>
      </div>

      {live.error && <ErrorBox message={live.error} onRetry={live.reload} />}
      {live.loading && !d && <div className="kpi-grid">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>}
      {d && (
        <>
          <div className="today-meta">
            <span>Обновлено {fmtDateTime(d.meta.asOf)}</span>
            <span>День точки: {d.meta.timezone}, граница {d.meta.dayStartHour}:00</span>
            {d.store && <span>Точка: {d.store.name ?? d.store.uuid.slice(0, 8)}</span>}
            <span>Покрытие чеков: {fmtPct(d.meta.coverage.coveragePct)}</span>
          </div>

          <div className="kpi-grid today-kpis">
            <KpiTile
              label="Выручка сегодня"
              value={`${fmtKop(d.today.revenueKop)} ₽`}
              sub={`${goalProgressText(d.goal, d.today.revenueKop)}${d.today.compareRevenueKop == null ? ' · нет сравнения' : ` · ${d.today.compareLabel}: ${fmtKop(d.today.revenueKop - d.today.compareRevenueKop)} ₽`}`}
            />
            <KpiTile label="Чеки / средний чек" value={fmtNum(d.today.checks)} sub={`средний чек ${fmtKop(d.today.avgCheckKop)} ₽ · ${fmtNum(d.today.items)} поз.`} />
            <KpiTile label={`Валовая прибыль${d.today.marginComplete === false ? ' (неполная)' : ''}`} value={d.today.marginPct == null ? '—' : `${fmtKop(d.today.grossProfitKop)} ₽`} sub={d.today.marginComplete === false ? `покрытие ${fmtPct(d.today.costCoveragePct)} · без себестоимости ${fmtKop(d.today.marginUnpricedRevenueKop ?? 0)} ₽` : d.today.marginPct == null ? 'себестоимость неполная' : `маржа ${fmtPct(d.today.marginPct)} · покрытие ${fmtPct(d.today.costCoveragePct)}`} tone={d.today.marginPct == null || d.today.marginComplete === false ? 'warn' : 'ok'} />
            <KpiTile label="Гости / карта" value={fmtPct(d.guests.identifiedPct)} sub={`${fmtNum(d.guests.newCards)} новых · ${fmtNum(d.guests.returningCards)} вернувшихся`} />
            <KpiTile label="Очередь / предзаказы" value={fmtNum((d.queue?.activePreorders ?? 0) + (d.queue?.activeKitchen ?? 0))} sub={`просрочено: ${fmtNum(d.queue?.overdue ?? 0)}`} tone={(d.queue?.overdue ?? 0) > 0 ? 'bad' : 'neutral'} />
            <KpiTile label="Касса сейчас" value={openShifts.length > 1 ? `Открыто смен: ${openShifts.length}` : openShifts[0] ? `Смена ${openShifts[0].sessionNumber ?? '—'}` : 'Смена не открыта'} sub={`наличные ${fmtKop(d.cash.sales.cashKop)} ₽ · безнал ${fmtKop(d.cash.sales.cardKop + d.cash.sales.otherKop)} ₽`} tone={d.cash.alerts.length ? 'warn' : 'neutral'} />
          </div>

          <div className="today-alerts">
            {d.alerts.slice(0, 6).map((a, i) => (
              <Banner key={`${a.code}-${i}`} tone={a.level === 'bad' ? 'bad' : a.level === 'warn' ? 'warn' : 'neutral'}>
                <b>{a.title}.</b> {a.detail}{a.action ? <> <span className="muted">Что сделать: {a.action}</span></> : null}{' '}
                <Button variant="ghost" size="sm" onClick={() => nav(alertRoute(a, store))}>Открыть</Button>
              </Banner>
            ))}
            {d.health.failedDocs > 0 && (
              <Banner tone="bad">Ошибок документов: {d.health.failedDocs} · очередь outbox: {d.health.outboxPending}.{' '}
                <Button variant="ghost" size="sm" onClick={() => setFailedOpen(true)}>Показать документы</Button>
              </Banner>
            )}
          </div>

          <div className="today-cols">
            <div className="today-main">
              <div className="hourly-head">
                <span className="hourly-metric-label">Метрика графика</span>
                <Select aria-label="Метрика графика" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}>
                  <option value="revenue">Выручка</option>
                  <option value="checks">Чеки</option>
                  <option value="cups">Чашки</option>
                  <option value="avg_check">Средний чек</option>
                </Select>
              </div>
              <ChartFrame
                title="Выручка по часам"
                subtitle={`Пик: ${(hourly?.peakHours ?? []).map((h) => `${h}:00`).join(', ') || '—'} · простой: ${(hourly?.idleHours ?? []).map((h) => `${h}:00`).join(', ') || '—'} · обычно: ${hourly?.meta?.compare?.mode === 'same_weekday_avg4' ? 'среднее 4 недель' : 'сравнение'}`}
                ariaLabel="Выручка по часам"
                height={300}
                mobileHeight={230}
                loading={hourlyLoading}
                error={hourlyError}
                onRetry={() => hourlyMetric.reload()}
                csv={csv}
                table={(
                  <DataTable rows={hourRows} rowKey={(r) => String(r.hour)} columns={[
                    { key: 'h', header: 'Час', render: (r) => `${r.hour}:00` },
                    { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenueKop) },
                    { key: 'ch', header: 'Чеки', align: 'right', render: (r) => fmtNum(r.checks) },
                    { key: 'cups', header: 'Чашки', align: 'right', hideOnPhone: true, render: (r) => fmtNum(r.cups) },
                  ]} />
                )}
              >
                {hOpt && <EChart option={hOpt} height={bp === 'mobile' ? 230 : 300} ariaLabel="Выручка по часам" onPointClick={(p) => { if (p.dataIndex != null) setHour(hourRows[p.dataIndex]?.hour ?? null) }} />}
              </ChartFrame>

              <div className="today-two">
                <Card>
                  <div className="card-head"><div><div className="card-title">Топ сегодня</div><div className="card-sub">Выручка и маржа</div></div><div className="right"><button type="button" className="card-link" onClick={() => openAnalytics('menu')}>Меню →</button></div></div>
                  <div className="today-list">
                    {d.topProducts.length === 0 && <div className="muted">Нет продаж за сегодня</div>}
                    {d.topProducts.map((p) => (
                      <div className="today-row" key={p.key}><span className="truncate">{p.name}</span><span className="mono">{fmtKop(p.revenueKop)} ₽ · {fmtNum(p.qty)} шт</span></div>
                    ))}
                  </div>
                </Card>
                <Card>
                  <div className="card-head"><div><div className="card-title">Склад сейчас</div><div className="card-sub">Остатки и сигналы</div></div><div className="right"><button type="button" className="card-link" onClick={() => openAnalytics('stock')}>Склад →</button></div></div>
                  {!d.stock ? <div className="muted">Склад не настроен</div> : (
                    <div className="today-list">
                      <div className="today-row"><span>Дефицит</span><b>{fmtNum(d.stock.lowCount)}</b></div>
                      <div className="today-row"><span>Отрицательные остатки</span><b>{fmtNum(d.stock.negativeCount)}</b></div>
                      <div className="today-row"><span>Истекает скоро</span><b>{fmtNum(d.stock.expiringCount)}</b></div>
                      <div className="today-row"><span>Ошибки списания 24ч</span><b>{fmtNum(d.stock.writeoffFailed24h)}</b></div>
                    </div>
                  )}
                </Card>
              </div>
              <Card>
                <div className="card-head"><div><div className="card-title">Антитоп сегодня</div><div className="card-sub">Что продаётся слабее всего</div></div><div className="right"><button type="button" className="card-link" onClick={() => openAnalytics('menu')}>Меню →</button></div></div>
                <div className="today-list">
                  {(d.bottomProducts ?? []).length === 0 && <div className="muted">Нет данных</div>}
                  {(d.bottomProducts ?? []).map((p) => (
                    <div className="today-row" key={p.key}><span className="truncate">{p.name}</span><span className="mono">{fmtKop(p.revenueKop)} ₽ · {fmtNum(p.qty)} шт</span></div>
                  ))}
                </div>
              </Card>
            </div>

            <aside className="today-side">
              <Card>
                <div className="card-head"><div><div className="card-title">Касса и дисциплина</div><div className="card-sub">{openShifts.length > 1 ? `Открыто смен: ${openShifts.length} · ${openShifts.map((x) => x.storeName).filter(Boolean).join(', ')}` : openShifts[0] ? `Смена ${openShifts[0].sessionNumber ?? '—'} · ${openShifts[0].openedByName ?? 'сотрудник не указан'}` : 'Смена не открыта'}</div></div><div className="right"><button type="button" className="card-link" onClick={() => openAnalytics('cash')}>Касса →</button></div></div>
                <div className="today-list">
                  <div className="today-row"><span>Наличные</span><b>{fmtKop(d.cash.sales.cashKop)} ₽</b></div>
                  <div className="today-row"><span>Безнал / прочее</span><b>{fmtKop(d.cash.sales.cardKop + d.cash.sales.otherKop)} ₽</b></div>
                  <div className="today-row"><span>Возвраты</span><b>{fmtKop(d.cash.refunds.totalKop)} ₽</b></div>
                  <div className="today-row"><span>Выплаты</span><b>{fmtKop(d.cash.cashOutcomeKop)} ₽</b></div>
                  <div className="today-row"><span>Остаток при закрытии</span><b>{d.cash.shift?.cashCloseKop == null ? '—' : `${fmtKop(d.cash.shift.cashCloseKop)} ₽`}</b></div>
                  <div className="today-row"><span>Расхождение</span><b>{d.cash.shift?.discrepancyKop == null ? (d.cash.shift?.openingFloatKop == null ? 'нет остатка на начало' : '—') : `${fmtKop(d.cash.shift.discrepancyKop)} ₽`}</b></div>
                  {d.cash.payouts.slice(0, 2).map((o) => <div className="today-row" key={o.docId}><span className="truncate">Выплата: {o.receiver ?? 'получатель не указан'}</span><span className="mono">{fmtKop(Math.abs(o.totalKop))} ₽</span></div>)}
                </div>
              </Card>
              <Card>
                <div className="card-head"><div><div className="card-title">Последние операции</div><div className="card-sub">Касса и выплаты</div></div></div>
                <div className="today-list">
                  {d.lastOps.length === 0 && <div className="muted">Операций пока нет</div>}
                  {d.lastOps.map((o) => (
                    <div className="today-row" key={o.docId}><span className="truncate">{o.type === 'CASH_OUTCOME' ? `Выплата ${o.receiver ?? ''}` : o.type === 'PAYBACK' ? 'Возврат' : o.type === 'SELL' ? 'Продажа' : o.type}</span><span className="mono">{fmtKop(Math.abs(o.totalKop))} ₽ · {new Date(o.occurredAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span></div>
                  ))}
                </div>
              </Card>
              <Card>
                <div className="card-head"><div><div className="card-title">Требует внимания</div><div className="card-sub">{d.alerts.length ? `${d.alerts.length} сигнал(ов)` : 'Всё спокойно'}</div></div></div>
                <div className="today-list">
                  {d.alerts.length === 0 && <div className="muted">Критичных сигналов нет</div>}
                  {d.alerts.slice(0, 6).map((a, i) => <div className="today-row" key={i}><span>{a.title}</span><Button variant="ghost" size="sm" onClick={() => nav(alertRoute(a, store))}>→</Button></div>)}
                </div>
              </Card>
            </aside>
          </div>

          <BottomSheet open={hour != null} title={hour == null ? 'Час' : `Час ${String(hour).padStart(2, '0')}:00`} onClose={() => setHour(null)}>
            {hour != null && (() => {
              const cur = hourly?.hours.find((x) => x.hour === hour)
              const cmp = hourly?.compareHours?.find((x) => x.hour === hour)
              const rs = receipts.data?.rows ?? []
              return (
                <div className="today-hour-detail">
                  <div className="today-row"><span>Выручка</span><b>{fmtKop(cur?.revenueKop)} ₽</b></div>
                  <div className="today-row"><span>Чеки</span><b>{fmtNum(cur?.checks)}</b></div>
                  <div className="today-row"><span>Средний чек</span><b>{fmtKop(cur?.avgCheckKop)} ₽</b></div>
                  <div className="today-row"><span>Чашки</span><b>{fmtNum(cur?.cups)}</b></div>
                  {cmp && <div className="today-row"><span>Обычно в этот час</span><b>{fmtKop(cmp.revenueKop)} ₽</b></div>}
                  {receipts.error && <ErrorBox message={receipts.error} />}
                  {rs.slice(0, 5).map((r) => <div className="today-row" key={`${r.storeUuid}-${r.docId}`}><span>{r.type} {new Date(r.closedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</span><b>{fmtKop(r.netKop)} ₽</b></div>)}
                  {!receipts.loading && rs.length === 0 && <div className="muted">Чеков в этот час нет</div>}
                  <Button variant="secondary" size="sm" onClick={() => { setHour(null); openAnalytics('overview', `hour=${hour}`) }}>Открыть в аналитике →</Button>
                </div>
              )
            })()}
          </BottomSheet>

          <Drawer open={failedOpen} onClose={() => setFailedOpen(false)} title="Упавшие документы">
            {failed.error && <ErrorBox message={failed.error} onRetry={failed.reload} />}
            {failed.loading && !failed.data ? <Skeleton className="h-24" /> : failed.data ? (
              <DataTable rows={failed.data.docs} rowKey={(r) => `${r.storeUuid}-${r.docId}`} columns={[
                { key: 'd', header: 'Документ', primary: true, render: (r) => `${r.type} · ${r.docId.slice(0, 8)}` },
                { key: 's', header: 'Точка', render: (r) => r.storeName },
                { key: 't', header: 'Время', render: (r) => fmtDateTime(r.at) },
                { key: 'e', header: 'Ошибка', render: (r) => r.error },
              ]} />
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => { setFailedOpen(false); nav('/operations') }}>Открыть «Операции» →</Button>
          </Drawer>
        </>
      )}
      <ClientFunnelCard />
    </section>
  )
}
