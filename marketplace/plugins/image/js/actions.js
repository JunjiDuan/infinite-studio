/**
 * AI 操作：抠图、填补选区、超分辨率、OCR、条码识别、人脸打码。
 * 界面（AI 面板）和 AI 工具（agent.js）共用，返回结果对象，出错抛异常。
 */
import { t, canvas, ctx2d, uid, busy } from './core.js'
import { D, F, W, H, commit, composite, editableRaster, putRaster, ensureRaster, vectorLayer, newLayer, addFrameLayer, transformDoc } from './doc.js'
import * as ops from './ops.js'
import * as ai from './ai.js'
import { setSelection, selectionBits } from './selection.js'
import { resizeTo } from './codec.js'

function rasterTarget() {
  const l = ensureRaster()
  if (l.locked) throw new Error(t('图层已锁定', 'The layer is locked'))
  return l
}

/** 抠图。output: mask（图层蒙版）| layer（抠出到新图层）| replace（直接去掉背景）| select（做成选区） */
export async function removeBg(opts = {}) {
  const output = opts.output || 'mask'
  const l = rasterTarget()
  const src = editableRaster(l)
  const mask = await ai.run(t('正在抠图…', 'Removing background…'), () => ai.removeBackground(src, { model: opts.model || 'u2netp' }))
  if (output === 'select') {
    setSelection(mask, 'new', t('主体选区', 'Subject selection'))
    return { output }
  }
  if (output === 'mask') {
    ops.setMask(l, mask, t('抠图（蒙版）', 'Remove background (mask)'))
    return { output, layer: l.name }
  }
  const cut = canvas(src.width, src.height)
  const x = ctx2d(cut)
  x.drawImage(src, 0, 0)
  x.globalCompositeOperation = 'destination-in'
  x.drawImage(alphaOf(mask), 0, 0)
  if (output === 'replace') {
    putRaster(l, cut)
    commit(t('去除背景', 'Remove background'))
  } else {
    l.visible = false
    addFrameLayer(newLayer('raster', { name: t('主体', 'Subject'), canvas: cut }))
    commit(t('抠出主体', 'Cut out subject'))
  }
  return { output }
}

/** 灰度蒙版 → alpha 蒙版 */
function alphaOf(mask) {
  const c = canvas(mask.width, mask.height)
  const x = ctx2d(c)
  const d = ctx2d(mask).getImageData(0, 0, mask.width, mask.height)
  const p = d.data
  for (let i = 0; i < p.length; i += 4) {
    p[i + 3] = p[i]
    p[i] = p[i + 1] = p[i + 2] = 255
  }
  x.putImageData(d, 0, 0)
  return c
}

/** 用周围内容填补选区（或给定的矩形） */
export async function inpaintRegion(rects) {
  const l = rasterTarget()
  let bits
  if (rects && rects.length) {
    bits = new Uint8Array(W() * H())
    for (const r of rects) {
      const x0 = Math.max(0, Math.floor(r.x))
      const y0 = Math.max(0, Math.floor(r.y))
      const x1 = Math.min(W(), Math.ceil(r.x + r.w))
      const y1 = Math.min(H(), Math.ceil(r.y + r.h))
      for (let y = y0; y < y1; y++) bits.fill(1, y * W() + x0, y * W() + x1)
    }
  } else {
    bits = selectionBits()
    if (!bits) throw new Error(t('请先用选区框出要去掉的东西，或者用修复画笔涂抹', 'Select what to remove first, or paint over it with the healing brush'))
  }
  // 稍微扩大一圈，边缘更自然
  bits = dilate(bits, W(), H(), 3)
  const c = editableRaster(l)
  const x = ctx2d(c)
  const img = x.getImageData(0, 0, c.width, c.height)
  busy(t('正在填补…', 'Filling…'), 0, ops.cancelFilters)
  try {
    const out = await ops.runWorker('inpaint', img, { mask: bits }, (p) => busy(t('正在填补…', 'Filling…'), p, ops.cancelFilters))
    x.putImageData(out, 0, 0)
    putRaster(l, c)
    commit(t('去除杂物', 'Remove object'))
  } finally {
    busy(false)
  }
  return { ok: true }
}

function dilate(bits, w, h, r) {
  let cur = bits
  for (let k = 0; k < r; k++) {
    const n = new Uint8Array(cur)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (cur[i]) continue
        if ((x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w])) n[i] = 1
      }
    cur = n
  }
  return cur
}

/** AI 放大整张图（所有位图图层，标注按比例放大） */
export async function upscaleImage(opts = {}) {
  const model = opts.model || 'swin2x'
  const k = ai.MODELS[model].scale
  const f = F()
  if (f.w * f.h * k * k > 120e6) throw new Error(t('放大后太大了（超过 1.2 亿像素）', 'The result would be too large (over 120 MP)'))
  const ctrl = new AbortController()
  const pre = new Map()
  busy(t('正在放大…', 'Upscaling…'), 0, () => ctrl.abort())
  try {
    for (const l of f.layers) {
      if (l.kind !== 'raster') continue
      const full = canvas(f.w, f.h)
      ctx2d(full).drawImage(l.canvas, l.x || 0, l.y || 0)
      pre.set(l.id, await ai.upscale(full, { model, signal: ctrl.signal }))
    }
  } finally {
    busy(false)
  }
  transformDoc(t('AI 放大 ', 'AI upscale ') + k + '×', (fr) => ({
    w: fr.w * k,
    h: fr.h * k,
    raster: (c, l) => (fr === f && pre.has(l.id) && c.width === f.w ? pre.get(l.id) : resizeTo(c, c.width * k, c.height * k)),
    mask: (m) => resizeTo(m, m.width * k, m.height * k),
    point: (x, y) => [x * k, y * k],
    scale: k
  }))
  return { width: W(), height: H() }
}

/** 识别范围：选区（或给定矩形）里的合成画面 */
function region(rect) {
  const full = composite()
  let r = rect
  if (!r && D.sel) r = D.sel.bounds
  if (!r) return { canvas: full, x: 0, y: 0 }
  const x0 = Math.max(0, Math.floor(r.x))
  const y0 = Math.max(0, Math.floor(r.y))
  const w = Math.max(1, Math.min(full.width - x0, Math.ceil(r.w)))
  const h = Math.max(1, Math.min(full.height - y0, Math.ceil(r.h)))
  const c = canvas(w, h)
  ctx2d(c).drawImage(full, -x0, -y0)
  return { canvas: c, x: x0, y: y0 }
}

export async function runOcr(lang = 'chi_sim+eng', rect) {
  const reg = region(rect)
  const r = await ai.run(t('正在识别文字…', 'Recognizing text…'), () => ai.ocr(reg.canvas, lang))
  r.lines = r.lines.map((l) => Object.assign({}, l, { bbox: { x: l.bbox.x + reg.x, y: l.bbox.y + reg.y, w: l.bbox.w, h: l.bbox.h } }))
  return r
}

export async function readCodes(rect) {
  const reg = region(rect)
  const res = await ai.run(t('正在识别…', 'Reading…'), () => ai.readBarcodes(reg.canvas))
  return res.map((r) => Object.assign({}, r, { points: r.points.map(([x, y]) => [x + reg.x, y + reg.y]), bounds: r.bounds ? { x: r.bounds.x + reg.x, y: r.bounds.y + reg.y, w: r.bounds.w, h: r.bounds.h } : null }))
}

/** 人脸打码。mode: mosaic | blur | solid | box（只用矩形框出来） */
export async function redactFaces(mode = 'mosaic', opts = {}) {
  const src = composite()
  const faces = await ai.run(t('正在检测人脸…', 'Detecting faces…'), () => ai.detectFaces(src, opts))
  if (!faces.length) return { faces: [] }
  // 框稍微放大，盖住头发和下巴
  const rects = faces.map((f) => {
    const px = f.w * 0.12
    const py = f.h * 0.12
    return { x: f.x - px, y: f.y - py, w: f.w + 2 * px, h: f.h + 2 * py, ellipse: mode !== 'box' && opts.ellipse !== false }
  })
  if (mode === 'box') {
    const l = vectorLayer(true)
    l.objects = l.objects.concat(rects.map((r) => ({ id: uid('o'), type: 'rect', x: r.x, y: r.y, w: r.w, h: r.h, stroke: '#e5534b', fill: null, lw: Math.max(2, Math.round(Math.min(W(), H()) / 300)), radius: 0, opacity: 1 })))
    commit(t('框出人脸', 'Outline faces'))
  } else {
    const strength = opts.strength || (mode === 'blur' ? 18 : Math.max(8, Math.round(Math.min(...rects.map((r) => r.w)) / 8)))
    await ops.redact(rects, mode, strength, opts.color || '#000000')
  }
  return { faces: faces.map((f) => ({ x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h), score: Math.round(f.score * 100) / 100 })) }
}

