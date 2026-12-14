/** Фото сезонных напитков: JPEG с белыми полями обрезается и раскладывается по вариантам. */
import { beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

const dir = mkdtempSync(join(tmpdir(), 'sc-poster-media-'))
process.env.DB_PATH = join(dir, 'test.db')
process.env.KEYS_PATH = join(dir, 'keys.json')
process.env.UPLOADS_DIR = join(dir, 'uploads')
process.env.ADMIN_TOKEN = 'test-admin'
process.env.ADMIN_MARKETER_TOKEN = 'test-manager'
process.env.NODE_ENV = 'development'

const { app } = await import('../app')
type Asset = { id: string; previewUrl: string; printUrl: string; thumbUrl: string; sourceUrl: string; sourceWidth: number; sourceHeight: number; width: number; height: number; quality: string; upscaled?: boolean; effectiveDpi: number; crop: { aspect: string } }

const H = { 'X-Admin-Token': 'test-admin' }
const jpeg = async () => sharp({
  create: { width: 2000, height: 1600, channels: 3, background: '#ffffff' },
}).composite([{ input: await sharp({
  create: { width: 1200, height: 1500, channels: 3, background: '#222222' },
}).png().toBuffer(), left: 400, top: 50 }]).jpeg({ quality: 92 }).toBuffer()

const upload = async (buf: Buffer, type = 'image/jpeg', name = 'drink.jpg') => {
  const fd = new FormData()
  fd.append('file', new File([new Uint8Array(buf)], name, { type }))
  return app.request('/api/admin/poster/media', { method: 'POST', headers: H, body: fd })
}

describe('poster media', () => {
  beforeAll(() => {
    // таблица создаётся миграцией при импорте app; страховка для старого test DB
    expect(existsSync(join(dir, 'test.db'))).toBe(true)
  })

  it('uploads a JPEG, trims white margins, keeps white background and returns preview/print', async () => {
    const res = await upload(await jpeg())
    expect(res.status).toBe(200)
    const { asset } = (await res.json()) as { asset: Asset }
    expect(asset.id).toMatch(/^pm-/)
    expect(asset.crop.aspect).toBe('4:5')
    expect(asset.sourceWidth).toBe(2000)
    expect(asset.sourceHeight).toBe(1600)
    expect(asset.quality).toBe('ok')
    expect(asset.width).toBe(2400)
    expect(asset.height).toBe(3000)
    for (const path of [asset.previewUrl, asset.printUrl, asset.thumbUrl]) {
      const file = join(dir, 'uploads', path.replace('/uploads/', ''))
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file).length).toBeGreaterThan(0)
    }
    const meta = await sharp(join(dir, 'uploads', asset.printUrl.replace('/uploads/', ''))).metadata()
    expect(meta.width).toBe(2400)
    expect(meta.height).toBe(3000)
  })

  it('re-crops to a square without losing the asset', async () => {
    const res = await upload(await jpeg())
    const { asset } = (await res.json()) as { asset: Asset }
    const crop = await app.request(`/api/admin/poster/media/${asset.id}/crop`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ crop: { aspect: '1:1', zoom: 1.2, x: 0.4, y: 0.6, rotation: 0 } }),
    })
    expect(crop.status).toBe(200)
    const next = ((await crop.json()) as { asset: Asset }).asset
    expect(next.id).toBe(asset.id)
    expect(next.crop.aspect).toBe('1:1')
    expect(next.width).toBe(next.height)
  })


  it('rejects a low-resolution crop below the 300 dpi limit', async () => {
    const small = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#ffffff' } })
      .composite([{ input: await sharp({ create: { width: 340, height: 500, channels: 3, background: '#222222' } }).png().toBuffer(), left: 430, top: 200 }])
      .jpeg({ quality: 92 }).toBuffer()
    const res = await upload(small)
    const { asset } = (await res.json()) as { asset: Asset }
    expect(asset.quality).toBe('low')
    const crop = await app.request(`/api/admin/poster/media/${asset.id}/crop`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ crop: { aspect: '4:5', zoom: 1, x: 0.5, y: 0.5, rotation: 0, fit: 'contain' }, slot: { w: 50.77, h: 63.46 }, autoUpscale: false }),
    })
    expect(crop.status).toBe(422)
    const body = (await crop.json()) as { error: string; asset: Asset }
    expect(body.error).toBe('quality_below_limit')
    expect(body.asset.effectiveDpi).toBeLessThan(300)
  })


  it('auto-upscales a low-resolution crop so the user can continue', async () => {
    const small = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#ffffff' } })
      .composite([{ input: await sharp({ create: { width: 340, height: 500, channels: 3, background: '#222222' } }).png().toBuffer(), left: 430, top: 200 }])
      .jpeg({ quality: 91 }).toBuffer()
    const { asset } = (await (await upload(small)).json()) as { asset: Asset }
    const crop = await app.request(`/api/admin/poster/media/${asset.id}/crop`, {
      method: 'POST',
      headers: { ...H, 'content-type': 'application/json' },
      body: JSON.stringify({ crop: { aspect: '4:5', zoom: 1, x: 0.5, y: 0.5, rotation: 0, fit: 'contain' }, slot: { w: 50.77, h: 63.46 }, autoUpscale: true }),
    })
    expect(crop.status).toBe(200)
    const next = ((await crop.json()) as { asset: Asset }).asset
    expect(next.quality).toBe('upscaled')
    expect(next.upscaled).toBe(true)
    expect(next.width).toBe(2400)
    expect(next.height).toBe(3000)
  })

  it('rejects unsupported files and viewer tokens', async () => {
    const bad = await upload(Buffer.from('not-an-image'), 'text/plain', 'x.txt')
    expect(bad.status).toBe(400)
    const fd = new FormData()
    fd.append('file', new File([new Uint8Array(await jpeg())], 'drink.jpg', { type: 'image/jpeg' }))
    const viewer = await app.request('/api/admin/poster/media', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'test-viewer' },
      body: fd,
    })
    expect(viewer.status).toBe(403)
  })
})
