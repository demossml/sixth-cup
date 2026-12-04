/**
 * Схемы объёмов и добавок больше не настраиваются: в production запись → 410,
 * чтение остаётся. Молоко и обязательный выбор не блокируются.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-scheme-guard-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
const { config } = await import('../config')

const H = { 'X-Admin-Token': config.adminToken, 'content-type': 'application/json' }
const adm = async (m: string, p: string, b?: unknown) => {
  const r = await app.request('/api/admin' + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: (await r.json().catch(() => ({}))) as any }
}

const asProduction = async () => { process.env.NODE_ENV = 'production' }
afterEach(() => { process.env.NODE_ENV = 'development' })

describe('схемы объёмов/добавок: запись отключена в production', () => {
  it('POST/DELETE схем объёмов → 410, GET → 200', async () => {
    await asProduction()
    const post = await adm('POST', '/volume-schemes', { name: 'x', items: [{ label: '250 мл', sizeValue: 250, sizeUnit: 'ml' }] })
    expect(post.s).toBe(410)
    expect(String(post.j.error?.message ?? post.j.message ?? post.j.error)).toMatch(/Схемы объёмов и добавок отключены/)
    const del = await adm('DELETE', '/volume-schemes/1')
    expect(del.s).toBe(410)
    const get = await adm('GET', '/volume-schemes')
    expect(get.s).toBe(200)
  })

  it('POST/DELETE схем добавок → 410, GET → 200', async () => {
    await asProduction()
    const post = await adm('POST', '/modifier-schemes', { name: 'x' })
    expect(post.s).toBe(410)
    const del = await adm('DELETE', '/modifier-schemes/1')
    expect(del.s).toBe(410)
    const get = await adm('GET', '/modifier-schemes')
    expect(get.s).toBe(200)
  })

  it('молоко и обязательный выбор не блокируются', async () => {
    await asProduction()
    const milk = await adm('POST', '/milk-schemes', { name: `Молоко-гард-${Date.now()}`, variants: [{ label: 'Обычное', isFree: true, sendToReceipt: false, isDefault: true }] })
    expect(milk.s).toBeLessThan(400)
    const choice = await adm('POST', '/choice-schemes', { name: 'Выбор-гард', title: 'Выберите', options: [{ label: 'А' }, { label: 'Б' }] })
    expect(choice.s).toBeLessThan(400)
  })

  it('в dev (не production) запись схем разрешена для легаси-фикстур', async () => {
    const post = await adm('POST', '/volume-schemes', {
      name: `dev-${Date.now()}`,
      items: [{ label: '250 мл', sizeValue: 250, sizeUnit: 'ml', sortOrder: 0, active: true }],
    })
    expect(post.s).toBeLessThan(400)
  })
})
