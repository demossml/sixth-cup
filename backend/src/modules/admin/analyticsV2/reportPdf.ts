/**
 * Универсальный PDF-экспорт отчётов/таблиц админки.
 * Кириллица через Golos Text из backend/assets/fonts; PDFKit уже используется меню-макетами.
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))

type PdfDoc = {
  font(font: string): PdfDoc
  registerFont(name: string, path: string): PdfDoc
  rect(x: number, y: number, w: number, h: number): PdfDoc
  fill(): PdfDoc
  fontSize(n: number): PdfDoc
  fillColor(c: string): PdfDoc
  text(s: string, x?: number, y?: number, opts?: Record<string, unknown>): PdfDoc
  moveDown(n?: number): PdfDoc
  addPage(): PdfDoc
  strokeColor(c: string): PdfDoc
  lineWidth(n: number): PdfDoc
  moveTo(x: number, y: number): PdfDoc
  lineTo(x: number, y: number): PdfDoc
  stroke(): PdfDoc
  on(ev: string, fn: (...a: unknown[]) => void): PdfDoc
  end(): void
  bufferedPageRange(): { start: number; count: number }
  switchToPage(n: number): PdfDoc
  page: { width: number; height: number; margins: { left: number; right: number; top: number; bottom: number } }
  y: number
}

export type PdfColumn = { key: string; label: string; align?: 'left' | 'right' | 'center'; width?: number }
export type PdfTableSection = {
  title?: string
  columns: PdfColumn[]
  rows: Array<Record<string, unknown> | unknown[]>
  totals?: Record<string, unknown> | unknown[]
}
export type PdfReportInput = {
  title: string
  subtitle?: string
  meta?: string[]
  sections: PdfTableSection[]
  landscape?: boolean
  footer?: string
}

function fontsDir(): string | null {
  const candidates = [
    resolve(here, '../../../assets/fonts'),
    resolve(here, '../../../../assets/fonts'),
    resolve(here, '../../assets/fonts'),
    resolve(here, '../assets/fonts'),
    resolve(process.cwd(), 'backend/assets/fonts'),
    resolve(process.cwd(), 'assets/fonts'),
  ]
  return candidates.find((dir) => existsSync(join(dir, 'GolosText-400.ttf'))) ?? null
}

function cellValue(row: Record<string, unknown> | unknown[], key: string, index: number): string {
  const v = Array.isArray(row) ? row[index] : row[key]
  if (v == null) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  if (typeof v === 'boolean') return v ? 'да' : 'нет'
  if (typeof v === 'object') {
    try { return JSON.stringify(v).slice(0, 200) } catch { return '' }
  }
  return String(v).replace(/\s+/g, ' ').slice(0, 200)
}

export function renderReportPdf(input: PdfReportInput): Promise<Buffer> {
  const PDFDocument = require('pdfkit') as new (opts: Record<string, unknown>) => PdfDoc
  const doc = new PDFDocument({
    size: 'A4',
    layout: input.landscape ? 'landscape' : 'portrait',
    margin: 32,
    bufferPages: true,
    info: { Title: input.title, Author: '6.7 Coffee', Subject: input.subtitle || input.title, Creator: '6.7 Coffee admin' },
  })
  const chunks: Buffer[] = []
  doc.on('data', (c: unknown) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))))
  const done = new Promise<Buffer>((resolvePdf) => {
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)))
  })

  const fonts = fontsDir()
  const regular = fonts && existsSync(join(fonts, 'GolosText-400.ttf')) ? join(fonts, 'GolosText-400.ttf') : null
  const bold = fonts && existsSync(join(fonts, 'GolosText-600.ttf')) ? join(fonts, 'GolosText-600.ttf') : null
  if (regular) doc.registerFont('body', regular)
  if (bold) doc.registerFont('bodyBold', bold)
  const body = regular ? 'body' : 'Helvetica'
  const bodyBold = bold ? 'bodyBold' : 'Helvetica-Bold'

  const left = 32
  const pageWidth = () => doc.page.width - left * 2
  const bottom = () => doc.page.height - 42
  let y = 32

  const newPage = () => {
    doc.addPage()
    y = 32
  }
  const ensure = (height: number) => {
    if (y + height > bottom()) newPage()
  }
  const text = (s: string, x: number, yy: number, w: number, opts: Record<string, unknown> = {}) => {
    doc.font(opts.bold ? bodyBold : body).fontSize(Number(opts.size ?? 9)).fillColor(String(opts.color ?? '#1f2937'))
      .text(s, x, yy, { width: w, lineBreak: false, ellipsis: true, align: String(opts.align ?? 'left') })
  }

  // Header
  doc.font(bodyBold).fontSize(16).fillColor('#0f172a').text(input.title, left, y, { width: pageWidth(), lineBreak: false, ellipsis: true })
  y += 24
  if (input.subtitle) {
    doc.font(body).fontSize(9).fillColor('#64748b').text(input.subtitle, left, y, { width: pageWidth(), lineBreak: false, ellipsis: true })
    y += 16
  }
  for (const line of input.meta ?? []) {
    doc.font(body).fontSize(8).fillColor('#64748b').text(line, left, y, { width: pageWidth(), lineBreak: false, ellipsis: true })
    y += 12
  }
  if (input.meta?.length || input.subtitle) y += 6

  for (const section of input.sections) {
    if (section.title) {
      ensure(34)
      y += 6
      doc.font(bodyBold).fontSize(11).fillColor('#0f172a').text(section.title, left, y, { width: pageWidth(), lineBreak: false, ellipsis: true })
      y += 18
    }
    const cols = section.columns
    const totalW = pageWidth()
    const specified = cols.reduce((s, c) => s + (c.width ?? 0), 0)
    const autoCount = cols.filter((c) => !c.width).length
    const autoW = autoCount > 0 ? (totalW - specified) / autoCount : 0
    const widths = cols.map((c) => c.width ? c.width : autoW)
    const scale = widths.reduce((s, w) => s + w, 0) > totalW ? totalW / widths.reduce((s, w) => s + w, 0) : 1
    const colW = widths.map((w) => w * scale)
    const rowH = 16
    const drawHeader = () => {
      doc.fillColor('#f1f5f9').rect(left, y - 2, totalW, rowH + 4).fill()
      let x = left
      cols.forEach((c, i) => {
        text(c.label, x + 3, y, colW[i] - 6, { size: 7.5, bold: true, color: '#334155', align: c.align ?? 'left' })
        x += colW[i]
      })
      y += rowH + 4
      doc.strokeColor('#cbd5e1').lineWidth(0.5).moveTo(left, y - 1).lineTo(left + totalW, y - 1).stroke()
    }
    ensure(rowH + 24)
    drawHeader()
    for (const row of section.rows) {
      if (y + rowH > bottom()) {
        newPage()
        drawHeader()
      }
      let x = left
      cols.forEach((c, i) => {
        text(cellValue(row, c.key, i), x + 3, y, colW[i] - 6, { size: 7.5, align: c.align ?? 'left' })
        x += colW[i]
      })
      y += rowH
    }
    if (section.totals) {
      ensure(rowH + 8)
      doc.strokeColor('#cbd5e1').lineWidth(0.5).moveTo(left, y - 1).lineTo(left + totalW, y - 1).stroke()
      let x = left
      cols.forEach((c, i) => {
        text(cellValue(section.totals!, c.key, i), x + 3, y + 2, colW[i] - 6, { size: 7.5, bold: true, color: '#0f172a', align: c.align ?? 'left' })
        x += colW[i]
      })
      y += rowH + 4
    }
    y += 8
  }

  // Footer with page numbers
  const range = doc.bufferedPageRange()
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i)
    doc.font(body).fontSize(7).fillColor('#94a3b8')
      .text(`${input.footer || '6.7 Coffee'} · ${i + 1}/${range.count}`, left, doc.page.height - 24, { width: pageWidth(), align: 'right', lineBreak: false })
  }
  doc.end()
  return done
}
