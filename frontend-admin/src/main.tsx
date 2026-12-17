import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import '@sixth-cup/ui-tokens/tokens.css'
import '@sixth-cup/ui-tokens/steel.css'
import './styles/fonts-audit.css'
import './styles/coffee.css'
import './styles.css'
import './styles/menuLayout.css'
import BaristaAdmin from './barista/BaristaAdmin'
import { isTelegramMiniApp, getTelegramWebApp, closeTelegramMiniApp } from './mini/telegram'
import { applyTelegramChrome, authenticateMini, saveStaffToken, setupTelegramBackButton, MiniAuthError } from './mini/bootstrap'

const root = ReactDOM.createRoot(document.getElementById('root')!)

function renderNormal() {
  const isBaristaRoute = /^\/barista(?:\/|$)/.test(window.location.pathname)
  root.render(
    <React.StrictMode>
      {isBaristaRoute ? (
        <BaristaAdmin />
      ) : (
        <HashRouter>
          <App />
        </HashRouter>
      )}
    </React.StrictMode>,
  )
}

function MiniBootError({ code, status }: { code: string; status: number }) {
  const message = code === 'mini_no_access'
    ? 'Нет доступа. Обратитесь к администратору и попросите привязать ваш Telegram ID.'
    : code === 'mini_disabled' || code === 'mini_not_configured'
      ? 'Telegram Mini App пока не настроен на сервере.'
      : code === 'mini_not_in_telegram'
        ? 'Откройте приложение через кнопку в Telegram.'
        : status === 401
          ? 'Не удалось подтвердить вход через Telegram. Закройте приложение и откройте снова.'
          : 'Не удалось открыть приложение. Попробуйте позже.'
  return (
    <div className="flex min-h-screen items-center justify-center bg-page p-4">
      <div className="relative z-10 w-full max-w-sm rounded-2xl border border-line bg-surface p-6 text-center shadow-card">
        <img src="/67coffee-mark.png" alt="" className="mx-auto mb-3 h-10 w-10 rounded-[8px]" />
        <h1 className="text-lg font-extrabold text-ink">6.7 Coffee</h1>
        <p role="alert" className="mt-2 text-[13px] text-ink-secondary">{message}</p>
        <button
          type="button"
          onClick={() => closeTelegramMiniApp()}
          className="mt-4 min-h-11 w-full rounded-xl bg-brand px-3 text-[13px] font-semibold text-white"
        >
          Закрыть
        </button>
      </div>
    </div>
  )
}

async function boot() {
  if (!isTelegramMiniApp()) {
    renderNormal()
    return
  }
  const wa = getTelegramWebApp()
  applyTelegramChrome(wa)
  try {
    const auth = await authenticateMini()
    if (auth.staffToken) saveStaffToken(auth.staffToken)
    setupTelegramBackButton(wa)
    if (auth.mode === 'barista' || auth.startRoute === '/barista' || /^\/barista(?:\/|$)/.test(window.location.pathname)) {
      root.render(
        <React.StrictMode>
          <BaristaAdmin />
        </React.StrictMode>,
      )
      return
    }
    if (!window.location.hash || window.location.hash === '#') {
      window.location.hash = `#${auth.startRoute || '/'}`
    }
    root.render(
      <React.StrictMode>
        <HashRouter>
          <App />
        </HashRouter>
      </React.StrictMode>,
    )
  } catch (e) {
    const status = e instanceof MiniAuthError ? e.status : 0
    const code = e instanceof MiniAuthError ? e.code : 'mini_auth_failed'
    root.render(
      <React.StrictMode>
        <MiniBootError code={code} status={status} />
      </React.StrictMode>,
    )
  }
}

void boot()
