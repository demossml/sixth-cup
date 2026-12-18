import { lazy, Suspense, useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { getJwt, setJwt } from './api'
import { getStored, removeStored } from './lib/storage'
import CardPage from './pages/CardPage'
import MenuPage from './pages/MenuPage'
import ProductPage from './pages/ProductPage'
import CartPage from './pages/CartPage'
import StorePickerPage from './pages/StorePickerPage'
import SearchPage from './pages/SearchPage'
import CategoryPage from './pages/CategoryPage'
import OnboardingPage from './pages/OnboardingPage'
import ProfilePage from './pages/ProfilePage'
import PromosPage from './pages/PromosPage'
import PromoPage from './pages/PromoPage'
import InvitePage from './pages/InvitePage'
import MorePage from './pages/MorePage'
import LegalPage from './pages/LegalPage'
import AboutPage from './pages/AboutPage'
import HistoryPage from './pages/HistoryPage'
import StoresPage from './pages/StoresPage'
import CardQrPage from './pages/CardQrPage'

const GamePage = lazy(() => import('./pages/GamePage'))

import { ensureGuest } from './lib/ensureGuest'
import { useApp } from './lib/app'
import InstallBanner from './components/InstallBanner'
import PwaUpdateBanner from './components/PwaUpdateBanner'
import MenuSheet from './components/menu/MenuSheet'
import { useSwipeUp } from './lib/useSwipeUp'
import { loadCart } from './lib/preorderApi'
import { BookOpen, Home, ShoppingBag, UserRound, type LucideIcon } from 'lucide-react'

function RequireSession() {
  const { sync } = useApp()
  const [ready, setReady] = useState(!!getJwt())
  const [fail, setFail] = useState<null | 'offline' | 'rate_limited'>(null)
  const [authExpired, setAuthExpired] = useState(false)
  // Онбординг показываем ДО создания карты: гость успевает ввести код приглашения,
  // а «брошенные» аккаунты не появляются у тех, кто закрыл приложение на первом экране.
  // Если карта уже есть (JWT), онбординг пройден: иначе `/` → `/onboarding` → `/`
  // зацикливаются при потерянном флаге (F-15 отправляет с онбординга на главную).
  const onboarded = Boolean(getStored('sc-onboarded')) || !!getJwt()

  // Новая карта: сразу синхронизируемся, чтобы QR появился без тапа «Получить карту».
  const onGuestReady = () => {
    setReady(true)
    // Если параллельно шёл «безавторизационный» sync, он вернёт 'noauth' — повторяем уже с токеном.
    void sync().then((r) => { if (r === 'noauth') void sync() })
  }

  useEffect(() => {
    const onExpired = () => { setJwt(null); removeStored('sc-onboarded'); setAuthExpired(true) }
    window.addEventListener('sc-auth-expired', onExpired)
    return () => window.removeEventListener('sc-auth-expired', onExpired)
  }, [])

  useEffect(() => {
    if (!onboarded) return
    if (getJwt()) {
      setReady(true)
      return
    }
    void ensureGuest().then((s) => {
      // Карта создана и при неизвестном коде — гость просто остаётся без реферера (плашка на титуле).
      if (s === 'ok' || s === 'invalid_invite') onGuestReady()
      else setFail(s === 'rate_limited' ? 'rate_limited' : 'offline')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (authExpired) return <Navigate to="/onboarding" replace />

  // Сначала онбординг: карта создаётся уже после него, чтобы код друга можно было ввести.
  if (!onboarded) return <Navigate to="/onboarding" replace />

  if (fail) {
    const limited = fail === 'rate_limited'
    return (
      <div className="max-w-[520px] mx-auto min-h-screen bg-page p-6 flex flex-col justify-center items-center text-center">
        <div className="w-28 h-28 rounded-3xl bg-white ring-1 ring-black/5 flex items-center justify-center mb-4">
          <img src="/logo-mark.png" alt="" className="w-24 h-24 object-contain" />
        </div>
        <h1 className="text-[21px] leading-7 font-semibold text-ink mb-2">
          {limited ? 'Слишком много попыток' : 'Нужен интернет один раз'}
        </h1>
        <p className="text-ink-secondary text-sm mb-4">
          {limited
            ? 'С этого адреса за последний час создано слишком много карт. Подождите несколько минут и нажмите «Повторить» — прогресс и приглашение не потеряются.'
            : 'Чтобы выдать карту лояльности, подключитесь к сети. Телефон и SMS не требуются.'}
        </p>
        <button
          type="button"
          className="btn max-w-[320px]"
          onClick={() => {
            setFail(null)
            void ensureGuest().then((s) => {
              if (s === 'ok' || s === 'invalid_invite') onGuestReady()
              else setFail(s === 'rate_limited' ? 'rate_limited' : 'offline')
            })
          }}
        >
          Повторить
        </button>
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="max-w-[520px] mx-auto min-h-screen bg-page flex flex-col items-center justify-center gap-3" role="status" aria-label="Открываем карту">
        <img src="/logo-mark.png" alt="" className="w-14 h-14 rounded-2xl" />
        <p className="text-[15px] font-semibold text-ink">Обновляем данные…</p>
        <p className="text-[13px] text-ink-secondary">Это займёт несколько секунд</p>
      </div>
    )
  }

  return <Outlet />
}

type NavEntry =
  | { kind: 'link'; to: string; end: boolean; label: string; Icon: LucideIcon }
  | { kind: 'sheet'; label: string; Icon: LucideIcon }

const NAV: NavEntry[] = [
  { kind: 'link', to: '/', end: true, label: 'Главная', Icon: Home },
  { kind: 'sheet', label: 'Меню', Icon: BookOpen },
  { kind: 'link', to: '/cart', end: true, label: 'Корзина', Icon: ShoppingBag },
  { kind: 'link', to: '/me', end: true, label: 'Профиль', Icon: UserRound },
]

function Layout() {
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [cartCount, setCartCount] = useState(0)
  // Drinkit: полное меню открывается свайпом вверх от нижнего края.
  useSwipeUp(() => setMenuOpen(true))

  useEffect(() => {
    const read = () => setCartCount(loadCart().reduce((s, l) => s + l.quantity, 0))
    read()
    window.addEventListener('sc-cart', read)
    return () => window.removeEventListener('sc-cart', read)
  }, [pathname])

  const tint = pathname === '/'
  return (
    <div className="app-frame">
      <div className={`app-sheet ${tint ? 'page-tint' : ''}`}>
        <Outlet />
        <PwaUpdateBanner />
        <InstallBanner variant="fixed" />
        <nav aria-label="Основное меню" className="nav-pill">
          {NAV.map((entry) => {
            if (entry.kind === 'sheet') {
              const Icon = entry.Icon
              return (
                <button
                  key={entry.label}
                  type="button"
                  onClick={() => setMenuOpen(true)}
                  className="nav-pill__tab"
                  aria-expanded={menuOpen}
                  aria-label={entry.label}
                >
                  <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )
            }
            const { to, end, label, Icon } = entry
            return (
              <NavLink
                key={to}
                to={to}
                end={end}
                aria-label={label}
                className={({ isActive }) => `nav-pill__tab${isActive ? ' is-active' : ''}`}
              >
                {({ isActive }) => (
                  <span className="relative">
                    <Icon size={24} strokeWidth={isActive ? 2.1 : 1.75} aria-hidden="true" />
                    {to === '/cart' && cartCount > 0 ? (
                      <span className="nav-pill__badge num" aria-hidden="true">{cartCount}</span>
                    ) : null}
                  </span>
                )}
              </NavLink>
            )
          })}
        </nav>
        <MenuSheet open={menuOpen} onClose={() => setMenuOpen(false)} />
      </div>
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      {/* Аудит F-15: у гостя с картой онбординг бессмысленен — сразу на главную. */}
      <Route path="/onboarding" element={getJwt() ? <Navigate to="/" replace /> : <OnboardingPage />} />
      <Route element={<RequireSession />}>
        <Route element={<Layout />}>
          {/* Главная — витрина Drinkit; карта лояльности переехала в /card и профиль. */}
          <Route path="/" element={<MenuPage />} />
          <Route path="/card" element={<CardPage />} />
          <Route path="/menu" element={<Navigate to="/" replace />} />
          <Route path="/catalog" element={<MenuPage catalog />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/menu/category/:id" element={<CategoryPage />} />
          {/* Лист товара открывается поверх меню: оно остаётся смонтированным,
              уезжает на scale(.94) и получает blur(6px) — как в эталоне §6.1. */}
          <Route
            path="/menu/:productId"
            element={
              <>
                <MenuPage />
                <ProductPage />
              </>
            }
          />
          <Route path="/cart" element={<CartPage />} />
          <Route path="/pick-store" element={<StorePickerPage />} />
          <Route path="/promos" element={<PromosPage />} />
          <Route path="/promo/:id" element={<PromoPage />} />
          <Route path="/me" element={<ProfilePage />} />
          <Route path="/invite" element={<InvitePage />} />
          <Route path="/more" element={<MorePage />} />
          <Route path="/legal" element={<LegalPage />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/stores" element={<StoresPage />} />
          <Route
            path="/game"
            element={
              <Suspense fallback={<div className="p-6 text-center text-ink-secondary">Загрузка…</div>}>
                <GamePage />
              </Suspense>
            }
          />
          <Route path="/card-qr" element={<CardQrPage />} />
        </Route>
      </Route>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
