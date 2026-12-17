import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useReport } from '../useReport'
import { Button, Card, ErrorBox, Select, Spinner, useToast } from '../../ui/kit'
import { fmtKop, fmtNum, fmtPct } from '../../lib/format'
import { downloadCsv, csvName } from '../../lib/csv'
import { EChart } from '../EChart'
import { useBreakpoint } from '../useBreakpoint'
import type { PeakDayResp, PeaksCell, PeaksResp } from '../types'

const B = '/analytics/v2'
const DOWS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const metrics = [
  ['revenue', 'Деньги'], ['cups', 'Чашки'], ['profit', 'Маржа'], ['checks', 'Чеки'], ['repeat', 'Повторные'],
] as const
type Metric = typeof metrics[number][0]

export default function PeaksTab({ q }: { q: string }) {
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const { push } = useToast()
  const [grain, setGrain] = useState<'hour' | '30m'>('hour')
  const [mode, setMode] = useState<'avg' | 'sum'>('avg')
  const [metric, setMetric] = useState<Metric>('revenue')
  const [breakMinutes, setBreakMinutes] = useState<30 | 45 | 60>(30)
  const [showForecast, setShowForecast] = useState(false)
  const [showBreaks, setShowBreaks] = useState(false)
  const [dow, setDow] = useState<number | null>(null)
  const [chartDow, setChartDow] = useState(0)
  const [cell, setCell] = useState<PeaksCell | null>(null)
  const [cellDates, setCellDates] = useState<{ date: string; revenue: number; checks: number }[]>([])
  const [date, setDate] = useState<string | null>(null)
  const [day, setDay] = useState<PeakDayResp | null>(null)
  const [dayErr, setDayErr] = useState<string | null>(null)
  const [series, setSeries] = useState({ revenue: true, cups: true, profit: true })
  const selectedStores = (new URLSearchParams(q).get('stores') ?? '').split(',').filter(Boolean)
  const oneStore = selectedStores.length === 1
  const m = useReport<PeaksResp>(oneStore ? `${B}/peaks?${q}&grain=${grain}&mode=${mode}&breakMinutes=${breakMinutes}` : null)

  useEffect(() => { setDow(null); setCell(null); setCellDates([]); setDate(null); setDay(null); setDayErr(null) }, [q, grain, mode, breakMinutes])

  const cells = useMemo(() => { const map = new Map<string, PeaksCell>(); for (const c of m.data?.cells ?? []) map.set(`${c.dow}|${c.slot}`, c); return map }, [m.data])
  const slots = m.data?.slots ?? (grain === '30m' ? 48 : 24)
  const max = useMemo(() => Math.max(1, ...(m.data?.cells ?? []).filter((c) => c.open).map((c) => Math.abs(valueOf(c, metric)))), [m.data, metric])
  const selectedDow = dow != null ? m.data?.weekdays.find((w) => w.dow === dow) : null

  const openDate = async (d: string) => {
    setDate(d); setDay(null); setDayErr(null)
    try { setDay(await api<PeakDayResp>(`/analytics/v2/peaks/day?${q}&date=${encodeURIComponent(d)}&grain=${grain}`)) }
    catch (e) { setDayErr(e instanceof Error ? e.message : 'Не удалось загрузить день') }
  }
  const openCell = async (c: PeaksCell) => {
    setDow(c.dow); setCell(c); setCellDates([])
    try {
      const r = await api<{ dates: { date: string; revenue: number; checks: number }[] }>(`/analytics/v2/peaks/cell?${q}&dow=${c.dow}&slot=${c.slot}&grain=${grain}`)
      setCellDates(r.dates)
    } catch { /* detail optional */ }
  }
  const csv = () => {
    if (!m.data) return
    downloadCsv(csvName('peaks'), ['День', 'Слот', 'Открыт', 'Выручка, ₽', 'Чеки', 'Чашки', 'Прибыль, ₽', 'Маржа, %', 'В графике', 'Нужно', 'Статус', 'Повторные, %'], m.data.cells.map((c) => [DOWS[c.dow], c.label, c.open ? 'да' : 'нет', c.revenue / 100, c.checks, c.cups, c.profit == null ? '' : c.profit / 100, c.marginPct ?? '', c.scheduledStaff, c.recommendedStaff, c.staffStatus, c.repeatPct ?? '']))
    push('CSV готов')
  }

  const chartCells = useMemo(() => {
    if (!m.data) return []
    const d = dow ?? chartDow
    return m.data.cells.filter((c) => c.dow === d && c.open)
  }, [m.data, dow, chartDow])
  const chartOption = useMemo(() => {
    const labels = chartCells.map((c) => c.label)
    const seriesList: Record<string, unknown>[] = []
    if (series.revenue) seriesList.push({ name: 'Выручка', type: 'line', smooth: true, data: chartCells.map((c) => Math.round(c.avgRevenue / 100)), yAxisIndex: 0 })
    if (series.profit) seriesList.push({ name: 'Маржа', type: 'line', smooth: true, data: chartCells.map((c) => (c.profit == null ? null : Math.round(c.avgRevenue ? c.profit / 100 : 0))), yAxisIndex: 0 })
    if (series.cups) seriesList.push({ name: 'Чашки', type: 'line', smooth: true, data: chartCells.map((c) => c.cups), yAxisIndex: 1 })
    return { tooltip: { trigger: 'axis' }, legend: { top: 0 }, grid: { left: 42, right: 42, top: 32, bottom: 26 }, xAxis: { type: 'category', data: labels }, yAxis: [{ type: 'value', name: '₽' }, { type: 'value', name: 'ед.' }], series: seriesList }
  }, [chartCells, series])

  return (
    <div className="an2-print-report" style={{ display: 'grid', gap: 12 }}>
      <Card>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontWeight: 700 }}>Пики продаж по дням недели и часам</div>
            <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Среднее на открытую дату · с маской часов работы · клик по дню/дате/клетке раскрывает детали</div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {metrics.map(([k, label]) => <button key={k} type="button" style={chip(metric === k)} onClick={() => setMetric(k)}>{label}</button>)}
            <Select value={grain} onChange={(e) => setGrain(e.target.value as 'hour' | '30m')} style={{ width: 'auto' }}><option value="hour">по часам</option><option value="30m">30 минут</option></Select>
            <Select value={mode} onChange={(e) => setMode(e.target.value as 'avg' | 'sum')} style={{ width: 'auto' }}><option value="avg">среднее</option><option value="sum">сумма</option></Select>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={showBreaks} onChange={(e) => setShowBreaks(e.target.checked)} /> перерывы на обед
            </label>
            <Select aria-label="Длительность перерыва" value={breakMinutes} onChange={(e) => setBreakMinutes(Number(e.target.value) as 30 | 45 | 60)} style={{ width: 'auto' }}><option value={30}>перерыв 30м</option><option value={45}>45м</option><option value={60}>60м</option></Select>
            <Button size="sm" variant="secondary" onClick={() => setShowForecast((v) => !v)}>{showForecast ? 'Скрыть прогноз' : 'Прогноз недели'}</Button>
            <Button size="sm" variant="secondary" onClick={csv}>CSV</Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>Печать</Button>
          </div>
        </div>
        {m.data && <div style={{ marginTop: 8, fontSize: 11, color: 'var(--c-fg-muted)' }}>Открытые дни: {m.data.occurrencesBasis === 'unknown' ? 'по продажам (часы работы не заданы)' : m.data.occurrencesBasis} · открытых дат: {m.data.coverageDays}{m.data.smallSample ? ' · мало данных (меньше 4 дат по некоторым дням)' : ''}</div>}
      </Card>
      {!oneStore && <Card><div style={{ fontSize: 13 }}>Пики продаж считаются по одной точке. Выберите одну точку в фильтре выше.</div></Card>}
      {oneStore && m.error && <ErrorBox message={m.error} />}
      {oneStore && !m.data && !m.error && <Card><Spinner /></Card>}
      {m.data && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <Kpi label="Выручка за период" value={`${fmtKop(m.data.periodTotals.revenueKop)} ₽`} />
            <Kpi label="Чеки за период" value={fmtNum(m.data.periodTotals.checks)} />
            <Kpi label="Чашки за период" value={fmtNum(m.data.periodTotals.cups)} />
            <Kpi label="Средний чек" value={`${fmtKop(m.data.periodTotals.avgCheckKop)} ₽`} />
            <Kpi label="Валовая прибыль" value={m.data.periodTotals.grossProfitKop == null ? 'нет себестоимости' : `${fmtKop(m.data.periodTotals.grossProfitKop)} ₽`} />
          </div>
          {mobile ? (
            <Card>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {DOWS.map((label, d) => <button key={d} type="button" style={chip(dow === d)} onClick={() => setDow(d)}>{label}</button>)}
              </div>
              <div style={{ display: 'grid', gap: 4, maxHeight: 460, overflowY: 'auto' }}>
                {(dow == null ? [] : m.data.cells.filter((c) => c.dow === dow && (c.open || c.revenue !== 0))).map((c) => (
                  <button key={c.slot} type="button" onClick={() => void openCell(c)} style={dateRow}>
                    <b>{c.label}</b><span>{c.open ? `${fmtKop(c.revenue)} ₽ · ${fmtNum(c.checks)} чек. · ${fmtNum(c.cups)} ч.` : 'закрыто'}</span>
                    <span style={{ color: c.isPeak ? 'var(--an2-peak)' : c.isLow ? 'var(--an2-low)' : 'var(--c-fg-muted)' }}>{c.isPeak ? 'пик' : c.isLow ? 'спад' : ''}</span>
                  </button>
                ))}
                {dow == null && <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Выберите день недели.</div>}
              </div>
            </Card>
          ) : (
            <Card>
              <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
                <div style={{ display: 'grid', gridTemplateColumns: `56px repeat(${slots}, minmax(24px, 1fr))`, minWidth: slots === 48 ? 1100 : 760, gap: 2 }}>
                  <div />
                  {Array.from({ length: slots }, (_, s) => <div key={s} style={{ fontSize: 9, color: 'var(--c-fg-muted)', textAlign: 'center' }}>{s % (grain === '30m' ? 2 : 1) === 0 ? slotText(s, grain) : ''}</div>)}
                  {DOWS.map((label, d) => <Row key={d} d={d} label={label} slots={slots} cells={cells} metric={metric} max={max} onDow={() => setDow(d)} onCell={(c) => void openCell(c)} selectedDow={dow} />)}
                </div>
              </div>
            </Card>
          )}
          {showBreaks && (
            <Card>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 700 }}>Рекомендация перерывов на обед · {breakMinutes} мин</div>
                  <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Выбрано по истории за период фильтра: меньше всего продаж + есть запас сотрудников в графике</div>
                </div>
                {selectedDow && <div style={{ fontSize: 12 }}><b>{selectedDow.label}</b></div>}
              </div>
              <div style={{ marginTop: 10, display: 'grid', gap: 8, gridTemplateColumns: mobile ? '1fr' : 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                {m.data.weekdays.map((w) => {
                  const best = w.recommendedBreaks[0]
                  const fallback = w.lowWindows[0]
                  return (
                    <button key={w.dow} type="button" onClick={() => setDow(w.dow)} style={{ textAlign: 'left', border: `1px solid ${dow === w.dow ? 'var(--an2-accent)' : 'var(--an2-line)'}`, background: dow === w.dow ? 'var(--an2-accent-bg)' : '#fff', borderRadius: 10, padding: 10, cursor: 'pointer' }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{w.label}</div>
                      {best ? (
                        <>
                          <div style={{ fontSize: 15, fontWeight: 700, marginTop: 3 }}>{best.startLabel}–{best.endLabel}</div>
                          <div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{best.minutes} мин · в среднем {fmtKop(best.avgRevenue)} ₽ за слот · в графике {best.staffAvailable}</div>
                          <div style={{ fontSize: 11, color: 'var(--an2-peak)', marginTop: 3 }}>лучшее окно по истории</div>
                        </>
                      ) : fallback ? (
                        <>
                          <div style={{ fontSize: 13, fontWeight: 600, marginTop: 3 }}>{fallback.startLabel}–{fallback.endLabel}</div>
                          <div style={{ fontSize: 11, color: 'var(--an2-warn)' }}>есть окно, но {fallback.reason}</div>
                        </>
                      ) : <div style={{ fontSize: 11, color: 'var(--c-fg-muted)', marginTop: 4 }}>нет подходящего окна</div>}
                    </button>
                  )
                })}
              </div>
              {selectedDow && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--an2-line)' }}>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{selectedDow.label}: варианты перерыва по {breakMinutes} мин</div>
                  {selectedDow.recommendedBreaks.length > 0 ? (
                    <div style={{ display: 'grid', gap: 5, marginTop: 6 }}>
                      {selectedDow.recommendedBreaks.slice(0, 5).map((w, i) => (
                        <div key={`${w.startSlot}-${w.endSlot}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', fontSize: 12, padding: '5px 8px', borderRadius: 8, background: i === 0 ? 'var(--an2-peak-bg)' : 'var(--c-bg-subtle, #f7f8fa)' }}>
                          <span><b>{w.startLabel}–{w.endLabel}</b> · {w.minutes} мин</span>
                          <span>средняя выручка {fmtKop(w.avgRevenue)} ₽ за слот · сотрудников в графике {w.staffAvailable}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', marginTop: 6 }}>
                      Нет окна без риска. Попробуйте другую длительность или период.
                      {selectedDow.lowWindows.length > 0 && <> Ближайшее окно: {selectedDow.lowWindows.slice(0, 3).map((w) => `${w.startLabel}–${w.endLabel} (${w.reason})`).join('; ')}</>}
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}
          <Card>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ fontWeight: 700 }}>Сравнение линий · {DOWS[dow ?? chartDow]}</div>
                <Select aria-label="День недели для графика" value={dow ?? chartDow} onChange={(e) => { const d = Number(e.target.value); setChartDow(d); setDow(d) }} style={{ width: 'auto' }}>
                  {DOWS.map((label, i) => <option key={i} value={i}>{label}</option>)}
                </Select>
              </div>
              <div style={{ display: 'flex', gap: 10, fontSize: 12 }}>
                {(['revenue', 'profit', 'cups'] as const).map((k) => <label key={k}><input type="checkbox" checked={series[k]} onChange={(e) => setSeries((s) => ({ ...s, [k]: e.target.checked }))} /> {k === 'revenue' ? 'Деньги' : k === 'profit' ? 'Маржа' : 'Чашки'}</label>)}
              </div>
            </div>
            {chartOption.series.length > 0 ? <EChart option={chartOption} height={mobile ? 240 : 300} ariaLabel="Сравнение выручки, чашек и маржи" /> : <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', marginTop: 8 }}>Включите хотя бы одну линию.</div>}
          </Card>
          {selectedDow && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: mobile ? '1fr' : 'minmax(0, 1.1fr) minmax(0, 1fr)' }}>
              <Card>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ fontWeight: 700 }}>{selectedDow.label}: даты за период</div>
                  <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>открытых дат: {selectedDow.occurrences}</div>
                </div>
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--c-fg-muted)' }}>Пики: {selectedDow.peakSlots.map((s) => slotText(s, grain)).join(', ') || '—'}{selectedDow.recommendedBreaks.length > 0 && <> · перерывы: {selectedDow.recommendedBreaks.slice(0, 3).map((w) => `${w.startLabel}-${w.endLabel}`).join(', ')}</>}</div>
                {selectedDow.shortageSlots.length > 0 && <div style={{ marginTop: 4, fontSize: 12, color: 'var(--an2-warn)' }}>Не хватает сотрудников: {selectedDow.shortageSlots.map((s) => slotText(s, grain)).join(', ')}</div>}
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', display: 'grid', gap: 4 }}>
                  {selectedDow.dates.map((r) => (
                    <button key={r.date} type="button" onClick={() => void openDate(r.date)} style={{ ...dateRow, borderColor: date === r.date ? 'var(--an2-accent)' : 'var(--an2-line)' }}>
                      <b>{new Date(`${r.date}T12:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', day: '2-digit', month: 'short' })}</b>
                      <span>{r.checks} чек. · {fmtKop(r.revenue)} ₽ · {r.revenue === 0 ? 'нет продаж' : `пик ${r.peakSlot != null ? slotText(r.peakSlot, grain) : '—'}`}</span>
                      <span style={{ color: (r.deviationPct ?? 0) >= 0 ? 'var(--an2-peak)' : 'var(--an2-low)' }}>{r.deviationPct == null ? '' : `${r.deviationPct > 0 ? '+' : ''}${r.deviationPct}%`}</span>
                    </button>
                  ))}
                </div>
              </Card>
              <Card>
                {cell ? <CellDetail c={cell} grain={grain} dates={cellDates} /> : <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Кликните по часу, чтобы увидеть деталь.</div>}
                {date && (
                  <div style={{ marginTop: 12, borderTop: '1px solid var(--c-line)', paddingTop: 10 }}>
                    <div style={{ fontWeight: 700 }}>День {date}</div>
                    {dayErr && <div style={{ color: 'var(--an2-low)', fontSize: 12 }}>{dayErr}</div>}
                    {!day && !dayErr && <Spinner />}
                    {day && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12 }}><span>Выручка: <b>{fmtKop(day.peaks.periodTotals.revenueKop)} ₽</b></span><span>Чеков: <b>{day.peaks.periodTotals.checks}</b></span><span>Чашек: <b>{day.peaks.periodTotals.cups}</b></span></div>
                        <div style={{ marginTop: 8, maxHeight: 170, overflow: 'auto' }}>
                          {day.peaks.cells.filter((c) => c.dow === (selectedDow?.dow ?? 0) && c.revenue !== 0).map((c) => <div key={c.slot} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '2px 0' }}><span>{c.label}</span><span>{fmtKop(c.revenue)} ₽ · {fmtNum(c.checks)} чек.</span></div>)}
                        </div>
                        {day.topProducts.length > 0 && <div style={{ marginTop: 8, fontSize: 12 }}><b>Топ товаров:</b> {day.topProducts.slice(0, 5).map((p) => `${p.name} (${fmtKop(p.revenue)} ₽)`).join(', ')}</div>}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            </div>
          )}
          {showForecast && (
            <Card>
              <div style={{ fontWeight: 700 }}>Прогноз следующей недели</div>
              <div style={{ fontSize: 12, color: 'var(--c-fg-muted)', margin: '4px 0 8px' }}>Среднее по последним до 4 открытым датам каждого дня недели.</div>
              <div style={{ display: 'grid', gap: 6 }}>
                {DOWS.map((label, d) => {
                  const rows = m.data!.forecast.filter((f) => f.dow === d)
                  const total = rows.reduce((s, f) => s + f.revenueKop, 0)
                  const weeks = Math.max(0, ...rows.map((f) => f.weeksUsed))
                  const conf = weeks >= 4 ? 'высокая' : weeks >= 2 ? 'средняя' : 'низкая'
                  return <div key={d} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span>{label} <span style={{ color: 'var(--c-fg-muted)' }}>· {weeks} нед.</span></span><span><b>{fmtKop(total)} ₽</b> · уверенность: {conf}</span></div>
                })}
              </div>
            </Card>
          )}
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: mobile ? '1fr' : 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            {m.data.weekdays.map((w) => (
              <Card key={w.dow}>
                <div style={{ fontWeight: 700 }}>{w.label} <span style={{ fontWeight: 400, color: 'var(--c-fg-muted)', fontSize: 11 }}>· {w.occurrences} дат</span></div>
                <div style={{ fontSize: 12, marginTop: 4 }}>Средняя выручка: <b>{fmtKop(w.avgRevenue)} ₽</b></div>
                <div style={{ fontSize: 12 }}>Пики: {w.peakSlots.map((s) => slotText(s, grain)).join(', ') || '—'}</div>
                <div style={{ fontSize: 12 }}>Средний чек: {fmtKop(w.avgCheck)} ₽</div>
                <div style={{ fontSize: 11, color: 'var(--c-fg-muted)', marginTop: 4 }}>Перерывы: {w.recommendedBreaks.slice(0, 2).map((x) => `${x.startLabel}-${x.endLabel}`).join(', ') || '—'}</div>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Row({ d, label, slots, cells, metric, max, onDow, onCell, selectedDow }: { d: number; label: string; slots: number; cells: Map<string, PeaksCell>; metric: Metric; max: number; onDow: () => void; onCell: (c: PeaksCell) => void; selectedDow: number | null }) {
  return <><button type="button" onClick={onDow} style={{ border: 0, background: selectedDow === d ? 'var(--an2-accent-bg)' : 'transparent', cursor: 'pointer', fontWeight: 700, fontSize: 12, color: 'var(--an2-ink)', textAlign: 'left', padding: '0 4px' }}>{label}</button>
    {Array.from({ length: slots }, (_, s) => {
      const c = cells.get(`${d}|${s}`)
      if (!c) return <div key={s} style={{ height: 28, borderRadius: 4, background: '#f5f6f8' }} />
      const v = valueOf(c, metric), alpha = Math.min(1, Math.abs(v) / max)
      const negProfit = metric === 'profit' && v < 0
      const bg = !c.open ? 'var(--an2-cell-closed)' : c.costMissing && metric === 'profit' ? '#d1d5db' : negProfit ? `rgba(189,75,75,${0.18 + alpha * 0.65})` : c.isPeak ? `rgba(27,143,90,${0.18 + alpha * 0.72})` : c.isLow ? `rgba(189,75,75,${0.12 + alpha * 0.3})` : `rgba(47,107,255,${0.08 + alpha * 0.5})`
      const aria = c.open ? `${label} ${c.label}: выручка ${fmtKop(c.revenue)} ₽, чеков ${fmtNum(c.checks)}, чашек ${fmtNum(c.cups)}, маржа ${c.marginPct == null ? 'нет данных' : `${c.marginPct}%`}${c.isPeak ? `, пик ${c.peakRank}` : c.isLow ? ', спад' : ''}` : `${label} ${c.label}: закрыто`
      return <button key={s} type="button" aria-label={aria} title={aria} onClick={() => onCell(c)} style={{ height: 36, minWidth: 30, border: 0, borderRadius: 4, cursor: 'pointer', background: bg, color: alpha > 0.55 && c.open ? '#fff' : 'var(--an2-ink)', fontSize: 10, padding: 0 }}>{c.isPeak ? c.peakRank : c.isLow ? '↓' : c.open ? '' : '×'}</button>
    })}
  </>
}
function CellDetail({ c, grain, dates }: { c: PeaksCell; grain: 'hour' | '30m'; dates: { date: string; revenue: number; checks: number }[] }) {
  return <div>
    <div style={{ fontWeight: 700 }}>{DOWS[c.dow]}, {c.label} {c.open ? '' : '· закрыто'}</div>
    <div style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 13 }}>
      <RowLine label="Выручка" value={`${fmtKop(c.revenue)} ₽`} /><RowLine label="Чеки" value={fmtNum(c.checks)} /><RowLine label="Чашки" value={fmtNum(c.cups)} /><RowLine label="Средний чек" value={`${fmtKop(c.avgCheck)} ₽`} />
      <RowLine label="Прибыль / маржа" value={c.costMissing ? 'нет себестоимости' : c.profit == null ? '—' : `${fmtKop(c.profit)} ₽ · ${c.marginPct == null ? '—' : fmtPct(c.marginPct)}`} />
      <RowLine label="Повторные визиты" value={c.repeatPct == null ? '—' : `${fmtPct(c.repeatPct)} (${c.repeatReceipts}/${c.receiptsWithCard})`} />
      <RowLine label="Сотрудники: нужно / в графике" value={`${c.recommendedStaff} / ${c.scheduledStaff}${c.staffGap > 0 ? ` · не хватает ${c.staffGap}` : c.staffGap < 0 ? ` · запас ${-c.staffGap}` : ''}`} />
      <RowLine label="Дат в расчёте" value={String(c.occurrences)} />
    </div>
    <div style={{ marginTop: 8, fontSize: 11, color: 'var(--c-fg-muted)' }}>{c.isPeak ? `Пик #${c.peakRank}` : c.isLow ? 'Мёртвый час — можно ставить перерыв' : c.open ? 'Обычная активность' : 'Точка закрыта'}</div>
    {dates.length > 0 && <div style={{ marginTop: 8, maxHeight: 110, overflow: 'auto', fontSize: 11 }}>{dates.slice(0, 8).map((d) => <div key={d.date} style={{ display: 'flex', justifyContent: 'space-between' }}><span>{d.date}</span><span>{fmtKop(d.revenue)} ₽ · {d.checks} чек.</span></div>)}</div>}
  </div>
}
function RowLine({ label, value }: { label: string; value: string }) { return <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ color: 'var(--c-fg-muted)' }}>{label}</span><b style={{ textAlign: 'right' }}>{value}</b></div> }
function Kpi({ label, value }: { label: string; value: string }) { return <Card><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{label}</div><div style={{ fontWeight: 700, fontSize: 18 }}>{value}</div></Card> }
function valueOf(c: PeaksCell, metric: Metric): number { return metric === 'revenue' ? c.revenue : metric === 'cups' ? c.cups : metric === 'checks' ? c.checks : metric === 'repeat' ? (c.repeatPct ?? 0) : (c.profit ?? 0) }
function slotText(slot: number, grain: 'hour' | '30m'): string { return grain === 'hour' ? `${String(slot).padStart(2, '0')}:00` : `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}` }
const chip = (on: boolean) => ({ border: on ? '1px solid var(--an2-accent)' : '1px solid var(--c-line)', background: on ? 'var(--an2-accent-bg)' : '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' })
const dateRow = { display: 'grid', gridTemplateColumns: '1.1fr 2fr auto', gap: 8, alignItems: 'center', textAlign: 'left' as const, border: '1px solid var(--an2-line)', background: '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' }
