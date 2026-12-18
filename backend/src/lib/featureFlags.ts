import type Database from 'better-sqlite3'
import { log } from './logBuffer'

export const FEATURE_FLAGS = [
  'FEATURE_ADMIN_IMPROVEMENTS',
  'FEATURE_PROCUREMENT_V2',
  'FEATURE_INVENTORY_MOBILE',
  'FEATURE_COST_COGS_V2',
  'FEATURE_ORDERS_KDS_V2',
  'FEATURE_CRM_V2',
  'FEATURE_STAFF_V2',
  'FEATURE_GRISHA_TOOLS_V2',
  'FEATURE_NEW_READ_MODELS',
  'FEATURE_PERIOD_LOCKS',
  'FEATURE_PROCUREMENT_PRICE_LISTS',
  'FEATURE_PROCUREMENT_ORDERS_V2',
  'FEATURE_PROCUREMENT_PARTIAL_RECEIPT',
  'FEATURE_STOCK_WRITEOFF_ACTS',
  'FEATURE_STOCK_TRANSFERS',
  'FEATURE_STOP_LIST',
  'FEATURE_STOP_LIST_SYNC',
  'FEATURE_INVOICE_OCR',
  'FEATURE_PRICE_HISTORY_UI',
  'FEATURE_PRICE_ROLLBACK',
  'FEATURE_PRICE_IMPORT_CATALOG',
  'FEATURE_TECHCARD_VERSION_DIFF',
  'FEATURE_TECHCARD_EXPORT',
  'FEATURE_PRODUCT_PASSPORT',
  'FEATURE_PRICING_HEALTH',
] as const
export type FeatureFlagKey = (typeof FEATURE_FLAGS)[number]

export const FEATURE_BUNDLES = {
  stage2_pilot: [
    'FEATURE_PROCUREMENT_PRICE_LISTS',
    'FEATURE_STOP_LIST',
    'FEATURE_PROCUREMENT_ORDERS_V2',
    'FEATURE_PROCUREMENT_PARTIAL_RECEIPT',
    'FEATURE_STOCK_WRITEOFF_ACTS',
    'FEATURE_STOCK_TRANSFERS',
    'FEATURE_INVENTORY_MOBILE',
    'FEATURE_INVOICE_OCR',
  ] as const satisfies readonly FeatureFlagKey[],
}
export type FeatureBundleName = keyof typeof FEATURE_BUNDLES

function envValue(key: string): boolean | null {
  const raw = process.env[key]
  if (raw == null || raw === '') return null
  return raw === '1' || raw.toLowerCase() === 'true'
}

export function featureFlagEnabled(db: Database.Database, key: FeatureFlagKey): boolean {
  const env = envValue(key)
  if (env != null) return env
  try {
    const row = db.prepare('SELECT enabled FROM feature_flags WHERE key=?').get(key) as { enabled: number } | undefined
    return Number(row?.enabled ?? 0) === 1
  } catch {
    return false
  }
}

export function listFeatureFlags(db: Database.Database): Array<{ key: string; enabled: boolean; source: 'env' | 'db' | 'default' }> {
  return FEATURE_FLAGS.map((key) => {
    const env = envValue(key)
    if (env != null) return { key, enabled: env, source: 'env' as const }
    try {
      const row = db.prepare('SELECT enabled FROM feature_flags WHERE key=?').get(key) as { enabled: number } | undefined
      if (row) return { key, enabled: Number(row.enabled) === 1, source: 'db' as const }
    } catch { /* table absent in old DB */ }
    return { key, enabled: false, source: 'default' as const }
  })
}

export function setFeatureFlag(db: Database.Database, key: FeatureFlagKey, enabled: boolean, actor: string): { key: string; enabled: boolean } {
  if (!FEATURE_FLAGS.includes(key)) throw new Error(`Unknown feature flag: ${key}`)
  const now = Date.now()
  const oldRow = db.prepare('SELECT enabled FROM feature_flags WHERE key=?').get(key) as { enabled: number } | undefined
  db.transaction(() => {
    db.prepare(`INSERT INTO feature_flags(key, enabled, updated_at, updated_by) VALUES(?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .run(key, enabled ? 1 : 0, now, actor)
    db.prepare('INSERT INTO feature_flag_events(key, old_enabled, new_enabled, actor, created_at) VALUES(?,?,?,?,?)')
      .run(key, oldRow ? Number(oldRow.enabled) : null, enabled ? 1 : 0, actor, now)
  })()
  log.info('feature flag changed', { key, enabled, actor })
  return { key, enabled }
}

export function setFeatureFlagBundle(db: Database.Database, bundle: FeatureBundleName, enabled: boolean, actor: string): { keys: FeatureFlagKey[]; enabled: boolean } {
  const keys = FEATURE_BUNDLES[bundle] as readonly FeatureFlagKey[]
  const envBlocked = listFeatureFlags(db).filter((f) => keys.includes(f.key as FeatureFlagKey) && f.source === 'env').map((f) => f.key)
  if (envBlocked.length) throw new Error(`Флаги переопределены env: ${envBlocked.join(', ')}`)
  for (const key of keys) setFeatureFlag(db, key, enabled, actor)
  log.info('feature flag bundle changed', { bundle, enabled, actor, keys })
  return { keys: [...keys], enabled }
}
