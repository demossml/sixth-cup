import { useEffect, useMemo, useState } from 'react'
import { api, download } from '../../api/client'
import { Button, Card, DataTable, Drawer, ErrorBox, Input, KpiTile, Select, Spinner, Tabs, useToast } from '../../ui/kit'
import { fmtDateTime, fmtKop, fmtNum, fmtPct } from '../../lib/format'
import { ChartFrame } from '../ChartFrame'
import { EChart } from '../EChart'
import { paymentMixOption } from '../charts'
import { useBreakpoint } from '../useBreakpoint'
import { useReport } from '../useReport'
import type { CashAlertsResp, CashOpRow, CashShiftRow, CashSummaryResp, Meta } from '../types'

const B = '/analytics/v2'
const CATEGORIES = [
  [1, 'Инкассация'], [2, 'Оплата поставщику'], [3, 'Оплата услуг'], [4, 'Аренда'], [5, 'Заработная плата'], [6, 'Прочее'],
] as const
const paymentName = (m: string) => m === 'cash' ? 'Наличные' : m === 'card' ? 'Карта' : m === 'sbp' ? 'СБП' : m === 'other' ? 'Прочее' : 'Не указано'
type Sub = 'shifts' | 'payouts' | 'returns' | 'ops' | 'backfill'
type ShiftDetail = { meta: Meta; shift: CashShiftRow; ops: CashOpRow[]; alerts: CashAlertsResp['rows'] }

export default function CashTab({ q }: { q: string }) {
  const [sub, setSub] = useState<Sub>('shifts')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [category, setCategory] = useState('')
  const [receiver, setReceiver] = useState('')
  const [noteRow, setNoteRow] = useState<CashOpRow | null>(null)
  const [noteReceiver, setNoteReceiver] = useState('')
  const [noteCategory, setNoteCategory] = useState('')
  const [noteComment, setNoteComment] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [fromDay, setFromDay] = useState(() => new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10))
  const [toDay, setToDay] = useState(() => new Date().toISOString().slice(0, 10))
  const [backfillBusy, setBackfillBusy] = useState(false)
  const [backfillResult, setBackfillResult] = useState<string>('')
  const [opType, setOpType] = useState('')
  const [opEmployee, setOpEmployee] = useState('')
  const [extraOps, setExtraOps] = useState<CashOpRow[]>([])
  const [moreNext, setMoreNext] = useState<string | null | undefined>(undefined)
  const [opsBusy, setOpsBusy] = useState(false)
  const bp = useBreakpoint()
  const mobile = bp === 'mobile'
  const { push } = useToast()
  const summary = useReport<CashSummaryResp>(`${B}/cash/summary?${q}`)
  const shifts = useReport<{ meta: Meta; rows: CashShiftRow[] }>(`${B}/cash/shifts?${q}`)
  const payoutParams = new URLSearchParams(q)
  if (category) payoutParams.set('categoryId', category)
  if (receiver.trim()) payoutParams.set('receiver', receiver.trim())
  const payouts = useReport<{ meta: Meta; rows: CashOpRow[] }>(`${B}/cash/payouts?${payoutParams.toString()}`)
  const returns = useReport<{ meta: Meta; rows: CashOpRow[] }>(`${B}/cash/returns?${q}`)
  const opParams = new URLSearchParams(q)
  if (opType) opParams.set('type', opType)
  if (opEmployee.trim()) opParams.set('employeeUuid', opEmployee.trim())
  const ops = useReport<{ meta: Meta; rows: CashOpRow[]; next?: string | null }>(`${B}/cash/ops?${opParams.toString()}&limit=100`)
  useEffect(() => { setExtraOps([]); setMoreNext(undefined) }, [q, opType, opEmployee])
  const alerts = useReport<CashAlertsResp>(`${B}/cash/alerts?${q}`)
  const detail = useReport<ShiftDetail>(sessionId ? `${B}/cash/shifts/${encodeURIComponent(sessionId)}?${q}` : null)
  const mixOpt = useMemo(() => (summary.data ? paymentMixOption(summary.data.series, mobile) : null), [summary.data, mobile])

  const saveNote = async () => {
    if (!noteRow) return
    setNoteBusy(true)
    try {
      const cat = noteCategory ? Number(noteCategory) : null
      await api(`${B}/cash/ops/${encodeURIComponent(noteRow.docId)}/note`, {
        method: 'PATCH',
        body: {
          storeUuid: noteRow.storeUuid,
          receiver: noteReceiver.trim() || null,
          categoryId: cat,
          categoryName: cat ? CATEGORIES.find(([id]) => id === cat)?.[1] ?? null : null,
          comment: noteComment.trim() || null,
        },
      })
      push('Пометка сохранена')
      setNoteRow(null)
      payouts.reload()
      ops.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Ошибка сохранения', 'bad')
    } finally { setNoteBusy(false) }
  }

  const loadMoreOps = async () => {
    const cursor = moreNext === undefined ? (ops.data?.next ?? null) : moreNext
    if (!cursor || opsBusy) return
    setOpsBusy(true)
    try {
      const r = await api<{ rows: CashOpRow[]; next?: string | null }>(`${B}/cash/ops?${opParams.toString()}&limit=100&cursor=${encodeURIComponent(cursor)}`)
      setExtraOps((cur) => [...cur, ...(r.rows ?? [])])
      setMoreNext(r.next ?? null)
    } catch (e) {
      push(e instanceof Error ? e.message : 'Ошибка загрузки операций', 'bad')
    } finally { setOpsBusy(false) }
  }

  const runBackfill = async () => {
    setBackfillBusy(true)
    setBackfillResult('')
    try {
      const selected = (new URLSearchParams(q).get('stores') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
      if (selected.length !== 1) { push('Выберите ровно одну точку для backfill', 'bad'); return }
      const storeUuid = selected[0]
      if (fromDay > toDay) { push('Дата начала больше даты окончания', 'bad'); return }
      const r = await api<{ seen: number; ingested: number; salesIngested?: number; errors: number; runId: number }>(`${B}/cash/backfill`, { method: 'POST', body: { storeUuid, from: fromDay, to: toDay } })
      setBackfillResult(`Готово: просмотрено ${r.seen}, касса ${r.ingested}, продажи ${r.salesIngested ?? 0}, ошибок ${r.errors}, запуск #${r.runId}`)
      push('История кассы загружена')
      summary.reload(); shifts.reload(); payouts.reload(); returns.reload(); ops.reload(); alerts.reload()
    } catch (e) {
      push(e instanceof Error ? e.message : 'Ошибка backfill', 'bad')
    } finally { setBackfillBusy(false) }
  }

  if (summary.error) return <ErrorBox message={summary.error} onRetry={summary.reload} />
  if (!summary.data) return <Spinner />
  const s = summary.data

  return (
    <div className="cash-tab">
      {alerts.data?.rows.map((a, i) => <div className="today-alert" key={i}><b>{a.title}.</b> {a.detail}</div>)}
      <div className="kpi-grid">
        <KpiTile label="Наличные" value={`${fmtKop(s.sales.cashKop)} ₽`} sub={`возвраты ${fmtKop(s.refunds.cashKop)} ₽`} />
        <KpiTile label="Безнал" value={`${fmtKop(s.sales.cardKop)} ₽`} sub={`карта+СБП+прочее: ${fmtKop(s.sales.cardKop + s.sales.otherKop)} ₽`} />
        <KpiTile label="Выплаты из кассы" value={`${fmtKop(s.cashOutcomeKop)} ₽`} sub={`внесения ${fmtKop(s.cashIncomeKop)} ₽ · ${fmtNum(s.payoutsCount ?? 0)} шт`} />
        <KpiTile label="Смены" value={fmtNum(s.shifts.total)} sub={`открыто ${fmtNum(s.shifts.open)} · закрыто ${fmtNum(s.shifts.closed)}`} />
      </div>
      {s.unknownSharePct != null && s.unknownSharePct > 0 && (
        <div className="today-alert warn">Доля оплат без разбивки: {fmtPct(s.unknownSharePct)}. Проверьте PAYMENT-транзакции на точке.</div>
      )}
      <ChartFrame
        title="Оплаты по дням"
        subtitle="Наличные, карта, прочее/СБП и неизвестные способы оплаты"
        ariaLabel="Оплаты по дням"
        size="md"
        table={<DataTable rows={s.series} rowKey={(r) => r.day} columns={[
          { key: 'd', header: 'День', primary: true, render: (r) => r.day },
          { key: 'c', header: 'Наличные', align: 'right', render: (r) => fmtKop(r.cashSalesKop) },
          { key: 'k', header: 'Карта', align: 'right', render: (r) => fmtKop(r.cardSalesKop) },
          { key: 'o', header: 'Прочее', align: 'right', hideOnPhone: true, render: (r) => fmtKop(r.otherSalesKop) },
          { key: 'out', header: 'Выплаты', align: 'right', hideOnPhone: true, render: (r) => fmtKop(r.cashOutcomeKop) },
        ]} />}
        csv={{ filename: 'cash-payment-mix.csv', headers: ['День', 'Наличные ₽', 'Карта ₽', 'Прочее ₽', 'Не указано ₽', 'Выплаты ₽'], rows: s.series.map((r) => [r.day, r.cashSalesKop / 100, r.cardSalesKop / 100, r.otherSalesKop / 100, r.unknownSalesKop / 100, r.cashOutcomeKop / 100]) }}
      >
        {mixOpt && <EChart option={mixOpt} height={mobile ? 230 : 280} ariaLabel="Оплаты по дням" />}
      </ChartFrame>
      <div className="an2-tabs">
        <Tabs<Sub> value={sub} onChange={setSub} items={[
          { key: 'shifts', label: 'Смены', count: s.shifts.total },
          { key: 'payouts', label: 'Выплаты', count: s.payoutsCount ?? 0 },
          { key: 'returns', label: 'Возвраты' },
          { key: 'ops', label: 'Операции' },
          { key: 'backfill', label: 'Загрузить историю' },
        ]} />
      </div>
      {sub === 'shifts' && (
        <Card>
          <div className="card-head"><div><div className="card-title">Смены</div><div className="card-sub">Открытие, закрытие, сотрудники, наличные и расхождения</div></div></div>
          {shifts.error ? <ErrorBox message={shifts.error} onRetry={shifts.reload} /> : !shifts.data ? <Spinner /> : (
            <DataTable rows={shifts.data.rows} rowKey={(r) => `${r.storeUuid}:${r.sessionId}`} columns={[
              { key: 's', header: 'Смена', primary: true, render: (r) => `${r.sessionNumber ?? '—'} · ${r.storeName}` },
              { key: 'o', header: 'Открыта', render: (r) => fmtDateTime(r.openedAt) },
              { key: 'c', header: 'Закрыта', render: (r) => fmtDateTime(r.closedAt) },
              { key: 'by', header: 'Сотрудник', render: (r) => r.closedByName ?? r.openedByName ?? '—' },
              { key: 'rev', header: 'Выручка', align: 'right', render: (r) => fmtKop(r.revenueKop) },
              { key: 'cash', header: 'Наличные', align: 'right', render: (r) => fmtKop(r.cashSalesKop) },
              { key: 'card', header: 'Карта', align: 'right', hideOnPhone: true, render: (r) => fmtKop(r.cardSalesKop) },
              { key: 'payout', header: 'Выплаты', align: 'right', hideOnPhone: true, render: (r) => fmtKop(r.cashOutcomeKop) },
              { key: 'disc', header: 'Расхождение', align: 'right', hideOnPhone: true, render: (r) => r.discrepancyKop == null ? '—' : fmtKop(r.discrepancyKop) },
              { key: 'x', header: '', render: (r) => <Button variant="ghost" size="sm" onClick={() => setSessionId(r.sessionId)}>Открыть</Button> },
            ]} />
          )}
          <div style={{ padding: 10 }}><Button variant="ghost" size="sm" onClick={() => void download(`/analytics/v2/cash/shifts?${q}&format=csv`, 'cash-shifts.csv')}>CSV смен</Button></div>
        </Card>
      )}
      {sub === 'payouts' && (
        <Card>
          <div className="card-head"><div><div className="card-title">Выплаты</div><div className="card-sub">Кому, категория и сумма</div></div></div>
          <div className="an2-filters">
            <Select aria-label="Категория выплаты" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Все категории</option>{CATEGORIES.map(([id, name]) => <option key={id} value={String(id)}>{name}</option>)}</Select>
            <Input aria-label="Поиск получателя" placeholder="Получатель" value={receiver} onChange={(e) => setReceiver(e.target.value)} />
            <Button variant="ghost" size="sm" onClick={() => void download(`/analytics/v2/cash/payouts?${payoutParams.toString()}&format=csv`, 'cash-payouts.csv')}>CSV</Button>
          </div>
          {payouts.error ? <ErrorBox message={payouts.error} onRetry={payouts.reload} /> : !payouts.data ? <Spinner /> : (
            <DataTable rows={payouts.data.rows} rowKey={(r) => `${r.storeUuid}:${r.docId}`} columns={[
              { key: 'd', header: 'Дата', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 'r', header: 'Получатель', render: (r) => r.receiver ?? 'не указан' },
              { key: 'c', header: 'Категория', render: (r) => r.categoryName ?? '—' },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'n', header: 'Заметка', hideOnPhone: true, render: (r) => r.note ?? '—' },
              { key: 'e', header: '', render: (r) => <Button variant="ghost" size="sm" onClick={() => { setNoteRow(r); setNoteReceiver(r.receiver ?? ''); setNoteCategory(r.categoryId ? String(r.categoryId) : ''); setNoteComment(r.note ?? '') }}>Уточнить</Button> },
            ]} />
          )}
        </Card>
      )}
      {sub === 'returns' && (
        <Card>
          <div className="card-head"><div><div className="card-title">Возвраты</div><div className="card-sub">PAYBACK и способ возврата</div></div><div className="right"><Button variant="ghost" size="sm" onClick={() => void download(`/analytics/v2/cash/returns?${q}&format=csv`, 'cash-returns.csv')}>CSV</Button></div></div>
          {returns.error ? <ErrorBox message={returns.error} onRetry={returns.reload} /> : !returns.data ? <Spinner /> : (
            <DataTable rows={returns.data.rows} rowKey={(r) => `${r.storeUuid}:${r.docId}`} columns={[
              { key: 'd', header: 'Дата', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 's', header: 'Смена', render: (r) => r.sessionNumber ?? '—' },
              { key: 'e', header: 'Сотрудник', render: (r) => r.employeeName ?? '—' },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'p', header: 'Оплата', render: (r) => r.payments?.map((p) => paymentName(p.method)).join(', ') || '—' },
              { key: 'b', header: 'Основание', hideOnPhone: true, render: (r) => r.baseDocId?.slice(0, 8) ?? '—' },
            ]} />
          )}
        </Card>
      )}
      {sub === 'ops' && (
        <Card>
          <div className="card-head"><div><div className="card-title">Журнал операций</div><div className="card-sub">Все кассовые документы за период</div></div><div className="right"><Button variant="ghost" size="sm" onClick={() => void download(`/analytics/v2/cash/ops?${opParams.toString()}&limit=5000&format=csv`, 'cash-ops.csv')}>CSV</Button></div></div>
          <div className="an2-filters">
            <Select aria-label="Тип операции" value={opType} onChange={(e) => setOpType(e.target.value)}>
              <option value="">Все типы</option><option value="SELL">Продажа</option><option value="PAYBACK">Возврат</option><option value="CASH_INCOME">Внесение</option><option value="CASH_OUTCOME">Выплата</option><option value="OPEN_SESSION">Открытие смены</option><option value="CLOSE_SESSION">Закрытие смены</option>
            </Select>
            <Input aria-label="UUID сотрудника" placeholder="UUID сотрудника" value={opEmployee} onChange={(e) => setOpEmployee(e.target.value)} />
          </div>
          {ops.error ? <ErrorBox message={ops.error} onRetry={ops.reload} /> : !ops.data ? <Spinner /> : (
            <DataTable rows={[...ops.data.rows, ...extraOps]} rowKey={(r) => `${r.storeUuid}:${r.docId}`} columns={[
              { key: 'd', header: 'Дата', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 't', header: 'Тип', render: (r) => r.type },
              { key: 's', header: 'Смена', render: (r) => r.sessionNumber ?? '—' },
              { key: 'e', header: 'Сотрудник', render: (r) => r.employeeName ?? r.employeeUuid ?? '—' },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'r', header: 'Получатель', hideOnPhone: true, render: (r) => r.receiver ?? '—' },
              { key: 'c', header: 'Категория', hideOnPhone: true, render: (r) => r.categoryName ?? '—' },
            ]} />
          )}
          {(moreNext === undefined ? ops.data?.next : moreNext) && <div style={{ padding: 10 }}><Button variant="secondary" size="sm" loading={opsBusy} onClick={() => void loadMoreOps()}>Загрузить ещё</Button></div>}
        </Card>
      )}
      {sub === 'backfill' && (
        <Card>
          <div className="card-head"><div><div className="card-title">Загрузить историю кассы</div><div className="card-sub">Повторный импорт документов Эвотор за период (≤ 90 дней)</div></div></div>
          <div className="an2-filters">
            <Input aria-label="С даты" type="date" value={fromDay} onChange={(e) => setFromDay(e.target.value)} />
            <Input aria-label="По дату" type="date" value={toDay} onChange={(e) => setToDay(e.target.value)} />
            <Button variant="primary" size="sm" loading={backfillBusy} onClick={() => void runBackfill()}>Загрузить</Button>
          </div>
          {backfillResult && <div className="today-meta">{backfillResult}</div>}
          <div className="muted">Нужна одна выбранная точка в фильтре сверху. Уже загруженные документы не дублируются.</div>
        </Card>
      )}
      <Drawer open={sessionId != null} onClose={() => setSessionId(null)} title={sessionId ? `Смена ${sessionId.slice(0, 8)}` : 'Смена'}>
        {detail.error ? <ErrorBox message={detail.error} onRetry={detail.reload} /> : detail.loading && !detail.data ? <Spinner /> : detail.data ? (
          <div>
            <div className="today-list">
              <div className="today-row"><span>Открыта</span><b>{fmtDateTime(detail.data.shift.openedAt)}</b></div>
              <div className="today-row"><span>Закрыта</span><b>{fmtDateTime(detail.data.shift.closedAt)}</b></div>
              <div className="today-row"><span>Сотрудник</span><b>{detail.data.shift.closedByName ?? detail.data.shift.openedByName ?? '—'}</b></div>
              <div className="today-row"><span>Выручка</span><b>{fmtKop(detail.data.shift.revenueKop)} ₽</b></div>
              <div className="today-row"><span>Наличные</span><b>{fmtKop(detail.data.shift.cashSalesKop)} ₽</b></div>
              <div className="today-row"><span>Расхождение</span><b>{detail.data.shift.discrepancyKop == null ? '—' : `${fmtKop(detail.data.shift.discrepancyKop)} ₽`}</b></div>
            </div>
            {detail.data.alerts.map((a, i) => <div className="today-alert" key={i}><b>{a.title}.</b> {a.detail}</div>)}
            <DataTable rows={detail.data.ops} rowKey={(r) => `${r.storeUuid}:${r.docId}`} columns={[
              { key: 'd', header: 'Время', primary: true, render: (r) => fmtDateTime(r.occurredAt) },
              { key: 't', header: 'Тип', render: (r) => r.type },
              { key: 'a', header: 'Сумма', align: 'right', render: (r) => fmtKop(Math.abs(r.totalKop)) },
              { key: 'r', header: 'Получатель', hideOnPhone: true, render: (r) => r.receiver ?? '—' },
            ]} />
          </div>
        ) : null}
      </Drawer>
      <Drawer open={noteRow != null} onClose={() => setNoteRow(null)} title="Уточнить выплату">
        <div style={{ display: 'grid', gap: 10 }}>
          <label>Получатель<Input value={noteReceiver} onChange={(e) => setNoteReceiver(e.target.value)} /></label>
          <label>Категория<Select value={noteCategory} onChange={(e) => setNoteCategory(e.target.value)}><option value="">Не выбрана</option>{CATEGORIES.map(([id, name]) => <option key={id} value={String(id)}>{name}</option>)}</Select></label>
          <label>Комментарий<Input value={noteComment} onChange={(e) => setNoteComment(e.target.value)} /></label>
          <Button variant="primary" loading={noteBusy} onClick={() => void saveNote()}>Сохранить</Button>
        </div>
      </Drawer>
    </div>
  )
}
