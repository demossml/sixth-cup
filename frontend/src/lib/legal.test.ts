import { describe, expect, it } from 'vitest'
import { hasRequisites, ogrnLabel, requisiteRows } from './legal'
import type { SellerRequisites } from './legal'

const seller = (over: Partial<SellerRequisites> = {}): SellerRequisites => ({
  name: 'ИП Иванов И. И.',
  legalName: 'Индивидуальный предприниматель Иванов Иван Иванович',
  inn: '123456789012',
  ogrn: '123456789012345',
  kpp: null,
  legalAddress: 'г. Смоленск, ул. Багратиона, 25',
  phone: '+7 900 000-00-00',
  email: 'hi@67coffee.ru',
  website: '67coffee.ru',
  bankDetails: null,
  taxRegime: 'usn_income',
  taxRegimeLabel: 'УСН, доходы',
  vatRate: 0,
  ...over,
})

describe('реквизиты продавца в приложении', () => {
  it('ИНН и ОГРНИП показываются по закону', () => {
    const rows = requisiteRows(seller())
    const labels = rows.map((r) => r.label)
    expect(labels).toEqual(['Продавец', 'ИНН', 'ОГРНИП', 'Адрес', 'Телефон', 'E-mail', 'Сайт', 'СНО'])
    expect(rows.find((r) => r.label === 'ИНН')?.value).toBe('123456789012')
    expect(rows.find((r) => r.label === 'ОГРНИП')?.value).toBe('123456789012345')
  })

  it('ОГРН из 13 цифр называется ОГРН, из 15 — ОГРНИП', () => {
    expect(ogrnLabel('1234567890123')).toBe('ОГРН')
    expect(ogrnLabel('123456789012345')).toBe('ОГРНИП')
    expect(ogrnLabel(null)).toBe('ОГРН')
  })

  it('контакты дают кликабельные ссылки', () => {
    const rows = requisiteRows(seller())
    expect(rows.find((r) => r.label === 'Телефон')?.href).toBe('tel:+79000000000')
    expect(rows.find((r) => r.label === 'E-mail')?.href).toBe('mailto:hi@67coffee.ru')
    expect(rows.find((r) => r.label === 'Сайт')?.href).toBe('https://67coffee.ru')
  })

  it('пустые поля не выводятся', () => {
    const rows = requisiteRows(seller({ phone: null, email: null, website: null, legalAddress: null, taxRegimeLabel: null }))
    expect(rows.map((r) => r.label)).toEqual(['Продавец', 'ИНН', 'ОГРНИП'])
  })

  it('минимум по закону — ИНН', () => {
    expect(hasRequisites(seller())).toBe(true)
    expect(hasRequisites(seller({ inn: '' }))).toBe(false)
    expect(hasRequisites(null)).toBe(false)
    expect(requisiteRows(null)).toEqual([])
  })
})
