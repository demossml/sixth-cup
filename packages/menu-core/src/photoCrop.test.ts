import { describe, expect, it } from 'vitest'
import { cropWindow, effectiveDpi, maxZoomForDpi, MIN_PRINT_DPI, seasonalSlotMm } from './photoCrop'

const trim = { x: 0, y: 0, w: 1200, h: 900 }

describe('photoCrop', () => {
  it('cover: zoom 1 takes maximal aspect box', () => {
    const r = cropWindow(1200, 900, trim, { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'cover' })
    expect(r.w).toBe(720)
    expect(r.h).toBe(900)
    expect(r.x).toBe(240)
  })

  it('contain: zoom 1 keeps the whole trimmed image', () => {
    const r = cropWindow(1200, 900, trim, { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'contain' })
    expect(r.w).toBe(1200)
    expect(r.h).toBe(900)
    expect(r.x).toBe(0)
  })

  it('zoom and focus are clamped to the trimmed image', () => {
    const r = cropWindow(1200, 900, trim, { zoom: 3, x: 0, y: 1, rotation: 0, aspect: '4:5', fit: 'contain' })
    expect(r.w).toBe(400)
    expect(r.h).toBe(300)
    expect(r.x).toBe(0)
    expect(r.y).toBe(600)
  })

  it('quality is below 300 dpi on a small source and maxZoom follows the limit', () => {
    const small = { x: 0, y: 0, w: 300, h: 400 }
    const slot = seasonalSlotMm('seasonalCards')
    const r = cropWindow(300, 400, small, { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'contain' })
    expect(effectiveDpi(r, slot, { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'contain' })).toBeLessThan(MIN_PRINT_DPI)
    expect(maxZoomForDpi(300, 400, small, { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'contain' }, slot)).toBe(0)
  })

  it('big source supports 2x print resolution and allows zoom until 300 dpi', () => {
    const big = { x: 0, y: 0, w: 3000, h: 4000 }
    const slot = seasonalSlotMm('seasonalCards')
    const base = { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5' as const, fit: 'contain' as const }
    expect(effectiveDpi(cropWindow(3000, 4000, big, base), slot, base)).toBeGreaterThan(300)
    expect(maxZoomForDpi(3000, 4000, big, base, slot)).toBeGreaterThan(1)
  })
})
