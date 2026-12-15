/**
 * 画布视图：缩放、平移、棋盘格背景、像素网格、标尺与参考线、对比模式、叠加层（选区、工具）
 */
import { t, $, canvas, ctx2d, clamp, emit, load, store, on } from './core.js'
import { D, W, H, composite } from './doc.js'

export const V = {
  zoom: 1,
  px: 0, // 视口左上角对应的图片坐标
  py: 0,
  fitMode: true,
  pixelGrid: load('pixelGrid', true),
  rulers: load('rulers', false),
  checker: load('checker', 'checker'), // checker | dark | light | custom
  customBg: load('customBg', '#808080'),
  wheelZoom: load('wheelZoom', true),
  compare: null, // { other: canvas, pos: 0..1, mode: 'split' | 'side', label }
  preview: null, // 临时替代合成结果的画布（调色预览）
  under: [], // [(ctx) => {}] 在图片坐标系里画在图片上方、叠加层下方（笔刷预览等）
  overlays: [], // [(ctx, view) => {}] 屏幕坐标系里的叠加层
  w: 0,
  h: 0,
  dpr: 1,
  el: null,
  cv: null
}

let dirty = true
let pattern = null
let antsOffset = 0

export function invalidate() {
  if (dirty) return
  dirty = true
  requestAnimationFrame(render)
}

export function toDoc(clientX, clientY) {
  const r = V.cv.getBoundingClientRect()
  return { x: V.px + (clientX - r.left) / V.zoom, y: V.py + (clientY - r.top) / V.zoom }
}
export function toScreen(x, y) {
  return { x: (x - V.px) * V.zoom, y: (y - V.py) * V.zoom }
}

/* ---------------- 缩放 ---------------- */

const STEPS = [0.02, 0.03, 0.05, 0.0625, 0.08, 0.1, 0.125, 0.167, 0.2, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 48, 64]

export function fit() {
  if (!D.frames.length || !V.w) return
  const pad = 24
  const z = Math.min((V.w - pad * 2) / W(), (V.h - pad * 2) / H())
  V.zoom = clamp(Math.min(z, 1), 0.01, 64)
  // 小图片不放大到 1 以上（像素图用 1:1），但很小的图标适当放大
  if (W() <= 64 && H() <= 64) V.zoom = Math.max(1, Math.floor(Math.min((V.w - pad * 2) / W(), (V.h - pad * 2) / H(), 16)))
  center()
  V.fitMode = true
  emit('zoom')
  invalidate()
}
export function center() {
  V.px = W() / 2 - V.w / 2 / V.zoom
  V.py = H() / 2 - V.h / 2 / V.zoom
}
export function setZoom(z, ax, ay) {
  z = clamp(z, 0.01, 64)
  if (ax == null) {
    ax = V.w / 2
    ay = V.h / 2
  }
  const dx = V.px + ax / V.zoom
  const dy = V.py + ay / V.zoom
  V.zoom = z
  V.px = dx - ax / z
  V.py = dy - ay / z
  V.fitMode = false
  clampPan()
  emit('zoom')
  invalidate()
}
export function zoomStep(dir, ax, ay) {
  const z = V.zoom
  let next
  if (dir > 0) next = STEPS.find((s) => s > z * 1.001) || 64
  else next = [...STEPS].reverse().find((s) => s < z / 1.001) || 0.01
  setZoom(next, ax, ay)
}
export function oneToOne() {
  setZoom(1)
  center()
  invalidate()
}
function clampPan() {
  // 至少留 40px 图片在视口里
  const m = 40 / V.zoom
  V.px = clamp(V.px, -V.w / V.zoom + m, W() - m)
  V.py = clamp(V.py, -V.h / V.zoom + m, H() - m)
}
export function panBy(dx, dy) {
  V.px -= dx / V.zoom
  V.py -= dy / V.zoom
  V.fitMode = false
  clampPan()
  invalidate()
}

/* ---------------- 绘制 ---------------- */

function checkerPattern(x) {
  if (pattern && pattern._light === document.documentElement.dataset.theme) return pattern
  const s = 8
  const c = canvas(s * 2, s * 2)
  const cx = ctx2d(c)
  const light = document.documentElement.dataset.theme === 'light'
  cx.fillStyle = light ? '#ffffff' : '#3a3a3f'
  cx.fillRect(0, 0, s * 2, s * 2)
  cx.fillStyle = light ? '#e6e6e6' : '#2e2e33'
  cx.fillRect(0, 0, s, s)
  cx.fillRect(s, s, s, s)
  pattern = x.createPattern(c, 'repeat')
  pattern._light = document.documentElement.dataset.theme
  return pattern
}

function bgFill(x) {
  if (V.checker === 'dark') return '#111111'
  if (V.checker === 'light') return '#ffffff'
  if (V.checker === 'custom') return V.customBg
  return checkerPattern(x)
}

function drawImageRect(x, src, sx, sy, sw, sh, dx, dy, dw, dh) {
  x.imageSmoothingEnabled = V.zoom < 2
  x.imageSmoothingQuality = 'high'
  x.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh)
}

function render() {
  dirty = false
  const cv = V.cv
  if (!cv) return
  const x = cv.getContext('2d')
  x.setTransform(V.dpr, 0, 0, V.dpr, 0, 0)
  x.clearRect(0, 0, V.w, V.h)
  if (!D.frames.length) return
  const w = W()
  const hh = H()
  const s = toScreen(0, 0)
  const iw = w * V.zoom
  const ih = hh * V.zoom
  // 背景
  x.save()
  x.beginPath()
  x.rect(Math.round(s.x), Math.round(s.y), Math.round(iw), Math.round(ih))
  x.clip()
  x.fillStyle = bgFill(x)
  if (V.checker === 'checker') x.translate(Math.round(s.x) % 16, Math.round(s.y) % 16)
  x.fillRect(Math.round(s.x) - 16, Math.round(s.y) - 16, Math.round(iw) + 32, Math.round(ih) + 32)
  x.restore()

  const img = V.preview || composite()
  const pw = img.width / w
  const ph = img.height / hh

  if (V.compare && V.compare.other) {
    const o = V.compare.other
    if (V.compare.mode === 'side') {
      // 左右并排：各占一半视口，同样的缩放
      const half = V.w / 2
      x.save()
      x.beginPath()
      x.rect(0, 0, half, V.h)
      x.clip()
      x.fillStyle = bgFill(x)
      const s2 = { x: s.x - half / 2, y: s.y }
      x.fillRect(s2.x, s2.y, iw, ih)
      drawImageRect(x, o, 0, 0, o.width, o.height, s2.x, s2.y, iw, ih)
      x.restore()
      x.save()
      x.beginPath()
      x.rect(half, 0, half, V.h)
      x.clip()
      x.fillStyle = bgFill(x)
      const s3 = { x: s.x + half / 2, y: s.y }
      x.fillRect(s3.x, s3.y, iw, ih)
      drawImageRect(x, img, 0, 0, img.width, img.height, s3.x, s3.y, iw, ih)
      x.restore()
      x.fillStyle = 'rgba(0,0,0,.5)'
      x.fillRect(half - 0.5, 0, 1, V.h)
      label(x, V.compare.label || t('原图', 'Original'), 10, 10)
      label(x, t('当前', 'Current'), half + 10, 10)
    } else {
      const split = V.w * (V.compare.pos ?? 0.5)
      x.save()
      x.beginPath()
      x.rect(0, 0, split, V.h)
      x.clip()
      drawImageRect(x, o, 0, 0, o.width, o.height, s.x, s.y, iw, ih)
      x.restore()
      x.save()
      x.beginPath()
      x.rect(split, 0, V.w - split, V.h)
      x.clip()
      drawImageRect(x, img, 0, 0, img.width, img.height, s.x, s.y, iw, ih)
      x.restore()
      x.fillStyle = '#fff'
      x.fillRect(split - 1, 0, 2, V.h)
      x.beginPath()
      x.arc(split, V.h / 2, 12, 0, Math.PI * 2)
      x.fillStyle = 'rgba(0,0,0,.55)'
      x.fill()
      x.strokeStyle = '#fff'
      x.lineWidth = 2
      x.stroke()
      x.beginPath()
      x.moveTo(split - 4, V.h / 2 - 4)
      x.lineTo(split - 8, V.h / 2)
      x.lineTo(split - 4, V.h / 2 + 4)
      x.moveTo(split + 4, V.h / 2 - 4)
      x.lineTo(split + 8, V.h / 2)
      x.lineTo(split + 4, V.h / 2 + 4)
      x.stroke()
      label(x, V.compare.label || t('原图', 'Original'), 10, 10)
      const lt = V.compare.rightLabel || t('当前', 'Current')
      x.font = '12px ' + getComputedStyle(document.body).fontFamily
      label(x, lt, V.w - x.measureText(lt).width - 26, 10)
    }
  } else {
    // 只画可见部分（大图缩放时省事）
    const vx0 = Math.max(0, V.px)
    const vy0 = Math.max(0, V.py)
    const vx1 = Math.min(w, V.px + V.w / V.zoom)
    const vy1 = Math.min(hh, V.py + V.h / V.zoom)
    if (vx1 > vx0 && vy1 > vy0) {
      const d0 = toScreen(vx0, vy0)
      drawImageRect(x, img, vx0 * pw, vy0 * ph, (vx1 - vx0) * pw, (vy1 - vy0) * ph, d0.x, d0.y, (vx1 - vx0) * V.zoom, (vy1 - vy0) * V.zoom)
    }
  }

  // 图片坐标系下的预览（笔刷、选区蒙版色）
  if (V.under.length) {
    x.save()
    x.translate(s.x, s.y)
    x.scale(V.zoom, V.zoom)
    x.imageSmoothingEnabled = V.zoom < 2
    for (const fn of V.under) fn(x)
    x.restore()
  }

  // 像素网格
  if (V.pixelGrid && V.zoom >= 10) {
    x.save()
    x.strokeStyle = 'rgba(128,128,128,.35)'
    x.lineWidth = 1
    x.beginPath()
    const x0 = Math.max(0, Math.floor(V.px))
    const x1 = Math.min(w, Math.ceil(V.px + V.w / V.zoom))
    const y0 = Math.max(0, Math.floor(V.py))
    const y1 = Math.min(hh, Math.ceil(V.py + V.h / V.zoom))
    for (let i = x0; i <= x1; i++) {
      const sx = Math.round((i - V.px) * V.zoom) + 0.5
      x.moveTo(sx, Math.max(0, s.y))
      x.lineTo(sx, Math.min(V.h, s.y + ih))
    }
    for (let j = y0; j <= y1; j++) {
      const sy = Math.round((j - V.py) * V.zoom) + 0.5
      x.moveTo(Math.max(0, s.x), sy)
      x.lineTo(Math.min(V.w, s.x + iw), sy)
    }
    x.stroke()
    x.restore()
  }

  // 图片边框
  x.strokeStyle = 'rgba(0,0,0,.35)'
  x.lineWidth = 1
  x.strokeRect(Math.round(s.x) - 0.5, Math.round(s.y) - 0.5, Math.round(iw) + 1, Math.round(ih) + 1)

  // 选区蚂蚁线
  if (D.sel && D.sel.outline) {
    x.save()
    x.translate(s.x, s.y)
    x.scale(V.zoom, V.zoom)
    x.lineWidth = 1 / V.zoom
    x.setLineDash([4 / V.zoom, 4 / V.zoom])
    x.strokeStyle = '#000'
    x.lineDashOffset = -antsOffset / V.zoom
    x.stroke(D.sel.outline)
    x.strokeStyle = '#fff'
    x.lineDashOffset = (-antsOffset + 4) / V.zoom
    x.stroke(D.sel.outline)
    x.restore()
  }

  // 参考线
  if (D.guides.length) {
    x.save()
    x.strokeStyle = '#21c6e8'
    x.lineWidth = 1
    for (const g of D.guides) {
      x.beginPath()
      if (g.dir === 'v') {
        const sx = Math.round((g.pos - V.px) * V.zoom) + 0.5
        x.moveTo(sx, 0)
        x.lineTo(sx, V.h)
      } else {
        const sy = Math.round((g.pos - V.py) * V.zoom) + 0.5
        x.moveTo(0, sy)
        x.lineTo(V.w, sy)
      }
      x.stroke()
    }
    x.restore()
  }

  for (const fn of V.overlays) {
    x.save()
    try {
      fn(x, V)
    } catch (e) {
      console.error(e)
    }
    x.restore()
  }
  drawRulers()
}

function label(x, text, lx, ly) {
  x.font = '12px ' + getComputedStyle(document.body).fontFamily
  const w = x.measureText(text).width + 12
  x.fillStyle = 'rgba(0,0,0,.6)'
  x.beginPath()
  x.roundRect ? x.roundRect(lx, ly, w, 20, 4) : x.rect(lx, ly, w, 20)
  x.fill()
  x.fillStyle = '#fff'
  x.textBaseline = 'middle'
  x.fillText(text, lx + 6, ly + 10)
}

/* ---------------- 标尺 ---------------- */

function niceStep(zoom) {
  const target = 70 / zoom
  const p = Math.pow(10, Math.floor(Math.log10(target)))
  for (const m of [1, 2, 5, 10]) if (p * m >= target) return p * m
  return p * 10
}
function drawRulers() {
  const top = $('rulerTop')
  const left = $('rulerLeft')
  top.parentElement.classList.toggle('rulers', V.rulers)
  if (!V.rulers) return
  const style = getComputedStyle(document.documentElement)
  const fg = style.getPropertyValue('--st-muted').trim() || '#999'
  const bg = style.getPropertyValue('--st-panel').trim() || '#222'
  for (const [el, horiz] of [
    [top, true],
    [left, false]
  ]) {
    const r = el.getBoundingClientRect()
    const w = Math.max(1, Math.round(r.width * V.dpr))
    const hh = Math.max(1, Math.round(r.height * V.dpr))
    if (el.width !== w || el.height !== hh) {
      el.width = w
      el.height = hh
    }
    const x = el.getContext('2d')
    x.setTransform(V.dpr, 0, 0, V.dpr, 0, 0)
    x.fillStyle = bg
    x.fillRect(0, 0, r.width, r.height)
    x.strokeStyle = fg
    x.fillStyle = fg
    x.font = '9px ' + getComputedStyle(document.body).fontFamily
    x.lineWidth = 1
    const step = niceStep(V.zoom)
    const len = horiz ? r.width : r.height
    const origin = horiz ? V.px : V.py
    const startV = Math.floor(origin / step) * step
    x.beginPath()
    for (let v = startV; v < origin + len / V.zoom; v += step / 5) {
      const p = Math.round((v - origin) * V.zoom) + 0.5
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6
      const l = major ? 18 : 5
      if (horiz) {
        x.moveTo(p, 18)
        x.lineTo(p, 18 - l)
      } else {
        x.moveTo(18, p)
        x.lineTo(18 - l, p)
      }
      if (major) {
        const txt = String(Math.round(v))
        if (horiz) x.fillText(txt, p + 3, 9)
        else {
          x.save()
          x.translate(9, p + 3)
          x.rotate(-Math.PI / 2)
          x.fillText(txt, -x.measureText(txt).width - 3, 0)
          x.restore()
        }
      }
    }
    x.stroke()
    // 鼠标位置
    if (cursorDoc) {
      x.fillStyle = 'rgba(110,155,255,.9)'
      const p = ((horiz ? cursorDoc.x : cursorDoc.y) - origin) * V.zoom
      if (horiz) x.fillRect(p - 0.5, 0, 1, 18)
      else x.fillRect(0, p - 0.5, 18, 1)
    }
  }
}
let cursorDoc = null
export function setCursorDoc(p) {
  cursorDoc = p
  if (V.rulers) drawRulers()
}

/* ---------------- 参考线拖动（从标尺拖出） ---------------- */

function guideDrag(e, dir, existing) {
  e.preventDefault()
  const g = existing || { dir, pos: 0 }
  if (!existing) D.guides.push(g)
  const move = (ev) => {
    const p = toDoc(ev.clientX, ev.clientY)
    g.pos = Math.round(dir === 'v' ? p.x : p.y)
    invalidate()
  }
  const up = (ev) => {
    removeEventListener('pointermove', move)
    removeEventListener('pointerup', up)
    const r = V.cv.getBoundingClientRect()
    const out = dir === 'v' ? ev.clientX < r.left : ev.clientY < r.top
    if (out || g.pos < 0 || g.pos > (dir === 'v' ? W() : H())) D.guides.splice(D.guides.indexOf(g), 1)
    invalidate()
    emit('guides')
  }
  addEventListener('pointermove', move)
  addEventListener('pointerup', up)
}
/** 光标附近的参考线 */
export function guideAt(clientX, clientY) {
  const p = toDoc(clientX, clientY)
  const tol = 4 / V.zoom
  return D.guides.find((g) => Math.abs((g.dir === 'v' ? p.x : p.y) - g.pos) <= tol) || null
}
export function startGuideDrag(e, g) {
  guideDrag(e, g.dir, g)
}
export function clearGuides() {
  D.guides = []
  invalidate()
}

/* ---------------- 初始化 ---------------- */

export function initView() {
  V.el = $('stage')
  V.cv = $('cv')
  const resize = () => {
    const r = V.el.getBoundingClientRect()
    V.dpr = window.devicePixelRatio || 1
    V.w = r.width
    V.h = r.height
    V.cv.width = Math.max(1, Math.round(r.width * V.dpr))
    V.cv.height = Math.max(1, Math.round(r.height * V.dpr))
    V.cv.style.width = r.width + 'px'
    V.cv.style.height = r.height + 'px'
    if (V.fitMode) fit()
    dirty = false
    invalidate()
  }
  new ResizeObserver(resize).observe(V.el)
  $('rulerTop').addEventListener('pointerdown', (e) => guideDrag(e, 'h'))
  $('rulerLeft').addEventListener('pointerdown', (e) => guideDrag(e, 'v'))
  on('doc', () => invalidate())
  on('size', () => {
    if (V.fitMode) fit()
    else invalidate()
  })
  // 蚂蚁线动画
  setInterval(() => {
    if (D.sel && D.sel.outline && !document.hidden) {
      antsOffset = (antsOffset + 1) % 8
      invalidate()
    }
  }, 120)
  resize()
}

export function setOption(k, v) {
  V[k] = v
  store(k, v)
  if (k === 'checker') pattern = null
  emit('viewopts')
  invalidate()
}

export function zoomLabel() {
  return Math.round(V.zoom * 1000) / 10 + '%'
}
