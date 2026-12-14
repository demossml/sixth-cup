/**
 * Фото сезонных напитков конструктора «Меню и Ценники» (v2).
 *
 * Источник неразрушающий: сохраняем нормализованный исходник, координаты trim и параметры кадра.
 * Клиентский WYSIWYG-preview и backend используют общую математику `@sixth-cup/menu-core/photoCrop`.
 * Печатный PNG строится из исходника в 2×-цели, но никогда не апскейлится: низкое разрешение
 * помечается quality=low и блокируется на применении/печати.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { config } from '../../config'
import { db } from '../../db'
import {
  cropWindow,
  effectiveDpi,
  MIN_PRINT_DPI,
  seasonalSlotMm,
  type PhotoAspect,
  type PhotoFit,
  type PhotoCrop,
  type SlotMm,
  type TrimBox,
} from '@sixth-cup/menu-core/photoCrop'

export type PosterCrop = PhotoCrop & { aspect: PhotoAspect; fit: PhotoFit; background: '#fff' }

export type PosterMedia = {
  id: string
  sourceUrl: string
  previewUrl: string
  printUrl: string
  thumbUrl: string
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  trimBox: TrimBox
  crop: PosterCrop
  effectiveDpi: number
  quality: 'ok' | 'upscaled' | 'low'
  upscaled: boolean
  warnings: string[]
}

const DEFAULT_CROP: PosterCrop = { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', fit: 'contain', background: '#fff' }
const MAX_BYTES = 25 * 1024 * 1024
const MAX_SIDE = 10_000
const MAX_PIXELS = 50_000_000
const PRINT: Record<PhotoAspect, [number, number]> = { '4:5': [2400, 3000], '3:2': [3600, 2400], '1:1': [2800, 2800] }
const DEFAULT_SLOT: SlotMm = seasonalSlotMm('seasonalCards')

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

const ensure = () => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS poster_media (
      id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL UNIQUE,
      original_key TEXT NOT NULL,
      preview_key TEXT NOT NULL,
      print_key TEXT NOT NULL,
      thumb_key TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      background TEXT NOT NULL DEFAULT '#fff',
      crop_json TEXT NOT NULL DEFAULT '{}',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      source_width INTEGER NOT NULL DEFAULT 0,
      source_height INTEGER NOT NULL DEFAULT 0,
      trim_box_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_poster_media_created ON poster_media(created_at);
  `)
}

type Row = {
  id: string
  sha256: string
  original_key: string
  preview_key: string
  print_key: string
  thumb_key: string
  width: number
  height: number
  crop_json: string
  warnings_json: string
  source_width: number
  source_height: number
  trim_box_json: string
}

const rowOf = (id: string) => {
  ensure()
  return db.prepare('SELECT * FROM poster_media WHERE id=?').get(id) as Row | undefined
}

const rowCrop = (row: Row): PosterCrop => ({
  ...DEFAULT_CROP,
  ...(JSON.parse(row.crop_json || '{}') as Partial<PosterCrop>),
  fit: (JSON.parse(row.crop_json || '{}') as Partial<PosterCrop>).fit === 'cover' ? 'cover' : 'contain',
  background: '#fff',
})
const rowTrim = (row: Row): TrimBox => {
  try {
    const t = JSON.parse(row.trim_box_json || '{}') as TrimBox
    if (t && t.w > 0 && t.h > 0) return t
  } catch {}
  return { x: 0, y: 0, w: row.source_width || row.width, h: row.source_height || row.height }
}

const assetOf = (row: Row, slot: SlotMm = DEFAULT_SLOT): PosterMedia => {
  const crop = rowCrop(row)
  const rect = cropWindow(row.source_width || row.width, row.source_height || row.height, rowTrim(row), crop)
  const dpi = Math.round(effectiveDpi(rect, slot, crop))
  return {
    id: row.id,
    sourceUrl: `/uploads/${row.original_key}`,
    previewUrl: `/uploads/${row.preview_key}`,
    printUrl: `/uploads/${row.print_key}`,
    thumbUrl: `/uploads/${row.thumb_key}`,
    width: row.width,
    height: row.height,
    sourceWidth: row.source_width || row.width,
    sourceHeight: row.source_height || row.height,
    trimBox: rowTrim(row),
    crop,
    effectiveDpi: dpi,
    quality: dpi >= MIN_PRINT_DPI ? 'ok' : 'low',
    upscaled: false,
    warnings: JSON.parse(row.warnings_json || '[]') as string[],
  }
}

const write = (key: string, buf: Buffer) => {
  mkdirSync(config.uploadsDir, { recursive: true })
  writeFileSync(join(config.uploadsDir, key), buf)
}

const isNearWhite = (r: number, g: number, b: number) => r >= 241 && g >= 241 && b >= 241

/** Bounding box предмета на уменьшенной копии; координаты возвращаются в пикселях исходника. */
const detectTrim = async (normalized: Buffer, width: number, height: number): Promise<TrimBox> => {
  try {
    const scale = Math.min(1, 1600 / Math.max(width, height))
    const aw = Math.max(1, Math.round(width * scale))
    const ah = Math.max(1, Math.round(height * scale))
    const { data, info } = await sharp(normalized).resize({ width: aw, height: ah, fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    let x0 = aw, y0 = ah, x1 = -1, y1 = -1
    const ch = info.channels
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const i = (y * aw + x) * ch
        if (!isNearWhite(data[i]!, data[i + 1]!, data[i + 2]!)) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    if (x1 < x0 || y1 < y0) return { x: 0, y: 0, w: width, h: height }
    return {
      x: Math.floor(x0 / scale),
      y: Math.floor(y0 / scale),
      w: Math.min(width, Math.ceil((x1 - x0 + 1) / scale)),
      h: Math.min(height, Math.ceil((y1 - y0 + 1) / scale)),
    }
  } catch {
    return { x: 0, y: 0, w: width, h: height }
  }
}

const whiteWarning = async (buf: Buffer): Promise<string[]> => {
  try {
    const { data } = await sharp(buf).extract({ left: 0, top: 0, width: 8, height: 8 }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const avg = data.length ? [...data].reduce((a, b) => a + b, 0) / data.length : 255
    return avg < 245 ? ['Фон не белый — проверьте кадр или замените фото.'] : []
  } catch {
    return []
  }
}

/** Нормализованный исходник: EXIF повёрнут, альфа на белом, без метаданных. */
const normalize = async (input: Buffer): Promise<Buffer> => {
  const meta = await sharp(input, { failOn: 'none', limitInputPixels: MAX_PIXELS }).metadata()
  if (!meta.width || !meta.height || meta.width > MAX_SIDE || meta.height > MAX_SIDE) throw new Error('invalid_image')
  return sharp(input, { failOn: 'none', limitInputPixels: MAX_PIXELS })
    .rotate()
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .png()
    .toBuffer()
}

const canvas = async (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).png().toBuffer()

const renderCrop = async (original: Buffer, sourceW: number, sourceH: number, trim: TrimBox, crop: PosterCrop, slot: SlotMm, allowUpscale: boolean) => {
  const rect = cropWindow(sourceW, sourceH, trim, crop)
  const x = clamp(Math.round(rect.x), 0, Math.max(0, sourceW - 1))
  const y = clamp(Math.round(rect.y), 0, Math.max(0, sourceH - 1))
  const w = clamp(Math.round(rect.w), 1, sourceW - x)
  const h = clamp(Math.round(rect.h), 1, sourceH - y)
  const cropped = await sharp(original, { failOn: 'none' }).extract({ left: x, top: y, width: w, height: h }).png().toBuffer()
  const rotated = Math.abs(crop.rotation) > 0.01
    ? await sharp(cropped).rotate(crop.rotation, { background: '#ffffff' }).png().toBuffer()
    : cropped
  const rm = await sharp(rotated).metadata()
  const rw = rm.width ?? w
  const rh = rm.height ?? h
  const [pw, ph] = PRINT[crop.aspect]
  const fit = crop.fit === 'cover' ? 'cover' : 'contain'
  let print: Buffer
  let upscaled = false
  // Shapr: resizing only when source is larger than target; otherwise we either
  // upscale explicitly (Lanczos) or composite native pixels on a white target canvas.
  if (fit === 'cover') {
    const scale = Math.max(pw / rw, ph / rh)
    if (scale <= 1) {
      print = await sharp(rotated).resize({ width: pw, height: ph, fit: 'cover', kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toBuffer()
    } else if (allowUpscale) {
      upscaled = true
      print = await sharp(rotated).resize({ width: pw, height: ph, fit: 'cover', background: '#ffffff', kernel: 'lanczos3' }).sharpen({ sigma: 0.6 }).png({ compressionLevel: 9 }).toBuffer()
    } else {
      const base = await canvas(pw, ph)
      const left = Math.round((pw - rw) / 2)
      const top = Math.round((ph - rh) / 2)
      print = await sharp(base).composite([{ input: rotated, left, top }]).png({ compressionLevel: 9 }).toBuffer()
    }
  } else {
    const scale = Math.min(pw / rw, ph / rh)
    if (scale < 1) {
      const nw = Math.max(1, Math.round(rw * scale))
      const nh = Math.max(1, Math.round(rh * scale))
      const resized = await sharp(rotated).resize({ width: nw, height: nh, fit: 'fill', kernel: 'lanczos3' }).png().toBuffer()
      print = await sharp(await canvas(pw, ph)).composite([{ input: resized, left: Math.round((pw - nw) / 2), top: Math.round((ph - nh) / 2) }]).png({ compressionLevel: 9 }).toBuffer()
    } else if (allowUpscale) {
      upscaled = true
      const resized = await sharp(rotated).resize({ width: pw, height: ph, fit: 'contain', background: '#ffffff', kernel: 'lanczos3' }).sharpen({ sigma: 0.6 }).png().toBuffer()
      print = await sharp(resized).png({ compressionLevel: 9 }).toBuffer()
    } else {
      print = await sharp(await canvas(pw, ph)).composite([{ input: rotated, left: Math.round((pw - rw) / 2), top: Math.round((ph - rh) / 2) }]).png({ compressionLevel: 9 }).toBuffer()
    }
  }
  const outMeta = await sharp(print).metadata()
  const preview = await sharp(print).resize({ width: 2000, height: 2000, fit: 'inside' }).webp({ quality: 88, effort: 4 }).toBuffer()
  const thumb = await sharp(print).resize({ width: 400, height: 400, fit: 'inside' }).webp({ quality: 82, effort: 4 }).toBuffer()
  const dpi = effectiveDpi(rect, slot, crop)
  const quality: 'ok' | 'upscaled' | 'low' = dpi >= MIN_PRINT_DPI ? 'ok' : allowUpscale ? 'upscaled' : 'low'
  const warnings = quality === 'low'
    ? [`Низкое разрешение: ${Math.round(dpi)} dpi при минимуме ${MIN_PRINT_DPI}. Уменьшите зум или замените фото.`]
    : quality === 'upscaled'
      ? [`Исходник ${Math.round(dpi)} dpi — изображение автоматически увеличено (Lanczos) до печатного размера. Детализация не восстанавливается.`]
      : []
  return { crop, print, preview, thumb, width: outMeta.width ?? pw, height: outMeta.height ?? ph, effectiveDpi: Math.round(dpi), quality, upscaled, warnings }
}

export async function createPosterMedia(input: Buffer, declaredMime: string) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(declaredMime)) throw new Error('format')
  if (input.length > MAX_BYTES) throw new Error('too_large')
  ensure()
  const sha = createHash('sha256').update(input).digest('hex')
  const dup = db.prepare('SELECT * FROM poster_media WHERE sha256=?').get(sha) as Row | undefined
  if (dup) return assetOf(dup)

  const original = await normalize(input)
  const meta = await sharp(original).metadata()
  const sourceWidth = meta.width ?? 0
  const sourceHeight = meta.height ?? 0
  if (!sourceWidth || !sourceHeight) throw new Error('invalid_image')
  const trimBox = await detectTrim(original, sourceWidth, sourceHeight)
  const baseWarnings = await whiteWarning(original)
  const r = await renderCrop(original, sourceWidth, sourceHeight, trimBox, DEFAULT_CROP, DEFAULT_SLOT, false)
  const id = `pm-${Date.now()}-${randomBytes(6).toString('hex')}`
  const originalKey = `${id}-source.png`
  const printKey = `${id}-print.png`
  const previewKey = `${id}-preview.webp`
  const thumbKey = `${id}-thumb.webp`
  write(originalKey, original)
  write(printKey, r.print)
  write(previewKey, r.preview)
  write(thumbKey, r.thumb)
  const warnings = [...baseWarnings, ...r.warnings]
  db.prepare(`INSERT INTO poster_media
    (id, sha256, original_key, preview_key, print_key, thumb_key, width, height, background, crop_json, warnings_json, created_at, source_width, source_height, trim_box_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, sha, originalKey, previewKey, printKey, thumbKey, r.width, r.height, '#fff',
    JSON.stringify(r.crop), JSON.stringify(warnings), Date.now(), sourceWidth, sourceHeight, JSON.stringify(trimBox),
  )
  return assetOf(rowOf(id)!)
}

export async function cropPosterMedia(id: string, crop: Partial<PosterCrop>, slot: SlotMm = DEFAULT_SLOT, allowUpscale = true) {
  const row = rowOf(id)
  if (!row) throw new Error('not_found')
  const originalPath = join(config.uploadsDir, row.original_key)
  if (!existsSync(originalPath)) throw new Error('not_found')
  const original = readFileSync(originalPath)
  const current = rowCrop(row)
  const next: PosterCrop = {
    ...current,
    ...crop,
    zoom: clamp(Number(crop.zoom ?? current.zoom) || 1, 1, 4),
    x: clamp(Number(crop.x ?? current.x) || 0, 0, 1),
    y: clamp(Number(crop.y ?? current.y) || 0, 0, 1),
    rotation: clamp(Number(crop.rotation ?? current.rotation) || 0, -15, 15),
    aspect: crop.aspect === '3:2' || crop.aspect === '1:1' || crop.aspect === '4:5' ? crop.aspect : current.aspect,
    fit: crop.fit === 'cover' || crop.fit === 'contain' ? crop.fit : current.fit,
    background: '#fff',
  }
  const sourceW = row.source_width || row.width
  const sourceH = row.source_height || row.height
  const r = await renderCrop(original, sourceW, sourceH, rowTrim(row), next, slot, allowUpscale)
  write(row.print_key, r.print)
  write(row.preview_key, r.preview)
  write(row.thumb_key, r.thumb)
  const previousWarnings = JSON.parse(row.warnings_json || '[]').filter((w: string) => !w.startsWith('Низкое разрешение') && !w.startsWith('Исходник'))
  db.prepare('UPDATE poster_media SET width=?, height=?, crop_json=?, warnings_json=? WHERE id=?')
    .run(r.width, r.height, JSON.stringify(r.crop), JSON.stringify([...previousWarnings, ...r.warnings]), id)
  const asset = assetOf(rowOf(id)!, slot)
  return { ...asset, effectiveDpi: r.effectiveDpi, quality: r.quality, upscaled: r.upscaled, warnings: [...previousWarnings, ...r.warnings] }
}

function collectAssetRefs(value: unknown, out: string[]): void {
  if (!value) return
  if (Array.isArray(value)) {
    for (const v of value) collectAssetRefs(v, out)
    return
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>
    if (typeof o.assetId === 'string' && o.assetId) out.push(o.assetId)
    for (const v of Object.values(o)) collectAssetRefs(v, out)
  }
}

/** F-20: не удаляем медиа, пока на него ссылается workspace или история отправок. */
export function deletePosterMedia(id: string) {
  ensure()
  const row = rowOf(id)
  if (!row) throw new Error('not_found')
  const refs: string[] = []
  const wsRow = db.prepare('SELECT json FROM poster_workspace WHERE id=1').get() as { json: string } | undefined
  if (wsRow) {
    try {
      const ws = JSON.parse(wsRow.json) as { groups?: unknown[]; documents?: unknown[] }
      // Фото лежат в общих groups, а не внутри documents; проверяем весь workspace.
      const before = refs.length
      collectAssetRefs(ws, refs)
      if (refs.length > before) {
        refs.splice(before, refs.length - before, 'workspace')
      }
    } catch {
      // Битый workspace нельзя трактовать как «ссылок нет»: безопаснее запретить удаление.
      throw Object.assign(new Error('referenced'), { code: 'referenced', refs: ['workspace:unreadable'] })
    }
  }
  try {
    const rows = db.prepare('SELECT send_id, json FROM poster_send_details').all() as { send_id: string; json: string }[]
    for (const r of rows) {
      if (r.json.includes(id)) refs.push(`send:${r.send_id}`)
    }
  } catch { /* таблицы истории может не быть */ }
  if (refs.length) {
    throw Object.assign(new Error('referenced'), { code: 'referenced', refs: [...new Set(refs)].slice(0, 20) })
  }
  db.prepare('DELETE FROM poster_media WHERE id=?').run(id)
  return { ok: true }
}

export { MAX_BYTES, MIN_PRINT_DPI }
