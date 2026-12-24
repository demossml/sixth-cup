import { describe, expect, it } from 'vitest'
import {
  DOCUMENT_TYPES,
  documentSchema,
  documentsResponseSchema,
  employeeSchema,
  deviceSchema,
  productGroupSchema,
  productSchema,
  shopSchema,
} from '../integrations/evotor/contracts'

const baseDocument = {
  type: 'ACCEPT',
  id: 'doc-1',
  extras: {},
  number: 1,
  close_date: '2017-01-10T09:33:19.757+0000',
  time_zone_offset: 10800000,
  session_id: 'session-1',
  session_number: 80,
  close_user_id: 'user-1',
  device_id: 'device-1',
  store_id: 'store-1',
  user_id: 'owner-1',
  version: 'V2',
}

const position = {
  product_id: 'product-1',
  product_name: 'Americano',
  product_type: 'NORMAL',
  code: '42',
  quantity: 1.25,
  initial_quantity: 10,
  measure_name: 'шт',
  price: 150.5,
  cost_price: 100.25,
  sum: 150.5,
  extra_keys: [{ extra_key: { identity: 'extra-1', description: 'Milk', app_id: 'app-1' } }],
}

describe('Evotor Cloud canonical contracts', () => {
  it('uses only the current official document type list', () => {
    expect(DOCUMENT_TYPES).toContain('SELL')
    expect(DOCUMENT_TYPES).toContain('CORRECTION')
    expect(DOCUMENT_TYPES).not.toContain('FPRINT')
    expect(DOCUMENT_TYPES).toHaveLength(18)
  })

  it('validates ACCEPT with positions, supplier_id, sum and nested extra_keys', () => {
    const parsed = documentSchema.parse({
      ...baseDocument,
      body: { positions: [position], supplier_id: 'supplier-1', sum: 150.5 },
    })
    expect(parsed.store_id).toBe('store-1')
    expect(parsed.body).toMatchObject({ supplier_id: 'supplier-1', sum: 150.5 })
  })

  it('validates SELL body with payments and rejects empty/wrong body', () => {
    const parsed = documentSchema.parse({
      ...baseDocument,
      type: 'SELL',
      body: {
        positions: [position],
        payments: [{ payment_type: 'CASH', sum: 150.5 }],
        result_price: 150.5,
      },
    })
    expect(parsed.type).toBe('SELL')
    expect(() => documentSchema.parse({ ...baseDocument, type: 'ACCEPT', body: {} })).toThrow()
  })

  it('parses documented-format product, group, employee, shop and device fields', () => {
    expect(productSchema.parse({
      parent_id: 'group-1',
      name: 'Сидр',
      measure_name: 'шт',
      price: 123.12,
      type: 'ALCOHOL_NOT_MARKED',
      id: 'product-1',
      store_id: 'store-1',
      user_id: 'owner-1',
      created_at: '2018-09-11T16:18:35.397+0000',
      updated_at: '2018-09-11T16:18:35.397+0000',
      barcodes: ['2000000000060'],
    }).id).toBe('product-1')
    expect(productGroupSchema.parse({
      id: 'group-1',
      parent_id: 'root-1',
      name: 'Группа',
      store_id: 'store-1',
      user_id: 'owner-1',
      created_at: '2018-09-11T16:18:35.397+0000',
      updated_at: '2018-09-11T16:18:35.397+0000',
      attributes: [{ id: 'attr-1', name: 'Цвет', choices: [{ id: 'choice-1', name: 'Зелёный' }] }],
    }).id).toBe('group-1')
    expect(employeeSchema.parse({
      id: 'emp-1',
      name: 'Иван',
      last_name: 'Иванов',
      position: 'Кассир',
      stores: ['store-1'],
      role: 'CASHIER',
      role_id: 'role-1',
      user_id: 'owner-1',
      created_at: '2018-04-17T10:11:49.393+0000',
      updated_at: '2018-07-16T16:00:10.663+0000',
    }).last_name).toBe('Иванов')
    expect(shopSchema.parse({
      id: 'store-1',
      name: 'Мой магазин',
      address: 'Москва',
      user_id: 'owner-1',
      created_at: '2018-04-17T10:11:49.393+0000',
      updated_at: '2018-07-16T16:00:10.663+0000',
    }).id).toBe('store-1')
    expect(deviceSchema.parse({
      id: 'device-1',
      name: 'Моя касса №1',
      store_id: 'store-1',
      inn: '9715225506',
      timezone_offset: 10800000,
      imei: '123456789012345',
      firmware_version: '1.2.3',
      location: { lng: 37.62, lat: 55.75 },
      user_id: 'owner-1',
      serial_number: '00307401000000',
      device_model: 'POWER',
    }).device_model).toBe('POWER')
  })

  it('validates every official document type with its canonical body shape', () => {
    const bodies: Record<string, unknown> = {
      OPEN_SESSION: {},
      POS_OPEN_SESSION: {},
      CLOSE_SESSION: {},
      CASH_INCOME: {},
      CASH_OUTCOME: {},
      INVENTORY: { positions: [position] },
      ACCEPT: { positions: [position], supplier_id: 'supplier-1', sum: 150.5 },
      REVALUATION: {},
      WRITE_OFF: { positions: [position] },
      RETURN: { positions: [position], result_sum: 150.5 },
      OPEN_TARE: { positions: [position] },
      SELL: { positions: [position], payments: [{ payment_type: 'CASH', sum: 150.5 }] },
      PAYBACK: { positions: [position], payments: [{ payment_type: 'CASH', sum: 150.5 }] },
      BUY: { positions: [position] },
      BUYBACK: { positions: [position], payments: [{ payment_type: 'CASH', sum: 150.5 }] },
      X_REPORT: {},
      Z_REPORT: { cash_out_quantity: 0, cash_in_quantity: 0, quantity_sales: {}, quantity_purchases: {} },
      CORRECTION: {},
    }
    for (const type of DOCUMENT_TYPES) {
      expect(() => documentSchema.parse({ ...baseDocument, type, body: bodies[type] })).not.toThrow()
    }
  })

  it('parses a documents list response with paging.next_cursor', () => {
    const parsed = documentsResponseSchema.parse({
      items: [{ ...baseDocument, body: { positions: [position], supplier_id: 'supplier-1' } }],
      paging: { next_cursor: 'cursor-1' },
    })
    expect(parsed.items[0]?.type).toBe('ACCEPT')
    expect(parsed.paging?.next_cursor).toBe('cursor-1')
  })

  it('preserves unknown vendor fields via passthrough', () => {
    const parsed = documentSchema.parse({
      ...baseDocument,
      body: { positions: [position], supplier_id: 'supplier-1' },
      new_vendor_field: 'kept',
    }) as Record<string, unknown>
    expect(parsed.new_vendor_field).toBe('kept')
  })
})
