/**
 * Управляемое обновление установленной PWA.
 *
 * Почему не virtual:pwa-register/autoUpdate:
 * - в установленной iOS PWA нет навигаций браузера, а таймеры в фоне заморожены;
 * - проверка должна идти сразу при старте, на visibilitychange/pageshow/focus/online и по таймеру;
 * - страницу с активной корзиной/заказом нельзя перезагружать молча.
 *
 * SW по-прежнему генерирует vite-plugin-pwa с skipWaiting+clientsClaim (совместимость с уже
 * установленными клиентами). Здесь мы сами регистрируем его с updateViaCache:'none',
 * проверяем /version.json, ждём controllerchange и перезагружаем один раз с guard.
 */
import { clientLog } from './clientLog'
import { getStored, setStored } from './storage'

declare const __APP_BUILD_ID__: string

export type PwaUpdateStatus = 'idle' | 'checking' | 'available' | 'applying' | 'error'

export type PwaUpdateState = {
  supported: boolean
  status: PwaUpdateStatus
  updateReady: boolean
  dismissed: boolean
  lastCheckedAt: number | null
  remoteBuildId: string | null
  error: string | null
}

type Listener = () => void

const BUILD_ID = typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : 'dev'
const RELOAD_GUARD_KEY = 'sc_pwa_reload_at'
const RELOAD_GUARD_MS = 20_000
const MIN_CHECK_GAP_MS = 30_000
const PERIODIC_CHECK_MS = 15 * 60_000
const VERSION_URL = '/version.json'

const isDev = Boolean(import.meta.env?.DEV)
const isSupported = typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !isDev

let state: PwaUpdateState = {
  supported: isSupported,
  status: 'idle',
  updateReady: false,
  dismissed: false,
  lastCheckedAt: null,
  remoteBuildId: null,
  error: null,
}

const listeners = new Set<Listener>()
let started = false
let registration: ServiceWorkerRegistration | null = null
let hadControllerAtLoad = false
let inFlight = false
let lastCheckAt = 0
let reloading = false
let pendingControllerUpdate = false
const blockedReasons = new Set<string>()

function emit(patch: Partial<PwaUpdateState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

export function subscribePwaUpdate(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getPwaUpdateSnapshot(): PwaUpdateState {
  return state
}

function log(message: string, meta?: Record<string, string | number | boolean>): void {
  try {
    clientLog('info', message, meta)
  } catch {
    /* logging must never break updates */
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function reloadOnce(reason: string): void {
  if (reloading || typeof window === 'undefined') return
  try {
    const previous = Number(getStored(RELOAD_GUARD_KEY, 'session') ?? 0)
    if (Number.isFinite(previous) && Date.now() - previous < RELOAD_GUARD_MS) {
      emit({ status: 'error', error: 'Повторная перезагрузка остановлена' })
      log('pwa_reload_guard', { reason })
      return
    }
    setStored(RELOAD_GUARD_KEY, String(Date.now()), 'session')
  } catch {
    /* sessionStorage can be unavailable in private mode */
  }
  reloading = true
  emit({ status: 'applying', error: null })
  log('pwa_reload', { reason })
  window.location.reload()
}

function maybeApplyPendingUpdate(): void {
  if (!pendingControllerUpdate || reloading || state.dismissed) return
  if (blockedReasons.size > 0) {
    emit({ status: 'available', updateReady: true })
    return
  }
  reloadOnce('controllerchange')
}

function onControllerChange(): void {
  if (reloading) return
  // Первый claim после установки SW не должен перезагружать страницу,
  // но с этого момента страница уже под контролем: следующие controllerchange — это обновления.
  if (!hadControllerAtLoad) {
    hadControllerAtLoad = true
    return
  }
  pendingControllerUpdate = true
  emit({ updateReady: true })
  maybeApplyPendingUpdate()
}

function isWaitingWorker(reg: ServiceWorkerRegistration): boolean {
  return Boolean(reg.waiting)
}

function attachListeners(reg: ServiceWorkerRegistration): void {
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

  reg.addEventListener('updatefound', () => {
    emit({ dismissed: false })
    const installing = reg.installing
    if (!installing) return
    installing.addEventListener('statechange', () => {
      if (installing.state !== 'installed') return
      if (isWaitingWorker(reg)) {
        emit({ status: 'available', updateReady: true })
        try {
          reg.waiting?.postMessage({ type: 'SKIP_WAITING' })
        } catch {
          /* старый SW может не знать сообщение */
        }
      }
    })
  })

  const check = () => {
    if (typeof document !== 'undefined' && document.hidden) return
    void checkForUpdate('foreground')
  }

  window.addEventListener('online', () => void checkForUpdate('online'))
  window.addEventListener('focus', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void checkForUpdate('visible')
  })
  window.setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    void checkForUpdate('interval')
  }, PERIODIC_CHECK_MS)
}

export async function checkForUpdate(reason = 'manual', manual = false): Promise<void> {
  if (!isSupported) return
  if (!registration) {
    if (manual) emit({ status: 'error', error: 'Service worker ещё не зарегистрирован' })
    return
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (manual) emit({ status: 'error', error: 'Нет сети - проверка невозможна' })
    return
  }
  if (inFlight) return
  const now = Date.now()
  if (!manual && now - lastCheckAt < MIN_CHECK_GAP_MS) return
  lastCheckAt = now
  inFlight = true
  emit({ status: 'checking', lastCheckedAt: now, error: null })

  let remoteBuildId: string | null = null
  try {
    const res = await fetch(VERSION_URL, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    })
    if (res.ok) {
      const data = (await res.json()) as { buildId?: unknown }
      remoteBuildId = typeof data.buildId === 'string' && data.buildId ? data.buildId : null
    }
  } catch {
    /* /version.json может отсутствовать (старый сервер) - SW update всё равно проверим */
  }

  if (remoteBuildId && remoteBuildId !== BUILD_ID) {
    emit({ status: 'available', updateReady: true, remoteBuildId, dismissed: false })
    log('pwa_version_diff', { local: BUILD_ID, remote: remoteBuildId, reason })
  }

  try {
    await registration.update()
    if (registration.waiting) {
      emit({ status: 'available', updateReady: true })
    }
  } catch (err) {
    if (manual || !remoteBuildId) {
      const message = errorMessage(err)
      emit({ status: 'error', error: message })
      log('pwa_update_check_error', { message: message.slice(0, 180), reason })
    }
  } finally {
    inFlight = false
    if (state.status === 'checking') {
      emit({ status: state.updateReady ? 'available' : 'idle', lastCheckedAt: now })
    }
  }
}

export function applyPwaUpdate(): void {
  if (registration?.waiting) {
    try {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' })
    } catch {
      /* noop */
    }
    window.setTimeout(() => {
      if (!reloading) reloadOnce('manual-timeout')
    }, 1500)
    return
  }
  reloadOnce('manual')
}

export function dismissPwaUpdateBanner(): void {
  emit({ dismissed: true })
}

export function setPwaUpdateBlocked(reason: string, blocked: boolean): void {
  if (blocked) blockedReasons.add(reason)
  else blockedReasons.delete(reason)
  if (!blocked && blockedReasons.size === 0 && pendingControllerUpdate && !state.dismissed) {
    /* Не перезагружаем синхронно внутри cleanup эффекта компонента. */
    window.setTimeout(() => {
      if (pendingControllerUpdate && blockedReasons.size === 0 && !state.dismissed) reloadOnce('unblocked')
    }, 0)
  } else if (blocked) {
    emit({ status: 'available', updateReady: state.updateReady || pendingControllerUpdate })
  }
}

export function initPwaUpdate(): void {
  if (!isSupported || started) return
  started = true
  hadControllerAtLoad = Boolean(navigator.serviceWorker.controller)

  void navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
      registration = reg
      attachListeners(reg)
      void checkForUpdate('startup', true)
    })
    .catch((err) => {
      const message = errorMessage(err)
      emit({ status: 'error', error: message })
      log('pwa_register_error', { message: message.slice(0, 180) })
    })
}

export function getPwaBuildId(): string {
  return BUILD_ID
}
