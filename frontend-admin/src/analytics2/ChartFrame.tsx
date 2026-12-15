import { useState, type ReactNode } from 'react'
import { Button, Card, EmptyState, ErrorBox, Skeleton } from '../ui/kit'
import { downloadCsv } from '../lib/csv'
import { useBreakpoint } from './useBreakpoint'

type CsvSpec = { filename: string; headers: string[]; rows: (string | number)[][] }
type ChartCtx = { isMobile: boolean; height: number; tableMode: boolean }

export function ChartFrame({
  title, subtitle, ariaLabel, size = 'md', height, mobileHeight, onExpand, actions, children, table, csv, loading, error, empty, emptyText, onRetry, className,
}: {
  title: string
  subtitle?: ReactNode
  ariaLabel?: string
  size?: 'sm' | 'md' | 'lg'
  height?: number
  mobileHeight?: number
  onExpand?: () => void
  actions?: ReactNode
  children: ReactNode | ((ctx: ChartCtx) => ReactNode)
  table?: ReactNode | (() => ReactNode)
  csv?: (() => void) | CsvSpec
  loading?: boolean
  error?: string
  empty?: boolean
  emptyText?: string
  onRetry?: () => void
  className?: string
}) {
  const bp = useBreakpoint()
  const [showTable, setShowTable] = useState(false)
  const sizeDesktop = size === 'sm' ? 200 : size === 'lg' ? 340 : 280
  const sizeMobile = size === 'sm' ? 180 : size === 'lg' ? 260 : 230
  const h = bp === 'mobile' ? (mobileHeight ?? sizeMobile) : bp === 'tablet' ? Math.round(((height ?? sizeDesktop) + (mobileHeight ?? sizeMobile)) / 2) : (height ?? sizeDesktop)
  const hasTable = !!table
  const exportCsv = () => {
    if (!csv) return
    if (typeof csv === 'function') csv()
    else downloadCsv(csv.filename, csv.headers, csv.rows)
  }
  return (
    <Card className={`chart-card ${className ?? ''}`.trim()} pad={false}>
      <div className="chart-card__head">
        <div className="chart-card__titles">
          <div className="chart-card__title">{title}</div>
          {subtitle && <div className="chart-card__sub">{subtitle}</div>}
        </div>
        <div className="chart-card__actions">
          {actions}
          {hasTable && (
            <Button variant="ghost" size="sm" aria-label={showTable ? 'Показать график' : 'Показать таблицу'} onClick={() => setShowTable((v) => !v)}>
              {showTable ? 'График' : 'Таблица'}
            </Button>
          )}
          {csv && <Button variant="ghost" size="sm" aria-label="Скачать CSV" onClick={exportCsv}>CSV</Button>}
          {onExpand && <Button variant="ghost" size="sm" aria-label="Развернуть" onClick={onExpand}>↗</Button>}
        </div>
      </div>
      {loading ? (
        <div className="chart-card__body" style={{ height: h }}><Skeleton className="h-full" /></div>
      ) : error ? (
        <div className="chart-card__body"><ErrorBox message={error} onRetry={onRetry} /></div>
      ) : empty ? (
        <div className="chart-card__body"><EmptyState title={emptyText ?? 'Нет данных'} /></div>
      ) : showTable && table ? (
        <div className="chart-card__table">{typeof table === 'function' ? table() : table}</div>
      ) : (
        <div className="chart-card__body" style={{ height: h }} aria-label={ariaLabel}>
          {typeof children === 'function' ? children({ isMobile: bp === 'mobile', height: h, tableMode: showTable }) : children}
        </div>
      )}
    </Card>
  )
}
