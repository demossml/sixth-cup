import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'sc-evdup-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')
const { ProductPushService } = await import('../integrations/evotor/sync/ProductPushService')
const STORE = '20261017-AD69-40F0-80D2-3C027B1A4BF8'

const client = {
  isConfigured: true,
  getProducts: async () => [
    { id: 'p1', name: 'МАККИАТО 30 мл', articleNumber: 'sc-101', price: 120 },
    { id: 'p2', name: 'МАККИАТО 30мл', articleNumber: 'sc-101', price: 0 },
    { id: 'p3', name: 'Круассан', articleNumber: 'old-1', price: 90 },
  ],
  getCloudProductGroups: async () => [
    { id: 'g1', name: 'Напитки' },
    { id: 'g2', name: ' напитки ' },
  ],
}

beforeEach(() => {
  db.prepare('DELETE FROM products').run()
  db.prepare('DELETE FROM product_store_links').run()
  db.prepare(`INSERT OR IGNORE INTO product_groups(id,name,created_at,updated_at) VALUES(23,'МАККИАТО',?,?)`).run(Date.now(), Date.now())
  db.prepare(`INSERT INTO products(id,name,price,available,group_id,variant_label) VALUES(101,'МАККИАТО 30 мл',120,1,23,'30 мл')`).run()
  db.prepare(`INSERT INTO products(id,name,price,available,group_id,variant_label) VALUES(102,'МАККИАТО 30мл',0,1,23,'30 мл')`).run()
})

describe('findDuplicates', () => {
  it('находит дубли в Эвоторе и локальном каталоге, не меняя данные', async () => {
    const svc = new ProductPushService(db, client as any)
    const r = await svc.findDuplicates(STORE)
    expect(r.hasDuplicates).toBe(true)
    expect(r.duplicateRemoteProducts.some((g) => g.kind === 'article' && g.key === 'sc-101')).toBe(true)
    expect(r.duplicateRemoteProducts.some((g) => g.kind === 'name')).toBe(true)
    expect(r.duplicateRemoteGroups).toHaveLength(1)
    expect(r.duplicateLocalProducts.some((g) => g.kind === 'group_size')).toBe(true)
    expect(r.zeroPriceRemote.some((p) => p.id === 'p2')).toBe(true)
    expect(r.remoteUnlinked.some((p) => p.id === 'p3')).toBe(true)
    expect(r.localWithoutLink.length).toBe(2)
  })
})
