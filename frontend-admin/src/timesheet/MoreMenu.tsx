import { useEffect } from 'react'
import { Button } from '../ui/kit'

export default function MoreMenu({
  open, canWrite, onClose, onExport, onHistory, onHistoryRefresh, onCopy, onPublish, onDayOverride, onClearPlan, onSettings,
}: {
  open: boolean
  canWrite: boolean
  onClose: () => void
  onExport: (format: 'csv' | 'xlsx' | 'json' | 't13') => void
  onHistory: () => void
  onHistoryRefresh: () => void
  onCopy: () => void
  onPublish: () => void
  onDayOverride: () => void
  onClearPlan: () => void
  onSettings: () => void
}) {
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!(e.target as HTMLElement | null)?.closest('.ts-morewrap')) onClose() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open, onClose])
  if (!open) return null
  const act = (fn: () => void) => () => { onClose(); fn() }
  return (
    <div className="ts-moremenu" role="menu" aria-label="Дополнительные действия">
      {canWrite && <Button size="sm" variant="ghost" onClick={act(onDayOverride)}>День для всех…</Button>}
      {canWrite && <Button size="sm" variant="ghost" onClick={act(onClearPlan)}>Очистить по фильтру…</Button>}
      <Button size="sm" variant="ghost" onClick={act(onHistory)}>История периода</Button>
      <Button size="sm" variant="ghost" onClick={act(onHistoryRefresh)}>Загрузить историю из Эвотора</Button>
      {canWrite && <Button size="sm" variant="ghost" onClick={act(onCopy)}>Копировать прошлый месяц</Button>}
      {canWrite && <Button size="sm" variant="ghost" onClick={act(onPublish)}>Опубликовать для кассы</Button>}
      <Button size="sm" variant="ghost" onClick={act(() => onExport('csv'))}>Экспорт CSV</Button>
      <Button size="sm" variant="ghost" onClick={act(() => onExport('xlsx'))}>Экспорт XLSX</Button>
      <Button size="sm" variant="ghost" onClick={act(() => onExport('json'))}>Экспорт JSON</Button>
      <Button size="sm" variant="ghost" onClick={act(() => onExport('t13'))}>Экспорт Т-13</Button>
      <Button size="sm" variant="ghost" onClick={act(onSettings)}>Настройки табеля</Button>
    </div>
  )
}
