import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ru } from '../copy/ru'
import { ArrowLeft } from '../lib/icons'
import { hasRequisites, requisiteRows } from '../lib/legal'
import type { LegalPayload } from '../lib/legal'

type Content = { legal_loyalty?: string; legal_privacy?: string; seller_info?: string }

export default function LegalPage() {
  const [c, setC] = useState<Content>({})
  /** Реквизиты продавца из админки: структура + готовый текст (если юрлицо не заполнено). */
  const [legal, setLegal] = useState<LegalPayload | null>(null)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // Два запроса параллельно: текст программы/данных и реквизиты продавца (ст. 10 ЗоЗПП).
      const [contentRes, legalRes] = await Promise.allSettled([
        fetch('/api/public/content'),
        fetch('/api/public/legal'),
      ])
      if (cancelled) return
      try {
        if (contentRes.status === 'fulfilled' && contentRes.value.ok) {
          setC((await contentRes.value.json()) as Content)
        }
      } catch { /* offline fallbacks */ }
      try {
        if (legalRes.status === 'fulfilled' && legalRes.value.ok) {
          setLegal((await legalRes.value.json()) as LegalPayload)
        }
      } catch { /* старый бэкенд без /public/legal — покажем текст из content */ }
    })()
    return () => { cancelled = true }
  }, [])
  /** Реквизиты строками: ИНН/ОГРН видны сразу, контакты — ссылками (tel:, mailto:, сайт). */
  const sellerCard = (data: LegalPayload) => (
    <section className="card mb-3">
      <h2 className="mb-2 text-[15px] font-semibold text-ink">{ru.legal.seller}</h2>
      <dl className="space-y-1.5">
        {requisiteRows(data.seller).map((row) => (
          <div key={row.label} className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[13px] text-ink-secondary">{row.label}</dt>
            <dd className="min-w-0 text-right text-[13px] text-ink">
              {row.href
                ? <a href={row.href} className="text-brand underline-offset-2 underline" rel="noreferrer">{row.value}</a>
                : row.value}
            </dd>
          </div>
        ))}
      </dl>
      {data.text ? <p className="mt-2 text-[12px] leading-4 text-ink-secondary whitespace-pre-wrap">{data.text}</p> : null}
    </section>
  )
  const block = (title: string, body: string) => (
    <section className="card mb-3">
      <h2 className="text-[15px] font-semibold text-ink mb-2">{title}</h2>
      <p className="text-[14px] text-ink-secondary leading-5 whitespace-pre-wrap">{body}</p>
    </section>
  )
  return (
    <div className="pb-8">
      <header className="px-4 pb-3 flex items-center gap-2" style={{ paddingTop: 'max(1.25rem, env(safe-area-inset-top))' }}>
        <Link to="/more" className="text-brand p-1" aria-label="Назад"><ArrowLeft size={22} /></Link>
        <h1 className="text-[21px] font-semibold text-ink">{ru.legal.title}</h1>
      </header>
      <div className="px-4">
        {block(ru.legal.loyalty, c.legal_loyalty || ru.legal.fallbackLoyalty)}
        {block(ru.legal.privacy, c.legal_privacy || ru.legal.fallbackPrivacy)}
        {hasRequisites(legal?.seller) ? sellerCard(legal!) : block(ru.legal.seller, legal?.text || c.seller_info || ru.legal.fallbackSeller)}
      </div>
    </div>
  )
}
