/**
 * Фото сезонных напитков конструктора «Меню и Ценники».
 *
 * JPEG/PNG/WebP → нормализованный PNG (sRGB, белый фон) → авто-обрезка белых полей →
 * вписывание в не-квадратную пропорцию → WebP-превью и PNG для печати 300 dpi.
 * Оригинал храним, чтобы кадрирование было неразрушающим.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { config } from '../../config'
import { db } from '../../db'

export type CropAspect = '4:5' | '3:2' | '1:1'

export type PosterCrop = {
  zoom: number
  x: number
  y: number
  rotation: number
  aspect: CropAspect
  background: '#fff'
}

export type PosterMedia = {
  id: string
  previewUrl: string
  printUrl: string
  thumbUrl: string
  width: number
  height: number
  crop: PosterCrop
  warnings: string[]
}

const DEFAULT_CROP: PosterCrop = { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: '4:5', background: '#fff' }
const MAX_BYTES = 15 * 1024 * 1024
const MAX_SIDE = 8000
const PRINT: Record<CropAspect, [number, number]> = { '4:5': [1200, 1500], '3:2': [1800, 1200], '1:1': [1400, 1400] }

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
      created_at INTEGER NOT NULL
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
}

const rowOf = (id: string) => {
  ensure()
  return db.prepare('SELECT * FROM poster_media WHERE id=?').get(id) as Row | undefined
}

const assetOf = (row: Row): PosterMedia => ({
  id: row.id,
  previewUrl: `/uploads/${row.preview_key}`,
  printUrl: `/uploads/${row.print_key}`,
  thumbUrl: `/uploads/${row.thumb_key}`,
  width: row.width,
  height: row.height,
  crop: { ...DEFAULT_CROP, ...(JSON.parse(row.crop_json || '{}') as Partial<PosterCrop>) },
  warnings: JSON.parse(row.warnings_json || '[]') as string[],
})

const write = (key: string, buf: Buffer) => {
  mkdirSync(config.uploadsDir, { recursive: true })
  writeFileSync(join(config.uploadsDir, key), buf)
}

const whiteWarning = async (buf: Buffer): Promise<string[]> => {
  try {
    const { data } = await sharp(buf).extract({ left: 0, top: 0, width: 8, height: 8 }).raw().toBuffer({ resolveWithObject: true }) as unknown as { data: Buffer }
    const avg = data.length ? [...data].reduce((a, b) => a + b, 0) / data.length : 255
    return avg < 245 ? ['Фон не белый — проверьте кадр или порог белого.'] : []
  } catch {
    return []
  }
}

/** Нормализованный оригинал: EXIF повёрнут, альфа сплющена на белый, без метаданных. */
const normalize = async (input: Buffer): Promise<Buffer> => {
  const meta = await sharp(input, { failOn: 'none', limitInputPixels: 40_000_000 }).metadata()
  if (!meta.width || !meta.height || meta.width > MAX_SIDE || meta.height > MAX_SIDE) throw new Error('invalid_image')
  return sharp(input, { failOn: 'none', limitInputPixels: 40_000_000 })
    .rotate()
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .png()
    .toBuffer()
}

const trim = async (buf: Buffer): Promise<Buffer> => {
  try {
    return await sharp(buf).trim({ background: '#ffffff', threshold: 14 }).png().toBuffer()
  } catch {
    return buf
  }
}

const renderCrop = async (original: Buffer, crop: PosterCrop) => {
  const c: PosterCrop = {
    zoom: clamp(Number(crop.zoom) || 1, 1, 3),
    x: clamp(Number(crop.x) || 0.5, 0, 1),
    y: clamp(Number(crop.y) || 0.5, 0, 1),
    rotation: clamp(Number(crop.rotation) || 0, -15, 15),
    aspect: crop.aspect === '3:2' || crop.aspect === '1:1' ? crop.aspect : '4:5',
    background: '#fff',
  }
  const rotated = await sharp(original, { failOn: 'none' }).rotate(c.rotation, { background: '#ffffff' }).png().toBuffer()
  const base = await trim(rotated)
  const meta = await sharp(base).metadata()
  const sw = meta.width ?? 0
  const sh = meta.height ?? 0
  if (!sw || !sh) throw new Error('invalid_image')
  const aspect = c.aspect === '4:5' ? 4 / 5 : c.aspect === '3:2' ? 3 / 2 : 1
  let cw = Math.min(sw, sh * aspect) / c.zoom
  let ch = cw / aspect
  if (ch > sh) {
    ch = sh / c.zoom
    cw = ch * aspect
  }
  const cx = clamp(c.x * sw, cw / 2, sw - cw / 2)
  const cy = clamp(c.y * sh, ch / 2, sh - ch / 2)
  const left = Math.round(cx - cw / 2)
  const top = Math.round(cy - ch / 2)
  const cropped = await sharp(base)
    .extract({ left: clamp(left, 0, Math.max(0, sw - Math.round(cw))), top: clamp(top, 0, Math.max(0, sh - Math.round(ch))), width: Math.max(1, Math.round(cw)), height: Math.max(1, Math.round(ch)) })
    .png()
    .toBuffer()
  const [pw, ph] = PRINT[c.aspect]
  const print = await sharp(cropped).resize({ width: pw, height: ph, fit: 'contain', background: '#ffffff', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer()
  const preview = await sharp(print).resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 86, effort: 4 }).toBuffer()
  const thumb = await sharp(print).resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82, effort: 4 }).toBuffer()
  const outMeta = await sharp(print).metadata()
  return { crop: c, print, preview, thumb, width: outMeta.width ?? pw, height: outMeta.height ?? ph }
}

export async function createPosterMedia(input: Buffer, declaredMime: string) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(declaredMime)) throw new Error('format')
  if (input.length > MAX_BYTES) throw new Error('too_large')
  ensure()
  const sha = createHash('sha256').update(input).digest('hex')
  const dup = db.prepare('SELECT * FROM poster_media WHERE sha256=?').get(sha) as Row | undefined
  if (dup) return assetOf(dup)

  const original = await normalize(input)
  const warnings = await whiteWarning(original)
  const r = await renderCrop(original, DEFAULT_CROP)
  const id = `pm-${Date.now()}-${randomBytes(6).toString('hex')}`
  const originalKey = `${id}-source.png`
  const printKey = `${id}-print.png`
  const previewKey = `${id}-preview.webp`
  const thumbKey = `${id}-thumb.webp`
  write(originalKey, original)
  write(printKey, r.print)
  write(previewKey, r.preview)
  write(thumbKey, r.thumb)
  db.prepare(`INSERT INTO poster_media
    (id, sha256, original_key, preview_key, print_key, thumb_key, width, height, background, crop_json, warnings_json, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, sha, originalKey, previewKey, printKey, thumbKey, r.width, r.height, '#fff',
    JSON.stringify(r.crop), JSON.stringify(warnings), Date.now(),
  )
  return assetOf(rowOf(id)!)
}

export async function cropPosterMedia(id: string, crop: Partial<PosterCrop>) {
  const row = rowOf(id)
  if (!row) throw new Error('not_found')
  const originalPath = join(config.uploadsDir, row.original_key)
  if (!existsSync(originalPath)) throw new Error('not_found')
  const original = readFileSync(originalPath)
  const current = { ...DEFAULT_CROP, ...(JSON.parse(row.crop_json || '{}') as Partial<PosterCrop>) }
  const next: PosterCrop = {
    ...current,
    ...crop,
    aspect: crop.aspect === '3:2' || crop.aspect === '1:1' ? crop.aspect : crop.aspect === '4:5' ? '4:5' : current.aspect,
    background: '#fff',
  }
  const r = await renderCrop(original, next)
  const printKey = row.print_key
  const previewKey = row.preview_key
  const thumbKey = row.thumb_key
  write(printKey, r.print)
  write(previewKey, r.preview)
  write(thumbKey, r.thumb)
  db.prepare('UPDATE poster_media SET width=?, height=?, crop_json=?, warnings_json=? WHERE id=?')
    .run(r.width, r.height, JSON.stringify(r.crop), JSON.stringify(JSON.parse(row.warnings_json || '[]')), id)
  return assetOf(rowOf(id)!)
}

export function deletePosterMedia(id: string) {
  ensure()
  const row = rowOf(id)
  if (!row) throw new Error('not_found')
  // Не удаляем файлы сразу: на них могут ссылаться старые версии 문서/история отправок.
  db.prepare('DELETE FROM poster_media WHERE id=?').run(id)
  return { ok: true }
}

export { MAX_BYTES }
