import { useState } from 'react'
import { api } from '../../api/client'
import { useApi } from '../../api/useApi'
import { Button, Card, Field, Input, Select, useToast, Badge, ErrorBox } from '../../ui/kit'

type Row = Record<string, unknown>
const num = (v: string) => Number(v)

export default function Stage2Tab({ suppliers, items, stores }: {
  suppliers: { id: number; name: string }[]
  items: { id: number; name: string; unit: string }[]
  stores: { uuid: string; name: string }[]
}) {
  const toast = useToast()
  const flags = useApi<{ flags: { key: string; enabled: boolean; source: string }[] }>('/system/feature-flags')
  const stopList = useApi<{ rows: Row[] }>('/stop-list')
  const priceLists = useApi<{ rows: Row[] }>('/supplier-price-lists')
  const transfers = useApi<{ rows: Row[] }>('/stock/transfers')
  const [supplierId, setSupplierId] = useState('')
  const [storeUuid, setStoreUuid] = useState('')
  const [toStore, setToStore] = useState('')
  const [itemId, setItemId] = useState('')
  const [qty, setQty] = useState('1')
  const [priceRub, setPriceRub] = useState('')
  const [productId, setProductId] = useState('')
  const [reason, setReason] = useState('')
  const [invoiceId, setInvoiceId] = useState('')
  const [lineId, setLineId] = useState('')
  const [orderId, setOrderId] = useState('')
  const [orderInfo, setOrderInfo] = useState<Row | null>(null)
  const [csv, setCsv] = useState('')
  const [fileBase64, setFileBase64] = useState('')
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState('')

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    try { await fn() } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const enabled = (k: string) => flags.data?.flags.find((f) => f.key === k)?.enabled === true

  return (
    <div className="grid gap-4">
      <Card className="p-4">
        <div className="text-sm font-semibold">Флаги этапа 2</div>
        <div className="mt-2 flex flex-wrap gap-2">
          {(flags.data?.flags ?? []).filter((f) => f.key.includes('PROCUREMENT') || f.key.includes('STOCK_') || f.key.includes('INVENTORY') || f.key.includes('STOP_LIST') || f.key.includes('INVOICE_OCR')).map((f) => (
            <Badge key={f.key} tone={f.enabled ? 'ok' : 'neutral'}>{f.key}: {f.enabled ? 'вкл' : 'выкл'}</Badge>
          ))}
        </div>
        {flags.error && <ErrorBox message={flags.error} />}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="font-semibold">Прайс-лист поставщика</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="Поставщик"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Позиция"><Select value={itemId} onChange={(e) => setItemId(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}</Select></Field>
            <Field label="Цена, ₽"><Input value={priceRub} onChange={(e) => setPriceRub(e.target.value)} inputMode="decimal" /></Field>
            <Field label="Мин. кол-во"><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>
          </div>
          <Button className="mt-3" loading={busy === 'price'} onClick={() => void run('price', async () => {
            if (!supplierId || !itemId) throw new Error('Выберите поставщика и позицию')
            await api('/supplier-price-lists', { method: 'POST', body: { supplierId: num(supplierId), items: [{ stockItemId: num(itemId), qty: num(qty) || 1, priceKop: Math.round(num(priceRub) * 100) }] } })
            toast.push('Прайс-лист создан'); priceLists.reload()
          })}>Создать прайс</Button>
          <div className="mt-2 text-xs text-ink-tertiary">Прайсов: {priceLists.data?.rows.length ?? 0} · флаг: {enabled('FEATURE_PROCUREMENT_PRICE_LISTS') ? 'вкл' : 'выкл'}</div>
        </Card>

        <Card className="p-4">
          <div className="font-semibold">Stop-list</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="ID товара"><Input value={productId} onChange={(e) => setProductId(e.target.value)} inputMode="numeric" /></Field>
            <Field label="Точка"><Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}><option value="">Общий</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
            <Field label="Причина"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </div>
          <div className="mt-3 flex gap-2">
            <Button loading={busy === 'stop'} onClick={() => void run('stop', async () => {
              await api('/stop-list', { method: 'POST', body: { productId: num(productId), storeUuid: storeUuid || null, reason } }); toast.push('Товар на stop-list'); stopList.reload()
            })}>Добавить</Button>
            <Button variant="secondary" onClick={() => stopList.reload()}>Обновить</Button>
          </div>
          <div className="mt-2 text-xs text-ink-tertiary">Активных: {stopList.data?.rows.length ?? 0} · флаг: {enabled('FEATURE_STOP_LIST') ? 'вкл' : 'выкл'}</div>
          {(stopList.data?.rows ?? []).slice(0, 5).map((r) => (
            <div key={String(r.id)} className="mt-2 flex items-center justify-between rounded border border-line p-2 text-xs">
              <span>#{String(r.id)} товар {String(r.product_id)} · {String(r.reason)}</span>
              <button className="text-brand" onClick={() => void run(`cancel-${String(r.id)}`, async () => { await api(`/stop-list/${String(r.id)}/cancel`, { method: 'POST' }); stopList.reload() })}>снять</button>
            </div>
          ))}
        </Card>

        <Card className="p-4">
          <div className="font-semibold">Частичная приёмка</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <Field label="ID накладной"><Input value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} inputMode="numeric" /></Field>
            <Field label="ID строки"><Input value={lineId} onChange={(e) => setLineId(e.target.value)} inputMode="numeric" /></Field>
            <Field label="Кол-во"><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>
          </div>
          <Button className="mt-3" loading={busy === 'accept'} onClick={() => void run('accept', async () => {
            await api(`/purchases/invoices/${invoiceId}/acceptances`, { method: 'POST', body: { lines: [{ invoiceLineId: num(lineId), qty: num(qty) }] } }); toast.push('Приёмка проведена')
          })}>Принять</Button>
          <div className="mt-2 text-xs text-ink-tertiary">Флаг: {enabled('FEATURE_PROCUREMENT_PARTIAL_RECEIPT') ? 'вкл' : 'выкл'}</div>
        </Card>

        <Card className="p-4">
          <div className="font-semibold">Заказ поставщику: остатки</div>
          <div className="mt-3 flex gap-2"><Field label="ID заказа"><Input value={orderId} onChange={(e) => setOrderId(e.target.value)} inputMode="numeric" /></Field><Button className="self-end" loading={busy === 'order'} onClick={() => void run('order', async () => { const r = await api<Row>(`/purchases/orders/${orderId}/remaining`); setOrderInfo(r) })}>Показать</Button></div>
          {orderInfo && <pre className="mt-3 max-h-40 overflow-auto rounded bg-surface-1 p-2 text-xs">{JSON.stringify(orderInfo, null, 2)}</pre>}
        </Card>

        <Card className="p-4">
          <div className="font-semibold">Перемещение между точками</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="Из точки"><Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}><option value="">—</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
            <Field label="В точку"><Select value={toStore} onChange={(e) => setToStore(e.target.value)}><option value="">—</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
            <Field label="Позиция"><Select value={itemId} onChange={(e) => setItemId(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select></Field>
            <Field label="Кол-во"><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>
          </div>
          <Button className="mt-3" loading={busy === 'transfer'} onClick={() => void run('transfer', async () => {
            const res = await api<{ id: number }>('/stock/transfers', { method: 'POST', body: { fromStoreUuid: storeUuid, toStoreUuid: toStore, lines: [{ stockItemId: num(itemId), qty: num(qty) }] } })
            await api(`/stock/transfers/${res.id}/post`, { method: 'POST' }); toast.push('Перемещение проведено'); transfers.reload()
          })}>Создать и провести</Button>
          <div className="mt-2 text-xs text-ink-tertiary">Флаг: {enabled('FEATURE_STOCK_TRANSFERS') ? 'вкл' : 'выкл'}</div>
        </Card>

        <Card className="p-4">
          <div className="font-semibold">Акт списания</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <Field label="Точка"><Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}><option value="">Общий</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
            <Field label="Позиция"><Select value={itemId} onChange={(e) => setItemId(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select></Field>
            <Field label="Кол-во"><Input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" /></Field>
            <Field label="Причина"><Select value={reason} onChange={(e) => setReason(e.target.value)}><option value="other">other</option><option value="spoilage">spoilage</option><option value="expired">expired</option><option value="tasting">tasting</option></Select></Field>
          </div>
          <Button className="mt-3" loading={busy === 'writeoff'} onClick={() => void run('writeoff', async () => {
            const res = await api<{ writeoffId: number }>('/stock/writeoffs/draft', { method: 'POST', body: { storeUuid: storeUuid || null, reason: reason || 'other', lines: [{ stockItemId: num(itemId), qty: num(qty) }] } })
            await api(`/stock/writeoffs/${res.writeoffId}/post`, { method: 'POST' }); toast.push('Списание проведено')
          })}>Создать и провести</Button>
          <div className="mt-2 text-xs text-ink-tertiary">Флаг: {enabled('FEATURE_STOCK_WRITEOFF_ACTS') ? 'вкл' : 'выкл'}</div>
        </Card>

        <Card className="p-4 lg:col-span-2">
          <div className="font-semibold">Импорт накладной (CSV или файл через OCR worker)</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="Поставщик"><Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Точка"><Select value={storeUuid} onChange={(e) => setStoreUuid(e.target.value)}><option value="">Общий</option>{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select></Field>
          </div>
          <Field label="CSV: name;qty;price"><textarea className="mt-1 w-full rounded border border-line p-2 text-sm" rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} /></Field>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button loading={busy === 'csv'} onClick={() => void run('csv', async () => {
              await api('/purchases/invoices/import-csv', { method: 'POST', body: { supplierId: num(supplierId), storeUuid: storeUuid || null, text: csv } }); toast.push('Черновик из CSV создан')
            })}>Создать из CSV</Button>
            <input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; setFileName(f.name); const rd = new FileReader(); rd.onload = () => setFileBase64(String(rd.result).replace(/^data:[^,]*,/, '')); rd.readAsDataURL(f) }} />
            <Button loading={busy === 'doc'} disabled={!fileBase64} onClick={() => void run('doc', async () => {
              await api('/purchases/invoices/import-document', { method: 'POST', body: { supplierId: num(supplierId), storeUuid: storeUuid || null, fileBase64, filename: fileName } }); toast.push('Черновик из документа создан')
            })}>Импорт файла</Button>
          </div>
          <div className="mt-2 text-xs text-ink-tertiary">Флаг: {enabled('FEATURE_INVOICE_OCR') ? 'вкл' : 'выкл'}</div>
        </Card>
      </div>
    </div>
  )
}
