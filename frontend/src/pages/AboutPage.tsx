import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ru } from '../copy/ru'
import { vibrationEnabled, setVibrationEnabled } from '../lib/haptics'
import { ArrowLeft, Smartphone } from '../lib/icons'
import { applyPwaUpdate, checkForUpdate, getPwaBuildId } from '../lib/pwaUpdate'
import { usePwaUpdateState } from '../lib/usePwaUpdate'

/** Вшивается Vite (`define` в vite.config.ts): экран показывает версию и уникальную сборку. */
declare const __APP_VERSION__: string
declare const __APP_BUILD__: string
declare const __APP_BUILD_AT__: string

const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''
const build = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : ''
const buildAt = typeof __APP_BUILD_AT__ === 'string' ? __APP_BUILD_AT__ : ''
const buildId = getPwaBuildId()

function updateStatusText(status: string, updateReady: boolean, error: string | null): string {
  if (updateReady) return 'Доступна новая версия'
  if (status === 'checking') return 'Проверяем обновления...'
  if (status === 'error') return error || 'Не удалось проверить обновления'
  return 'Версия актуальна'
}

export default function AboutPage() {
  const [vib, setVib] = useState(() => vibrationEnabled())
  const upd = usePwaUpdateState()
  const checked = upd.lastCheckedAt
    ? new Date(upd.lastCheckedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : ''
  return (
    <div className="pb-6">
      <header className="px-4 pb-3 flex items-center gap-2" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
        <Link to="/more" aria-label="Назад" className="w-11 h-11 -ml-2 flex items-center justify-center text-ink"><ArrowLeft size={22} strokeWidth={1.75} /></Link>
        <h1 className="text-[21px] leading-7 font-semibold text-ink">{ru.more.about}</h1>
      </header>
      <div className="px-4 space-y-3">
        <div className="bg-white border border-line rounded-2xl shadow-card p-5 text-center">
          <img src="/logo-mark.png" alt="" width={64} height={64} className="w-16 h-16 rounded-2xl mx-auto bg-white ring-1 ring-black/5" />
          <p className="font-display text-[17px] font-semibold mt-3">6<span className="brand-dot" aria-hidden /><span className="sr-only">.</span>7 Coffee</p>
          <p className="text-[13px] text-ink-secondary mt-1">Хороший кофе ближе, чем ты думаешь</p>
          {version ? (
            <p className="text-[12px] leading-4 text-ink-tertiary mt-2 num">
              Версия {version}{build ? ` · сборка ${build}` : ''}{buildId ? ` · ${buildId}` : ''}
            </p>
          ) : null}
          {buildAt ? <p className="text-[11px] leading-4 text-ink-tertiary mt-0.5 num">{buildAt}</p> : null}
        </div>
        <div className="bg-white border border-line rounded-2xl shadow-card overflow-hidden">
          <div className="px-3.5 py-3">
            <div className="flex items-center gap-3">
              <span className="flex-1 min-w-0">
                <b className="block text-ink text-[15px] font-semibold">Обновления</b>
                <small className="block text-ink-secondary text-[13px] leading-[18px] mt-0.5">
                  {upd.supported ? updateStatusText(upd.status, upd.updateReady, upd.error) : 'Доступно в установленном приложении после сборки'}
                  {checked ? ` · проверено ${checked}` : ''}
                </small>
              </span>
              {upd.updateReady ? (
                <button
                  type="button"
                  className="min-h-11 rounded-xl bg-brand px-3.5 text-[13px] font-semibold text-white active:brightness-95"
                  onClick={() => applyPwaUpdate()}
                >
                  Обновить
                </button>
              ) : (
                <button
                  type="button"
                  className="min-h-11 rounded-xl border border-line px-3.5 text-[13px] font-semibold text-ink active:bg-black/5 disabled:opacity-50"
                  disabled={!upd.supported || upd.status === 'checking'}
                  onClick={() => void checkForUpdate('manual', true)}
                >
                  Проверить
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="bg-white border border-line rounded-2xl shadow-card overflow-hidden">
          <button type="button" className="flex items-center gap-3 px-3.5 py-3 min-h-14 w-full text-left active:bg-brand-tint/60"
            onClick={() => { const next = !vib; setVibrationEnabled(next); setVib(next) }}>
            <Smartphone size={20} strokeWidth={1.75} className="text-brand shrink-0" />
            <span className="flex-1 min-w-0">
              <b className="block text-ink text-[15px] font-semibold">{ru.more.vibration}</b>
              <small className="block text-ink-secondary text-[13px] leading-[18px] mt-0.5">{ru.more.vibrationDetail}</small>
            </span>
            <span className={`text-[13px] font-semibold ${vib ? 'text-ok' : 'text-ink-tertiary'}`}>{vib ? 'Вкл' : 'Выкл'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
