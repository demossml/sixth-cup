// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ProductPicker from './ProductPicker'

afterEach(() => cleanup())

describe('ProductPicker', () => {
  it('selects the first filtered product on Enter and does not bubble to parent row', () => {
    const onChange = vi.fn()
    const onEnter = vi.fn()
    const onParentEnter = vi.fn()
    const options = [
      { id: 10, label: 'Мука (kg)', unit: 'kg' },
      { id: 11, label: 'Сахар (kg)', unit: 'kg' },
    ]
    render(
      <div onKeyDown={(e) => { if (e.key === 'Enter') onParentEnter() }}>
        <ProductPicker value="" options={options} onChange={onChange} onEnter={onEnter} />
      </div>,
    )
    const input = screen.getByRole('combobox', { name: 'Товар' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Сах' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('11')
    expect(onEnter).not.toHaveBeenCalled()
    expect(onParentEnter).not.toHaveBeenCalled()
  })

  it('does not offer create when an exact item already exists', () => {
    render(<ProductPicker value="" options={[{ id: 1, label: 'Мука (kg)', unit: 'kg' }]} onChange={() => {}} onCreate={() => {}} />)
    const input = screen.getByRole('combobox', { name: 'Товар' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'мука' } })
    expect(screen.queryByText(/Создать позицию/)).toBeNull()
  })

  it('shows create action for a missing query and passes the query text', () => {
    const onCreate = vi.fn()
    render(<ProductPicker value="" options={[{ id: 1, label: 'Мука (kg)', unit: 'kg' }]} onChange={() => {}} onCreate={onCreate} />)
    const input = screen.getByRole('combobox', { name: 'Товар' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Ванильный сироп' } })
    fireEvent.click(screen.getByText('+ Создать позицию «Ванильный сироп»'))
    expect(onCreate).toHaveBeenCalledWith('Ванильный сироп')
  })

  it('Escape closes the dropdown and stops propagation', () => {
    const onParentKey = vi.fn()
    render(
      <div onKeyDown={onParentKey}>
        <ProductPicker value="" options={[{ id: 1, label: 'Мука (kg)', unit: 'kg' }]} onChange={() => {}} />
      </div>,
    )
    const input = screen.getByRole('combobox', { name: 'Товар' })
    fireEvent.focus(input)
    expect(screen.getByRole('listbox', { name: 'Товары' })).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: 'Товары' })).toBeNull()
    expect(onParentKey).not.toHaveBeenCalled()
  })
})
