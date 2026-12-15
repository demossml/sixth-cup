import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { Badge, Button, Drawer, Field, Input, Select } from '../ui/kit'

type StoreRow = { uuid: string; name: string }
type Job = {
  id: number; storeUuid: string | null; fromDay: string; toDay: string; mode: string; status: string
  totalStores: number; totalWindows: number; doneWindows: number; seen: number; ingested: number; errors: number
  errorText: string | null; result: { stores?: number; windows?: number; errorList?: string[] } | null
  createdBy: string; createdAt: number; startedAt: number | null; finishedAt: number | null
}
function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  const p = (n: number) => String(n).padStart(2, '0')
  return { from: `${month}-01`, to: `${month}-${p(last)}` }
}

export default function HistoryRefreshDialog({ open, currentStoreUuid, stores, month, onClose, onDone }: {
  open: boolean; currentStoreUuid: string; stores: StoreRow[]; month: string; onClose: () => void; onDone: () => void
}) {
  const [mode, setMode] = useState<'period' | 'all'>('period')
  const [storeSel, setStoreSel] = useState(currentStoreUuid || '')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const notifiedRef = useRef<number | null>(null)

  useEffect(() => {
    if (!open) return
    setStoreSel(currentStoreUuid || '')
    const b = monthBounds(month)
    setFrom(b.from); setTo(b.to)
    setJob(null); setError(''); notifiedRef.current = null
  }, [open, currentStoreUuid, month])

  useEffect(() => {
    if (!job || !['queued', 'running'].includes(job.status)) return
    const timer = setInterval(async () => {
      try {
        const r = await api<{ job: Job }>(`/timesheet/history/jobs/${job.id}`)
        setJob(r.job)
        if (r.job.status === 'done' || r.job.status === 'failed') {
          clearInterval(timer)
          if (r.job.status === 'done' && notifiedRef.current !== r.job.id) {
            notifiedRef.current = r.job.id
            onDone()
          }
        }
      } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось получить статус загрузки') }
    }, 1000)
    return () => clearInterval(timer)
  }, [job?.id, job?.status, onDone])

  const start = async () => {
    setBusy(true); setError('')
    try {
      const body: Record<string, unknown> = { storeUuid: storeSel || null, all: mode === 'all' }
      if (mode === 'period') { body.from = from; body.to = to }
      const r = await api<{ job: Job }>('/timesheet/history/refresh', { method: 'POST', body })
      setJob(r.job)
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось запустить загрузку истории') }
    finally { setBusy(false) }
  }
  const running = job != null && ['queued', 'running'].includes(job.status)
  const progress = job && job.totalWindows > 0 ? Math.min(100, Math.round((job.doneWindows / job.totalWindows) * 100)) : 0
  const close = () => { if (!running) onClose() }

  return (
    <Drawer open={open} onClose={close} title="Обновить историю из Эвотора" wide footer={
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={running} onClick={close}>Закрыть</Button>
        <Button loading={busy || running} disabled={running || (mode === 'period' && (!from || !to))} onClick={() => void start()}>
          {running ? 'Загрузка…' : 'Обновить данные'}
        </Button>
      </div>
    }>
      <div className="grid gap-3 text-sm">
        <div className="text-ink-secondary">
          Загружаются исторические документы Эвотора (смены, продажи, внесения/изъятия) в фактические данные табеля и зарплаты.
          Сотрудники и точки берутся из Эвотора; повторная загрузка идемпотентна.
        </div>
        <Field label="Точка">
          <Select value={storeSel} onChange={(e) => setStoreSel(e.target.value)} disabled={running}>
            <option value="">Все точки</option>
            {stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Что обновить">
          <div className="flex gap-4">
            <label className="flex items-center gap-2"><input type="radio" checked={mode === 'period'} onChange={() => setMode('period')} disabled={running} /> За период</label>
            <label className="flex items-center gap-2"><input type="radio" checked={mode === 'all'} onChange={() => setMode('all')} disabled={running} /> Обновить всё</label>
          </div>
        </Field>
        {mode === 'period' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="С даты"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} disabled={running} /></Field>
            <Field label="По дату"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} disabled={running} /></Field>
          </div>
        ) : (
          <div className="rounded-xl border border-line p-3 text-warn">
            Будут запрошены все доступные документы Эвотора за всю историю (с 2018-01-01 по сегодня) с разбивкой на окна ≤ 90 дней.
            Это может занять несколько минут в зависимости от количества точек и документов. Прогресс будет виден ниже.
          </div>
        )}
        {error && <div className="text-bad">{error}</div>}
        {job && (
          <div className="rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <b>Задача #{job.id}</b>
              <Badge tone={job.status === 'done' ? 'ok' : job.status === 'failed' ? 'bad' : 'brand'}>
                {job.status === 'done' ? 'Готово' : job.status === 'failed' ? 'Ошибка' : 'Выполняется'}
              </Badge>
              <span className="text-ink-secondary">{job.storeUuid ? 'одна точка' : 'все точки'} · {job.fromDay} – {job.toDay}</span>
            </div>
            <div className="mt-2 h-2 w-full overflow-hidden rounded bg-surface-2">
              <div className="h-full bg-brand transition-all" style={{ width: `${progress}%` }} />
            </div>
            <div className="mt-2 text-xs">
              Окон: {job.doneWindows} / {job.totalWindows} · просмотрено документов: {job.seen} · загружено: {job.ingested} · ошибок: {job.errors}
            </div>
            {job.errorText && <div className="mt-1 text-xs text-bad">{job.errorText}</div>}
            {job.status === 'done' && <div className="mt-1 text-xs text-ok">История обновлена. Откройте табель — фактические смены уже пересчитаны.</div>}
          </div>
        )}
      </div>
    </Drawer>
  )
}
