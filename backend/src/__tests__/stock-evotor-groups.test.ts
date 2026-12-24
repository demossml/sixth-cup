import { describe, expect, it } from 'vitest'
import { db } from '../db'
import { admin } from './wh-helpers'

describe('stock items grouped by existing Evotor product groups', () => {
  const t = Date.now()
  const rootId = Number(db.prepare(
    `INSERT INTO products(name, price, available, is_group, sort_order, created_at, updated_at) VALUES(?,?,1,1,0,?,?)`,
  ).run('Сиропы-' + t, 0, t, t).lastInsertRowid)
  const childId = Number(db.prepare(
    `INSERT INTO products(name, price, available, is_group, parent_product_id, sort_order, created_at, updated_at) VALUES(?,?,1,1,?,0,?,?)`,
  ).run('Ванильные-' + t, 0, rootId, t, t).lastInsertRowid)
  db.prepare(`INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)`).run(rootId, 'store-g', 'uuid-root-' + t)
  db.prepare(`INSERT INTO product_store_links(product_id, store_uuid, evotor_uuid) VALUES(?,?,?)`).run(childId, 'store-g', 'uuid-child-' + t)

  it('returns Evotor group tree with uuid and parent references', async () => {
    const r = await admin('GET', '/stock/groups?storeUuid=store-g')
    expect(r.status).toBe(200)
    const root = r.json.groups.find((g: { id: number }) => g.id === rootId)
    const child = r.json.groups.find((g: { id: number }) => g.id === childId)
    expect(root).toMatchObject({ name: 'Сиропы-' + t, uuid: 'uuid-root-' + t, parentId: null })
    expect(child).toMatchObject({ name: 'Ванильные-' + t, uuid: 'uuid-child-' + t, parentId: rootId, parentUuid: 'uuid-root-' + t })
    expect(root.uuidsByStore).toContainEqual({ storeUuid: 'store-g', uuid: 'uuid-root-' + t })
    const noStore = await admin('GET', '/stock/groups')
    const rootNoStore = noStore.json.groups.find((g: { id: number }) => g.id === rootId)
    expect(rootNoStore.uuid).toBeNull()
    expect(rootNoStore.uuidsByStore).toContainEqual({ storeUuid: 'store-g', uuid: 'uuid-root-' + t })
  })

  it('validates groupId, filters by group with descendants and searches by name', async () => {
    const bad = await admin('POST', '/stock/items', { name: 'Bad group item-' + t, unit: 'l', groupId: 999999 })
    expect(bad.status).toBe(400)
    const created = await admin('POST', '/stock/items', { name: 'Ванильный сироп ' + t, unit: 'l', groupId: childId })
    expect(created.status).toBe(201)
    expect(created.json.item.groupId).toBe(childId)
    const byGroup = await admin('GET', `/stock/items?groupId=${rootId}&includeChildren=1`)
    expect(byGroup.status).toBe(200)
    expect(byGroup.json.items.some((x: { id: number }) => x.id === created.json.id)).toBe(true)
    const onlyRoot = await admin('GET', `/stock/items?groupId=${rootId}&includeChildren=0`)
    expect(onlyRoot.json.items.some((x: { id: number }) => x.id === created.json.id)).toBe(false)
    const searched = await admin('GET', `/stock/items?q=${encodeURIComponent('сироп ' + t)}&groupId=${rootId}&includeChildren=1`)
    expect(searched.json.items.some((x: { id: number }) => x.id === created.json.id)).toBe(true)
    const invalid = await admin('GET', '/stock/items?groupId=999999')
    expect(invalid.status).toBe(400)
  })

  it('bulk assigns and clears group for selected items', async () => {
    const a = await admin('POST', '/stock/items', { name: 'Bulk A ' + t, unit: 'kg' })
    const b = await admin('POST', '/stock/items', { name: 'Bulk B ' + t, unit: 'kg' })
    expect(a.status).toBe(201)
    expect(b.status).toBe(201)
    const assigned = await admin('POST', '/stock/items/bulk-group', { ids: [a.json.id, b.json.id], groupId: rootId })
    expect(assigned.status).toBe(200)
    expect(assigned.json.updated).toBe(2)
    const cleared = await admin('POST', '/stock/items/bulk-group', { ids: [a.json.id, b.json.id], groupId: null })
    expect(cleared.status).toBe(200)
    const none = await admin('GET', '/stock/items?groupId=none')
    expect(none.json.items.some((x: { id: number }) => x.id === a.json.id)).toBe(true)
  })

  it('resolves groupUuid for a store and reports missing bulk ids', async () => {
    const created = await admin('POST', '/stock/items', { name: 'UUID group item ' + t, unit: 'l', groupUuid: 'uuid-child-' + t, storeUuid: 'store-g' })
    expect(created.status).toBe(201)
    expect(created.json.item.groupId).toBe(childId)
    const bulk = await admin('POST', '/stock/items/bulk-group', { ids: [created.json.id, 999999], groupId: rootId })
    expect(bulk.status).toBe(200)
    expect(bulk.json.updated).toBe(1)
    expect(bulk.json.missingIds).toEqual([999999])
  })

  it('blocks deleting a non-empty group and moves items before deleting', async () => {
    const group = Number(db.prepare(`INSERT INTO products(name, price, available, is_group, sort_order, created_at, updated_at) VALUES(?,?,1,1,0,?,?)`).run('Delete group ' + t, 0, t, t).lastInsertRowid)
    const item = await admin('POST', '/stock/items', { name: 'Group child item ' + t, unit: 'kg', groupId: group })
    expect(item.status).toBe(201)
    const blocked = await admin('DELETE', `/stock/groups/${group}`)
    expect(blocked.status).toBe(409)
    expect(blocked.json.error).toBe('stock_group_in_use')
    const moved = await admin('POST', `/stock/groups/${group}/move`, { toGroupId: rootId })
    expect(moved.status).toBe(200)
    expect(moved.json.movedStockItems).toBeGreaterThanOrEqual(1)
    const deleted = await admin('DELETE', `/stock/groups/${group}`)
    expect(deleted.status).toBe(200)
    const integrity = await admin('GET', '/stock/integrity')
    expect(integrity.status).toBe(200)
    expect(Array.isArray(integrity.json.invalidStockGroups)).toBe(true)
  })
})
