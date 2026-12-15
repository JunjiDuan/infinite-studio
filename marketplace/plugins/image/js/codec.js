/**
 * 解码 / 编码
 *
 * decode(bytes, ext) → { frames: [{ canvas, delay, label, layers? }], kind: 'single' | 'anim' | 'pages', info, svgText? }
 * encode(frames, formatId, opts) → ArrayBuffer
 *   frames: [{ canvas, delay }]（已经合并好的画面）
 */
import { t, canvas, ctx2d, canvasBlob, extOf } from './core.js'
import { formatOf, formatById, sniff } from './formats.js'
import { readIcns, writeIcns, writeIco, readIco, readKtx, writeKtx, muxWebpAnim } from './rare.js'

/* ---------------- worker RPC ---------------- */

function rpcWorker(url) {
  let w = null
  let seq = 0
  const pending = new Map()
  const start = () => {
    w = new Worker(new URL(url, import.meta.url), { type: 'module' })
    w.onmessage = (e) => {
      const p = pending.get(e.data.id)
      if (!p) return
      pending.delete(e.data.id)
      if (e.data.error) p.reject(new Error(e.data.error))
      else p.resolve(e.data.value)
    }
    w.onerror = (e) => {
      const err = new Error(e.message || 'worker error')
      for (const p of pending.values()) p.reject(err)
      pending.clear()
      w.terminate()
      w = null
    }
  }
  return {
    call(msg, transfer) {
      if (!w) start()
      const id = ++seq
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        w.postMessage(Object.assign({ id }, msg), transfer || [])
      })
    },
    terminate() {
      if (w) w.terminate()
      w = null
      for (const p of pending.values()) p.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
      pending.clear()
    }
  }
}

const magickW = rpcWorker('./workers/magick-worker.js')
const codecW = rpcWorker('./workers/codec-worker.js')
let magickInit = null
export function magick(msg, transfer) {
  if (!magickInit)
    magickInit = fetch(new URL('../vendor/magick.wasm', import.meta.url))
      .then((r) => r.arrayBuffer())
      .then((wasm) => magickW.call({ op: 'init', wasm }, [wasm]))
      .catch((e) => {
        magickInit = null
        throw e
      })
  return magickInit.then(() => magickW.call(msg, transfer))
}
export function codec(msg, transfer) {
  return codecW.call(msg, transfer)
}

/* ---------------- 解码 ---------------- */

function rgbaCanvas(data, w, h) {
  const c = canvas(w, h)
  const arr = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data.buffer ? data.buffer : data, data.byteOffset || 0, w * h * 4)
  ctx2d(c).putImageData(new ImageData(arr, w, h), 0, 0)
  return c
}

async function nativeDecode(bytes, mime) {
  const blob = new Blob([bytes], { type: mime || '' })
  // 动图：用 WebCodecs 的 ImageDecoder 拿到每一帧
  if (typeof ImageDecoder !== 'undefined' && mime && /gif|webp|png|apng|avif/.test(mime)) {
    try {
      const supported = await ImageDecoder.isTypeSupported(mime === 'image/apng' ? 'image/png' : mime)
      if (supported) {
        const dec = new ImageDecoder({ data: bytes, type: mime === 'image/apng' ? 'image/png' : mime })
        await dec.tracks.ready
        const track = dec.tracks.selectedTrack
        if (track && track.animated && track.frameCount > 1) {
          await dec.completed.catch(() => {})
          const count = dec.tracks.selectedTrack.frameCount
          const frames = []
          for (let i = 0; i < count && i < 2000; i++) {
            const r = await dec.decode({ frameIndex: i })
            const vf = r.image
            const c = canvas(vf.displayWidth, vf.displayHeight)
            ctx2d(c).drawImage(vf, 0, 0)
            frames.push({ canvas: c, delay: Math.round((vf.duration || 100000) / 1000) })
            vf.close()
          }
          const loop = track.repetitionCount
          dec.close()
          return { frames, kind: 'anim', info: { loop: loop === Infinity ? 0 : loop } }
        }
        dec.close()
      }
    } catch (e) {
      /* 落到普通解码 */
    }
  }
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' })
  const c = canvas(bmp.width, bmp.height)
  ctx2d(c).drawImage(bmp, 0, 0)
  bmp.close()
  return { frames: [{ canvas: c }], kind: 'single', info: {} }
}

async function magickDecode(bytes, ext, opts) {
  const copy = bytes.slice(0)
  const r = await magick({ op: 'read', bytes: copy, format: ext, opts }, [copy])
  if (!r.frames.length) throw new Error(t('文件里没有图片', 'No image in the file'))
  const fmt = r.info.format
  const isPsd = fmt === 'PSD' || fmt === 'PSB'
  let frames = r.frames.map((f) => ({ canvas: rgbaCanvas(new Uint8ClampedArray(f.data), f.w, f.h), delay: f.delay, label: f.label, x: f.x, y: f.y }))
  let kind = 'single'
  if (isPsd) frames = frames.slice(0, 1)
  else if (frames.length > 1) {
    const sameSize = frames.every((f) => f.canvas.width === frames[0].canvas.width && f.canvas.height === frames[0].canvas.height)
    kind = (fmt === 'GIF' || fmt === 'MNG' || fmt === 'WEBP' || fmt === 'APNG') && sameSize ? 'anim' : 'pages'
  }
  // ICO / CUR：从大到小
  if (fmt === 'ICO' || fmt === 'CUR' || fmt === 'ICON') frames.sort((a, b) => b.canvas.width - a.canvas.width)
  return { frames, kind, info: r.info }
}

async function svgDecode(bytes, ext) {
  let u8 = new Uint8Array(bytes)
  if (ext === 'svgz' || (u8[0] === 0x1f && u8[1] === 0x8b)) u8 = new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  const text = new TextDecoder().decode(u8)
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml')
  const svg = doc.documentElement
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error(t('不是有效的 SVG', 'Invalid SVG'))
  const num = (v) => {
    const m = /^([\d.]+)(px)?$/.exec(String(v || '').trim())
    return m ? parseFloat(m[1]) : NaN
  }
  let w = num(svg.getAttribute('width'))
  let h = num(svg.getAttribute('height'))
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number)
  if (!(w > 0) || !(h > 0)) {
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      if (w > 0) h = (w * vb[3]) / vb[2]
      else if (h > 0) w = (h * vb[2]) / vb[3]
      else {
        w = vb[2]
        h = vb[3]
      }
    } else {
      w = 300
      h = 150
    }
  }
  // 小图标放大光栅化，看得清楚；保存 SVG 时按原始尺寸写回
  const scale = Math.max(1, Math.min(16, Math.ceil(512 / Math.max(w, h))))
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  svg.setAttribute('width', String(w * scale))
  svg.setAttribute('height', String(h * scale))
  const src = new XMLSerializer().serializeToString(svg)
  const url = URL.createObjectURL(new Blob([src], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = canvas(Math.round(w * scale), Math.round(h * scale))
    ctx2d(c).drawImage(img, 0, 0, c.width, c.height)
    return { frames: [{ canvas: c }], kind: 'single', info: { format: 'SVG', svgWidth: w, svgHeight: h, svgScale: scale }, svgText: text }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function icoDecode(bytes) {
  const frames = []
  let hotspot = null
  for (const e of readIco(bytes)) {
    const c = e.png ? (await nativeDecode(e.png.slice(), 'image/png')).frames[0].canvas : rgbaCanvas(e.rgba, e.w, e.h)
    if (!hotspot && e.hotspot) hotspot = e.hotspot
    frames.push({ canvas: c, label: c.width + '×' + c.height })
  }
  if (!frames.length) throw new Error('empty icon')
  frames.sort((a, b) => b.canvas.width - a.canvas.width)
  return { frames, kind: frames.length > 1 ? 'pages' : 'single', info: { format: 'ICO', hotspot } }
}

async function icnsDecode(bytes) {
  const entries = readIcns(bytes)
  const frames = []
  const seen = new Set()
  for (const e of entries) {
    let c
    try {
      if (e.kind === 'png') c = (await nativeDecode(e.data.slice(), 'image/png')).frames[0].canvas
      else if (e.kind === 'jp2') c = (await magickDecode(e.data.slice().buffer, 'jp2')).frames[0].canvas
      else c = rgbaCanvas(e.data, e.w, e.h)
    } catch (err) {
      continue
    }
    const key = c.width + 'x' + c.height
    if (seen.has(key)) continue
    seen.add(key)
    frames.push({ canvas: c, label: e.type + ' ' + key })
  }
  if (!frames.length) throw new Error(t('ICNS 里没有可读的图标', 'No readable icon in this ICNS'))
  frames.sort((a, b) => b.canvas.width - a.canvas.width)
  return { frames, kind: frames.length > 1 ? 'pages' : 'single', info: { format: 'ICNS' } }
}

const PSD_BLEND = {
  'pass through': 'source-over', normal: 'source-over', dissolve: 'source-over', darken: 'darken', multiply: 'multiply', 'color burn': 'color-burn', 'linear burn': 'multiply', 'darker color': 'darken',
  lighten: 'lighten', screen: 'screen', 'color dodge': 'color-dodge', 'linear dodge': 'lighter', 'lighter color': 'lighten', overlay: 'overlay', 'soft light': 'soft-light', 'hard light': 'hard-light',
  'vivid light': 'hard-light', 'linear light': 'hard-light', 'pin light': 'hard-light', 'hard mix': 'hard-light', difference: 'difference', exclusion: 'exclusion', subtract: 'difference', divide: 'screen',
  hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity'
}
export const BLEND_TO_PSD = { 'source-over': 'normal', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten', 'color-dodge': 'color dodge', 'color-burn': 'color burn', 'hard-light': 'hard light', 'soft-light': 'soft light', difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity', lighter: 'linear dodge' }

let libsP = null
export function libs() {
  if (!libsP) libsP = import('../vendor/libs.js')
  return libsP
}

async function psdDecode(bytes, ext) {
  const { readPsd } = await libs()
  let psd
  try {
    psd = readPsd(bytes, { skipThumbnail: true, useImageData: false })
  } catch (e) {
    // ag-psd 不支持的（16 / 32 位、CMYK 等）交给 ImageMagick，只取合成图
    const r = await magickDecode(bytes, ext)
    r.info.note = t('这个 PSD 只能读取合成图，图层没有保留', 'Only the composite image of this PSD could be read; layers are not kept')
    return r
  }
  const layers = []
  const walk = (list, prefix, hiddenParent) => {
    for (const l of list || []) {
      if (l.children) {
        walk(l.children, prefix + (l.name || '') + ' / ', hiddenParent || l.hidden)
        continue
      }
      if (!l.canvas) continue
      let mask = null
      if (l.mask && l.mask.canvas && !l.mask.disabled) {
        mask = canvas(psd.width, psd.height)
        const mx = ctx2d(mask)
        mx.fillStyle = (l.mask.defaultColor ?? 255) > 127 ? '#fff' : '#000'
        mx.fillRect(0, 0, psd.width, psd.height)
        mx.drawImage(l.mask.canvas, l.mask.left || 0, l.mask.top || 0)
      }
      layers.push({
        name: prefix + (l.name || t('图层', 'Layer')),
        canvas: l.canvas,
        x: l.left || 0,
        y: l.top || 0,
        opacity: l.opacity == null ? 1 : l.opacity,
        blend: PSD_BLEND[l.blendMode] || 'source-over',
        visible: !(l.hidden || hiddenParent),
        mask
      })
    }
  }
  walk(psd.children, '', false)
  let composite = psd.canvas
  if (!layers.length && composite) layers.push({ name: t('背景', 'Background'), canvas: composite, x: 0, y: 0, opacity: 1, blend: 'source-over', visible: true })
  if (!layers.length) throw new Error(t('PSD 里没有可读的图层', 'No readable layer in this PSD'))
  return { frames: [{ canvas: composite || layers[0].canvas, layers, w: psd.width, h: psd.height }], kind: 'single', info: { format: ext.toUpperCase(), depth: psd.bitsPerChannel, colorMode: psd.colorMode, layers: layers.length } }
}

/** 主入口 */
export async function decode(bytes, ext) {
  const u8 = new Uint8Array(bytes)
  const sniffed = sniff(u8)
  let fmt = formatOf(ext)
  // 扩展名和内容不符时按内容来（例如改了扩展名的 PNG）
  if (sniffed && (!fmt || (fmt.id !== sniffed && formatById(sniffed) && !(fmt.id === 'apng' && sniffed === 'png') && !(fmt.id === 'raw' && sniffed === 'tiff') && !(fmt.id === 'svgz' && sniffed === 'svg')))) {
    const f2 = formatById(sniffed)
    if (f2 && !(fmt && fmt.read === 'magick' && f2.id === 'tiff')) fmt = f2
  }
  if (!fmt) fmt = formatById('png')
  let r
  switch (fmt.read) {
    case 'native':
      try {
        r = await nativeDecode(bytes, fmt.mime)
      } catch (e) {
        r = await magickDecode(bytes, fmt.exts[0])
      }
      break
    case 'svg':
      r = await svgDecode(bytes, ext)
      break
    case 'icns':
      r = await icnsDecode(bytes)
      break
    case 'ico':
      try {
        r = await icoDecode(bytes)
      } catch (e) {
        r = await magickDecode(bytes, fmt.exts[0])
      }
      break
    case 'ktx': {
      const k = readKtx(bytes)
      r = { frames: [{ canvas: rgbaCanvas(k.data, k.w, k.h) }], kind: 'single', info: k.info }
      break
    }
    case 'psd':
      r = await psdDecode(bytes, fmt.exts[0])
      break
    default:
      r = await magickDecode(bytes, ext && formatOf(ext) === fmt ? ext : fmt.exts[0])
  }
  r.format = fmt
  r.info = Object.assign({ format: fmt.label }, r.info)
  if (!r.info.format) r.info.format = fmt.label
  return r
}

/* ---------------- 编码 ---------------- */

function rgbaOf(c) {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height)
  return d
}
function rgbaBuffer(c) {
  const d = rgbaOf(c)
  return d.data.buffer
}
async function pngBytes(c) {
  return new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer())
}
function flattenOn(c, bg) {
  const out = canvas(c.width, c.height)
  const x = ctx2d(out)
  x.fillStyle = bg || '#ffffff'
  x.fillRect(0, 0, out.width, out.height)
  x.drawImage(c, 0, 0)
  return out
}
function grayscale(c) {
  const out = canvas(c.width, c.height)
  const x = ctx2d(out)
  x.filter = 'grayscale(1)'
  x.drawImage(c, 0, 0)
  return out
}

/**
 * opts: { quality, lossless, colors, dither, optimize(0–6), progressive, subsample, gray, background, loop, density, cursor, sizes, svgMode, compression }
 * 返回 ArrayBuffer
 */
export async function encode(frames, formatId, opts = {}) {
  const fmt = formatById(formatId)
  if (!fmt || !fmt.write) throw new Error(t('不能保存为这种格式：', 'Cannot save as: ') + (fmt ? fmt.label : formatId))
  let list = frames.map((f) => ({ canvas: f.canvas, delay: f.delay }))
  if (opts.gray) list = list.map((f) => ({ canvas: grayscale(f.canvas), delay: f.delay }))
  const first = list[0].canvas
  const multi = list.length > 1
  switch (fmt.write) {
    case 'png': {
      if (multi) {
        const w = first.width
        const h = first.height
        const fr = list.map((f) => ({ data: rgbaBuffer(f.canvas), delay: f.delay }))
        return codec({ op: 'apng', frames: fr, w, h, colors: opts.colors || 0 }, fr.map((f) => f.data))
      }
      let png
      if (opts.colors && opts.colors < 256 + 1 && opts.colors > 0) {
        const d = rgbaOf(first)
        png = await codec({ op: 'pngquant', img: { data: d.data.buffer, width: d.width, height: d.height }, colors: opts.colors }, [d.data.buffer])
      } else png = (await pngBytes(first)).buffer
      if (opts.optimize) png = await codec({ op: 'oxipng', png, level: Math.min(6, opts.optimize) }, [png])
      return png
    }
    case 'jpeg': {
      const flat = flattenOn(first, opts.background)
      const d = rgbaOf(flat)
      return codec({ op: 'mozjpeg', img: { data: d.data.buffer, width: d.width, height: d.height }, opts: { quality: opts.quality ?? 85, progressive: opts.progressive, subsample: opts.subsample, gray: opts.gray } }, [d.data.buffer])
    }
    case 'webp': {
      const q = (opts.quality ?? 85) / 100
      if (multi) {
        const parts = []
        for (const f of list) parts.push({ webp: new Uint8Array(await (await canvasBlob(f.canvas, 'image/webp', opts.lossless ? 1 : q)).arrayBuffer()), delay: f.delay })
        return muxWebpAnim(parts, first.width, first.height, opts.loop || 0)
      }
      if (opts.lossless) {
        const buf = rgbaBuffer(first)
        return magick({ op: 'write', frames: [{ w: first.width, h: first.height, data: buf }], format: 'WEBP', opts: { quality: 100, defines: { 'webp:lossless': 'true' } } }, [buf])
      }
      return (await canvasBlob(first, 'image/webp', q)).arrayBuffer()
    }
    case 'gif': {
      const fr = list.map((f) => ({ data: rgbaBuffer(f.canvas), delay: f.delay }))
      return codec({ op: 'gif', frames: fr, w: first.width, h: first.height, opts: { colors: opts.colors || 256, dither: !!opts.dither, loop: opts.loop } }, fr.map((f) => f.data))
    }
    case 'ico':
    case 'cur': {
      // 多页（例如 16 / 32 / 48）原样写；单张图按 opts.sizes 生成多个尺寸
      let imgs = list.map((f) => f.canvas)
      if (!multi && opts.sizes && opts.sizes.length) imgs = opts.sizes.map((s) => resizeTo(first, s, s))
      imgs = imgs.map((c) => (c.width > 256 || c.height > 256 ? resizeTo(c, 256, 256) : c))
      const entries = []
      for (const c of imgs) entries.push({ png: await pngBytes(c), w: c.width, h: c.height })
      return writeIco(entries, fmt.write === 'cur' ? Object.assign({ x: 0, y: 0, w: first.width, h: first.height }, opts.cursor || {}) : null)
    }
    case 'icns': {
      const by = {}
      const sizes = opts.sizes && opts.sizes.length ? opts.sizes : multi ? list.map((f) => f.canvas.width) : [16, 32, 64, 128, 256, 512, 1024].filter((s) => s <= Math.max(first.width, 16) * 2)
      for (const s of sizes) {
        const src = list.find((f) => f.canvas.width === s)
        by[s] = await pngBytes(src ? src.canvas : resizeTo(first, s, s))
      }
      return writeIcns(by)
    }
    case 'ktx': {
      const d = rgbaOf(first)
      return writeKtx(d.data, d.width, d.height)
    }
    case 'svg': {
      if (opts.svgMode === 'trace') return traceSvg(first, opts)
      const png = await pngBytes(first)
      let b64 = ''
      for (let i = 0; i < png.length; i += 0x8000) b64 += String.fromCharCode.apply(null, png.subarray(i, i + 0x8000))
      b64 = btoa(b64)
      const w = opts.svgWidth || first.width
      const h = opts.svgHeight || first.height
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" preserveAspectRatio="none" xlink:href="data:image/png;base64,${b64}"/></svg>\n`
      return new TextEncoder().encode(svg).buffer
    }
    case 'psd':
      return encodePsd(frames[0], opts)
    case 'magick': {
      const fr = (fmt.anim ? list : [list[0]]).map((f) => ({ w: f.canvas.width, h: f.canvas.height, data: rgbaBuffer(fmt.alpha ? f.canvas : flattenOn(f.canvas, opts.background)), delay: f.delay }))
      const mopts = { quality: opts.quality ?? fmt.quality, defines: {} }
      if (fmt.pages && multi) {
        fr.length = 0
        for (const f of list) fr.push({ w: f.canvas.width, h: f.canvas.height, data: rgbaBuffer(f.canvas) })
      }
      if (opts.lossless && (fmt.id === 'avif' || fmt.id === 'jxl' || fmt.id === 'jp2')) mopts.quality = 100
      if (fmt.id === 'avif') mopts.defines['heic:speed'] = String(opts.speed ?? 6)
      if (fmt.id === 'jxl') mopts.defines['jxl:effort'] = String(opts.effort ?? 7)
      if (opts.compression) mopts.compression = opts.compression
      if (fmt.id === 'dds') mopts.compression = opts.compression || 'DXT5'
      if (opts.colors) mopts.colors = opts.colors
      if (opts.density) mopts.density = opts.density
      return magick({ op: 'write', frames: fr, format: fmt.magick, opts: mopts }, fr.map((f) => f.data))
    }
    case 'project':
      throw new Error('use project.save')
  }
  throw new Error('no encoder for ' + fmt.id)
}

export function resizeTo(src, w, h) {
  const c = canvas(w, h)
  const x = ctx2d(c)
  x.imageSmoothingQuality = 'high'
  // 大幅缩小时分步，避免锯齿
  let cur = src
  while (cur.width / 2 >= w && cur.height / 2 >= h) {
    const half = canvas(Math.max(w, Math.round(cur.width / 2)), Math.max(h, Math.round(cur.height / 2)))
    const hx = ctx2d(half)
    hx.imageSmoothingQuality = 'high'
    hx.drawImage(cur, 0, 0, half.width, half.height)
    cur = half
  }
  x.drawImage(cur, 0, 0, w, h)
  return c
}

async function traceSvg(c, opts) {
  const { ImageTracer } = await libs()
  const d = rgbaOf(c)
  const svg = ImageTracer.imagedataToSVG(d, Object.assign({ numberofcolors: opts.colors || 16, ltres: 1, qtres: 1, pathomit: 8, roundcoords: 1, viewbox: true, strokewidth: 0, blurradius: 0 }, opts.trace || {}))
  return new TextEncoder().encode(svg).buffer
}

async function encodePsd(frame, opts) {
  const { writePsd } = await libs()
  const layers = frame.layers || [{ name: 'Layer 1', canvas: frame.canvas, x: 0, y: 0, opacity: 1, blend: 'source-over', visible: true }]
  const psd = {
    width: frame.canvas.width,
    height: frame.canvas.height,
    canvas: frame.canvas,
    children: layers.map((l) => {
      const o = { name: l.name, canvas: l.canvas, left: Math.round(l.x || 0), top: Math.round(l.y || 0), opacity: l.opacity ?? 1, blendMode: BLEND_TO_PSD[l.blend] || 'normal', hidden: l.visible === false }
      if (l.mask) o.mask = { canvas: l.mask, left: 0, top: 0, defaultColor: 0 }
      return o
    })
  }
  return writePsd(psd, { generateThumbnail: false })
}

/** 当前浏览器能不能显示（用于缩略图） */
export function nativeExt(ext) {
  const f = formatOf(ext)
  return !!f && (f.read === 'native' || f.read === 'svg')
}
export { formatOf, extOf }
