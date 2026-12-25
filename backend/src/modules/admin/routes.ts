import { adminAssignments } from './assignments'
import { adminSalesLines } from './salesLinesRoutes'
import { adminStockItemCard } from './stockItemCard'
import { adminCostRecalc } from './costRecalc'
import { adminConsole } from './console'
import { staffAdminRoutes } from '../staff/adminRoutes'
import { staffTimesheetAdminRoutes } from '../staff/timesheetAdminRoutes'
import { appUsersAdmin } from '../staff/appUsersAdmin'
import { adminExternalRoutes } from '../external/routes'
import { auditMiddleware } from './audit'
import { enqueueProductSync } from './enqueue'
import { effectiveParentGroupId, ensureUnifiedGroups, syncCategoryToGroup } from '../groups/unified'
import { timingSafeEqual } from 'node:crypto'
import { looksLikeDrink } from '../loyalty/rules'
import {
  MilkSchemeError,
  deleteMilkScheme,
  listMilkSchemes,
  saveMilkScheme,
  milkLabelWarnings,
} from '../catalog/milkScheme'
import {
  ChoiceSchemeError,
  applyChoiceScheme,
  deleteChoiceScheme,
  listChoiceSchemes,
  saveChoiceScheme,
} from '../catalog/choiceScheme'
import { catalogReadiness, cardReadiness } from '../catalog/readiness'
import { knownAddonGroupKeys, serializeVisibleGroups, validateVisibleGroups } from '../catalog/visibleAddonGroups'
import { getPreorderSettings, hasStorePreorderSettings, setPreorderSettings } from '../../lib/preorderSettings'
import {
  ensurePreorderTables,
  getOrder,
  liftBan,
  listBans,
  markPaid,
  rejectOrder,
  transitionStatus,
} from '../orders/service'
import {
  VolumeSchemeError,
  deleteVolumeScheme,
  listVolumeSchemes,
  productVolumePrices,
  saveProductVolumePrices,
  saveVolumeScheme,
} from '../catalog/volumeScheme'
import { getCashierMenu, hasStoreMenu, resetStoreMenu, setCashierMenu } from '../../lib/cashierMenu'
import {
  getCashierUpsell,
  hasStoreUpsell,
  resetCashierUpsell,
  setCashierUpsell,
  UPSELL_DEFAULTS_MAX,
  UPSELL_PER_PRODUCT_MAX,
} from '../../lib/cashierUpsell'
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { config, TAX_REGIMES } from '../../config'
import {
  ensureAddonSchemeSchema,
  resolveAddonsCategoryId,
  loadSchemeItems,
  replaceSchemeOptions,
  loadSchemeOptions,
  syncModifierProduct,
  ensureAddonsCategory,
  ensureAddonGroup,
  ADDON_GROUPS,
  isLegacyMilkGroup,
  resolveAddonGroupKey,
  resolveGroupSlug,
  slugifyGroupLabel,
  normalizeAddonGroupKey,
  defaultAddonMaxCount,
  schemeIdsUsingModifier,
  schemeItemsFromOptions,
  itemsPayloadToOptions,
  convertLegacyItemsToOptions,
  listAddonProductIds,
} from '../catalog/addonScheme'
import { privateAddonSchemeFor, privateMilkSchemeFor, milkVariantsOf } from '../catalog/privateScheme'
import { addonGroupKeysForProduct, setAddonGroupKeys } from '../catalog/productAddons'
import { milkCategoryIds, techcardCoverage } from './techcardCoverage'
import { milkGroupPathEnabled } from '../catalog/milkGroupPath'
import {
  ComboError,
  assertComponentsValid,
  getCombo,
  listCombos,
  replaceComponents,
} from '../catalog/combo'
import { doubleMilkReport } from './doubleMilkReport'
import { sizeTechcards } from './sizeTechcards'
import { milkResolverDiff } from './milkResolverDiff'
import { allBaseProposals, proposeBasePricing } from './milkBaseProposal'
import {
  categoryNames,
  conflictingMilkCategories,
  milkSchemeCategoryIds,
} from '../catalog/milkConflicts'
import {
  addonCategoryBasePricing,
  addonCategoryDefaultsForProduct,
  addonCategoryIdsForProduct,
  categoryGoodsCount,
  categoryGoodsDetailed,
  categoryGoodsList,
  setAddonCategoryIds,
} from '../catalog/categoryAddons'
import { groupGoodsCount, optionsFromGroups } from '../catalog/groupOptions'
import { getMilkScheme, saveMilkScheme as saveMilkSchemeInline } from '../catalog/milkScheme'
import { db } from '../../db'
import { bad } from '../../lib/errors'
import { clientIp } from '../../lib/clientIp'
import { grantVoucher } from '../vouchers/service'
import { listQueueNumbers } from '../queue/numbers'
import { resetLoyaltyData, resetCatalogData } from '../../db/seed'
import { adminEvotorCatalog } from './evotorCatalog'
import { evotorStoreById, linkStore, unlinkStore } from './storeShowcase'
import { adminEvotorTokens } from './evotorTokens'
import { queryLogs, log, LOG_SOURCES, LOG_LEVELS, type LogLevel, type LogSource } from '../../lib/logBuffer'
import { ProductPushService } from '../../integrations/evotor/sync/ProductPushService'
import { adminAnalytics } from './analytics'
import { adminClientFunnel } from './clientFunnel'
import { adminExperiments } from './experiments'
import { adminAnalyticsV2 } from './analyticsV2/routes'
import { adminAi } from './ai'
import { adminAiV2 } from '../ai/routes'
import { adminStock } from './stock'
import { adminStockCoreRoutes } from './stockCoreRoutes'
import { adminCost } from './cost'
import { adminCostTechCards, createTechCardForProduct, projectCard } from './costTechCards'
import { resolveProductUnitCost } from './productCost'
import { adminAgentRoutes } from './agentRoutes'
import { adminGrihaRoutes } from '../griha/routes'
import { adminStage3Routes } from './stage3Routes'
import { adminStage456Routes } from './stage456Routes'
import { adminStage2Routes } from './stage2Routes'
import { getMigrationStatus, listMigrationEvents } from '../../db/migrate'
import { listFeatureFlags, setFeatureFlag, setFeatureFlagBundle, FEATURE_FLAGS, FEATURE_BUNDLES, type FeatureFlagKey, type FeatureBundleName } from '../../lib/featureFlags'
import { listPeriodLocks, lockPeriod, unlockPeriod } from './periodLocks'
import { stockExceptions } from './stockSignals'
import { adminMenuLayouts } from './menuLayouts'
import { adminPoster } from './poster'
import { adminMenuAssets } from './menuAssets'
import { adminStudio } from './studio'
import { getAiSettingsPublic } from '../../lib/aiSettings'
import { isMiniMutationOriginAllowed, miniAdminRole, resolveMiniSession } from '../mini/session'

/** Constant-time token comparison. */
function safeEq(given: string, expected: string): boolean {
  if (!expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

type AdminRole = 'owner' | 'manager' | 'accountant' | 'viewer'

function resolveAdminRole(given: string | undefined): AdminRole | null {
  if (typeof given !== 'string') return null
  if (safeEq(given, config.adminToken)) return 'owner'
  if (config.adminMarketerToken && safeEq(given, config.adminMarketerToken)) return 'manager'
  if (config.adminAccountantToken && safeEq(given, config.adminAccountantToken)) return 'accountant'
  if (config.adminViewerToken && safeEq(given, config.adminViewerToken)) return 'viewer'
  return null
}

/**
 * Ключ группы добавки: синонимы и кириллица нормализуются к каноническому словарю
 * ([ADDON_GROUP_KEYS]). Неизвестный ключ — 400, а не тихое схлопывание в extra.
 */
const addonGroupKeySchema = z
  .string()
  .nullish()
  .superRefine((v, ctx) => {
    if (v == null || !v.trim()) return
    if (isLegacyMilkGroup(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Молоко настраивается отдельной схемой молока, а не схемой добавок' })
      return
    }
    // Ключи групп задаёт владелец: принимаем любой готовый slug из справочника, а не список из кода.
    if (resolveAddonGroupKey(v) == null && resolveGroupSlug(v) == null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Неверный ключ группы: ${v}` })
    }
  })
  .transform((v) => (v == null || !v.trim() ? undefined : normalizeAddonGroupKey(v)))

/**
 * Схемы объёмов и добавок больше не настраиваются: объёмы — размеры карточки,
 * допы — галки групп каталога. В production запись запрещена (410), чтение остаётся
 * для отладки и обратной совместимости старых карточек. В dev/test — разрешено,
 * чтобы работали фикстуры и тесты легаси-путей.
 */
function legacySchemeWriteBlocked(): boolean {
  return process.env.NODE_ENV === 'production'
}

function assertLegacySchemeWritable(): void {
  if (!legacySchemeWriteBlocked()) return
  throw bad(
    'Схемы объёмов и добавок отключены. Объёмы задаются размерами в карточке товара, допы — галками групп каталога.',
    410,
  )
}

/**
 * Правила выбора для группы допов (категории каталога):
 * `single` — максимум один вариант, `multiple` — до `maxSelect` разных.
 * Значения по умолчанию совпадают с текущей выдачей кассе (необязательно, 1 вариант).
 */
const categorySelectionModeSchema = z.enum(['single', 'multiple'])

type CategoryRulesInput = {
  selectionMode?: 'single' | 'multiple'
  minSelect?: number
  maxSelect?: number
  zeroLabel?: string | null
}

/** Проверка и нормализация правил: single всегда 1, max ≥ min ≥ 0. */
function categoryRulesOrThrow(p: CategoryRulesInput, cur?: { selectionMode: string; minSelect: number; maxSelect: number; zeroLabel: string | null }) {
  const selectionMode = p.selectionMode ?? (cur?.selectionMode === 'single' ? 'single' : 'multiple')
  const maxSelectRaw = p.maxSelect ?? cur?.maxSelect ?? 1
  const minSelectRaw = p.minSelect ?? cur?.minSelect ?? 0
  const zeroLabel = p.zeroLabel !== undefined ? (p.zeroLabel?.trim() || null) : (cur?.zeroLabel ?? null)
  const maxSelect = selectionMode === 'single' ? 1 : Math.max(1, Math.trunc(Number(maxSelectRaw) || 1))
  const minSelect = Math.max(0, Math.trunc(Number(minSelectRaw) || 0))
  if (minSelect > maxSelect) {
    throw bad(`Минимум (${minSelect}) не может быть больше максимума (${maxSelect})`, 400)
  }
  return { selectionMode, minSelect, maxSelect, zeroLabel }
}

/**
 * Молоко не должно идти двумя путями: схема молока карточки + галка группы, в которой лежат
 * те же товары. Отказываем только в НОВОМ конфликте — старые карточки сохраняются как есть
 * (иначе обычное сохранение капучино ломалось бы из-за исторических галок).
 */
function assertNoNewMilkConflict(
  productId: number | null,
  next: {
    milkSchemeId?: number | null
    addonCategoryIds?: number[]
    /** Решение по молочной группе: `categoryId → included | extra` (undefined — не трогаем). */
    basePricing?: Map<number, 'included' | 'extra' | null>
  },
): void {
  const cur = productId != null
    ? (db.prepare('SELECT milk_scheme_id AS milkSchemeId FROM products WHERE id=?').get(productId) as
        | { milkSchemeId: number | null }
        | undefined)
    : undefined
  const schemeBefore = cur?.milkSchemeId != null ? Number(cur.milkSchemeId) : null
  const catsBefore = productId != null ? addonCategoryIdsForProduct(db, productId) : []
  const schemeAfter = next.milkSchemeId !== undefined ? next.milkSchemeId : schemeBefore
  const catsAfter = next.addonCategoryIds !== undefined ? next.addonCategoryIds : catsBefore

  // 1) Галка группы, в которой лежат товары схемы молока.
  const before = new Set(conflictingMilkCategories(db, schemeBefore, catsBefore))
  const added = conflictingMilkCategories(db, schemeAfter, catsAfter).filter((id) => !before.has(id))

  // 2) Зафиксированное решение «входит/за доплату» вместе с назначенной схемой — два пути молока.
  const pricingBefore = productId != null ? addonCategoryBasePricing(db, productId) : new Map()
  const pricingAfter = new Map(pricingBefore)
  for (const [catId, value] of next.basePricing ?? []) {
    if (catsAfter.includes(catId) && value != null) pricingAfter.set(catId, value)
  }
  const groupActiveBefore = schemeBefore != null && pricingBefore.size > 0
  const groupActiveAfter = schemeAfter != null && pricingAfter.size > 0
  if (groupActiveAfter && !groupActiveBefore) {
    const catId = [...pricingAfter.keys()][0]
    const name = categoryNames(db, [catId])[0] ?? String(catId)
    throw bad(
      `Молоко уже из схемы — уберите группу «${name}» из допов или снимите схему молока с карточки`,
      400,
    )
  }

  if (!added.length) return
  const names = categoryNames(db, added).map((n) => `«${n}»`).join(', ')
  throw bad(`Молоко уже из схемы — уберите группу ${names} из допов`, 400)
}

/** Same table as auth/routes — failed admin token attempts per IP. */
function hitRate(key: string, max: number, windowMs: number) {
  const now = Date.now()
  const row = db.prepare('SELECT count, window_start FROM rate_limits WHERE key=?')
    .get(key) as { count: number; window_start: number } | undefined
  if (!row || now - row.window_start > windowMs) {
    db.prepare('INSERT OR REPLACE INTO rate_limits(key, count, window_start) VALUES(?,?,?)').run(key, 1, now)
    return
  }
  if (row.count >= max) throw bad('Слишком много запросов. Попробуйте позже.', 429)
  db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key=?').run(key)
}

/** IP для лимитов админки: только доверенный прокси (P1-2), иначе «unknown». */
const adminIp = (c: { req: { header: (n: string) => string | undefined } }): string => clientIp(c) ?? 'unknown'

/** Mutating paths the manager role may not call (anchored, so /evotor/stores/... stays allowed). */
/** Адрес медиа: пусто, наш /uploads/… или внешний http(s). Локальные пути не сохраняем. */
const mediaUrl = z
  .string()
  .max(500)
  .optional()
  .nullable()
  .refine((v) => {
    const s = (v ?? '').trim()
    if (!s) return true
    return s.startsWith('/uploads/') || /^https?:\/\//i.test(s)
  }, { message: 'Адрес медиа: /uploads/… или https://…' })

export const MANAGER_BLOCKED =
  // Full path (/api/admin/...) and Hono-stripped path (/stores, /devices/...) both blocked.
  /\/(reset|wipe)(\/|$)|\/organizations(\/|$)|(?:^|\/)api\/admin\/(stores|devices|staff|app-users)(\/|$)|^\/(stores|devices|staff|app-users)(\/|$)|\/ai\/settings(\/|$)|\/vouchers\/grant-all(\/|$)|\/voucher-templates(\/|$)|\/milk-schemes(\/|$)|\/choice-schemes(\/|$)|\/volume-schemes(\/|$)|\/poster\/mail(\/|$)/

/** Manager не читает staff/app-users по умолчанию (аудит F-04). */
export const MANAGER_READ_BLOCKED =
  /(?:^|\/)api\/admin\/(staff|app-users)(\/|$)|^\/(staff|app-users)(\/|$)/

const adminAuth = createMiddleware(async (c, next) => {
  let role = resolveAdminRole(c.req.header('X-Admin-Token'))
  if (!role) {
    const mini = await resolveMiniSession(c)
    if (mini) {
      const miniRole = miniAdminRole(mini.user.role)
      if (!miniRole) {
        hitRate(`admin-ip:${adminIp(c)}`, 30, 15 * 60_000)
        throw bad('Forbidden', 403)
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !isMiniMutationOriginAllowed(c.req.header('origin'), c.req.header('host'))) {
        throw bad('Forbidden', 403)
      }
      role = miniRole
    }
  }
  if (!role) {
    hitRate(`admin-ip:${adminIp(c)}`, 30, 15 * 60_000)
    throw bad('Forbidden', 403)
  }
  c.set('adminRole' as never, role as never)
  // Viewer: only safe methods
  if ((role === 'viewer' || role === 'accountant') && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    throw bad('Read-only admin token', 403)
  }
  // manager = content + analytics: no reset/wipe, no organizations/stores/tills (enrolment), no AI key, no mass vouchers
  const payRateWrite = /^\/api\/admin\/staff\/\d+\/pay-rate$|^\/api\/admin\/timesheet|^\/api\/admin\/payroll/.test(c.req.path) || /^\/(?:api\/admin\/)?timesheet|^\/(?:api\/admin\/)?payroll/.test(c.req.path)
  if (role === 'manager' && (MANAGER_READ_BLOCKED.test(c.req.path) || (c.req.method !== 'GET' && MANAGER_BLOCKED.test(c.req.path) && !payRateWrite))) {
    throw bad('Insufficient role', 403)
  }
  await next()
})

/** Who am I (for UI). */


const taxRegimeZ = z.enum(TAX_REGIMES)

/**
 * Юрлицо: данные для кассы (ИНН, СНО, НДС) + реквизиты для клиентского приложения
 * (ОГРН/ОГРНИП, адрес, контакты). Реквизиты необязательны — их заполняет владелец,
 * и без них приложение показывает свободный текст (см. `/api/public/legal`).
 */
const orgWriteZ = z.object({
  name: z.string().min(1).max(120),
  legalName: z.string().min(1).max(200),
  inn: z.string().min(10).max(12),
  kpp: z.string().max(9).optional().nullable(),
  /** ОГРН (13 цифр) или ОГРНИП (15 цифр). */
  ogrn: z
    .string()
    .trim()
    .refine((v) => v === '' || /^\d{13}$|^\d{15}$/.test(v), 'ОГРН — 13 цифр, ОГРНИП — 15')
    .optional()
    .nullable(),
  legalAddress: z.string().max(300).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  email: z.string().max(120).optional().nullable(),
  website: z.string().max(200).optional().nullable(),
  bankDetails: z.string().max(500).optional().nullable(),
  taxRegime: taxRegimeZ.default('usn_income'),
  vatRate: z.number().int().min(0).max(22).default(0),
  active: z.boolean().default(true),
})

/** «08:00» / «21:30» — часы работы точки для витрины и «Открыто/Закрыто». */
const storeTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Время в формате ЧЧ:ММ')

/** Часы по дням: 7 элементов (0 = Пн … 6 = Вс), null — выходной. */
const storeHoursJsonSchema = z
  .array(z.object({ open: storeTimeSchema, close: storeTimeSchema }).nullable())
  .length(7, 'Нужно 7 дней: Пн…Вс')

export const adminRoutes = new Hono()
  .use('*', adminAuth)
  .use('*', auditMiddleware)

  .get('/me', (c) => {
    const role = ((c as { get: (k: string) => string }).get('adminRole') || 'owner') as string
    const ai = getAiSettingsPublic()
    return c.json({
      role,
      canWrite: role === 'owner' || role === 'manager',
      canReset: role === 'owner' && config.adminAllowReset,
      canTimesheetWrite: role === 'owner' || role === 'manager',
      canClose: role === 'owner' || role === 'manager',
      canPost: role === 'owner' || role === 'manager',
      canReopen: role === 'owner' || role === 'manager',
      canReopenPosted: role === 'owner',
      canPayroll: role === 'owner' || role === 'manager' || role === 'accountant',
      canRates: role === 'owner' || role === 'manager',
      canDeductions: role === 'owner' || role === 'manager',
      canExport: true,
      aiEnabled: ai.enabled,
      aiReady: ai.ready,
      aiModel: ai.model,
      permissions: role === 'owner'
        ? ['read', 'write', 'content', 'analytics', 'ai', 'reset', 'timesheet.write', 'timesheet.close', 'timesheet.post', 'timesheet.reopen', 'timesheet.reopen_posted', 'timesheet.export', 'timesheet.rates', 'timesheet.deductions']
        : role === 'manager'
          ? ['read', 'write', 'content', 'analytics', 'ai', 'timesheet.write', 'timesheet.close', 'timesheet.post', 'timesheet.reopen', 'timesheet.export', 'timesheet.rates', 'timesheet.deductions']
          : role === 'accountant'
            ? ['read', 'analytics', 'timesheet.read', 'payroll.read', 'timesheet.export']
            : ['read', 'timesheet.read', 'timesheet.export'],
    })
  })

  /**
   * GET /api/admin/logs?lines=50&source=all|server|client|device&level=all|error|warn|info
   * → { lines: ["ISO [source] [level] message"], available, generatedAt }
   * `source=device` is the till; `kassa` is accepted as an alias. `available` counts lines matching the filters.
   */
  .get('/logs', (c) => {
    const n = Number(c.req.query('lines') ?? 50)
    const rawSource = (c.req.query('source') ?? 'all').toLowerCase()
    const rawLevel = (c.req.query('level') ?? 'all').toLowerCase()
    const source = rawSource === 'kassa' ? 'device' : rawSource
    if (source !== 'all' && !LOG_SOURCES.includes(source as LogSource)) throw bad('invalid source', 400)
    if (rawLevel !== 'all' && !LOG_LEVELS.includes(rawLevel as LogLevel)) throw bad('invalid level', 400)
    const r = queryLogs({
      lines: Number.isFinite(n) ? n : 50,
      source: source as LogSource | 'all',
      level: rawLevel as LogLevel | 'all',
    })
    return c.json({ lines: r.lines, available: r.available, total: r.total, generatedAt: Date.now() })
  })
  /** POST /api/admin/logs/test — writes one test line so the UI can be verified end to end. */
  .post('/logs/test', (c) => {
    log.info('admin log test', { at: new Date().toISOString() })
    return c.json({ ok: true })
  })

  // —— Stats (unchanged contract) ——
  .get('/stats', (c) => {
    const users = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n
    const receipts = (db.prepare('SELECT COUNT(*) AS n FROM receipts').get() as { n: number }).n
    const freeCups = (db.prepare('SELECT COALESCE(SUM(df),0) AS n FROM receipts').get() as { n: number }).n
    const cashbackGranted = (db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM cashback_ledger').get() as { n: number }).n
    const cashbackSpent = (db.prepare('SELECT COALESCE(SUM(dcb),0) AS n FROM receipts').get() as { n: number }).n
    const amountTotal = (db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM receipts').get() as { n: number }).n
    const dayAgo = Date.now() - 86_400_000
    const receiptsToday = (db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE applied_at>=?').get(dayAgo) as { n: number }).n
    return c.json({
      users, receipts, receiptsToday, freeCups, cashbackGranted, cashbackSpent, amountTotal,
    })
  })

  /** mode: loyalty | catalog | full */
  .post('/reset', zValidator('json', z.object({
    mode: z.enum(['loyalty', 'catalog', 'full']),
    confirm: z.literal(true),
  })), (c) => {
    if (!config.adminAllowReset) throw bad('Сброс данных отключён на этом сервере (ADMIN_ALLOW_RESET=0)', 403)
    const { mode } = c.req.valid('json')
    if (mode === 'loyalty' || mode === 'full') resetLoyaltyData()
    if (mode === 'catalog' || mode === 'full') resetCatalogData()
    return c.json({ ok: true, mode })
  })

  // —— Organizations ——
  .get('/organizations', (c) => {
    const rows = db.prepare(`
      SELECT id, name, legal_name AS legalName, inn, kpp, ogrn,
             legal_address AS legalAddress, phone, email, website, bank_details AS bankDetails,
             tax_regime AS taxRegime, vat_rate AS vatRate, active,
             created_at AS createdAt, updated_at AS updatedAt
      FROM organizations ORDER BY id
    `).all()
    return c.json({ organizations: rows })
  })

  .get('/organizations/:id', (c) => {
    const id = Number(c.req.param('id'))
    const row = db.prepare(`
      SELECT id, name, legal_name AS legalName, inn, kpp, ogrn,
             legal_address AS legalAddress, phone, email, website, bank_details AS bankDetails,
             tax_regime AS taxRegime, vat_rate AS vatRate, active,
             created_at AS createdAt, updated_at AS updatedAt
      FROM organizations WHERE id=?
    `).get(id)
    if (!row) throw bad('Organization not found', 404)
    return c.json({ organization: row })
  })

  .post('/organizations', zValidator('json', orgWriteZ), (c) => {
    const p = c.req.valid('json') as z.infer<typeof orgWriteZ>
    const t = Date.now()
    const r = db.prepare(`
      INSERT INTO organizations(name, legal_name, inn, kpp, ogrn, legal_address, phone, email, website, bank_details,
                                tax_regime, vat_rate, active, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      p.name,
      p.legalName,
      p.inn,
      p.kpp ?? null,
      p.ogrn ?? null,
      p.legalAddress ?? null,
      p.phone ?? null,
      p.email ?? null,
      p.website ?? null,
      p.bankDetails ?? null,
      p.taxRegime,
      p.vatRate,
      p.active ? 1 : 0,
      t,
      t,
    )
    return c.json({ id: Number(r.lastInsertRowid) })
  })

  .patch('/organizations/:id', zValidator('json', orgWriteZ.partial()), (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT id FROM organizations WHERE id=?').get(id)
    if (!cur) throw bad('Organization not found', 404)
    const p = c.req.valid('json') as Partial<z.infer<typeof orgWriteZ>>
    const row = db.prepare('SELECT * FROM organizations WHERE id=?').get(id) as Record<string, unknown>
    // Поля реквизитов можно очистить: `null` — осознанно пусто; отсутствие поля — не трогаем.
    const pick = <T>(next: T | undefined, current: unknown): T | unknown => (next === undefined ? current : next)
    db.prepare(`
      UPDATE organizations SET name=?, legal_name=?, inn=?, kpp=?, ogrn=?, legal_address=?, phone=?, email=?,
             website=?, bank_details=?, tax_regime=?, vat_rate=?, active=?, updated_at=?
      WHERE id=?
    `).run(
      p.name ?? row.name,
      p.legalName ?? row.legal_name,
      p.inn ?? row.inn,
      pick(p.kpp, row.kpp),
      pick(p.ogrn, row.ogrn),
      pick(p.legalAddress, row.legal_address),
      pick(p.phone, row.phone),
      pick(p.email, row.email),
      pick(p.website, row.website),
      pick(p.bankDetails, row.bank_details),
      p.taxRegime ?? row.tax_regime,
      p.vatRate ?? row.vat_rate,
      p.active !== undefined ? (p.active ? 1 : 0) : row.active,
      Date.now(),
      id
    )
    return c.json({ ok: true })
  })

  .delete('/organizations/:id', (c) => {
    const id = Number(c.req.param('id'))
    const stores = db.prepare('SELECT COUNT(*) AS n FROM stores WHERE organization_id=?').get(id) as { n: number }
    if (stores.n > 0) throw bad('Сначала удалите или переназначьте точки', 409)
    db.prepare('DELETE FROM organizations WHERE id=?').run(id)
    return c.json({ ok: true })
  })

  // —— Stores ——
  // Часы работы точки: «ЧЧ:ММ» в 24-часовом формате (для «Открыто · до 21:00»).
  .get('/stores', (c) => {
    const stores = db.prepare(`
      SELECT s.id, s.name, s.address, s.organization_id AS organizationId,
             s.open_time AS openTime, s.close_time AS closeTime, s.lat AS lat, s.lng AS lng,
             s.hours_json AS hoursJson,
             s.photo_url AS photoUrl, s.photo_full_url AS photoFullUrl,
             s.entrance_hint AS entranceHint, s.phone AS phone,
             s.money_scale AS moneyScale,
             s.evotor_name AS evotorName, s.evotor_address AS evotorAddress,
             e.store_uuid AS evotorUuid, e.code AS evotorCode, e.sync_enabled AS evotorSyncEnabled,
             o.name AS organizationName
      FROM stores s
      LEFT JOIN organizations o ON o.id = s.organization_id
      LEFT JOIN evotor_stores e ON e.local_store_id = s.id
      ORDER BY s.id
    `).all()
    return c.json({ stores })
  })

  .get('/stores/:id', (c) => {
    const id = Number(c.req.param('id'))
    const store = db.prepare(`
      SELECT s.id, s.name, s.address, s.organization_id AS organizationId,
             s.open_time AS openTime, s.close_time AS closeTime, s.lat AS lat, s.lng AS lng,
             s.hours_json AS hoursJson,
             s.photo_url AS photoUrl, s.photo_full_url AS photoFullUrl,
             s.entrance_hint AS entranceHint, s.phone AS phone,
             s.money_scale AS moneyScale,
             s.evotor_name AS evotorName, s.evotor_address AS evotorAddress,
             e.store_uuid AS evotorUuid, e.code AS evotorCode,
             o.name AS organizationName, o.tax_regime AS taxRegime, o.vat_rate AS vatRate
      FROM stores s
      LEFT JOIN organizations o ON o.id = s.organization_id
      LEFT JOIN evotor_stores e ON e.local_store_id = s.id
      WHERE s.id=?
    `).get(id)
    if (!store) throw bad('Store not found', 404)
    return c.json({ store })
  })

  .post('/stores', zValidator('json', z.object({
    name: z.string().min(1).max(80),
    address: z.string().min(1).max(200),
    /** Необязательно: юрлица приходят из Эвотора, витрине хватает названия и адреса. */
    organizationId: z.number().int().positive().optional().nullable(),
    /** Часы работы для витрины: «08:00» … «21:00». */
    openTime: storeTimeSchema.optional().nullable(),
    closeTime: storeTimeSchema.optional().nullable(),
    lat: z.number().min(-90).max(90).optional().nullable(),
    lng: z.number().min(-180).max(180).optional().nullable(),
    hoursJson: storeHoursJsonSchema.optional().nullable(),
    photoUrl: mediaUrl,
    photoFullUrl: mediaUrl,
    entranceHint: z.string().max(160).optional().nullable(),
    phone: z.string().max(32).optional().nullable(),
  })), (c) => {
    const p = c.req.valid('json')
    if (p.organizationId != null) {
      const org = db.prepare('SELECT id FROM organizations WHERE id=?').get(p.organizationId)
      if (!org) throw bad('Organization not found', 404)
    }
    const r = db.prepare(`INSERT INTO stores(name, address, organization_id, open_time, close_time, lat, lng, hours_json,
        photo_url, photo_full_url, entrance_hint, phone, timezone) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(p.name, p.address, p.organizationId ?? null, p.openTime ?? null, p.closeTime ?? null, p.lat ?? null, p.lng ?? null,
        p.hoursJson ? JSON.stringify(p.hoursJson) : null,
        p.photoUrl ?? null, p.photoFullUrl ?? null, p.entranceHint ?? null, p.phone ?? null, config.defaultStoreTimezone)
    return c.json({ id: Number(r.lastInsertRowid) })
  })

  .patch('/stores/:id', zValidator('json', z.object({
    name: z.string().min(1).max(80).optional(),
    address: z.string().min(1).max(200).optional(),
    organizationId: z.number().int().positive().optional(),
    /** null — сбросить часы; undefined — не трогать. */
    openTime: storeTimeSchema.optional().nullable(),
    closeTime: storeTimeSchema.optional().nullable(),
    lat: z.number().min(-90).max(90).optional().nullable(),
    lng: z.number().min(-180).max(180).optional().nullable(),
    hoursJson: storeHoursJsonSchema.optional().nullable(),
    /** Фото точки: 480 для списка и 960 для карточки (из /api/admin/upload). */
    photoUrl: mediaUrl,
    photoFullUrl: mediaUrl,
    entranceHint: z.string().max(160).optional().nullable(),
    phone: z.string().max(32).optional().nullable(),
    /** Масштаб денег в чеках точки: auto — эвристика, rub/kopecks — явно (P1-5). */
    moneyScale: z.enum(['auto', 'rub', 'kopecks']).optional(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT * FROM stores WHERE id=?').get(id) as
      | { name: string; address: string; organization_id: number | null; open_time: string | null; close_time: string | null; lat: number | null; lng: number | null; hours_json: string | null; photo_url: string | null; photo_full_url: string | null; entrance_hint: string | null; phone: string | null; money_scale: string | null }
      | undefined
    if (!cur) throw bad('Store not found', 404)
    const p = c.req.valid('json')
    if (p.organizationId != null) {
      const org = db.prepare('SELECT id FROM organizations WHERE id=?').get(p.organizationId)
      if (!org) throw bad('Organization not found', 404)
    }
    db.prepare(`UPDATE stores SET name=?, address=?, organization_id=?, open_time=?, close_time=?,
        lat=?, lng=?, hours_json=?, photo_url=?, photo_full_url=?, entrance_hint=?, phone=?, money_scale=? WHERE id=?`).run(
      p.name ?? cur.name,
      p.address ?? cur.address,
      p.organizationId ?? cur.organization_id,
      p.openTime === undefined ? cur.open_time : p.openTime,
      p.closeTime === undefined ? cur.close_time : p.closeTime,
      p.lat === undefined ? cur.lat : p.lat,
      p.lng === undefined ? cur.lng : p.lng,
      p.hoursJson === undefined ? cur.hours_json : p.hoursJson ? JSON.stringify(p.hoursJson) : null,
      p.photoUrl === undefined ? cur.photo_url : p.photoUrl,
      p.photoFullUrl === undefined ? cur.photo_full_url : p.photoFullUrl,
      p.entranceHint === undefined ? cur.entrance_hint : p.entranceHint,
      p.phone === undefined ? cur.phone : p.phone,
      p.moneyScale ?? cur.money_scale ?? 'auto',
      id
    )
    return c.json({ ok: true })
  })

  /**
   * Привязка витрины к облачной точке: по ней касса узнаёт точку заказа, а позиции получают
   * `evotorProductUuid`. Название и адрес витрины не меняются — только снимок «как в Эвоторе».
   */
  .post('/stores/:id/link', zValidator('json', z.object({ storeUuid: z.string().min(1).max(80) })), (c) => {
    const id = Number(c.req.param('id'))
    const store = db.prepare('SELECT id FROM stores WHERE id=?').get(id)
    if (!store) throw bad('Store not found', 404)
    const { storeUuid } = c.req.valid('json')
    if (!evotorStoreById(db as never, storeUuid)) throw bad('Точка Эвотра не найдена — обновите список точек', 404)
    linkStore(db as never, id, storeUuid)
    return c.json({ ok: true })
  })

  .delete('/stores/:id/link', (c) => {
    const id = Number(c.req.param('id'))
    const store = db.prepare('SELECT id FROM stores WHERE id=?').get(id)
    if (!store) throw bad('Store not found', 404)
    unlinkStore(db as never, id)
    return c.json({ ok: true })
  })

  // —— Devices (existing) ——
  .delete('/stores/:id', (c) => {
    const id = Number(c.req.param('id'))
    const dev = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE store_id=? AND revoked=0').get(id) as { n: number }
    if (dev.n > 0) throw bad('Есть активные кассы на точке', 409)
    db.prepare('DELETE FROM devices WHERE store_id=?').run(id)
    db.prepare('DELETE FROM stores WHERE id=?').run(id)
    return c.json({ ok: true })
  })

  .get('/devices', (c) => {
    const role = ((c as { get: (k: string) => string }).get('adminRole') || 'owner') as string
    const rows = (db.prepare(`
      SELECT d.id, d.name, d.store_id AS storeId, d.revoked, d.enroll_code AS enrollCode,
             d.enroll_expires_at AS enrollExpiresAt,
             d.public_key IS NOT NULL AS enrolled, d.created_at AS createdAt, s.name AS storeName
      FROM devices d JOIN stores s ON s.id = d.store_id ORDER BY d.id DESC`).all() as Record<string, unknown>[])
      // An enrolment code lets whoever holds it register a till: only the owner sees it.
      .map((d) => (role === 'owner' ? d : { ...d, enrollCode: null }))
    return c.json({ devices: rows })
  })

  .post('/devices', zValidator('json', z.object({ storeId: z.number().int(), name: z.string().min(1).max(60) })), (c) => {
    const { storeId, name } = c.req.valid('json')
    const store = db.prepare('SELECT id FROM stores WHERE id=?').get(storeId)
    if (!store) throw bad('Store not found', 404)
    const code = randomBytes(4).toString('hex').toUpperCase()
    // Код живёт 15 минут (ENROLL_TTL_MIN): утёкший код не должен работать «навсегда» (P0-4).
    const ttlMin = Number(process.env.ENROLL_TTL_MIN ?? 15)
    const now = Date.now()
    const r = db.prepare('INSERT INTO devices(store_id,name,enroll_code,created_at,enroll_expires_at) VALUES(?,?,?,?,?)')
      .run(storeId, name, code, now, now + ttlMin * 60_000)
    return c.json({ id: Number(r.lastInsertRowid), enrollCode: code, expiresAt: new Date(now + ttlMin * 60_000).toISOString() })
  })

  .post('/devices/:id/revoke', (c) => {
    const res = db.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(Number(c.req.param('id')))
    if (!res.changes) throw bad('Device not found', 404)
    return c.json({ ok: true })
  })

  .delete('/devices/:id', (c) => {
    const res = db.prepare('DELETE FROM devices WHERE id=?').run(Number(c.req.param('id')))
    if (!res.changes) throw bad('Device not found', 404)
    return c.json({ ok: true })
  })

  // —— Categories ——
  /**
   * Меню кассы настраивается по каждой точке: /cashier/menu?storeUuid=…
   * Без storeUuid — общая настройка-наследство (используется, если у точки своей нет).
   */
  .get('/cashier/menu', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 64) || null
    // Точку не проверяем: касса может быть ещё не синхронизирована, настраивать это не мешает.
    const menu = getCashierMenu(storeUuid)
    const all = db.prepare('SELECT name FROM categories ORDER BY sort_order, id').all() as { name: string }[]
    const norm = (v: string) => v.toLocaleLowerCase('ru-RU')
    const byName = new Map(all.map((r) => [norm(r.name), r.name]))
    const ordered: string[] = []
    for (const n of menu.order) {
      const real = byName.get(norm(n))
      if (real && !ordered.includes(real)) ordered.push(real)
    }
    for (const r of all) if (!ordered.includes(r.name)) ordered.push(r.name)
    const hidden = new Set(menu.hiddenGroups.map(norm))
    return c.json({
      storeUuid,
      own: storeUuid ? hasStoreMenu(storeUuid) : true,
      showAllTab: menu.showAllTab,
      hiddenGroups: menu.hiddenGroups,
      order: ordered.filter((n) => !hidden.has(norm(n))),
      allGroups: ordered,
    })
  })

  .patch(
    '/cashier/menu',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(64).optional(),
      showAllTab: z.boolean().optional(),
      hiddenGroups: z.array(z.string().min(1).max(60)).max(200).optional(),
      order: z.array(z.string().min(1).max(60)).max(200).optional(),
    })),
    (c) => {
      const { storeUuid, ...patch } = c.req.valid('json')
      // Без storeUuid — общая настройка-наследство: её наследуют точки без собственной.
      const known = (db.prepare('SELECT name FROM categories').all() as { name: string }[]).map((r) => r.name)
      const knownSet = new Set(known)
      for (const n of patch.hiddenGroups ?? []) {
        if (!knownSet.has(n)) throw bad(`Группа «${n}» не найдена`, 400)
      }
      for (const n of patch.order ?? []) {
        if (!knownSet.has(n)) throw bad(`Группа «${n}» не найдена`, 400)
      }
      return c.json({ ok: true, storeUuid: storeUuid ?? null, ...setCashierMenu(patch, storeUuid ?? null) })
    },
  )

  /** Сброс точки на общую настройку. */
  .delete('/cashier/menu', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 64)
    if (!storeUuid) throw bad('Укажите точку', 400)
    return c.json({ ok: true, ...resetStoreMenu(storeUuid) })
  })

  /**
   * Рекомендации на кассе (upsell) — блок «Добавить к заказу» на терминале.
   * Настройка на точку; без storeUuid читается общая (наследство точек без своей настройки).
   * Не влияет на молоко, сиропы и добавки к напитку — это отдельные схемы.
   */
  .get('/cashier/upsell', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 64) || null
    const cfg = getCashierUpsell(storeUuid)
    // Справочник товаров для выбора: доступные, без служебных (модификаторы/группы).
    const addonIds = listAddonProductIds(db)
    const rows = db.prepare(`
      SELECT id, name, price, image_url AS imageUrl, category_id AS categoryId
      FROM products
      WHERE available=1 AND COALESCE(is_group,0)=0
      ORDER BY sort_order, id
    `).all() as { id: number; name: string; price: number; imageUrl: string | null; categoryId: number | null }[]
    const products = rows
      .filter((p) => !addonIds.has(Number(p.id)))
      .map((p) => ({ id: Number(p.id), name: String(p.name), price: Number(p.price), imageUrl: p.imageUrl, categoryId: p.categoryId != null ? Number(p.categoryId) : null }))
    const byId = new Map(products.map((p) => [p.id, p]))
    const missingDefault = cfg.defaultProductIds.filter((id) => !byId.has(id))
    return c.json({
      storeUuid,
      own: storeUuid ? hasStoreUpsell(storeUuid) : true,
      enabled: cfg.enabled,
      defaultProductIds: cfg.defaultProductIds,
      byProductId: cfg.byProductId,
      defaults: cfg.defaultProductIds.map((id) => byId.get(id)).filter(Boolean),
      /** id из настройки, которых больше нет в продаже, — в админке покажем предупреждение. */
      missingDefault,
      limit: { defaults: UPSELL_DEFAULTS_MAX, perProduct: UPSELL_PER_PRODUCT_MAX },
      products,
    })
  })

  .put(
    '/cashier/upsell',
    zValidator('json', z.object({
      storeUuid: z.string().min(1).max(64).optional(),
      enabled: z.boolean(),
      defaultProductIds: z.array(z.number().int().positive()).max(UPSELL_DEFAULTS_MAX).optional(),
      byProductId: z.record(z.string(), z.array(z.number().int().positive()).max(UPSELL_PER_PRODUCT_MAX)).optional(),
    })),
    (c) => {
      const { storeUuid, ...patch } = c.req.valid('json')
      // Служебные товары (добавки/модификаторы) в рекомендации не годятся: мягко отфильтровываем.
      const addonIds = listAddonProductIds(db)
      const known = new Map<number, string>()
      for (const r of db.prepare('SELECT id, name FROM products WHERE available=1 AND COALESCE(is_group,0)=0').all() as { id: number; name: string }[]) {
        known.set(Number(r.id), String(r.name))
      }
      const skipped: string[] = []
      const checkIds = (ids: number[], where: string): number[] => {
        const out: number[] = []
        for (const raw of ids) {
          const id = Number(raw)
          const name = known.get(id)
          if (!name) throw bad(`Товар #${id} не найден или недоступен (${where})`, 400)
          if (addonIds.has(id)) { skipped.push(`#${id} «${name}» — это добавка`); continue }
          out.push(id)
        }
        return out
      }
      const defaultProductIds = patch.defaultProductIds !== undefined
        ? checkIds(patch.defaultProductIds, 'к любому заказу')
        : undefined
      let byProductId: Record<string, number[]> | undefined
      if (patch.byProductId !== undefined) {
        byProductId = {}
        for (const [key, list] of Object.entries(patch.byProductId)) {
          const pid = Number(key)
          if (!known.has(pid)) throw bad(`Товар #${key} не найден или недоступен (рекомендации к товару)`, 400)
          const ids = checkIds(list, `к товару #${key}`).filter((id) => id !== pid)
          if (ids.length) byProductId[String(pid)] = ids
        }
      }
      const saved = setCashierUpsell({ enabled: patch.enabled, defaultProductIds, byProductId }, storeUuid ?? null)
      return c.json({ ok: true, storeUuid: storeUuid ?? null, ...saved, skipped })
    },
  )

  /** Сброс точки на общую настройку (или общей — к «выключено и пусто»). */
  .delete('/cashier/upsell', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 64)
    if (!storeUuid) throw bad('Укажите точку', 400)
    return c.json({ ok: true, ...resetCashierUpsell(storeUuid) })
  })

  .get('/categories', (c) => {
    ensureUnifiedGroups()
    const storeUuid = (c.req.query('storeUuid') || '').trim() || null
    const categories = db.prepare(`
      SELECT id, name, sort_order AS sortOrder, available, parent_id AS parentId,
             group_product_id AS groupProductId,
             decaf_filter AS decafFilter, selection_mode AS selectionMode,
             min_select AS minSelect, max_select AS maxSelect, zero_label AS zeroLabel,
             default_is_mono AS defaultIsMono,
             created_at AS createdAt, updated_at AS updatedAt
      FROM categories ORDER BY sort_order, id
    `).all() as Array<Record<string, unknown>>
    const links = db.prepare(`SELECT product_id AS productId, store_uuid AS storeUuid, evotor_uuid AS evotorUuid
      FROM product_store_links ORDER BY product_id`).all() as Array<{ productId: number; storeUuid: string; evotorUuid: string }>
    const byProduct = new Map<number, Array<{ storeUuid: string; evotorUuid: string }>>()
    for (const l of links) {
      const arr = byProduct.get(Number(l.productId)) ?? []
      arr.push({ storeUuid: l.storeUuid, evotorUuid: l.evotorUuid })
      byProduct.set(Number(l.productId), arr)
    }
    const groupLink = (id: unknown) => {
      if (id == null) return undefined
      const list = byProduct.get(Number(id)) ?? []
      return (storeUuid ? list.find((l) => l.storeUuid === storeUuid) : list[0])
    }
    const mapped = categories.map((cat) => {
      const parent = categories.find((x) => Number(x.id) === Number(cat.parentId))
      const link = groupLink(cat.groupProductId)
      const parentLink = groupLink(parent?.groupProductId)
      return {
        ...cat,
        group: true,
        uuid: link?.evotorUuid ?? null,
        shopId: storeUuid ?? link?.storeUuid ?? null,
        parentUuid: parentLink?.evotorUuid ?? null,
      }
    })
    return c.json({ categories: mapped })
  })

  .get('/categories/:id', (c) => {
    const id = Number(c.req.param('id'))
    const category = db.prepare(`
      SELECT id, name, sort_order AS sortOrder, available, parent_id AS parentId,
             decaf_filter AS decafFilter, selection_mode AS selectionMode,
             min_select AS minSelect, max_select AS maxSelect, zero_label AS zeroLabel,
             default_is_mono AS defaultIsMono,
             created_at AS createdAt, updated_at AS updatedAt
      FROM categories WHERE id=?
    `).get(id)
    if (!category) throw bad('Category not found', 404)
    return c.json({ category })
  })

  .post('/categories', zValidator('json', z.object({
    name: z.string().min(1).max(60),
    sortOrder: z.number().int().default(0),
    available: z.boolean().default(true),
    /** Подкатегория: id родителя (Drinkit-чипы на экране категории). */
    parentId: z.number().int().positive().nullable().optional(),
    /** Показывать переключатель «без кофеина» на экране категории. */
    decafFilter: z.boolean().optional(),
    selectionMode: categorySelectionModeSchema.optional(),
    minSelect: z.number().int().min(0).max(99).optional(),
    maxSelect: z.number().int().min(1).max(99).optional(),
    zeroLabel: z.string().max(40).nullable().optional(),
    /** Группа из ингредиентов: техкарта товарам не нужна (можно переопределить на товаре). */
    defaultIsMono: z.boolean().nullable().optional(),
  })), (c) => {
    const p = c.req.valid('json')
    const t = Date.now()
    if (p.parentId != null && !db.prepare('SELECT 1 FROM categories WHERE id=?').get(p.parentId)) {
      throw bad('Parent category not found', 404)
    }
    const rules = categoryRulesOrThrow(p)
    const r = db.prepare(
      'INSERT INTO categories(name, sort_order, available, parent_id, decaf_filter, selection_mode, min_select, max_select, zero_label, default_is_mono, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(p.name, p.sortOrder, p.available ? 1 : 0, p.parentId ?? null, p.decafFilter ? 1 : 0,
      rules.selectionMode, rules.minSelect, rules.maxSelect, rules.zeroLabel,
      p.defaultIsMono == null ? null : (p.defaultIsMono ? 1 : 0), t, t)
    const id = Number(r.lastInsertRowid)
    const groupId = syncCategoryToGroup(id)
    if (groupId) enqueueProductSync([groupId])
    return c.json({ id, groupId })
  })

  .patch('/categories/:id', zValidator('json', z.object({
    name: z.string().min(1).max(60).optional(),
    sortOrder: z.number().int().optional(),
    available: z.boolean().optional(),
    parentId: z.number().int().positive().nullable().optional(),
    decafFilter: z.boolean().optional(),
    selectionMode: categorySelectionModeSchema.optional(),
    minSelect: z.number().int().min(0).max(99).optional(),
    maxSelect: z.number().int().min(1).max(99).optional(),
    zeroLabel: z.string().max(40).nullable().optional(),
    defaultIsMono: z.boolean().nullable().optional(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT * FROM categories WHERE id=?').get(id) as
      | {
          name: string; sort_order: number; available: number; parent_id: number | null; decaf_filter: number
          selection_mode?: string; min_select?: number; max_select?: number; zero_label?: string | null
          default_is_mono?: number | null
        }
      | undefined
    if (!cur) throw bad('Category not found', 404)
    const p = c.req.valid('json')
    if (p.parentId != null) {
      if (p.parentId === id) throw bad('Категория не может быть родителем самой себе', 400)
      if (!db.prepare('SELECT 1 FROM categories WHERE id=?').get(p.parentId)) throw bad('Parent category not found', 404)
    }
    // Правила применяются всегда — иначе у single-группы мог бы остаться max>1.
    const rules = categoryRulesOrThrow(p, {
      selectionMode: cur.selection_mode === 'single' ? 'single' : 'multiple',
      minSelect: Number(cur.min_select ?? 0),
      maxSelect: Number(cur.max_select ?? 1),
      zeroLabel: cur.zero_label ?? null,
    })
    db.prepare('UPDATE categories SET name=?, sort_order=?, available=?, parent_id=?, decaf_filter=?, selection_mode=?, min_select=?, max_select=?, zero_label=?, default_is_mono=?, updated_at=? WHERE id=?').run(
      p.name ?? cur.name,
      p.sortOrder ?? cur.sort_order,
      p.available !== undefined ? (p.available ? 1 : 0) : cur.available,
      p.parentId !== undefined ? p.parentId : cur.parent_id,
      p.decafFilter !== undefined ? (p.decafFilter ? 1 : 0) : cur.decaf_filter,
      rules.selectionMode,
      rules.minSelect,
      rules.maxSelect,
      rules.zeroLabel,
      p.defaultIsMono !== undefined
        ? (p.defaultIsMono == null ? null : (p.defaultIsMono ? 1 : 0))
        : (cur.default_is_mono ?? null),
      Date.now(),
      id
    )
    const groupId = syncCategoryToGroup(id)
    if (groupId) enqueueProductSync([groupId])
    return c.json({ ok: true, groupId })
  })

  .delete('/categories/:id', (c) => {
    const id = Number(c.req.param('id'))
    const used = db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id=?').get(id) as { n: number }
    if (used.n > 0) throw bad('Category has products', 409)
    const linked = db.prepare('SELECT group_product_id AS groupProductId FROM categories WHERE id=?').get(id) as { groupProductId: number | null } | undefined
    db.prepare('DELETE FROM categories WHERE id=?').run(id)
    if (linked?.groupProductId != null) {
      const groupId = Number(linked.groupProductId)
      db.prepare('UPDATE products SET available=0, updated_at=? WHERE id=? AND is_group=1').run(Date.now(), groupId)
      enqueueProductSync([groupId])
    }
    return c.json({ ok: true })
  })

  // —— Схемы молока: отдельная сущность, независимая от схем добавок ——
  .get('/milk-schemes', (c) => c.json({ schemes: listMilkSchemes(db, { includeInactive: true }) }))
  .get('/milk-schemes/audit', (c) => c.json({ warnings: milkLabelWarnings(db) }))

  /**
   * Покрытие техкарт (только чтение): где состав не описан и что это ломает дальше.
   * Ничего не меняет — владелец по отчёту правит данные сам.
   */
  .get('/reports/techcard-coverage', (c) => c.json(techcardCoverage(db)))

  /** Карточки, где молоко настроено двумя путями (схема + решение по группе) — только чтение. */
  .get('/reports/double-milk', (c) => c.json(doubleMilkReport(db)))

  /**
   * Предложение «молоко входит / за доплату» по техкарте (только чтение).
   * Ничего не фиксирует: решение принимает владелец в фазе 6.
   */
  .get('/reports/milk-base-proposals', (c) => c.json(allBaseProposals(db)))

  /** Предложение для одной пары «размер × молочная группа» (строка в карточке товара). */
  .get('/products/:id/base-proposal', (c) => {
    const productId = Number(c.req.param('id'))
    const categoryId = Number(c.req.query('categoryId'))
    if (!Number.isInteger(productId) || productId <= 0) throw bad('Некорректный товар', 400)
    if (!Number.isInteger(categoryId) || categoryId <= 0) throw bad('Укажите categoryId молочной группы', 400)
    return c.json({ proposal: proposeBasePricing(db, productId, categoryId) })
  })

  /**
   * Сверка «единый резолвер молока ↔ configuration» по точке (только чтение).
   * Нужна после рефакторинга: расхождение = разные пути считают молоко по-разному.
   */
  .get('/reports/milk-resolver-diff', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 80).trim()
    if (!storeUuid) throw bad('Укажите storeUuid точки', 400)
    return c.json(milkResolverDiff(db, storeUuid))
  })

  /**
   * Размеры карточки и их техкарты (только чтение): видно, где нет техкарты,
   * сколько в ней молока и сколько размер стоит по себестоимости.
   */
  .get('/products/:id/size-techcards', (c) => {
    const productId = Number(c.req.param('id'))
    if (!Number.isInteger(productId) || productId <= 0) throw bad('Некорректный товар', 400)
    const report = sizeTechcards(db, productId)
    if (!report) throw bad('Товар не найден', 404)
    return c.json(report)
  })

  /**
   * Создать техкарту на SKU или привязать свободную (product_id IS NULL).
   * Не создаёт второй товар каталога — только связь tech_cards.product_id.
   */
  .post(
    '/products/:id/tech-card',
    zValidator(
      'json',
      z.object({
        action: z.enum(['create', 'link', 'unlink']),
        techCardId: z.number().int().positive().optional(),
        name: z.string().min(1).max(120).optional(),
        confirmOverwriteManual: z.boolean().optional(),
      }),
    ),
    (c) => {
      const productId = Number(c.req.param('id'))
      if (!Number.isInteger(productId) || productId <= 0) throw bad('Некорректный товар', 400)
      const body = c.req.valid('json')
      const prod = db
        .prepare(`SELECT id, name FROM products WHERE id=?`)
        .get(productId) as { id: number; name: string } | undefined
      if (!prod) throw bad('Товар не найден', 404)

      if (body.action === 'link') {
        const tid = body.techCardId
        if (!tid) throw bad('Укажите techCardId', 400)
        const card = db
          .prepare(`SELECT id, name, product_id AS productId, status FROM tech_cards WHERE id=?`)
          .get(tid) as { id: number; name: string; productId: number | null; status: string } | undefined
        if (!card) throw bad('Техкарта не найдена', 404)
        if (card.status === 'archived') throw bad('Архивную техкарту нельзя привязать', 409)
        if (card.productId != null && card.productId !== productId) {
          throw bad(`Техкарта уже привязана к товару #${card.productId}`, 409)
        }
        if (card.status === 'active') {
          const conflict = db.prepare(`SELECT id, name FROM tech_cards WHERE product_id=? AND id<>? AND status='active' LIMIT 1`).get(productId, tid) as { id: number; name: string } | undefined
          if (conflict) throw bad(`У товара уже есть активная техкарта #${conflict.id} («${conflict.name}»). Сначала отвяжите или архивируйте её.`, 409)
        }
        db.transaction(() => {
          db.prepare(`UPDATE tech_cards SET product_id=?, updated_at=? WHERE id=?`).run(productId, Date.now(), tid)
          if (card.status === 'active') projectCard(tid, { confirmOverwriteManual: body.confirmOverwriteManual === true })
        })()
        c.set('audit', {
          entity: 'tech-cards', entityId: String(tid),
          summary: `Привязка техкарты «${card.name}» → товар #${productId}`,
        })
        return c.json({ ok: true, techCardId: tid, productId, action: 'link' })
      }
      if (body.action === 'unlink') {
        const tid = body.techCardId
        if (!tid) throw bad('Укажите techCardId', 400)
        const card = db.prepare(`SELECT id, name, product_id AS productId, write_off_mode AS writeOffMode FROM tech_cards WHERE id=?`).get(tid) as { id: number; name: string; productId: number | null; writeOffMode: string | null } | undefined
        if (!card) throw bad('Техкарта не найдена', 404)
        if (card.productId !== productId) throw bad('Техкарта привязана к другому товару', 409)
        db.transaction(() => {
          db.prepare(`UPDATE tech_cards SET product_id=NULL, updated_at=? WHERE id=?`).run(Date.now(), tid)
          const remainingActive = db.prepare(`SELECT id FROM tech_cards WHERE product_id=? AND status='active' ORDER BY id`).all(productId) as { id: number }[]
          if (remainingActive.length) {
            projectCard(remainingActive[0].id)
          } else {
            const backup = db.prepare(`SELECT id, mode, norms_json AS normsJson FROM product_recipe_manual_backups WHERE product_id=? AND restored_at IS NULL ORDER BY id DESC LIMIT 1`).get(productId) as { id: number; mode: string; normsJson: string } | undefined
            if (backup) {
              // Возвращаем ручную рецептуру, которую перекрыла опубликованная карта.
              db.prepare(`DELETE FROM product_stock_norms WHERE product_id=?`).run(productId)
              const ins = db.prepare(`INSERT OR REPLACE INTO product_stock_norms(product_id, stock_item_id, qty, source) VALUES(?,?,?,'manual')`)
              for (const n of JSON.parse(backup.normsJson) as { stockItemId: number; qty: number }[]) ins.run(productId, Number(n.stockItemId), Number(n.qty))
              db.prepare(`INSERT INTO product_recipe_modes(product_id, mode, source, card_id, updated_at) VALUES(?,?,'manual',NULL,?)
                          ON CONFLICT(product_id) DO UPDATE SET mode=excluded.mode, source='manual', card_id=NULL, updated_at=excluded.updated_at`).run(productId, backup.mode, Date.now())
              db.prepare(`UPDATE product_recipe_manual_backups SET restored_at=? WHERE id=?`).run(Date.now(), backup.id)
            } else {
              // Убираем нормы, спроецированные техкартой (включая старые строки без source); ручные нормы не трогаем.
              db.prepare(`DELETE FROM product_stock_norms WHERE product_id=? AND (source='techcard' OR source IS NULL)`).run(productId)
              const manualNorms = (db.prepare(`SELECT COUNT(*) AS n FROM product_stock_norms WHERE product_id=? AND source='manual'`).get(productId) as { n: number }).n
              const derived = card.writeOffMode === 'ingredients' ? 'raw' : card.writeOffMode === 'none' ? 'none' : 'piece'
              if (!manualNorms) {
                db.prepare(`DELETE FROM product_recipe_modes WHERE product_id=? AND mode=? AND COALESCE(source,'legacy') IN ('techcard','legacy')`).run(productId, derived)
              }
            }
            const resolved = resolveProductUnitCost(db, { productId, storeUuid: '', at: Date.now() })
            db.prepare(`UPDATE products SET cost_price_kopecks=?, updated_at=? WHERE id=?`).run(
              resolved.unitCostKop != null ? Math.round(resolved.unitCostKop) : 0,
              Date.now(), productId,
            )
          }
        })()
        c.set('audit', { entity: 'tech-cards', entityId: String(tid), summary: `Отвязка техкарты «${card.name}» от товара #${productId}` })
        return c.json({ ok: true, techCardId: tid, productId, action: 'unlink' })
      }

      // create
      const existing = db
        .prepare(`SELECT id FROM tech_cards WHERE product_id=? ORDER BY id LIMIT 1`)
        .get(productId) as { id: number } | undefined
      if (existing) {
        return c.json({ ok: true, techCardId: existing.id, productId, action: 'exists' })
      }
      const created = createTechCardForProduct({ targetProductId: productId, name: body.name || prod.name })
      c.set('audit', {
        entity: 'tech-cards',
        entityId: String(created.cardId),
        summary: `Техкарта создана для товара #${productId}${created.scaledFrom ? ` пропорционально от «${created.scaledFrom.cardName}»` : ''}`,
      })
      return c.json({ ok: true, techCardId: created.cardId, productId, action: 'create', scaledFrom: created.scaledFrom })
    },
  )


  .post(
    '/milk-schemes',
    zValidator(
      'json',
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().min(1).max(80),
        active: z.boolean().default(true),
        /** Обязателен ли выбор молока (платное молоко у американо — нет). */
        required: z.boolean().optional(),
        variants: z
          .array(
            z.object({
              id: z.number().int().positive().optional(),
              productId: z.number().int().positive().nullable().optional(),
              label: z.string().min(1).max(60),
              isDefault: z.boolean().default(false),
              isFree: z.boolean().default(false),
              sendToReceipt: z.boolean().default(true),
              sortOrder: z.number().int().default(0),
              active: z.boolean().default(true),
            }),
          )
          .max(50),
      }),
    ),
    (c) => {
      const body = c.req.valid('json')
      try {
        const saved = saveMilkScheme(
          { ...body, variants: body.variants.map((v) => ({ ...v, productId: v.productId ?? null })) },
          db,
        )
        c.set('audit', {
          entity: 'milk-schemes',
          entityId: String(saved?.id ?? ''),
          summary: `Схема молока «${saved?.name}»: вариантов ${saved?.variants.length ?? 0}`,
          after: { name: saved?.name, active: saved?.active, variants: saved?.variants.length },
        })
        return c.json({ scheme: saved, warnings: saved ? milkLabelWarnings(db, { schemeId: saved.id }) : [] })
      } catch (e) {
        if (e instanceof MilkSchemeError) throw bad(e.message, 400)
        throw e
      }
    },
  )

  .delete('/milk-schemes/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректный id схемы', 400)
    try {
      deleteMilkScheme(id, db)
      c.set('audit', { entity: 'milk-schemes', entityId: String(id), summary: `Удалена схема молока #${id}` })
      return c.json({ ok: true })
    } catch (e) {
      if (e instanceof MilkSchemeError) throw bad(e.message, 409)
      throw e
    }
  })

  // —— Схемы выбора без цены («с корицей» / «без корицы»): отдельная сущность ——
  .get('/choice-schemes', (c) => c.json({ schemes: listChoiceSchemes(db, { includeInactive: true }) }))

  .post(
    '/choice-schemes',
    zValidator(
      'json',
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().min(1).max(80),
        title: z.string().min(1).max(24),
        active: z.boolean().default(true),
        options: z
          .array(
            z.object({
              id: z.number().int().positive().optional(),
              label: z.string().min(1).max(24),
              isDefault: z.boolean().default(false),
              sortOrder: z.number().int().default(0),
              active: z.boolean().default(true),
            }),
          )
          .max(20),
      }),
    ),
    (c) => {
      const body = c.req.valid('json')
      try {
        const saved = saveChoiceScheme(body, db)
        c.set('audit', {
          entity: 'choice-schemes',
          entityId: String(saved?.id ?? ''),
          summary: `Схема выбора «${saved?.name}»: вариантов ${saved?.options.length ?? 0}`,
          after: { name: saved?.name, title: saved?.title, active: saved?.active, options: saved?.options.length },
        })
        return c.json({ scheme: saved })
      } catch (e) {
        if (e instanceof ChoiceSchemeError) throw bad(e.message, 400)
        throw e
      }
    },
  )

  .delete('/choice-schemes/:id', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректный id схемы', 400)
    try {
      deleteChoiceScheme(id, db)
      c.set('audit', { entity: 'choice-schemes', entityId: String(id), summary: `Удалена схема выбора #${id}` })
      return c.json({ ok: true })
    } catch (e) {
      if (e instanceof ChoiceSchemeError) throw bad(e.message, 409)
      throw e
    }
  })

  // Массовое назначение (или снятие, schemeId=null) группам/товарам; dryRun — только предпросмотр.
  .post(
    '/choice-schemes/apply',
    zValidator(
      'json',
      z.object({
        schemeId: z.number().int().positive().nullable(),
        groupIds: z.array(z.number().int().positive()).max(500).optional(),
        productIds: z.array(z.number().int().positive()).max(1000).optional(),
        dryRun: z.boolean().default(false),
      }),
    ),
    (c) => {
      const body = c.req.valid('json')
      if (!body.groupIds?.length && !body.productIds?.length) throw bad('Выберите группы или товары', 400)
      try {
        const res = applyChoiceScheme(db, body.schemeId, { groupIds: body.groupIds, productIds: body.productIds }, body.dryRun)
        if (!body.dryRun && res.changed > 0) {
          c.set('audit', {
            entity: 'choice-schemes',
            entityId: String(body.schemeId ?? ''),
            summary: body.schemeId == null
              ? `Снято назначение схемы выбора у ${res.changed} товар(ов)`
              : `Схема выбора #${body.schemeId} назначена ${res.changed} товар(ам)`,
          })
        }
        return c.json({ ok: true, dryRun: body.dryRun, changed: res.changed, items: res.items })
      } catch (e) {
        if (e instanceof ChoiceSchemeError) throw bad(e.message, 400)
        throw e
      }
    },
  )

  // —— Схемы объёмов: отдельная сущность; цена каждого объёма — в карточке товара ——
  .get('/volume-schemes', (c) => c.json({ schemes: listVolumeSchemes(db, { includeInactive: true }) }))

  .post(
    '/volume-schemes',
    zValidator(
      'json',
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().min(1).max(80),
        active: z.boolean().default(true),
        items: z
          .array(
            z.object({
              id: z.number().int().positive().optional(),
              label: z.string().min(1).max(24),
              sizeValue: z.number().int().min(1).max(100000).nullable().optional(),
              sizeUnit: z.enum(['ml', 'g']).nullable().optional(),
              sortOrder: z.number().int().default(0),
              active: z.boolean().default(true),
            }),
          )
          .max(20),
      }),
    ),
    (c) => {
      assertLegacySchemeWritable()
      const body = c.req.valid('json')
      try {
        const saved = saveVolumeScheme(
          {
            ...body,
            items: body.items.map((it) => ({ ...it, sizeValue: it.sizeValue ?? null, sizeUnit: it.sizeUnit ?? null })),
          },
          db,
        )
        c.set('audit', {
          entity: 'volume-schemes',
          entityId: String(saved?.id ?? ''),
          summary: `Схема объёмов «${saved?.name}»: объёмов ${saved?.items.length ?? 0}`,
          after: { name: saved?.name, active: saved?.active, items: saved?.items.length },
        })
        return c.json({ scheme: saved })
      } catch (e) {
        if (e instanceof VolumeSchemeError) throw bad(e.message, 400)
        throw e
      }
    },
  )

  .delete('/volume-schemes/:id', (c) => {
    assertLegacySchemeWritable()
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректный id схемы', 400)
    try {
      deleteVolumeScheme(id, db)
      c.set('audit', { entity: 'volume-schemes', entityId: String(id), summary: `Удалена схема объёмов #${id}` })
      return c.json({ ok: true })
    } catch (e) {
      if (e instanceof VolumeSchemeError) throw bad(e.message, 409)
      throw e
    }
  })

  // —— Комбо: одна позиция Эвотор, состав — строки combo_components ——
  .get('/combos', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 80).trim() || null
    return c.json({ ok: true, combos: listCombos(db, storeUuid) })
  })

  .get('/combos/:productId', (c) => {
    const productId = Number(c.req.param('productId'))
    if (!Number.isInteger(productId) || productId <= 0) throw bad('Некорректный товар', 400)
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 80).trim() || null
    const combo = getCombo(db, productId, storeUuid)
    if (!combo) throw bad('Комбо не найдено', 404)
    return c.json({ ok: true, combo })
  })

  .post('/combos', zValidator('json', z.object({
    name: z.string().min(1).max(60),
    priceRub: z.number().int().min(0),
    categoryId: z.number().int().positive().nullable().optional(),
    imageUrl: z.string().max(500).nullable().optional(),
    autoApply: z.boolean().optional(),
    items: z.array(z.object({
      productId: z.number().int().positive(),
      qty: z.number().int().min(1).max(99),
      sortOrder: z.number().int().optional(),
    })).max(50),
  })), (c) => {
    const p = c.req.valid('json')
    if (p.categoryId != null && !db.prepare('SELECT id FROM categories WHERE id=?').get(p.categoryId)) {
      throw bad('Группа не найдена', 404)
    }
    try {
      assertComponentsValid(db, null, p.items)
    } catch (e) {
      if (e instanceof ComboError) throw bad(e.message, 400)
      throw e
    }
    const now = Date.now()
    let productId = 0
    db.transaction(() => {
      const r = db.prepare(
        `INSERT INTO products(name, price, icon, available, description, category_id, image_url,
                              sort_order, counts_as_cup, free_eligible, is_combo, combo_auto_apply,
                              created_at, updated_at)
         VALUES(?,?,?,1,NULL,?,?,0,0,0,1,?,?,?)`,
      ).run(
        p.name.trim(), p.priceRub, 'Coffee', p.categoryId ?? null, p.imageUrl ?? null,
        p.autoApply === false ? 0 : 1, now, now,
      )
      productId = Number(r.lastInsertRowid)
      replaceComponents(db, productId, p.items)
    })()
    enqueueProductSync([productId])
    return c.json({ ok: true, combo: getCombo(db, productId) })
  })

  .put('/combos/:productId', zValidator('json', z.object({
    name: z.string().min(1).max(60).optional(),
    priceRub: z.number().int().min(0).optional(),
    categoryId: z.number().int().positive().nullable().optional(),
    imageUrl: z.string().max(500).nullable().optional(),
    autoApply: z.boolean().optional(),
    available: z.boolean().optional(),
  })), (c) => {
    const productId = Number(c.req.param('productId'))
    const p = c.req.valid('json')
    const cur = db.prepare('SELECT id, name, price, category_id AS categoryId, image_url AS imageUrl, available, COALESCE(combo_auto_apply,1) AS autoApply FROM products WHERE id=? AND is_combo=1').get(productId) as
      | { id: number; name: string; price: number; categoryId: number | null; imageUrl: string | null; available: number; autoApply: number }
      | undefined
    if (!cur) throw bad('Комбо не найдено', 404)
    if (p.categoryId != null && !db.prepare('SELECT id FROM categories WHERE id=?').get(p.categoryId)) {
      throw bad('Группа не найдена', 404)
    }
    db.prepare(
      `UPDATE products SET name=?, price=?, category_id=?, image_url=?, combo_auto_apply=?, available=?, updated_at=?
        WHERE id=? AND is_combo=1`,
    ).run(
      p.name?.trim() || cur.name,
      p.priceRub ?? cur.price,
      p.categoryId !== undefined ? p.categoryId : cur.categoryId,
      p.imageUrl !== undefined ? p.imageUrl : cur.imageUrl,
      p.autoApply === undefined ? cur.autoApply : (p.autoApply ? 1 : 0),
      p.available === undefined ? cur.available : (p.available ? 1 : 0),
      Date.now(),
      productId,
    )
    enqueueProductSync([productId])
    return c.json({ ok: true, combo: getCombo(db, productId) })
  })

  .put('/combos/:productId/components', zValidator('json', z.object({
    items: z.array(z.object({
      productId: z.number().int().positive(),
      qty: z.number().int().min(1).max(99),
      sortOrder: z.number().int().optional(),
    })).max(50),
  })), (c) => {
    const productId = Number(c.req.param('productId'))
    const exists = db.prepare('SELECT id FROM products WHERE id=? AND is_combo=1').get(productId)
    if (!exists) throw bad('Комбо не найдено', 404)
    const p = c.req.valid('json')
    try {
      replaceComponents(db, productId, p.items)
    } catch (e) {
      if (e instanceof ComboError) throw bad(e.message, 400)
      throw e
    }
    return c.json({ ok: true, combo: getCombo(db, productId) })
  })

  .delete('/combos/:productId', (c) => {
    const productId = Number(c.req.param('productId'))
    const exists = db.prepare('SELECT id FROM products WHERE id=? AND is_combo=1').get(productId)
    if (!exists) throw bad('Комбо не найдено', 404)
    // v1 — мягкое удаление: комбо перестаёт продаваться, история и uuid сохраняются.
    db.prepare('UPDATE products SET available=0, updated_at=? WHERE id=? AND is_combo=1').run(Date.now(), productId)
    enqueueProductSync([productId])
    return c.json({ ok: true })
  })

  // —— Products (extended, backward compatible) ——
  .get('/products', (c) => {
    const products = db.prepare(`
      SELECT p.id, p.name, p.price, p.icon, p.available,
             p.description, p.category_id AS categoryId, p.image_url AS imageUrl,
             p.sort_order AS sortOrder, p.created_at AS createdAt, p.updated_at AS updatedAt,
             c.name AS categoryName,
             p.modifier_scheme_id AS modifierSchemeId,
             p.recipe_text AS recipeText,
             p.recipe_cost_rub AS recipeCostRub,
             p.recipe_seconds AS recipeSeconds,
             p.counts_as_cup AS countsAsCup, p.free_eligible AS freeEligible,
             p.size_value AS sizeValue, p.size_unit AS sizeUnit, p.calories AS calories,
             p.protein_g AS proteinG, p.fat_g AS fatG, p.carbs_g AS carbsG,
             p.is_popular AS isPopular, p.badge AS badge,
             p.caffeine_mg AS caffeineMg, p.is_decaf AS isDecaf,
             p.media_type AS mediaType, p.video_url AS videoUrl, p.poster_url AS posterUrl,
             p.tax AS tax, p.measure AS measure, p.cost_price_kopecks AS costPriceKopecks,
             p.season_start_at AS seasonStartAt, p.season_end_at AS seasonEndAt,
             p.evotor_extra_json AS evotorExtraJson,
             p.catalog_source AS catalogSource, p.evotor_uuid AS evotorUuid,
             COALESCE(p.is_group, 0) AS isGroup, p.parent_product_id AS parentProductId,
             p.group_id AS groupId, p.variant_label AS variantLabel, p.variant_sort AS variantSort,
             p.milk_scheme_id AS milkSchemeId,
             p.choice_scheme_id AS choiceSchemeId,
             p.volume_scheme_id AS volumeSchemeId,
             p.visible_addon_groups AS visibleAddonGroups,
             g.visible_addon_groups AS groupVisibleAddonGroups,
             p.is_mono AS isMono, c.default_is_mono AS groupIsMono,
             p.is_combo AS isCombo, COALESCE(p.combo_auto_apply,1) AS comboAutoApply, p.is_dessert AS isDessert,
             p.stock_item_id AS stockItemId, si.name AS stockItemName,
             COALESCE(pcm.cost_mode, 'auto') AS costMode
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN product_groups g ON g.id = p.group_id
      LEFT JOIN stock_items si ON si.id = p.stock_item_id
      LEFT JOIN product_cost_settings pcm ON pcm.product_id = p.id
      ORDER BY p.sort_order, p.id
    `).all() as Record<string, unknown>[]
    const links = db.prepare(`
      SELECT product_id AS productId, store_uuid AS storeUuid, evotor_uuid AS evotorUuid, COALESCE(enabled,1) AS enabled,
             last_pushed_at AS lastPushedAt, last_pulled_at AS lastPulledAt, last_error AS lastError
      FROM product_store_links ORDER BY store_uuid, product_id
    `).all() as Record<string, unknown>[]
    const byProduct = new Map<number, Record<string, unknown>[]>()
    for (const link of links) {
      const id = Number(link.productId)
      const list = byProduct.get(id) ?? []
      list.push(link)
      byProduct.set(id, list)
    }
    // Готовность к выгрузке в Эвотор (только API, UI — фаза 2): есть ли uuid хотя бы на одной включённой точке.
    const readyOf = (links: Record<string, unknown>[]): { ready: boolean; reason: string | null } => {
      const live = links.filter((l) => Number(l.enabled ?? 1) === 1)
      if (!live.length) return { ready: false, reason: 'no_store_link' }
      const withUuid = live.filter((l) => String(l.evotorUuid ?? '').trim() !== '')
      if (!withUuid.length) return { ready: false, reason: 'no_evotor_uuid' }
      if (live.some((l) => String(l.lastError ?? '').trim() !== '')) return { ready: false, reason: 'last_push_failed' }
      return { ready: true, reason: null }
    }
    // Служебные товары (добавки/модификаторы) не годятся в состав комбо — флаг нужен админке.
    const addonProductIds = listAddonProductIds(db)

    // Готовность комбо = своя выгрузка + все компоненты выгружаемы (иначе на кассе не собрать).
    const comboIds = products.filter((p) => Number(p.isCombo ?? 0) === 1).map((p) => Number(p.id))
    const componentsByCombo = new Map<number, number[]>()
    if (comboIds.length) {
      const rows = db
        .prepare(
          `SELECT combo_product_id AS comboId, component_product_id AS componentId
             FROM combo_components
            WHERE combo_product_id IN (${comboIds.map(() => '?').join(',')})`,
        )
        .all(...comboIds) as { comboId: number; componentId: number }[]
      for (const r of rows) {
        const list = componentsByCombo.get(Number(r.comboId)) ?? []
        list.push(Number(r.componentId))
        componentsByCombo.set(Number(r.comboId), list)
      }
    }
    const linksOf = (id: number) => byProduct.get(id) ?? []

    return c.json({
      products: products.map((p) => {
        const id = Number(p.id)
        const links = byProduct.get(id) ?? []
        let r = readyOf(links)
        const components = componentsByCombo.get(id)
        if (r.ready && components) {
          if (!components.length) r = { ready: false, reason: 'combo_no_components' }
          else if (components.some((cid) => !readyOf(linksOf(cid)).ready)) {
            r = { ready: false, reason: 'combo_component_not_ready' }
          }
        }
        // Цены объёмов из карточки товара: схема объёмов — шаблон, цена — на товаре.
        const volumePrices = p.volumeSchemeId != null ? productVolumePrices(db, id) : []
        const primaryLink = links.find((l) => Number(l.enabled ?? 1) === 1 && String(l.evotorUuid ?? '').trim() !== '') ?? links[0]
        const parentProductId = effectiveParentGroupId({
          id,
          parent_product_id: p.parentProductId != null ? Number(p.parentProductId) : null,
          category_id: p.categoryId != null ? Number(p.categoryId) : null,
        })
        const parentLinks = parentProductId != null ? linksOf(parentProductId) : []
        const parentLink = primaryLink?.storeUuid != null
          ? parentLinks.find((l) => String(l.storeUuid) === String(primaryLink.storeUuid) && String(l.evotorUuid ?? '').trim() !== '')
          : parentLinks.find((l) => String(l.evotorUuid ?? '').trim() !== '')
        return {
          ...p,
          // Strict Evotor Product/ProductUuid projection; legacy fields stay for old clients.
          group: Number(p.isGroup ?? 0) === 1,
          uuid: primaryLink?.evotorUuid ?? p.evotorUuid ?? null,
          shopId: primaryLink?.storeUuid ?? null,
          parentUuid: parentLink?.evotorUuid ?? null,
          isModifier: addonProductIds.has(id),
          comboComponentIds: components ?? undefined,
          volumePrices, evotorLinks: links, evotorReady: r.ready, evotorReadyReason: r.reason,
        }
      }),
    })
  })

  .post('/products', zValidator('json', z.object({
    id: z.number().int().optional(),
    name: z.string().min(1).max(60),
    price: z.number().int().min(0),
    icon: z.string().max(24).default('Coffee'),
    available: z.boolean().default(true),
    description: z.string().max(500).optional().nullable(),
    categoryId: z.number().int().positive().optional().nullable(),
    imageUrl: z.string().max(500).optional().nullable(),
    /**
     * Осознанно убрать медиа. Нужен, потому что старые сборки админки присылают imageUrl: null
     * на каждом сохранении (правка цены стирала фото). null без флага = «не трогать».
     */
    clearMedia: z.boolean().optional(),
    sortOrder: z.number().int().default(0),
    modifierSchemeId: z.number().int().positive().optional().nullable(),
    recipeText: z.string().max(4000).optional().nullable(),
    recipeCostRub: z.number().int().min(0).optional().nullable(),
    recipeSeconds: z.number().int().min(0).optional().nullable(),
    countsAsCup: z.boolean().optional(),
    freeEligible: z.boolean().optional(),
    /** Схема молока — отдельное назначение, не связанное со схемой добавок. */
    milkSchemeId: z.number().int().positive().nullable().optional(),
    /** Обязательный выбор без цены (корица): undefined = не трогать, null = снять. */
    choiceSchemeId: z.number().int().positive().nullable().optional(),
    /** Схема объёмов — третье независимое назначение (шаблон объёмов). */
    volumeSchemeId: z.number().int().positive().nullable().optional(),
    /**
     * Какие группы опций показывать в карточке (PWA и касса).
     * undefined — не трогать, null — все группы (легаси), массив — только эти ключи.
     */
    visibleAddonGroups: z.array(z.string().min(1).max(32)).max(20).nullable().optional(),
    /** Допы из «настоящих» групп каталога (categories): id отмеченных групп карточки. */
    addonCategoryIds: z.array(z.number().int().positive()).max(50).optional(),
    /** Цены объёмов для этого товара: itemId — объём из назначенной схемы. */
    volumePrices: z
      .array(z.object({ itemId: z.number().int().positive(), price: z.number().int().min(0) }))
      .max(20)
      .optional(),
    sizeValue: z.number().int().min(1).max(100000).optional().nullable(),
    sizeUnit: z.enum(['g', 'ml']).optional().nullable(),
    calories: z.number().int().min(0).max(10000).optional().nullable(),
    /** КБЖУ на порцию — плитки на карточке товара в меню. */
    proteinG: z.number().min(0).max(1000).optional().nullable(),
    fatG: z.number().min(0).max(1000).optional().nullable(),
    carbsG: z.number().min(0).max(1000).optional().nullable(),
    /** Кофеин на порцию, мг (Drinkit-карточка). */
    caffeineMg: z.number().min(0).max(10000).nullable().optional(),
    /** Напиток без кофеина — фильтр на экране категории. */
    isDecaf: z.boolean().optional(),
    /** Блок «Популярное» на экране меню. */
    isPopular: z.boolean().optional(),
    /** Бейдж на карточке меню: hit | seasonal | new. */
    badge: z.enum(['hit', 'seasonal', 'new']).nullable().optional(),
    /** Медиа карточки: фото (image_url) или видео (video_url + poster_url). */
    mediaType: z.enum(['image', 'video']).optional(),
    videoUrl: z.string().max(500).nullable().optional(),
    posterUrl: z.string().max(500).nullable().optional(),
    tax: z.string().max(32).optional(),
    measure: z.string().max(16).optional(),
    costPriceKopecks: z.number().int().min(0).optional(),
    seasonStartAt: z.number().int().nullable().optional(),
    seasonEndAt: z.number().int().nullable().optional(),
    evotorExtraJson: z.string().max(20000).nullable().optional(),
    /** Optional optimistic lock (same meaning as in PATCH /products/:id); omitted by old clients. */
    expectedUpdatedAt: z.number().int().nullable().optional(),
    /** Комбо: одна позиция кассы, состав — из существующих товаров. */
    isCombo: z.boolean().optional(),
    /** Десерт/выпечка для отчёта по продавцам. */
    isDessert: z.boolean().optional(),
    /** Применять комбо автоматически, когда все компоненты в корзине (по умолчанию да). */
    comboAutoApply: z.boolean().optional(),
    comboComponents: z.array(z.object({
      productId: z.number().int().positive(),
      qty: z.number().int().min(1).max(99),
      sortOrder: z.number().int().optional(),
    })).max(50).optional(),
  }).refine((v) => (v.sizeValue == null) === (v.sizeUnit == null), { message: 'Укажите и число, и единицу (г/мл) для веса/объёма', path: ['sizeUnit'] })), (c) => {
    const p = c.req.valid('json')
    // Молоко двумя путями: схема и галка группы с теми же товарами — проверяем до записи,
    // иначе сравнение «было/стало» увидит уже сохранённую схему.
    assertNoNewMilkConflict(p.id != null ? Number(p.id) : null, {
      milkSchemeId: p.milkSchemeId,
      addonCategoryIds: p.addonCategoryIds,
    })
    // Галки групп: только ключи из справочника addon_groups (+ зарезервированный milk).
    if (p.visibleAddonGroups !== undefined) {
      const check = validateVisibleGroups(db, p.visibleAddonGroups)
      if (check.unknown.length) {
        throw bad(`Неизвестные группы опций: ${check.unknown.join(', ')}. Сначала заведите их в разделе «Группы».`, 400)
      }
      p.visibleAddonGroups = check.groups
    }
    if (p.categoryId != null) {
      const cat = db.prepare('SELECT id FROM categories WHERE id=?').get(p.categoryId)
      if (!cat) throw bad('Category not found', 404)
      if (p.categoryId === resolveAddonsCategoryId(db)) { p.countsAsCup = false; p.freeEligible = false }
    }
    // Комбо: проверяем состав до записи, чтобы не сохранить половину.
    if (p.isCombo === true) {
      try {
        assertComponentsValid(db, p.id != null ? Number(p.id) : null, p.comboComponents ?? [])
      } catch (e) {
        if (e instanceof ComboError) throw bad(e.message, 400)
        throw e
      }
      // Комбо не считается «чашкой» для бонусов и не является добавкой-модификатором.
      p.countsAsCup = false
    }
    const t = Date.now()
    if (p.id) {
      const exists = db.prepare('SELECT id, updated_at AS updatedAt FROM products WHERE id=?').get(p.id) as { id: number; updatedAt: number | null } | undefined
      if (!exists) throw bad('Product not found', 404)
      if (p.expectedUpdatedAt != null && (exists.updatedAt ?? 0) !== p.expectedUpdatedAt) {
        throw bad('Товар уже изменён кем-то другим — закройте окно и откройте товар заново', 409)
      }
      db.prepare(`
        UPDATE products SET name=?, price=?, icon=?, available=?, description=?,
          category_id=?,
          -- Медиа: пусто = «не трогать», строка = заменить, clearMedia = убрать.
          -- null без флага тоже «не трогать»: старые сборки админки шлют null всегда.
          image_url=CASE WHEN ?=1 THEN ? WHEN ?=2 THEN NULL ELSE image_url END,
          sort_order=?, updated_at=?,
          -- undefined = «не трогать» — как у схем молока и объёмов
          modifier_scheme_id=CASE WHEN ?=1 THEN ? ELSE modifier_scheme_id END, recipe_text=?, recipe_cost_rub=?, recipe_seconds=?,
          counts_as_cup=COALESCE(?, counts_as_cup), free_eligible=COALESCE(?, free_eligible),
          tax=COALESCE(?, tax), measure=COALESCE(?, measure), cost_price_kopecks=COALESCE(?, cost_price_kopecks),
          season_start_at=?, season_end_at=?, evotor_extra_json=?, catalog_source='SIXTH_CUP',
          size_value=?, size_unit=?, calories=?,
          protein_g=?, fat_g=?, carbs_g=?,
          is_popular=COALESCE(?, is_popular), badge=?,
          caffeine_mg=COALESCE(?, caffeine_mg), is_decaf=COALESCE(?, is_decaf),
          media_type=COALESCE(?, media_type), video_url=?, poster_url=?,
          -- undefined = «не трогать», null = «снять назначение схемы молока»
          milk_scheme_id=CASE WHEN ?=1 THEN ? ELSE milk_scheme_id END,
          -- и для схемы выбора без цены
          choice_scheme_id=CASE WHEN ?=1 THEN ? ELSE choice_scheme_id END,
          -- то же правило для схемы объёмов
          volume_scheme_id=CASE WHEN ?=1 THEN ? ELSE volume_scheme_id END,
          -- группы опций на карточке: undefined = не трогать, null = все группы
          visible_addon_groups=CASE WHEN ?=1 THEN ? ELSE visible_addon_groups END,
          is_dessert=COALESCE(?, is_dessert)
        WHERE id=?
      `).run(
        p.name, p.price, p.icon, p.available ? 1 : 0,
        p.description ?? null, p.categoryId ?? null,
        // 0 — не трогать, 1 — поставить новый URL, 2 — убрать (только по явному флагу).
        p.clearMedia ? 0 : p.imageUrl ? 1 : 0,
        p.imageUrl || null,
        p.clearMedia ? 2 : 0,
        p.sortOrder, t,
        p.modifierSchemeId === undefined ? 0 : 1,
        p.modifierSchemeId ?? null,
        p.recipeText ?? null, p.recipeCostRub ?? null, p.recipeSeconds ?? null,
        p.countsAsCup === undefined ? null : (p.countsAsCup ? 1 : 0),
        p.freeEligible === undefined ? null : (p.freeEligible ? 1 : 0),
        p.tax ?? null, p.measure ?? null, p.costPriceKopecks ?? null,
        p.seasonStartAt ?? null, p.seasonEndAt ?? null, p.evotorExtraJson ?? null,
        p.sizeValue ?? null, p.sizeUnit ?? null, p.calories ?? null,
        p.proteinG ?? null, p.fatG ?? null, p.carbsG ?? null,
        p.isPopular === undefined ? null : (p.isPopular ? 1 : 0),
        p.badge ?? null,
        p.caffeineMg ?? null,
        p.isDecaf === undefined ? null : (p.isDecaf ? 1 : 0),
        p.mediaType ?? null, p.videoUrl ?? null, p.posterUrl ?? null,
        p.milkSchemeId === undefined ? 0 : 1,
        p.milkSchemeId ?? null,
        p.choiceSchemeId === undefined ? 0 : 1,
        p.choiceSchemeId ?? null,
        p.volumeSchemeId === undefined ? 0 : 1,
        p.volumeSchemeId ?? null,
        p.visibleAddonGroups === undefined ? 0 : 1,
        serializeVisibleGroups(p.visibleAddonGroups),
        p.isDessert === undefined ? null : (p.isDessert ? 1 : 0),
        p.id
      )
    } else {
      const cupFlag = (p.countsAsCup ?? looksLikeDrink(p.name, p.icon)) ? 1 : 0
      // N3: подарок по умолчанию доступен там, где позиция считается чашкой (явное значение имеет приоритет).
      const freeFlag = p.freeEligible === undefined ? cupFlag : (p.freeEligible ? 1 : 0)
      db.prepare(`
        INSERT INTO products(name,price,icon,available,description,category_id,image_url,sort_order,created_at,updated_at,
          modifier_scheme_id,recipe_text,recipe_cost_rub,recipe_seconds,counts_as_cup,free_eligible,tax,measure,cost_price_kopecks,season_start_at,season_end_at,evotor_extra_json,catalog_source,size_value,size_unit,calories,milk_scheme_id,volume_scheme_id,choice_scheme_id,
          protein_g,fat_g,carbs_g,is_popular,badge,caffeine_mg,is_decaf,media_type,video_url,poster_url,visible_addon_groups,is_dessert)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'SIXTH_CUP',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        p.name, p.price, p.icon, p.available ? 1 : 0,
        p.description ?? null, p.categoryId ?? null, p.imageUrl ?? null,
        p.sortOrder, t, t,
        p.modifierSchemeId ?? null, p.recipeText ?? null, p.recipeCostRub ?? null, p.recipeSeconds ?? null,
        cupFlag, freeFlag, p.tax ?? 'NO_VAT', p.measure ?? 'шт',
        p.costPriceKopecks ?? 0, p.seasonStartAt ?? null, p.seasonEndAt ?? null, p.evotorExtraJson ?? null,
        p.sizeValue ?? null, p.sizeUnit ?? null, p.calories ?? null,
        p.milkSchemeId ?? null,
        p.volumeSchemeId ?? null,
        p.choiceSchemeId ?? null,
        p.proteinG ?? null, p.fatG ?? null, p.carbsG ?? null,
        p.isPopular ? 1 : 0, p.badge ?? null,
        p.caffeineMg ?? null,
        p.isDecaf ? 1 : 0,
        p.mediaType ?? 'image', p.videoUrl ?? null, p.posterUrl ?? null,
        serializeVisibleGroups(p.visibleAddonGroups),
        p.isDessert ? 1 : 0
      )
    }
    const productId = p.id ?? (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id
    // Держим группу товара и складскую группу согласованными с категорией,
    // не перезаписывая явный parent_product_id.
    const groupRef = db.prepare('SELECT parent_product_id AS parentProductId, category_id AS categoryId, stock_item_id AS stockItemId FROM products WHERE id=?').get(productId) as
      | { parentProductId: number | null; categoryId: number | null; stockItemId: number | null }
      | undefined
    const effectiveGroupId = effectiveParentGroupId({ id: productId, parent_product_id: groupRef?.parentProductId ?? null, category_id: groupRef?.categoryId ?? null })
    if (effectiveGroupId != null) {
      if (groupRef?.parentProductId == null) db.prepare('UPDATE products SET parent_product_id=? WHERE id=?').run(effectiveGroupId, productId)
      if (groupRef?.stockItemId != null) {
        db.prepare('UPDATE stock_items SET group_id=COALESCE(group_id, ?), updated_at=? WHERE id=?')
          .run(effectiveGroupId, t, groupRef.stockItemId)
      }
    }
    // Эффективная схема объёмов: undefined в теле = «не трогать» (цены всё равно применяем).
    const volumeSchemeId =
      p.volumeSchemeId !== undefined
        ? p.volumeSchemeId
        : ((db.prepare('SELECT volume_scheme_id AS id FROM products WHERE id=?').get(productId) as { id: number | null } | undefined)?.id ?? null)
    saveProductVolumePrices(db, productId, volumeSchemeId, p.volumePrices)
    // Допы-группы каталога: связи на все размеры карточки.
    if (p.addonCategoryIds !== undefined) {
      setAddonCategoryIds(db, productId, p.addonCategoryIds)
    }
    // Галки групп — это связи: JSON оставляем для старых сборок, но канон — product_addon_groups.
    if (p.visibleAddonGroups !== undefined) {
      const keys = (validateVisibleGroups(db, p.visibleAddonGroups).groups ?? []).filter((k) => k !== 'milk')
      setAddonGroupKeys(db, productId, keys)
    }
    // Комбо: флаг, автосборка и состав. Снятие флага чистит состав — иначе останется «мусор».
    if (p.isCombo !== undefined || p.comboAutoApply !== undefined || p.comboComponents !== undefined) {
      const isCombo = p.isCombo === undefined
        ? Number((db.prepare('SELECT is_combo AS v FROM products WHERE id=?').get(productId) as { v: number }).v) === 1
        : p.isCombo
      db.prepare('UPDATE products SET is_combo=?, combo_auto_apply=COALESCE(?, combo_auto_apply) WHERE id=?').run(
        isCombo ? 1 : 0,
        p.comboAutoApply === undefined ? null : (p.comboAutoApply ? 1 : 0),
        productId,
      )
      if (isCombo && p.comboComponents !== undefined) {
        replaceComponents(db, productId, p.comboComponents)
      } else if (!isCombo) {
        db.prepare('DELETE FROM combo_components WHERE combo_product_id=?').run(productId)
      }
    }
    enqueueProductSync([productId])
    return c.json({ ok: true, id: productId })
  })

  .delete('/products/:id', (c) => {
    const id = Number(c.req.param('id'))
    try {
      ensureAddonSchemeSchema(db)
      const ref = db.prepare(
        `SELECT COUNT(*) AS n FROM modifier_scheme_items WHERE product_id=?`,
      ).get(id) as { n: number }
      let refOptions = { n: 0 }
      try {
        refOptions = db.prepare(
          `SELECT COUNT(*) AS n FROM modifier_scheme_options WHERE product_id=?`,
        ).get(id) as { n: number }
      } catch { /* options table may be missing */ }
      if (ref && Number(ref.n) + Number(refOptions.n) > 0) {
        throw bad('Товар используется в схеме добавок — сначала уберите его из схем', 409)
      }
      const refMod = db.prepare(
        `SELECT COUNT(*) AS n FROM modifiers WHERE linked_product_id=?`,
      ).get(id) as { n: number } | undefined
      if (refMod && Number(refMod.n) > 0) {
        throw bad('Товар привязан к legacy-добавке (linked_product_id) — сначала отвяжите', 409)
      }
    } catch (e) {
      if (e && typeof e === 'object' && 'status' in e) throw e
      /* schema not ready */
    }
    const productRow = db.prepare('SELECT id, name, is_group FROM products WHERE id=?').get(id) as { id: number; name: string; is_group?: number } | undefined
    if (Number(productRow?.is_group ?? 0) === 1) {
      const childProducts = db.prepare('SELECT id, name FROM products WHERE parent_product_id=?').all(id) as Array<{ id: number; name: string }>
      const stockItems = db.prepare('SELECT id, name FROM stock_items WHERE group_id=?').all(id) as Array<{ id: number; name: string }>
      if (childProducts.length || stockItems.length) {
        throw bad(`Группа «${productRow?.name ?? id}» не пуста: сначала переназначьте товары и складские позиции`, 409)
      }
    }
    db.prepare("UPDATE products SET available=0, updated_at=?, catalog_source='SIXTH_CUP' WHERE id=?").run(Date.now(), id)
    enqueueProductSync([id])
    return c.json({ ok: true, disabled: true })
  })

  // —— Размеры/объёмы: одна карточка (product_groups) → N торгуемых SKU ——
  .get('/product-groups', (c) => {
    const groups = db.prepare(`
      SELECT id, name, image_url AS imageUrl, category_id AS categoryId, description,
             modifier_scheme_id AS modifierSchemeId, counts_as_cup AS countsAsCup,
             free_eligible AS freeEligible, sort_order AS sortOrder,
             visible_addon_groups AS visibleAddonGroups
      FROM product_groups ORDER BY sort_order, id
    `).all() as Record<string, unknown>[]
    const rows = db.prepare(`
      SELECT id, group_id AS groupId, variant_label AS variantLabel, variant_label AS label,
             variant_sort AS variantSort,
             name, price, available, size_value AS sizeValue, size_unit AS sizeUnit,
             calories, evotor_uuid AS evotorUuid
      FROM products WHERE group_id IS NOT NULL ORDER BY variant_sort, id
    `).all() as Record<string, unknown>[]
    const byGroup = new Map<number, Record<string, unknown>[]>()
    for (const row of rows) {
      const gid = Number(row.groupId)
      const list = byGroup.get(gid) ?? []
      list.push(row)
      byGroup.set(gid, list)
    }
    return c.json({ groups: groups.map((g) => ({ ...g, variants: byGroup.get(Number(g.id)) ?? [] })) })
  })

  .post('/product-groups', zValidator('json', z.object({
    /** Осознанно убрать фото карточки и размеров (null сам по себе = «не трогать»). */
    clearMedia: z.boolean().optional(),
    id: z.number().int().positive().optional(),
    name: z.string().min(1).max(60),
    categoryId: z.number().int().positive().nullable().optional(),
    imageUrl: z.string().max(500).nullable().optional(),
    description: z.string().max(500).nullable().optional(),
    sortOrder: z.number().int().default(0),
    icon: z.string().max(24).default('Coffee'),
    modifierSchemeId: z.number().int().positive().nullable().optional(),
    /** Схема молока — у каждого размера своё назначение (undefined = не трогать, null = снять). */
    milkSchemeId: z.number().int().positive().nullable().optional(),
    /** Обязательный выбор без цены: как у молока — недостающее поле = не трогать. */
    choiceSchemeId: z.number().int().positive().nullable().optional(),
    /** Схема объёмов — шаблон, общий для карточки. */
    volumeSchemeId: z.number().int().positive().nullable().optional(),
    /**
     * Группы опций карточки: раскладываются на все размеры (как схема молока).
     * undefined — не трогать, null — все группы.
     */
    visibleAddonGroups: z.array(z.string().min(1).max(32)).max(20).nullable().optional(),
    /** Допы из групп каталога: id отмеченных групп, раскладываются на все размеры. */
    addonCategoryIds: z.array(z.number().int().positive()).max(50).optional(),
    volumePrices: z.array(z.object({ itemId: z.number().int().positive(), price: z.number().int().min(0) })).max(20).optional(),
    countsAsCup: z.boolean().optional(),
    freeEligible: z.boolean().optional(),
    tax: z.string().max(32).optional(),
    measure: z.string().max(16).optional(),
    variants: z.array(z.object({
      id: z.number().int().positive().optional(),
      label: z.string().min(1).max(24),
      price: z.number().int().min(0),
      sizeValue: z.number().int().min(1).max(100000).nullable().optional(),
      sizeUnit: z.enum(['g', 'ml']).nullable().optional(),
      calories: z.number().int().min(0).max(10000).nullable().optional(),
      available: z.boolean().optional(),
    }).refine((v) => (v.sizeValue == null) === (v.sizeUnit == null), {
      message: 'Укажите и число, и единицу (г/мл)', path: ['sizeUnit'],
    })).min(1).max(12),
  }).refine((v) => new Set(v.variants.map((x) => x.label.trim().toLowerCase())).size === v.variants.length, {
    message: 'Названия размеров не должны повторяться', path: ['variants'],
  })), (c) => {
    const p = c.req.valid('json')
    // Галки групп: только ключи из справочника addon_groups (+ зарезервированный milk).
    if (p.visibleAddonGroups !== undefined) {
      const check = validateVisibleGroups(db, p.visibleAddonGroups)
      if (check.unknown.length) {
        throw bad(`Неизвестные группы опций: ${check.unknown.join(', ')}. Сначала заведите их в разделе «Группы».`, 400)
      }
      p.visibleAddonGroups = check.groups
    }
    if (p.categoryId != null && !db.prepare('SELECT id FROM categories WHERE id=?').get(p.categoryId)) {
      throw bad('Category not found', 404)
    }
    // Молоко двумя путями: схема на карточке и галка группы с теми же товарами — новый конфликт запрещаем.
    // Опорный SKU — первый существующий размер (у новой карточки его нет: сравниваем с пустым состоянием).
    const anchorSku = p.variants.find((v) => v.id != null)?.id ?? null
    assertNoNewMilkConflict(anchorSku != null ? Number(anchorSku) : null, {
      milkSchemeId: p.milkSchemeId,
      addonCategoryIds: p.addonCategoryIds,
    })
    const t = Date.now()
    let groupId = p.id ?? null
    if (groupId != null) {
      const exists = db.prepare('SELECT id FROM product_groups WHERE id=?').get(groupId)
      if (!exists) throw bad('Group not found', 404)
      db.prepare(`
        UPDATE product_groups SET name=?,
          -- Пусто/null без флага = «не трогать»: правка названия/цен не стирает фото карточки.
          image_url=CASE WHEN ?=1 THEN ? WHEN ?=2 THEN NULL ELSE image_url END,
          category_id=?, description=?,
          modifier_scheme_id=?, counts_as_cup=?, free_eligible=?, sort_order=?, updated_at=?,
          -- undefined = не трогать, null = все группы
          visible_addon_groups=CASE WHEN ?=1 THEN ? ELSE visible_addon_groups END
        WHERE id=?
      `).run(
        p.name,
        p.clearMedia ? 0 : p.imageUrl ? 1 : 0, p.imageUrl || null, p.clearMedia ? 2 : 0,
        p.categoryId ?? null, p.description ?? null,
        p.modifierSchemeId ?? null,
        p.countsAsCup === undefined ? null : (p.countsAsCup ? 1 : 0),
        p.freeEligible === undefined ? null : (p.freeEligible ? 1 : 0),
        p.sortOrder, t,
        p.visibleAddonGroups === undefined ? 0 : 1,
        serializeVisibleGroups(p.visibleAddonGroups),
        groupId,
      )
    } else {
      db.prepare(`
        INSERT INTO product_groups(name, image_url, category_id, description, modifier_scheme_id,
          counts_as_cup, free_eligible, sort_order, created_at, updated_at, visible_addon_groups)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        p.name, p.imageUrl ?? null, p.categoryId ?? null, p.description ?? null,
        p.modifierSchemeId ?? null,
        p.countsAsCup === undefined ? null : (p.countsAsCup ? 1 : 0),
        p.freeEligible === undefined ? null : (p.freeEligible ? 1 : 0),
        p.sortOrder, t, t,
        serializeVisibleGroups(p.visibleAddonGroups),
      )
      groupId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id
    }

    const kept: number[] = []
    const saved: { id: number; label: string; price: number; evotorUuid: string | null }[] = []
    p.variants.forEach((v, i) => {
      const label = v.label.trim()
      // Имя SKU на кассе должно быть однозначным: «Капучино 200 мл».
      const name = `${p.name} ${label}`.slice(0, 60)
      const available = v.available === false ? 0 : 1
      const sizeValue = v.sizeValue ?? null
      const sizeUnit = v.sizeUnit ?? null
      const calories = v.calories ?? null
      const cup = p.countsAsCup === undefined ? null : (p.countsAsCup ? 1 : 0)
      const free = p.freeEligible === undefined ? null : (p.freeEligible ? 1 : 0)
      if (v.id) {
        const exists = db.prepare('SELECT id FROM products WHERE id=?').get(v.id)
        if (!exists) throw bad('Product not found', 404)
        db.prepare(`
          UPDATE products SET name=?, price=?, icon=?, available=?, description=?, category_id=?,
            -- Пусто/null без флага = «не трогать»: сохранение размеров без фото не стирает фото варианта.
            image_url=CASE WHEN ?=1 THEN ? WHEN ?=2 THEN NULL ELSE image_url END,
            sort_order=?, updated_at=?, modifier_scheme_id=?,
            counts_as_cup=COALESCE(?, counts_as_cup), free_eligible=COALESCE(?, free_eligible),
            tax=COALESCE(?, tax), measure=COALESCE(?, measure),
            size_value=?, size_unit=?, calories=?, group_id=?, variant_label=?, variant_sort=?,
            -- undefined = «не трогать», null = «снять»: как в POST /products
            milk_scheme_id=CASE WHEN ?=1 THEN ? ELSE milk_scheme_id END,
            choice_scheme_id=CASE WHEN ?=1 THEN ? ELSE choice_scheme_id END,
            volume_scheme_id=CASE WHEN ?=1 THEN ? ELSE volume_scheme_id END,
            -- Группы опций карточки раскладываем на все размеры (как схему молока).
            visible_addon_groups=CASE WHEN ?=1 THEN ? ELSE visible_addon_groups END,
            catalog_source='SIXTH_CUP'
          WHERE id=?
        `).run(
          name, v.price, p.icon, available, p.description ?? null, p.categoryId ?? null,
          p.clearMedia ? 0 : p.imageUrl ? 1 : 0, p.imageUrl || null, p.clearMedia ? 2 : 0,
          p.sortOrder, t, p.modifierSchemeId ?? null,
          cup, free, p.tax ?? null, p.measure ?? null,
          sizeValue, sizeUnit, calories, groupId, label, i,
          p.milkSchemeId === undefined ? 0 : 1, p.milkSchemeId ?? null,
          p.choiceSchemeId === undefined ? 0 : 1, p.choiceSchemeId ?? null,
          p.volumeSchemeId === undefined ? 0 : 1, p.volumeSchemeId ?? null,
          p.visibleAddonGroups === undefined ? 0 : 1, serializeVisibleGroups(p.visibleAddonGroups),
          v.id,
        )
        saveProductVolumePrices(db, Number(v.id), p.volumeSchemeId ?? null, p.volumePrices)
        if (p.visibleAddonGroups !== undefined) {
          setAddonGroupKeys(db, Number(v.id), (validateVisibleGroups(db, p.visibleAddonGroups).groups ?? []).filter((k) => k !== 'milk'))
        }
        if (p.addonCategoryIds !== undefined) {
          setAddonCategoryIds(db, Number(v.id), p.addonCategoryIds)
        }
        kept.push(v.id)
      } else {
        db.prepare(`
          INSERT INTO products(name,price,icon,available,description,category_id,image_url,sort_order,
            created_at,updated_at,modifier_scheme_id,counts_as_cup,free_eligible,tax,measure,
            size_value,size_unit,calories,group_id,variant_label,variant_sort,catalog_source,
            milk_scheme_id,volume_scheme_id,choice_scheme_id,visible_addon_groups)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'SIXTH_CUP',?,?,?,?)
        `).run(
          name, v.price, p.icon, available, p.description ?? null, p.categoryId ?? null,
          p.imageUrl ?? null, p.sortOrder, t, t, p.modifierSchemeId ?? null,
          cup ?? (looksLikeDrink(name, p.icon) ? 1 : 0), free ?? 0, p.tax ?? 'NO_VAT', p.measure ?? 'шт',
          sizeValue, sizeUnit, calories, groupId, label, i,
          p.milkSchemeId ?? null, p.volumeSchemeId ?? null, p.choiceSchemeId ?? null,
          serializeVisibleGroups(p.visibleAddonGroups),
        )
        const newId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id
        saveProductVolumePrices(db, Number(newId), p.volumeSchemeId ?? null, p.volumePrices)
        kept.push(newId)
      }
    })

    // Размеры, которых больше нет в карточке: снимаем с продажи (историю чеков не рвём).
    const removed = db.prepare('SELECT id FROM products WHERE group_id=?')
      .all(groupId) as { id: number }[]
    const dropped = removed.map((r) => r.id).filter((id) => !kept.includes(id))
    for (const id of dropped) {
      db.prepare("UPDATE products SET available=0, updated_at=?, catalog_source='SIXTH_CUP' WHERE id=?").run(t, id)
    }

    enqueueProductSync([...kept, ...dropped])
    const rows = db.prepare(`
      SELECT id, variant_label AS label, price, evotor_uuid AS evotorUuid
      FROM products WHERE group_id=? AND id IN (${kept.map(() => '?').join(',') || 'NULL'})
      ORDER BY variant_sort, id
    `).all(groupId, ...kept) as { id: number; label: string; price: number; evotorUuid: string | null }[]
    saved.push(...rows)
    return c.json({ ok: true, id: groupId, variants: saved, disabledVariantIds: dropped })
  })

  /** Разъединить размеры обратно в отдельные товары (группа удаляется, SKU остаются). */
  .delete('/product-groups/:id', (c) => {
    const id = Number(c.req.param('id'))
    const ids = (db.prepare('SELECT id FROM products WHERE group_id=?').all(id) as { id: number }[]).map((r) => r.id)
    db.prepare('UPDATE products SET group_id=NULL, variant_label=NULL, variant_sort=0, updated_at=? WHERE group_id=?').run(Date.now(), id)
    db.prepare('DELETE FROM product_groups WHERE id=?').run(id)
    return c.json({ ok: true, detached: ids.length })
  })

  /** Разовая привязка уже существующих добавок к товарам (идемпотентно). */
  .post('/modifiers/backfill-products', (c) => {
    ensureAddonSchemeSchema(db)
    const mods = db.prepare('SELECT id, linked_product_id AS pid FROM modifiers').all() as { id: number; pid: number | null }[]
    const ids: number[] = []
    let created = 0
    db.transaction(() => {
      for (const m of mods) {
        const before = m.pid
        const pid = syncModifierProduct(db, m.id)
        if (pid != null) ids.push(pid)
        if (before == null && pid != null) created++
      }
    })()
    enqueueProductSync(ids)
    return c.json({ ok: true, modifiers: mods.length, linked: created, products: ids.length })
  })

  .get('/modifiers', (c) => {
    ensureAddonSchemeSchema(db)
    const modifiers = db.prepare(`
      SELECT m.id, m.name, m.price, m.group_key AS groupKey, m.available, m.sort_order AS sortOrder,
             m.image_url AS imageUrl, m.linked_product_id AS linkedProductId,
             (SELECT COUNT(*) FROM product_store_links l WHERE l.product_id=m.linked_product_id
                AND l.evotor_uuid IS NOT NULL AND TRIM(l.evotor_uuid)!='') AS linkedStores
      FROM modifiers m ORDER BY m.sort_order, m.id
    `).all()
    return c.json({ modifiers })
  })

  .post('/modifiers', zValidator('json', z.object({
    id: z.number().int().optional(),
    name: z.string().min(1).max(60),
    price: z.number().int().min(0),
    // Любой ключ владельца: `topping`/`other` и прочие синонимы нормализуются в extra.
    groupKey: z.string().min(1).max(32).default('other'),
    available: z.boolean().default(true),
    sortOrder: z.number().int().default(0),
    imageUrl: z.string().max(500).nullable().optional(),
    linkedProductId: z.number().int().positive().nullable().optional(),
  })), (c) => {
    ensureAddonSchemeSchema(db)
    const body = c.req.valid('json')
    const now = Date.now()
    let modifierId = body.id
    if (body.id) {
      if (body.linkedProductId !== undefined) {
        db.prepare(`UPDATE modifiers SET name=?, price=?, group_key=?, available=?, sort_order=?, image_url=COALESCE(?, image_url), updated_at=?, linked_product_id=? WHERE id=?`)
          .run(body.name, body.price, body.groupKey, body.available ? 1 : 0, body.sortOrder, body.imageUrl ?? null, now, body.linkedProductId, body.id)
      } else {
        db.prepare(`UPDATE modifiers SET name=?, price=?, group_key=?, available=?, sort_order=?, image_url=COALESCE(?, image_url), updated_at=? WHERE id=?`)
          .run(body.name, body.price, body.groupKey, body.available ? 1 : 0, body.sortOrder, body.imageUrl ?? null, now, body.id)
      }
    } else {
      const created = db.prepare(`INSERT INTO modifiers(name,price,group_key,available,sort_order,image_url,created_at,updated_at,linked_product_id) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(body.name, body.price, body.groupKey, body.available ? 1 : 0, body.sortOrder, body.imageUrl ?? null, now, now, body.linkedProductId ?? null)
      modifierId = Number(created.lastInsertRowid)
    }
    // Группа добавки — реальные данные: завели добавку с новым ключом — появилась группа.
    ensureAddonGroup(db, body.groupKey)
    let productId: number | null = null
    if (body.linkedProductId === undefined || body.linkedProductId === null) {
      productId = syncModifierProduct(db, Number(modifierId))
    } else {
      productId = body.linkedProductId
    }
    const affectedSchemes = schemeIdsUsingModifier(db, Number(modifierId))
    const affected = affectedSchemes.length
      ? db.prepare(
          `SELECT id FROM products WHERE modifier_scheme_id IN (${affectedSchemes.map(() => '?').join(',')})`,
        ).all(...affectedSchemes) as { id: number }[]
      : []
    enqueueProductSync([...affected.map((x) => x.id), ...(productId != null ? [productId] : [])])
    return c.json({ ok: true, id: modifierId, productId })
  })

  .delete('/modifiers/:id', (c) => {
    const id = Number(c.req.param('id'))
    const affectedSchemes = schemeIdsUsingModifier(db, id)
    const affected = affectedSchemes.length
      ? db.prepare(
          `SELECT id FROM products WHERE modifier_scheme_id IN (${affectedSchemes.map(() => '?').join(',')})`,
        ).all(...affectedSchemes) as { id: number }[]
      : []
    db.prepare('DELETE FROM modifiers WHERE id=?').run(id)
    enqueueProductSync(affected.map((x) => x.id))
    return c.json({ ok: true })
  })

  .get('/modifier-schemes/:id/preview', (c) => {
    ensureAddonSchemeSchema(db)
    const id = Number(c.req.param('id'))
    const scheme = db.prepare('SELECT id, name FROM modifier_schemes WHERE id=?').get(id) as { id: number; name: string } | undefined
    if (!scheme) throw bad('Scheme not found', 404)
    const options = loadSchemeOptions(db, id)
    const items = options.length ? schemeItemsFromOptions(options) : loadSchemeItems(db, id)
    const products = db.prepare(
      'SELECT id, name FROM products WHERE modifier_scheme_id=? ORDER BY sort_order, id',
    ).all(id)
    return c.json({ scheme, items, products })
  })

  /** Канонический словарь групп добавок: админка не держит свой список. */
  // Легаси-контракт: ровно три ключа, которые ждут старые сборки админки.
  .get('/addon-groups', (c) => c.json({
    groups: ADDON_GROUPS.filter((g) => g.key === 'syrup' || g.key === 'sugar' || g.key === 'extra'),
  }))

  // Drinkit: все группы, включая посыпки/пенки/протеиновое молоко/масло.
  .get('/addon-groups/all', (c) => {
    try {
      // Сколько реальных добавок в группе: подпись «Сиропы · 24» строится из данных, не из констант.
      const rows = db.prepare(
        `SELECT g.key, g.label, g.sort_order AS sortOrder, g.active,
                g.selection_mode AS selectionMode, g.icon_key AS iconKey,
                g.zero_label AS zeroLabel,
                g.is_addon AS isAddon, g.min_select AS minSelect, g.max_select AS maxSelect,
                (SELECT COUNT(*) FROM modifiers m WHERE lower(m.group_key)=g.key AND m.available=1) AS goods,
                (SELECT group_concat(m.name, '|||')
                   FROM (SELECT m2.name FROM modifiers m2
                          WHERE lower(m2.group_key)=g.key AND m2.available=1
                          ORDER BY m2.sort_order, m2.id LIMIT 40) m) AS goodsNames
           FROM addon_groups g ORDER BY g.sort_order, g.key`,
      )
        .all()
      // Справочник — единственный источник. Пустая таблица = групп нет (не подставляем константы).
      const groups = (rows as Array<Record<string, unknown>>).map((row) => {
        const { goodsNames, ...rest } = row
        return {
          ...rest,
          // Превью состава для карточки товара: имена позиций, которые сейчас попадут в секцию.
          goodsList: String(goodsNames ?? '').split('|||').filter(Boolean),
        }
      })
      return c.json({ groups })
    } catch {
      /* миграция ещё не применена — отдаём константы */
      return c.json({ groups: ADDON_GROUPS })
    }
  })

  .patch('/addon-groups/:key', zValidator('json', z.object({
    label: z.string().min(1).max(60).optional(),
    sortOrder: z.number().int().optional(),
    active: z.boolean().optional(),
    selectionMode: z.enum(['single', 'multiple']).optional(),
    iconKey: z.enum(['Coffee', 'CupSoda', 'Milk', 'Leaf', 'Croissant', 'Sparkles']).optional(),
    /** Подпись zero-option группы («Без сиропа»). Пусто — zero-option не создаётся. */
    zeroLabel: z.string().max(60).nullable().optional(),
    /** Группа участвует в схемах добавок (иначе — просто справочник). */
    isAddon: z.boolean().optional(),
    /** 1 = «обязательно выбрать» (нельзя без добавки из группы). */
    minSelect: z.number().int().min(0).max(99).optional(),
    /** Максимум разных добавок из группы. */
    maxSelect: z.number().int().min(1).max(99).optional(),
  })), (c) => {
    const key = c.req.param('key')
    const cur = db.prepare(
      `SELECT key, label, sort_order AS sortOrder, active,
              selection_mode AS selectionMode, icon_key AS iconKey, zero_label AS zeroLabel,
              is_addon AS isAddon, min_select AS minSelect, max_select AS maxSelect
         FROM addon_groups WHERE key=?`,
    ).get(key) as {
      key: string
      label: string
      sortOrder: number
      active: number
      selectionMode: 'single' | 'multiple'
      iconKey: string
      zeroLabel: string | null
      isAddon: number
      minSelect: number
      maxSelect: number
    } | undefined
    if (!cur) throw bad('Addon group not found', 404)
    const p = c.req.valid('json')
    db.prepare(
      `UPDATE addon_groups
          SET label=?, sort_order=?, active=?, selection_mode=?, icon_key=?, zero_label=?,
              is_addon=?, min_select=?, max_select=?
        WHERE key=?`,
    ).run(
      p.label ?? cur.label,
      p.sortOrder ?? cur.sortOrder,
      p.active !== undefined ? (p.active ? 1 : 0) : cur.active,
      p.selectionMode ?? cur.selectionMode,
      p.iconKey ?? cur.iconKey,
      p.zeroLabel !== undefined ? (p.zeroLabel || null) : cur.zeroLabel ?? null,
      p.isAddon !== undefined ? (p.isAddon ? 1 : 0) : cur.isAddon,
      p.minSelect ?? cur.minSelect,
      p.maxSelect ?? cur.maxSelect,
      key,
    )
    return c.json({ ok: true })
  })

  /**
   * Создать группу добавок. Ключ — слаг из названия (или явно заданный);
   * список групп больше не зашит в код, владелец заводит свои рубрики сам.
   */
  .post('/addon-groups', zValidator('json', z.object({
    key: z.string().min(1).max(32).optional(),
    label: z.string().min(1).max(60),
    sortOrder: z.number().int().optional(),
    selectionMode: z.enum(['single', 'multiple']).optional(),
    iconKey: z.enum(['Coffee', 'CupSoda', 'Milk', 'Leaf', 'Croissant', 'Sparkles']).optional(),
    zeroLabel: z.string().max(60).nullable().optional(),
    isAddon: z.boolean().optional(),
    minSelect: z.number().int().min(0).max(99).optional(),
    maxSelect: z.number().int().min(1).max(99).optional(),
  })), (c) => {
    const p = c.req.valid('json')
    const label = p.label.trim()
    const requested = p.key ? resolveGroupSlug(p.key) : null
    if (p.key && !requested) throw bad('Ключ группы: только латиница, цифры и подчёркивание', 400)
    let key = requested ?? slugifyGroupLabel(label)
    if (!key) key = `group_${Date.now().toString(36)}`
    const exists = db.prepare('SELECT 1 FROM addon_groups WHERE key=?').get(key)
    if (exists) throw bad(`Группа с ключом «${key}» уже есть — выберите другое название`, 409)
    const next = (db.prepare('SELECT COALESCE(MAX(sort_order),0)+10 AS n FROM addon_groups').get() as { n: number }).n
    db.prepare(
      `INSERT INTO addon_groups(key,label,sort_order,active,selection_mode,icon_key,zero_label,
                                is_addon,min_select,max_select)
       VALUES(?,?,?,1,?,?,?,?,?,?)`,
    ).run(
      key, label, p.sortOrder ?? Number(next), p.selectionMode ?? 'multiple', p.iconKey ?? 'Coffee',
      p.zeroLabel || null, p.isAddon === false ? 0 : 1, p.minSelect ?? 0, p.maxSelect ?? 2,
    )
    return c.json({ key }, 201)
  })

  /** Удалить группу. Непустую (есть добавки или галки) не удаляем — сначала перенос/снятие. */
  .delete('/addon-groups/:key', (c) => {
    const key = c.req.param('key')
    const cur = db.prepare('SELECT key, label FROM addon_groups WHERE key=?').get(key) as
      | { key: string; label: string }
      | undefined
    if (!cur) throw bad('Addon group not found', 404)
    const options = (db.prepare('SELECT COUNT(*) AS n FROM modifier_scheme_options WHERE group_key=?').get(key) as { n: number }).n
    const modifiers = (db.prepare('SELECT COUNT(*) AS n FROM modifiers WHERE group_key=?').get(key) as { n: number }).n
    let usedInCards = 0
    for (const row of db
      .prepare('SELECT visible_addon_groups AS raw FROM products WHERE visible_addon_groups IS NOT NULL')
      .all() as { raw: string }[]) {
      try {
        const list = JSON.parse(row.raw) as unknown
        if (Array.isArray(list) && list.map(String).includes(key)) usedInCards++
      } catch { /* битый JSON не мешает удалению */ }
    }
    if (Number(options) + Number(modifiers) > 0 || usedInCards > 0) {
      throw bad(
        `Группа «${cur.label}» не пуста: в ней добавок ${Number(options) + Number(modifiers)}, ` +
          `отмечена в карточках ${usedInCards}. Сначала перенесите добавки в другую группу и снимите галки`,
        409,
      )
    }
    db.prepare('DELETE FROM addon_groups WHERE key=?').run(key)
    return c.json({ ok: true })
  })

  /**
   * Добавки «из карточки товара»: набор опций и группы для одного товара.
   * Общая схема клонируется (copy-on-write) — правка одного товара не меняет соседей.
   */
  .post('/products/:id/addons', zValidator('json', z.object({
    name: z.string().min(1).max(80).optional(),
    options: z.array(z.object({
      kind: z.enum(['product', 'zero', 'modifier']),
      productId: z.number().int().positive().nullable().optional(),
      modifierId: z.number().int().positive().nullable().optional(),
      name: z.string().max(120).nullable().optional(),
      groupKey: z.string().min(1).max(32),
      isDefault: z.boolean().optional(),
      required: z.boolean().optional(),
      maxCount: z.number().int().min(1).optional(),
      priceOverride: z.number().int().nullable().optional(),
      sortOrder: z.number().int().optional(),
    })).max(80),
  })), (c) => {
    ensureAddonSchemeSchema(db)
    const productId = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const known = knownAddonGroupKeys(db)
    for (const o of p.options) {
      const key = normalizeAddonGroupKey(o.groupKey)
      if (known && !known.has(key)) throw bad(`Неизвестная группа добавки: ${o.groupKey}`, 400)
    }
    const name = (db.prepare('SELECT name FROM products WHERE id=?').get(productId) as { name: string } | undefined)?.name
    if (!name) throw bad('Товар не найден', 404)
    let result: { schemeId: number; cloned: boolean } | null = null
    db.transaction(() => {
      result = privateAddonSchemeFor(db, productId, `${name} — добавки`)
      replaceSchemeOptions(db, result.schemeId, p.options)
    })()
    return c.json({ ok: true, schemeId: result!.schemeId, cloned: result!.cloned })
  })

  /** Отмеченные группы товара — для восстановления галок в карточке. */
  .get('/products/:id/addon-groups', (c) => {
    const productId = Number(c.req.param('id'))
    const product = db.prepare('SELECT id, visible_addon_groups AS raw FROM products WHERE id=?').get(productId) as
      | { id: number; raw: string | null }
      | undefined
    if (!product) throw bad('Товар не найден', 404)
    const linked = addonGroupKeysForProduct(db, productId)
    // Легаси-карточки без связей: галки берём из JSON, чтобы владелец видел прежнюю настройку.
    const legacy: string[] = []
    try {
      const parsed = product.raw ? (JSON.parse(product.raw) as unknown) : []
      if (Array.isArray(parsed)) for (const k of parsed) if (String(k) !== 'milk') legacy.push(String(k))
    } catch { /* битый JSON — считаем, что галок нет */ }
    return c.json({ groups: linked.length ? linked : legacy })
  })

  /**
   * Допы из «настоящих» групп каталога: список групп для карточки.
   * Своя группа товара не предлагается — товар не может быть допом сам себе.
   */
  .get('/products/:id/addon-categories', (c) => {
    const productId = Number(c.req.param('id'))
    const product = db.prepare('SELECT id, category_id AS categoryId, milk_scheme_id AS milkSchemeId FROM products WHERE id=?').get(productId) as
      | { id: number; categoryId: number | null; milkSchemeId: number | null }
      | undefined
    if (!product) throw bad('Товар не найден', 404)
    // Категории, в которых лежат товары молочной схемы: их нельзя отмечать как допы.
    const milkCats = milkSchemeCategoryIds(db, product.milkSchemeId != null ? Number(product.milkSchemeId) : null)
    // Все молочные группы (по любым активным схемам): для подсказки «входит / за доплату».
    const milkGroupsAll = milkCategoryIds(db)
    const categories = (db.prepare('SELECT id, name, sort_order AS sortOrder FROM categories ORDER BY sort_order, id').all() as
      { id: number; name: string; sortOrder: number }[])
      .filter((cat) => Number(cat.id) !== Number(product.categoryId ?? -1))
      .map((cat) => ({
        id: Number(cat.id),
        name: String(cat.name),
        sortOrder: Number(cat.sortOrder) || 0,
        count: categoryGoodsCount(db, Number(cat.id)),
        goodsList: categoryGoodsList(db, Number(cat.id)),
        // Для выбора дефолтной опции: id + имя + цена (цена 0 = без доплаты).
        goods: categoryGoodsDetailed(db, Number(cat.id)),
        /** В группе лежат товары молочной схемы — отмечать её как допы нельзя. */
        milkConflict: milkCats.has(Number(cat.id)),
        /** Молочная группа: для неё показываем предложение по техкарте «входит / за доплату». */
        isMilkGroup: milkGroupsAll.has(Number(cat.id)),
      }))
    return c.json({
      ownCategoryId: product.categoryId != null ? Number(product.categoryId) : null,
      selected: addonCategoryIdsForProduct(db, productId),
      /** Дефолты по группам: `categoryId → productId` (только отмеченные группы). */
      defaults: Object.fromEntries(addonCategoryDefaultsForProduct(db, productId)),
      /** Зафиксированное решение «входит / за доплату»: `categoryId → included | extra`. */
      basePricing: Object.fromEntries(addonCategoryBasePricing(db, productId)),
      /** Включён ли групповой путь молока на сервере (флаг MILK_GROUP_PATH). */
      groupPathEnabled: milkGroupPathEnabled(),
      /** Текущее двойное молоко (исторические галки): показываем, но не блокируем сохранение. */
      milkConflicts: categoryNames(
        db,
        conflictingMilkCategories(
          db,
          product.milkSchemeId != null ? Number(product.milkSchemeId) : null,
          addonCategoryIdsForProduct(db, productId),
        ),
      ),
      categories,
    })
  })

  /**
   * Сохранить галки доп-групп карточки. Группа — `categories`, состав — её товары.
   * Связи пишутся на все размеры карточки; своя группа товара запрещена.
   */
  .post('/products/:id/addon-categories', zValidator('json', z.object({
    categories: z.array(z.number().int().positive()).max(50),
    /** Дефолтная опция группы: товар обязан лежать в этой же группе. */
    defaults: z.array(z.object({
      categoryId: z.number().int().positive(),
      productId: z.number().int().positive().nullable(),
    })).max(50).optional(),
    /** Решение по молочной группе: `included` — база бесплатна, `extra` — всё платное. */
    basePricing: z.array(z.object({
      categoryId: z.number().int().positive(),
      basePricing: z.enum(['included', 'extra']).nullable(),
    })).max(50).optional(),
  })), (c) => {
    const productId = Number(c.req.param('id'))
    const body = c.req.valid('json')
    const product = db.prepare('SELECT id, category_id AS categoryId FROM products WHERE id=?').get(productId) as
      | { id: number; categoryId: number | null }
      | undefined
    if (!product) throw bad('Товар не найден', 404)
    const own = product.categoryId != null ? Number(product.categoryId) : null
    const categories: number[] = []
    for (const raw of body.categories) {
      const id = Number(raw)
      if (own != null && id === own) {
        throw bad('Группа, в которой лежит товар, не может быть его допом', 400)
      }
      const exists = db.prepare('SELECT 1 FROM categories WHERE id=?').get(id)
      if (!exists) throw bad(`Группа ${id} не найдена`, 400)
      if (!categories.includes(id)) categories.push(id)
    }
    const defaults = new Map<number, number | null>()
    for (const d of body.defaults ?? []) {
      if (!categories.includes(d.categoryId)) continue
      if (d.productId == null) {
        defaults.set(d.categoryId, null)
        continue
      }
      const good = db.prepare('SELECT category_id AS categoryId FROM products WHERE id=?').get(d.productId) as
        | { categoryId: number | null }
        | undefined
      if (!good) throw bad(`Товар ${d.productId} не найден`, 400)
      if (Number(good.categoryId) !== d.categoryId) {
        throw bad('Дефолтная опция должна быть товаром этой же группы', 400)
      }
      defaults.set(d.categoryId, d.productId)
    }
    const pricing = new Map<number, 'included' | 'extra' | null>()
    for (const p of body.basePricing ?? []) {
      if (!categories.includes(p.categoryId)) continue
      pricing.set(p.categoryId, p.basePricing ?? null)
    }
    assertNoNewMilkConflict(productId, { addonCategoryIds: categories, basePricing: pricing })
    const saved = setAddonCategoryIds(db, productId, categories, defaults, pricing)
    const counts = Object.fromEntries(saved.map((id) => [id, categoryGoodsCount(db, id)]))
    const warnings = saved
      .filter((id) => Number(counts[id]) === 0)
      .map((id) => {
        const name = (db.prepare('SELECT name FROM categories WHERE id=?').get(id) as { name: string } | undefined)?.name ?? String(id)
        return `В группе «${name}» нет товаров в продаже — секция будет пустой`
      })
    const currentMilkSchemeId = (db.prepare('SELECT milk_scheme_id AS id FROM products WHERE id=?').get(productId) as
      | { id: number | null }
      | undefined)?.id ?? null
    const milkConflicts = categoryNames(
      db,
      conflictingMilkCategories(db, currentMilkSchemeId != null ? Number(currentMilkSchemeId) : null, saved),
    )
    for (const name of milkConflicts) {
      warnings.push(`Группа «${name}» дублирует молоко из схемы — снимите её из допов`)
    }
    return c.json({ ok: true, categories: saved, counts, warnings })
  })

  /**
   * Галки групп «в карточке»: состав схемы собирается из самих групп.
   * «Сиропы» → все сиропы справочника + zero-option («Без сиропа»), если он задан у группы.
   */
  .post('/products/:id/option-groups', zValidator('json', z.object({
    groups: z.array(z.string().min(1).max(32)).max(20),
    name: z.string().min(1).max(80).optional(),
  })), (c) => {
    ensureAddonSchemeSchema(db)
    const productId = Number(c.req.param('id'))
    const body = c.req.valid('json')
    const product = db.prepare('SELECT id, name FROM products WHERE id=?').get(productId) as
      | { id: number; name: string }
      | undefined
    if (!product) throw bad('Товар не найден', 404)
    const known = knownAddonGroupKeys(db)
    const groups: string[] = []
    for (const raw of body.groups) {
      if (String(raw).trim().toLowerCase() === 'milk') {
        throw bad('Молоко настраивается схемой молока, а не группой добавок', 400)
      }
      const key = normalizeAddonGroupKey(raw)
      if (known && !known.has(key)) throw bad(`Неизвестная группа добавки: ${raw}`, 400)
      const meta = db.prepare('SELECT is_addon AS isAddon FROM addon_groups WHERE key=?').get(key) as
        | { isAddon: number }
        | undefined
      if (meta && Number(meta.isAddon) === 0) throw bad(`Группа «${raw}» не используется как добавка`, 400)
      if (!groups.includes(key)) groups.push(key)
    }
    // Группа не копируется в товар: храним только связи, состав читается из группы при запросе.
    let optionsCount = 0
    const saved = db.transaction(() => {
      const keys = setAddonGroupKeys(db, productId, groups)
      optionsCount = optionsFromGroups(db, keys).length
      // JSON — для старых сборок кассы/админки: тот же список групп.
      db.prepare('UPDATE products SET visible_addon_groups=?, updated_at=? WHERE id=?')
        .run(JSON.stringify(keys), Date.now(), productId)
      return keys
    })()
    const goods = Object.fromEntries(saved.map((g) => [g, groupGoodsCount(db, g)]))
    // Не оставляем владельца с «пустой» секцией без объяснения.
    const warnings = saved
      .filter((g) => goods[g] === 0)
      .map((g) => `В группе «${g}» нет доступных добавок — секция будет пустой`)
    return c.json({ ok: true, cloned: false, groups: saved, options: optionsCount, goods, warnings })
  })

  /** Молоко «из карточки товара»: варианты схемы, тоже с клонированием общей схемы. */
  .post('/products/:id/milk', zValidator('json', z.object({
    name: z.string().min(1).max(80).optional(),
    /** Обязателен ли выбор молока в карточке. */
    required: z.boolean().optional(),
    variants: z.array(z.object({
      productId: z.number().int().positive().nullable().optional(),
      label: z.string().min(1).max(60),
      isDefault: z.boolean().optional(),
      isFree: z.boolean().optional(),
      sendToReceipt: z.boolean().optional(),
      sortOrder: z.number().int().optional(),
      active: z.boolean().optional(),
    })).max(30),
  })), (c) => {
    const productId = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const name = (db.prepare('SELECT name FROM products WHERE id=?').get(productId) as { name: string } | undefined)?.name
    if (!name) throw bad('Товар не найден', 404)
    let result: { schemeId: number; cloned: boolean } | null = null
    db.transaction(() => {
      result = privateMilkSchemeFor(db, productId, `${name} — молоко`)
      saveMilkSchemeInline({
        id: result.schemeId,
        name: p.name ?? `${name} — молоко`,
        active: true,
        required: p.required,
        variants: p.variants.map((v, i) => ({
          productId: v.productId ?? null,
          label: v.label,
          isDefault: !!v.isDefault,
          isFree: !!v.isFree,
          sendToReceipt: !!v.sendToReceipt,
          sortOrder: v.sortOrder ?? i,
          active: v.active !== false,
        })),
      }, db)
    })()
    const scheme = getMilkScheme(result!.schemeId, db)
    return c.json({ ok: true, schemeId: result!.schemeId, cloned: result!.cloned, variants: milkVariantsOf(db, result!.schemeId) ?? scheme?.variants ?? [] })
  })

  .get('/modifier-schemes', (c) => {
    ensureAddonSchemeSchema(db)
    const schemes = db.prepare('SELECT id, name FROM modifier_schemes ORDER BY id').all() as { id: number; name: string }[]
    // Схема без позиций на кассе покажет пустую группу добавок — это видно снаружи,
    // поэтому отдаём счётчики (аудит 14.11.2026: две схемы с 0 позиций на 13 и 25 товарах).
    const productCountBy = new Map<number, number>(
      (db.prepare(
        `SELECT modifier_scheme_id AS id, COUNT(*) AS n FROM products
          WHERE modifier_scheme_id IS NOT NULL GROUP BY modifier_scheme_id`,
      ).all() as { id: number; n: number }[]).map((r) => [r.id, r.n]),
    )
    return c.json({
      schemes: schemes.map((s) => {
        const options = loadSchemeOptions(db, s.id)
        // items — совместимость старой админки; при наличии options это проекция канона, а не вторая запись.
        const items = options.length ? schemeItemsFromOptions(options) : loadSchemeItems(db, s.id)
        return {
          ...s,
          /** Позиций в схеме: 0 — на кассе группа будет пустой. */
          itemsCount: items.length,
          /** Сколько товаров уже ссылаются на схему. */
          productCount: productCountBy.get(s.id) ?? 0,
          items: items.map((i) => ({
            id: i.id,
            schemeId: i.schemeId,
            modifierId: i.modifierId,
            productId: i.productId,
            groupKey: i.groupKey,
            required: !!i.required,
            maxCount: i.maxCount,
            isDefault: i.isDefault === 1,
            zeroOption: i.zeroOption === 1,
            priceOverride: i.priceOverride,
            nameOverride: i.nameOverride,
            sortOrder: i.sortOrder,
          })),
          options,
        }
      }),
    })
  })

  .post('/modifier-schemes', zValidator('json', z.object({
    id: z.number().int().optional(),
    name: z.string().min(1),
    modifierIds: z.array(z.number().int()).default([]),
    copyFromSchemeId: z.number().int().optional(),
    options: z.array(z.object({
      kind: z.enum(['product','zero','modifier']),
      productId: z.number().int().positive().nullable().optional(),
      modifierId: z.number().int().positive().nullable().optional(),
      name: z.string().nullable().optional(),
      groupKey: addonGroupKeySchema,
      isDefault: z.boolean().optional(),
      required: z.boolean().optional(),
      maxCount: z.number().int().optional(),
      priceOverride: z.number().int().nullable().optional(),
      sortOrder: z.number().int().optional(),
    })).optional(),
    items: z.array(z.object({
      modifierId: z.number().int().nullable().optional(),
      productId: z.number().int().nullable().optional(),
      groupKey: addonGroupKeySchema,
      required: z.boolean().optional(),
      maxCount: z.number().int().optional(),
      isDefault: z.boolean().optional(),
      zeroOption: z.boolean().optional(),
      priceOverride: z.number().int().nullable().optional(),
      nameOverride: z.string().nullable().optional(),
      sortOrder: z.number().int().optional(),
    })).optional(),
  })), (c) => {
    assertLegacySchemeWritable()
    ensureAddonSchemeSchema(db)
    const body = c.req.valid('json')
    const now = Date.now()
    if (body.id && !db.prepare('SELECT id FROM modifier_schemes WHERE id=?').get(body.id)) throw bad('Scheme not found', 404)
    let schemeId = body.id
    db.transaction(() => {
      if (schemeId) {
        db.prepare('UPDATE modifier_schemes SET name=?, updated_at=? WHERE id=?').run(body.name, now, schemeId)
      } else {
        const r = db.prepare('INSERT INTO modifier_schemes(name,created_at,updated_at) VALUES(?,?,?)').run(body.name, now, now)
        schemeId = Number(r.lastInsertRowid)
      }
      const hasOptions = !!body.options?.length
      const hasItems = !!body.items?.length
      if (hasOptions) {
        replaceSchemeOptions(db, schemeId!, body.options!)
        // Канон один: легаси-копию не ведём (таблица остаётся для старых схем).
        db.prepare('DELETE FROM modifier_scheme_items WHERE scheme_id=?').run(schemeId)
      } else if (hasItems) {
        // Старая админка присылает items — конвертируем в options, в items не пишем (R1).
        replaceSchemeOptions(db, schemeId!, itemsPayloadToOptions(body.items!))
        db.prepare('DELETE FROM modifier_scheme_items WHERE scheme_id=?').run(schemeId)
      } else if (body.copyFromSchemeId) {
        const sourceOptions = loadSchemeOptions(db, body.copyFromSchemeId)
        const source = sourceOptions.length
          ? sourceOptions
          : itemsPayloadToOptions(loadSchemeItems(db, body.copyFromSchemeId))
        replaceSchemeOptions(db, schemeId!, source)
        db.prepare('DELETE FROM modifier_scheme_items WHERE scheme_id=?').run(schemeId)
      } else {
        // Studio: только modifierIds. Позиции (zero/product) сохраняем, items конвертируем в канон.
        convertLegacyItemsToOptions(db, schemeId!)
        const ids = body.modifierIds ?? []
        if (ids.length === 0) {
          db.prepare(`DELETE FROM modifier_scheme_options WHERE scheme_id=? AND kind='modifier'`).run(schemeId)
        } else {
          db.prepare(`DELETE FROM modifier_scheme_options WHERE scheme_id=? AND kind='modifier'
                        AND modifier_id NOT IN (${ids.map(() => '?').join(',')})`).run(schemeId, ...ids)
          let sort = (db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM modifier_scheme_options WHERE scheme_id=?')
            .get(schemeId) as { n: number }).n
          for (const mid of ids) {
            if (db.prepare(`SELECT 1 FROM modifier_scheme_options WHERE scheme_id=? AND kind='modifier' AND modifier_id=?`).get(schemeId, mid)) continue
            const m = db.prepare('SELECT group_key AS g FROM modifiers WHERE id=?').get(mid) as { g: string } | undefined
            const gk = normalizeAddonGroupKey(m?.g)
            db.prepare(`INSERT INTO modifier_scheme_options(scheme_id,kind,modifier_id,group_key,max_count,sort_order) VALUES(?,?,?,?,?,?)`)
              .run(schemeId, 'modifier', mid, gk, defaultAddonMaxCount(gk), sort++)
          }
        }
      }
    })()
    const affected = db.prepare('SELECT id FROM products WHERE modifier_scheme_id=?').all(schemeId) as { id: number }[]
    try {
      const groups = db.prepare('SELECT id FROM product_groups WHERE modifier_scheme_id=?').all(schemeId) as { id: number }[]
      const byGroup = db.prepare('SELECT id FROM products WHERE group_id=?')
      for (const g of groups) {
        for (const row of byGroup.all(g.id) as { id: number }[]) affected.push(row)
      }
    } catch { /* optional */ }
    enqueueProductSync(affected.map((x) => x.id))
    return c.json({ ok: true, id: schemeId })
  })

  .delete('/modifier-schemes/:id', (c) => {
    assertLegacySchemeWritable()
    const id = Number(c.req.param('id'))
    const affected = db.prepare('SELECT id FROM products WHERE modifier_scheme_id=?').all(id) as { id: number }[]
    db.transaction(() => {
      db.prepare('UPDATE products SET modifier_scheme_id=NULL, updated_at=? WHERE modifier_scheme_id=?').run(Date.now(), id)
      // Группа размеров тоже ссылается на схему: без этого остаётся висячий id и касса получает toppings=[].
      try {
        const groups = db.prepare('SELECT id FROM product_groups WHERE modifier_scheme_id=?').all(id) as { id: number }[]
        for (const g of groups) {
          for (const row of db.prepare('SELECT id FROM products WHERE group_id=?').all(g.id) as { id: number }[]) affected.push(row)
        }
        db.prepare('UPDATE product_groups SET modifier_scheme_id=NULL, updated_at=? WHERE modifier_scheme_id=?').run(Date.now(), id)
      } catch { /* product_groups may be missing on very old DBs */ }
      try { db.prepare('DELETE FROM modifier_scheme_options WHERE scheme_id=?').run(id) } catch {}
      db.prepare('DELETE FROM modifier_scheme_items WHERE scheme_id=?').run(id)
      db.prepare('DELETE FROM modifier_schemes WHERE id=?').run(id)
    })()
    enqueueProductSync(affected.map((x) => x.id))
    return c.json({ ok: true })
  })


  // —— Catalog quality ——
  // —— Готовность кассы: что касса не сможет продать и почему ——
  .get('/catalog/readiness', (c) => {
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 80) || null
    return c.json({ ok: true, ...catalogReadiness(db, storeUuid) })
  })

  .get('/catalog/product/:id/card', (c) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректный id товара', 400)
    const storeUuid = (c.req.query('storeUuid') || '').slice(0, 80) || null
    const card = cardReadiness(db, id, storeUuid)
    if (!card) throw bad('Товар не найден или не продаётся', 404)
    return c.json(card)
  })

  .get('/catalog/quality', (c) => {
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM products WHERE available=1`).get() as { n: number }).n
    const noPhoto = (db.prepare(`SELECT COUNT(*) AS n FROM products WHERE available=1 AND (image_url IS NULL OR TRIM(image_url)='')`).get() as { n: number }).n
    const noCategory = (db.prepare(`SELECT COUNT(*) AS n FROM products WHERE available=1 AND category_id IS NULL`).get() as { n: number }).n
    let noLink = 0
    try {
      noLink = (db.prepare(`
        SELECT COUNT(*) AS n FROM products p
        WHERE p.available=1 AND NOT EXISTS (
          SELECT 1 FROM product_store_links l WHERE l.product_id=p.id AND l.evotor_uuid IS NOT NULL AND TRIM(l.evotor_uuid)!=''
        )
      `).get() as { n: number }).n
    } catch {
      noLink = -1
    }
    const noScheme = (db.prepare(`
      SELECT COUNT(*) AS n FROM products WHERE available=1 AND counts_as_cup=1 AND modifier_scheme_id IS NULL
    `).get() as { n: number }).n
    return c.json({ total, noPhoto, noCategory, noLink, noScheme })
  })

  // —— Per-store availability ——
  .get('/products/:id/availability', (c) => {
    const id = Number(c.req.param('id'))
    const rows = db.prepare(
      `SELECT store_uuid AS storeUuid, available, updated_at AS updatedAt, updated_by AS updatedBy
       FROM product_store_availability WHERE product_id=?`,
    ).all(id)
    return c.json({ productId: id, rows })
  })

  .put('/products/:id/availability', zValidator('json', z.object({
    storeUuid: z.string().min(1).max(80),
    available: z.boolean(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const now = Date.now()
    db.prepare(`
      INSERT INTO product_store_availability(product_id, store_uuid, available, updated_at, updated_by)
      VALUES(?,?,?,?,?)
      ON CONFLICT(product_id, store_uuid) DO UPDATE SET
        available=excluded.available, updated_at=excluded.updated_at, updated_by=excluded.updated_by
    `).run(id, p.storeUuid, p.available ? 1 : 0, now, 'admin')
    return c.json({ ok: true })
  })

  // —— Предзаказы гостя: настройки точки, очередь, статусы, баны ——
  // Страховка на время, пока касса не умеет двигать статусы: те же переходы, что у APK.
  .get('/preorder/settings', (c) => {
    const raw = Number(c.req.query('storeId'))
    const storeId = Number.isFinite(raw) && raw > 0 ? raw : null
    return c.json({
      storeId,
      own: storeId != null ? hasStorePreorderSettings(storeId) : true,
      ...getPreorderSettings(storeId),
    })
  })

  .patch(
    '/preorder/settings',
    zValidator('json', z.object({
      storeId: z.number().int().positive().nullable().optional(),
      prepMinutes: z.number().int().min(1).max(120).optional(),
      noShowBanHours: z.number().int().min(0).max(720).optional(),
      pickupGraceMinutes: z.number().int().min(0).max(720).optional(),
      autoReady: z.boolean().optional(),
    })),
    (c) => {
      const body = c.req.valid('json')
      const { storeId, ...patch } = body
      const saved = setPreorderSettings(storeId ?? null, patch)
      c.set('audit', {
        entity: 'preorder-settings',
        entityId: String(storeId ?? 'global'),
        summary: `Настройки предзаказа: ${saved.prepMinutes} мин, бан ${saved.noShowBanHours} ч`,
        after: saved,
      })
      return c.json({ ok: true, storeId: storeId ?? null, ...saved })
    },
  )

  .get('/preorder/orders', (c) => {
    ensurePreorderTables(db as never)
    const storeId = Number(c.req.query('storeId'))
    const scope = c.req.query('scope') || 'active'
    const where = scope === 'all' ? '1=1' : `status IN ('draft','accepted','cooking','ready','paid')`
    const rows = db.prepare(
      `SELECT id, short_code AS shortCode, store_id AS storeId, status, estimate_total AS estimateTotal,
              card_id AS cardId, guest_user_id AS guestUserId, created_at AS createdAt,
              eta_ready_at AS etaReadyAt, ready_at AS readyAt, paid_at AS paidAt, picked_up_at AS pickedUpAt
         FROM preorders WHERE ${where} ${Number.isFinite(storeId) && storeId > 0 ? 'AND store_id = ?' : ''}
         ORDER BY created_at DESC LIMIT 200`,
    ).all(...(Number.isFinite(storeId) && storeId > 0 ? [storeId] : [])) as Record<string, unknown>[]
    const items = db.prepare(
      `SELECT order_id AS orderId, name, quantity, config_text AS configText, unit_price_estimate AS unitPrice
         FROM preorder_items ORDER BY position`,
    ).all() as { orderId: string; name: string; quantity: number; configText: string; unitPrice: number }[]
    const byOrder = new Map<string, typeof items>()
    for (const it of items) {
      const list = byOrder.get(it.orderId) ?? []
      list.push(it)
      byOrder.set(it.orderId, list)
    }
    const now = Math.floor(Date.now() / 1000)
    return c.json({
      ok: true,
      now,
      orders: rows.map((r) => {
        // Авто-переходы применяются на чтении списка, чтобы админка видела те же статусы, что гость.
        const loaded = getOrder(db as never, String(r.id))
        return {
          id: String(r.id),
          shortCode: String(r.shortCode),
          storeId: Number(r.storeId),
          status: loaded?.status ?? String(r.status),
          etaReadyAt: r.etaReadyAt ? Number(r.etaReadyAt) : null,
          etaMinutes: loaded?.etaMinutes ?? null,
          paidAt: r.paidAt ? Number(r.paidAt) : null,
          pickedUpAt: r.pickedUpAt ? Number(r.pickedUpAt) : null,
          estimateTotal: Number(r.estimateTotal),
          // Бонус заказа: кассир видит, что позиция идёт подарком/ваучером, а не за деньги.
          benefit: loaded?.benefit ?? null,
          quoteTotal: loaded?.quoteTotal ?? null,
          cardId: r.cardId ? String(r.cardId) : null,
          guestUserId: r.guestUserId ? Number(r.guestUserId) : null,
          createdAt: Number(r.createdAt),
          minutesAgo: Math.max(0, Math.floor((now - Number(r.createdAt)) / 60)),
          items: byOrder.get(String(r.id)) ?? [],
        }
      }),
    })
  })

  .post(
    '/preorder/orders/:id/status',
    zValidator('json', z.object({ status: z.enum(['accepted', 'cooking', 'ready']) })),
    (c) => {
      const id = c.req.param('id')
      try {
        const order = transitionStatus(db as never, id, c.req.valid('json').status)
        c.set('audit', {
          entity: 'preorder',
          entityId: id,
          summary: `Заказ ${order.shortCode}: статус ${order.status}`,
        })
        return c.json({ ok: true, order })
      } catch (e) {
        const err = e as { code?: string; message?: string }
        const status = err.code === 'not_found' ? 404 : 409
        return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, status)
      }
    },
  )

  .post(
    '/preorder/orders/:id/reject',
    zValidator('json', z.object({ reason: z.string().max(200).optional() })),
    (c) => {
      const id = c.req.param('id')
      try {
        rejectOrder(db as never, id, c.req.valid('json').reason || 'Отклонён в админке')
        c.set('audit', { entity: 'preorder', entityId: id, summary: 'Заказ отклонён из админки' })
        return c.json({ ok: true })
      } catch (e) {
        const err = e as { code?: string; message?: string }
        const status = err.code === 'not_found' ? 404 : 409
        return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, status)
      }
    },
  )

  .post('/preorder/orders/:id/mark-paid', async (c) => {
    const id = c.req.param('id')
    const pay = (await c.req.json().catch(() => ({}))) as {
      fiscalDocumentNumber?: string | null
      amountRub?: number | string | null
    }
    try {
      const order = markPaid(db as never, id, {
        fiscalDocumentNumber: pay.fiscalDocumentNumber ?? null,
        amountRub: pay.amountRub == null ? null : Number(pay.amountRub),
      })
      c.set('audit', { entity: 'preorder', entityId: id, summary: `Заказ ${order.shortCode}: оплачен` })
      return c.json({ ok: true, order })
    } catch (e) {
      const err = e as { code?: string; message?: string }
      const status = err.code === 'not_found' ? 404 : 409
      return c.json({ ok: false, error: err.code || 'error', message: err.message || 'error' }, status)
    }
  })

  .get('/preorder/bans', (c) => {
    ensurePreorderTables(db as never)
    return c.json({ ok: true, bans: listBans(db as never) })
  })

  .post('/preorder/bans/:userId/lift', (c) => {
    ensurePreorderTables(db as never)
    const userId = Number(c.req.param('userId'))
    if (!Number.isInteger(userId) || userId <= 0) throw bad('Некорректный клиент', 400)
    const lifted = liftBan(db as never, userId)
    c.set('audit', { entity: 'preorder-ban', entityId: String(userId), summary: 'Бан за невыкуп снят' })
    return c.json({ ok: true, lifted })
  })

  // —— Referrals summary ——
  .get('/referrals', (c) => {
    const rows = db.prepare(`
      SELECT u.id AS referrerId, u.card_code AS referrerCard,
             (SELECT COUNT(*) FROM users f WHERE f.invited_by=u.id) AS invited,
             (SELECT COUNT(DISTINCT f.id) FROM users f
                JOIN loyalty_ops o ON o.card_id=f.card_id AND o.kind='SELL'
                WHERE f.invited_by=u.id) AS withPurchase,
             COALESCE((SELECT SUM(amount) FROM cashback_ledger WHERE beneficiary_id=u.id AND receipt_id NOT LIKE 'game:%'),0) AS cashbackKop
      FROM users u
      WHERE EXISTS (SELECT 1 FROM users f WHERE f.invited_by=u.id)
      ORDER BY cashbackKop DESC
      LIMIT 100
    `).all()
    return c.json({ referrers: rows })
  })

  // —— Promos / content CMS ——
  .get('/promos', (c) => {
    try {
      const promos = db.prepare(`
        SELECT id, title, body, icon, sponsor, starts_at AS startsAt, ends_at AS endsAt,
               image_url AS imageUrl, media_type AS mediaType, placement, status, sort_order AS sortOrder,
               cta_label AS ctaLabel, product_id AS productId, badge, kind,
               subtitle, terms, image_fit AS imageFit,
               tap_action AS tapAction, time_from AS timeFrom, time_to AS timeTo,
               days_mask AS daysMask,
               published_at AS publishedAt
        FROM promos ORDER BY sort_order ASC, id DESC
      `).all()
      return c.json({ promos })
    } catch {
      const promos = db.prepare(
        'SELECT id, title, body, icon, sponsor, starts_at AS startsAt, ends_at AS endsAt FROM promos ORDER BY id DESC',
      ).all()
      return c.json({ promos })
    }
  })

  .post('/promos', zValidator('json', z.object({
    // Заголовок необязателен: баннер-фон и часть материалов идут без текста.
    title: z.string().max(80).optional().default(''),
    body: z.string().max(500).optional().default(''),
    // Короткое описание для карточки и условия для окна — отдельные поля,
    // чтобы весь текст не сваливался в заголовок (аудит F-01).
    subtitle: z.string().max(140).optional().nullable(),
    terms: z.string().max(300).optional().nullable(),
    // contain — плакат целиком, cover — фото заполняет кадр 4:5.
    imageFit: z.enum(['contain', 'cover']).optional().default('contain'),
    icon: z.string().max(24).default('Sparkles'),
    sponsor: z.string().max(80).optional().nullable(),
    days: z.number().int().min(1).max(365).optional(),
    startsAt: z.number().int().optional(),
    endsAt: z.number().int().optional(),
    imageUrl: mediaUrl,
    mediaType: z.enum(['image', 'video']).optional().default('image'),
    placement: z.enum(['home', 'menu', 'both', 'home_hero', 'home_feature', 'menu_hero', 'menu_promo']).optional().default('home'),
    status: z.enum(['draft', 'published', 'archived']).optional().default('draft'),
    sortOrder: z.number().int().optional().default(0),
    ctaLabel: z.string().max(40).optional().nullable(),
    productId: z.number().int().optional().nullable(),
    badge: z.enum(['new', 'hit', 'seasonal']).optional().nullable(),
    kind: z.enum(['promo', 'featured_product']).optional().default('promo'),
    // Что делать по тапу: описание в окне, переход к товару или в меню.
    tapAction: z.enum(['modal', 'product', 'menu']).optional().default('modal'),
    // Окно показа в минутах от полуночи (480 = 08:00); null = показывать всегда.
    timeFrom: z.number().int().min(0).max(1439).optional().nullable(),
    timeTo: z.number().int().min(0).max(1439).optional().nullable(),
    // Битовая маска дней: бит 0 = Пн … бит 6 = Вс; null = все дни.
    daysMask: z.number().int().min(0).max(127).optional().nullable(),
  })), (c) => {
    const p = c.req.valid('json')
    const now = Math.floor(Date.now() / 1000)
    const starts = p.startsAt ?? now
    const ends = p.endsAt ?? (p.days != null ? now + p.days * 86_400 : now + 30 * 86_400)
    const publishedAt = p.status === 'published' ? now : null
    try {
      db.prepare(`
        INSERT INTO promos(title,body,icon,sponsor,starts_at,ends_at,image_url,media_type,placement,status,sort_order,cta_label,product_id,badge,kind,published_at,tap_action,time_from,time_to,days_mask,subtitle,terms,image_fit)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        p.title, p.body ?? '', p.icon, p.sponsor ?? null, starts, ends,
        p.imageUrl ?? null, p.mediaType, p.placement, p.status, p.sortOrder,
        p.ctaLabel ?? null, p.productId ?? null, p.badge ?? null, p.kind, publishedAt,
        p.tapAction, p.timeFrom ?? null, p.timeTo ?? null, p.daysMask ?? null,
        p.subtitle ?? null, p.terms ?? null, p.imageFit,
      )
    } catch {
      db.prepare('INSERT INTO promos(title,body,icon,sponsor,starts_at,ends_at) VALUES(?,?,?,?,?,?)')
        .run(p.title, p.body ?? '', p.icon, p.sponsor ?? null, starts, ends)
    }
    return c.json({ ok: true })
  })

  .patch('/promos/:id', zValidator('json', z.object({
    title: z.string().max(80).optional(),
    body: z.string().max(500).optional(),
    subtitle: z.string().max(140).optional().nullable(),
    terms: z.string().max(300).optional().nullable(),
    imageFit: z.enum(['contain', 'cover']).optional(),
    icon: z.string().max(24).optional(),
    sponsor: z.string().max(80).optional().nullable(),
    days: z.number().int().min(1).max(365).optional(),
    startsAt: z.number().int().optional(),
    endsAt: z.number().int().optional(),
    imageUrl: mediaUrl,
    mediaType: z.enum(['image', 'video']).optional(),
    placement: z.enum(['home', 'menu', 'both', 'home_hero', 'home_feature', 'menu_hero', 'menu_promo']).optional(),
    status: z.enum(['draft', 'published', 'archived']).optional(),
    sortOrder: z.number().int().optional(),
    ctaLabel: z.string().max(40).optional().nullable(),
    productId: z.number().int().optional().nullable(),
    badge: z.enum(['new', 'hit', 'seasonal']).optional().nullable(),
    kind: z.enum(['promo', 'featured_product']).optional(),
    tapAction: z.enum(['modal', 'product', 'menu']).optional(),
    timeFrom: z.number().int().min(0).max(1439).optional().nullable(),
    timeTo: z.number().int().min(0).max(1439).optional().nullable(),
    daysMask: z.number().int().min(0).max(127).optional().nullable(),
  })), (c) => {
    const id = Number(c.req.param('id'))
    const p = c.req.valid('json')
    const row = db.prepare('SELECT * FROM promos WHERE id=?').get(id) as Record<string, unknown> | undefined
    if (!row) throw bad('Promo not found', 404)
    const now = Math.floor(Date.now() / 1000)
    const ends = p.endsAt ?? (p.days != null ? now + p.days * 86_400 : row.ends_at)
    const starts = p.startsAt ?? row.starts_at
    const status = p.status ?? row.status ?? 'published'
    const publishedAt = status === 'published'
      ? (row.published_at ?? now)
      : row.published_at
    try {
      db.prepare(`
        UPDATE promos SET title=?, body=?, icon=?, sponsor=?, starts_at=?, ends_at=?,
          image_url=?, media_type=?, placement=?, status=?, sort_order=?, cta_label=?, product_id=?, badge=?, kind=?, published_at=?,
          tap_action=?, time_from=?, time_to=?, days_mask=?, subtitle=?, terms=?, image_fit=?
        WHERE id=?
      `).run(
        p.title ?? row.title,
        p.body ?? row.body,
        p.icon ?? row.icon,
        p.sponsor !== undefined ? p.sponsor : row.sponsor,
        starts, ends,
        p.imageUrl !== undefined ? p.imageUrl : row.image_url,
        p.mediaType ?? row.media_type ?? 'image',
        p.placement ?? row.placement ?? 'home',
        status,
        p.sortOrder ?? row.sort_order ?? 0,
        p.ctaLabel !== undefined ? p.ctaLabel : row.cta_label,
        p.productId !== undefined ? p.productId : row.product_id,
        p.badge !== undefined ? p.badge : row.badge,
        p.kind ?? row.kind ?? 'promo',
        publishedAt,
        p.tapAction ?? row.tap_action ?? 'modal',
        p.timeFrom !== undefined ? p.timeFrom : row.time_from,
        p.timeTo !== undefined ? p.timeTo : row.time_to,
        p.daysMask !== undefined ? p.daysMask : row.days_mask,
        p.subtitle !== undefined ? p.subtitle : row.subtitle,
        p.terms !== undefined ? p.terms : row.terms,
        p.imageFit ?? row.image_fit ?? 'contain',
        id,
      )
    } catch {
      db.prepare(`UPDATE promos SET title=?, body=?, icon=?, sponsor=?, ends_at=? WHERE id=?`).run(
        p.title ?? row.title, p.body ?? row.body, p.icon ?? row.icon,
        p.sponsor !== undefined ? p.sponsor : row.sponsor, ends, id,
      )
    }
    return c.json({ ok: true })
  })

  .post('/promos/:id/publish', (c) => {
    const id = Number(c.req.param('id'))
    const now = Math.floor(Date.now() / 1000)
    try {
      db.prepare(`UPDATE promos SET status='published', published_at=? WHERE id=?`).run(now, id)
    } catch {
      /* ignore if columns missing */
    }
    return c.json({ ok: true })
  })

  .post('/promos/:id/unpublish', (c) => {
    const id = Number(c.req.param('id'))
    try {
      db.prepare(`UPDATE promos SET status='draft' WHERE id=?`).run(id)
    } catch { /* */ }
    return c.json({ ok: true })
  })

  .delete('/promos/:id', (c) => {
    db.prepare('DELETE FROM promos WHERE id=?').run(Number(c.req.param('id')))
    return c.json({ ok: true })
  })

    .post('/vouchers/grant-all', zValidator('json', z.object({ code: z.string().min(1).max(64) })), (c) => {
    const { code } = c.req.valid('json')
    const t = db.prepare('SELECT title, active FROM voucher_templates WHERE code = ?').get(code) as
      | { title: string; active: number }
      | undefined
    if (!t) throw bad('Шаблон ваучера не найден', 404)
    // Выключенный шаблон не выдаём массово: иначе транзакция падала бы на первом клиенте.
    if (t.active === 0) throw bad('Шаблон выключен — включите его перед выдачей', 400)
    const ids = db.prepare('SELECT id FROM users').all() as { id: number }[]
    db.transaction(() => { for (const u of ids) grantVoucher(u.id, code) })()
    ;(c as unknown as { set: (k: string, v: unknown) => void }).set('audit', { entity: 'vouchers', summary: `Ваучер «${t.title}» выдан всем клиентам: ${ids.length}`, after: { code, granted: ids.length } })
    return c.json({ granted: ids.length })
  })

  // —— Queue numbers (публичный номер заказа на чеке) ——
  .get('/queue-numbers', (c) => {
    const store = (c.req.query('storeUuid') ?? '').slice(0, 64)
    if (!store) throw bad('storeUuid required', 400)
    const period = (c.req.query('period') ?? '').slice(0, 10) || undefined
    return c.json({ numbers: listQueueNumbers(store, period) })
  })
  /* ───── 3.6 Стоп-лист карт (ключ — card_id гостя) ───── */

  .get('/cards/:cardId/block', (c) => {
    const cardId = (c.req.param('cardId') ?? '').slice(0, 64)
    const row = db
      .prepare(`SELECT card_id AS cardId, reason, created_at AS createdAt FROM card_denylist WHERE card_id=? AND released_at IS NULL`)
      .get(cardId) as { cardId: string; reason: string | null; createdAt: number | null } | undefined
    return c.json({ blocked: Boolean(row), block: row ?? null })
  })

  .post(
    '/cards/:cardId/block',
    zValidator('json', z.object({ reason: z.string().trim().min(3, 'Укажите причину (минимум 3 символа)').max(300) })),
    (c) => {
      const cardId = (c.req.param('cardId') ?? '').slice(0, 64)
      if (!cardId) throw bad('Некорректный номер карты', 400)
      const { reason } = c.req.valid('json')
      const user = db.prepare('SELECT id FROM users WHERE card_id=?').get(cardId) as { id: number } | undefined
      const t = Date.now()
      db.prepare(
        `INSERT INTO card_denylist(card_id, reason, created_at, released_at) VALUES(?,?,?,NULL)
         ON CONFLICT(card_id) DO UPDATE SET reason=excluded.reason, created_at=excluded.created_at, released_at=NULL`,
      ).run(cardId, reason, t)
      log.info('card blocked', { cardId, userId: user?.id ?? null })
      c.set('audit', {
        entity: 'cards',
        entityId: cardId,
        summary: `Карта заблокирована: ${reason}`,
        after: { cardId, reason, userId: user?.id ?? null },
      })
      return c.json({ ok: true, cardId, blocked: true, reason })
    },
  )

  .delete('/cards/:cardId/block', (c) => {
    const cardId = (c.req.param('cardId') ?? '').slice(0, 64)
    const cur = db
      .prepare(`SELECT reason, released_at AS releasedAt FROM card_denylist WHERE card_id=?`)
      .get(cardId) as { reason: string | null; releasedAt: number | null } | undefined
    if (!cur || cur.releasedAt) throw bad('Карта не заблокирована', 404)
    const t = Date.now()
    db.prepare('UPDATE card_denylist SET released_at=? WHERE card_id=?').run(t, cardId)
    log.info('card unblocked', { cardId })
    c.set('audit', {
      entity: 'cards',
      entityId: cardId,
      summary: 'Карта разблокирована',
      before: { cardId, reason: cur.reason },
      after: { cardId, releasedAt: t },
    })
    return c.json({ ok: true, cardId, blocked: false })
  })

  .get('/disputes', (c) => c.json({
    disputes: db.prepare('SELECT * FROM disputes ORDER BY id DESC LIMIT 100').all(),
  }))
  .get('/system/migrations', (c) => c.json({
    status: getMigrationStatus(),
    events: listMigrationEvents(db, 100),
  }))
  .get('/system/feature-flags', (c) => c.json({
    flags: listFeatureFlags(db),
    available: FEATURE_FLAGS,
  }))
  .get('/system/period-locks', (c) => c.json({ locks: listPeriodLocks(db, c.req.query('storeUuid') || undefined) }))
  .post('/system/period-locks', async (c) => {
    const role = c.get('adminRole' as never) as string | undefined
    if (role !== 'owner' && role !== 'manager') throw bad('Недостаточно прав', 403)
    const body = await c.req.json().catch(() => null) as { storeUuid?: string; dateFrom?: string; dateTo?: string; reason?: string | null } | null
    if (!body?.storeUuid || !body.dateFrom || !body.dateTo) throw bad('storeUuid, dateFrom, dateTo обязательны', 400)
    const lock = lockPeriod(db, { storeUuid: body.storeUuid, dateFrom: body.dateFrom, dateTo: body.dateTo, reason: body.reason ?? null, by: role })
    c.set('audit' as never, { entity: 'period-locks', entityId: String(lock.id), summary: `Блокировка периода ${lock.dateFrom}..${lock.dateTo}` } as never)
    return c.json({ ok: true, lock })
  })
  .post('/system/period-locks/:id/unlock', (c) => {
    const role = c.get('adminRole' as never) as string | undefined
    if (role !== 'owner') throw bad('Только владелец может снять блокировку периода', 403)
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw bad('Некорректный id', 400)
    if (!unlockPeriod(db, id, role)) throw bad('Блокировка не найдена или уже снята', 404)
    c.set('audit' as never, { entity: 'period-locks', entityId: String(id), summary: 'Снята блокировка периода' } as never)
    return c.json({ ok: true })
  })
  .get('/system/core-readiness', (c) => {
    const count = (sql: string, ...args: unknown[]) => {
      try { return Number((db.prepare(sql).get(...args) as { n?: number } | undefined)?.n ?? 0) || 0 } catch { return 0 }
    }
    const legacyNorms = count(`SELECT COUNT(*) AS n FROM product_stock_norms WHERE source='legacy_unknown'`)
    const directInvalid = count(`SELECT COUNT(*) AS n FROM products p JOIN product_recipe_modes m ON m.product_id=p.id AND m.mode='direct' WHERE (SELECT COUNT(*) FROM product_stock_norms n WHERE n.product_id=p.id) <> 1`)
    const legacyVoucherExpiry = count(`SELECT COUNT(*) AS n FROM vouchers WHERE expires_at IS NULL`)
    const outboxPending = count(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING'`)
    const outboxErrors = count(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING' AND last_error IS NOT NULL`)
    const disputes24h = count(`SELECT COUNT(*) AS n FROM disputes WHERE kind='stock_writeoff_failed' AND created_at >= ?`, Date.now() - 86_400_000)
    const outboxStale = count(`SELECT COUNT(*) AS n FROM evotor_outbox WHERE status='PENDING' AND next_at < ?`, Date.now() - 5 * 60_000)
    const stockSignals = stockExceptions(db as never)
    const dataWarnings = stockSignals.length
    return c.json({
      migrations: getMigrationStatus(),
      flags: listFeatureFlags(db),
      checks: {
        legacyNorms, directInvalid, legacyVoucherExpiry, outboxPending, outboxErrors, outboxStale, disputes24h,
        stockSignals,
        dataWarnings,
        periodLocks: listPeriodLocks(db).length,
      },
      ready: legacyNorms === 0 && directInvalid === 0 && legacyVoucherExpiry === 0 && outboxErrors === 0 && outboxStale === 0 && disputes24h === 0 && dataWarnings === 0,
    })
  })
  .get('/system/outbox', (c) => {
    const rows = (() => {
      try {
        return db.prepare(`SELECT store_uuid AS storeUuid, entity, status, COUNT(*) AS n,
          SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
          MIN(next_at) AS oldestNextAt, MAX(attempts) AS maxAttempts
          FROM evotor_outbox GROUP BY store_uuid, entity, status ORDER BY status, store_uuid`).all() as Record<string, unknown>[]
      } catch { return [] }
    })()
    const errors = (() => {
      try {
        return db.prepare(`SELECT id, store_uuid AS storeUuid, entity, entity_key AS entityKey, attempts, next_at AS nextAt, last_error AS lastError
          FROM evotor_outbox WHERE status='PENDING' AND last_error IS NOT NULL ORDER BY id DESC LIMIT 30`).all() as Record<string, unknown>[]
      } catch { return [] }
    })()
    const pending = rows.filter((r) => r.status === 'PENDING').reduce((s, r) => s + Number(r.n ?? 0), 0)
    const errorCount = rows.reduce((s, r) => s + Number(r.errors ?? 0), 0)
    return c.json({ pending, errors: errorCount, summary: rows, failed: errors })
  })
  .put('/system/feature-flags/bundle', async (c) => {
    const role = c.get('adminRole' as never) as string | undefined
    if (role !== 'owner') throw bad('Только владелец может менять feature flags', 403)
    const body = await c.req.json().catch(() => null) as { bundle?: unknown; enabled?: unknown } | null
    if (!body || typeof body.bundle !== 'string' || !(body.bundle in FEATURE_BUNDLES) || typeof body.enabled !== 'boolean') {
      throw bad('Нужны bundle из FEATURE_BUNDLES и enabled boolean', 400)
    }
    const envBlocked = listFeatureFlags(db).filter((f) => (FEATURE_BUNDLES[body.bundle as FeatureBundleName] as readonly string[]).includes(f.key) && f.source === 'env').map((f) => f.key)
    if (envBlocked.length) throw bad(`Флаги переопределены env: ${envBlocked.join(', ')}`, 409)
    const res = setFeatureFlagBundle(db, body.bundle as FeatureBundleName, body.enabled, role)
    c.set('audit' as never, { entity: 'feature-flags', entityId: `bundle:${body.bundle}`, summary: `Feature bundle ${body.bundle} = ${body.enabled}` } as never)
    return c.json({ ok: true, ...res, flags: listFeatureFlags(db) })
  })
  .put('/system/feature-flags/:key', async (c) => {
    const role = c.get('adminRole' as never) as string | undefined
    if (role !== 'owner') throw bad('Только владелец может менять feature flags', 403)
    const key = String(c.req.param('key')) as FeatureFlagKey
    if (!FEATURE_FLAGS.includes(key)) throw bad('Неизвестный feature flag', 400)
    const current = listFeatureFlags(db).find((f) => f.key === key)
    if (current?.source === 'env') throw bad('Флаг переопределён переменной окружения: измените env и перезапустите backend', 409)
    const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null
    if (!body || typeof body.enabled !== 'boolean') throw bad('enabled должен быть boolean', 400)
    const res = setFeatureFlag(db, key, body.enabled, role)
    const flag = listFeatureFlags(db).find((f) => f.key === key)
    c.set('audit' as never, { entity: 'feature-flags', entityId: key, summary: `Feature flag ${key} = ${res.enabled}` } as never)
    return c.json({ ok: true, ...res, effective: flag?.enabled ?? res.enabled, source: flag?.source ?? 'db' })
  })

  .get('/cashback/:userId', (c) => {
    const id = Number(c.req.param('userId'))
    const rows = db.prepare(`SELECT * FROM cashback_ledger WHERE beneficiary_id=? ORDER BY id DESC LIMIT 100`).all(id)
    return c.json({ ledger: rows })
  })

  /* ───── Drinkit: секции главной, Кофепасс, способы оплаты ───── */

  .get('/home-sections', (c) => {
    const sections = db.prepare(`
      SELECT id, key, title, subtitle, kind, sort_order AS sortOrder, active,
             created_at AS createdAt, updated_at AS updatedAt
      FROM home_sections ORDER BY sort_order, id
    `).all() as Array<Record<string, unknown>>
    const itemRows = db.prepare(`
      SELECT i.id, i.section_id AS sectionId, i.product_id AS productId, i.image_url AS imageUrl,
             i.title, i.subtitle, i.price_override AS priceOverride, i.sort_order AS sortOrder,
             p.name AS productName, p.price AS productPrice
      FROM home_section_items i LEFT JOIN products p ON p.id=i.product_id
      ORDER BY i.section_id, i.sort_order, i.id
    `).all() as Array<Record<string, unknown>>
    const bySection = new Map<number, Array<Record<string, unknown>>>()
    for (const row of itemRows) {
      const id = Number(row.sectionId)
      const list = bySection.get(id) ?? []
      list.push(row)
      bySection.set(id, list)
    }
    return c.json({ sections: sections.map((s) => ({ ...s, items: bySection.get(Number(s.id)) ?? [] })) })
  })

  .post('/home-sections', zValidator('json', z.object({
    id: z.number().int().positive().optional(),
    key: z.string().min(1).max(40),
    title: z.string().min(1).max(80),
    subtitle: z.string().max(200).nullable().optional(),
    kind: z.enum(['rail', 'combo', 'folk', 'promo']).default('rail'),
    sortOrder: z.number().int().default(0),
    active: z.boolean().default(true),
    items: z.array(z.object({
      productId: z.number().int().positive().nullable().optional(),
      title: z.string().max(120).nullable().optional(),
      subtitle: z.string().max(200).nullable().optional(),
      imageUrl: z.string().max(500).nullable().optional(),
      priceOverride: z.number().int().min(0).nullable().optional(),
      sortOrder: z.number().int().optional(),
    })).max(50).optional(),
  })), (c) => {
    const p = c.req.valid('json')
    const t = Date.now()
    if (p.items?.some((i) => i.productId == null && !(i.title || '').trim())) {
      throw bad('У позиции секции укажите товар или заголовок', 400)
    }
    let id = p.id ?? null
    db.transaction(() => {
      if (id != null) {
        if (!db.prepare('SELECT 1 FROM home_sections WHERE id=?').get(id)) throw bad('Section not found', 404)
        db.prepare('UPDATE home_sections SET key=?, title=?, subtitle=?, kind=?, sort_order=?, active=?, updated_at=? WHERE id=?')
          .run(p.key, p.title, p.subtitle ?? null, p.kind, p.sortOrder, p.active ? 1 : 0, t, id)
      } else {
        const r = db.prepare(`INSERT INTO home_sections(key,title,subtitle,kind,sort_order,active,created_at,updated_at)
                              VALUES(?,?,?,?,?,?,?,?)`)
          .run(p.key, p.title, p.subtitle ?? null, p.kind, p.sortOrder, p.active ? 1 : 0, t, t)
        id = Number(r.lastInsertRowid)
      }
      if (p.items) {
        db.prepare('DELETE FROM home_section_items WHERE section_id=?').run(id)
        const ins = db.prepare(`INSERT INTO home_section_items(section_id,product_id,title,subtitle,image_url,price_override,sort_order)
                                VALUES(?,?,?,?,?,?,?)`)
        p.items.forEach((it, idx) => {
          ins.run(id, it.productId ?? null, it.title ?? null, it.subtitle ?? null,
            it.imageUrl ?? null, it.priceOverride ?? null, it.sortOrder ?? idx)
        })
      }
    })()
    return c.json({ ok: true, id })
  })

  .delete('/home-sections/:id', (c) => {
    const id = Number(c.req.param('id'))
    const r = db.prepare('DELETE FROM home_sections WHERE id=?').run(id)
    if (!r.changes) throw bad('Section not found', 404)
    return c.json({ ok: true })
  })

  .get('/coffee-pass', (c) => {
    const offers = db.prepare(`
      SELECT id, title, subtitle, price, drinks_count AS drinksCount, product_id AS productId,
             store_id AS storeId, active, sort_order AS sortOrder
      FROM coffee_pass_offers ORDER BY sort_order, id
    `).all()
    return c.json({ offers })
  })

  .post('/coffee-pass', zValidator('json', z.object({
    id: z.number().int().positive().optional(),
    title: z.string().min(1).max(60),
    subtitle: z.string().max(200).nullable().optional(),
    price: z.number().int().min(0),
    drinksCount: z.number().int().min(1).max(100),
    storeId: z.number().int().positive().nullable().optional(),
    active: z.boolean().default(true),
    sortOrder: z.number().int().default(0),
  })), (c) => {
    const p = c.req.valid('json')
    const t = Date.now()
    let offerId = p.id ?? null
    let productId: number | null = null
    db.transaction(() => {
      if (offerId != null) {
        const cur = db.prepare('SELECT product_id AS productId FROM coffee_pass_offers WHERE id=?').get(offerId) as
          | { productId: number | null }
          | undefined
        if (!cur) throw bad('Coffee pass not found', 404)
        productId = cur.productId
      }
      const productName = `Кофепасс · ${p.title}`.slice(0, 60)
      if (productId != null && db.prepare('SELECT 1 FROM products WHERE id=?').get(productId)) {
        db.prepare('UPDATE products SET name=?, price=?, available=?, updated_at=? WHERE id=?')
          .run(productName, p.price, p.active ? 1 : 0, t, productId)
      } else {
        const r = db.prepare(`INSERT INTO products(name,price,icon,available,description,category_id,image_url,sort_order,created_at,updated_at,
            counts_as_cup,free_eligible,tax,measure,catalog_source,is_group)
          VALUES(?,?,?,?,?,NULL,NULL,0,?,?,0,0,'NO_VAT','шт','SIXTH_CUP',1)`)
          .run(productName, p.price, 'Ticket', p.active ? 1 : 0, 'Подписка Кофепасс', t, t)
        productId = Number(r.lastInsertRowid)
      }
      if (offerId != null) {
        db.prepare(`UPDATE coffee_pass_offers SET title=?, subtitle=?, price=?, drinks_count=?, product_id=?,
                    store_id=?, active=?, sort_order=?, updated_at=? WHERE id=?`)
          .run(p.title, p.subtitle ?? null, p.price, p.drinksCount, productId,
            p.storeId ?? null, p.active ? 1 : 0, p.sortOrder, t, offerId)
      } else {
        const r = db.prepare(`INSERT INTO coffee_pass_offers(title,subtitle,price,drinks_count,product_id,store_id,active,sort_order,created_at,updated_at)
                              VALUES(?,?,?,?,?,?,?,?,?,?)`)
          .run(p.title, p.subtitle ?? null, p.price, p.drinksCount, productId,
            p.storeId ?? null, p.active ? 1 : 0, p.sortOrder, t, t)
        offerId = Number(r.lastInsertRowid)
      }
    })()
    return c.json({ ok: true, id: offerId, productId })
  })

  .delete('/coffee-pass/:id', (c) => {
    const id = Number(c.req.param('id'))
    const cur = db.prepare('SELECT product_id AS productId FROM coffee_pass_offers WHERE id=?').get(id) as
      | { productId: number | null }
      | undefined
    if (!cur) throw bad('Coffee pass not found', 404)
    db.prepare('DELETE FROM coffee_pass_offers WHERE id=?').run(id)
    if (cur.productId != null) {
      try { db.prepare('UPDATE products SET available=0, updated_at=? WHERE id=?').run(Date.now(), cur.productId) } catch { /* нет товара */ }
    }
    return c.json({ ok: true })
  })

  .get('/payment-methods', (c) => {
    const row = db.prepare("SELECT value FROM app_settings WHERE key='payment_methods'").get() as { value: string } | undefined
    let parsed: { card?: boolean; sbp?: boolean } = {}
    try { parsed = row?.value ? JSON.parse(row.value) : {} } catch { parsed = {} }
    return c.json({ card: parsed.card !== false, sbp: parsed.sbp !== false })
  })

  .put('/payment-methods', zValidator('json', z.object({
    card: z.boolean(),
    sbp: z.boolean(),
  })), (c) => {
    const p = c.req.valid('json')
    if (!p.card && !p.sbp) throw bad('Должен остаться хотя бы один способ оплаты', 400)
    db.prepare(`INSERT INTO app_settings(key,value,updated_at) VALUES('payment_methods',?,?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
      .run(JSON.stringify({ card: p.card, sbp: p.sbp }), Date.now())
    return c.json({ ok: true, card: p.card, sbp: p.sbp })
  })

  // Evotor catalog admin (stores from cloud + product push, no local device enroll)
  .route('/', adminEvotorCatalog)
  .route('/', adminEvotorTokens)

adminRoutes.route('/', adminAssignments)
adminRoutes.route('/', adminSalesLines) // P02: ручной бэкфилл отчётных продаж (/sales-lines/backfill)
adminRoutes.route('/', adminStockItemCard) // P07: карточка позиции учёта (/stock/items/:id/movements|usage)
adminRoutes.route('/', adminCostRecalc) // P12: пакетный пересчёт cost_price (dryRun + флаг)
adminRoutes.route('/', adminAnalytics)
adminRoutes.route('/', adminClientFunnel)
adminRoutes.route('/', adminExperiments)
adminRoutes.route('/', adminAnalyticsV2) // аналитика v2: /analytics/v2/* (только чтение)
adminRoutes.route('/', adminAi)
adminRoutes.route('/', adminAiV2) // Grisha 2.0: threads/chat/tool traces
adminRoutes.route('/', adminConsole)
adminRoutes.route('/', adminStudio) // before adminStock: /inventory/overview must win over /inventory/:id
adminRoutes.route('/', adminStock)
adminRoutes.route('/', adminStockCoreRoutes)
adminRoutes.route('/', adminCost)
adminRoutes.route('/', adminPoster) // конструктор «Меню и Ценники» (/poster.html)
adminRoutes.route('/', adminCostTechCards) // F3: техкарты v2 (/cost/tech-cards, /cost/items, /cost/insights)
adminRoutes.route('/', adminAgentRoutes) // внешний агент: токены и предложения по табелю
adminRoutes.route('/griha', adminGrihaRoutes)
adminRoutes.route('/', adminStage2Routes)
adminRoutes.route('/', adminStage3Routes)
adminRoutes.route('/', adminStage456Routes) // Пульт Гриши: настройки, память, диагностика
adminRoutes.route('/', adminMenuLayouts)
adminRoutes.route('/', adminMenuAssets)
adminRoutes.route('/', staffAdminRoutes)
adminRoutes.route('/', appUsersAdmin)
adminRoutes.route('/', staffTimesheetAdminRoutes)
adminRoutes.route('/', adminExternalRoutes)
