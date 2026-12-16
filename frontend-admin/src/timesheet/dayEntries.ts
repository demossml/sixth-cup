import type { Actual, Employee, Plan, TSResp } from './types'
import { actualsForCell, employeeFirstName, employeeForActual, employeeIdentity } from './types'

export type DayEntryKind = 'matched' | 'other_login' | 'plan_only' | 'fact_only' | 'replacement' | 'unknown'

export type DayEntry = {
  key: string
  kind: DayEntryKind
  plan?: Plan
  planEmp?: Employee
  factEmp?: Employee
  facts: Actual[]
  planMinutes?: number
  factMinutes?: number
  salaryEmp?: Employee
  approvalStatus?: 'pending' | 'approved'
  sameNameHint?: boolean
  unknown?: boolean
  openShift?: boolean
}

function actualKey(a: Actual): string {
  if (a.overrideId != null) return `o:${a.overrideId}`
  return `${a.sourceKind}|${a.sourceRef ?? ''}|${a.employeeUuid ?? ''}|${a.rawEmployeeUuid ?? ''}|${a.minutes}|${a.startedAt ?? ''}`
}

function normName(s: string | null | undefined): string {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function samePerson(planEmp: Employee | undefined, factEmp: Employee | undefined, facts: Actual[]): boolean {
  if (planEmp && factEmp && employeeIdentity(planEmp) === employeeIdentity(factEmp)) return true
  const planName = normName(planEmp?.name)
  if (!planName) return false
  for (const f of facts) {
    const factName = normName(factEmp?.name ?? f.employeeName)
    if (factName && planName === factName) return true
  }
  return false
}
function sameFirstNameHint(planEmp: Employee | undefined, factEmp: Employee | undefined, facts: Actual[]): boolean {
  if (!planEmp) return false
  const pf = normName(employeeFirstName(planEmp))
  if (!pf) return false
  if (factEmp && normName(employeeFirstName(factEmp)) === pf) return true
  return facts.some((f) => normName(f.employeeName) === pf && (factEmp ? employeeIdentity(planEmp) !== employeeIdentity(factEmp) : true))
}

function hashKey(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h) || 1
}

function parseHM(v: string | null | undefined): number | null {
  if (!v) return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim())
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
export function planMinutesOf(plan: Plan | undefined): number {
  if (!plan || !(plan.status === 'work' || plan.status === 'approved')) return 0
  const a = parseHM(plan.start), b = parseHM(plan.end)
  return a != null && b != null && b > a ? b - a : 0
}
export function factMinutesOf(facts: Actual[]): number {
  return facts.reduce((sum, a) => sum + Math.max(0, Number(a.minutes) || 0), 0)
}
export function hoursText(minutes: number | null | undefined): string {
  const m = Math.max(0, Math.round(Number(minutes) || 0))
  if (!m) return '0 ч'
  const h = m / 60
  return Number.isInteger(h) ? `${h} ч` : `${h.toFixed(1).replace('.', ',')} ч`
}
export function resolveDayEntries(ts: TSResp, day: string): DayEntry[] {
  const approvals = ts.replacementApprovals ?? []
  const planned = ts.planned.filter((p) => p.day === day)
  const claimed = new Set<string>()
  const out: DayEntry[] = []

  for (const p of planned) {
    const planEmp = ts.employees.find((e) => e.id === p.staffId)
    const facts = planEmp ? actualsForCell(ts, planEmp.id, day) : []
    for (const f of facts) claimed.add(actualKey(f))
    const rec = ts.reconciliation.find((r) => r.staffId === p.staffId && r.day === day)
    if (rec?.match === 'open_shift') {
      out.push({ key: `plan:${p.staffId}:${day}`, kind: 'plan_only', plan: p, planEmp, facts, planMinutes: planMinutesOf(p), factMinutes: 0, openShift: true })
      continue
    }
    if (!facts.length) {
      out.push({ key: `plan:${p.staffId}:${day}`, kind: 'plan_only', plan: p, planEmp, facts: [], planMinutes: planMinutesOf(p), factMinutes: 0 })
      continue
    }
    const factEmp = facts.map((f) => employeeForActual(ts, f)).find(Boolean)
    if (samePerson(planEmp, factEmp, facts)) {
      const planIdentity = planEmp ? employeeIdentity(planEmp) : null
      const rawDifferent = facts.some((f) => (f.rawEmployeeUuid && f.rawEmployeeUuid !== planIdentity) || (f.rawEmployeeName && normName(f.rawEmployeeName) && normName(f.rawEmployeeName) !== normName(planEmp?.name)))
      out.push({
        key: `match:${p.staffId}:${day}`,
        kind: rawDifferent ? 'other_login' : 'matched',
        plan: p, planEmp, factEmp: factEmp ?? planEmp, facts,
        planMinutes: planMinutesOf(p), factMinutes: factMinutesOf(facts),
        salaryEmp: planEmp ?? factEmp ?? factEmp,
      })
      continue
    }
    const factIdentity = factEmp ? employeeIdentity(factEmp) : String(facts[0]?.employeeUuid ?? '')
    const approval = approvals.find((a) => a.day === day && Number(a.planStaffId) === p.staffId && (a.factEmployeeUuid === factIdentity || (factEmp?.evotorEmployeeUuid && a.factEmployeeUuid === factEmp.evotorEmployeeUuid)))
    out.push({
      key: `repl:${p.staffId}:${factIdentity}:${day}`,
      kind: 'replacement',
      plan: p, planEmp, factEmp: factEmp ?? undefined, facts,
      planMinutes: planMinutesOf(p), factMinutes: factMinutesOf(facts),
      salaryEmp: factEmp ?? planEmp,
      approvalStatus: approval?.status === 'approved' ? 'approved' : 'pending',
      sameNameHint: sameFirstNameHint(planEmp, factEmp, facts),
    })
  }

  const remaining = ts.actual.filter((a) => a.day === day && !claimed.has(actualKey(a)))
  const groups = new Map<string, { emp?: Employee; facts: Actual[]; name: string; uuid: string }>()
  for (const a of remaining) {
    const emp = employeeForActual(ts, a)
    const key = emp ? `e:${emp.id}` : `u:${a.employeeUuid ?? a.employeeName ?? 'unknown'}`
    const g = groups.get(key) ?? { emp, facts: [], name: emp?.name ?? a.employeeName ?? 'Сотрудник не определён', uuid: a.employeeUuid ?? '' }
    g.facts.push(a)
    groups.set(key, g)
  }
  for (const g of groups.values()) {
    const emp = g.emp ?? {
      id: -hashKey(g.uuid || g.name), name: g.name, firstName: g.name, role: '', position: '',
      storeUuid: null, evotorEmployeeUuid: g.uuid || null,
    } as Employee
    out.push({
      key: `fact:${g.emp ? g.emp.id : g.uuid || g.name}:${day}`,
      kind: g.emp ? 'fact_only' : 'unknown',
      factEmp: emp, salaryEmp: emp, facts: g.facts, planMinutes: 0, factMinutes: factMinutesOf(g.facts), unknown: !g.emp,
    })
  }
  return out.sort((a, b) => String(a.plan?.start ?? '99').localeCompare(String(b.plan?.start ?? '99')) || employeeFirstName(a.planEmp ?? a.factEmp).localeCompare(employeeFirstName(b.planEmp ?? b.factEmp)))
}
