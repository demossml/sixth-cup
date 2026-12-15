import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Drawer, Field, Input } from '../ui/kit'

export type RateEmployee = {
  staffId: number; name: string; role?: string | null; position?: string | null; evotorEmployeeUuid?: string | null
  currentRate: { hourlyRateKop: number; effectiveFrom: string } | null
  nextRate: { hourlyRateKop: number; effectiveFrom: string } | null
  history: Array<{ id: number; hourlyRateKop: number; effectiveFrom: string; effectiveTo: string | null; changeMode?: string; reason?: string | null }>
}
type Preview = {
  ok: boolean; allowed: boolean; mode: string; effectiveFrom: string; requiresConfirmation: boolean
  blockers: Array<{ code: string; message: string }>; warnings: string[]
  currentRate: { hourlyRateKop: number; effectiveFrom: string | null } | null
  newRate: { hourlyRateKop: number }
  summary: { oldGrossKop: number; newGrossKop: number; deltaKop: number | null }
  affectedPeriods: Array<{ periodKey: string; status: string; from: string; to: string; amountDeltaKop: number }>
  days: Array<{ day: string; minutes: number; basis?: string; oldRateKop: number | null; newRateKop: number | null; deltaKop: number | null }>
}

export default function RateChangeDialog({ open, storeUuid, employee, defaultRateKop, today, onClose, onSaved }: {
  open: boolean; storeUuid: string; employee: RateEmployee | null; defaultRateKop: number | null; today: string
  onClose: () => void; onSaved: () => void
}) {
  const [rateRub, setRateRub] = useState('')
  const [effectiveDate, setEffectiveDate] = useState(today)
  const [mode, setMode] = useState<'from_date' | 'from_period_start' | 'from_open_payroll_start'>('from_date')
  const [reason, setReason] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !employee) return
    const init = employee.currentRate?.hourlyRateKop ?? defaultRateKop ?? null
    setRateRub(init ? String(init / 100) : '')
    setEffectiveDate(today)
    setMode('from_date'); setReason(''); setConfirm(false); setPreview(null); setError('')
  }, [open, employee, defaultRateKop, today])
  useEffect(() => {
    // Любое изменение входных данных делает старый preview/подтверждение недействительным.
    setPreview(null); setConfirm(false); setError('')
  }, [rateRub, effectiveDate, mode, employee?.staffId])

  const kopecks = Math.round(Number(rateRub.replace(',', '.')) * 100)
  useEffect(() => {
    if (!open || !employee || !storeUuid || !(kopecks > 0) || !effectiveDate) return
    let alive = true
    const timer = setTimeout(() => {
      api<Preview>('/pay-rates/preview-change', {
        method: 'POST',
        body: { storeUuid, staffId: employee.staffId, hourlyRateKop: kopecks, effectiveDate, mode },
      }).then((p) => { if (alive) { setPreview(p); setError('') } })
        .catch((e: unknown) => { if (alive) { setPreview(null); setError(e instanceof Error ? e.message : 'Не удалось рассчитать изменение') } })
    }, 200)
    return () => { alive = false; clearTimeout(timer) }
  }, [open, storeUuid, employee, kopecks, effectiveDate, mode])

  if (!open || !employee) return null
  const save = async () => {
    setBusy(true); setError('')
    try {
      await api(`/staff/${employee.staffId}/pay-rate`, {
        method: 'PUT',
        body: { storeUuid, hourlyRateKop: kopecks, effectiveDate, mode, confirm, reason },
      })
      onSaved(); onClose()
    } catch (e: unknown) { setError(e instanceof Error ? e.message : 'Не удалось сохранить ставку') }
    finally { setBusy(false) }
  }
  const disabled = !preview || !preview.allowed || !(kopecks > 0) || (preview.requiresConfirmation && (!confirm || reason.trim().length < 3)) || busy
  const fmt = (k: number | null | undefined) => k == null ? '—' : (k / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽'

  return (
    <Drawer open={open} onClose={onClose} title={`Ставка · ${employee.name}`} wide footer={
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Отмена</Button>
        <Button disabled={disabled} loading={busy} onClick={() => void save()}>Применить ставку</Button>
      </div>
    }>
      <div className="grid gap-3 text-sm">
        <div className="text-ink-secondary">{employee.position || 'Сотрудник из Эвтора'} · UUID {employee.evotorEmployeeUuid || '—'}</div>
        {employee.currentRate && <div>Текущая: <b>{fmt(employee.currentRate.hourlyRateKop)} / час</b> с {employee.currentRate.effectiveFrom}</div>}
        <Field label="Новая ставка, ₽ за час" hint="Хранится в копейках. День считается целиком по ставке, без деления по часам.">
          <Input value={rateRub} onChange={(e) => setRateRub(e.target.value)} inputMode="decimal" placeholder="например 300" />
        </Field>
        <Field label="Дата начала действия" hint="Если выбрать сегодня — весь сегодняшний день считается по новой ставке.">
          <Input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
        </Field>
        <Field label="С какого момента">
          <select className="st-input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="from_date">С выбранной даты (весь день по новой ставке)</option>
            <option value="from_period_start">С начала открытого месяца (пересчитать открытые дни)</option>
            <option value="from_open_payroll_start">С начала открытого периода оплаты (1–15 / 16–конец)</option>
          </select>
        </Field>
        <Field label="Причина изменения" hint="Обязательна для ретроактивного изменения.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="например: повышение ставки" />
        </Field>
        {error && <div className="text-bad">{error}</div>}
        {preview && (
          <div className="rounded-xl border border-line p-3">
            <div className="font-semibold">Предпросмотр</div>
            <div className="text-ink-secondary">Действует с {preview.effectiveFrom} · {preview.mode}</div>
            {preview.blockers.length > 0 && <div className="mt-2 text-bad">{preview.blockers.map((b) => <div key={b.code}>• {b.message}</div>)}</div>}
            {preview.warnings.length > 0 && <div className="mt-2 text-warn">{preview.warnings.map((w) => <div key={w}>• {w}</div>)}</div>}
            <div className="mt-2">Было: {fmt(preview.summary.oldGrossKop)} · Станет: {fmt(preview.summary.newGrossKop)} · Δ: {fmt(preview.summary.deltaKop)}</div>
            {preview.affectedPeriods.length > 0 && <div className="mt-1 text-xs">Периоды: {preview.affectedPeriods.map((p) => `${p.periodKey} (${p.status})`).join(', ')}</div>}
            {preview.days.length > 0 && <div className="mt-2 max-h-40 overflow-auto text-xs">{preview.days.slice(0, 20).map((d) => <div key={d.day}>{d.day}: {fmt(d.oldRateKop)} → {fmt(d.newRateKop)} · Δ {fmt(d.deltaKop)}{d.basis === 'planned' ? ' (план)' : ''}</div>)}</div>}
            {preview.requiresConfirmation && (
              <label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /><span>Понимаю, что будут пересчитаны открытые дни периода</span></label>
            )}
          </div>
        )}
      </div>
    </Drawer>
  )
}
