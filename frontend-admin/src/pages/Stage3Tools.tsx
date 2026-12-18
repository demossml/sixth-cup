import { useState } from 'react'
import { api, download } from '../api/client'
import { Badge, Button, Card, Field, Input, PageHeader, useToast } from '../ui/kit'
type Row = Record<string, unknown>
export default function Stage3Tools() {
  const toast = useToast()
  const [busy, setBusy] = useState('')
  const [productId, setProductId] = useState('')
  const [cardId, setCardId] = useState('')
  const [va, setVa] = useState(''); const [vb, setVb] = useState('')
  const [batchId, setBatchId] = useState('')
  const [bulkIds, setBulkIds] = useState(''); const [pct, setPct] = useState('5')
  const [preview, setPreview] = useState<Row | null>(null)
  const [passport, setPassport] = useState<Row | null>(null)
  const [history, setHistory] = useState<Row[]>([])
  const [diff, setDiff] = useState<Row | null>(null)
  const [health, setHealth] = useState<Row | null>(null)
  const [importText, setImportText] = useState(''); const [importToken, setImportToken] = useState(''); const [importPreview, setImportPreview] = useState<{ line: number; name: string; price: number; productId: number | null; oldPrice: number | null; newPrice: number | null; status: string }[]>([])
  const run = async (k: string, fn: () => Promise<void>) => { setBusy(k); try { await fn() } catch (e) { toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') } }
  const show = (v: unknown) => <pre className="mt-3 max-h-72 overflow-auto rounded-xl bg-surface-1 p-3 text-xs">{JSON.stringify(v, null, 2)}</pre>
  return (
    <section className="view is-active">
      <PageHeader title="Цены и паспорт" subtitle="Stage 3: история цен, импорт, паспорт товара и версии техкарт" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="font-semibold">Паспорт товара</div>
          <div className="mt-3 flex gap-2"><Field label="ID товара"><Input value={productId} onChange={(e) => setProductId(e.target.value)} inputMode="numeric" /></Field><Button className="self-end" loading={busy === 'passport'} onClick={() => void run('passport', async () => { setPassport(await api<Row>(`/products/${productId}/passport`)) })}>Открыть</Button></div>
          {passport && <div className="mt-2 flex flex-wrap gap-1">{((passport.warnings as string[]) ?? []).map((w) => <Badge key={w} tone="warn">{w}</Badge>)}</div>}
          {passport && show(passport)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">История цены</div>
          <div className="mt-3 flex gap-2"><Button loading={busy === 'history'} onClick={() => void run('history', async () => { const r = await api<{ rows: Row[] }>(`/products/${productId}/price-history`); setHistory(r.rows) })}>Загрузить историю</Button></div>
          {history.length > 0 && show(history)}
          <div className="mt-4 flex gap-2"><Field label="Batch ID"><Input value={batchId} onChange={(e) => setBatchId(e.target.value)} inputMode="numeric" /></Field><Button className="self-end" loading={busy === 'rollback'} onClick={() => void run('rollback', async () => { await api(`/products/price-batches/${batchId}/rollback`, { method: 'POST', body: { reason: 'UI rollback' } }); toast.push('Откат выполнен') })}>Откатить batch</Button></div>
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Массовое изменение цены</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2"><Field label="ID товаров (через запятую)"><Input value={bulkIds} onChange={(e) => setBulkIds(e.target.value)} /></Field><Field label="Процент"><Input value={pct} onChange={(e) => setPct(e.target.value)} inputMode="decimal" /></Field></div>
          <div className="mt-2 flex flex-wrap gap-2"><Button loading={busy === 'preview'} onClick={() => void run('preview', async () => { const ids = bulkIds.split(',').map((x) => Number(x.trim())).filter(Boolean); setPreview(await api<Row>('/products/bulk', { method: 'POST', body: { ids, patch: { pricePercent: Number(pct) }, dryRun: true } })) })}>Preview</Button><Button loading={busy === 'apply'} onClick={() => void run('apply', async () => { const ids = bulkIds.split(',').map((x) => Number(x.trim())).filter(Boolean); const r = await api<Row>('/products/bulk', { method: 'POST', body: { ids, patch: { pricePercent: Number(pct) }, dryRun: false } }); setBatchId(String(r.batchId ?? '')); setPreview(r); toast.push('Цены применены') })}>Применить</Button></div>
          {preview && show(preview)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Импорт прайса в каталог</div>
          <Field label="CSV: name;price;volume"><textarea className="mt-1 w-full rounded border border-line p-2 text-sm" rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} /></Field>
          <div className="mt-2 flex gap-2"><Button loading={busy === 'ipreview'} onClick={() => void run('ipreview', async () => { const r = await api<{ previewToken: string; rows: typeof importPreview }>('/products/price-import/preview', { method: 'POST', body: { text: importText } }); setImportPreview(r.rows); setImportToken(r.previewToken) })}>Preview импорта</Button><Button loading={busy === 'iapply'} onClick={() => void run('iapply', async () => { await api('/products/price-import/apply', { method: 'POST', body: { previewToken: importToken, reason: 'UI import' } }); toast.push('Импорт применён') })}>Применить ok-строки</Button></div>
          {importPreview.length > 0 && show(importPreview)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Техкарта: diff / rollback / export</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3"><Field label="ID карты"><Input value={cardId} onChange={(e) => setCardId(e.target.value)} inputMode="numeric" /></Field><Field label="Версия A"><Input value={va} onChange={(e) => setVa(e.target.value)} inputMode="numeric" /></Field><Field label="Версия B"><Input value={vb} onChange={(e) => setVb(e.target.value)} inputMode="numeric" /></Field></div>
          <div className="mt-2 flex flex-wrap gap-2"><Button loading={busy === 'diff'} onClick={() => void run('diff', async () => { setDiff(await api<Row>(`/cost/tech-cards/${cardId}/versions/${va}/diff/${vb}`)) })}>Сравнить</Button><Button loading={busy === 'rbv'} onClick={() => void run('rbv', async () => { await api(`/cost/tech-cards/${cardId}/versions/${va}/rollback`, { method: 'POST' }); toast.push('Версия откатана (создана новая)') })}>Откатить к A</Button><Button variant="secondary" onClick={() => void download(`/cost/tech-cards/${cardId}/export?versionId=${va}`, `techcard-${cardId}.csv`).catch((e) => toast.push(String(e.message ?? e), 'bad'))}>Экспорт CSV</Button></div>
          {diff && show(diff)}
        </Card>
        <Card className="p-4">
          <div className="font-semibold">Pricing health</div>
          <Button className="mt-3" loading={busy === 'health'} onClick={() => void run('health', async () => { setHealth(await api<Row>('/pricing/health')) })}>Проверить</Button>
          {health && show(health)}
        </Card>
      </div>
    </section>
  )
}
