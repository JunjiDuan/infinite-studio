/**
 * 文档模型：帧（动画 / 多页）→ 图层（位图 / 矢量标注 / 调整）、选区、撤销历史、合成
 *
 * 约定：已经放进文档的 canvas 不再修改（历史记录直接引用它们）。改像素时先复制一份，改完再换上去。
 */
import { t, uid, canvas, ctx2d, emit, clamp } from './core.js'
import { applyAdjust } from './filters.js'
import { drawObject } from './objects.js'

export const BLENDS = [
  ['source-over', ['正常', 'Normal']],
  ['multiply', ['正片叠底', 'Multiply']],
  ['screen', ['滤色', 'Screen']],
  ['overlay', ['叠加', 'Overlay']],
  ['darken', ['变暗', 'Darken']],
  ['lighten', ['变亮', 'Lighten']],
  ['color-dodge', ['颜色减淡', 'Color dodge']],
  ['color-burn', ['颜色加深', 'Color burn']],
  ['hard-light', ['强光', 'Hard light']],
  ['soft-light', ['柔光', 'Soft light']],
  ['difference', ['差值', 'Difference']],
  ['exclusion', ['排除', 'Exclusion']],
  ['hue', ['色相', 'Hue']],
  ['saturation', ['饱和度', 'Saturation']],
  ['color', ['颜色', 'Color']],
  ['luminosity', ['明度', 'Luminosity']],
  ['lighter', ['线性减淡（添加）', 'Linear dodge (add)']]
]

export function newLayer(kind, props) {
  return Object.assign(
    {
      id: uid('l'),
      kind, // raster | vector | adjust
      name: kind === 'vector' ? t('标注', 'Annotations') : kind === 'adjust' ? t('调整', 'Adjustment') : t('图层', 'Layer'),
      visible: true,
      opacity: 1,
      blend: 'source-over',
      locked: false,
      mask: null,
      maskOn: true,
      canvas: null,
      x: 0,
      y: 0,
      objects: kind === 'vector' ? [] : undefined,
      adjust: kind === 'adjust' ? {} : undefined,
      v: 0
    },
    props || {}
  )
}

/** 文档：只有一个，当前文件对应它 */
export const D = {
  frames: [], // [{ w, h, layers, active, delay, label }]
  cur: 0,
  kind: 'single', // single | anim | pages
  sel: null, // { mask: canvas(doc 尺寸), path?: Path2D, bounds }
  meta: {}, // { info, exif, fileSize, format, ... }
  guides: [], // [{ dir: 'h' | 'v', pos }]
  loop: 0,
  version: 0
}

export const F = () => D.frames[D.cur]
export const W = () => F().w
export const H = () => F().h
export const layers = () => F().layers
export function activeLayer() {
  const f = F()
  return f.layers.find((l) => l.id === f.active) || f.layers[f.layers.length - 1]
}
export function setActive(id) {
  F().active = id
  emit('layers')
}
export function layerById(id) {
  return F().layers.find((l) => l.id === id)
}

/** 用解码结果初始化文档 */
export function initDoc(decoded) {
  D.frames = decoded.frames.map((fr, i) => {
    let ls
    if (fr.layers) ls = fr.layers.map((l) => newLayer('raster', l))
    else ls = [newLayer('raster', { name: t('背景', 'Background'), canvas: fr.canvas })]
    return { w: fr.w || fr.canvas.width, h: fr.h || fr.canvas.height, layers: ls, active: fr.active && ls.some((l) => l.id === fr.active) ? fr.active : ls[ls.length - 1].id, delay: fr.delay || 100, label: fr.label || null }
  })
  D.cur = 0
  D.kind = decoded.kind || 'single'
  D.sel = null
  D.loop = (decoded.info && decoded.info.loop) || 0
  D.guides = (decoded.project && decoded.project.guides) || []
  if (decoded.project && decoded.project.cur != null) D.cur = Math.min(decoded.project.cur, D.frames.length - 1)
  resetHistory()
  touch()
}

/* ---------------- 修改通知 ---------------- */

let compositeCache = null // { key, canvas }
export function touch(what) {
  D.version++
  compositeCache = null
  emit('doc', what)
}

/* ---------------- 历史 ---------------- */

const hist = { stack: [], i: -1, saved: 0 }
const HIST_MAX = 60
const HIST_BYTES = 1.2e9

function snapshot() {
  return {
    frames: D.frames.map((f) => ({
      w: f.w,
      h: f.h,
      active: f.active,
      delay: f.delay,
      label: f.label,
      layers: f.layers.map((l) => Object.assign({}, l, { objects: l.objects ? l.objects.map((o) => Object.assign({}, o, o.points ? { points: o.points.slice() } : null)) : undefined, adjust: l.adjust ? structuredClone(l.adjust) : undefined }))
    })),
    cur: D.cur,
    kind: D.kind,
    sel: D.sel,
    guides: D.guides.slice()
  }
}
export function resetHistory() {
  hist.stack = [{ label: t('打开', 'Open'), s: snapshot(), open: true }]
  hist.i = 0
  hist.saved = 0
  emit('history')
}
/** 每次修改完成后调用 */
export function commit(label) {
  hist.stack.length = hist.i + 1
  hist.stack.push({ label, s: snapshot() })
  hist.i++
  // 限制条数和大约的内存（同一个 canvas 在多条记录里只算一次的话太复杂，这里按上限粗略控制）
  const seen = new Set()
  let total = 0
  for (let k = hist.stack.length - 1; k >= 0; k--) {
    for (const f of hist.stack[k].s.frames)
      for (const l of f.layers)
        for (const c of [l.canvas, l.mask])
          if (c && !seen.has(c)) {
            seen.add(c)
            total += c.width * c.height * 4
          }
    if ((total > HIST_BYTES || hist.stack.length - k > HIST_MAX) && k > 0) {
      hist.stack.splice(0, k)
      hist.i -= k
      hist.saved -= k
      break
    }
  }
  touch(label)
  emit('history')
  emit('dirty', isDirty())
}
function restore(i) {
  const s = hist.stack[i].s
  D.frames = s.frames.map((f) => Object.assign({}, f, { layers: f.layers.map((l) => Object.assign({}, l, { objects: l.objects ? l.objects.map((o) => Object.assign({}, o)) : undefined, adjust: l.adjust ? structuredClone(l.adjust) : undefined })) }))
  D.cur = Math.min(s.cur, D.frames.length - 1)
  D.kind = s.kind
  D.sel = s.sel
  D.guides = s.guides.slice()
  hist.i = i
  touch('history')
  emit('layers')
  emit('history')
  emit('dirty', isDirty())
}
export const undo = () => hist.i > 0 && restore(hist.i - 1)
export const redo = () => hist.i < hist.stack.length - 1 && restore(hist.i + 1)
export const goto = (i) => i >= 0 && i < hist.stack.length && restore(i)
export const historyList = () => hist.stack.map((h, i) => ({ label: h.label, current: i === hist.i }))
export const canUndo = () => hist.i > 0
export const canRedo = () => hist.i < hist.stack.length - 1
export const isDirty = () => hist.i !== hist.saved
/** 画面和刚打开时一样（没有任何修改，或者全部撤销了） */
export const atOpenState = () => hist.i === 0 && !!hist.stack[0].open
export function markSaved() {
  hist.saved = hist.i
  emit('dirty', false)
}

/* ---------------- 合成 ---------------- */

/** 图层内容（不含蒙版、不透明度）画到 doc 尺寸的画布上 */
export function layerPixels(l, f) {
  f = f || F()
  if (l.kind === 'raster') return l.canvas
  if (l.kind === 'vector') {
    const c = canvas(f.w, f.h)
    const x = ctx2d(c)
    for (const o of l.objects) drawObject(x, o, f)
    return c
  }
  return null
}

function maskedLayer(l, f) {
  const src = layerPixels(l, f)
  if (!src) return null
  const needOffset = l.kind === 'raster' && (l.x || l.y || src.width !== f.w || src.height !== f.h)
  if (!l.mask || !l.maskOn) return { c: src, x: l.kind === 'raster' ? l.x : 0, y: l.kind === 'raster' ? l.y : 0 }
  const c = canvas(f.w, f.h)
  const x = ctx2d(c)
  x.drawImage(src, needOffset ? l.x : 0, needOffset ? l.y : 0)
  x.globalCompositeOperation = 'destination-in'
  x.drawImage(maskAlpha(l.mask), 0, 0)
  return { c, x: 0, y: 0 }
}

/** 蒙版存成灰度（白 = 显示）；合成时转成 alpha */
const alphaCache = new WeakMap()
export function maskAlpha(mask) {
  let a = alphaCache.get(mask)
  if (a) return a
  a = canvas(mask.width, mask.height)
  const src = ctx2d(mask).getImageData(0, 0, mask.width, mask.height)
  const d = src.data
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] = d[i]
    d[i] = d[i + 1] = d[i + 2] = 0
  }
  ctx2d(a).putImageData(src, 0, 0)
  alphaCache.set(mask, a)
  return a
}

/**
 * 合成一帧。opts: { skip: layerId（不画这个图层，用于绘制时预览）, upTo: index, frame }
 */
export function composite(opts = {}) {
  const f = opts.frame || F()
  if (!opts.frame && !opts.skip && opts.upTo == null && !opts.noCache && compositeCache && compositeCache.v === D.version && compositeCache.f === f) return compositeCache.c
  const out = canvas(f.w, f.h)
  const x = ctx2d(out)
  const list = opts.upTo != null ? f.layers.slice(0, opts.upTo) : f.layers
  for (const l of list) {
    if (!l.visible || l.id === opts.skip) continue
    if (l.kind === 'adjust') {
      if (!l.adjust) continue
      const before = x.getImageData(0, 0, f.w, f.h)
      const after = new ImageData(new Uint8ClampedArray(before.data), f.w, f.h)
      applyAdjust(after, l.adjust)
      mixMask(before, after, l.mask && l.maskOn ? l.mask : null, l.opacity)
      x.putImageData(after, 0, 0)
      continue
    }
    const m = maskedLayer(l, f)
    if (!m) continue
    x.globalAlpha = clamp(l.opacity, 0, 1)
    x.globalCompositeOperation = l.blend || 'source-over'
    x.drawImage(m.c, m.x, m.y)
    x.globalAlpha = 1
    x.globalCompositeOperation = 'source-over'
  }
  if (!opts.frame && !opts.skip && opts.upTo == null) compositeCache = { v: D.version, f, c: out }
  return out
}

/** after = before + (after - before) × mask × opacity */
export function mixMask(before, after, mask, opacity = 1) {
  const a = after.data
  const b = before.data
  let md = null
  if (mask) md = ctx2d(mask).getImageData(0, 0, mask.width, mask.height).data
  if (!md && opacity >= 1) return after
  for (let i = 0; i < a.length; i += 4) {
    const k = (md ? md[i] / 255 : 1) * opacity
    if (k >= 1) continue
    a[i] = b[i] + (a[i] - b[i]) * k
    a[i + 1] = b[i + 1] + (a[i + 1] - b[i + 1]) * k
    a[i + 2] = b[i + 2] + (a[i + 2] - b[i + 2]) * k
    a[i + 3] = b[i + 3] + (a[i + 3] - b[i + 3]) * k
  }
  return after
}

/** 所有帧合成好的画面（保存用） */
export function flatFrames() {
  return D.frames.map((f) => ({ canvas: composite({ frame: f }), delay: f.delay, label: f.label }))
}

/* ---------------- 像素修改辅助 ---------------- */

/** 拿到一个可以修改的位图图层副本（doc 尺寸、无偏移），改完用 putRaster 换回去 */
export function editableRaster(l) {
  const f = F()
  if (l.kind !== 'raster') throw new Error(t('请先选中一个位图图层', 'Select a raster layer first'))
  if (l.locked) throw new Error(t('图层已锁定', 'The layer is locked'))
  const c = canvas(f.w, f.h)
  ctx2d(c).drawImage(l.canvas, l.x || 0, l.y || 0)
  return c
}
export function putRaster(l, c) {
  l.canvas = c
  l.x = 0
  l.y = 0
  l.v++
}

/** 对当前图层的像素做一次修改：fn(ImageData) 原地改；有选区时只改选区内 */
export function modifyPixels(label, fn, opts = {}) {
  const l = opts.layer || activeLayer()
  const c = editableRaster(l)
  const x = ctx2d(c)
  const before = x.getImageData(0, 0, c.width, c.height)
  const after = new ImageData(new Uint8ClampedArray(before.data), c.width, c.height)
  fn(after, before)
  if (D.sel && !opts.ignoreSelection) mixMask(before, after, D.sel.mask, 1)
  x.putImageData(after, 0, 0)
  putRaster(l, c)
  commit(label)
}

/** 当前帧里第一个可写的位图图层（没有就新建） */
export function ensureRaster() {
  let l = activeLayer()
  if (l && l.kind === 'raster' && !l.locked) return l
  l = F().layers.slice().reverse().find((x) => x.kind === 'raster' && !x.locked)
  if (l) {
    setActive(l.id)
    return l
  }
  l = newLayer('raster', { canvas: canvas(W(), H()) })
  F().layers.push(l)
  setActive(l.id)
  return l
}

/** 当前帧的标注图层（没有就新建在最上面） */
export function vectorLayer(create = true) {
  const a = activeLayer()
  if (a && a.kind === 'vector') return a
  let l = F().layers.slice().reverse().find((x) => x.kind === 'vector' && x.visible && !x.locked)
  if (!l && create) {
    l = newLayer('vector')
    F().layers.push(l)
    emit('layers')
  }
  return l
}

/* ---------------- 整体变换（裁剪、旋转、缩放、翻转、画布大小） ---------------- */

/**
 * 对每一帧（anim：所有帧；pages：只当前页）的所有图层、蒙版、矢量对象做同一个几何变换。
 * geo: { w, h, raster(canvas, layer) → canvas, mask(canvas) → canvas, point(x, y) → [x, y], scale: number, angle: number }
 */
export function transformDoc(label, geo, opts = {}) {
  const frames = D.kind === 'pages' && !opts.allPages ? [F()] : D.frames
  for (const f of frames) {
    const ow = f.w
    const oh = f.h
    const g = typeof geo === 'function' ? geo(f) : geo
    for (const l of f.layers) {
      if (l.kind === 'raster') {
        const full = canvas(ow, oh)
        ctx2d(full).drawImage(l.canvas, l.x || 0, l.y || 0)
        l.canvas = g.raster(full, l)
        l.x = 0
        l.y = 0
        l.v++
      }
      if (l.mask) l.mask = g.mask ? g.mask(l.mask) : g.raster(l.mask, l)
      if (l.kind === 'vector' && g.point) l.objects = l.objects.map((o) => transformObject(o, g))
    }
    f.w = g.w
    f.h = g.h
  }
  if (D.sel) D.sel = null
  commit(label)
  emit('layers')
  emit('size')
}

function transformObject(o, g) {
  const n = Object.assign({}, o)
  const pt = (x, y) => g.point(x, y)
  if (o.points) {
    n.points = []
    for (let i = 0; i < o.points.length; i += 2) {
      const p = pt(o.points[i], o.points[i + 1])
      n.points.push(p[0], p[1])
    }
  }
  if (o.x1 != null) {
    ;[n.x1, n.y1] = pt(o.x1, o.y1)
    ;[n.x2, n.y2] = pt(o.x2, o.y2)
  }
  if (o.x != null && o.w != null) {
    const a = pt(o.x, o.y)
    const b = pt(o.x + o.w, o.y + o.h)
    n.x = Math.min(a[0], b[0])
    n.y = Math.min(a[1], b[1])
    n.w = Math.abs(b[0] - a[0])
    n.h = Math.abs(b[1] - a[1])
  } else if (o.x != null) {
    ;[n.x, n.y] = pt(o.x, o.y)
  }
  if (g.scale && g.scale !== 1) {
    if (n.size) n.size *= g.scale
    if (n.lw) n.lw *= g.scale
    if (n.r) n.r *= g.scale
  }
  return n
}

export function addFrameLayer(l, index) {
  const ls = F().layers
  if (index == null) ls.push(l)
  else ls.splice(index, 0, l)
  F().active = l.id
  emit('layers')
}

/** 当前选区的边界（没有选区时是整张图） */
export function selBounds() {
  if (D.sel && D.sel.bounds) return D.sel.bounds
  return { x: 0, y: 0, w: W(), h: H() }
}
