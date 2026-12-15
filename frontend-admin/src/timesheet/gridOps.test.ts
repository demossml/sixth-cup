import { describe, expect, it } from 'vitest'
import { parseCellInput, parseTSV, serializeTSV, normalizeRect, fillDown, nextCoord, pushUndo } from './gridOps'
import { daysInMonth, dowMon, monthGrid, shiftMonth, dragMovePayload } from './calendarOps'

describe('timesheet grid ops', () => {
  it('parses TSV/CSV and serializes ranges', () => {
    expect(parseTSV('09:00-18:00\tВ\nОТ\tБ')).toEqual([['09:00-18:00', 'В'], ['ОТ', 'Б']])
    expect(parseTSV('"a,b",c\n1,2')).toEqual([['a,b', 'c'], ['1', '2']])
    expect(serializeTSV([['a', 'b'], ['1', '2']])).toBe('a\tb\n1\t2')
  })
  it('normalizes cell inputs and selection', () => {
    expect(parseCellInput('9:00-18:00')).toEqual({ status: 'work', start: '09:00', end: '18:00' })
    expect(parseCellInput('В')).toEqual({ status: 'off' })
    expect(parseCellInput('что-то')).toBeNull()
    expect(normalizeRect({ r: 3, c: 4 }, { r: 1, c: 2 })).toEqual({ r1: 1, c1: 2, r2: 3, c2: 4 })
    expect(fillDown('x', 3)).toEqual(['x', 'x', 'x'])
    expect(nextCoord('ArrowRight', { r: 0, c: 0 }, 2, 3)).toEqual({ r: 0, c: 1 })
    expect(pushUndo([], { before: 1, after: 2 }, 1)).toHaveLength(1)
  })
})

describe('timesheet calendar ops', () => {
  it('computes month grid and drag move safely', () => {
    expect(daysInMonth('2026-12')).toBe(31)
    expect(daysInMonth('2026-02')).toBe(28)
    expect(dowMon('2026-12', 1)).toBe(1)
    const days = monthGrid('2026-12')
    expect(days.length % 7).toBe(0)
    expect(days.filter((d) => d.date).length).toBe(31)
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    const map = new Map([['1|2026-12-01', { status: 'work' }]])
    const moved = dragMovePayload(map, 1, '2026-12-01', '2026-12-02')
    expect(moved.has('1|2026-12-01')).toBe(false)
    expect(moved.get('1|2026-12-02')).toEqual({ status: 'work' })
  })
})
