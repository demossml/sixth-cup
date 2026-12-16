import { describe, expect, it } from 'vitest'
import type { Actual, Employee, TSResp } from './types'
import { hoursText, resolveDayEntries } from './dayEntries'

const A: Employee = { id: 1, name: 'Иванов Владислав', firstName: 'Владислав', role: 'Бариста', storeUuid: 'S', evotorEmployeeUuid: 'emp-a' }
const B: Employee = { id: 2, name: 'Петров Иван', firstName: 'Иван', role: 'Бариста', storeUuid: 'S', evotorEmployeeUuid: 'emp-b' }
const day = '2026-12-10'
function base(over: Partial<TSResp> = {}): TSResp {
  return {
    storeUuid: 'S', month: '2026-12', timezone: 'Europe/Moscow', employees: [A, B], days: [day],
    planned: [], rawActual: [], actual: [], reconciliation: [], published: null, summary: {},
    period: { id: 1, key: '2026-12', kind: 'month', start: '2026-12-01', end: '2026-12-31', status: 'draft', revision: 1, locked: false, closedAt: null, postedAt: null, currentSnapshotId: null },
    ...over,
  }
}
const planA = { staffId: 1, evotorEmployeeUuid: 'emp-a', employeeName: A.name, day, status: 'work', start: '09:00', end: '18:00', label: null, source: 'manual', version: 1 }
function act(uuid: string, name: string, extra: Partial<Actual> = {}): Actual {
  return { day, employeeUuid: uuid, employeeName: name, sourceKind: 'cash_shift', sourceRef: 's1', startedAt: null, endedAt: null, minutes: 540, ...extra }
}

describe('resolveDayEntries', () => {
  it('shows one entry when plan and fact are the same employee', () => {
    const entries = resolveDayEntries(base({ planned: [planA], actual: [act('emp-a', A.name)] }), day)
    expect(entries).toHaveLength(1)
    expect(entries[0].kind).toBe('matched')
  })
  it('shows replacement pending for another employee and approved after approval', () => {
    const ts = base({ planned: [planA], actual: [act('emp-b', B.name, { rawEmployeeUuid: 'emp-a', rawEmployeeName: A.name })] })
    const pending = resolveDayEntries(ts, day)
    expect(pending).toHaveLength(1)
    expect(pending[0].kind).toBe('replacement')
    expect(pending[0].approvalStatus).toBe('pending')
    expect(pending[0].planEmp?.firstName).toBe('Владислав')
    expect(pending[0].factEmp?.firstName).toBe('Иван')
    const approved = resolveDayEntries({ ...ts, replacementApprovals: [{ id: 1, day, planStaffId: 1, factEmployeeUuid: 'emp-b', factEmployeeName: B.name, status: 'approved', reasonCode: 'employee_replacement', reasonDetail: null, approvedBy: 'owner', approvedAt: 1 }] }, day)
    expect(approved[0].approvalStatus).toBe('approved')
  })
  it('shows one other-login entry when fact is mapped to plan employee', () => {
    const ts = base({ planned: [planA], actual: [act('emp-a', A.name, { rawEmployeeUuid: 'emp-x', rawEmployeeName: 'Другой логин' })] })
    const entries = resolveDayEntries(ts, day)
    expect(entries).toHaveLength(1)
    expect(entries[0].kind).toBe('other_login')
    expect(entries[0].salaryEmp?.id).toBe(1)
  })
  it('shows fact-only for unscheduled worker', () => {
    const ts = base({ actual: [act('emp-b', B.name)] })
    const entries = resolveDayEntries(ts, day)
    expect(entries).toHaveLength(1)
    expect(entries[0].kind).toBe('fact_only')
    expect(entries[0].salaryEmp?.id).toBe(2)
  })

  it('does not merge two different employees with the same first name', () => {
    const AnnaPlan: Employee = { id: 1, name: 'Иванова Анна', firstName: 'Анна', role: 'Бариста', storeUuid: 'S', evotorEmployeeUuid: 'emp-a' }
    const AnnaFact: Employee = { id: 3, name: 'Сидорова Анна', firstName: 'Анна', role: 'Бариста', storeUuid: 'S', evotorEmployeeUuid: 'emp-c' }
    const ts = base({ employees: [AnnaPlan, AnnaFact], planned: [{ ...planA, staffId: 1, evotorEmployeeUuid: 'emp-a', employeeName: AnnaPlan.name }], actual: [act('emp-c', AnnaFact.name)] })
    // different UUIDs, same first name but different full names -> replacement not matched
    const entries = resolveDayEntries(ts, day)
    expect(entries[0].kind).toBe('replacement')
    expect(entries[0].sameNameHint).toBe(true)
  })

  it('does not show plan = fact when shift is still open', () => {
    const ts = base({
      planned: [planA],
      actual: [act('emp-a', A.name, { minutes: 0 })],
      reconciliation: [{ staffId: 1, evotorEmployeeUuid: 'emp-a', employeeName: A.name, day, planStatus: 'work', plannedMinutes: 540, plannedStart: '09:00', plannedEnd: '18:00', rawMinutes: 0, actualMinutes: 0, overrideMinutes: 0, match: 'open_shift', warnings: [] }] as any,
    })
    const entries = resolveDayEntries(ts, day)
    expect(entries[0].kind).toBe('plan_only')
    expect(entries[0].openShift).toBe(true)
    expect(entries[0].factMinutes).toBe(0)
  })

  it('formats duration in hours and minutes', () => {
    expect(hoursText(540)).toBe('9 ч')
    expect(hoursText(90)).toBe('1 ч 30 мин')
    expect(hoursText(435)).toBe('7 ч 15 мин')
  })
})
