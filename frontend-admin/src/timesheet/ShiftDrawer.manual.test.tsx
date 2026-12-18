// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ShiftDrawer from './ShiftDrawer'
import { actualsForCell, type TSResp } from './types'

const emp = { id: 7, name: 'Анна', firstName: 'Анна', role: 'Бариста', position: 'Бариста', evotorRole: 'CASHIER', storeUuid: 'S1', evotorEmployeeUuid: 'emp-7' }
const ts = {
  storeUuid: 'S1', month: '2026-12', timezone: 'Europe/Moscow', days: ['2026-12-10'],
  employees: [emp],
  planned: [{ staffId: 7, evotorEmployeeUuid: 'emp-7', employeeName: 'Анна', day: '2026-12-10', status: 'work', start: '09:00', end: '18:00', label: null, source: 'admin', version: 1, updatedAt: null, mode: null, tag: null }],
  rawActual: [], actual: [],
  reconciliation: [{ staffId: 7, day: '2026-12-10', match: 'plan_only', rawActual: [], warnings: [] }],
  summary: {}, published: null,
  period: { id: 1, key: '2026-12', kind: 'month', start: '2026-12-01', end: '2026-12-31', status: 'reopened', revision: 2, locked: false, closedAt: null, postedAt: null, currentSnapshotId: null },
  periods: {
    half_1: { id: 2, key: '2026-12-1', kind: 'half_1', start: '2026-12-01', end: '2026-12-15', status: 'reopened', revision: 2, locked: false },
    half_2: { id: 3, key: '2026-12-2', kind: 'half_2', start: '2026-12-16', end: '2026-12-31', status: 'draft', revision: 0, locked: false },
    month: { id: 1, key: '2026-12', kind: 'month', start: '2026-12-01', end: '2026-12-31', status: 'reopened', revision: 2, locked: false },
  },
  templateStatus: { hasTemplate: false, applied: false, template: null, employees: 1, manualDays: 0, templateDays: 0, lockedDays: 0 },
} as unknown as TSResp

describe('ShiftDrawer manual fact UI', () => {
  it('saves entered hours as manual_fact', async () => {
    const onSaveOverride = vi.fn(async (_input: any) => {})
    const { container } = render(
      <ShiftDrawer
        open selected={{ staffId: 7, day: '2026-12-10' }} ts={ts} overrides={[]} locked={false} busy=""
        onClose={() => {}} onSavePlan={async () => {}} onSaveOverride={onSaveOverride} onRevertOverride={async () => {}}
      />,
    )
    const nums = container.querySelectorAll('input[type="number"]')
    expect(nums.length).toBeGreaterThanOrEqual(2)
    fireEvent.change(nums[0], { target: { value: '6' } })
    fireEvent.change(nums[1], { target: { value: '30' } })
    fireEvent.click(screen.getByText('Сохранить часы'))
    expect(onSaveOverride).toHaveBeenCalledTimes(1)
    expect(onSaveOverride.mock.calls[0][0]).toMatchObject({ effectiveStaffId: 7, minutesOverride: 390, sourceKind: 'manual_fact' })
  })
  it('reads manual_fact actual back for the selected employee even when plan exists', () => {
    const tsWithFact = { ...ts, actual: [{ day: '2026-12-10', employeeUuid: 'emp-7', employeeName: 'Анна', sourceKind: 'manual_fact', minutes: 390, overrideId: 11 }] } as unknown as TSResp
    const rows = actualsForCell(tsWithFact, 7, '2026-12-10')
    expect(rows).toHaveLength(1)
    expect(rows[0].sourceKind).toBe('manual_fact')
    expect(rows[0].minutes).toBe(390)
  })

})
