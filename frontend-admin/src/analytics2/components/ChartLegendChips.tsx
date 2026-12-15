export function ChartLegendChips({ items, onToggle }: {
  items: { key: string; label: string; color: string; active?: boolean }[]
  onToggle?: (key: string) => void
}) {
  return (
    <div className="chart-legend-chips" role="group" aria-label="Серии графика">
      {items.map((it) => (
        <button
          key={it.key}
          type="button"
          className={`chart-legend-chip ${it.active === false ? 'is-off' : ''}`}
          aria-pressed={it.active !== false}
          onClick={() => onToggle?.(it.key)}
        >
          <i style={{ background: it.color }} />
          {it.label}
        </button>
      ))}
    </div>
  )
}
