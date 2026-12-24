// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import StockItemModal from './StockItemModal'

afterEach(() => cleanup())

describe('StockItemModal', () => {
  it('renders a visible quick-create dialog with a unique class', () => {
    render(
      <StockItemModal
        open
        initialName="Ванильный сироп"
        onClose={() => {}}
        onCreated={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'Новая позиция склада' })
    expect(dialog.className).toContain('inv-stock-modal')
    expect(dialog.className).not.toBe('inv-modal')
    expect(screen.getByDisplayValue('Ванильный сироп')).toBeTruthy()
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(
      <StockItemModal
        open
        initialName="Ванильный сироп"
        onClose={onClose}
        onCreated={() => {}}
      />,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})
