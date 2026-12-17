import { useState } from 'react'
import { api } from '../../api/client'
import { useApi } from '../../api/useApi'
import { Button, Card, Field, Input, Select, useToast, Badge, ErrorBox } from '../../ui/kit'
type Row = Record<string, unknown>
const num = (v: string) => Number(v)
export default function Stage2Tab({ suppliers, items, stores }: {
  suppliers: { id: number; name: string }[]; items: { id: number; name: string; unit: string }[]; stores: { uuid: string; name: string }[]
}) {
  const toast = useToast()
  const flags = useApi<{ flags: { key: string; enabled: boolean; source: string }[] }>('/system/feature-flags')
  const stopList = useApi<{ rows: Row[] }>('/stop-list')
  const priceLists = useApi<{ lists: Row[] }>('/supplier-price-lists')
  const transfers = useApi<{ rows: Row[] }>('/stock/transfers')
  const [busy, setBusy] = useState('')
  // separate state per form
  const [plSupplier, setPlSupplier] = useState(''); const [plItem, setPlItem] = useState(''); const [plMin, setPlMin] = useState('1'); const [plPrice, setPlPrice] = useState('')
  const [stProduct, setStProduct] = useState(''); const [stStore, setStStore] = useState(''); const [stReason, setStReason] = useState('')
  const [acInvoice, setAcInvoice] = useState(''); const [acLine, setAcLine] = useState(''); const [acQty, setAcQty] = useState('1')
  const [ordId, setOrdId] = useState(''); const [ordInfo, setOrdInfo] = useState<Row | null>(null)
  const [trFrom, setTrFrom] = useState(''); const [trTo, setTrTo] = useState(''); const [trItem, setTrItem] = useState(''); const [trQty, setTrQty] = useState('1')
  const [woStore, setWoStore] = useState(''); const [woItem, setWoItem] = useState(''); const [woQty, setWoQty] = useState('1'); const [woReason, setWoReason] = useState('other')
  const [imSupplier, setImSupplier] = useState(''); const [imStore, setImStore] = useState(''); const [csv, setCsv] = useState(''); const [fileBase64, setFileBase64] = useState(''); const [fileName, setFileName] = useState('')
  const run = async (key: string, fn: () => Promise<void>) => { setBusy(key); try { await fn() } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') } }
  const enabled = (k: string) => flags.data?.flags.find((f) => f.key === k)?.enabled === true
  const itemById = (id: string) => items.find((i) => String(i.id) === id)
  const storeOptions = (v: string, set: (v: string) => void, allowEmpty = true) => (
    <Select value={v} onChange={(e) => set(e.target.value)}>{allowEmpty && <option value="">—</option>}{stores.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}</Select>
  )
  return (
    <div className="grid gap-4">
      <Card className="p-4">
        <div className="text-sm font-semibold">Флаги этапа 2</div>
        <div className="mt-2 flex flex-wrap gap-2">{(flags.data?.flags ?? []).filter((f) => /PROCUREMENT|STOCK_|INVENTORY|STOP_LIST|INVOICE_OCR/.test(f.key)).map((f) => <Badge key={f.key} tone={f.enabled ? 'ok' : 'neutral'}>{f.key}: {f.enabled ? 'вкл' : 'выкл'}</Badge>)}</div>
        {flags.error && <ErrorBox message={flags.error} />}
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="font-semibold">Прайс-лист поставщика</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="Поставщик"><Select value={plSupplier} onChange={(e) => setPlSupplier(e.target.value)}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Позиция"><Select value={plItem} onChange={(e) => setPlItem(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}</Select></Field>
            <Field label="Цена, ₽"><Input value={plPrice} onChange={(e) => setPlPrice(e.target.value)} inputMode="decimal" /></Field>
            <Field label="Мин. кол-во"><Input value={plMin} onChange={(e) => setPlMin(e.target.value)} inputMode="decimal" /></Field>
          </div>
          <Button className="mt-3" loading={busy === 'price'} onClick={() => void run('price', async () => {
            const item = itemById(plItem); if (!plSupplier || !item) throw new Error('Выберите поставщика и позицию')
            await api('/supplier-price-lists', { method: 'POST', body: { supplierId: num(plSupplier), items: [{ stockItemId: item.id, itemName: item.name, unit: item.unit, minQty: num(plMin) || 1, priceKop: Math.round(num(plPrice) * 100) }] } })
            toast.push('Прайс-лист создан'); priceLists.reload()
          })}>Создать прайс</Button>
          <div className="mt-2 text-xs text-ink-tertiary">Прайсов: {priceLists.data?.lists.length ?? 0} · флаг: {enabled('FEATURE_PROCUREMENT_PRICE_LISTS') ? 'вкл' : 'выкл'}</div>
          {(priceLists.data?.lists ?? []).slice(0, 5).map((r) => <div key={String(r.id)} className="mt-1 text-xs">#{String(r.id)} · поставщик {String(r.supplierId)}</div>)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Stop-list</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Field label="ID товара"><Input value={stProduct} onChange={(e) => setStProduct(e.target.value)} inputMode="numeric" /></Field>
            <Field label="Точка">{storeOptions(stStore, setStStore)}</Field>
            <Field label="Причина"><Input value={stReason} onChange={(e) => setStReason(e.target.value)} /></Field>
          </div>
          <div className="mt-3 flex gap-2"><Button loading={busy === 'stop'} onClick={() => void run('stop', async () => { await api('/stop-list', { method: 'POST', body: { productId: num(stProduct), storeUuid: stStore || null, reason: stReason } }); toast.push('Товар на stop-list'); stopList.reload() })}>Добавить</Button><Button variant="secondary" onClick={() => stopList.reload()}>Обновить</Button></div>
          <div className="mt-2 text-xs text-ink-tertiary">Активных: {stopList.data?.rows.length ?? 0} · флаг: {enabled('FEATURE_STOP_LIST') ? 'вкл' : 'выкл'}</div>
          {(stopList.data?.rows ?? []).slice(0, 5).map((r) => <div key={String(r.id)} className="mt-2 flex items-center justify-between rounded border border-line p-2 text-xs"><span>#{String(r.id)} товар {String(r.productId)} · {String(r.reason)}</span><button className="text-brand" onClick={() => void run(`cancel-${String(r.id)}`, async () => { await api(`/stop-list/${String(r.id)}/cancel`, { method: 'POST' }); stopList.reload() })}>снять</button></div>)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Частичная приёмка</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3"><Field label="ID накладной"><Input value={acInvoice} onChange={(e) => setAcInvoice(e.target.value)} inputMode="numeric" /></Field><Field label="ID строки"><Input value={acLine} onChange={(e) => setAcLine(e.target.value)} inputMode="numeric" /></Field><Field label="Кол-во"><Input value={acQty} onChange={(e) => setAcQty(e.target.value)} inputMode="decimal" /></Field></div>
          <Button className="mt-3" loading={busy === 'accept'} onClick={() => void run('accept', async () => { await api(`/purchases/invoices/${acInvoice}/acceptances`, { method: 'POST', body: { lines: [{ invoiceLineId: num(acLine), qty: num(acQty) }] } }); toast.push('Приёмка проведена') })}>Принять</Button>
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Заказ поставщику: остатки</div>
          <div className="mt-3 flex gap-2"><Field label="ID заказа"><Input value={ordId} onChange={(e) => setOrdId(e.target.value)} inputMode="numeric" /></Field><Button className="self-end" loading={busy === 'order'} onClick={() => void run('order', async () => { setOrdInfo(await api<Row>(`/purchases/orders/${ordId}/remaining`)) })}>Показать</Button></div>
          {ordInfo && <pre className="mt-3 max-h-40 overflow-auto rounded bg-surface-1 p-2 text-xs">{JSON.stringify(ordInfo, null, 2)}</pre>}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Перемещение между точками</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2"><Field label="Из точки">{storeOptions(trFrom, setTrFrom)}</Field><Field label="В точку">{storeOptions(trTo, setTrTo)}</Field><Field label="Позиция"><Select value={trItem} onChange={(e) => setTrItem(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select></Field><Field label="Кол-во"><Input value={trQty} onChange={(e) => setTrQty(e.target.value)} inputMode="decimal" /></Field></div>
          <Button className="mt-3" loading={busy === 'transfer'} onClick={() => void run('transfer', async () => { const res = await api<{ transferId: number }>('/stock/transfers', { method: 'POST', body: { fromStoreUuid: trFrom, toStoreUuid: trTo, lines: [{ stockItemId: num(trItem), qty: num(trQty) }] } }); await api(`/stock/transfers/${res.transferId}/post`, { method: 'POST' }); toast.push('Перемещение проведено'); transfers.reload() })}>Создать и провести</Button>
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Акт списания</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3"><Field label="Точка">{storeOptions(woStore, setWoStore, true)}</Field><Field label="Позиция"><Select value={woItem} onChange={(e) => setWoItem(e.target.value)}><option value="">—</option>{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select></Field><Field label="Кол-во"><Input value={woQty} onChange={(e) => setWoQty(e.target.value)} inputMode="decimal" /></Field><Field label="Причина"><Select value={woReason} onChange={(e) => setWoReason(e.target.value)}><option value="other">other</option><option value="spoilage">spoilage</option><option value="expired">expired</option><option value="tasting">tasting</option></Select></Field></div>
          <Button className="mt-3" loading={busy === 'writeoff'} onClick={() => void run('writeoff', async () => { const res = await api<{ writeoffId: number }>('/stock/writeoffs/draft', { method: 'POST', body: { storeUuid: woStore || null, reason: woReason, lines: [{ stockItemId: num(woItem), qty: num(woQty) }] } }); await api(`/stock/writeoffs/${res.writeoffId}/post`, { method: 'POST' }); toast.push('Списание проведено') })}>Создать и провести</Button>
        </Card>
        <Card className="p-4 lg:col-span-2">
          <div className="font-semibold">Импорт накладной (CSV или файл через OCR worker)</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2"><Field label="Поставщик"><Select value={imSupplier} onChange={(e) => setImSupplier(e.target.value)}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field><Field label="Точка">{storeOptions(imStore, setImStore, true)}</Field></div>
          <Field label="CSV: name;qty;price"><textarea className="mt-1 w-full rounded border border-line p-2 text-sm" rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} /></Field>
          <div className="mt-2 flex flex-wrap items-center gap-2"><Button loading={busy === 'csv'} onClick={() => void run('csv', async () => { await api('/purchases/invoices/import-csv', { method: 'POST', body: { supplierId: num(imSupplier), storeUuid: imStore || null, text: csv } }); toast.push('Черновик из CSV создан') })}>Создать из CSV</Button><input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; setFileName(f.name); const rd = new FileReader(); rd.onload = () => setFileBase64(String(rd.result).replace(/^data:[^,]*,/, '')); rd.readAsDataURL(f) }} /><Button loading={busy === 'doc'} disabled={!fileBase64} onClick={() => void run('doc', async () => { await api('/purchases/invoices/import-document', { method: 'POST', body: { supplierId: num(imSupplier), storeUuid: imStore || null, fileBase64, filename: fileName } }); toast.push('Черновик из документа создан') })}>Импорт файла</Button></div>
        </Card>
      </div>
    </div>
  )
}
