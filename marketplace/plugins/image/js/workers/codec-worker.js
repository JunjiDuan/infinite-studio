/**
 * 编码 worker：MozJPEG、OxiPNG、PNG 调色板压缩（UPNG）、APNG、GIF
 * 消息：{ id, op, ... } → { id, value } / { id, error }
 */
import { initMozjpeg, mozjpegEncode, initOxipng, oxipngOptimise } from '../../vendor/squash.js'
import { UPNG, GIFEncoder, quantize, applyPalette } from '../../vendor/libs.js'

const base = new URL('../../vendor/', import.meta.url)
let mozReady = null
let oxiReady = null
const fetchBytes = (name) => fetch(new URL(name, base)).then((r) => r.arrayBuffer())

async function mozjpeg(img, opts) {
  if (!mozReady) mozReady = fetchBytes('mozjpeg_enc.wasm').then(initMozjpeg)
  await mozReady
  const o = {
    quality: opts.quality ?? 85,
    progressive: opts.progressive !== false,
    optimize_coding: true,
    chroma_subsample: opts.subsample === '444' ? 1 : 2,
    trellis_multipass: false,
    auto_subsample: opts.subsample == null,
    separate_chroma_quality: false,
    baseline: opts.progressive === false,
    color_space: opts.gray ? 1 : 3
  }
  return mozjpegEncode({ data: new Uint8ClampedArray(img.data), width: img.width, height: img.height }, o)
}

async function oxipng(png, level) {
  if (!oxiReady) oxiReady = fetchBytes('squoosh_oxipng_bg.wasm').then(initOxipng)
  await oxiReady
  return oxipngOptimise(png, level ?? 2)
}

/** 有损 PNG：减少到 colors 种颜色（PNG-8） */
function pngQuant(img, colors) {
  return UPNG.encode([img.data], img.width, img.height, colors)
}

function apng(frames, w, h, colors) {
  return UPNG.encode(
    frames.map((f) => f.data),
    w,
    h,
    colors || 0,
    frames.map((f) => Math.max(10, Math.round(f.delay || 100)))
  )
}

/** Floyd–Steinberg 抖动到调色板 */
function ditherIndex(data, w, h, palette) {
  const err = new Float32Array(w * h * 3)
  const out = new Uint8Array(w * h)
  const n = palette.length
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const a = data[i * 4 + 3]
      if (a < 128) {
        let ti = -1
        for (let k = 0; k < n; k++) if (palette[k].length > 3 && palette[k][3] === 0) ti = k
        if (ti >= 0) {
          out[i] = ti
          continue
        }
      }
      const r = data[i * 4] + err[i * 3]
      const g = data[i * 4 + 1] + err[i * 3 + 1]
      const b = data[i * 4 + 2] + err[i * 3 + 2]
      let best = 0
      let bd = Infinity
      for (let k = 0; k < n; k++) {
        const p = palette[k]
        if (p.length > 3 && p[3] === 0) continue
        const dr = r - p[0]
        const dg = g - p[1]
        const db = b - p[2]
        const d = dr * dr * 2 + dg * dg * 4 + db * db * 3
        if (d < bd) {
          bd = d
          best = k
        }
      }
      out[i] = best
      const p = palette[best]
      const er = r - p[0]
      const eg = g - p[1]
      const eb = b - p[2]
      const spread = (xx, yy, f) => {
        if (xx < 0 || xx >= w || yy >= h) return
        const j = (yy * w + xx) * 3
        err[j] += er * f
        err[j + 1] += eg * f
        err[j + 2] += eb * f
      }
      spread(x + 1, y, 7 / 16)
      spread(x - 1, y + 1, 3 / 16)
      spread(x, y + 1, 5 / 16)
      spread(x + 1, y + 1, 1 / 16)
    }
  return out
}

function gif(frames, w, h, opts) {
  const enc = GIFEncoder()
  const colors = Math.max(2, Math.min(256, opts.colors || 256))
  // 全局调色板（所有帧采样合在一起量化），帧之间颜色稳定，不闪
  let globalPal = null
  if (frames.length > 1 && opts.globalPalette !== false) {
    const step = Math.max(1, Math.floor(frames.length / 8))
    const parts = []
    for (let i = 0; i < frames.length; i += step) parts.push(new Uint8Array(frames[i].data))
    const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
    let o = 0
    for (const p of parts) {
      all.set(p, o)
      o += p.length
    }
    globalPal = quantize(all, colors, { format: 'rgba4444', oneBitAlpha: true })
  }
  frames.forEach((f, i) => {
    const rgba = new Uint8Array(f.data)
    const palette = globalPal || quantize(rgba, colors, { format: 'rgba4444', oneBitAlpha: true })
    const index = opts.dither ? ditherIndex(rgba, w, h, palette) : applyPalette(rgba, palette, 'rgba4444')
    const ti = palette.findIndex((p) => p.length > 3 && p[3] === 0)
    enc.writeFrame(index, w, h, {
      palette,
      delay: Math.max(20, Math.round(f.delay || 100)),
      transparent: ti >= 0,
      transparentIndex: ti >= 0 ? ti : 0,
      repeat: i === 0 ? (opts.loop === false ? -1 : opts.loop || 0) : undefined,
      dispose: ti >= 0 ? 2 : -1
    })
  })
  enc.finish()
  const b = enc.bytes()
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)
}

self.onmessage = async (e) => {
  const m = e.data
  try {
    let v
    if (m.op === 'mozjpeg') v = await mozjpeg(m.img, m.opts || {})
    else if (m.op === 'oxipng') v = await oxipng(m.png, m.level)
    else if (m.op === 'pngquant') v = pngQuant(m.img, m.colors)
    else if (m.op === 'apng') v = apng(m.frames, m.w, m.h, m.colors)
    else if (m.op === 'gif') v = gif(m.frames, m.w, m.h, m.opts || {})
    else throw new Error('unknown op ' + m.op)
    self.postMessage({ id: m.id, value: v }, [v])
  } catch (err) {
    self.postMessage({ id: m.id, error: String((err && err.message) || err) })
  }
}
