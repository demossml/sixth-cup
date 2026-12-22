import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { BarChart, HeatmapChart, LineChart, RadarChart, ScatterChart } from 'echarts/charts'
import { AriaComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, RadarComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  BarChart, LineChart, HeatmapChart, RadarChart, ScatterChart,
  GridComponent, LegendComponent, TooltipComponent, VisualMapComponent,
  MarkLineComponent, MarkAreaComponent, RadarComponent, AriaComponent, CanvasRenderer,
])

export function EChart({
  option, height = 280, ariaLabel = 'График', className, onPointClick, exportable = false, exportName = 'chart',
}: {
  option: Record<string, unknown>
  height?: number
  ariaLabel?: string
  className?: string
  onPointClick?: (params: { name?: string; dataIndex?: number; seriesName?: string; value?: unknown }) => void
  exportable?: boolean
  exportName?: string
}) {
  const el = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  const clickRef = useRef(onPointClick)
  clickRef.current = onPointClick
  useEffect(() => {
    if (!el.current) return
    const c = echarts.init(el.current)
    chart.current = c
    const ro = new ResizeObserver(() => c.resize())
    ro.observe(el.current)
    c.on('click', (p) => clickRef.current?.(p as never))
    return () => { ro.disconnect(); c.dispose(); chart.current = null }
  }, [])
  useEffect(() => { chart.current?.setOption(option, true) }, [option])

  const imageData = () => chart.current?.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' })
  const downloadPng = () => {
    const url = imageData()
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.download = `${exportName}.png`
    a.click()
  }
  const copyPng = async () => {
    const url = imageData()
    if (!url) return
    try {
      const blob = await (await fetch(url)).blob()
      const Win = window as unknown as { ClipboardItem?: new (data: Record<string, Blob>) => unknown }
      const nav = navigator as Navigator & { clipboard?: { write?: (items: unknown[]) => Promise<void> } }
      if (Win.ClipboardItem && nav.clipboard?.write) {
        await nav.clipboard.write([new Win.ClipboardItem({ 'image/png': blob })])
        return
      }
    } catch { /* fallback to download */ }
    downloadPng()
  }

  const btn: React.CSSProperties = {
    border: '1px solid var(--c-border)', background: 'transparent', color: 'var(--c-fg-muted)',
    borderRadius: 6, padding: '1px 6px', fontSize: 10, lineHeight: '16px', cursor: 'pointer', fontFamily: 'inherit',
  }
  if (!exportable) {
    return <div ref={el} className={className} style={{ width: '100%', height, minWidth: 0, overflow: 'hidden' }} role="img" aria-label={ariaLabel} />
  }
  return (
    <div style={{ width: '100%', height, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ height: 20, flex: '0 0 20px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 4 }}>
        <button type="button" style={btn} title="Скачать PNG" onClick={downloadPng}>PNG</button>
        <button type="button" style={btn} title="Скопировать изображение" onClick={() => void copyPng()}>Копировать</button>
      </div>
      <div ref={el} className={className} style={{ width: '100%', height: Math.max(40, height - 20), minWidth: 0, overflow: 'hidden', flex: '1 1 auto' }} role="img" aria-label={ariaLabel} />
    </div>
  )
}
