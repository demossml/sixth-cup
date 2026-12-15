import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { Button, Card, Field, Input } from '../ui/kit'

type Employee = { staffId: number; name: string }
type Deduction = { id: number; staffId: number; employeeName?: string | null; amountKop: number; kind: string; reason: string; basisDoc?: string | null; businessDate: string; targetPeriodKey: string; status: string; warnings?: string[] }
type DeductionsResp = { deductions: Deduction[]; totals: { amountKop: number } }
const KIND_LABEL: Record<string, string> = { fine: 'Штраф', depremirovanie: 'Депремирование', material_damage: 'Материальный ущерб', other: 'Иное удержание' }
const WARN_LABEL: Record<string, string> = { fine_legal_warning: 'По ТК РФ дисциплинарный штраф не входит в перечень удержаний из зарплаты. Проверьте основание/оформление.', fine_without_basis: 'У штрафа не указано основание.', deduction_without_basis: 'Не указано основание удержания.' }

export default function DeductionsPanel({ storeUuid, month, employees, canWrite, onChanged }: {
  storeUuid: string; month: string; employees: Employee[]; canWrite: boolean; onChanged: () => void
}) {
  const list = useApi<DeductionsResp>(storeUuid ? `/timesheet/deductions?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}` : null)
  const [staffId, setStaffId] = useState('')
  const [amount, setAmount] = useState('')
  const [kind, setKind] = useState('fine')
  const [businessDate, setBusinessDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [targetPeriodKey, setTargetPeriodKey] = useState(`${month}-1`)
  const [reason, setReason] = useState('')
  const [basisDoc, setBasisDoc] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  useEffect(() => { if (!staffId && employees.length) setStaffId(String(employees[0].staffId)) }, [employees, staffId])
  useEffect(() => { setTargetPeriodKey(`${month}-1`) }, [month])
  const amountKop = Math.round(Number(amount.replace(',', '.')) * 100)
  const create = async () => {
    setBusy(true); setError(''); setWarnings([])
    try {
      const r = await api<{ deduction?: { warnings?: string[] } }>('/timesheet/deductions', {
        method: 'POST',
        body: JSON.stringify({ storeUuid, staffId: Number(staffId), amountKopecks: amountKop, kind, reason, basisDoc: basisDoc || null, businessDate, targetPeriodKey }),
      })
      setWarnings(r.deduction?.warnings ?? [])
      setAmount(''); setReason(''); setBasisDoc(''); list.reload(); onChanged()
    } catch (e: unknown) { setError(e instanceof Error ? e.message : 'Не удалось добавить взыскание') }
    finally { setBusy(false) }
  }
  const cancel = async (d: Deduction) => {
    const r = window.prompt('Причина отмены взыскания')
    if (!r || r.trim().length < 3) return
    setBusy(true); setError('')
    try { await api(`/timesheet/deductions/${d.id}/cancel`, { method: 'POST', body: JSON.stringify({ storeUuid, reason: r.trim() }) }); list.reload(); onChanged() }
    catch (e: unknown) { setError(e instanceof Error ? e.message : 'Не удалось отменить') }
    finally { setBusy(false) }
  }
  return (
    <div className="grid gap-4">
      {canWrite && (
        <Card>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Сотрудник (из Эвотора)">
              <select className="st-input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                {employees.map((e) => <option key={e.staffId} value={e.staffId}>{e.name}</option>)}
              </select>
            </Field>
            <Field label="Сумма, ₽"><Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="например 500" /></Field>
            <Field label="Тип">
              <select className="st-input" value={kind} onChange={(e) => setKind(e.target.value)}>
                {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="Дата события"><Input type="date" value={businessDate} onChange={(e) => setBusinessDate(e.target.value)} /></Field>
            <Field label="Период удержания">
              <select className="st-input" value={targetPeriodKey} onChange={(e) => setTargetPeriodKey(e.target.value)}>
                <option value={`${month}-1`}>1–15 {month}</option>
                <option value={`${month}-2`}>16–конец {month}</option>
                <option value={month}>Месяц {month}</option>
              </select>
            </Field>
            <Field label="Основание / документ"><Input value={basisDoc} onChange={(e) => setBasisDoc(e.target.value)} placeholder="Акт/приказ №" /></Field>
            <Field label="Причина"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="за что удержание" /></Field>
            <div className="flex items-end"><Button loading={busy} disabled={!staffId || !(amountKop > 0) || reason.trim().length < 3} onClick={() => void create()}>Добавить взыскание</Button></div>
          </div>
          {kind === 'fine' && <div className="mt-2 text-xs text-warn">По ТК РФ дисциплинарный штраф не входит в перечень удержаний из зарплаты. Используйте основание/акт или депремирование; программа не заменяет юридическую проверку.</div>}
          {warnings.length > 0 && <div className="mt-2 text-xs text-warn">{warnings.map((w) => <div key={w}>• {WARN_LABEL[w] || w}</div>)}</div>}
          {error && <div className="mt-2 text-xs text-bad">{error}</div>}
        </Card>
      )}
      <Card pad={false}>
        {list.loading && !list.data && <div className="p-4">Загрузка…</div>}
        {list.error && <div className="p-4 text-bad">{list.error}</div>}
        {list.data && (
          <div className="ts-overflow">
            <table className="ts-grid">
              <thead><tr><th>Дата</th><th>Сотрудник</th><th>Тип</th><th>Сумма</th><th>Причина / основание</th><th>Период</th><th>Статус</th><th /></tr></thead>
              <tbody>
                {list.data.deductions.map((d) => (
                  <tr key={d.id}>
                    <td>{d.businessDate}</td><td>{d.employeeName || `#${d.staffId}`}</td><td>{KIND_LABEL[d.kind] || d.kind}</td>
                    <td>{(d.amountKop / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 })} ₽</td>
                    <td>{d.reason}{d.basisDoc ? <div className="text-[10px] text-ink-secondary">{d.basisDoc}</div> : null}</td>
                    <td>{d.targetPeriodKey}</td><td>{d.status === 'active' ? 'Активно' : 'Отменено'}</td>
                    <td>{canWrite && d.status === 'active' && <Button size="sm" variant="ghost" onClick={() => void cancel(d)}>Отменить</Button>}</td>
                  </tr>
                ))}
                {!list.data.deductions.length && <tr><td colSpan={8} className="text-ink-secondary">Взысканий за месяц нет.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
