export type StoreRow = { uuid: string; name: string }
export type Employee = {
  id: number; name: string; firstName?: string | null; lastName?: string | null; role: string; position?: string | null; evotorRole?: string | null;
  storeUuid: string | null; evotorEmployeeUuid: string | null; stores?: string[];
}
export type Plan = {
  staffId: number; evotorEmployeeUuid?: string | null; employeeName?: string; day: string; status: string;
  start: string | null; end: string | null; label: string | null; source: string; version: number; updatedAt?: number | null; mode?: string | null; tag?: string | null;
}
export type Actual = {
  day: string; employeeUuid: string | null; employeeName: string | null; sourceKind: string; sourceRef: string | null;
  startedAt: number | null; endedAt: number | null; minutes: number; openUuid?: string | null; closeUuid?: string | null;
  openName?: string | null; closeName?: string | null; corrected?: boolean; overrideId?: number | null;
  overrideReason?: string | null; payrollInclude?: boolean; startedAtText?: string | null; endedAtText?: string | null;
  rawEmployeeUuid?: string | null; rawEmployeeName?: string | null;
}
export type ReplacementApproval = {
  id: number; day: string; planStaffId: number; factEmployeeUuid: string; factEmployeeName: string | null;
  status: string; reasonCode: string | null; reasonDetail: string | null; approvedBy: string; approvedAt: number;
}
export type Recon = {
  staffId: number | null; evotorEmployeeUuid: string | null; employeeName: string; day: string; planStatus: string | null;
  match: string; plannedMinutes: number; rawMinutes: number; actualMinutes: number; overrideMinutes: number;
  plannedStart?: string | null; plannedEnd?: string | null; actual: Actual[]; rawActual: Actual[]; overrides: number[]; warnings: string[];
}
export type PeriodInfo = {
  id: number; key: string; kind: 'half_1' | 'half_2' | 'month'; start: string; end: string;
  status: 'draft' | 'closed' | 'posted' | 'reopened' | 'reversed'; revision: number; locked: boolean;
  closedAt: number | null; postedAt: number | null; currentSnapshotId: number | null;
}
export type TSResp = {
  storeUuid: string; month: string; timezone: string; storeName?: string | null;
  employees: Employee[]; days: string[]; planned: Plan[]; rawActual: Actual[]; actual: Actual[];
  reconciliation: Recon[]; published: { publishedAt: number | null; publishedBy: string | null; version: number } | null;
  summary: Record<string, number>; period: PeriodInfo; sync?: { lastSyncedAt: number | null; employees: number; devices: number };
  alerts?: Array<{ id: number; kind: string; day?: string | null; employee_uuid?: string | null; minutes?: number | null }>;
  fromSnapshot?: boolean;
  periods?: { half_1: PeriodLite; half_2: PeriodLite; month: PeriodLite };
  templateStatus?: TemplateStatus;
  replacementApprovals?: ReplacementApproval[];
  shiftDefaults?: { peakStart: string; peakEnd: string };
}
export type PeriodLite = { id: number; key: string; kind: string; start: string; end: string; status: string; revision: number; locked: boolean };
export type TemplateStatus = {
  hasTemplate: boolean; applied: boolean;
  template: { id: number; name: string; isDefault: number; workdayStart: string; workdayEnd: string; autoApply: boolean; version: number; days?: Array<{ weekday: number; status: string; start: string | null; end: string | null }> } | null;
  employees: number; workingDays?: number; manualDays: number; templateDays: number; lockedDays: number; currentMonth?: string;
  application?: unknown;
};
export type Template = {
  id: number; storeUuid?: string; name: string; isDefault: number
  workdayStart?: string | null; workdayEnd?: string | null; autoApply?: number; version?: number
  days: { weekday: number; status: string; start?: string | null; end?: string | null }[]
}
export type Override = {
  id: number; business_day: string; source_kind: string; source_ref: string | null; effective_employee_uuid: string | null;
  effective_employee_name: string | null; minutes_override: number | null; payroll_include: number; reason: string;
  status: string; created_by: string; created_at: number;
}
export type Me = {
  role: 'owner' | 'manager' | 'accountant' | 'viewer' | string;
  canWrite?: boolean; canTimesheetWrite?: boolean; canClose?: boolean; canPost?: boolean;
  canReopen?: boolean; canReopenPosted?: boolean; canPayroll?: boolean; canExport?: boolean;
  permissions?: string[];
}
export type PeriodListResp = { periods: Array<{ id: number; periodKey: string; kind: string; periodStart: string; periodEnd: string; status: string; revision: number }> }
export type PreflightResp = {
  period: PeriodInfoLike;
  blockers: Array<{ code: string; key: string; message: string; day?: string | null; staffId?: number | null; employeeName?: string | null }>;
  warnings: Array<{ code: string; key: string; message: string; day?: string | null; staffId?: number | null; employeeName?: string | null }>;
}
export type PeriodInfoLike = {
  id: number; store_uuid: string; period_key: string; kind: string; period_start: string; period_end: string;
  status: string; revision: number; current_snapshot_id: number | null;
}
export function employeeFirstName(emp: { name?: string | null; firstName?: string | null } | null | undefined): string {
  const first = (emp?.firstName || '').trim()
  if (first) return first
  const parts = String(emp?.name || '').trim().split(/\s+/).filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 1] : (parts[0] || 'Сотрудник')
}

export function templateHoursForDay(template: TemplateStatus['template'] | null | undefined, day: string): { start: string; end: string } {
  const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  const td = template?.days?.find((d) => d.weekday === dow)
  return {
    start: td?.status === 'work' && td.start ? td.start : (template?.workdayStart || '09:00'),
    end: td?.status === 'work' && td.end ? td.end : (template?.workdayEnd || '18:00'),
  }
}

export function employeeIdentity(emp: Employee): string {
  return emp.evotorEmployeeUuid || `staff:${emp.id}`
}

export function actualsForCell(ts: TSResp, staffId: number, day: string): Actual[] {
  const emp = ts.employees.find((e) => e.id === staffId)
  const ids = new Set<string>([`staff:${staffId}`])
  if (emp?.evotorEmployeeUuid) ids.add(emp.evotorEmployeeUuid)
  const dayActual = ts.actual.filter((a) => a.day === day)
  const direct = dayActual.filter((a) =>
    (a.employeeUuid != null && ids.has(a.employeeUuid)) ||
    (a.rawEmployeeUuid != null && ids.has(a.rawEmployeeUuid)) ||
    (a.openUuid != null && ids.has(a.openUuid)) ||
    (a.closeUuid != null && ids.has(a.closeUuid)),
  )
  if (direct.length) return direct
  const hasPlan = ts.planned.some((p) => p.staffId === staffId && p.day === day)
  if (hasPlan) {
    const manual = dayActual.filter((a) => !a.rawEmployeeUuid)
    if (manual.length === 1) return manual
  }
  return []
}

export function employeeForActual(ts: TSResp, a: Actual | undefined): Employee | undefined {
  if (!a?.employeeUuid) return undefined
  return ts.employees.find((e) => employeeIdentity(e) === a.employeeUuid)
}

export const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
export const STATUS_LABEL: Record<string, string> = {
  work: 'Работа', off: 'Выходной', vacation: 'Отпуск', sick: 'Больничный', draft: 'Черновик',
  preliminary: 'Предварительно', approved: 'Утверждено',
}
export const STATUTS_SHORT: Record<string, string> = {
  off: 'В', vacation: 'ОТ', sick: 'Б', draft: 'Ч', preliminary: 'П', approved: 'У', work: '',
}
export const MATCH_LABEL: Record<string, string> = {
  ok: 'Совпало', expected: 'Ожидается', absent: 'Не вышел', late: 'Опоздание', early: 'Ранний уход',
  partial: 'Частично', replacement: 'Замена', unscheduled: 'Вне графика', off_but_worked: 'Работал в выходной',
  open_shift: 'Смена открыта', unknown_employee: 'Сотрудник не определён', no_plan: 'Нет плана', off: 'Выходной',
}
export function minuteText(m: number | null | undefined) {
  const v = Number(m) || 0
  const h = Math.floor(v / 60), mi = v % 60
  return mi ? `${h} ч ${mi} мин` : `${h} ч`
}
export function planText(p: Plan | undefined): string {
  if (!p) return ''
  if (p.status === 'work' || p.status === 'approved') return p.start && p.end ? `${p.start}–${p.end}` : 'Работа'
  return STATUS_LABEL[p.status] ?? p.status
}
export function cellCode(p: Plan | undefined): string {
  if (!p) return ''
  if (p.status === 'work' || p.status === 'approved') return p.start && p.end ? `${p.start}-${p.end}` : 'Я'
  if (p.status === 'off') return 'В'
  if (p.status === 'vacation') return 'ОТ'
  if (p.status === 'sick') return 'Б'
  return p.status
}
export function matchTone(m: string): 'ok' | 'warn' | 'bad' | 'neutral' | 'brand' {
  if (m === 'ok') return 'ok'
  if (m === 'absent') return 'bad'
  if (['replacement', 'unscheduled', 'off_but_worked', 'unknown_employee'].includes(m)) return 'warn'
  if (m === 'open_shift' || m === 'expected') return 'brand'
  return 'neutral'
}
