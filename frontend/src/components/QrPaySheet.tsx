import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Qr from './Qr'
import { useModalFocus } from '../lib/useModalFocus'
import { cancelQrPaymentSession, createQrPaymentSession, getQrPaymentSession, type QrPaymentSession } from '../lib/preorderApi'
import { formatPrice } from '../lib/menuModel'

export default function QrPaySheet({ open, storeId, amountRub, onClose }: { open: boolean; storeId: number; amountRub: number; onClose: () => void }) {
  const ref = useModalFocus(open, onClose)
  const [session, setSession] = useState<QrPaymentSession | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || !storeId || amountRub <= 0) return
    let alive = true
    setError(''); setSession(null)
    void createQrPaymentSession(storeId, amountRub).then((s) => { if (alive) { if (s) setSession(s); else setError('Не удалось создать QR для оплаты') } })
    return () => { alive = false }
  }, [open, storeId, amountRub])
  const token = session?.token ?? ''
  const status = session?.status ?? ''
  useEffect(() => {
    if (!open || !token || status !== 'pending') return
    const timer = setInterval(() => { void getQrPaymentSession(token).then((s) => { if (s) setSession(s) }) }, 3000)
    return () => clearInterval(timer)
  }, [open, token, status])
  useEffect(() => {
    if (open || !session || session.status !== 'pending') return
    void cancelQrPaymentSession(session.token).catch(() => undefined)
  }, [open, session])
  if (!open || typeof document === 'undefined') return null
  const statusLabel = session?.status === 'paid' ? 'Оплачено' : session?.status === 'expired' ? 'QR истёк' : session?.status === 'cancelled' ? 'Отменено' : 'Ожидает оплаты'
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end bg-ink/40" role="presentation" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Оплата по QR" onClick={(e) => e.stopPropagation()} className="w-full max-w-[520px] mx-auto bg-white rounded-t-[28px] px-4 pt-3 pb-5" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[22px] font-semibold text-ink">Оплата по QR</h2>
          <button type="button" onClick={onClose} className="min-h-11 px-3 text-ink-secondary underline">Закрыть</button>
        </div>
        <p className="mt-2 text-center text-[14px] text-ink-secondary">Покажите QR на кассе — оплата и лояльность применятся вместе.</p>
        {error && <p role="alert" className="mt-3 text-center text-sm text-bad">{error}</p>}
        {!session && !error && <p className="mt-4 text-center text-sm text-ink-secondary">Создаём QR…</p>}
        {session && (
          <>
            <div className="mt-3"><Qr value={session.qrPayload} size={300} alt="QR для оплаты" /></div>
            <div className="mt-2 text-center text-[18px] font-semibold text-ink">{formatPrice(session.amountRub)}</div>
            <div className="mt-1 text-center text-[13px] text-ink-secondary">{statusLabel}</div>
            {session.status === 'pending' && <button type="button" onClick={() => void cancelQrPaymentSession(session.token).then((s) => { if (s) setSession(s) })} className="mt-3 w-full text-center text-[13px] text-ink-secondary underline">Отменить QR</button>}
            {session.status === 'paid' && <button type="button" onClick={onClose} className="btn mt-3 w-full">Готово</button>}
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
