/**
 * Реквизиты продавца: админ вводит → гость видит (ст. 10 ЗоЗПП).
 *
 * Проверяем: ввод и правка реквизитов через админку; публичный эндпоинт отдаёт структуру и текст;
 * без юрлица — свободный текст, затем заглушка; старый `/api/public/content` тоже получает
 * собранные реквизиты (совместимость со старыми сборками PWA).
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-org-req-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'
process.env.EVOTOR_PROXY_TOKEN = 'proxy-secret'

const { app } = await import('../app')
const { db } = await import('../db')
const { sellerText } = await import('../modules/public/seller')

const H_ADMIN = { 'X-Admin-Token': 'test-admin', 'content-type': 'application/json' }

const legal = async () => (await (await app.request('/api/public/legal')).json()) as {
  ok: boolean
  source: 'organization' | 'text' | 'fallback'
  text: string
  seller: Record<string, unknown> | null
}

const createOrg = (body: Record<string, unknown>) =>
  app.request('/api/admin/organizations', { method: 'POST', headers: H_ADMIN, body: JSON.stringify(body) })

beforeEach(() => {
  db.prepare('DELETE FROM organizations').run()
  db.prepare(`DELETE FROM app_settings WHERE key='seller_info'`).run()
  db.prepare(`DELETE FROM stores`).run()
})

const fullOrg = {
  name: 'ИП Иванов И. И.',
  legalName: 'Индивидуальный предприниматель Иванов Иван Иванович',
  inn: '123456789012',
  ogrn: '123456789012345',
  legalAddress: 'г. Смоленск, ул. Багратиона, 25',
  phone: '+7 900 000-00-00',
  email: 'hi@67coffee.ru',
  website: 'https://67coffee.ru',
  taxRegime: 'usn_income',
  vatRate: 0,
  active: true,
}

describe('публичный эндпоинт /api/public/legal', () => {
  it('без юрлица и без свободного текста отдаёт заглушку', async () => {
    const j = await legal()
    expect(j.ok).toBe(true)
    expect(j.source).toBe('fallback')
    expect(j.seller).toBeNull()
    expect(j.text).toContain('уточняйте')
  })

  it('свободный текст из app_settings используется, пока нет юрлица', async () => {
    db.prepare(`INSERT INTO app_settings(key, value, updated_at) VALUES('seller_info', ?, ?)`).run(
      'ИП Петров, ИНН 999999999999',
      Date.now(),
    )
    const j = await legal()
    expect(j.source).toBe('text')
    expect(j.text).toBe('ИП Петров, ИНН 999999999999')
  })

  it('заполненное юрлицо важнее свободного текста', async () => {
    db.prepare(`INSERT INTO app_settings(key, value, updated_at) VALUES('seller_info', 'старый текст', ?)`).run(Date.now())
    expect((await createOrg(fullOrg)).status).toBeLessThan(300)
    const j = await legal()
    expect(j.source).toBe('organization')
    expect(j.seller).toMatchObject({
      inn: '123456789012',
      ogrn: '123456789012345',
      legalAddress: 'г. Смоленск, ул. Багратиона, 25',
      website: 'https://67coffee.ru',
    })
    // Текст для отображения: наименование, ИНН, ОГРНИП, адрес, контакты.
    expect(j.text).toContain('Иванов Иван Иванович')
    expect(j.text).toContain('ИНН 123456789012')
    expect(j.text).toContain('ОГРНИП 123456789012345')
    expect(j.text).toContain('Адрес: г. Смоленск')
    expect(j.text).toContain('+7 900 000-00-00')
  })

  it('старый /api/public/content тоже отдаёт реквизиты (совместимость PWA)', async () => {
    await createOrg(fullOrg)
    const j = (await (await app.request('/api/public/content')).json()) as { seller_info: string }
    expect(j.seller_info).toContain('ИНН 123456789012')
    expect(j.seller_info).toContain('ОГРНИП')
  })

  it('выключенное юрлицо не используется', async () => {
    await createOrg({ ...fullOrg, active: false })
    expect((await legal()).source).toBe('fallback')
  })
})

describe('админка: реквизиты редактируются', () => {
  it('создание с реквизитами и правка по одному полю', async () => {
    const created = await createOrg(fullOrg)
    const id = Number(((await created.json()) as { id: number }).id)

    const patched = await app.request(`/api/admin/organizations/${id}`, {
      method: 'PATCH',
      headers: H_ADMIN,
      body: JSON.stringify({ phone: '+7 999 111-22-33' }),
    })
    expect(patched.status).toBe(200)

    const j = (await (await app.request(`/api/admin/organizations/${id}`, { headers: H_ADMIN })).json()) as {
      organization: Record<string, unknown>
    }
    expect(j.organization).toMatchObject({
      phone: '+7 999 111-22-33',
      // остальные реквизиты не затёрлись частичной правкой
      ogrn: '123456789012345',
      website: 'https://67coffee.ru',
      legalAddress: 'г. Смоленск, ул. Багратиона, 25',
    })
  })

  it('ОГРН неверной длины отклоняется', async () => {
    const r = await createOrg({ ...fullOrg, ogrn: '12345' })
    expect(r.status).toBe(400)
  })

  it('поле можно очистить явным null', async () => {
    const created = await createOrg(fullOrg)
    const id = Number(((await created.json()) as { id: number }).id)
    await app.request(`/api/admin/organizations/${id}`, {
      method: 'PATCH',
      headers: H_ADMIN,
      body: JSON.stringify({ website: null }),
    })
    const j = (await (await app.request(`/api/admin/organizations/${id}`, { headers: H_ADMIN })).json()) as {
      organization: Record<string, unknown>
    }
    expect(j.organization.website).toBeNull()
  })
})

describe('форматирование реквизитов', () => {
  it('ОГРН 13 цифр выводится как «ОГРН», 15 — как «ОГРНИП»', () => {
    const base = { name: 'ИП', legalName: 'ИП Тест', inn: '111111111111', kpp: null, legalAddress: null, phone: null, email: null, website: null, bankDetails: null, taxRegime: 'usn_income', taxRegimeLabel: 'УСН, доходы', vatRate: 0 }
    expect(sellerText({ ...base, ogrn: '1234567890123' })).toContain('ОГРН 1234567890123')
    expect(sellerText({ ...base, ogrn: '123456789012345' })).toContain('ОГРНИП 123456789012345')
  })

  it('пустые поля не выводятся', () => {
    const text = sellerText({
      name: null, legalName: 'ООО Тест', inn: '7700000000', ogrn: null, kpp: null,
      legalAddress: null, phone: null, email: null, website: null, bankDetails: null,
      taxRegime: null, taxRegimeLabel: null, vatRate: null,
    })
    expect(text).toBe('ООО Тест · ИНН 7700000000')
  })
})
