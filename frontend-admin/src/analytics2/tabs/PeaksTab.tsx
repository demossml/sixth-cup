import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useReport } from '../useReport'
import { Button, Card, ErrorBox, Select, Spinner } from '../../ui/kit'
import { fmtKop, fmtNum, fmtPct } from '../../lib/format'
import type { PeakDayResp, PeaksCell, PeaksResp } from '../types'

const B = '/analytics/v2'
const DOWS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const metrics = [
  ['revenue', 'Деньги'], ['cups', 'Чашки'], ['profit', 'Маржа'], ['checks', 'Чеки'],
] as const

export default function PeaksTab({ q }: { q: string }) {
  const [grain, setGrain] = useState<'hour' | '30m'>('hour')
  const [mode, setMode] = useState<'avg' | 'sum'>('avg')
  const [metric, setMetric] = useState<'revenue' | 'cups' | 'profit' | 'checks'>('revenue')
  const [dow, setDow] = useState<number | null>(null)
  const [cell, setCell] = useState<PeaksCell | null>(null)
  const [date, setDate] = useState<string | null>(null)
  const [day, setDay] = useState<PeakDayResp | null>(null)
  const [dayErr, setDayErr] = useState<string | null>(null)
  const m = useReport<PeaksResp>(`${B}/peaks?${q}&peakGrain=${grain}&mode=${mode}`)

  useEffect(() => { setDow(null); setCell(null); setDate(null); setDay(null); setDayErr(null) }, [q, grain, mode])

  const cells = useMemo(() => {
    const map = new Map<string, PeaksCell>()
    for (const c of m.data?.cells ?? []) map.set(`${c.dow}|${c.slot}`, c)
    return map
  }, [m.data])
  const slots = m.data?.slots ?? (grain === '30m' ? 48 : 24)
  const max = useMemo(() => Math.max(1, ...(m.data?.cells ?? []).map((c) => valueOf(c, metric))), [m.data, metric])
  const selectedDow = dow != null ? m.data?.weekdays.find((w) => w.dow === dow) : null

  const openDate = async (d: string) => {
    setDate(d); setDay(null); setDayErr(null)
    try {
      const res = await api<PeakDayResp>(`/analytics/v2/peaks/day?${q}&date=${encodeURIComponent(d)}&peakGrain=${grain}`)
      setDay(res)
    } catch (e) { setDayErr(e instanceof Error ? e.message : 'Не удалось загрузить день') }
  }
  const metricLabel = (c: PeaksCell) => metric === 'revenue' ? `${fmtKop(c.revenue)} ₽` : metric === 'cups' ? `${fmtNum(c.cups)} ч.` : metric === 'checks' ? fmtNum(c.checks) : `${fmtKop(c.profit)} ₽`

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Card>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontWeight: 700 }}>Пики продаж по дням недели и часам</div>
            <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Среднее на один день недели · кликните по строке для дат, поченке для деталей</div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {metrics.map(([k, label]) => (
              <button key={k} type="button" className={metric === k ? 'on' : ''} style={chip(metric === k)} onClick={() => setMetric(k)}>{label}</button>
            ))}
            <Select value={grain} onChange={(e) => setGrain(e.target.value as 'hour' | '30m')} style={{ width: 'auto' }}>
              <option value="hour">по часам</option><option value="30m">30 минут</option>
            </Select>
            <Select value={mode} onChange={(e) => setMode(e.target.value as 'avg' | 'sum')} style={{ width: 'auto' }}>
              <option value="avg">среднее</option><option value="sum">сумма</option>
            </Select>
          </div>
        </div>
      </Card>
      {m.error && <ErrorBox message={m.error} />}
      {!m.data && !m.error && <Card><Spinner /></Card>}
      {m.data && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <Kpi label="Выручка" value={`${fmtKop(m.data.totals.revenue)} ₽`} />
            <Kpi label="Чеки" value={fmtNum(m.data.totals.checks)} />
            <Kpi label="Чашки" value={fmtNum(m.data.totals.cups)} />
            <Kpi label="Средний чек" value={`${fmtKop(m.data.totals.avgCheck)} ₽`} />
          </div>
          <Card>
            <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
              <div style={{ display: 'grid', gridTemplateColumns: `56px repeat(${slots}, minmax(24px, 1fr))`, minWidth: slots === 48 ? 1100 : 760, gap: 2 }}>
                <div />
                {Array.from({ length: slots }, (_, s) => (
                  <div key={s} style={{ fontSize: 9, color: 'var(--c-fg-muted)', textAlign: 'center' }}>{s % (grain === '30m' ? 2 : 1) === 0 ? `${String(Math.floor(s / (grain === '30m' ? 2 : 1))).padStart(2, '0')}:00` : ':30'}</div>
                ))}
                {DOWS.map((label, d) => (
                  <Row key={d} d={d} label={label} slots={slots} cells={cells} metric={metric} max={max} onDow={() => setDow(d)} onCell={(c) => { setDow(d); setCell(c) }} selectedDow={dow} />
                ))}
              </div>
            </div>
            <div style={{ marginTop: 8, fontSize: 11, color: 'var(--c-fg-muted)' }}>
              Цвет: ярче — больше значение. Наведите на клетку — подсказка. Клик по дню недели — даты, клик по клетке — деталь.
            </div>
          </Card>
          {selectedDow && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)' }}>
              <Card>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ fontWeight: 700 }}>{selectedDow.label}: даты за период</div>
                  <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>дат: {selectedDow.occurrences}</div>
                </div>
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--c-fg-muted)' }}>
                  Пики: {selectedDow.peakSlots.map((s) => slotText(s, grain)).join(', ') || '—'}
                  {selectedDow.lowWindows.length > 0 && <> · окна для перерыва: {selectedDow.lowWindows.slice(0, 3).map((w) => `${w.startLabel}-${w.endLabel}`).join(', ')}</>}
                </div>
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', display: 'grid', gap: 4 }}>
                  {selectedDow.dates.map((r) => (
                    <button key={r.date} type="button" onClick={() => void openDate(r.date)} style={{ ...dateRow, borderColor: date === r.date ? '#2f6bff' : '#e3e5ea' }}>
                      <b>{new Date(`${r.date}T12:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', day: '2-digit', month: 'short' })}</b>
                      <span>{r.checks} чек. · {fmtKop(r.revenue)} ₽ · пик {r.peakSlot != null ? slotText(r.peakSlot, grain) : '—'}</span>
                      <span style={{ color: (r.deviationPct ?? 0) >= 0 ? '#1b8f5a' : '#bd4b4b' }}>{r.deviationPct == null ? '' : `${r.deviationPct > 0 ? '+' : ''}${r.deviationPct}%`}</span>
                    </button>
                  ))}
                  {selectedDow.dates.length === 0 && <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Нет продаж по этому дню недели.</div>}
                </div>
              </Card>
              <Card>
                {cell ? <CellDetail c={cell} grain={grain} /> : <div style={{ fontSize: 12, color: 'var(--c-fg-muted)' }}>Кликните по клетке, чтобы увидеть деталь по часу.</div>}
                {date && (
                  <div style={{ marginTop: 12, borderTop: '1px solid var(--c-line)', paddingTop: 10 }}>
                    <div style={{ fontWeight: 700 }}>День {date}</div>
                    {dayErr && <div style={{ color: '#bd4b4b', fontSize: 12 }}>{dayErr}</div>}
                    {!day && !dayErr && <Spinner />}
                    {day && (
                      <div style={{ marginTop: 8 }}>
                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
                          <span>Выручка: <b>{fmtKop(day.peaks.totals.revenue)} ₽</b></span>
                          <span>Чеков: <b>{day.peaks.totals.checks}</b></span>
                          <span>Чашек: <b>{day.peaks.totals.cups}</b></span>
                        </div>
                        <div style={{ marginTop: 8, maxHeight: 190, overflow: 'auto' }}>
                          {day.peaks.cells.filter((c) => c.dow === (selectedDow?.dow ?? 0) && c.revenue !== 0).map((c) => (
                            <div key={c.slot} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '2px 0' }}>
                              <span>{c.label}</span><span>{fmtKop(c.revenue)} ₽ · {fmtNum(c.checks)} чек. · {fmtNum(c.cups)} ч.</span>
                            </div>
                          ))}
                        </div>
                        {day.topProducts.length > 0 && <div style={{ marginTop: 8, fontSize: 12 }}><b>Топ товаров:</b> {day.topProducts.slice(0, 5).map((p) => `${p.name} (${fmtKop(p.revenue)} ₽)`).join(', ')}</div>}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            </div>
          )}
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            {m.data.weekdays.map((w) => (
              <Card key={w.dow}>
                <div style={{ fontWeight: 700 }}>{w.label} <span style={{ fontWeight: 400, color: 'var(--c-fg-muted)', fontSize: 11 }}>· {w.occurrences} дат</span></div>
                <div style={{ fontSize: 12, marginTop: 4 }}>Средняя выручка: <b>{fmtKop(w.avgRevenue)} ₽</b></div>
                <div style={{ fontSize: 12 }}>Пики: {w.peakSlots.map((s) => slotText(s, grain)).join(', ') || '—'}</div>
                <div style={{ fontSize: 12 }}>Средний чек: {fmtKop(w.avgCheck)} ₽</div>
                <div style={{ fontSize: 11, color: 'var(--c-fg-muted)', marginTop: 4 }}>Спад: {w.lowWindows.slice(0, 2).map((x) => `${x.startLabel}-${x.endLabel}`).join(', ') || '—'}</div>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Row({ d, label, slots, cells, metric, max, onDow, onCell, selectedDow }: { d: number; label: string; slots: number; cells: Map<string, PeaksCell>; metric: 'revenue' | 'cups' | 'profit' | 'checks'; max: number; onDow: () => void; onCell: (c: PeaksCell) => void; selectedDow: number | null }) {
  return (
    <>
      <button type="button" onClick={onDow} style={{ border: 0, background: selectedDow === d ? '#eef2ff' : 'transparent', cursor: 'pointer', fontWeight: 700, fontSize: 12, color: '#344054', textAlign: 'left', padding: '0 4px' }}>{label}</button>
      {Array.from({ length: slots }, (_, s) => {
        const c = cells.get(`${d}|${s}`)
        if (!c) return <div key={s} style={{ height: 28, borderRadius: 4, background: '#f5f6f8' }} />
        const v = valueOf(c, metric)
        const alpha = Math.min(1, v / max)
        const bg = c.isPeak ? `rgba(27,143,90,${0.18 + alpha * 0.72})` : c.isLow ? `rgba(189,75,75,${0.12 + alpha * 0.3})` : `rgba(47,107,255,${0.08 + alpha * 0.5})`
        return (
          <button key={s} type="button" title={`${label} ${c.label}: ${c.revenue} ₽, ${c.checks} чек., ${c.cups} ч., маржа ${c.marginPct == null ? '—' : `${c.marginPct}%`}`} onClick={() => onCell(c)}
            style={{ height: 28, border: 0, borderRadius: 4, cursor: 'pointer', background: bg, color: alpha > 0.55 ? '#fff' : '#1d2939', fontSize: 8, padding: 0 }}>
            {c.isPeak ? c.peakRank : ''}
          </button>
        )
      })}
    </>
  )
}

function CellDetail({ c, grain }: { c: PeaksCell; grain: 'hour' | '30m' }) {
  return (
    <div>
      <div style={{ fontWeight: 700 }}>{DOWS[c.dow]}, {slotText(c.slot, grain)}</div>
      <div style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 13 }}>
        <RowLine label="Выручка" value={`${fmtKop(c.revenue)} ₽`} />
        <RowLine label="Чеки" value={fmtNum(c.checks)} />
        <RowLine label="Чашки" value={fmtNum(c.cups)} />
        <RowLine label="Средний чек" value={`${fmtKop(c.avgCheck)} ₽`} />
        <RowLine label="Маржа" value={c.marginPct == null ? '—' : `${fmtPct(c.marginPct)} · ${fmtKop(c.profit)} ₽`} />
        <RowLine label="Сотрудников в графике" value={fmtNum(c.scheduledStaff)} />
        <RowLine label="Дат в расчёте" value={String(c.occurrences)} />
      </div>
      <div style={{ marginTop: 8, fontSize: 11, color: 'var(--c-fg-muted)' }}>
        {c.isPeak ? `Пик #${c.peakRank}` : c.isLow ? 'Мёртвый час — можно ставить перерыв' : 'Обычная активность'}
      </div>
    </div>
  )
}

function RowLine({ label, value }: { label: string; value: string }) {
  return <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: 'var(--c-fg-muted)' }}>{label}</span><b>{value}</b></div>
}
function Kpi({ label, value }: { label: string; value: string }) {
  return <Card><div style={{ fontSize: 11, color: 'var(--c-fg-muted)' }}>{label}</div><div style={{ fontWeight: 700, fontSize: 18 }}>{value}</div></Card>
}
function valueOf(c: PeaksCell, metric: 'revenue' | 'cups' | 'profit' | 'checks'): number {
  return metric === 'revenue' ? c.revenue : metric === 'cups' ? c.cups : metric === 'checks' ? c.checks : c.profit
}
function slotText(slot: number, grain: 'hour' | '30m'): string {
  if (grain === 'hour') return `${String(slot).padStart(2, '0')}:00`
  return `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`
}
const chip = (on: boolean) => ({ border: on ? '1px solid #2f6bff' : '1px solid var(--c-line)', background: on ? '#eef2ff' : '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' })
const dateRow = { display: 'grid', gridTemplateColumns: '1.2fr 2fr auto', gap: 8, alignItems: 'center', textAlign: 'left' as const, border: '1px solid #e3e5ea', background: '#fff', borderRadius: 8, padding: '6px 8px', fontSize: 12, cursor: 'pointer' }
