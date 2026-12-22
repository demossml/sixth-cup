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
  option, height = 280, ariaLabel = 'График', className, onPointClick,
}: {
  option: Record<string, unknown>
  height?: number
  ariaLabel?: string
  className?: string
  onPointClick?: (params: { name?: string; dataIndex?: number; seriesName?: string; value?: unknown }) => void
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
  return <div ref={el} className={className} style={{ width: '100%', height, minWidth: 0, overflow: 'hidden' }} role="img" aria-label={ariaLabel} />
}
