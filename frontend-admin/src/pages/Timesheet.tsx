import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, download } from '../api/client'
import { useApi } from '../api/useApi'
import { Badge, Button, Card, EmptyState, ErrorBox, PageHeader, Select, Spinner, useToast } from '../ui/kit'
import TimesheetCalendar from '../timesheet/TimesheetCalendar'
import TimesheetGrid, { type CellUpdate } from '../timesheet/TimesheetGrid'
import ShiftDrawer from '../timesheet/ShiftDrawer'
import PeriodCloseDialog from '../timesheet/PeriodCloseDialog'
import ReopenDialog from '../timesheet/ReopenDialog'
import PeriodHistory from '../timesheet/PeriodHistory'
import TemplateEditor from '../timesheet/TemplateEditor'
import DayOverrideDialog from '../timesheet/DayOverrideDialog'
import MoreMenu from '../timesheet/MoreMenu'
import DayPanel from '../timesheet/DayPanel'
import PeriodPanel from '../timesheet/PeriodPanel'
import ClearPlanDialog from '../timesheet/ClearPlanDialog'
import HistoryRefreshDialog from '../timesheet/HistoryRefreshDialog'
import ConfirmDialog from '../timesheet/ConfirmDialog'
import TimesheetPayrollTab, { type PayrollPeriod } from '../timesheet/TimesheetPayrollTab'
import AgentProposalsTab from '../timesheet/AgentProposalsTab'
import { previousMonth, monthTitle, shiftMonth } from '../timesheet/calendarOps'
import type { Me, Override, PeriodLite, PeriodListResp, StoreRow, Template, TSResp } from '../timesheet/types'
import { resolveDayEntries, type DayEntry } from '../timesheet/dayEntries'
import { employeeIdentity, matchTone } from '../timesheet/types'
import '../timesheet/timesheet.css'

function hashParam(name: string): string | null {
  try {
    const hash = window.location.hash
    const raw = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : window.location.search.replace(/^\?/, '')
    return new URLSearchParams(raw).get(name)
  } catch { return null }
}

export default function Timesheet() {
  const { push } = useToast()
  const nav = useNavigate()
  const storesApi = useApi<{ stores: StoreRow[] }>('/evotor/stores')
  const meApi = useApi<Me>('/me')
  const storeList = storesApi.data?.stores ?? []
  const [storeUuid, setStoreUuid] = useState(() => {
    try { return hashParam('store') || localStorage.getItem('ts_store') || '' } catch { return '' }
  })
  const [month, setMonth] = useState(() => {
    try { return hashParam('month') || localStorage.getItem('ts_month') || new Date().toISOString().slice(0, 7) } catch { return new Date().toISOString().slice(0, 7) }
  })
  const [tab, setTab] = useState<'timesheet' | 'payroll' | 'proposals'>(() => { const t = hashParam('tab'); return t === 'payroll' || t === 'proposals' ? t : 'timesheet' })
  const [payrollPeriod, setPayrollPeriod] = useState<PayrollPeriod>(() => {
    const p = hashParam('period')
    return p === '2' || p === 'all' ? p : '1'
  })
  const [view, setView] = useState<'calendar' | 'grid'>(() => {
    try { return localStorage.getItem('ts_view') === 'grid' ? 'grid' : 'calendar' } catch { return 'calendar' }
  })
  const [selected, setSelected] = useState<{ staffId: number; day: string } | null>(null)
  const [onlyDiff, setOnlyDiff] = useState(false)
  const [busy, setBusy] = useState('')
  const [closeOpen, setCloseOpen] = useState(false)
  const [reopenOpen, setReopenOpen] = useState(false)
  const [historyId, setHistoryId] = useState<number | null>(null)
  const [tplOpen, setTplOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [dayOpen, setDayOpen] = useState(false)
  const [closeKind, setCloseKind] = useState<'half_1' | 'half_2' | 'month'>('month')
  const [dayPanelDay, setDayPanelDay] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [periodOpen, setPeriodOpen] = useState(false)
  const [reopenSel, setReopenSel] = useState<{ id: number | null; key: string; posted: boolean } | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [gridResetKey, setGridResetKey] = useState(0)
  type ConfirmRequest = { title: string; text: string; confirmLabel?: string; danger?: boolean; reasonRequired?: boolean; reasonLabel?: string; reasonPlaceholder?: string; onConfirm: (reason: string) => void | Promise<void> }
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)
  const confirmResolveRef = useRef<((ok: boolean) => void) | null>(null)

  useEffect(() => { if (!storeUuid && storeList.length) setStoreUuid(storeList[0].uuid) }, [storeList, storeUuid])
  useEffect(() => { try { localStorage.setItem('ts_store', storeUuid) } catch { /* */ } }, [storeUuid])
  useEffect(() => { try { localStorage.setItem('ts_month', month) } catch { /* */ } }, [month])
  useEffect(() => { try { localStorage.setItem('ts_view', view) } catch { /* */ } }, [view])
  useEffect(() => {
    const p = new URLSearchParams()
    if (storeUuid) p.set('store', storeUuid)
    if (month) p.set('month', month)
    if (tab === 'payroll') { p.set('tab', 'payroll'); p.set('period', payrollPeriod) }
    else if (tab === 'proposals') p.set('tab', 'proposals')
    const next = `#/timesheet${p.toString() ? `?${p.toString()}` : ''}`
    if (window.location.hash !== next) window.history.replaceState(null, '', next)
  }, [storeUuid, month, tab, payrollPeriod])
  useEffect(() => { setSelected(null); setDrawerOpen(false); setDayPanelDay(null); setMoreOpen(false); setPeriodOpen(false); setConfirmRequest(null); setReopenOpen(false); setReopenSel(null); setHistoryOpen(false); setHistoryId(null); setClearOpen(false); setDayOpen(false); setTplOpen(false); setGridResetKey((k) => k + 1) }, [storeUuid, month])

  const q = storeUuid ? `storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&kind=month` : ''
  const ts = useApi<TSResp>(storeUuid ? `/timesheet?${q}` : null)
  const templates = useApi<{ templates: Template[] }>(storeUuid ? `/timesheet/templates?storeUuid=${encodeURIComponent(storeUuid)}` : null)
  const overridesApi = useApi<{ overrides: Override[] }>(storeUuid ? `/timesheet/actual?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}` : null)
  const periodsApi = useApi<PeriodListResp>(storeUuid ? `/timesheet/periods?storeUuid=${encodeURIComponent(storeUuid)}&year=${month.slice(0, 4)}` : null)

  const me = meApi.data
  const canWrite = me ? (me.canTimesheetWrite ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canClose = me ? (me.canClose ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canPost = me ? (me.canPost ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canReopen = me ? (me.canReopen ?? (me.role === 'owner' || me.role === 'manager')) : true
  const canReopenPosted = me ? (me.canReopenPosted ?? me.role === 'owner') : true
  const period = ts.data?.period
  const locked = Boolean(period?.locked) || Boolean(ts.data?.fromSnapshot)
  const periods = ts.data?.periods
  const lockedDays = useMemo(() => {
    const out = new Set<string>()
    for (const p of Object.values(periods ?? {})) {
      if (!p?.locked) continue
      const cur = new Date(`${p.start}T00:00:00Z`)
      const last = new Date(`${p.end}T00:00:00Z`)
      while (cur.getTime() <= last.getTime()) { out.add(cur.toISOString().slice(0, 10)); cur.setUTCDate(cur.getUTCDate() + 1) }
    }
    return [...out]
  }, [periods])
  const lockedPeriods = useMemo(() => {
    const list = Object.values(periods ?? {}).filter((p): p is PeriodLite => Boolean(p && p.locked))
    if (locked && period && !list.some((p) => p.id === period.id)) list.push(period as unknown as PeriodLite)
    const order: Record<string, number> = { month: 0, half_1: 1, half_2: 2 }
    return list.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
  }, [periods, locked, period])
  const periodLabel = (p: PeriodLite) => p.kind === 'half_1' ? '1–15' : p.kind === 'half_2' ? '16–конец' : 'итог месяца'
  const lockedPeriodForDay = (day: string | null | undefined): PeriodLite | null => {
    if (!day) return null
    const list = lockedPeriods.filter((p) => day >= p.start && day <= p.end)
    return list.find((p) => p.kind === 'month') ?? list[0] ?? null
  }
  const openReopen = (p: PeriodLite) => { setReopenSel({ id: p.id, key: p.key, posted: p.status === 'posted' }); setReopenOpen(true) }
  const lockedReasonForDay = (day: string | null | undefined): string | null => {
    const p = lockedPeriodForDay(day)
    if (!p) return null
    return `День входит в ${p.status === 'posted' ? 'проведённый' : 'закрытый'} период ${periodLabel(p)}. Откройте период для изменения.`
  }
  const selectedLocked = Boolean(selected && (locked || !canWrite || lockedDays.includes(selected.day)))
  const storeName = storeList.find((s) => s.uuid === storeUuid)?.name ?? ts.data?.storeName ?? ''
  const planMap = useMemo(() => new Map((ts.data?.planned ?? []).map((p) => [`${p.staffId}|${p.day}`, p])), [ts.data])
  const overrides = overridesApi.data?.overrides ?? []
  const activeOverrides = overrides.filter((o) => o.status === 'active')

  const reloadAll = (resetGrid = false) => { ts.reload(); templates.reload(); overridesApi.reload(); periodsApi.reload(); if (resetGrid) setGridResetKey((k) => k + 1) }
  const askConfirm = (req: ConfirmRequest): Promise<boolean> => new Promise((resolve) => {
    confirmResolveRef.current = resolve
    setConfirmRequest({ ...req, onConfirm: async (reason: string) => { await req.onConfirm(reason); resolve(true) } })
  })
  const resyncDirectory = async () => {
    setBusy('sync')
    try {
      const r = await api<{ ok?: boolean; errors?: string[] }>('/evotor/sync-directory', { method: 'POST' })
      if (r.ok === false) {
        push(`Синхронизация завершилась с ошибками: ${(r.errors ?? []).slice(0, 2).join('; ') || 'проверьте токен Эвотора'}`, 'bad')
      } else {
        push('Синхронизация с Эвотор завершена')
      }
      await new Promise((r) => setTimeout(r, 300))
      reloadAll(true)
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось синхронизировать', 'bad')
    } finally { setBusy('') }
  }

  const saveCells = async (updates: CellUpdate[], resetGrid = false): Promise<boolean> => {
    if (!storeUuid) return false
    setBusy('cells')
    try {
      await api('/timesheet', { method: 'PUT', body: { storeUuid, updates } })
      reloadAll(resetGrid)
      return true
    } catch (e) {
      push(e instanceof Error ? e.message : 'Не удалось сохранить', 'bad')
      return false
    } finally { setBusy('') }
  }

  const templateHoursFor = (day: string) => {
    const tmpl = ts.data?.templateStatus?.template
    const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
    const td = tmpl?.days?.find((d) => d.weekday === dow)
    return {
      start: td?.status === 'work' && td.start ? td.start : (tmpl?.workdayStart || '09:00'),
      end: td?.status === 'work' && td.end ? td.end : (tmpl?.workdayEnd || '18:00'),
    }
  }
  const addShift = async (staffId: number, day: string, start: string, end: string, mode?: string): Promise<boolean> => {
    if (!storeUuid || locked || !canWrite) { push('Период закрыт или нет прав на изменение', 'bad'); return false }
    setBusy('add-shift')
    try {
      const r = await api<{ ok: boolean; shift?: { start: string; end: string } }>('/timesheet/day/employees', {
        method: 'POST',
        body: { storeUuid, day, staffId, start, end, label: null, mode: mode || 'custom' },
      })
      if (!r.ok) return false
      push(`Смена добавлена: ${start}–${end}`)
      reloadAll(true)
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Не удалось добавить смену'
      push(msg.includes('staff_day_exists') ? 'У сотрудника уже есть смена в этот день — откройте её карточку для изменения.' : msg, 'bad')
      return false
    } finally { setBusy('') }
  }
  const deleteDay = async () => {
    if (!storeUuid || !dayPanelDay || !canWrite) return
    const needsReason = locked || lockedDays.includes(dayPanelDay)
    const day = dayPanelDay
    await askConfirm({
      title: `Очистить план дня ${day}?`,
      text: 'Будут удалены плановые смены всех сотрудников за этот день. Факт Эвотора и корректировки не удаляются.' + (needsReason ? ' День закрыт/проведён — нужна причина.' : ''),
      confirmLabel: 'Очистить план дня', danger: true, reasonRequired: needsReason, reasonLabel: 'Причина удаления',
      onConfirm: async (reason) => {
        setBusy('delete')
        try {
          await api('/timesheet/plan/delete', { method: 'POST', body: { storeUuid, month, scope: 'day', day, reason: reason || null } })
          push('План дня очищен'); setDayPanelDay(null); reloadAll(true)
        } catch (e) { push(e instanceof Error ? e.message : 'Ошибка удаления', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }
  const exportPeriodById = (id: number, key: string) => {
    void download(`/timesheet/periods/${id}/export?format=xlsx`, `timesheet-${storeUuid}-${key}.xlsx`)
  }
  const selectedFactUuid = (day: string): string | null => {
    if (!selected || !ts.data) return null
    const entry = resolveDayEntries(ts.data, day).find((e) => e.plan?.staffId === selected.staffId || (!e.plan && e.factEmp?.id === selected.staffId))
    const emp = entry?.factEmp ?? entry?.planEmp
    return emp ? employeeIdentity(emp) : null
  }
  const deleteSelectedActual = async () => {
    if (!selected || !storeUuid) return
    const target = selected
    await askConfirm({
      title: `Удалить фактическую смену ${target.day}?`,
      text: 'Фактическая смена будет удалена из табеля и не будет учитываться в расчёте и зарплате. План останется, если он заполнен.',
      confirmLabel: 'Удалить факт', danger: true,
      onConfirm: async () => {
        setBusy('delete-actual')
        try {
          await api('/timesheet/actual/delete', { method: 'POST', body: { storeUuid, day: target.day, staffId: target.staffId, employeeUuid: selectedFactUuid(target.day), alsoPlan: false } })
          push('Фактическая смена удалена'); setDrawerOpen(false); setSelected(null); reloadAll(true)
        } catch (e) { push(e instanceof Error ? e.message : 'Ошибка удаления факта', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }
  const deleteSelectedPlan = async () => {
    if (!selected || !storeUuid) return
    const target = selected
    await askConfirm({
      title: `Удалить смену ${target.day}?`,
      text: 'Будет удалена смена целиком: план и фактическая запись. Она больше не будет отображаться и учитываться в расчёте.' + (selectedLocked ? ' День закрыт/проведён — сначала откройте период для исправления.' : ''),
      confirmLabel: 'Удалить смену', danger: true, reasonRequired: selectedLocked, reasonLabel: 'Причина удаления',
      onConfirm: async (reason) => {
        setBusy('delete')
        try {
          await api('/timesheet/actual/delete', { method: 'POST', body: { storeUuid, day: target.day, staffId: target.staffId, employeeUuid: selectedFactUuid(target.day), alsoPlan: true, reason: reason || null } })
          push('Смена удалена'); setDrawerOpen(false); setSelected(null); reloadAll(true)
        } catch (e) { push(e instanceof Error ? e.message : 'Ошибка удаления', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }

  const deleteCells = async (cells: Array<{ staffId: number; day: string }>): Promise<boolean> => {
    if (!storeUuid || !cells.length) return false
    const needsReason = cells.some((c) => locked || lockedDays.includes(c.day))
    const ok = await askConfirm({
      title: `Удалить смены: ${cells.length} дн.?`,
      text: `Будут удалены смены целиком: план и фактические записи (${cells.length} ячеек). Они не будут учитываться в расчёте.${needsReason ? ' Среди дней есть закрытые/проведённые — сначала откройте период.' : ''}`,
      confirmLabel: 'Удалить смены', danger: true, reasonRequired: needsReason, reasonLabel: 'Причина удаления',
      onConfirm: async (reason) => {
        setBusy('delete')
        try {
          for (const c of cells) {
            await api('/timesheet/actual/delete', { method: 'POST', body: { storeUuid, day: c.day, staffId: c.staffId, alsoPlan: true, reason: reason || null } })
          }
          push(`Удалено смен: ${cells.length}`)
          reloadAll(true)
        } catch (e) { push(e instanceof Error ? e.message : 'Ошибка удаления', 'bad'); throw e } finally { setBusy('') }
      },
    })
    return ok
  }

  const resetMonth = async () => {
    if (!storeUuid || !canWrite || busy) return
    if (period?.status === 'posted') { push('Месяц проведён — очистка недоступна', 'bad'); return }
    await askConfirm({
      title: `Очистить месяц ${month}?`,
      text: 'Будут удалены весь план месяца и ручные корректировки факта. Затем данные Эвотора за этот месяц загрузятся заново.',
      confirmLabel: 'Очистить месяц', danger: true,
      reasonRequired: period?.status === 'closed', reasonLabel: 'Причина очистки закрытого месяца',
      onConfirm: async (reason) => {
        setBusy('reset')
        try {
          const r = await api<{ deleted: number; overridesCleared: number; job: { id: number; status: string; errorText?: string | null } }>('/timesheet/month/reset', {
            method: 'POST', body: { storeUuid, month, reason: reason || null },
          })
          let job: { id: number; status: string; errorText?: string | null } = r.job
          const deadline = Date.now() + 10 * 60_000
          while (job && ['queued', 'running'].includes(job.status) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 1200))
            job = (await api<{ job: { id: number; status: string; errorText?: string | null } }>(`/timesheet/history/jobs/${job.id}`)).job
          }
          reloadAll(true)
          if (job?.status === 'failed') push(job.errorText || 'План очищен, но загрузка данных Эвотора не удалась', 'bad')
          else push(`Месяц очищен: план ${r.deleted}, корректировок ${r.overridesCleared}; данные Эвотора загружены`)
        } catch (e) { push(e instanceof Error ? e.message : 'Ошибка очистки месяца', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }

  const dragMove = async (staffId: number, fromDay: string, toDay: string) => {
    if (locked || !canWrite) { push('Период закрыт или нет прав на изменение', 'bad'); return }
    if (lockedDays.includes(fromDay) || lockedDays.includes(toDay)) { push('День закрыт или проведён', 'bad'); return }
    const src = planMap.get(`${staffId}|${fromDay}`)
    if (!src) return
    const dst = planMap.get(`${staffId}|${toDay}`)
    if (dst && dst.status === 'work') { push('В этот день уже есть смена. Откройте редактор и измените вручную.', 'bad'); return }
    setBusy('cells')
    try {
      await api('/timesheet', { method: 'PUT', body: { storeUuid, updates: [{ staffId, day: toDay, status: src.status, start: src.start, end: src.end, label: src.label }] } })
      await api('/timesheet/plan/delete', { method: 'POST', body: { storeUuid, month, scope: 'cell', staffId, day: fromDay } })
      setSelected({ staffId, day: toDay }); push('Смена перенесена'); reloadAll(true)
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка переноса', 'bad') } finally { setBusy('') }
  }

  const savePlan = async (plan: { status: string; start: string | null; end: string | null; label: string | null }) => {
    if (!selected) return
    setBusy('plan')
    if (await saveCells([{ staffId: selected.staffId, day: selected.day, ...plan }])) push('План сохранён')
    setBusy('')
  }
  const saveOverride = async (ov: { effectiveStaffId: number; minutesOverride: number | null; sourceKind: string; sourceRef: string | null; reason: string; reasonCode?: string; reasonDetail?: string | null }) => {
    if (!selected || !storeUuid) return
    setBusy('override')
    try {
      await api('/timesheet/actual/override', {
        method: 'POST',
        body: { storeUuid, day: selected.day, sourceKind: ov.sourceKind, sourceRef: ov.sourceKind === 'manual' ? null : ov.sourceRef, effectiveStaffId: ov.effectiveStaffId, minutesOverride: ov.minutesOverride, reason: ov.reason, reasonCode: ov.reasonCode ?? null, reasonDetail: ov.reasonDetail ?? null, payrollInclude: true },
      })
      push('Фактический работник скорректирован')
      reloadAll()
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Ошибка'
      push(msg.includes('period_locked') ? 'Период закрыт. Откройте период для исправления.' : msg, 'bad')
    } finally { setBusy('') }
  }
  const revertOverride = async (id: number) => {
    setBusy(`rev-${id}`)
    try { await api(`/timesheet/actual/override/${id}/revert`, { method: 'POST' }); push('Корректировка отменена'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const publish = async () => {
    if (!storeUuid) return
    try { await api('/timesheet/publish', { method: 'POST', body: { storeUuid, month } }); push('Табель опубликован для кассы'); reloadAll() }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') }
  }
  const copyPrev = async () => {
    if (!storeUuid) return
    setBusy('copy')
    try {
      const r = await api<{ count: number; skippedLocked?: number; skippedExisting?: number }>('/timesheet/copy', { method: 'POST', body: { storeUuid, fromMonth: previousMonth(month), toMonth: month, overwrite: false } })
      push(`Скопировано: ${r.count}${r.skippedLocked ? `, закрытых пропущено: ${r.skippedLocked}` : ''}${r.skippedExisting ? `, уже заполнено: ${r.skippedExisting}` : ''}`)
      reloadAll(true)
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }

  const exportPeriod = (format: 'csv' | 'xlsx' | 't13' | 'json') => {
    if (!storeUuid) return
    if (period && (period.status === 'closed' || period.status === 'posted')) {
      void download(`/timesheet/periods/${period.id}/export?format=${format}`, `timesheet-${storeUuid}-${period.key}.${format}`)
    } else if (format === 'csv') {
      void download(`/timesheet/export?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&format=csv`, `timesheet-${storeUuid}-${month}.csv`)
    } else {
      push('XLSX/Т-13 доступны после закрытия периода')
    }
  }

  const previewPost = async (p: PeriodLite) => {
    if (!storeUuid) return
    const pp = p.kind === 'half_1' ? '1' : p.kind === 'half_2' ? '2' : 'all'
    const label = p.kind === 'half_1' ? '1–15' : p.kind === 'half_2' ? '16–конец' : 'итог месяца'
    let detail = 'Будет создана проводка и период станет проведённым.'
    try {
      const pre = await api<{ blockers?: Array<{ message: string }>; warnings?: Array<{ message: string }> }>(`/timesheet/periods/preflight?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&kind=${p.kind}`)
      if ((pre.blockers ?? []).length) {
        push(`Проведение невозможно: ${(pre.blockers ?? []).map((b) => b.message).slice(0, 2).join('; ')}`, 'bad')
        return
      }
      const pay = await api<{ totals?: { grossAmountKop?: number | null; deductionsKop?: number | null; netAmountKop?: number | null; amountKop?: number | null } }>(`/payroll?storeUuid=${encodeURIComponent(storeUuid)}&month=${encodeURIComponent(month)}&period=${pp}`)
      const t = pay.totals || {}
      const rub = (k: number | null | undefined) => k == null ? '—' : `${(Number(k) / 100).toLocaleString('ru-RU')} ₽`
      const warn = (pre.warnings ?? []).length ? ` Предупреждения: ${(pre.warnings ?? []).map((w) => w.message).slice(0, 3).join('; ')}.` : ''
      detail = `Начислено: ${rub(t.grossAmountKop ?? t.amountKop)} · удержано: ${rub(t.deductionsKop ?? 0)} · к выплате: ${rub(t.netAmountKop ?? t.amountKop)}.${warn} Будет создана проводка.`
    } catch (e) { if (e instanceof Error && e.message.includes('block')) { push(e.message, 'bad'); return } }
    await askConfirm({
      title: `Провести ${label}?`,
      text: `${detail} Проведение фиксирует выплату/итог и меняет статус периода.`,
      confirmLabel: 'Провести',
      onConfirm: async () => {
        setBusy('post')
        try { await api(`/timesheet/periods/${p.id}/post`, { method: 'POST', body: { format: 'xlsx' } }); push('Проводка создана'); reloadAll(true) }
        catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }
  const closeMonthUnchanged = async () => {
    if (!storeUuid) return
    await askConfirm({
      title: `Закрыть месяц ${month} без изменений?`,
      text: 'Будут использованы закрытые/проведённые половины месяца. Новые суммы не пересчитываются, отдельная выплата не создаётся.',
      confirmLabel: 'Закрыть месяц',
      onConfirm: async () => {
        setBusy('close-month')
        try { await api('/timesheet/periods/close-month', { method: 'POST', body: { storeUuid, month } }); push('Месяц закрыт без изменений'); reloadAll(true) }
        catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad'); throw e } finally { setBusy('') }
      },
    })
  }
  const replaceActual = async (input: { staffId: number; day: string; effectiveStaffId: number; minutesOverride: number | null; reason?: string; reasonCode?: string; reasonDetail?: string | null }) => {
    if (!storeUuid) return
    setBusy('actual')
    try {
      await api('/timesheet/actual/replace', { method: 'POST', body: { storeUuid, day: input.day, staffId: input.staffId, effectiveStaffId: input.effectiveStaffId, minutesOverride: input.minutesOverride, mode: 'all_day', reason: input.reason?.trim() || 'Замена фактического сотрудника', reasonCode: input.reasonCode ?? null, reasonDetail: input.reasonDetail ?? null } })
      push('Факт заменён'); reloadAll(true)
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const matchActual = async (day: string, overrideIds?: number[]) => {
    if (!storeUuid) return
    setBusy('actual')
    try { await api('/timesheet/actual/match', { method: 'POST', body: { storeUuid, day, overrideIds: overrideIds?.length ? overrideIds : undefined } }); push('Факт возвращён как в Эвоторе'); reloadAll(true) }
    catch (e) { push(e instanceof Error ? e.message : 'Ошибка', 'bad') } finally { setBusy('') }
  }
  const approveReplacement = async (entry: DayEntry) => {
    if (!storeUuid || !canWrite || !entry.plan || !entry.planEmp) return
    const factEmp = entry.factEmp
    setBusy('approve')
    try {
      await api('/timesheet/actual/approve-replacement', {
        method: 'POST',
        body: {
          storeUuid, day: entry.plan.day, planStaffId: entry.planEmp.id,
          factStaffId: factEmp?.id ?? null,
          factEmployeeUuid: factEmp?.evotorEmployeeUuid ?? entry.facts[0]?.employeeUuid ?? null,
          factEmployeeName: factEmp?.name ?? entry.facts[0]?.employeeName ?? null,
          reasonCode: 'employee_replacement',
        },
      })
      push('Замена утверждена'); reloadAll(true)
    } catch (e) { push(e instanceof Error ? e.message : 'Ошибка утверждения', 'bad') } finally { setBusy('') }
  }
  const markOtherLogin = async (entry: DayEntry) => {
    if (!storeUuid || !canWrite || !entry.plan || !entry.planEmp) return
    const mins = entry.facts.reduce((sum, a) => sum + (Number(a.minutes) || 0), 0)
    await replaceActual({
      staffId: entry.factEmp && entry.factEmp.id > 0 ? entry.factEmp.id : entry.planEmp.id, day: entry.plan.day, effectiveStaffId: entry.planEmp.id,
      minutesOverride: mins > 0 ? mins : null,
      reason: 'Работал не под своим паролем', reasonCode: 'worked_under_other_login',
    })
  }
  const addManualFact = async (staffId: number, day: string, minutes: number, reason: string): Promise<boolean> => {
    if (!storeUuid || !canWrite) return false
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) { push('Длительность должна быть от 0 до 24 часов', 'bad'); return false }
    setBusy('manual-fact')
    try {
      await api('/timesheet/actual/override', {
        method: 'POST',
        body: { storeUuid, day, sourceKind: 'manual_fact', effectiveStaffId: staffId, minutesOverride: minutes, hours: Math.floor(minutes / 60), minutes: minutes % 60, reason: reason.trim() || 'Ручной факт', payrollInclude: true },
      })
      push('Ручной факт добавлен')
      reloadAll(true)
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Ошибка добавления факта'
      push(msg.includes('period_locked') ? 'Период закрыт. Откройте период для исправления.' : msg, 'bad')
      return false
    } finally { setBusy('') }
  }
  const pStatusLabel = (st: string) => st === 'posted' ? 'Проведён' : st === 'closed' ? 'Закрыт' : st === 'reopened' ? 'Открыт' : 'Черновик'
  const pTone = (st: string) => st === 'posted' ? 'ok' as const : st === 'closed' ? 'warn' as const : 'brand' as const

  const isMonthClosed = period?.status === 'closed'
  const isMonthPosted = period?.status === 'posted'
  const canReopenThis = Boolean(period && (isMonthClosed || isMonthPosted) && canReopen && (isMonthPosted ? me?.canReopenPosted ?? me?.role === 'owner' : true))

  const selectedEntry = useMemo(() => {
    if (!selected || !ts.data) return undefined
    return resolveDayEntries(ts.data, selected.day).find((e) => e.plan?.staffId === selected.staffId || (!e.plan && e.factEmp?.id === selected.staffId))
  }, [selected, ts.data])
  const reopenTarget = reopenSel ?? (period ? { id: period.id, key: period.key, posted: period.status === 'posted' } : { id: null, key: month, posted: false })
  return (
    <section>
      <PageHeader
        title="Табель"
        subtitle={`${storeName || 'Точка'} · ${monthTitle(month)} · ${tab === 'payroll' ? 'зарплата по факту табеля' : tab === 'proposals' ? 'предложения агента по табелю' : 'сотрудники и факт из Эвотора'}`}
        actions={(
          <div className="ts-toolbar">
            <Button size="sm" variant="secondary" onClick={() => void resyncDirectory()} loading={busy === 'sync' || ts.loading}>Обновить</Button>
          </div>
        )}
      />
      {storesApi.loading && !storesApi.data && <Spinner />}
      {storesApi.error && <ErrorBox message={storesApi.error} onRetry={storesApi.reload} />}
      {!storesApi.loading && storeList.length === 0 && <Card><EmptyState title="Нет точек Эвотора" text="Сохраните токен Эвтора в разделе «Касса» — точки, сотрудники и кассы появятся автоматически." /></Card>}
      {storeList.length > 0 && (
        <>
          <div className="ts-seg" role="tablist" aria-label="Раздел табеля" style={{ marginBottom: 10 }}>
            <button type="button" className={tab === 'timesheet' ? 'on' : ''} onClick={() => setTab('timesheet')}>Табель</button>
            <button type="button" className={tab === 'payroll' ? 'on' : ''} onClick={() => { setTab('payroll'); setSelected(null); setDrawerOpen(false); setDayPanelDay(null) }}>Зарплата</button>
            <button type="button" className={tab === 'proposals' ? 'on' : ''} onClick={() => { setTab('proposals'); setSelected(null); setDrawerOpen(false); setDayPanelDay(null) }}>Предложения</button>
          </div>
          <div className="ts-top">
            <Select value={storeUuid} onChange={(e) => { setStoreUuid(e.target.value); setSelected(null) }} style={{ minWidth: 180 }}>
              {storeList.map((s) => <option key={s.uuid} value={s.uuid}>{s.name || s.uuid.slice(0, 8)}</option>)}
            </Select>
            <Button size="sm" variant="secondary" onClick={() => { setMonth(shiftMonth(month, -1)); setSelected(null) }}>←</Button>
            <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setSelected(null) }} style={{ border: '1px solid #e3e5ea', borderRadius: 9, padding: '7px 9px', fontSize: 13 }} />
            <Button size="sm" variant="secondary" onClick={() => { setMonth(new Date().toISOString().slice(0, 7)); setSelected(null) }}>Сегодня</Button>
            <Button size="sm" variant="secondary" onClick={() => { setMonth(shiftMonth(month, 1)); setSelected(null) }}>→</Button>
            {tab === 'timesheet' && (
              <>
            <div className="ts-seg" role="tablist" aria-label="Вид табеля">
              <button type="button" className={view === 'calendar' ? 'on' : ''} onClick={() => setView('calendar')}>Календарь</button>
              <button type="button" className={view === 'grid' ? 'on' : ''} onClick={() => setView('grid')}>Таблица</button>
            </div>
            <div className="grow" />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> только расхождения
            </label>
            <Badge tone={isMonthPosted ? 'ok' : isMonthClosed ? 'warn' : 'brand'}>
              {isMonthPosted ? 'Проведён' : isMonthClosed ? 'Закрыт' : period?.status === 'reopened' ? 'Открыт для правок' : 'Черновик'}
            </Badge>
            <div className="ts-morewrap">
              <Button size="sm" variant="secondary" onClick={() => setMoreOpen((v) => !v)} aria-haspopup="menu" aria-expanded={moreOpen}>Ещё ▾</Button>
              <MoreMenu
                open={moreOpen} canWrite={canWrite} onClose={() => setMoreOpen(false)}
                onExport={exportPeriod}
                onHistory={() => { if (period) setHistoryId(period.id); else push('Период ещё не загружен', 'bad') }}
                onHistoryRefresh={() => setHistoryOpen(true)}
                onCopy={() => void copyPrev()}
                onPublish={() => void publish()}
                onDayOverride={() => setDayOpen(true)}
                onClearPlan={() => setClearOpen(true)}
                onSettings={() => nav('/timesheet/settings')}
              />
            </div>
              </>
            )}
          </div>
          {tab === 'payroll' ? (
            <TimesheetPayrollTab storeUuid={storeUuid} month={month} period={payrollPeriod} onPeriodChange={setPayrollPeriod} />
          ) : tab === 'proposals' ? (
            <AgentProposalsTab storeUuid={storeUuid} month={month} onChanged={() => reloadAll(true)} />
          ) : (
            <>
        {ts.data?.sync && (
            <div style={{ fontSize: 11, color: '#707784', marginBottom: 8 }}>
              Синхронизировано из Эвотора: {ts.data.sync.employees} сотрудников, {ts.data.sync.devices} касс
              {ts.data.sync.lastSyncedAt ? ` · ${new Date(ts.data.sync.lastSyncedAt).toLocaleString('ru-RU')}` : ''}
              {ts.data.published?.publishedAt ? ` · опубликовано ${new Date(ts.data.published.publishedAt).toLocaleString('ru-RU')}` : ' · не опубликовано'}
            </div>
          )}
          <div className="ts-toolbar" style={{ marginBottom: 10 }}>
            {canWrite && <Button size="sm" variant="secondary" onClick={() => setTplOpen(true)}>Шаблон недели{ts.data?.templateStatus?.hasTemplate && !ts.data.templateStatus.applied ? ' · применить' : ''}</Button>}
            {canWrite && <Button size="sm" variant="secondary" loading={busy === 'reset'} disabled={isMonthPosted} onClick={() => void resetMonth()}>Очистить месяц</Button>}
            <Button size="sm" variant="secondary" onClick={() => setPeriodOpen(true)}>Периоды / Закрыть…</Button>
            <div className="grow" />
            {period && <span style={{ fontSize: 11, color: '#667085' }}>ревизия {period.revision}</span>}
          </div>
          {lockedPeriods.length > 0 && (
            <div className={`ts-banner ${isMonthPosted ? 'posted' : 'locked'}`} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span><b>Закрытые периоды:</b> {lockedPeriods.map((p) => `${periodLabel(p)} (${pStatusLabel(p.status)})`).join(', ')} · правки заблокированы.</span>
              {lockedPeriods.map((p) => {
                const posted = p.status === 'posted'
                const can = posted ? canReopenPosted : canReopen
                return can
                  ? <Button key={p.key} size="sm" variant="danger" onClick={() => openReopen(p)}>Открыть {periodLabel(p)}</Button>
                  : <span key={p.key} title="Проведённый период может открыть только владелец" style={{ fontSize: 11 }}>Открыть {periodLabel(p)}: только владелец</span>
              })}
            </div>
          )}

          {ts.loading && !ts.data && <Spinner />}
          {ts.error && <ErrorBox message={ts.error} onRetry={ts.reload} />}
          {ts.data && (
            <Card pad={false}>
              {ts.data.employees.length === 0 ? (
                <EmptyState title="Сотрудники ещё не синхронизированы" text="Они появятся автоматически после синхронизации с Эвотор. Ручное заведение не требуется." action={<Button size="sm" variant="secondary" loading={busy === 'sync'} onClick={() => void resyncDirectory()}>Повторить синхронизацию</Button>} />
              ) : view === 'calendar' ? (
                <TimesheetCalendar
                  ts={ts.data} month={month} locked={locked || !canWrite} lockedDays={lockedDays} selected={selected} onlyDiff={onlyDiff}
                  onSelectCell={(staffId, day) => { setSelected({ staffId, day }); setDrawerOpen(true) }}
                  onOpenDay={(day) => { setSelected(null); setDrawerOpen(false); setDayPanelDay(day) }}
                  onApproveReplacement={(entry) => void approveReplacement(entry)}
                  onDragMove={dragMove}
                />
              ) : (
                <TimesheetGrid
                  ts={ts.data} locked={locked || !canWrite} lockedDays={lockedDays} selected={selected} onlyDiff={onlyDiff}
                  onSelectCell={(staffId, day) => { setSelected({ staffId, day }); setDrawerOpen(true) }}
                  onSaveUpdates={saveCells}
                  resetKey={gridResetKey}
                  onDeleteCells={deleteCells}
                />
              )}
              {ts.data.reconciliation.some((r) => r.match !== 'ok' && r.match !== 'off' && r.match !== 'expected' && r.match !== 'no_plan') && (
                <div style={{ padding: '8px 12px', display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 11 }}>
                  {['absent', 'replacement', 'unscheduled', 'off_but_worked', 'partial', 'open_shift', 'unknown_employee'].map((m) => {
                    const count = ts.data!.reconciliation.filter((r) => r.match === m).length
                    return count ? <Badge key={m} tone={matchTone(m)}>{m}: {count}</Badge> : null
                  })}
                </div>
              )}
            </Card>
          )}
          {period && period.status !== 'draft' && period.status !== 'reopened' && (
            <div style={{ marginTop: 8 }}>
              <Button size="sm" variant="ghost" onClick={() => setHistoryId(period.id)}>История периода</Button>
            </div>
          )}
          <div className="ts-legend">
            <span className="ts-legend-row"><span className="ts-legend-dot" style={{ background: '#1b8f5a' }} /> есть факт Эвтора</span>
            <span className="ts-legend-row"><span className="ts-legend-dot" style={{ background: '#a66a00' }} /> расхождение план/факт</span>
            <span className="ts-legend-row"><span className="ts-legend-dot" style={{ background: '#b43b3b' }} /> не вышел</span>
            <span className="ts-legend-row">Сотрудники и точки — из Эвотора, без ручного создания.</span>
          </div>
            </>
          )}
        </>
      )}

      <ShiftDrawer
        open={drawerOpen} ts={ts.data} selected={selected} overrides={activeOverrides} locked={selectedLocked} busy={busy}
        lockedReason={selectedLocked ? (lockedReasonForDay(selected?.day) ?? (locked ? 'Период закрыт — правки заблокированы.' : !canWrite ? 'Нет прав на изменение табеля.' : null)) : null}
        onOpenPeriod={selectedLocked && selected ? () => { const p = lockedPeriodForDay(selected.day); if (p) { setDrawerOpen(false); openReopen(p) } } : undefined}
        onClose={() => setDrawerOpen(false)} onSavePlan={savePlan} onDeletePlan={deleteSelectedPlan}
        onQuickReplace={(id, minutes, payload) => replaceActual({ staffId: selected?.staffId ?? id, day: selected?.day ?? '', effectiveStaffId: id, minutesOverride: minutes, reason: payload.reason, reasonCode: payload.reasonCode, reasonDetail: payload.reasonDetail })}
        onSaveOverride={saveOverride} onRevertOverride={revertOverride}
        onDeleteActual={deleteSelectedActual}
        replacementEntry={selectedEntry}
        onApproveReplacement={(entry) => approveReplacement(entry)}
        onOtherLogin={(entry) => markOtherLogin(entry)}
      />
      {storeUuid && ts.data && (
        <DayPanel
          open={dayPanelDay != null} day={dayPanelDay || ''} ts={ts.data} locked={locked || !canWrite || Boolean(dayPanelDay && lockedDays.includes(dayPanelDay))} canDelete={canWrite} busy={busy}
          lockedReason={dayPanelDay && (locked || lockedDays.includes(dayPanelDay)) ? (lockedReasonForDay(dayPanelDay) ?? 'Период закрыт — правки заблокированы.') : (!canWrite ? 'Нет прав на изменение табеля.' : null)}
          onOpenPeriod={dayPanelDay ? () => { const p = lockedPeriodForDay(dayPanelDay); if (p) { setDayPanelDay(null); openReopen(p) } } : undefined}
          onClose={() => setDayPanelDay(null)}
          onSelectShift={(staffId, day) => { setDayPanelDay(null); setSelected({ staffId, day }); setDrawerOpen(true) }}
          onAddShift={addShift}
          onDayOverride={() => setDayOpen(true)}
          onClearDay={() => void deleteDay()} onApproveReplacement={(entry) => approveReplacement(entry)} onOtherLogin={(entry) => markOtherLogin(entry)} onAddManualFact={addManualFact} onRevertOverride={revertOverride}
        />
      )}
      {storeUuid && <PeriodCloseDialog open={closeOpen} storeUuid={storeUuid} month={month} initialKind={closeKind} onClose={() => setCloseOpen(false)} onDone={() => { reloadAll(true); push('Период закрыт') }} />}
      {storeUuid && ts.data && <ClearPlanDialog open={clearOpen} storeUuid={storeUuid} month={month} employees={ts.data.employees} defaultStaffId={selected?.staffId} defaultDay={selected?.day || null} onClose={() => setClearOpen(false)} onDone={(m) => { push(m); reloadAll(true) }} />}
      {storeUuid && <DayOverrideDialog open={dayOpen} storeUuid={storeUuid} month={month} defaultDay={selected?.day || dayPanelDay || month + '-01'} onClose={() => setDayOpen(false)} onDone={(m) => { push(m); reloadAll(true) }} />}
      <ReopenDialog open={reopenOpen} periodId={reopenTarget.id} periodKey={reopenTarget.key} posted={reopenTarget.posted} onClose={() => { setReopenOpen(false); setReopenSel(null) }} onDone={() => { reloadAll(true); setReopenSel(null); push('Период открыт для исправления') }} />
      <PeriodHistory open={historyId != null} periodId={historyId} onClose={() => setHistoryId(null)} />
      <HistoryRefreshDialog open={historyOpen} currentStoreUuid={storeUuid} stores={storeList} month={month} onClose={() => setHistoryOpen(false)} onDone={() => { reloadAll(true); push('История из Эвотора загружена') }} />
      {storeUuid && <TemplateEditor open={tplOpen} storeUuid={storeUuid} month={month} templates={templates.data?.templates ?? []} onClose={() => setTplOpen(false)} onChanged={() => { reloadAll(true) }} />}
      <PeriodPanel
        open={periodOpen} periods={periods} canWrite={canWrite} canPost={canPost} canReopen={canReopen} canReopenPosted={canReopenPosted}
        onClose={() => setPeriodOpen(false)}
        onClosePeriod={(kind) => { setCloseKind(kind); setCloseOpen(true) }}
        onCloseMonthUnchanged={() => void closeMonthUnchanged()}
        onPost={(p) => void previewPost(p)}
        onReopen={(p) => { setReopenSel({ id: p.id, key: p.key, posted: p.status === 'posted' }); setReopenOpen(true) }}
        onExport={(p) => exportPeriodById(p.id, p.key)}
      />
      <ConfirmDialog
        open={confirmRequest != null}
        title={confirmRequest?.title || ''}
        text={confirmRequest?.text || ''}
        confirmLabel={confirmRequest?.confirmLabel}
        danger={confirmRequest?.danger}
        reasonRequired={confirmRequest?.reasonRequired}
        reasonLabel={confirmRequest?.reasonLabel}
        reasonPlaceholder={confirmRequest?.reasonPlaceholder}
        busy={busy === 'delete' || busy === 'reset' || busy === 'post' || busy === 'close-month'}
        onClose={() => { setConfirmRequest(null); confirmResolveRef.current?.(false); confirmResolveRef.current = null }}
        onConfirm={async (reason) => {
          const req = confirmRequest
          if (!req) return
          await req.onConfirm(reason)
          setConfirmRequest(null)
          confirmResolveRef.current?.(true)
          confirmResolveRef.current = null
        }}
      />
    </section>
  )
}
