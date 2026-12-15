import { describe, expect, it } from 'vitest'
import { actualsForCell, employeeFirstName, templateHoursForDay, type TSResp } from './types'

describe('timesheet display helpers', () => {
  it('uses Evotor first name and does not show surname', () => {
    expect(employeeFirstName({ name: 'Иванова Анна', firstName: 'Анна' })).toBe('Анна')
    expect(employeeFirstName({ name: 'Петров Пётр Петрович', firstName: 'Пётр' })).toBe('Пётр')
    expect(employeeFirstName({ name: 'Иванова Анна' })).toBe('Анна')
    expect(employeeFirstName({ name: 'Борис' })).toBe('Борис')
  })
  it('takes default hours from template day', () => {
    const tpl = {
      id: 1, name: 'Основной', isDefault: 1, workdayStart: '10:00', workdayEnd: '20:00', autoApply: true, version: 1,
      days: [{ weekday: 0, status: 'work', start: '08:00', end: '16:00' }],
    }
    expect(templateHoursForDay(tpl, '2026-12-07')).toEqual({ start: '08:00', end: '16:00' })
    expect(templateHoursForDay(tpl, '2026-12-08')).toEqual({ start: '10:00', end: '20:00' })
    expect(templateHoursForDay(null, '2026-12-07')).toEqual({ start: '09:00', end: '18:00' })
  })

  it('resolves effective worker for the plan cell after replacement', () => {
    const emp = (id: number, name: string, firstName: string, uuid: string) => ({ id, name, firstName, role: '', storeUuid: 'S', evotorEmployeeUuid: uuid })
    const ts = {
      storeUuid: 'S', month: '2026-12', timezone: 'Europe/Moscow',
      employees: [emp(1, 'Иванова Анна', 'Анна', 'emp-a'), emp(2, 'Петров Борис', 'Борис', 'emp-b')],
      days: ['2026-12-10'], planned: [{ staffId: 1, day: '2026-12-10', status: 'work', start: '09:00', end: '18:00', label: null, source: 'manual', version: 1 }],
      rawActual: [{ day: '2026-12-10', employeeUuid: 'emp-a', employeeName: 'Анна', sourceKind: 'cash_shift', sourceRef: 's', startedAt: null, endedAt: null, minutes: 540 }],
      actual: [{ day: '2026-12-10', employeeUuid: 'emp-b', employeeName: 'Борис', sourceKind: 'cash_shift', sourceRef: 's', startedAt: null, endedAt: null, minutes: 540, rawEmployeeUuid: 'emp-a', overrideId: 7 }],
      reconciliation: [], published: null, summary: {}, period: { id: 1, key: '2026-12', kind: 'month', start: '2026-12-01', end: '2026-12-31', status: 'draft', revision: 0, locked: false, closedAt: null, postedAt: null, currentSnapshotId: null },
    } as unknown as TSResp
    expect(actualsForCell(ts, 1, '2026-12-10').map((a) => a.employeeName)).toEqual(['Борис'])
  })
})
