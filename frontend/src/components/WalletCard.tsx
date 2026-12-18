import { useEffect, useState } from 'react'
import { getGoogleWalletUrl, getWalletStatus } from '../lib/preorderApi'
export default function WalletCard() {
  const [st, setSt] = useState<{ google: boolean; apple: boolean } | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { void getWalletStatus().then(setSt) }, [])
  if (!st || (!st.google && !st.apple)) return null
  return (
    <section className="card space-y-2">
      <h2 className="text-base font-semibold text-ink">Wallet</h2>
      {st.google && (
        <button type="button" className="btn w-full" onClick={async () => {
          const url = await getGoogleWalletUrl()
          if (url) window.location.assign(url)
          else setErr('Не удалось открыть Google Wallet')
        }}>Добавить карту в Google Wallet</button>
      )}
      {err && <p className="text-sm text-bad">{err}</p>}
    </section>
  )
}
