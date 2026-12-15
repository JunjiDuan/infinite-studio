/**
 * 选区：蒙版画布（灰度，白 = 选中，doc 尺寸）+ 轮廓（蚂蚁线）
 * 组合方式：new | add | sub | int
 */
import { canvas, ctx2d } from './core.js'
import { D, W, H, composite, touch, commit } from './doc.js'
import { blurChannel } from './filters.js'

function blank() {
  const c = canvas(W(), H())
  const x = ctx2d(c)
  x.fillStyle = '#000'
  x.fillRect(0, 0, c.width, c.height)
  return c
}

/** 从一个形状（Path2D）做选区 */
export function shapeMask(path, feather = 0) {
  const c = blank()
  const x = ctx2d(c)
  if (feather > 0) x.filter = `blur(${feather}px)`
  x.fillStyle = '#fff'
  x.fill(path)
  return c
}

export function rectPath(r) {
  const p = new Path2D()
  p.rect(r.x, r.y, r.w, r.h)
  return p
}
export function ellipsePath(r) {
  const p = new Path2D()
  p.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.abs(r.w / 2), Math.abs(r.h / 2), 0, 0, Math.PI * 2)
  return p
}
export function polyPath(pts) {
  const p = new Path2D()
  for (let i = 0; i < pts.length; i += 2) i ? p.lineTo(pts[i], pts[i + 1]) : p.moveTo(pts[i], pts[i + 1])
  p.closePath()
  return p
}

/** 把新的蒙版和已有选区组合 */
function combine(mask, mode) {
  if (!D.sel || mode === 'new' || !mode) return mask
  const out = canvas(W(), H())
  const x = ctx2d(out)
  x.drawImage(D.sel.mask, 0, 0)
  if (mode === 'add') {
    x.globalCompositeOperation = 'lighten'
    x.drawImage(mask, 0, 0)
  } else if (mode === 'sub') {
    // 当前 − 新：当前 × (1 − 新)
    const inv = canvas(W(), H())
    const ix = ctx2d(inv)
    ix.drawImage(mask, 0, 0)
    ix.globalCompositeOperation = 'difference'
    ix.fillStyle = '#fff'
    ix.fillRect(0, 0, inv.width, inv.height)
    x.globalCompositeOperation = 'multiply'
    x.drawImage(inv, 0, 0)
  } else if (mode === 'int') {
    x.globalCompositeOperation = 'multiply'
    x.drawImage(mask, 0, 0)
  }
  return out
}

/** 计算轮廓和边界框；空选区返回 null */
export function finalize(mask) {
  const w = mask.width
  const h = mask.height
  const d = ctx2d(mask).getImageData(0, 0, w, h).data
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4] >= 128
  const path = new Path2D()
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  let count = 0
  for (let y = 0; y < h; y++) {
    let runTop = -1
    let runBot = -1
    for (let x = 0; x <= w; x++) {
      const inn = x < w && inside(x, y)
      if (inn) {
        count++
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
      // 上边
      const top = inn && !inside(x, y - 1)
      if (top && runTop < 0) runTop = x
      if (!top && runTop >= 0) {
        path.moveTo(runTop, y)
        path.lineTo(x, y)
        runTop = -1
      }
      const bot = inn && !inside(x, y + 1)
      if (bot && runBot < 0) runBot = x
      if (!bot && runBot >= 0) {
        path.moveTo(runBot, y + 1)
        path.lineTo(x, y + 1)
        runBot = -1
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let runL = -1
    let runR = -1
    for (let y = 0; y <= h; y++) {
      const inn = y < h && inside(x, y)
      const l = inn && !inside(x - 1, y)
      if (l && runL < 0) runL = y
      if (!l && runL >= 0) {
        path.moveTo(x, runL)
        path.lineTo(x, y)
        runL = -1
      }
      const r = inn && !inside(x + 1, y)
      if (r && runR < 0) runR = y
      if (!r && runR >= 0) {
        path.moveTo(x + 1, runR)
        path.lineTo(x + 1, y)
        runR = -1
      }
    }
  }
  if (!count) return null
  return { mask, outline: path, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, count }
}

export function setSelection(mask, mode, label) {
  const m = combine(mask, mode)
  D.sel = finalize(m)
  commit(label || 'Selection')
}
export function selectAll() {
  const c = blank()
  const x = ctx2d(c)
  x.fillStyle = '#fff'
  x.fillRect(0, 0, c.width, c.height)
  setSelection(c, 'new', 'Select all')
}
export function deselect() {
  if (!D.sel) return
  D.sel = null
  commit('Deselect')
}
export function invertSelection() {
  const c = blank()
  const x = ctx2d(c)
  x.fillStyle = '#fff'
  x.fillRect(0, 0, c.width, c.height)
  if (D.sel) {
    x.globalCompositeOperation = 'difference'
    x.drawImage(D.sel.mask, 0, 0)
  }
  D.sel = finalize(c)
  commit('Invert selection')
}

function maskChannel(mask) {
  const w = mask.width
  const h = mask.height
  const d = ctx2d(mask).getImageData(0, 0, w, h).data
  const ch = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) ch[i] = d[i * 4]
  return ch
}
function channelMask(ch, w, h, fn) {
  const c = canvas(w, h)
  const img = new ImageData(w, h)
  for (let i = 0; i < w * h; i++) {
    const v = fn ? fn(ch[i]) : ch[i]
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = 255
  }
  ctx2d(c).putImageData(img, 0, 0)
  return c
}

export function featherSelection(r) {
  if (!D.sel) return
  const w = W()
  const h = H()
  const ch = blurChannel(maskChannel(D.sel.mask), w, h, r / 2)
  D.sel = finalize(channelMask(ch, w, h))
  commit('Feather')
}
/** 扩展（px > 0）/ 收缩（px < 0） */
export function growSelection(px) {
  if (!D.sel || !px) return
  const w = W()
  const h = H()
  const ch = blurChannel(maskChannel(D.sel.mask), w, h, Math.abs(px) / 1.5)
  const th = px > 0 ? 18 : 237
  D.sel = finalize(channelMask(ch, w, h, (v) => (v > th ? 255 : 0)))
  commit(px > 0 ? 'Expand selection' : 'Contract selection')
}
/** 用当前图层的透明度做选区 */
export function selectionFromAlpha(layer) {
  const c = blank()
  const x = ctx2d(c)
  const src = layer.canvas
  const tmp = canvas(W(), H())
  ctx2d(tmp).drawImage(src, layer.x || 0, layer.y || 0)
  const d = ctx2d(tmp).getImageData(0, 0, W(), H())
  for (let i = 0; i < d.data.length; i += 4) {
    const a = d.data[i + 3]
    d.data[i] = d.data[i + 1] = d.data[i + 2] = a
    d.data[i + 3] = 255
  }
  x.putImageData(d, 0, 0)
  setSelection(c, 'new', 'Selection from alpha')
}

/**
 * 魔棒：从 (x, y) 开始，颜色差 ≤ tol 的像素。contiguous：只选连通的；sampleAll：按合成画面取色
 */
export function wandMask(px, py, tol, contiguous, srcCanvas) {
  const w = W()
  const h = H()
  const src = srcCanvas || composite()
  const d = ctx2d(src).getImageData(0, 0, w, h).data
  px = Math.floor(px)
  py = Math.floor(py)
  if (px < 0 || py < 0 || px >= w || py >= h) return null
  const o = (py * w + px) * 4
  const r0 = d[o]
  const g0 = d[o + 1]
  const b0 = d[o + 2]
  const a0 = d[o + 3]
  const t2 = tol * tol * 4
  const match = (i) => {
    const dr = d[i] - r0
    const dg = d[i + 1] - g0
    const db = d[i + 2] - b0
    const da = d[i + 3] - a0
    return dr * dr + dg * dg + db * db + da * da <= t2
  }
  const out = new Uint8Array(w * h)
  if (contiguous) {
    const stack = [px, py]
    out[py * w + px] = 1
    while (stack.length) {
      const y = stack.pop()
      const x = stack.pop()
      for (const [nx, ny] of [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1]
      ]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const k = ny * w + nx
        if (out[k] || !match(k * 4)) continue
        out[k] = 1
        stack.push(nx, ny)
      }
    }
  } else for (let k = 0; k < w * h; k++) if (match(k * 4)) out[k] = 1
  const c = canvas(w, h)
  const img = new ImageData(w, h)
  for (let k = 0; k < w * h; k++) {
    const v = out[k] ? 255 : 0
    img.data[k * 4] = img.data[k * 4 + 1] = img.data[k * 4 + 2] = v
    img.data[k * 4 + 3] = 255
  }
  ctx2d(c).putImageData(img, 0, 0)
  return c
}

/** 选区蒙版 → Uint8Array（1 = 选中） */
export function selectionBits() {
  if (!D.sel) return null
  const w = W()
  const h = H()
  const d = ctx2d(D.sel.mask).getImageData(0, 0, w, h).data
  const out = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) out[i] = d[i * 4] >= 128 ? 1 : 0
  return out
}

export function refreshOutline() {
  if (D.sel) D.sel = finalize(D.sel.mask)
  touch('selection')
}
