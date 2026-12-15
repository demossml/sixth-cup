import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { Button, Check } from '../ui/kit'
import type { PreflightResp } from './types'

const KIND_LABEL: Record<string, string> = { half_1: '1–15', half_2: '16–конец', month: 'весь месяц' }

export default function PeriodCloseDialog({
  open, storeUuid, month, initialKind = 'month', onClose, onDone,
}: {
  open: boolean; storeUuid: string; month: string; initialKind?: 'half_1' | 'half_2' | 'month'; onClose: () => void; onDone: () => void
}) {
  const [kind, setKind] = useState<'half_1' | 'half_2' | 'month'>(initialKind)
  const [accepted, setAccepted] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const pre = useApi<PreflightResp>(open && storeUuid ? `/timesheet/periods/preflight?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&kind=${kind}` : null)
  useEffect(() => { if (open) { setKind(initialKind); setAccepted({}); setErr('') } }, [open, month, storeUuid, initialKind])
  useEffect(() => { setAccepted({}); setErr('') }, [kind])
  const warnings = pre.data?.warnings ?? []
  const blockers = pre.data?.blockers ?? []
  const allAck = useMemo(() => warnings.every((w) => accepted[w.key]), [warnings, accepted])

  const close = async () => {
    if (!pre.data || blockers.length) return
    setBusy(true); setErr('')
    try {
      await api('/timesheet/periods/close', {
        method: 'POST',
        body: { storeUuid, month, kind, acceptWarnings: warnings.filter((w) => accepted[w.key]).map((w) => w.key) },
      })
      onDone(); onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Не удалось закрыть период') } finally { setBusy(false) }
  }

  if (!open) return null
  return (
    <div className="st-confirm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Закрыть период" className="st-confirm" style={{ maxWidth: 620, width: 'calc(100vw - 24px)' }}>
        <h2 className="st-confirm__title">Закрыть период · {month}</h2>
        <div style={{ display: 'flex', gap: 6, margin: '8px 0 12px' }}>
          {(['half_1', 'half_2', 'month'] as const).map((k) => (
            <Button key={k} size="sm" variant={kind === k ? 'primary' : 'secondary'} onClick={() => setKind(k)}>{KIND_LABEL[k]}</Button>
          ))}
        </div>
        {pre.loading && <div>Проверка периода…</div>}
        {pre.error && <div style={{ color: '#b04a4a' }}>{pre.error}</div>}
        {pre.data && (
          <div style={{ fontSize: 12, maxHeight: '52vh', overflow: 'auto' }}>
            <div style={{ marginBottom: 8 }}>
              Дата: <b>{pre.data.period.period_start} — {pre.data.period.period_end}</b> · статус: <b>{pre.data.period.status}</b> · ревизия: <b>{pre.data.period.revision}</b>
            </div>
            {blockers.length > 0 && (
              <div style={{ background: '#fdecec', borderRadius: 8, padding: 10, marginBottom: 8 }}>
                <b>Блокеры ({blockers.length}) — закрыть нельзя:</b>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{blockers.map((b) => <li key={b.key}>{b.day ? `${b.day}: ` : ''}{b.message}</li>)}</ul>
              </div>
            )}
            {warnings.length > 0 && (
              <div style={{ background: '#fff4db', borderRadius: 8, padding: 10, marginBottom: 8 }}>
                <b>Предупреждения ({warnings.length}) — подтвердите осознанно:</b>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{warnings.map((w) => <li key={w.key}>{w.day ? `${w.day}: ` : ''}{w.message}</li>)}</ul>
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input id="ts-ack-all" type="checkbox" checked={allAck} onChange={(e) => {
                    const next: Record<string, boolean> = {}
                    for (const w of warnings) next[w.key] = e.target.checked
                    setAccepted(next)
                  }} />
                  <label htmlFor="ts-ack-all">Понимаю предупреждения и хочу закрыть период</label>
                </div>
              </div>
            )}
            {!blockers.length && !warnings.length && <div>Проверка пройдена: блокеров и предупреждений нет.</div>}
          </div>
        )}
        {err && <div style={{ color: '#b04a4a', marginTop: 8, fontSize: 12 }}>{err}</div>}
        <div className="st-confirm__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Отмена</Button>
          <Button onClick={() => void close()} loading={busy} disabled={!pre.data || blockers.length > 0 || (warnings.length > 0 && !allAck)}>Закрыть период</Button>
        </div>
      </div>
    </div>
  )
}
