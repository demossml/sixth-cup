// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ToastProvider } from '../../ui/kit'
import { rowsTotalKop, validateRows, rowError, type RowDraft } from './invoiceModel'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; opts?: { method?: string; body?: unknown } }>,
  detail: null as null | { invoice: Record<string, unknown>; lines: Array<Record<string, unknown>> },
  error: '' as string,
  reject: null as null | Error,
}))

vi.mock('../../api/useApi', () => ({
  useApi: (path: string | null) => {
    if (!path) return { data: null, error: '', loading: false, reload: () => {} }
    if (path.startsWith('/purchases/invoices/')) return { data: state.detail, error: state.error, loading: false, reload: () => {} }
    if (path.startsWith('/stock/items')) return { data: { items: [{ id: 10, name: 'Мука', unit: 'kg' }, { id: 11, name: 'Сахар', unit: 'kg' }] }, error: '', loading: false, reload: () => {} }
    if (path.startsWith('/stock/stores')) return { data: { stores: [{ uuid: 'S1', name: 'Точка 1' }] }, error: '', loading: false, reload: () => {} }
    return { data: null, error: '', loading: false, reload: () => {} }
  },
}))
vi.mock('../../api/client', () => ({
  api: async (path: string, opts?: { method?: string; body?: unknown }) => {
    state.calls.push({ path, opts })
    if (state.reject) throw state.reject
    if (path === '/stock/items' && opts?.method === 'POST') return { id: 99, item: { id: 99, name: 'Новый сироп', unit: 'l' } }
    if (path === '/stock/items') return { items: [] }
    return {}
  },
}))

import InvoiceEditor from './InvoiceEditor'

const baseInvoice = {
  id: 6, supplierId: 1, supplierName: 'ООО Хербариста', storeUuid: 'S1', storeName: 'Точка 1',
  number: '6', invoiceDate: '2026-12-18', status: 'draft', totalKop: 28000, paidKop: 0, debtKop: 28000,
  dueAt: null, postedAt: null, notes: '', acceptancesCount: 0, canEditDraft: true,
  createdAt: 1797600000000, updatedAt: 1797600000000, linesCount: 2, totalQty: 3,
}
const baseLines = [
  { id: 1, stockItemId: 10, itemName: 'Мука', unit: 'kg', qty: 2, unitCostKop: 10000, lineTotalKop: 20000, expiresAt: null, lotCode: 'L1', batchId: null },
  { id: 2, stockItemId: 11, itemName: 'Сахар', unit: 'kg', qty: 1, unitCostKop: 8000, lineTotalKop: 8000, expiresAt: null, lotCode: null, batchId: null },
]

afterEach(() => { cleanup(); Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true }) })
beforeEach(() => {
  state.calls = []
  state.detail = { invoice: baseInvoice, lines: baseLines }
  state.error = ''
  state.reject = null
})

describe('invoice model', () => {
  it('validates empty/zero rows and calculates totals', () => {
    const row = { key: 'k', stockItemId: '', qty: '1', costRub: '10', expiresDate: '', lotCode: '' } satisfies RowDraft
    expect(rowError(row)).toBe('Выберите товар')
    expect(validateRows([row]).k).toBe('Выберите товар')
    const valid: RowDraft[] = [
      { key: 'a', stockItemId: '10', qty: '2', costRub: '125.50', expiresDate: '', lotCode: '' },
      { key: 'b', stockItemId: '11', qty: '1.5', costRub: '80', expiresDate: '', lotCode: '' },
    ]
    expect(rowsTotalKop(valid)).toBe(37100)
    expect(validateRows(valid)).toEqual({})
  })
})

describe('InvoiceEditor', () => {
  it('edits lines, recalculates total, shows dirty state and saves draft payload', async () => {
    const onChanged = vi.fn()
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={onChanged} /></ToastProvider>)
    await waitFor(() => expect(screen.getByText('ООО Хербариста', { selector: '.inv-readonly-value' })).toBeTruthy())
    expect(screen.getByText('Состав накладной')).toBeTruthy()
    const price = screen.getByLabelText('Цена, позиция 1')
    fireEvent.change(price, { target: { value: '150' } })
    expect(screen.getByText('Не сохранено')).toBeTruthy()
    expect(screen.getByText('380 ₽')).toBeTruthy()
    fireEvent.click(screen.getByText('Сохранить черновик'))
    await waitFor(() => expect(state.calls.some((c) => c.path === '/purchases/invoices/6/draft' && c.opts?.method === 'PUT')).toBe(true))
    const call = state.calls.find((c) => c.path === '/purchases/invoices/6/draft')!
    const body = call.opts?.body as { invoiceDate: string; lines: Array<{ stockItemId: number; qty: number; unitCostKop: number; lineId?: number }> }
    expect(body.invoiceDate).toBe('2026-12-18')
    expect(body.lines[0]).toMatchObject({ lineId: 1, stockItemId: 10, qty: 2, unitCostKop: 15000 })
    expect(onChanged).toHaveBeenCalled()
  })

  it('adds and removes rows and prevents posting while dirty', async () => {
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByText('Добавить строку')).toBeTruthy())
    fireEvent.click(screen.getByText('Добавить строку'))
    expect(screen.getAllByLabelText('Товар')).toHaveLength(3)
    fireEvent.click(screen.getByLabelText('Удалить позицию 3'))
    expect(screen.queryByLabelText('Удалить позицию 3')).toBeNull()
    fireEvent.change(screen.getByLabelText('Цена, позиция 1'), { target: { value: '111' } })
    const post = screen.getByText('Провести накладную')
    expect((post.closest('button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('requires confirmation before closing dirty draft', async () => {
    const onClose = vi.fn()
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={onClose} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByLabelText('Закрыть накладную')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Цена, позиция 1'), { target: { value: '111' } })
    fireEvent.click(screen.getByLabelText('Закрыть накладную'))
    expect(screen.getByText('Закрыть накладную без сохранения?')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Отмена'))
    expect(screen.queryByText('Закрыть накладную без сохранения?')).toBeNull()
  })

  it('renders posted invoice read-only', async () => {
    state.detail = { invoice: { ...baseInvoice, status: 'posted' }, lines: baseLines }
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByText('проведена')).toBeTruthy())
    expect(screen.getByText('Накладная проведена — редактирование недоступно.')).toBeTruthy()
    expect(screen.queryByText('Сохранить черновик')).toBeNull()
    expect(screen.queryByText('Добавить строку')).toBeNull()
  })

  it('renders mobile line cards at narrow viewport', async () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true })
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByText('Позиция 1')).toBeTruthy())
    expect(document.querySelector('.inv-line-card')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Удалить позицию 1'))
    expect(screen.queryByText('Позиция 2')).toBeNull()
    expect(screen.getAllByText('Позиция 1').length).toBeGreaterThan(0)
  })

  it('creates a missing stock item from the invoice line and selects it', async () => {
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getAllByRole('combobox', { name: 'Товар' }).length).toBeGreaterThan(0))
    const picker = screen.getAllByRole('combobox', { name: 'Товар' })[0]
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'Новый сироп' } })
    fireEvent.click(screen.getByText(/Создать позицию «Новый сироп»/))
    expect(screen.getByRole('dialog', { name: 'Новая позиция склада' })).toBeTruthy()
    fireEvent.click(screen.getByText('Создать и выбрать'))
    await waitFor(() => expect(state.calls.some((c) => c.path === '/stock/items' && c.opts?.method === 'POST')).toBe(true))
    const post = state.calls.find((c) => c.path === '/stock/items' && c.opts?.method === 'POST')!
    expect(post.opts?.body).toMatchObject({ name: 'Новый сироп', kind: 'raw', unit: 'kg', defaultSupplierId: 1 })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Новая позиция склада' })).toBeNull())
    expect((screen.getAllByRole('combobox', { name: 'Товар' })[0] as HTMLInputElement).value).toBe('Новый сироп (l)')
    expect(screen.getByText('Не сохранено')).toBeTruthy()
  })

  it('shows inline errors for invalid quantity after editing and keeps post disabled', async () => {
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByLabelText('Количество, позиция 1')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Количество, позиция 1'), { target: { value: '0' } })
    expect(screen.getByText('Количество должно быть больше 0')).toBeTruthy()
    expect((screen.getByText('Провести накладную').closest('button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows backend error on save without losing the editor', async () => {
    state.reject = new Error('stale_draft')
    render(<ToastProvider><InvoiceEditor invoiceId={6} onClose={() => {}} onChanged={() => {}} /></ToastProvider>)
    await waitFor(() => expect(screen.getByText('Сохранить черновик')).toBeTruthy())
    fireEvent.click(screen.getByText('Сохранить черновик'))
    await waitFor(() => expect(screen.getByText('Документ изменён другим сеансом — обновите данные')).toBeTruthy())
    expect(screen.getByText('Состав накладной')).toBeTruthy()
  })
})
