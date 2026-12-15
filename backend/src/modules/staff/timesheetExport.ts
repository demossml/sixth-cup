/** XLSX/CSV/JSON/Т-13-compatible export of a timesheet period snapshot. */
import * as XLSX from 'xlsx'
import type { PeriodRow } from './timesheetLocks'

export type ExportFormat = 'xlsx' | 'csv' | 'json' | 't13'

type AnyRow = Record<string, any>

export type PeriodSnapshotPayload = {
  period?: Partial<PeriodRow>
  storeName?: string | null
  timezone?: string
  timesheet?: AnyRow
  payroll?: AnyRow
  audit?: AnyRow[]
  acceptedWarnings?: string[]
  rollupOf?: unknown
  generatedAt?: number
}

const DAY_CODES: Record<string, string> = {
  work: 'Я',
  off: 'В',
  vacation: 'ОТ',
  sick: 'Б',
  preliminary: '—',
  draft: '—',
}

function dayNumber(day: string): number {
  return Number(String(day).slice(8, 10))
}

function rowsFromReconciliation(ts: AnyRow): unknown[][] {
  const rec = Array.isArray(ts?.reconciliation) ? ts.reconciliation : []
  return rec.map((r: AnyRow) => [
    r.day, r.employeeName, r.planStatus ?? '', r.plannedStart ?? '', r.plannedEnd ?? '',
    r.match ?? '', r.plannedMinutes ?? 0, r.rawMinutes ?? 0, r.actualMinutes ?? 0,
    r.overrideMinutes ?? 0, Array.isArray(r.warnings) ? r.warnings.join('; ') : '',
  ])
}

function payrollRows(payroll: AnyRow): unknown[][] {
  const rows = Array.isArray(payroll?.rows) ? payroll.rows : []
  return rows.map((r: AnyRow) => [
    r.employeeName ?? '', r.plannedMinutes ?? 0, r.rawActualMinutes ?? 0, r.overrideMinutes ?? 0,
    r.effectiveMinutes ?? 0, r.hourlyRateKop ?? '', r.grossAmountKop ?? r.amountKop ?? '',
    r.deductionsKop ?? 0, r.netAmountKop ?? r.amountKop ?? '',
    Array.isArray(r.warnings) ? r.warnings.join('; ') : '',
  ])
}

function t13Sheet(ts: AnyRow, payload: PeriodSnapshotPayload): unknown[][] {
  const employees = Array.isArray(ts?.employees) ? ts.employees : []
  const planned = Array.isArray(ts?.planned) ? ts.planned : []
  const month = String(ts?.month ?? '')
  const days = month ? Array.from({ length: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate() }, (_, i) => i + 1) : []
  const out: unknown[][] = [
    ['Табель учёта рабочего времени (совместимый экспорт)'],
    ['Точка', payload.storeName ?? ts?.storeName ?? '', 'Период', payload.period?.period_key ?? month, 'Ревизия', payload.period?.revision ?? ''],
    ['Сотрудник', ...days.map(String), 'Итого дней', 'Итого часов'],
  ]
  for (const e of employees) {
    const cells = days.map((d) => {
      const day = `${month}-${String(d).padStart(2, '0')}`
      const p = planned.find((x: AnyRow) => Number(x.staffId) === Number(e.id) && x.day === day)
      if (!p) return ''
      return DAY_CODES[String(p.status)] ?? String(p.status ?? '')
    })
    const workDays = planned.filter((p: AnyRow) => Number(p.staffId) === Number(e.id) && (p.status === 'work' || p.status === 'approved')).length
    let minutes = 0
    for (const p of planned) {
      if (Number(p.staffId) !== Number(e.id) || !(p.status === 'work' || p.status === 'approved')) continue
      const [ah, am] = String(p.start ?? '').split(':').map(Number)
      const [bh, bm] = String(p.end ?? '').split(':').map(Number)
      if ([ah, am, bh, bm].every(Number.isFinite) && bh * 60 + bm > ah * 60 + am) minutes += bh * 60 + bm - (ah * 60 + am)
    }
    out.push([e.name ?? '', ...cells, workDays, Number((minutes / 60).toFixed(2))])
  }
  return out
}

export function buildTimesheetExport(
  payload: PeriodSnapshotPayload,
  format: ExportFormat,
): { buffer: Buffer | string; contentType: string; ext: string; filename: string } {
  const ts = payload.timesheet ?? {}
  const period = payload.period ?? {}
  const base = `timesheet-${period.store_uuid ?? 'store'}-${period.period_key ?? 'period'}`
  if (format === 'json') {
    return {
      buffer: JSON.stringify({ ...payload, exportedAt: Date.now() }, null, 2),
      contentType: 'application/json; charset=utf-8',
      ext: 'json',
      filename: `${base}.json`,
    }
  }
  if (format === 'csv') {
    const rec = rowsFromReconciliation(ts)
    const pay = payrollRows(payload.payroll ?? {})
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v)
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const lines = [
      ['Раздел', 'День/Сотрудник', 'План', 'Факт', 'В расчёте', 'Дополнительно'],
      ...rec.map((r) => ['Табель', `${r[0]} / ${r[1]}`, `${r[2] ?? ''} ${r[3] ?? ''}-${r[4] ?? ''}`.trim(), r[7], r[8], `${r[5]} ${r[10] ?? ''}`.trim()]),
      ...pay.map((r) => ['Зарплата', r[0], `план ${r[1]} мин`, `факт ${r[2]} мин`, `расчёт ${r[4]} мин`, `ставка ${r[5]} начислено ${r[6]} удержано ${r[7]} к выплате ${r[8]}`]),
    ]
    return {
      buffer: '\uFEFF' + lines.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n',
      contentType: 'text/csv; charset=utf-8',
      ext: 'csv',
      filename: `${base}.csv`,
    }
  }
  const wb = XLSX.utils.book_new()
  const title = payload.storeName ?? ts.storeName ?? period.store_uuid ?? ''
  const meta: unknown[][] = [
    ['Табель 6.7', title, 'Период', period.period_key ?? '', 'Статус', period.status ?? '', 'Ревизия', period.revision ?? ''],
    ['Сформировано', new Date(payload.generatedAt ?? Date.now()).toISOString(), 'Часовой пояс', payload.timezone ?? ts.timezone ?? ''],
  ]
  const emp = Array.isArray(ts.employees) ? ts.employees : []
  const planned = Array.isArray(ts.planned) ? ts.planned : []
  const month = String(ts.month ?? '')
  const dayCount = month ? Number(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()) : 0
  const tab: unknown[][] = [
    ...meta,
    [],
    ['Сотрудник', ...Array.from({ length: dayCount }, (_, i) => String(i + 1)), 'Итого'],
  ]
  for (const e of emp) {
    const cells = Array.from({ length: dayCount }, (_, i) => {
      const day = `${month}-${String(i + 1).padStart(2, '0')}`
      const p = planned.find((x: AnyRow) => Number(x.staffId) === Number(e.id) && x.day === day)
      if (!p) return ''
      if (p.status === 'work' || p.status === 'approved') return `${p.start ?? ''}-${p.end ?? ''}`.trim()
      return DAY_CODES[String(p.status)] ?? String(p.status ?? '')
    })
    tab.push([e.name ?? '', ...cells, ''])
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(tab), format === 't13' ? 'Т-13' : 'Табель')
  if (format === 't13') {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(t13Sheet(ts, payload)), 'Т-13 форма')
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['День', 'Сотрудник', 'План', 'Начало', 'Конец', 'Статус', 'План мин', 'Факт Эвотор мин', 'В расчёте мин', 'Корректировка мин', 'Предупреждения'],
    ...rowsFromReconciliation(ts),
  ]), 'План-факт')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Сотрудник', 'План мин', 'Факт Эвотор мин', 'Корректировка мин', 'В расчёте мин', 'Ставка коп/час', 'Начислено коп', 'Удержания коп', 'К выплате коп', 'Предупреждения'],
    ...payrollRows(payload.payroll ?? {}),
  ]), 'Зарплата')
  const payRows = Array.isArray(payload.payroll?.rows) ? payload.payroll.rows : []
  const dedRows: unknown[][] = []
  for (const r of payRows) {
    for (const d of (Array.isArray(r.deductions) ? r.deductions : [])) {
      dedRows.push([r.employeeName ?? '', d.businessDate ?? '', d.kind ?? '', d.amountKop ?? '', d.reason ?? '', d.basisDoc ?? '', d.targetPeriodKey ?? '', d.status ?? '', Array.isArray(d.warnings) ? d.warnings.join('; ') : ''])
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Сотрудник', 'Дата', 'Тип', 'Сумма коп', 'Причина', 'Основание', 'Период', 'Статус', 'Предупреждения'],
    ...dedRows,
  ]), 'Взыскания')
  const auditRows = Array.isArray(payload.audit) ? payload.audit : []
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Дата', 'Действие', 'Объект', 'Актор', 'Причина', 'Ревизия'],
    ...auditRows.map((a: AnyRow) => [a.created_at ? new Date(Number(a.created_at)).toISOString() : '', a.action ?? '', a.entity_type ?? '', a.actor ?? '', a.reason ?? '', a.revision ?? '']),
  ]), 'История')
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  return {
    buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
    filename: `${base}.xlsx`,
  }
}
