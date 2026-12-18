// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import PaymentMethodSheet from './PaymentMethodSheet'

describe('PaymentMethodSheet a11y', () => {
  it('renders dialog, closes on Escape, returns focus', () => {
    const onClose = vi.fn()
    const trigger = document.createElement('button')
    trigger.textContent = 'open'
    document.body.appendChild(trigger)
    trigger.focus()
    const { unmount } = render(
      <PaymentMethodSheet open value="card" methods={{ card: true, sbp: true }} onSelect={() => {}} onClose={onClose} onPay={() => {}} />,
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
    unmount()
    expect(document.activeElement).toBe(trigger)
  })
})
