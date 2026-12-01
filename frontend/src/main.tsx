import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import { AppProvider } from './lib/app'
import './styles.css'
import '@sixth-cup/ui-tokens/tokens.css'
import '@sixth-cup/ui-tokens/steel.css'
import './styles/shell.css'
import './lib/installStore'
import { installClientLog } from './lib/clientLog'
import { getJwt } from './api'
import { captureInvite, setInviteNotice } from './lib/invite'
import { track } from './lib/analytics'

installClientLog()
track('pwa_open')

if (!import.meta.env.DEV) {
  // registerType: 'autoUpdate' — новый service worker активируется сам (skipWaiting+clientsClaim)
  // и перезагружает страницу; кнопки «обновить» нет по замыслу.
  //
  // Дополнительно просим браузер проверить обновление, когда гость возвращается в приложение
  // или вкладка живёт долго: обычная проверка бывает только при навигации/перезапуске браузера,
  // а установленная PWA может неделями не «навигироваться».
  const updateSW = registerSW({
    immediate: true,
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const check = () => {
        if (document.hidden) return
        void registration.update().catch(() => { /* офлайн — проверим позже */ })
      }
      setInterval(check, 30 * 60_000)
      window.addEventListener('online', check)
      document.addEventListener('visibilitychange', () => { if (!document.hidden) check() })
    },
  })
  // Ссылку держим, чтобы линтер не счёл вызов мёртвым кодом; ручной вызов не нужен.
  void updateSW
}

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
        <App />
      </AppProvider>
    </BrowserRouter>
  </React.StrictMode>,
)
