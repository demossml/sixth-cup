import { useState, type ReactNode } from 'react'
import { Button, Card } from '../ui/kit'
import { useBreakpoint } from './useBreakpoint'

/** Карточка графика: заголовок/действия, адаптивная высота, table-view, CSV и подсказка пустого состояния. */
export function ChartFrame({
  title, subtitle, actions, children, table, csv, height = 300, mobileHeight = 230, className,
}: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  table?: ReactNode
  csv?: () => void
  height?: number
  mobileHeight?: number
  className?: string
}) {
  const bp = useBreakpoint()
  const [showTable, setShowTable] = useState(false)
  const h = bp === 'mobile' ? mobileHeight : bp === 'tablet' ? Math.round((height + mobileHeight) / 2) : height
  return (
    <Card className={`chart-card ${className ?? ''}`.trim()} pad={false}>
      <div className="chart-card__head">
        <div className="chart-card__titles">
          <div className="chart-card__title">{title}</div>
          {subtitle && <div className="chart-card__sub">{subtitle}</div>}
        </div>
        <div className="chart-card__actions">
          {actions}
          {table && (
            <Button variant="ghost" size="sm" onClick={() => setShowTable((v) => !v)}>
              {showTable ? 'График' : 'Таблица'}
            </Button>
          )}
          {csv && <Button variant="ghost" size="sm" onClick={csv}>CSV</Button>}
        </div>
      </div>
      {showTable && table ? (
        <div className="chart-card__table">{table}</div>
      ) : (
        <div className="chart-card__body" style={{ height: h }}>{children}</div>
      )}
    </Card>
  )
}
