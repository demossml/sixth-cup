import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { track } from '../lib/analytics'
import { deleteOrderTemplate, listOrderTemplates, renameOrderTemplate, revalidateOrderTemplate, saveCart, type OrderTemplate } from '../lib/preorderApi'

export default function OrderTemplates() {
  const nav = useNavigate()
  const [items, setItems] = useState<OrderTemplate[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    let alive = true
    void listOrderTemplates().then((rows) => { if (alive) setItems(rows) }).catch(() => {})
    return () => { alive = false }
  }, [])
  if (!items.length) return null
  const orderAgain = async (tpl: OrderTemplate) => {
    if (!tpl.cart?.length) { setNote('В шаблоне нет позиций'); return }
    const check = await revalidateOrderTemplate(tpl.id)
    if (!check.ok) { setNote(check.message || 'Заказ изменился — проверьте состав и цены'); return }
    track('repeat_order')
    saveCart(tpl.cart)
    nav('/cart')
  }
  return (
    <section className="card !mb-0 space-y-2">
      <h2 className="text-base font-semibold text-ink">Заказать снова</h2>
      <p className="text-sm text-ink-secondary">Любимые заказы и сохранённые корзины</p>
      <div className="space-y-1.5">
        {items.map((tpl) => (
          <div key={tpl.id} className="flex items-center justify-between gap-2 rounded-xl border border-line px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-ink">{tpl.name}</div>
              <div className="text-xs text-ink-secondary">{tpl.cart?.length ?? 0} поз.</div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button type="button" onClick={() => void orderAgain(tpl)} className="text-[13px] font-semibold text-brand underline">В корзину</button>
              <button type="button" onClick={() => { const name = window.prompt('Название любимого заказа', tpl.name)?.trim(); if (name) void renameOrderTemplate(tpl.id, name).then((n) => { if (n) setItems((prev) => prev.map((x) => x.id === tpl.id ? n : x)) }) }} className="text-[13px] text-ink-secondary underline">Переименовать</button>
              <button type="button" onClick={() => void deleteOrderTemplate(tpl.id).then((ok) => { if (ok) setItems((prev) => prev.filter((x) => x.id !== tpl.id)) })} className="text-[13px] text-ink-secondary underline">Удалить</button>
            </div>
          </div>
        ))}
      </div>
      {note && <p className="text-xs text-bad">{note}</p>}
    </section>
  )
}
