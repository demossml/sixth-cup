/**
 * STEP B1: схема комбо — обычный товар с флагом + состав отдельными строками.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sc-combo-schema-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.NODE_ENV = 'development'

const { db } = await import('../db')

const mkProduct = (name: string) =>
  Number(db.prepare('INSERT INTO products(name,price,icon,available) VALUES(?,?,?,1)').run(name, 100, 'Coffee').lastInsertRowid)

describe('схема комбо', () => {
  it('products получил is_combo и combo_auto_apply', () => {
    const cols = (db.prepare('PRAGMA table_info(products)').all() as { name: string; dflt_value: string | null }[])
    const isCombo = cols.find((c) => c.name === 'is_combo')
    const autoApply = cols.find((c) => c.name === 'combo_auto_apply')
    expect(isCombo).toBeTruthy()
    expect(isCombo?.dflt_value).toBe('0')
    expect(autoApply).toBeTruthy()
    expect(autoApply?.dflt_value).toBe('1')
  })

  it('combo_components принимает два компонента', () => {
    const combo = mkProduct('Комбо тест B1')
    const a = mkProduct('Компонент A B1')
    const b = mkProduct('Компонент B B1')
    db.prepare('UPDATE products SET is_combo=1 WHERE id=?').run(combo)

    const ins = db.prepare('INSERT INTO combo_components(combo_product_id,component_product_id,qty,sort_order) VALUES(?,?,?,?)')
    ins.run(combo, a, 1, 0)
    ins.run(combo, b, 2, 1)

    const rows = db.prepare('SELECT component_product_id AS id, qty FROM combo_components WHERE combo_product_id=? ORDER BY sort_order').all(combo) as { id: number; qty: number }[]
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.qty)).toEqual([1, 2])
  })
})
