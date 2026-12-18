import { openDB } from 'idb'
import type { StoredReceipt } from './types'

const dbp = openDB('sixth-cup', 2, {
  upgrade(db, oldVersion) {
    if (oldVersion < 1) {
      db.createObjectStore('kv')
      db.createObjectStore('receipts', { keyPath: 'id' })
      db.createObjectStore('seen', { keyPath: 'userId' })
    }
  },
}).catch(() => null)

const db = async () => { try { return await dbp } catch { return null } }
export const kvGet = async <T>(key: string) => { try { const d = await db(); return d ? ((await d.get('kv', key)) as T | undefined) : undefined } catch { return undefined } }
export const kvSet = async (key: string, value: unknown) => { try { const d = await db(); if (d) await d.put('kv', value, key) } catch { /* storage unavailable */ } }
export const kvDel = async (key: string) => { try { const d = await db(); if (d) await d.delete('kv', key) } catch { /* ignore */ } }

export const putReceipt = async (r: StoredReceipt) => { try { const d = await db(); if (d) await d.put('receipts', r) } catch { /* ignore */ } }
export const allReceipts = async () => { try { const d = await db(); return d ? ((await d.getAll('receipts')) as StoredReceipt[]) : [] } catch { return [] } }

export type Seen = { userId: number; q: number; token: string }
export const putSeen = async (s: Seen) => { try { const d = await db(); if (d) await d.put('seen', s) } catch { /* ignore */ } }
export const getSeen = async (userId: number) => { try { const d = await db(); return d ? ((await d.get('seen', userId)) as Seen | undefined) : undefined } catch { return undefined } }

export async function clearUserData() {
  const d = await db()
  if (!d) return
  try { await d.delete('kv', 'card'); await d.delete('kv', 'me'); await d.clear('receipts'); await d.clear('seen') } catch { /* ignore */ }
}

export async function resetLocal() {
  const d = await db()
  if (!d) return
  try { await d.clear('kv'); await d.clear('receipts'); await d.clear('seen') } catch { /* ignore */ }
}
