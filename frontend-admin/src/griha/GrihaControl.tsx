import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity, AlertTriangle, Bot, Brain, Check, ChevronRight, Database, KeyRound,
  MessageSquare, RefreshCw, ShieldCheck, SlidersHorizontal, Sparkles, Trash2, Wifi,
} from 'lucide-react'
import { api } from '../api/client'
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, Select, Skeleton, Tabs, useToast } from '../ui/kit'
import type { Tone } from '../ui/kit'
import './griha.css'

type Tab = 'overview' | 'settings' | 'memory' | 'more'

type AssistantStyle = { tone: string; length: string; language: string; emoji: string; address: string }
type Settings = {
  revision: string
  provider: string
  model: string
  models: { main?: { provider: string; model: string }; vision?: { provider: string; model: string }; learning?: { provider: string; model: string } }
  aclMode: 'open' | 'closed'
  ownerUserId: string | null
  profile: string | null
  style: AssistantStyle
  documents: { provider: 'stub' | 'vision'; defaultCurrency: string }
  secrets: { providerApiKeyConfigured: boolean; telegramBotTokenConfigured: boolean; adminApiKeyConfigured: boolean; visionApiKeyConfigured: boolean; learningApiKeyConfigured: boolean }
}
type Proposal = { id: string; title: string; status: string; createdAt: string; summary?: string; risk?: string }
type Approval = { id: string; action: string; status: string; target?: string; userId: string; createdAt: string }
type Group = { chatId: string; title: string | null; chatType: string; status: string; visibilityMode: string; scenario?: string }
type MemoryItem = { id: string; chatId: string; kind: string; text: string; status: string; owner?: string; dueAt?: string; confidence: number; updatedAt: string }
type Diagnostics = { ok: boolean; configDir: string; node: string; checks: Array<{ id: string; label: string; ok: boolean; detail?: string }>; files: Record<string, boolean> }
type AuditEntry = { at: string; actor: string; changed: string[]; before: Record<string, unknown>; after: Record<string, unknown> }
type Status = { environment?: unknown; configDir?: string; backends?: Record<string, unknown>; pendingUpdate?: unknown }
type Usage = { providerId: string; model: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number; updatedAt: string }

const PROVIDERS = ['deepseek', 'openai', 'anthropic', 'openrouter', 'google', 'xai', 'custom']
const TONES: Array<[string, string]> = [['friendly', 'Дружелюбно'], ['neutral', 'Нейтрально'], ['business', 'По-деловому']]
const LENGTHS: Array<[string, string]> = [['short', 'Кратко'], ['balanced', 'Сбалансированно'], ['detailed', 'Подробно']]
const EMOJIS: Array<[string, string]> = [['none', 'Без эмодзи'], ['low', 'Немного'], ['normal', 'Обычно']]
const ADDRESSES: Array<[string, string]> = [['you', 'На «ты»'], ['formal', 'На «вы»']]
const LANGS: Array<[string, string]> = [['auto', 'Авто'], ['ru', 'Русский'], ['en', 'English']]
const VISIBILITY: Record<string, string> = { mentions_only: 'Только по упоминанию', shared_group: 'Общая группа', archive_only: 'Только архив' }
const MEMORY_KIND: Record<string, string> = { decision: 'Решение', question: 'Вопрос', follow_up: 'Фоллоу-ап', note: 'Заметка' }
const MEMORY_STATUS: Record<string, string> = { confirmed: 'Подтверждено', candidate: 'Кандидат', open: 'Открыто', answered: 'Отвечено', done: 'Готово', cancelled: 'Отменено', superseded: 'Забыто' }

function stylePreview(style: AssistantStyle): string {
  const hello = style.address === 'formal' ? 'Здравствуйте!' : 'Привет!'
  const body =
    style.length === 'short'
      ? 'Сегодня выручка 42 800 ₽ — на 8% выше вчерашнего дня.'
      : style.length === 'detailed'
        ? 'Сегодня выручка 42 800 ₽ — на 8% выше вчерашнего дня. Рост дали утренние продажи и два новых комбо; средний чек вырос на 34 ₽.'
        : 'Сегодня выручка 42 800 ₽ — на 8% выше вчерашнего дня.'
  const emoji = style.emoji === 'none' ? '' : style.emoji === 'low' ? ' 🙂' : ' ☕✨'
  return `${hello} ${body}${emoji}`
}

function Kpi({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: Tone }) {
  const color = tone === 'bad' ? 'var(--c-fg-red)' : tone === 'warn' ? 'var(--c-fg-warn)' : 'var(--c-fg-ink)'
  return (
    <div className="gr-kpi">
      <span className="gr-kpi__label">{label}</span>
      <strong className="gr-kpi__value" style={{ color }}>{value}</strong>
      {hint && <span className="gr-kpi__hint">{hint}</span>}
    </div>
  )
}

function Row({ icon, title, hint, children }: { icon?: React.ReactNode; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="gr-row">
      <div className="gr-row__main">
        {icon && <span className="gr-row__icon">{icon}</span>}
        <div>
          <div className="gr-row__title">{title}</div>
          {hint && <div className="gr-row__hint">{hint}</div>}
        </div>
      </div>
      <div className="gr-row__control">{children}</div>
    </div>
  )
}

export default function GrihaControl() {
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('overview')
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [settings, setSettings] = useState<Settings | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [usage, setUsage] = useState<Usage[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [memory, setMemory] = useState<MemoryItem[]>([])
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null)
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [providerDraft, setProviderDraft] = useState('')
  const [ownerInput, setOwnerInput] = useState('')

  const loadCore = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const [sRes, stRes, pRes, aRes, uRes] = await Promise.all([
        api<{ settings: Settings }>('/griha/settings'),
        api<Status>('/griha/status').catch(() => null),
        api<{ proposals: Proposal[] }>('/griha/proposals').catch(() => ({ proposals: [] })),
        api<{ approvals: Approval[] }>('/griha/approvals').catch(() => ({ approvals: [] })),
        api<{ usage: Usage[] }>('/griha/usage').catch(() => ({ usage: [] })),
      ])
      setSettings(sRes.settings)
      setProviderDraft(sRes.settings.provider)
      setOwnerInput(sRes.settings.ownerUserId ?? '')
      setStatus(stRes)
      setProposals(pRes.proposals ?? [])
      setApprovals(aRes.approvals ?? [])
      setUsage(uRes.usage ?? [])
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Не удалось загрузить настройки Гриши')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadMemory = useCallback(async () => {
    try {
      const r = await api<{ items: MemoryItem[] }>('/griha/memory')
      setMemory(r.items ?? [])
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка памяти', 'bad')
    }
  }, [toast])

  const loadMore = useCallback(async () => {
    try {
      const [g, d, au] = await Promise.all([
        api<{ groups: Group[] }>('/griha/groups').catch(() => ({ groups: [] })),
        api<{ diagnostics: Diagnostics }>('/griha/diagnostics').catch(() => ({ diagnostics: null })),
        api<{ entries: AuditEntry[] }>('/griha/settings/audit').catch(() => ({ entries: [] })),
      ])
      setGroups(g.groups ?? [])
      setDiagnostics(d.diagnostics ?? null)
      setAudit(au.entries ?? [])
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка загрузки', 'bad')
    }
  }, [toast])

  useEffect(() => { void loadCore() }, [loadCore])
  useEffect(() => { if (tab === 'memory') void loadMemory() }, [tab, loadMemory])
  useEffect(() => { if (tab === 'more') void loadMore() }, [tab, loadMore])

  const patch = useCallback(async (body: Record<string, unknown>, label: string) => {
    if (!settings) return
    setBusy(label)
    try {
      const r = await api<{ settings: Settings; changed: string[]; restartRequired: boolean; restartKeys: string[] }>('/griha/settings', {
        method: 'PATCH',
        body: { ...body, revision: settings.revision },
      })
      setSettings(r.settings)
      setProviderDraft(r.settings.provider)
      setOwnerInput(r.settings.ownerUserId ?? '')
      if (r.changed.length === 0) toast.push('Без изменений', 'neutral')
      else if (r.restartRequired) toast.push('Сохранено. Изменение начнёт работать после перезапуска Гриши', 'neutral')
      else toast.push('Сохранено')
      if (r.restartRequired) {
        const note = document.getElementById('gr-restart-note')
        note?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Не удалось сохранить', 'bad')
    } finally {
      setBusy(null)
    }
  }, [settings, toast])

  const saveStyle = (partial: Partial<AssistantStyle>) => {
    if (!settings) return
    void patch({ style: partial }, 'style')
  }

  const decideProposal = async (id: string, action: 'approve' | 'reject') => {
    setBusy(`proposal-${id}`)
    try {
      await api(`/griha/proposals/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: {} })
      setProposals((prev) => prev.filter((p) => p.id !== id))
      toast.push(action === 'approve' ? 'Предложение принято' : 'Предложение отклонено')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(null)
    }
  }

  const forgetMemory = async (id: string) => {
    setBusy(`memory-${id}`)
    try {
      await api(`/griha/memory/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: 'superseded' } })
      setMemory((prev) => prev.filter((m) => m.id !== id))
      toast.push('Забыто')
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Ошибка', 'bad')
    } finally {
      setBusy(null)
    }
  }

  const pendingProposals = proposals.filter((p) => p.status === 'pending')
  const pendingApprovals = approvals.filter((a) => a.status === 'pending')
  const totalCost = usage.reduce((sum, u) => sum + (Number.isFinite(u.costUsd) ? u.costUsd : 0), 0)
  const totalCalls = usage.reduce((sum, u) => sum + (Number.isFinite(u.calls) ? u.calls : 0), 0)
  const preview = useMemo(() => (settings ? stylePreview(settings.style) : ''), [settings])

  if (loading && !settings) {
    return (
      <div className="gr-page">
        <PageHeader title="Пульт Гриши" subtitle="Загрузка настроек…" />
        <Skeleton style={{ height: 180, borderRadius: 24 }} />
        <div className="gr-grid" style={{ marginTop: 12 }}>
          <Skeleton style={{ height: 96, borderRadius: 18 }} />
          <Skeleton style={{ height: 96, borderRadius: 18 }} />
        </div>
      </div>
    )
  }
  if (err && !settings) {
    return (
      <div className="gr-page">
        <PageHeader title="Пульт Гриши" subtitle="Управление ассистентом" />
        <ErrorBox message={err} onRetry={() => void loadCore()} />
        <Card className="mt-3">
          <div className="gr-empty">
            <Bot size={26} />
            <b>Как включить пульт</b>
            <span>На сервере должны быть заданы <code>GRIHA_API_URL</code> и <code>GRIHA_API_KEY</code>, а control API Гриши — запущен. После этого обновите страницу.</span>
          </div>
        </Card>
      </div>
    )
  }
  if (!settings) return null

  return (
    <div className="gr-page">
      <PageHeader
        title="Пульт Гриши"
        subtitle="Настройки ассистента, память и диагностика — без .env и консоли."
        actions={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} loading={loading} onClick={() => void loadCore()}>Обновить</Button>}
      />

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        items={[
          { key: 'overview', label: 'Обзор' },
          { key: 'settings', label: 'Настройки' },
          { key: 'memory', label: 'Память', count: memory.length || null },
          { key: 'more', label: 'Ещё' },
        ]}
      />

      {tab === 'overview' && (
        <div className="gr-stack">
          <section className="gr-hero">
            <div className="gr-hero__top">
              <div className="gr-hero__id">
                <span className="gr-hero__avatar"><Bot size={22} /></span>
                <div>
                  <div className="gr-hero__name">Гриша <span className="gr-hero__dot" /> <span className="gr-hero__online">на связи</span></div>
                  <div className="gr-hero__sub">{settings.provider} · {settings.model}</div>
                </div>
              </div>
              <Badge tone={settings.aclMode === 'closed' ? 'ok' : 'warn'}>{settings.aclMode === 'closed' ? 'доступ закрыт' : 'ACL открыт'}</Badge>
            </div>
            <div className="gr-hero__stats">
              <div><b>{pendingProposals.length}</b><span>предложений</span></div>
              <div><b>{pendingApprovals.length}</b><span>подтверждений</span></div>
              <div><b>{totalCalls}</b><span>вызовов</span></div>
              <div><b>${totalCost.toFixed(2)}</b><span>расход</span></div>
            </div>
            <div className="gr-hero__glow" aria-hidden />
          </section>

          <div className="gr-grid">
            <Card className="gr-action-card">
              <div className="gr-action-card__head"><Sparkles size={18} /><span>Быстрые действия</span></div>
              <button type="button" className="gr-action" onClick={() => setTab('settings')}>
                <span><SlidersHorizontal size={16} /> Настроить характер и доступ</span><ChevronRight size={16} />
              </button>
              <button type="button" className="gr-action" onClick={() => { setTab('more'); void loadMore() }}>
                <span><Activity size={16} /> Проверить диагностику</span><ChevronRight size={16} />
              </button>
              <button type="button" className="gr-action" onClick={() => { setTab('memory'); void loadMemory() }}>
                <span><Brain size={16} /> Что помнит Гриша</span><ChevronRight size={16} />
              </button>
            </Card>
            <Card className="gr-action-card">
              <div className="gr-action-card__head"><ShieldCheck size={18} /><span>Состояние</span></div>
              <div className="gr-state-list">
                <div><span>Провайдер</span><Badge tone={settings.secrets.providerApiKeyConfigured ? 'ok' : 'bad'}>{settings.secrets.providerApiKeyConfigured ? 'ключ есть' : 'нет ключа'}</Badge></div>
                <div><span>Telegram</span><Badge tone={settings.secrets.telegramBotTokenConfigured ? 'ok' : 'warn'}>{settings.secrets.telegramBotTokenConfigured ? 'настроен' : 'нет токена'}</Badge></div>
                <div><span>Модель</span><Badge tone="brand">{settings.model}</Badge></div>
                <div><span>Control API</span><Badge tone={status ? 'ok' : 'warn'}>{status ? 'отвечает' : 'не отвечает'}</Badge></div>
              </div>
            </Card>
          </div>

          {pendingProposals.length > 0 && (
            <Card>
              <div className="gr-section-title"><Sparkles size={16} /> Предложения обучения <span>{pendingProposals.length}</span></div>
              <div className="gr-list">
                {pendingProposals.map((p) => (
                  <div key={p.id} className="gr-proposal">
                    <div className="min-w-0">
                      <div className="gr-proposal__title">{p.title}</div>
                      <div className="gr-proposal__meta">{p.summary || p.createdAt}{p.risk ? ` · риск: ${p.risk}` : ''}</div>
                    </div>
                    <div className="gr-proposal__actions">
                      <Button size="sm" loading={busy === `proposal-${p.id}`} onClick={() => void decideProposal(p.id, 'approve')}>Применить</Button>
                      <Button size="sm" variant="ghost" disabled={busy === `proposal-${p.id}`} onClick={() => void decideProposal(p.id, 'reject')}>Отклонить</Button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {pendingApprovals.length > 0 && (
            <Card>
              <div className="gr-section-title"><ShieldCheck size={16} /> Ждут подтверждения <span>{pendingApprovals.length}</span></div>
              <div className="gr-list">
                {pendingApprovals.slice(0, 6).map((a) => (
                  <div key={a.id} className="gr-plain-row">
                    <span className="gr-plain-row__title"><code>{a.action}</code>{a.target ? ` · ${a.target}` : ''}</span>
                    <Badge tone="warn">ожидает</Badge>
                  </div>
                ))}
              </div>
              <div className="gr-hint">Подтверждение действий — в чате с Гришей; здесь видно очередь.</div>
            </Card>
          )}

          <div className="gr-tip">
            <MessageSquare size={16} />
            <span>Гриша отвечает в Telegram. Этот пульт меняет то, как он ведёт себя, что помнит и к чему имеет доступ.</span>
          </div>
        </div>
      )}

      {tab === 'settings' && (
        <div className="gr-stack">
          {settings.secrets.providerApiKeyConfigured === false && (
            <div className="gr-banner gr-banner--warn"><AlertTriangle size={18} /><span>Ключ провайдера не настроен. Пока он не сохранён, Гриша не сможет отвечать.</span></div>
          )}
          <div id="gr-restart-note" className="gr-banner gr-banner--info"><RefreshCw size={18} /><span>Смена владельца, провайдера, модели или ключа применяется после перезапуска Гриши. Остальные настройки — сразу.</span></div>

          <Card className="gr-card">
            <div className="gr-section-title"><Sparkles size={16} /> Характер ответов</div>
            <div className="gr-presets">
              {([
                ['short', 'Кратко', '1–3 предложения', { length: 'short', tone: 'neutral', emoji: 'low' }],
                ['balanced', 'Баланс', 'Суть + детали', { length: 'balanced', tone: 'friendly', emoji: 'normal' }],
                ['detailed', 'Подробно', 'С контекстом', { length: 'detailed', tone: 'neutral', emoji: 'low' }],
              ] as Array<[string, string, string, Partial<AssistantStyle>]>).map(([key, label, hint, preset]) => (
                <button
                  key={key}
                  type="button"
                  className={`gr-preset${settings.style.length === key ? ' is-active' : ''}`}
                  disabled={busy === 'style'}
                  onClick={() => saveStyle(preset)}
                >
                  <b>{label}</b><span>{hint}</span>
                </button>
              ))}
            </div>
            <div className="gr-preview">
              <span className="gr-preview__from"><Bot size={14} /> Гриша ответит так</span>
              <div className="gr-bubble">{preview}</div>
            </div>
            <div className="gr-two">
              <Field label="Тон">
                <Select value={settings.style.tone} disabled={busy === 'style'} onChange={(e) => saveStyle({ tone: e.target.value })}>
                  {TONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Длина">
                <Select value={settings.style.length} disabled={busy === 'style'} onChange={(e) => saveStyle({ length: e.target.value })}>
                  {LENGTHS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Язык">
                <Select value={settings.style.language} disabled={busy === 'style'} onChange={(e) => saveStyle({ language: e.target.value })}>
                  {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Эмодзи">
                <Select value={settings.style.emoji} disabled={busy === 'style'} onChange={(e) => saveStyle({ emoji: e.target.value })}>
                  {EMOJIS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
              <Field label="Обращение">
                <Select value={settings.style.address} disabled={busy === 'style'} onChange={(e) => saveStyle({ address: e.target.value })}>
                  {ADDRESSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
            </div>
          </Card>

          <Card className="gr-card">
            <div className="gr-section-title"><ShieldCheck size={16} /> Доступ</div>
            <Row icon={<KeyRound size={17} />} title="Закрытый доступ" hint="Если включено, писать Грише могут только пользователи из списка доступа.">
              <Select value={settings.aclMode} disabled={busy === 'acl'} onChange={(e) => void patch({ aclMode: e.target.value }, 'acl')}>
                <option value="closed">Только свои</option>
                <option value="open">Пускать всех</option>
              </Select>
            </Row>
            <Row icon={<Bot size={17} />} title="Telegram ID владельца" hint="Ваш числовой ID в Telegram; он видит админ-команды и подтверждает действия.">
              <div className="gr-inline-save">
                <Input inputMode="numeric" value={ownerInput} placeholder="например, 123456789" onChange={(e) => setOwnerInput(e.target.value.replace(/[^\d]/g, ''))} />
                <Button size="sm" variant="secondary" disabled={busy === 'owner' || ownerInput === (settings.ownerUserId ?? '')} loading={busy === 'owner'} onClick={() => void patch({ ownerUserId: ownerInput || null }, 'owner')}>Сохранить</Button>
              </div>
            </Row>
            <Row icon={<Activity size={17} />} title="Профиль" hint="Необязательный профиль поведения (accountant, secretary, researcher…)." >
              <Input defaultValue={settings.profile ?? ''} placeholder="без профиля" onBlur={(e) => { const v = e.target.value.trim(); if (v !== (settings.profile ?? '')) void patch({ profile: v || null }, 'profile') }} />
            </Row>
          </Card>

          <Card className="gr-card">
            <div className="gr-section-title"><Database size={16} /> Модель и расходы</div>
            <div className="gr-two">
              <Field label="Провайдер">
                <div className="gr-inline-save">
                  <Select value={providerDraft} disabled={busy === 'model'} onChange={(e) => setProviderDraft(e.target.value)}>
                    {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </Select>
                  {providerDraft !== settings.provider && (
                    <Button size="sm" variant="secondary" disabled={busy === 'model'} loading={busy === 'model'} onClick={() => void patch({ provider: providerDraft }, 'model')}>Применить</Button>
                  )}
                </div>
              </Field>
              <Field label="Основная модель">
                <div className="gr-inline-save">
                  <Input defaultValue={settings.model} key={settings.model} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== settings.model) void patch({ model: v }, 'model') }} />
                </div>
              </Field>
            </div>
            <Row icon={<KeyRound size={17} />} title="API-ключ" hint={settings.secrets.providerApiKeyConfigured ? 'Ключ сохранён на сервере и не показывается.' : 'Ключ ещё не сохранён.'}>
              <div className="gr-inline-save">
                <Input type="password" autoComplete="off" value={apiKey} placeholder="новый ключ" onChange={(e) => setApiKey(e.target.value)} />
                <Button size="sm" variant="secondary" disabled={(!apiKey.trim() && providerDraft === settings.provider) || busy === 'key'} loading={busy === 'key'} onClick={() => { const v = apiKey.trim(); if (!v) return; setApiKey(''); void patch({ apiKey: v, ...(providerDraft !== settings.provider ? { provider: providerDraft } : {}) }, 'key') }}>Сохранить</Button>
              </div>
            </Row>
            <div className="gr-metrics">
              <Kpi label="Вызовов" value={totalCalls} />
              <Kpi label="Токенов" value={usage.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0).toLocaleString('ru-RU')} />
              <Kpi label="Расход" value={`$${totalCost.toFixed(2)}`} />
            </div>
            <div className="gr-hint">Здесь только сводка. Детальные лимиты и биллинг — в кабинете провайдера.</div>
          </Card>

          <Card className="gr-card">
            <div className="gr-section-title"><SlidersHorizontal size={16} /> Документы и чеки</div>
            <div className="gr-two">
              <Field label="Распознавание">
                <Select value={settings.documents.provider} disabled={busy === 'documents'} onChange={(e) => void patch({ documents: { provider: e.target.value } }, 'documents')}>
                  <option value="stub">Заготовка</option>
                  <option value="vision">Vision</option>
                </Select>
              </Field>
              <Field label="Валюта по умолчанию">
                <Input defaultValue={settings.documents.defaultCurrency} key={settings.documents.defaultCurrency} maxLength={3} onBlur={(e) => { const v = e.target.value.trim().toUpperCase(); if (v && v !== settings.documents.defaultCurrency) void patch({ documents: { defaultCurrency: v } }, 'documents') }} />
              </Field>
            </div>
          </Card>
        </div>
      )}

      {tab === 'memory' && (
        <div className="gr-stack">
          <div className="gr-section-head">
            <div>
              <div className="gr-section-title"><Brain size={16} /> Что помнит Гриша</div>
              <div className="gr-hint">Решения, вопросы и договорённости из рабочих групп. «Забыть» скрывает запись из будущих ответов.</div>
            </div>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={() => void loadMemory()}>Обновить</Button>
          </div>
          {memory.length === 0 ? (
            <Card><div className="gr-empty"><Brain size={26} /><b>Память пока пуста</b><span>Когда в рабочих группах появятся решения или вопросы, они появятся здесь.</span></div></Card>
          ) : (
            <div className="gr-list">
              {memory.map((m) => (
                <Card key={m.id} className="gr-memory-card">
                  <div className="gr-memory-card__head">
                    <Badge tone={m.status === 'confirmed' ? 'ok' : m.status === 'open' ? 'warn' : 'neutral'}>{MEMORY_KIND[m.kind] ?? m.kind}</Badge>
                    <span className="gr-memory-card__meta">{MEMORY_STATUS[m.status] ?? m.status} · группа {m.chatId}</span>
                    <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} loading={busy === `memory-${m.id}`} onClick={() => void forgetMemory(m.id)}>Забыть</Button>
                  </div>
                  <div className="gr-memory-card__text">{m.text}</div>
                  <div className="gr-memory-card__meta">{m.owner ? `${m.owner} · ` : ''}{m.dueAt ? `до ${m.dueAt} · ` : ''}уверенность {Math.round(m.confidence * 100)}%</div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'more' && (
        <div className="gr-stack">
          <Card className="gr-card">
            <div className="gr-section-title"><MessageSquare size={16} /> Рабочие группы <span>{groups.length}</span></div>
            {groups.length === 0 ? (
              <div className="gr-empty gr-empty--sm"><span>Групп пока нет. Добавьте бота в рабочую группу — она появится здесь.</span></div>
            ) : (
              <div className="gr-list">
                {groups.map((g) => (
                  <div key={g.chatId} className="gr-plain-row">
                    <div className="min-w-0">
                      <div className="gr-plain-row__title">{g.title || 'Без названия'}</div>
                      <div className="gr-hint">{g.chatId} · {g.status === 'active' ? 'активна' : g.status === 'pending' ? 'ждёт настройки' : g.status}</div>
                    </div>
                    <Badge tone={g.status === 'active' ? 'ok' : 'warn'}>{VISIBILITY[g.visibilityMode] ?? g.visibilityMode}</Badge>
                  </div>
                ))}
              </div>
            )}
            <div className="gr-hint">Режим видимости группы меняется командой <code>/visibility</code> в самой группе — чтобы правила применились сразу.</div>
          </Card>

          <Card className="gr-card">
            <div className="gr-section-title"><Activity size={16} /> Диагностика</div>
            {!diagnostics ? (
              <div className="gr-empty gr-empty--sm"><span>Нет данных. Убедитесь, что control API Гриши запущен.</span></div>
            ) : (
              <>
                <div className="gr-check-list">
                  {diagnostics.checks.map((c) => (
                    <div key={c.id} className="gr-check">
                      <span className={`gr-check__dot${c.ok ? ' is-ok' : ' is-bad'}`}>{c.ok ? <Check size={12} /> : <AlertTriangle size={12} />}</span>
                      <span className="gr-check__label">{c.label}</span>
                      <span className="gr-check__detail">{c.detail}</span>
                    </div>
                  ))}
                </div>
                <div className="gr-files">
                  {Object.entries(diagnostics.files).map(([name, exists]) => (
                    <span key={name} className={`gr-file${exists ? ' is-ok' : ''}`}>{name}</span>
                  ))}
                </div>
                <div className="gr-hint">Node {diagnostics.node} · {diagnostics.configDir}</div>
              </>
            )}
          </Card>

          <Card className="gr-card">
            <div className="gr-section-title"><Wifi size={16} /> Журнал изменений</div>
            {audit.length === 0 ? (
              <div className="gr-empty gr-empty--sm"><span>Изменений через пульт ещё не было.</span></div>
            ) : (
              <div className="gr-list">
                {audit.map((a, i) => (
                  <div key={`${a.at}-${i}`} className="gr-audit-row">
                    <div>
                      <div className="gr-plain-row__title">{a.changed.join(', ')}</div>
                      <div className="gr-hint">{new Date(a.at).toLocaleString('ru-RU')} · {a.actor}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}
