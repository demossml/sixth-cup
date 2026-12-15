import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Button, Card, Field, Input } from '../ui/kit'
import RateChangeDialog, { type RateEmployee } from './RateChangeDialog'

export default function RateSettingsPanel({ storeUuid, employees, defaultRateKop, today, canWrite, onReload }: {
  storeUuid: string; employees: RateEmployee[]; defaultRateKop: number | null; today: string; canWrite: boolean; onReload: () => void
}) {
  const [selected, setSelected] = useState<RateEmployee | null>(null)
  const [history, setHistory] = useState<RateEmployee | null>(null)
  const [defaultRub, setDefaultRub] = useState(defaultRateKop ? String(defaultRateKop / 100) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setDefaultRub(defaultRateKop ? String(defaultRateKop / 100) : '') }, [defaultRateKop])
  const fmt = (k: number | null | undefined) => k == null ? '—' : (k / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽/час'
  const saveDefault = async () => {
    setBusy(true); setError('')
    try {
      const v = defaultRub.trim() ? Math.round(Number(defaultRub.replace(',', '.')) * 100) : null
      if (v != null && (!Number.isFinite(v) || v <= 0)) throw new Error('Ставка должна быть положительным числом')
      await api('/pay-settings/default-rate', { method: 'PUT', body: { storeUuid, defaultHourlyRateKop: v } })
      onReload()
    } catch (e: unknown) { setError(e instanceof Error ? e.message : 'Не удалось сохранить ставку') }
    finally { setBusy(false) }
  }
  return (
    <div className="grid gap-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Ставка по умолчанию для подсказки (₽/час)">
            <Input value={defaultRub} onChange={(e) => setDefaultRub(e.target.value)} disabled={!canWrite} placeholder="например 300" />
          </Field>
          {canWrite && <Button variant="secondary" loading={busy} onClick={() => void saveDefault()}>Сохранить подсказку</Button>}
          {error && <div className="text-xs text-bad">{error}</div>}
        </div>
      </Card>
      <Card pad={false}>
        {employees.length === 0 ? <div className="p-4 text-sm text-ink-secondary">Сотрудники синхронизируются из Эвотора автоматически.</div> : (
          <div className="ts-overflow">
            <table className="ts-grid">
              <thead><tr><th>Сотрудник</th><th>Должность</th><th>Текущая ставка</th><th>Следующая</th><th>Действия</th></tr></thead>
              <tbody>
                {employees.map((e) => (
                  <tr key={e.staffId}>
                    <td>{e.name}<div className="text-[10px] text-ink-secondary">{e.evotorEmployeeUuid || '—'}</div></td>
                    <td>{e.position || e.role || '—'}</td>
                    <td>{e.currentRate ? <>{fmt(e.currentRate.hourlyRateKop)}<div className="text-[10px] text-ink-secondary">с {e.currentRate.effectiveFrom}</div></> : <span className="text-warn">не задана</span>}</td>
                    <td>{e.nextRate ? <>{fmt(e.nextRate.hourlyRateKop)} с {e.nextRate.effectiveFrom}</> : '—'}</td>
                    <td>
                      <div className="flex gap-1">
                        {canWrite && <Button size="sm" onClick={() => setSelected(e)}>Изменить ставку</Button>}
                        <Button size="sm" variant="secondary" onClick={() => setHistory(e)}>История</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <RateChangeDialog open={selected != null} storeUuid={storeUuid} employee={selected} defaultRateKop={defaultRateKop} today={today} onClose={() => setSelected(null)} onSaved={onReload} />
      {history && (
        <div className="fixed inset-0 z-50 bg-black/30 p-4" onClick={() => setHistory(null)}>
          <div className="mx-auto mt-10 max-w-xl rounded-xl bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 font-bold">История ставок · {history.name}</div>
            <div className="grid gap-1 text-sm">
              {history.history.map((h) => <div key={h.id} className="rounded border border-line p-2">{fmt(h.hourlyRateKop)} · {h.effectiveFrom}{h.effectiveTo ? ` — ${h.effectiveTo}` : ' — …'} · {h.changeMode || 'from_date'}{h.reason ? ` · ${h.reason}` : ''}</div>)}
              {!history.history.length && <div className="text-ink-secondary">Ставок ещё нет.</div>}
            </div>
            <div className="mt-3 flex justify-end"><Button variant="secondary" onClick={() => setHistory(null)}>Закрыть</Button></div>
          </div>
        </div>
      )}
    </div>
  )
}
