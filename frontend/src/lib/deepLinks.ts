export type DeepLinkTarget = { path?: string; inviteCode?: string; storeId?: number; startParam?: string }

/** Parse Telegram/VK start params and ordinary query/hash deep links without side effects. */
export function parseDeepLink(input: { search?: string; startParam?: string | null }): DeepLinkTarget {
  const params = new URLSearchParams(input.search || '')
  const rawStart = (input.startParam || params.get('startapp') || params.get('start_param') || params.get('tgWebAppStartParam') || params.get('start') || '').trim()
  const out: DeepLinkTarget = { startParam: rawStart || undefined }
  const invite = (params.get('invite') || params.get('ref') || '').trim()
  if (invite) out.inviteCode = invite
  if (rawStart) {
    const m = /^(invite|ref)_([A-Za-z0-9_-]{4,32})$/.exec(rawStart)
    if (m) out.inviteCode = m[2].toUpperCase()
    const p = /^(promo|product|order|pass)_(\d+|[A-Za-z0-9-]+)$/.exec(rawStart)
    if (p) out.path = p[1] === 'promo' ? `/promo/${p[2]}` : p[1] === 'product' ? `/menu/${p[2]}` : p[1] === 'order' ? `/cart?order=${encodeURIComponent(p[2])}` : '/'
  }
  const promo = params.get('promo')
  const product = params.get('product')
  const order = params.get('order')
  if (!out.path && promo) out.path = `/promo/${encodeURIComponent(promo)}`
  if (!out.path && product) out.path = `/menu/${encodeURIComponent(product)}`
  if (!out.path && order) out.path = `/cart?order=${encodeURIComponent(order)}`
  const store = Number(params.get('store'))
  if (Number.isInteger(store) && store > 0) out.storeId = store
  return out
}

export function shareUrl(path = '/', params?: Record<string, string | number | null | undefined>): string {
  const base = typeof location !== 'undefined' ? location.origin : 'https://app.67coffee.ru'
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) if (v !== null && v !== undefined && v !== '') q.set(k, String(v))
  return `${base}${path.startsWith('/') ? path : `/${path}`}${q.toString() ? `?${q}` : ''}`
}

export async function shareOrCopy(input: { title: string; text?: string; url: string }): Promise<'shared' | 'copied' | 'cancelled'> {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try { await navigator.share(input); return 'shared' } catch { return 'cancelled' }
  }
  try { await navigator.clipboard?.writeText(input.url); return 'copied' } catch { return 'cancelled' }
}

type Tg = { WebApp?: { ready?: () => void; expand?: () => void; initDataUnsafe?: { start_param?: string }; setHeaderColor?: (c: string) => void; disableVerticalSwipes?: () => void } }

export function initTelegramWebApp(): string | null {
  if (typeof window === 'undefined') return null
  const tg = (window as unknown as { Telegram?: Tg }).Telegram?.WebApp
  if (!tg) return null
  try { tg.ready?.(); tg.expand?.(); tg.setHeaderColor?.('#2B1A12'); tg.disableVerticalSwipes?.() } catch { /* noop */ }
  return tg.initDataUnsafe?.start_param || null
}

export function initVkMiniApp(): void {
  if (typeof window === 'undefined') return
  const bridge = (window as unknown as { vkBridge?: { send?: (method: string, params?: Record<string, unknown>) => Promise<unknown> } }).vkBridge
  if (bridge?.send) void bridge.send('VKWebAppInit', {}).catch(() => undefined)
}
