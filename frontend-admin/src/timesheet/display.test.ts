import { describe, expect, it } from 'vitest'
import { employeeFirstName, templateHoursForDay } from './types'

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
})
