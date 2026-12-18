import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { api, setUnauthorizedHandler, tokenStore } from './api/client'
import { isMiniActive, logoutMini } from './mini/bootstrap'
import { closeTelegramMiniApp } from './mini/telegram'
import { MetaCtx } from './meta'
import type { Meta } from './meta'
import Shell from './layout/Shell'
import { Button, Input, ToastProvider, Spinner } from './ui/kit'
const Today = lazy(() => import('./pages/Today'))
const Operations = lazy(() => import('./pages/Operations'))
const Customers = lazy(() => import('./pages/Customers'))
const CustomerCard = lazy(() => import('./pages/CustomerCard'))
const Menu = lazy(() => import('./pages/Menu'))
const MilkSchemes = lazy(() => import('./pages/MilkSchemes'))
const Preorders = lazy(() => import('./pages/Preorders'))
const ChoiceSchemes = lazy(() => import('./pages/ChoiceSchemes'))
const Cash = lazy(() => import('./pages/Cash'))
const Marketing = lazy(() => import('./pages/Marketing'))
const Referrals = lazy(() => import('./pages/Referrals'))
const Loyalty = lazy(() => import('./pages/Loyalty'))
const BusinessEvents = lazy(() => import('./pages/BusinessEvents'))
const Assistant = lazy(() => import('./pages/Assistant'))
const System = lazy(() => import('./pages/System'))
const Staff = lazy(() => import('./pages/Staff'))
const Timesheet = lazy(() => import('./pages/Timesheet'))
const Payroll = lazy(() => import('./pages/Payroll'))
const TimesheetSettings = lazy(() => import('./pages/TimesheetSettings'))
const AppUsers = lazy(() => import('./pages/AppUsers'))
const Stock = lazy(() => import('./pages/Stock'))
const Cost = lazy(() => import('./pages/Cost'))
const Stage3Tools = lazy(() => import('./pages/Stage3Tools'))
const TechcardCoverage = lazy(() => import('./pages/TechcardCoverage'))
const MilkProposals = lazy(() => import('./pages/MilkProposals'))
const Combos = lazy(() => import('./pages/Combos'))
// F13: печатная ТТК — вне оболочки, чтобы в PDF не попали меню и кнопки.
const CostCardPrint = lazy(() => import('./pages/CostCardPrint'))
const MenuLayouts = lazy(() => import('./pages/MenuLayouts'))
const MenuLayoutEditor = lazy(() => import('./pages/MenuLayoutEditor'))
const Purchases = lazy(() => import('./pages/Purchases'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Analytics2 = lazy(() => import('./analytics2/Analytics2'))
import { LegacyAnalyticsRedirect } from './analytics2/LegacyAnalyticsRedirect'
import { LegacyCompareRedirect } from './analytics2/LegacyCompareRedirect'
const Help = lazy(() => import('./pages/Help'))
const HomeSections = lazy(() => import('./pages/HomeSections'))
const CoffeePass = lazy(() => import('./pages/CoffeePass'))
const PaymentMethods = lazy(() => import('./pages/PaymentMethods'))
// P2-5: просмотр макета по ссылке — публичная страница, вне входа в админку.
const MenuShare = lazy(() => import('./pages/MenuShare'))
const BaristaAdmin = lazy(() => import('./barista/BaristaAdmin'))
const GrihaControl = lazy(() => import('./griha/GrihaControl'))





function Login({ onOk }: { onOk: (m: Meta) => void }) {
  const [mode, setMode] = useState<'admin' | 'staff'>('admin')
  const [token, setToken] = useState('')
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const submitAdmin = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    tokenStore.set(token.trim())
    try {
      onOk(await api<Meta>('/meta'))
    } catch {
      tokenStore.clear()
      setErr('Неверный токен или сервер недоступен')
    } finally {
      setBusy(false)
    }
  }
  const submitStaff = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const res = await fetch('/api/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: login.trim(), password }),
      })
      const body = await res.json().catch(() => ({})) as { token?: string; error?: string }
      if (!res.ok || !body.token) throw new Error(body.error || 'Неверный логин или пароль')
      try { localStorage.setItem('barista_staff_token', body.token) } catch { /* private mode */ }
      window.location.assign('/barista/')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось войти')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-page p-4">
      <form
        onSubmit={mode === 'admin' ? submitAdmin : submitStaff}
        className="relative z-10 w-full max-w-sm rounded-2xl border border-line bg-surface p-6 shadow-card"
      >
        <div className="mb-4 flex items-center gap-3">
          <img src="/67coffee-mark.png" alt="" className="h-10 w-10 rounded-[8px]" />
          <div>
            <h1 className="text-lg font-extrabold text-ink">6<span className="brand-dot" aria-hidden /><span className="sr-only">.</span>7 Coffee</h1>
            <p className="font-mono text-[12px] font-mediumr text-ink-tertiary">Админка</p>
          </div>
        </div>
        <div className="relative z-10 mb-3 grid grid-cols-2 gap-2" role="tablist" aria-label="Способ входа">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'admin'}
            onClick={() => { setMode('admin'); setErr('') }}
            className={`min-h-11 rounded-xl border px-3 text-[13px] font-semibold ${
              mode === 'admin' ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-secondary'
            }`}
          >
            Токен админа
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'staff'}
            onClick={() => { setMode('staff'); setErr('') }}
            className={`min-h-11 rounded-xl border px-3 text-[13px] font-semibold ${
              mode === 'staff' ? 'border-brand bg-brand text-white' : 'border-line bg-white text-ink-secondary'
            }`}
          >
            Логин и пароль
          </button>
        </div>
        {mode === 'admin' ? (
          <>
            <p className="mb-3 text-[13px] text-ink-secondary">Введите токен администратора</p>
            <Input type="password" autoFocus value={token} onChange={(e) => setToken(e.target.value)} placeholder="Токен" aria-label="Токен администратора" />
          </>
        ) : (
          <>
            <p className="mb-3 text-[13px] text-ink-secondary">Вход сотрудника или бариста на этом же домене</p>
            <div className="space-y-2">
              <Input autoFocus value={login} onChange={(e) => setLogin(e.target.value)} placeholder="Логин" aria-label="Логин сотрудника" />
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Пароль" aria-label="Пароль сотрудника" />
            </div>
          </>
        )}
        {err && <p role="alert" className="mt-2 text-sm text-bad">{err}</p>}
        <Button
          type="submit"
          className="mt-3 w-full"
          loading={busy}
          disabled={mode === 'admin' ? !token.trim() : !login.trim() || !password}
        >
          Войти
        </Button>
        {mode === 'staff' && (
          <a href="/barista/" className="mt-3 block text-center text-[13px] font-semibold text-brand">
            Открыть экран очереди
          </a>
        )}
      </form>
    </div>
  )
}

export default function App() {
  const [miniMode] = useState(() => isMiniActive())
  const [state, setState] = useState<'checking' | 'out' | 'in'>(miniMode || tokenStore.get() ? 'checking' : 'out')
  const [meta, setMeta] = useState<Meta>({ production: true, resetAllowed: false })
  const logout = useCallback(() => {
    if (miniMode) {
      void logoutMini().finally(() => setState('out'))
      return
    }
    tokenStore.clear()
    setState('out')
  }, [miniMode])
  const location = useLocation()
  // Ссылка на просмотр макета не требует входа: страница живёт вне админ-оболочки.
  const isShare = location.pathname.startsWith('/share/')

  useEffect(() => {
    setUnauthorizedHandler(logout)
    return () => setUnauthorizedHandler(null)
  }, [logout])

  useEffect(() => {
    if (state !== 'checking' || isShare) return
    api<Meta>('/meta').then((m) => { setMeta(m); setState('in') }).catch(() => setState('out'))
  }, [state, isShare])

  if (isShare)
    return (
      <Suspense fallback={<Spinner />}>
        <Routes>
          <Route path="/share/:token" element={<MenuShare />} />
          <Route path="*" element={<MenuShare />} />
        </Routes>
      </Suspense>
    )

  if (state === 'checking') return <Spinner />
  if (state === 'out' && miniMode) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-page p-4">
        <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 text-center shadow-card">
          <h1 className="text-lg font-extrabold text-ink">Сессия завершена</h1>
          <p className="mt-2 text-[13px] text-ink-secondary">Откройте приложение снова из кнопки в Telegram.</p>
          <Button className="mt-4 w-full" onClick={() => closeTelegramMiniApp()}>Закрыть</Button>
        </div>
      </div>
    )
  }
  if (state === 'out') return <Login onOk={(m) => { setMeta(m); setState('in') }} />
  return (
    <MetaCtx.Provider value={meta}>
      <ToastProvider>
        <Suspense fallback={<Spinner />}>
        <Routes>
          {/* Печать технологической карты живёт без Shell: лист А4 без интерфейса. */}
          <Route path="cost/card/:id/print" element={<CostCardPrint />} />
          <Route path="barista/*" element={<BaristaAdmin />} />
          <Route element={<Shell onLogout={logout} />}>
            <Route index element={<Today />} />
            <Route path="operations" element={<Operations />} />
            <Route path="customers" element={<Customers />} />
            <Route path="customers/:id" element={<CustomerCard />} />
            <Route path="menu" element={<Menu />} />
            <Route path="milk-schemes" element={<MilkSchemes />} />
            <Route path="preorders" element={<Preorders />} />
            <Route path="choice-schemes" element={<ChoiceSchemes />} />
            <Route path="cash" element={<Cash />} />
            <Route path="marketing" element={<Marketing />} />
            <Route path="home-sections" element={<HomeSections />} />
            <Route path="coffee-pass" element={<CoffeePass />} />
            <Route path="payment-methods" element={<PaymentMethods />} />
            <Route path="referrals" element={<Referrals />} />
            <Route path="loyalty" element={<Loyalty />} />
            <Route path="analytics" element={<Analytics2 />} />
            <Route path="analytics-v2" element={<LegacyAnalyticsRedirect />} />
            <Route path="compare" element={<LegacyCompareRedirect />} />
            <Route path="events" element={<BusinessEvents />} />
            <Route path="assistant" element={<Assistant />} />
            <Route path="griha" element={<GrihaControl />} />
            <Route path="system" element={<System />} />
            <Route path="help" element={<Help />} />
            <Route path="staff" element={<Staff />} />
            <Route path="timesheet" element={<Timesheet />} />
          <Route path="timesheet/settings" element={<TimesheetSettings />} />
            <Route path="payroll" element={<Payroll />} />
            <Route path="app-users" element={<AppUsers />} />
            <Route path="stock" element={<Stock />} />
            <Route path="cost" element={<Cost />} />
            <Route path="menu-pricing" element={<Stage3Tools />} />
            <Route path="techcard-coverage" element={<TechcardCoverage />} />
            <Route path="milk-proposals" element={<MilkProposals />} />
            <Route path="combos" element={<Combos />} />
            <Route path="menu-layouts" element={<MenuLayouts />} />
            <Route path="menu-layouts/:id" element={<MenuLayoutEditor />} />
            <Route path="purchases" element={<Purchases />} />
            <Route path="inventory" element={<Inventory />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
        </Suspense>
      </ToastProvider>
    </MetaCtx.Provider>
  )
}
