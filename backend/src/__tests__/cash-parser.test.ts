import { describe, expect, it } from 'vitest'
import { normalizePaymentMethod, parseCashDocument } from '../integrations/evotor/cash/cashParser'

const opts = { timezone: 'Europe/Moscow', dayStartHour: 0, scale: 'rub' as const, now: Date.parse('2026-12-15T10:00:00Z') }

describe('cash parser', () => {
  it('SELL: разбивает наличные/карту и unknown, PAYBACK отрицательный', () => {
    const sell = parseCashDocument({
      uuid: 'd1', type: 'SELL', closeDate: '2026-12-15T09:00:00+0000', sessionUUID: 's1', sessionNumber: '7',
      closeResultSum: '300',
      transactions: [
        { type: 'REGISTER_POSITION', price: 300, sum: 300 },
        { type: 'PAYMENT', paymentSource: 'PAY_CASH', sum: '100' },
        { type: 'PAYMENT', paymentSource: 'PAY_CARD', sum: '200' },
      ],
    }, opts)!
    expect(sell.type).toBe('SELL')
    expect(sell.totalKop).toBe(30000)
    expect(sell.cashKop).toBe(10000)
    expect(sell.cardKop).toBe(20000)
    expect(sell.unknownKop).toBe(0)

    const back = parseCashDocument({
      uuid: 'd2', type: 'PAYBACK', closeDate: '2026-12-15T09:05:00+0000', sessionUUID: 's1',
      closeResultSum: '100', baseDocumentUUID: 'd1',
      transactions: [{ type: 'REGISTER_POSITION', price: 100, sum: 100 }, { type: 'PAYMENT', paymentType: 'cash', sum: 100 }],
    }, opts)!
    expect(back.totalKop).toBe(-10000)
    expect(back.cashKop).toBe(-10000)
    expect(back.baseDocId).toBe('d1')
  })

  it('SELL без PAYMENT → unknown, а не наличные', () => {
    const sell = parseCashDocument({
      uuid: 'd3', type: 'SELL', closeDate: '2026-12-15T09:10:00+0000', closeResultSum: '150',
      transactions: [{ type: 'REGISTER_POSITION', price: 150, sum: 150 }],
    }, opts)!
    expect(sell.cashKop).toBe(0)
    expect(sell.cardKop).toBe(0)
    expect(sell.unknownKop).toBe(15000)
    expect(normalizePaymentMethod({ paymentSource: 'other' })).not.toBe('cash')
  })

  it('CASH_OUTCOME: сумма, категория и получатель; CASH_INCOME положительный', () => {
    const out = parseCashDocument({
      uuid: 'd4', type: 'CASH_OUTCOME', closeDate: '2026-12-15T09:20:00+0000', sessionUUID: 's1',
      body: { sum: '50', paymentCategoryId: 2, paymentCategoryName: 'Оплата поставщику', receiver: 'Иванов' },
    }, opts)!
    expect(out.totalKop).toBe(-5000)
    expect(out.cashKop).toBe(-5000)
    expect(out.categoryId).toBe(2)
    expect(out.categoryName).toBe('Оплата поставщику')
    expect(out.receiver).toBe('Иванов')
    const inc = parseCashDocument({ uuid: 'd5', type: 'CASH_INCOME', closeDate: '2026-12-15T09:21:00+0000', body: { sum: '100' } }, opts)!
    expect(inc.totalKop).toBe(10000)
  })

  it('OPEN/CLOSE_SESSION: смена, сотрудники, revenue/cashClose', () => {
    const open = parseCashDocument({
      uuid: 'o1', type: 'OPEN_SESSION', openDate: '2026-12-15T08:00:00+0000', sessionId: 's1', sessionNumber: '7',
      openUserId: 'emp-1', openUserCode: 3,
    }, opts)!
    expect(open.shift?.status).toBe('OPEN')
    expect(open.employeeUuid).toBe('emp-1')
    const close = parseCashDocument({
      uuid: 'c1', type: 'CLOSE_SESSION', closeDate: '2026-12-15T20:00:00+0000', sessionId: 's1', sessionNumber: '7',
      closeUserId: 'emp-2', body: { revenue: '300', total: '100' },
    }, opts)!
    expect(close.shift?.status).toBe('CLOSED')
    expect(close.shift?.revenueKop).toBe(30000)
    expect(close.shift?.cashCloseKop).toBe(10000)
  })
})
