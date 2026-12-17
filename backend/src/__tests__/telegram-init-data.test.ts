import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { TelegramInitDataError, verifyTelegramInitData } from '../lib/telegramInitData'

const BOT_TOKEN = '123456789:TEST_TOKEN_FOR_UNIT'

function signInitData(
  fields: Record<string, string>,
  opts: { token?: string; hashOverride?: string } = {},
): string {
  const token = opts.token ?? BOT_TOKEN
  const dataCheckString = Object.keys(fields)
    .filter((key) => key !== 'hash')
    .sort()
    .map((key) => `${key}=${fields[key] ?? ''}`)
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = opts.hashOverride ?? createHmac('sha256', secret).update(dataCheckString).digest('hex')
  const params = new URLSearchParams(fields)
  params.set('hash', hash)
  return params.toString()
}

function validFields(now = Math.floor(Date.now() / 1000)): Record<string, string> {
  return {
    auth_date: String(now),
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    start_param: 'timesheet',
    user: JSON.stringify({ id: 123456789, first_name: 'Иван', username: 'ivan', language_code: 'ru' }),
  }
}

describe('verifyTelegramInitData', () => {
  it('принимает корректно подписанный initData и возвращает user/startParam', () => {
    const raw = signInitData(validFields())
    const result = verifyTelegramInitData(raw, BOT_TOKEN)
    expect(result.user.id).toBe(123456789)
    expect(result.user.username).toBe('ivan')
    expect(result.startParam).toBe('timesheet')
    expect(result.queryId).toBe('AAHdF6IQAAAAAN0XohDhrOrc')
    expect(result.raw).toBe(raw)
  })

  it('отклоняет изменённое поле user', () => {
    const fields = validFields()
    const raw = signInitData(fields)
    const tampered = raw.replace(encodeURIComponent(fields.user), encodeURIComponent(JSON.stringify({ id: 987654321 })))
    expect(() => verifyTelegramInitData(tampered, BOT_TOKEN)).toThrow(TelegramInitDataError)
  })

  it('отклоняет чужой bot token', () => {
    const raw = signInitData(validFields())
    expect(() => verifyTelegramInitData(raw, '999:OTHER_BOT')).toThrow(TelegramInitDataError)
  })

  it('отклоняет просроченный auth_date', () => {
    const now = Math.floor(Date.now() / 1000)
    const raw = signInitData(validFields(now - 301))
    expect(() => verifyTelegramInitData(raw, BOT_TOKEN, { now, maxAgeSec: 300 })).toThrow(TelegramInitDataError)
  })

  it('отклоняет auth_date из будущего (более 60 секунд)', () => {
    const now = Math.floor(Date.now() / 1000)
    const raw = signInitData(validFields(now + 120))
    expect(() => verifyTelegramInitData(raw, BOT_TOKEN, { now })).toThrow(TelegramInitDataError)
  })

  it('отклоняет отсутствие hash/user/auth_date', () => {
    const noHash = new URLSearchParams(validFields())
    expect(() => verifyTelegramInitData(noHash.toString(), BOT_TOKEN)).toThrow(TelegramInitDataError)
    const noUser = validFields()
    delete noUser.user
    expect(() => verifyTelegramInitData(signInitData(noUser), BOT_TOKEN)).toThrow(TelegramInitDataError)
    const noDate = validFields()
    delete noDate.auth_date
    expect(() => verifyTelegramInitData(signInitData(noDate), BOT_TOKEN)).toThrow(TelegramInitDataError)
  })

  it('не мутирует исходную строку и отклоняет нечисловой user.id', () => {
    const raw = signInitData(validFields())
    const before = raw
    verifyTelegramInitData(raw, BOT_TOKEN)
    expect(raw).toBe(before)

    const badUser = validFields()
    badUser.user = JSON.stringify({ id: 'not-a-number' })
    expect(() => verifyTelegramInitData(signInitData(badUser), BOT_TOKEN)).toThrow(TelegramInitDataError)
  })
})
