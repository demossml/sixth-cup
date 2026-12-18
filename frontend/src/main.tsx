import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import ErrorBoundary from './components/ErrorBoundary'
import { AppProvider } from './lib/app'
import './styles.css'
import '@sixth-cup/ui-tokens/tokens.css'
import '@sixth-cup/ui-tokens/steel.css'
import './styles/shell.css'
import './lib/installStore'
import { installClientLog } from './lib/clientLog'
import { getJwt } from './api'
import { captureInvite, setInviteNotice } from './lib/invite'
import { initTelegramWebApp, initVkMiniApp, parseDeepLink } from './lib/deepLinks'
import { setStored } from './lib/storage'
import { track } from './lib/analytics'
import { initPwaUpdate } from './lib/pwaUpdate'
import { loadExperiments } from './lib/experiments'

installClientLog()
track('pwa_open')

// Referral link: remembered only for a browser that has no account yet, then removed from the address bar.
// Если карта уже есть — код не применяем, но и не теряем: покажем честную плашку на титуле.
const captured = captureInvite(location.search, !!getJwt())
if (captured.ignored) setInviteNotice({ kind: 'ignored', code: captured.ignored })
if (captured.strip) {
  const u = new URL(location.href)
  u.searchParams.delete('invite')
  history.replaceState(null, '', u.pathname + u.search + u.hash)
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AppProvider>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </AppProvider>
    </BrowserRouter>
  </React.StrictMode>,
)

// Регистрация и проверка обновлений после первой отрисовки: не блокируем старт приложения.
if (!import.meta.env.DEV) window.setTimeout(() => initPwaUpdate(), 0)
window.setTimeout(() => { void loadExperiments() }, 0)
