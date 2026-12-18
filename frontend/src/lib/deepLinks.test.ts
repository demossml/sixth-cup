import { describe, expect, it } from 'vitest'
import { parseDeepLink } from './deepLinks'
describe('parseDeepLink', () => {
  it('parses promo/product/order/invite/store', () => {
    expect(parseDeepLink({ search: '?promo=7&store=3&invite=ABC12345' })).toMatchObject({ path: '/promo/7', storeId: 3, inviteCode: 'ABC12345' })
    expect(parseDeepLink({ search: '?product=9' }).path).toBe('/menu/9')
    expect(parseDeepLink({ search: '?start=invite_ABCD1234' }).inviteCode).toBe('ABCD1234')
  })
  it('parses Telegram start_param', () => {
    expect(parseDeepLink({ search: '', startParam: 'product_42' })).toMatchObject({ path: '/menu/42', startParam: 'product_42' })
  })
})
