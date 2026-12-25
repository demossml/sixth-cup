// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import StockGroupCreateModal from './StockGroupCreateModal'

const apiMock = vi.fn()
vi.mock('../api/client', () => ({ api: (...args: unknown[]) => apiMock(...args) }))

afterEach(() => { cleanup(); apiMock.mockReset() })

describe('StockGroupCreateModal', () => {
  it('creates a group and returns it to the caller', async () => {
    const created = { id: 77, uuid: null, name: 'Сиропы', parentId: null, parentUuid: null }
    apiMock.mockResolvedValue({ ok: true, group: created })
    const onCreated = vi.fn()
    render(
      <StockGroupCreateModal
        open
        groups={[]}
        onClose={() => {}}
        onCreated={onCreated}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText('Например: Сиропы'), { target: { value: 'Сиропы' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
    expect(apiMock).toHaveBeenCalledWith('/stock/groups', expect.objectContaining({ method: 'POST' }))
  })

  it('shows backend error for duplicate group', async () => {
    apiMock.mockRejectedValue(new Error('Группа с таким названием уже существует'))
    render(
      <StockGroupCreateModal
        open
        groups={[]}
        onClose={() => {}}
        onCreated={() => {}}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText('Например: Сиропы'), { target: { value: 'Сиропы' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
    expect(await screen.findByText('Группа с таким названием уже существует')).toBeTruthy()
  })
})
