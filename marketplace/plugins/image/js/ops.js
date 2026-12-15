/**
 * 图片操作：变换、图层、编辑、滤镜（worker）、水印、打码
 * 菜单、面板、AI 工具都调用这里。
 */
import { t, canvas, ctx2d, cloneCanvas, emit, toast, busy, busyProgress, nextFrame, clamp } from './core.js'
import { D, F, W, H, activeLayer, layers, newLayer, commit, transformDoc, editableRaster, putRaster, ensureRaster, mixMask, composite, layerPixels, addFrameLayer, maskAlpha } from './doc.js'
import {  } from './selection.js'
import { FONTS } from './objects.js'
import { resizeTo } from './codec.js'
import { applyAdjust, pixelate } from './filters.js'

/* ---------------- 滤镜 worker ---------------- */

let fw = null
let fseq = 0
const fpending = new Map()
function filterWorker() {
  if (fw) return fw
  fw = new Worker(new URL('./workers/filter-worker.js', import.meta.url), { type: 'module' })
  fw.onmessage = (e) => {
    const p = fpending.get(e.data.id)
    if (!p) return
    if (e.data.progress != null) {
      p.progress && p.progress(e.data.progress)
      return
    }
    fpending.delete(e.data.id)
    if (e.data.error) p.reject(new Error(e.data.error))
    else p.resolve(e.data.value)
  }
  fw.onerror = (e) => {
    for (const p of fpending.values()) p.reject(new Error(e.message || 'filter worker error'))
    fpending.clear()
    fw.terminate()
    fw = null
  }
  return fw
}
export function cancelFilters() {
  if (!fw) return
  fw.terminate()
  fw = null
  for (const p of fpending.values()) p.reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
  fpending.clear()
}
/** 在 worker 里处理 ImageData → 新 ImageData（或分析结果） */
export function runWorker(op, img, args = {}, progress) {
  const w = filterWorker()
  const id = ++fseq
  const msg = Object.assign({ id, op }, args)
  const transfer = []
  if (img) {
    const buf = img.data.buffer.slice(0)
    msg.img = { data: buf, width: img.width, height: img.height }
    transfer.push(buf)
  }
  if (args.mask && args.mask.buffer) {
    msg.mask = args.mask.buffer.slice(0)
    transfer.push(msg.mask)
  }
  if (args.params && args.params.lut) {
    msg.params = Object.assign({}, args.params, { lut: Object.assign({}, args.params.lut, { data: args.params.lut.data.buffer.slice(0) }) })
  }
  return new Promise((resolve, reject) => {
    fpending.set(id, { resolve, reject, progress })
    w.postMessage(msg, transfer)
  }).then((v) => (v && v.data instanceof ArrayBuffer ? new ImageData(new Uint8ClampedArray(v.data), v.width, v.height) : v))
}

/** 对当前图层（有选区时只改选区内）跑一个 worker 滤镜 */
export async function applyFilter(label, op, args, opts = {}) {
  const l = opts.layer || ensureRaster()
  const c = editableRaster(l)
  const x = ctx2d(c)
  const before = x.getImageData(0, 0, c.width, c.height)
  busy(label, 0, cancelFilters)
  await nextFrame()
  try {
    const after = await runWorker(op, before, args, (p) => busyProgress(null, p))
    if (D.sel && !opts.ignoreSelection) mixMask(before, after, D.sel.mask, 1)
    x.putImageData(after, 0, 0)
    putRaster(l, c)
    commit(label)
  } finally {
    busy(false)
  }
}

export async function applyAdjustments(label, params, opts = {}) {
  return applyFilter(label, 'adjust', { params }, opts)
}

/* ---------------- 几何变换 ---------------- */

export function rotate90(dir) {
  transformDoc(dir > 0 ? t('向右旋转 90°', 'Rotate 90° CW') : t('向左旋转 90°', 'Rotate 90° CCW'), (f) => {
    const ow = f.w
    const oh = f.h
    const rot = (src) => {
      const c = canvas(src.height, src.width)
      const x = ctx2d(c)
      if (dir > 0) {
        x.translate(c.width, 0)
        x.rotate(Math.PI / 2)
      } else {
        x.translate(0, c.height)
        x.rotate(-Math.PI / 2)
      }
      x.drawImage(src, 0, 0)
      return c
    }
    return { w: oh, h: ow, raster: rot, point: (px, py) => (dir > 0 ? [oh - py, px] : [py, ow - px]) }
  })
}
export function rotate180() {
  transformDoc(t('旋转 180°', 'Rotate 180°'), (f) => ({
    w: f.w,
    h: f.h,
    raster: (src) => {
      const c = canvas(src.width, src.height)
      const x = ctx2d(c)
      x.translate(c.width, c.height)
      x.rotate(Math.PI)
      x.drawImage(src, 0, 0)
      return c
    },
    point: (px, py) => [f.w - px, f.h - py]
  }))
}
export function flip(horizontal) {
  transformDoc(horizontal ? t('水平翻转', 'Flip horizontal') : t('垂直翻转', 'Flip vertical'), (f) => ({
    w: f.w,
    h: f.h,
    raster: (src) => {
      const c = canvas(src.width, src.height)
      const x = ctx2d(c)
      if (horizontal) {
        x.translate(c.width, 0)
        x.scale(-1, 1)
      } else {
        x.translate(0, c.height)
        x.scale(1, -1)
      }
      x.drawImage(src, 0, 0)
      return c
    },
    point: (px, py) => (horizontal ? [f.w - px, py] : [px, f.h - py])
  }))
}

/** 任意角度旋转。mode: 'expand'（画布扩大，四角透明 / 填色）| 'crop'（裁掉空白：最大内接矩形）| 'keep'（尺寸不变） */
export function rotateBy(deg, mode = 'expand', bg = null) {
  if (!deg) return
  const a = (deg * Math.PI) / 180
  const cos = Math.abs(Math.cos(a))
  const sin = Math.abs(Math.sin(a))
  transformDoc(t('旋转 ', 'Rotate ') + deg + '°', (f) => {
    const w = f.w
    const h = f.h
    let nw = w
    let nh = h
    if (mode === 'expand') {
      nw = Math.round(w * cos + h * sin)
      nh = Math.round(w * sin + h * cos)
    } else if (mode === 'crop') {
      // 旋转后的最大内接矩形（保持原比例方向）
      const longSide = Math.max(w, h)
      const shortSide = Math.min(w, h)
      const sideLong = w >= h
      let wr
      let hr
      if (shortSide <= 2 * sin * cos * longSide || Math.abs(sin - cos) < 1e-10) {
        const x = 0.5 * shortSide
        ;[wr, hr] = sideLong ? [x / sin, x / cos] : [x / cos, x / sin]
      } else {
        const cos2a = cos * cos - sin * sin
        wr = (w * cos - h * sin) / cos2a
        hr = (h * cos - w * sin) / cos2a
      }
      nw = Math.max(1, Math.floor(wr))
      nh = Math.max(1, Math.floor(hr))
    }
    const rot = (src, isMask) => {
      const c = canvas(nw, nh)
      const x = ctx2d(c)
      if (bg && !isMask) {
        x.fillStyle = bg
        x.fillRect(0, 0, nw, nh)
      }
      if (isMask) {
        x.fillStyle = '#000'
        x.fillRect(0, 0, nw, nh)
      }
      x.imageSmoothingQuality = 'high'
      x.translate(nw / 2, nh / 2)
      x.rotate(a)
      x.drawImage(src, -w / 2, -h / 2)
      return c
    }
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    return {
      w: nw,
      h: nh,
      raster: (src) => rot(src, false),
      mask: (m) => rot(m, true),
      point: (px, py) => {
        const dx = px - w / 2
        const dy = py - h / 2
        return [nw / 2 + dx * ca - dy * sa, nh / 2 + dx * sa + dy * ca]
      }
    }
  })
}

export function crop(r) {
  r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) }
  transformDoc(t('裁剪', 'Crop'), {
    w: r.w,
    h: r.h,
    raster: (src) => {
      const c = canvas(r.w, r.h)
      ctx2d(c).drawImage(src, -r.x, -r.y)
      return c
    },
    point: (px, py) => [px - r.x, py - r.y]
  })
}

/** method: smooth | lanczos | bilinear | pixel */
export async function resize(nw, nh, method = 'smooth') {
  nw = Math.max(1, Math.round(nw))
  nh = Math.max(1, Math.round(nh))
  const frames = D.kind === 'pages' ? [F()] : D.frames
  // Lanczos 在 worker 里先算好，再交给 transformDoc 同步替换
  const pre = new Map()
  if (method === 'lanczos') {
    busy(t('正在缩放…', 'Resizing…'), 0, cancelFilters)
    try {
      let k = 0
      const total = frames.reduce((s, f) => s + f.layers.filter((l) => l.kind === 'raster').length, 0)
      for (const f of frames)
        for (const l of f.layers) {
          if (l.kind !== 'raster') continue
          const full = canvas(f.w, f.h)
          ctx2d(full).drawImage(l.canvas, l.x || 0, l.y || 0)
          const out = await runWorker('lanczos', ctx2d(full).getImageData(0, 0, f.w, f.h), { w: nw, h: nh })
          const c = canvas(nw, nh)
          ctx2d(c).putImageData(out, 0, 0)
          pre.set(l, c)
          busyProgress(null, ++k / total)
        }
    } finally {
      busy(false)
    }
  }
  transformDoc(t('调整大小', 'Resize') + ` ${nw}×${nh}`, (f) => {
    const sx = nw / f.w
    const sy = nh / f.h
    return {
      w: nw,
      h: nh,
      scale: Math.sqrt(sx * sy),
      raster: (src, l) => {
        if (pre.has(l)) return pre.get(l)
        if (method === 'pixel') {
          const c = canvas(nw, nh)
          const x = ctx2d(c)
          x.imageSmoothingEnabled = false
          x.drawImage(src, 0, 0, nw, nh)
          return c
        }
        if (method === 'bilinear') {
          const c = canvas(nw, nh)
          const x = ctx2d(c)
          x.imageSmoothingQuality = 'low'
          x.drawImage(src, 0, 0, nw, nh)
          return c
        }
        return resizeTo(src, nw, nh)
      },
      mask: (m) => resizeTo(m, nw, nh),
      point: (px, py) => [px * sx, py * sy]
    }
  })
}

/** 画布大小。anchor: 0..8（九宫格，4 = 居中）；bg：扩展区域颜色（null 透明） */
export function canvasSize(nw, nh, anchor = 4, bg = null) {
  nw = Math.max(1, Math.round(nw))
  nh = Math.max(1, Math.round(nh))
  transformDoc(t('画布大小', 'Canvas size') + ` ${nw}×${nh}`, (f) => {
    const ax = anchor % 3
    const ay = Math.floor(anchor / 3)
    const dx = Math.round(((nw - f.w) * ax) / 2)
    const dy = Math.round(((nh - f.h) * ay) / 2)
    return {
      w: nw,
      h: nh,
      raster: (src, l) => {
        const c = canvas(nw, nh)
        const x = ctx2d(c)
        // 背景色只填在最底下的位图图层
        if (bg && l === f.layers.find((q) => q.kind === 'raster')) {
          x.fillStyle = bg
          x.fillRect(0, 0, nw, nh)
        }
        x.drawImage(src, dx, dy)
        return c
      },
      mask: (m) => {
        const c = canvas(nw, nh)
        const x = ctx2d(c)
        x.fillStyle = '#fff'
        x.fillRect(0, 0, nw, nh)
        x.drawImage(m, dx, dy)
        return c
      },
      point: (px, py) => [px + dx, py + dy]
    }
  })
}

/** 自动裁掉四周的透明或纯色边 */
export function trim(tolerance = 8) {
  const c = composite()
  const w = c.width
  const h = c.height
  const d = ctx2d(c).getImageData(0, 0, w, h).data
  const ref = [d[0], d[1], d[2], d[3]]
  const same = (i) => (ref[3] === 0 ? d[i + 3] <= tolerance : Math.abs(d[i] - ref[0]) <= tolerance && Math.abs(d[i + 1] - ref[1]) <= tolerance && Math.abs(d[i + 2] - ref[2]) <= tolerance && Math.abs(d[i + 3] - ref[3]) <= tolerance)
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (!same((y * w + x) * 4)) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) return toast(t('整张图都是同一种颜色', 'The whole image is a single color'))
  if (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1) return toast(t('没有可裁掉的边', 'Nothing to trim'))
  crop({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 })
}

export async function autoStraighten() {
  const src = composite()
  const small = resizeTo(src, Math.min(src.width, 900), Math.round((Math.min(src.width, 900) * src.height) / src.width))
  const angle = await runWorker('skew', ctx2d(small).getImageData(0, 0, small.width, small.height))
  if (!angle) {
    toast(t('没有检测到倾斜', 'No tilt detected'))
    return 0
  }
  rotateBy(-angle, 'crop')
  toast(t('已校正 ', 'Straightened by ') + -angle + '°')
  return -angle
}

/* ---------------- 图层 ---------------- */

export function addLayer(kind = 'raster', props) {
  const l = newLayer(kind, Object.assign(kind === 'raster' ? { canvas: canvas(W(), H()), name: t('图层 ', 'Layer ') + (layers().length + 1) } : {}, props || {}))
  const idx = layers().indexOf(activeLayer()) + 1
  addFrameLayer(l, idx > 0 ? idx : undefined)
  commit(t('新建图层', 'New layer'))
  return l
}
export function addImageLayer(c, name, x, y) {
  const l = newLayer('raster', { canvas: c, name: name || t('图片', 'Image'), x: x == null ? Math.round((W() - c.width) / 2) : x, y: y == null ? Math.round((H() - c.height) / 2) : y })
  addFrameLayer(l)
  commit(t('添加图片图层', 'Add image layer'))
  return l
}
export function duplicateLayer(l = activeLayer()) {
  const n = Object.assign({}, l, { id: 'l' + Math.random().toString(36).slice(2), name: l.name + t(' 副本', ' copy'), objects: l.objects ? l.objects.map((o) => Object.assign({}, o, { id: 'o' + Math.random().toString(36).slice(2) })) : undefined, adjust: l.adjust ? structuredClone(l.adjust) : undefined })
  if (l.adjust && l.adjust.lut) n.adjust.lut = l.adjust.lut
  addFrameLayer(n, layers().indexOf(l) + 1)
  commit(t('复制图层', 'Duplicate layer'))
}
export function deleteLayer(l = activeLayer()) {
  const ls = layers()
  if (ls.length <= 1) return toast(t('至少要保留一个图层', 'At least one layer is required'))
  const i = ls.indexOf(l)
  ls.splice(i, 1)
  F().active = ls[Math.max(0, i - 1)].id
  emit('layers')
  commit(t('删除图层', 'Delete layer'))
}
export function moveLayer(l, dir) {
  const ls = layers()
  const i = ls.indexOf(l)
  const j = clamp(i + dir, 0, ls.length - 1)
  if (i === j) return
  ls.splice(i, 1)
  ls.splice(j, 0, l)
  emit('layers')
  commit(t('移动图层', 'Move layer'))
}
export function reorderLayer(l, toIndex) {
  const ls = layers()
  const i = ls.indexOf(l)
  if (i < 0 || i === toIndex) return
  ls.splice(i, 1)
  ls.splice(clamp(toIndex, 0, ls.length), 0, l)
  emit('layers')
  commit(t('移动图层', 'Move layer'))
}
/** 图层像素（含蒙版、不透明度、混合）画成独立的位图 */
function bakeLayer(l) {
  const f = F()
  const src = layerPixels(l, f)
  const c = canvas(f.w, f.h)
  const x = ctx2d(c)
  x.drawImage(src, l.kind === 'raster' ? l.x || 0 : 0, l.kind === 'raster' ? l.y || 0 : 0)
  if (l.mask && l.maskOn) {
    x.globalCompositeOperation = 'destination-in'
    x.drawImage(maskAlpha(l.mask), 0, 0)
  }
  return c
}
export function mergeDown(l = activeLayer()) {
  const ls = layers()
  const i = ls.indexOf(l)
  if (i <= 0) return toast(t('下面没有图层', 'No layer below'))
  const below = ls[i - 1]
  if (below.kind === 'adjust') return toast(t('不能向下合并到调整图层', 'Cannot merge into an adjustment layer'))
  const c = canvas(W(), H())
  const x = ctx2d(c)
  x.globalAlpha = below.opacity
  x.drawImage(bakeLayer(below), 0, 0)
  x.globalAlpha = 1
  if (l.kind === 'adjust') {
    const before = x.getImageData(0, 0, c.width, c.height)
    const after = new ImageData(new Uint8ClampedArray(before.data), c.width, c.height)
    applyAdjust(after, l.adjust)
    mixMask(before, after, l.mask && l.maskOn ? l.mask : null, l.opacity)
    x.putImageData(after, 0, 0)
  } else if (l.visible) {
    x.globalAlpha = l.opacity
    x.globalCompositeOperation = l.blend || 'source-over'
    x.drawImage(bakeLayer(l), 0, 0)
  }
  const n = newLayer('raster', { name: below.name, canvas: c, visible: below.visible, blend: below.blend })
  ls.splice(i - 1, 2, n)
  F().active = n.id
  emit('layers')
  commit(t('向下合并', 'Merge down'))
}
export function flatten() {
  const c = composite({ noCache: true })
  const f = F()
  const n = newLayer('raster', { name: t('背景', 'Background'), canvas: cloneCanvas(c) })
  f.layers = [n]
  f.active = n.id
  emit('layers')
  commit(t('合并所有图层', 'Flatten'))
}
/** 把矢量 / 调整图层变成位图 */
export function rasterize(l = activeLayer()) {
  if (l.kind === 'raster') return
  const ls = layers()
  const i = ls.indexOf(l)
  let c
  if (l.kind === 'vector') c = layerPixels(l)
  else {
    // 调整图层：把效果应用到下面的合成上，得到一个完整的位图
    c = cloneCanvas(composite({ upTo: i + 1, noCache: true }))
  }
  const n = newLayer('raster', { name: l.name, canvas: c, opacity: l.kind === 'vector' ? l.opacity : 1, blend: l.kind === 'vector' ? l.blend : 'source-over', visible: l.visible, mask: l.kind === 'vector' ? l.mask : null })
  if (l.kind === 'adjust') {
    // 下面的图层都被包含进来了，隐藏它们
    for (let k = 0; k < i; k++) ls[k].visible = false
  }
  ls.splice(i, 1, n)
  F().active = n.id
  emit('layers')
  commit(t('栅格化图层', 'Rasterize layer'))
}

export function addMask(l = activeLayer(), fromSelection = true) {
  const c = canvas(W(), H())
  const x = ctx2d(c)
  x.fillStyle = '#fff'
  x.fillRect(0, 0, c.width, c.height)
  if (fromSelection && D.sel) {
    x.fillStyle = '#000'
    x.fillRect(0, 0, c.width, c.height)
    x.drawImage(D.sel.mask, 0, 0)
  }
  l.mask = c
  l.maskOn = true
  emit('layers')
  commit(t('添加蒙版', 'Add mask'))
}
export function setMask(l, maskCanvas, label) {
  l.mask = maskCanvas
  l.maskOn = true
  emit('layers')
  commit(label || t('蒙版', 'Mask'))
}
export function deleteMask(l = activeLayer()) {
  if (!l.mask) return
  l.mask = null
  emit('layers')
  commit(t('删除蒙版', 'Delete mask'))
}
export function invertMask(l = activeLayer()) {
  if (!l.mask) return
  const c = cloneCanvas(l.mask)
  const x = ctx2d(c)
  x.globalCompositeOperation = 'difference'
  x.fillStyle = '#fff'
  x.fillRect(0, 0, c.width, c.height)
  l.mask = c
  emit('layers')
  commit(t('反转蒙版', 'Invert mask'))
}
export function applyMask(l = activeLayer()) {
  if (!l.mask || l.kind !== 'raster') return
  const c = bakeLayer(l)
  l.canvas = c
  l.x = 0
  l.y = 0
  l.mask = null
  emit('layers')
  commit(t('应用蒙版', 'Apply mask'))
}
export function toggleMask(l = activeLayer()) {
  if (!l.mask) return
  l.maskOn = !l.maskOn
  emit('layers')
  commit(l.maskOn ? t('启用蒙版', 'Enable mask') : t('停用蒙版', 'Disable mask'))
}
export function setLayerProp(l, k, v, label) {
  l[k] = v
  emit('layers')
  commit(label || t('图层属性', 'Layer properties'))
}

/* ---------------- 编辑：剪切 / 复制 / 粘贴 / 填充 / 删除 ---------------- */

/** 当前图层在选区里的像素（无选区时整层） */
export function selectedPixels(fromComposite) {
  const src = fromComposite ? composite() : bakeLayer(activeLayer())
  const b = D.sel ? D.sel.bounds : { x: 0, y: 0, w: W(), h: H() }
  const c = canvas(b.w, b.h)
  const x = ctx2d(c)
  x.drawImage(src, -b.x, -b.y)
  if (D.sel) {
    x.globalCompositeOperation = 'destination-in'
    x.drawImage(maskAlpha(D.sel.mask), -b.x, -b.y)
  }
  return { canvas: c, x: b.x, y: b.y }
}
export function clearSelection(fill) {
  const l = ensureRaster()
  const c = editableRaster(l)
  const x = ctx2d(c)
  if (fill) {
    x.save()
    if (D.sel) {
      const tmp = canvas(c.width, c.height)
      const tx = ctx2d(tmp)
      tx.fillStyle = fill
      tx.fillRect(0, 0, tmp.width, tmp.height)
      tx.globalCompositeOperation = 'destination-in'
      tx.drawImage(maskAlpha(D.sel.mask), 0, 0)
      x.drawImage(tmp, 0, 0)
    } else {
      x.fillStyle = fill
      x.fillRect(0, 0, c.width, c.height)
    }
    x.restore()
  } else {
    if (D.sel) {
      x.globalCompositeOperation = 'destination-out'
      x.drawImage(maskAlpha(D.sel.mask), 0, 0)
    } else x.clearRect(0, 0, c.width, c.height)
  }
  putRaster(l, c)
  commit(fill ? t('填充', 'Fill') : t('删除', 'Delete'))
}
/** 选区描边 */
export function strokeSelection(color, width) {
  if (!D.sel) return
  const l = ensureRaster()
  const c = editableRaster(l)
  const x = ctx2d(c)
  x.strokeStyle = color
  x.lineWidth = width
  x.stroke(D.sel.outline)
  putRaster(l, c)
  commit(t('描边', 'Stroke'))
}

/* ---------------- 打码 ---------------- */

/** 区域打码。mode: mosaic | blur | solid */
export async function redact(rects, mode = 'mosaic', strength = 12, color = '#000000') {
  const l = ensureRaster()
  const c = editableRaster(l)
  const x = ctx2d(c)
  for (const r0 of rects) {
    const r = { x: Math.max(0, Math.floor(r0.x)), y: Math.max(0, Math.floor(r0.y)), w: Math.ceil(r0.w), h: Math.ceil(r0.h) }
    r.w = Math.min(c.width - r.x, r.w)
    r.h = Math.min(c.height - r.y, r.h)
    if (r.w <= 0 || r.h <= 0) continue
    const ellipse = r0.ellipse
    const region = x.getImageData(r.x, r.y, r.w, r.h)
    const orig = ellipse ? new ImageData(new Uint8ClampedArray(region.data), r.w, r.h) : null
    if (mode === 'solid') {
      for (let i = 0; i < region.data.length; i += 4) {
        const col = parseInt(color.slice(1), 16)
        region.data[i] = (col >> 16) & 255
        region.data[i + 1] = (col >> 8) & 255
        region.data[i + 2] = col & 255
        region.data[i + 3] = 255
      }
    } else if (mode === 'blur') {
      // 加一圈边距再模糊，边缘不发白
      const pad = Math.round(strength * 2)
      const ex = Math.max(0, r.x - pad)
      const ey = Math.max(0, r.y - pad)
      const ew = Math.min(c.width, r.x + r.w + pad) - ex
      const eh = Math.min(c.height, r.y + r.h + pad) - ey
      const big = await runWorker('blur', x.getImageData(ex, ey, ew, eh), { sigma: Math.max(2, strength) })
      const tmp = canvas(ew, eh)
      ctx2d(tmp).putImageData(big, 0, 0)
      const cut = ctx2d(tmp).getImageData(r.x - ex, r.y - ey, r.w, r.h)
      region.data.set(cut.data)
    } else {
      pixelate(region, Math.max(3, strength))
    }
    if (ellipse) {
      // 只保留椭圆里面
      for (let yy = 0; yy < r.h; yy++)
        for (let xx = 0; xx < r.w; xx++) {
          const dx = (xx + 0.5 - r.w / 2) / (r.w / 2)
          const dy = (yy + 0.5 - r.h / 2) / (r.h / 2)
          if (dx * dx + dy * dy > 1) {
            const i = (yy * r.w + xx) * 4
            region.data[i] = orig.data[i]
            region.data[i + 1] = orig.data[i + 1]
            region.data[i + 2] = orig.data[i + 2]
            region.data[i + 3] = orig.data[i + 3]
          }
        }
    }
    x.putImageData(region, r.x, r.y)
  }
  putRaster(l, c)
  commit(mode === 'blur' ? t('模糊打码', 'Blur redaction') : mode === 'solid' ? t('遮挡', 'Black bar') : t('马赛克', 'Mosaic'))
}

/* ---------------- 水印 ---------------- */

/**
 * opts: { text, image(canvas), size（字号或图片宽度占比 %）, color, opacity, position: tl|tc|tr|ml|c|mr|bl|bc|br|tile, margin, angle, font, bold, outline }
 * asLayer：true 时加成新图层（可以再调整），否则画在当前图层
 */
export function watermark(opts, asLayer = true) {
  const f = F()
  const c = canvas(f.w, f.h)
  drawWatermark(ctx2d(c), f.w, f.h, opts)
  if (asLayer) {
    const l = newLayer('raster', { name: t('水印', 'Watermark'), canvas: c, opacity: 1 })
    addFrameLayer(l)
    commit(t('添加水印', 'Add watermark'))
  } else {
    const l = ensureRaster()
    const ec = editableRaster(l)
    ctx2d(ec).drawImage(c, 0, 0)
    putRaster(l, ec)
    commit(t('添加水印', 'Add watermark'))
  }
}
export function drawWatermark(x, w, h, o) {
  const margin = o.margin == null ? Math.round(Math.min(w, h) * 0.03) : o.margin
  x.save()
  x.globalAlpha = o.opacity == null ? 0.5 : o.opacity
  let mw
  let mh
  let draw
  if (o.image) {
    const iw = Math.max(1, (w * (o.size || 20)) / 100)
    const ih = (iw * o.image.height) / o.image.width
    mw = iw
    mh = ih
    draw = (px, py) => x.drawImage(o.image, px, py, iw, ih)
  } else {
    const size = o.size || Math.max(12, Math.round(Math.min(w, h) * 0.04))
    x.font = `${o.italic ? 'italic ' : ''}${o.bold ? '700 ' : '400 '}${size}px ${FONTS[o.font] || FONTS.sans}`
    x.textBaseline = 'top'
    const lines = String(o.text || '').split('\n')
    mw = Math.max(...lines.map((l) => x.measureText(l).width))
    mh = lines.length * size * 1.2
    draw = (px, py) => {
      lines.forEach((line, i) => {
        if (o.outline) {
          x.strokeStyle = o.outline
          x.lineWidth = Math.max(1, size / 12)
          x.strokeText(line, px, py + i * size * 1.2)
        }
        x.fillStyle = o.color || '#ffffff'
        x.fillText(line, px, py + i * size * 1.2)
      })
    }
  }
  const angle = ((o.angle || 0) * Math.PI) / 180
  if (o.position === 'tile') {
    const gapX = mw * 0.8 + margin * 2
    const gapY = mh * 2.5 + margin * 2
    x.translate(w / 2, h / 2)
    x.rotate(angle || -Math.PI / 6)
    const diag = Math.hypot(w, h)
    for (let yy = -diag; yy < diag; yy += mh + gapY)
      for (let xx = -diag + ((Math.round(yy / (mh + gapY)) & 1) * (mw + gapX)) / 2; xx < diag; xx += mw + gapX) draw(xx, yy)
  } else {
    const pos = o.position || 'br'
    const px = pos[1] === 'l' || pos === 'ml' ? margin : pos[1] === 'r' || pos === 'mr' ? w - mw - margin : (w - mw) / 2
    const py = pos[0] === 't' ? margin : pos[0] === 'b' ? h - mh - margin : (h - mh) / 2
    const fx = pos === 'c' ? (w - mw) / 2 : px
    if (angle) {
      x.translate(fx + mw / 2, py + mh / 2)
      x.rotate(angle)
      draw(-mw / 2, -mh / 2)
    } else draw(fx, py)
  }
  x.restore()
}

/* ---------------- 其他 ---------------- */

export function fillColor(c, color) {
  const x = ctx2d(c)
  x.fillStyle = color
  x.fillRect(0, 0, c.width, c.height)
  return c
}

/** 从图片坐标取色（合成画面） */
export function pickColor(px, py, size = 1) {
  const c = composite()
  const x = Math.floor(px)
  const y = Math.floor(py)
  if (x < 0 || y < 0 || x >= c.width || y >= c.height) return null
  const r = Math.floor(size / 2)
  const x0 = Math.max(0, x - r)
  const y0 = Math.max(0, y - r)
  const w = Math.min(c.width, x + r + 1) - x0
  const h = Math.min(c.height, y + r + 1) - y0
  const d = ctx2d(c).getImageData(x0, y0, w, h).data
  let R = 0
  let G = 0
  let B = 0
  let A = 0
  const n = w * h
  for (let i = 0; i < d.length; i += 4) {
    R += d[i]
    G += d[i + 1]
    B += d[i + 2]
    A += d[i + 3]
  }
  return { r: Math.round(R / n), g: Math.round(G / n), b: Math.round(B / n), a: Math.round(A / n), x, y }
}
