/**
 * 本地 AI：抠图（u2netp / ormbg）、超分辨率（Swin2SR ×2 / ×4）、人脸检测（UltraFace）、OCR（Tesseract）、二维码 / 条码（zxing）
 * 全部在本机运行，图片不会上传。大模型第一次使用时下载，缓存在本机（IndexedDB）。
 */
import { t, canvas, ctx2d, toast, busy, busyProgress, nextFrame, bytes as fmtBytes } from './core.js'
import { blurChannel } from './filters.js'

const VENDOR = new URL('../vendor/', import.meta.url)

/* ---------------- 模型 ---------------- */

export const MODELS = {
  u2netp: { label: ['快速（内置，4.6 MB）', 'Fast (built in, 4.6 MB)'], file: 'models/u2netp.onnx', size: 320, kind: 'u2' },
  ormbg: {
    label: ['高质量（首次使用下载 44 MB）', 'High quality (44 MB download on first use)'],
    urls: ['https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx', 'https://hf-mirror.com/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx'],
    bytes: 44300000,
    size: 1024,
    kind: 'ormbg'
  },
  swin2x: { label: ['2 倍（内置，5.5 MB）', '2× (built in, 5.5 MB)'], file: 'models/swin2sr-x2.onnx', scale: 2 },
  swin4x: {
    label: ['4 倍照片（首次使用下载 19 MB）', '4× photo (19 MB download on first use)'],
    urls: ['https://huggingface.co/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/main/onnx/model_uint8.onnx', 'https://hf-mirror.com/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/main/onnx/model_uint8.onnx'],
    bytes: 19000000,
    scale: 4
  },
  face: { label: ['人脸检测（内置）', 'Face detection (built in)'], file: 'models/ultraface-320.onnx' }
}

/* IndexedDB 缓存（下载的模型） */
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('image-plugin', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('models')
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}
async function cacheGet(k) {
  try {
    const db = await idb()
    return await new Promise((res) => {
      const q = db.transaction('models').objectStore('models').get(k)
      q.onsuccess = () => res(q.result || null)
      q.onerror = () => res(null)
    })
  } catch (e) {
    return null
  }
}
async function cachePut(k, v) {
  const db = await idb()
  await new Promise((res, rej) => {
    const tx = db.transaction('models', 'readwrite')
    tx.objectStore('models').put(v, k)
    tx.oncomplete = res
    tx.onerror = () => rej(tx.error)
  })
}
export async function cacheDelete(k) {
  const db = await idb()
  await new Promise((res) => {
    const tx = db.transaction('models', 'readwrite')
    tx.objectStore('models').delete(k)
    tx.oncomplete = res
    tx.onerror = res
  })
}
export async function isModelReady(id) {
  const m = MODELS[id]
  if (m.file) return true
  return !!(await cacheGet(id))
}

async function download(url, total, onProgress) {
  // 先用页面的 fetch（能显示进度）；不行再走 IDE 主进程（不受跨域限制）
  try {
    const r = await fetch(url, { redirect: 'follow' })
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status)
    const len = Number(r.headers.get('content-length')) || total
    const reader = r.body.getReader()
    const parts = []
    let got = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      parts.push(value)
      got += value.length
      onProgress && onProgress(got / len, got)
    }
    const out = new Uint8Array(got)
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out.buffer
  } catch (e) {
    if (!(window.studio && studio.has && studio.has('net.fetch'))) throw e
    onProgress && onProgress(null)
    const r = await studio.net.fetch(url, { timeout: 300000 })
    if (!r.ok) throw new Error('HTTP ' + r.status)
    return r.body
  }
}

/** 拿到模型字节：内置的读插件包，其余读缓存或下载 */
export async function modelBytes(id, onProgress) {
  const m = MODELS[id]
  if (m.file) return (await fetch(new URL(m.file, VENDOR))).arrayBuffer()
  const cached = await cacheGet(id)
  if (cached) return cached
  if (!(window.studio && studio.permissions && studio.permissions.includes('network')) && !navigator.onLine) throw new Error(t('需要联网下载模型', 'A network connection is needed to download the model'))
  let lastErr = null
  for (const url of m.urls) {
    try {
      busyProgress(t('正在下载模型（', 'Downloading model (') + fmtBytes(m.bytes) + t('，只需一次）…', ', only once)…'), 0)
      const buf = await download(url, m.bytes, (p, got) => busyProgress(t('正在下载模型 ', 'Downloading model ') + (got ? fmtBytes(got) + ' / ' + fmtBytes(m.bytes) : '…'), p))
      if (buf.byteLength < 1e6) throw new Error('download too small')
      await cachePut(id, buf)
      return buf
    } catch (e) {
      lastErr = e
    }
  }
  throw new Error(t('模型下载失败：', 'Model download failed: ') + (lastErr ? lastErr.message : '') + t('。也可以在 AI 面板里手动导入模型文件。', '. You can also import the model file in the AI panel.'))
}
/** 手动导入模型文件（离线时） */
export async function importModel(id, buf) {
  await cachePut(id, buf)
  sessions.delete(id)
}

/* ---------------- ONNX Runtime ---------------- */

let ortP = null
function ort() {
  if (!ortP)
    ortP = import('../vendor/ort/ort.wasm.min.mjs').then((m) => {
      const o = m.default || m
      o.env.wasm.wasmPaths = new URL('ort/', VENDOR).href
      o.env.wasm.numThreads = 1
      o.env.wasm.proxy = true
      o.env.logLevel = 'error'
      return o
    })
  return ortP
}
const sessions = new Map()
async function session(id) {
  if (sessions.has(id)) return sessions.get(id)
  const p = (async () => {
    const o = await ort()
    const buf = await modelBytes(id)
    busyProgress(t('正在加载模型…', 'Loading model…'), null)
    try {
      return await o.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 })
    } catch (e) {
      // 代理 worker 起不来时退回主线程
      if (o.env.wasm.proxy) {
        o.env.wasm.proxy = false
        return o.InferenceSession.create(new Uint8Array(buf), { executionProviders: ['wasm'], logSeverityLevel: 3 })
      }
      throw e
    }
  })()
  sessions.set(id, p)
  p.catch(() => sessions.delete(id))
  return p
}

function toTensorData(c, w, h, mean, std, scale = 1 / 255) {
  const s = canvas(w, h)
  const x = ctx2d(s)
  x.imageSmoothingQuality = 'high'
  x.drawImage(c, 0, 0, w, h)
  const d = x.getImageData(0, 0, w, h).data
  const out = new Float32Array(3 * w * h)
  const n = w * h
  for (let i = 0; i < n; i++)
    for (let ch = 0; ch < 3; ch++) {
      // 透明像素当作白色
      const a = d[i * 4 + 3] / 255
      const v = (d[i * 4 + ch] * a + 255 * (1 - a)) * scale
      out[ch * n + i] = (v - mean[ch]) / std[ch]
    }
  return out
}

/* ---------------- 抠图 ---------------- */

/** 引导滤波：用原图的亮度当引导，让蒙版的边缘贴合物体 */
function guidedRefine(mask, guide, w, h, r, eps) {
  const n = w * h
  const box = (a) => {
    const b = Float32Array.from(a)
    blurChannel(b, w, h, r)
    return b
  }
  const I = guide
  const p = mask
  const mI = box(I)
  const mp = box(p)
  const Ip = new Float32Array(n)
  const II = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    Ip[i] = I[i] * p[i]
    II[i] = I[i] * I[i]
  }
  const mIp = box(Ip)
  const mII = box(II)
  const a = new Float32Array(n)
  const b = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const cov = mIp[i] - mI[i] * mp[i]
    const v = mII[i] - mI[i] * mI[i]
    a[i] = cov / (v + eps)
    b[i] = mp[i] - a[i] * mI[i]
  }
  const ma = box(a)
  const mb = box(b)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(1, ma[i] * I[i] + mb[i]))
  return out
}

/**
 * 抠图 → 灰度蒙版画布（白 = 主体），和 src 一样大
 * opts: { model: 'u2netp' | 'ormbg', refine: true }
 */
export async function removeBackground(src, opts = {}) {
  const id = opts.model || 'u2netp'
  const m = MODELS[id]
  const o = await ort()
  const sess = await session(id)
  busyProgress(t('正在识别主体…', 'Finding the subject…'), null)
  await nextFrame()
  const S = m.size
  let input
  if (m.kind === 'u2') input = toTensorData(src, S, S, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225])
  else input = toTensorData(src, S, S, [0, 0, 0], [1, 1, 1])
  const feeds = { [sess.inputNames[0]]: new o.Tensor('float32', input, [1, 3, S, S]) }
  const res = await sess.run(feeds)
  const out = res[sess.outputNames[0]].data
  // 归一化到 0..1
  let mn = Infinity
  let mx = -Infinity
  for (let i = 0; i < out.length; i++) {
    if (out[i] < mn) mn = out[i]
    if (out[i] > mx) mx = out[i]
  }
  const small = canvas(S, S)
  const sd = new ImageData(S, S)
  for (let i = 0; i < S * S; i++) {
    const v = ((out[i] - mn) / (mx - mn || 1)) * 255
    sd.data[i * 4] = sd.data[i * 4 + 1] = sd.data[i * 4 + 2] = v
    sd.data[i * 4 + 3] = 255
  }
  ctx2d(small).putImageData(sd, 0, 0)
  const w = src.width
  const h = src.height
  const big = canvas(w, h)
  const bx = ctx2d(big)
  bx.imageSmoothingQuality = 'high'
  bx.drawImage(small, 0, 0, w, h)
  if (opts.refine === false) return big
  // 边缘细化（大图先缩小计算再放大，速度快）
  const lim = 1600
  const sc = Math.min(1, lim / Math.max(w, h))
  const rw = Math.max(1, Math.round(w * sc))
  const rh = Math.max(1, Math.round(h * sc))
  const gs = canvas(rw, rh)
  const gx = ctx2d(gs)
  gx.drawImage(src, 0, 0, rw, rh)
  const gd = gx.getImageData(0, 0, rw, rh).data
  const ms = canvas(rw, rh)
  const mx2 = ctx2d(ms)
  mx2.drawImage(big, 0, 0, rw, rh)
  const md = mx2.getImageData(0, 0, rw, rh).data
  const guide = new Float32Array(rw * rh)
  const pm = new Float32Array(rw * rh)
  for (let i = 0; i < rw * rh; i++) {
    guide[i] = (0.299 * gd[i * 4] + 0.587 * gd[i * 4 + 1] + 0.114 * gd[i * 4 + 2]) / 255
    pm[i] = md[i * 4] / 255
  }
  const ref = guidedRefine(pm, guide, rw, rh, Math.max(2, Math.round(Math.max(rw, rh) / 300)), 1e-4)
  const rd = new ImageData(rw, rh)
  for (let i = 0; i < rw * rh; i++) {
    // 稍微拉高对比，边缘更干净
    let v = ref[i]
    v = Math.max(0, Math.min(1, (v - 0.08) / 0.84))
    rd.data[i * 4] = rd.data[i * 4 + 1] = rd.data[i * 4 + 2] = v * 255
    rd.data[i * 4 + 3] = 255
  }
  mx2.putImageData(rd, 0, 0)
  const final = canvas(w, h)
  const fx = ctx2d(final)
  fx.imageSmoothingQuality = 'high'
  fx.drawImage(ms, 0, 0, w, h)
  return final
}

/* ---------------- 超分辨率 ---------------- */

/** 分块放大。opts: { model: 'swin2x' | 'swin4x', tile: 128, signal } */
export async function upscale(src, opts = {}) {
  const id = opts.model || 'swin2x'
  const scale = MODELS[id].scale
  const o = await ort()
  const sess = await session(id)
  const w = src.width
  const h = src.height
  const tile = opts.tile || 96
  const pad = 12
  const out = canvas(w * scale, h * scale)
  const ox = ctx2d(out)
  const sx = ctx2d(src)
  const cols = Math.ceil(w / tile)
  const rows = Math.ceil(h / tile)
  let done = 0
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' })
      const x0 = tx * tile
      const y0 = ty * tile
      const tw = Math.min(tile, w - x0)
      const th = Math.min(tile, h - y0)
      // 带一圈边距，消除拼接缝
      const ex0 = Math.max(0, x0 - pad)
      const ey0 = Math.max(0, y0 - pad)
      const ex1 = Math.min(w, x0 + tw + pad)
      const ey1 = Math.min(h, y0 + th + pad)
      let ew = ex1 - ex0
      let eh = ey1 - ey0
      // Swin2SR 要求尺寸是 8 的倍数（窗口大小），不足的镜像补齐
      const pw = Math.ceil(ew / 8) * 8
      const ph = Math.ceil(eh / 8) * 8
      const d = sx.getImageData(ex0, ey0, ew, eh).data
      const n = pw * ph
      const input = new Float32Array(3 * n)
      for (let y = 0; y < ph; y++)
        for (let x = 0; x < pw; x++) {
          const sxx = x < ew ? x : 2 * ew - x - 2 < 0 ? 0 : Math.max(0, 2 * ew - x - 2)
          const syy = y < eh ? y : Math.max(0, 2 * eh - y - 2)
          const si = (syy * ew + sxx) * 4
          const a = d[si + 3] / 255
          for (let c = 0; c < 3; c++) input[c * n + y * pw + x] = (d[si + c] * a + 255 * (1 - a)) / 255
        }
      const res = await sess.run({ [sess.inputNames[0]]: new o.Tensor('float32', input, [1, 3, ph, pw]) })
      const r = res[sess.outputNames[0]]
      const OW = r.dims[3]
      const OH = r.dims[2]
      const on = OW * OH
      const img = new ImageData(tw * scale, th * scale)
      const offX = (x0 - ex0) * scale
      const offY = (y0 - ey0) * scale
      for (let y = 0; y < th * scale; y++)
        for (let x = 0; x < tw * scale; x++) {
          const si = (y + offY) * OW + x + offX
          const di = (y * tw * scale + x) * 4
          img.data[di] = r.data[si] * 255
          img.data[di + 1] = r.data[on + si] * 255
          img.data[di + 2] = r.data[2 * on + si] * 255
          img.data[di + 3] = 255
        }
      ox.putImageData(img, x0 * scale, y0 * scale)
      done++
      busyProgress(t('正在放大 ', 'Upscaling ') + done + ' / ' + cols * rows, done / (cols * rows))
      await nextFrame()
    }
  // 透明度用普通插值放大
  const alpha = ctx2d(src).getImageData(0, 0, w, h).data
  let hasAlpha = false
  for (let i = 3; i < alpha.length; i += 4) if (alpha[i] < 255) {
    hasAlpha = true
    break
  }
  if (hasAlpha) {
    const ac = canvas(w * scale, h * scale)
    const ax = ctx2d(ac)
    ax.imageSmoothingQuality = 'high'
    ax.drawImage(src, 0, 0, w * scale, h * scale)
    ox.globalCompositeOperation = 'destination-in'
    ox.drawImage(ac, 0, 0)
    ox.globalCompositeOperation = 'source-over'
  }
  return out
}

/* ---------------- 人脸检测 ---------------- */

function iou(a, b) {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.w, b.x + b.w)
  const y1 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  return inter / (a.w * a.h + b.w * b.h - inter || 1)
}
function nms(boxes, th) {
  boxes.sort((a, b) => b.score - a.score)
  const out = []
  for (const b of boxes) if (!out.some((o) => iou(o, b) > th)) out.push(b)
  return out
}
async function facesIn(sess, o, src, rx, ry, rw, rh, minScore) {
  const W = 320
  const H = 240
  const c = canvas(W, H)
  const x = ctx2d(c)
  x.fillStyle = '#000'
  x.fillRect(0, 0, W, H)
  // 保持比例放进 320×240
  const s = Math.min(W / rw, H / rh)
  x.drawImage(src, rx, ry, rw, rh, 0, 0, rw * s, rh * s)
  const input = toTensorData(c, W, H, [127, 127, 127], [128, 128, 128], 1)
  const res = await sess.run({ [sess.inputNames[0]]: new o.Tensor('float32', input, [1, 3, H, W]) })
  const scores = res.scores.data
  const boxes = res.boxes.data
  const out = []
  for (let i = 0; i < scores.length / 2; i++) {
    const sc = scores[i * 2 + 1]
    if (sc < minScore) continue
    const bx0 = (boxes[i * 4] * W) / s + rx
    const by0 = (boxes[i * 4 + 1] * H) / s + ry
    const bx1 = (boxes[i * 4 + 2] * W) / s + rx
    const by1 = (boxes[i * 4 + 3] * H) / s + ry
    out.push({ x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0, score: sc })
  }
  return out
}
/** → [{ x, y, w, h, score }] */
export async function detectFaces(src, opts = {}) {
  const o = await ort()
  const sess = await session('face')
  const minScore = opts.minScore || 0.7
  const w = src.width
  const h = src.height
  let all = await facesIn(sess, o, src, 0, 0, w, h, minScore)
  // 大图再分块找一遍（小脸）
  if (Math.max(w, h) > 900) {
    const n = Math.max(w, h) > 2400 ? 3 : 2
    const tw = w / n
    const th = h / n
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const ox = Math.max(0, i * tw - tw * 0.15)
        const oy = Math.max(0, j * th - th * 0.15)
        all = all.concat(await facesIn(sess, o, src, ox, oy, Math.min(w - ox, tw * 1.3), Math.min(h - oy, th * 1.3), minScore))
      }
  }
  return nms(all, 0.3).map((b) => ({ x: Math.max(0, b.x), y: Math.max(0, b.y), w: Math.min(w, b.w), h: Math.min(h, b.h), score: +b.score.toFixed(3) }))
}

/* ---------------- OCR ---------------- */

let tessP = null
const tessWorkers = new Map()
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = res
    s.onerror = () => rej(new Error('load ' + src))
    document.head.appendChild(s)
  })
}
async function tesseract(langs) {
  if (!tessP) tessP = loadScript(new URL('tesseract/tesseract.min.js', VENDOR).href).then(() => window.Tesseract)
  const T = await tessP
  if (tessWorkers.has(langs)) return tessWorkers.get(langs)
  const p = T.createWorker(langs, 1, {
    workerPath: new URL('tesseract/worker.min.js', VENDOR).href,
    corePath: new URL('tesseract/core/', VENDOR).href,
    langPath: new URL('tesseract/lang/', VENDOR).href.replace(/\/$/, ''),
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none',
    logger: (m) => {
      if (m.status === 'recognizing text') busyProgress(t('正在识别文字…', 'Recognizing text…'), m.progress)
    }
  })
  tessWorkers.set(langs, p)
  p.catch(() => tessWorkers.delete(langs))
  return p
}
export const OCR_LANGS = [
  ['chi_sim+eng', ['中文 + 英文', 'Chinese + English']],
  ['eng', ['英文', 'English']],
  ['chi_sim', ['中文', 'Chinese']]
]
/** → { text, lines: [{ text, confidence, bbox: { x, y, w, h } }] } */
export async function ocr(src, langs = 'chi_sim+eng') {
  const w = await tesseract(langs)
  // 小字放大一些识别更准
  let img = src
  let k = 1
  if (Math.max(src.width, src.height) < 1000) {
    k = 2
    img = canvas(src.width * 2, src.height * 2)
    const x = ctx2d(img)
    x.imageSmoothingQuality = 'high'
    x.drawImage(src, 0, 0, img.width, img.height)
  }
  const r = await w.recognize(img, {}, { text: true, blocks: true })
  const lines = []
  for (const b of r.data.blocks || [])
    for (const p of b.paragraphs || [])
      for (const l of p.lines || []) {
        let text = l.text.replace(/\s+$/, '')
        // 中文之间多余的空格去掉
        if (/chi/.test(langs)) text = text.replace(/(?<=[㐀-鿿　-〿＀-￯])\s+(?=[㐀-鿿　-〿＀-￯])/g, '')
        if (!text.trim()) continue
        lines.push({ text, confidence: Math.round(l.confidence), bbox: { x: l.bbox.x0 / k, y: l.bbox.y0 / k, w: (l.bbox.x1 - l.bbox.x0) / k, h: (l.bbox.y1 - l.bbox.y0) / k } })
      }
  return { text: lines.map((l) => l.text).join('\n'), lines }
}

/* ---------------- 二维码 / 条码 ---------------- */

let zxP = null
function zxing() {
  if (!zxP)
    zxP = import('../vendor/zxing.js').then((m) => {
      m.prepareZXingModule({ overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? new URL('zxing_full.wasm', VENDOR).href : prefix + p) } })
      return m
    })
  return zxP
}
/** → [{ format, text, points: [[x, y]×4], bounds }] */
export async function readBarcodes(src) {
  const z = await zxing()
  const d = ctx2d(src).getImageData(0, 0, src.width, src.height)
  const res = await z.readBarcodes(d, { tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 32, formats: [] })
  return res
    .filter((r) => r.isValid !== false && r.text != null)
    .map((r) => {
      const p = r.position
      const pts = [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map((q) => [q.x, q.y])
      const xs = pts.map((q) => q[0])
      const ys = pts.map((q) => q[1])
      return { format: r.format, text: r.text, points: pts, bounds: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } }
    })
}
export const BARCODE_FORMATS = ['QRCode', 'MicroQRCode', 'rMQRCode', 'DataMatrix', 'Aztec', 'PDF417', 'Code128', 'Code39', 'Code93', 'Codabar', 'EAN13', 'EAN8', 'UPCA', 'UPCE', 'ITF', 'DataBar']
/** → canvas */
export async function makeBarcode(text, opts = {}) {
  const z = await zxing()
  const fmt = opts.format || 'QRCode'
  const parts = []
  if (opts.ecLevel && /QR|Aztec|PDF417/.test(fmt)) parts.push('ecLevel=' + opts.ecLevel)
  const r = await z.writeBarcode(text, { format: fmt, scale: opts.scale || 8, addQuietZones: opts.quiet !== false, addHRT: !!opts.hrt, options: parts.join(',') })
  if (r.error) throw new Error(r.error)
  // 用 SVG 渲染成需要的大小（清晰），并上色
  const svg = r.svg
  let c
  if (svg) {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      const target = opts.size || 512
      const k = target / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
      c = canvas(Math.round((img.naturalWidth || target) * k), Math.round((img.naturalHeight || target) * k))
      const x = ctx2d(c)
      x.imageSmoothingEnabled = false
      x.drawImage(img, 0, 0, c.width, c.height)
    } finally {
      URL.revokeObjectURL(url)
    }
  } else {
    const bmp = await createImageBitmap(r.image)
    c = canvas(bmp.width, bmp.height)
    ctx2d(c).drawImage(bmp, 0, 0)
  }
  if (opts.fg || opts.bg) {
    const x = ctx2d(c)
    const d = x.getImageData(0, 0, c.width, c.height)
    const hexRgb = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)]
    const fg = hexRgb(opts.fg || '#000000')
    const bg = opts.bg === 'transparent' ? null : hexRgb(opts.bg || '#ffffff')
    for (let i = 0; i < d.data.length; i += 4) {
      const dark = d.data[i] < 128 && d.data[i + 3] > 0
      const col = dark ? fg : bg
      if (col) {
        d.data[i] = col[0]
        d.data[i + 1] = col[1]
        d.data[i + 2] = col[2]
        d.data[i + 3] = 255
      } else d.data[i + 3] = 0
    }
    x.putImageData(d, 0, 0)
  }
  return { canvas: c, svg }
}

/* ---------------- 工具 ---------------- */

/** 包一层忙碌提示 */
export async function run(label, fn) {
  busy(label, null)
  await nextFrame()
  try {
    return await fn()
  } finally {
    busy(false)
  }
}
export function modelInfo(id) {
  const m = MODELS[id]
  return { id, label: t(m.label[0], m.label[1]), builtIn: !!m.file, bytes: m.bytes }
}
export { toast }
