import { applyPwaUpdate, dismissPwaUpdateBanner } from '../lib/pwaUpdate'
import { usePwaUpdateState } from '../lib/usePwaUpdate'

/**
 * Неблокирующая плашка обновления для установленной PWA.
 * Показывается, когда новый SW уже активирован, но страницу нельзя перезагрузить
 * молча (например, открыта корзина/оплата/QR заказа) или обновление нашлось по версии.
 */
export default function PwaUpdateBanner() {
  const s = usePwaUpdateState()
  if (!s.supported || !s.updateReady || s.dismissed || s.status === 'applying') return null

  return (
    <div className="pwa-update-above-nav fixed left-0 right-0 z-40 px-3" role="status" aria-live="polite">
      <div className="mx-auto flex max-w-[480px] items-center gap-3 rounded-2xl border border-line bg-white p-3 shadow-card">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold leading-5 text-ink">Доступна новая версия</p>
          <p className="mt-0.5 text-[12px] leading-4 text-ink-secondary">
            Обновите приложение, чтобы получить свежий интерфейс и исправления.
          </p>
        </div>
        <button
          type="button"
          className="min-h-11 shrink-0 rounded-xl bg-brand px-3.5 text-[13px] font-semibold text-white active:brightness-95"
          onClick={() => applyPwaUpdate()}
        >
          Обновить
        </button>
        <button
          type="button"
          className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-secondary active:bg-black/5"
          aria-label="Скрыть уведомление"
          onClick={() => dismissPwaUpdateBanner()}
        >
          ×
        </button>
      </div>
    </div>
  )
}
