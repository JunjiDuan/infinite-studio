/**
 * 右侧面板：调整、图层、信息、历史、AI、开发
 */
import { t, $, h, I, clear, canvas, ctx2d, emit, on, toast, load, store, clamp, bytes, colorStrings, copyText, menu, promptDlg, scaled } from './core.js'
import { D, F, activeLayer, layers, setActive, commit, touch, composite, historyList, goto, newLayer, addFrameLayer, BLENDS, layerPixels, mixMask } from './doc.js'
import { V, invalidate } from './view.js'
import { HSL_BANDS, PRESETS, isDefault, curveLut, histogram, parseCube, applyAdjust } from './filters.js'
import * as ops from './ops.js'
import * as ai from './ai.js'
import { summary } from './meta.js'
import { setTool } from './tools.js'
import { selectionFromAlpha } from './selection.js'

export const P = { tab: load('tab', 'adjust') }

const TABS = [
  ['adjust', I.sliders, ['调整', 'Adjust']],
  ['layers', I.layers, ['图层', 'Layers']],
  ['info', I.info, ['信息', 'Info']],
  ['history', I.history, ['历史', 'History']],
  ['ai', I.sparkle, ['AI', 'AI']],
  ['dev', I.code, ['开发', 'Dev']]
]

export function buildTabs() {
  const tabs = clear($('sideTabs'))
  for (const [id, icon, label] of TABS)
    tabs.appendChild(
      h('button', {
        class: 'side-tab',
        'data-tab': id,
        title: t(label[0], label[1]),
        html: icon + `<span>${t(label[0], label[1])}</span>`,
        onclick: () => showTab(id)
      })
    )
  showTab(P.tab)
}

export function initPanels() {
  buildTabs()
  on('layers', () => P.tab === 'layers' && renderLayers())
  on('doc', (what) => {
    if (P.tab === 'layers') scheduleLayers()
    if (P.tab === 'info') scheduleInfo()
    if (P.tab === 'adjust' && what !== 'adjust-live') syncAdjustLayer()
  })
  on('history', () => P.tab === 'history' && renderHistory())
  on('meta', () => (P.tab === 'info' ? renderInfo() : null))
  on('loaded', () => showTab(P.tab))
}

export function showTab(id) {
  P.tab = id
  store('tab', id)
  document.querySelectorAll('.side-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === id))
  if (id !== 'adjust') endPreview()
  const body = clear($('sideBody'))
  body.scrollTop = 0
  if (!D.frames.length) return
  if (id === 'adjust') renderAdjust(body)
  else if (id === 'layers') renderLayers()
  else if (id === 'info') renderInfo()
  else if (id === 'history') renderHistory()
  else if (id === 'ai') renderAi(body)
  else if (id === 'dev') renderDev(body)
}

let layersTimer = 0
function scheduleLayers() {
  clearTimeout(layersTimer)
  layersTimer = setTimeout(renderLayers, 200)
}
let infoTimer = 0
function scheduleInfo() {
  clearTimeout(infoTimer)
  infoTimer = setTimeout(renderInfo, 400)
}

function section(title, open, body, extra) {
  const key = 'sec.' + title
  const isOpen = load(key, open)
  const el = h('div', { class: 'sec' + (isOpen ? ' open' : '') })
  const head = h('div', { class: 'sec-head', onclick: () => {
    el.classList.toggle('open')
    store(key, el.classList.contains('open'))
  } }, h('span', { class: 'sec-caret', html: I.next }), h('span', { class: 'sec-title', text: title }), extra || null)
  el.appendChild(head)
  const b = h('div', { class: 'sec-body' })
  ;[].concat(body).forEach((n) => n && b.appendChild(n))
  el.appendChild(b)
  return el
}

/* ================================================================ 调整 */

const A = { p: {}, layer: null, previewTimer: 0, busy: false, again: false, previewCanvas: null, hold: false, rows: null, buttons: null }

function adjustTarget() {
  const l = activeLayer()
  return l && l.kind === 'adjust' ? l : null
}

function sliderRow(label, key, min, max, step, get, set, opts = {}) {
  const val = h('input', { type: 'number', class: 'num', min, max, step, value: get() })
  const r = h('input', { type: 'range', min, max, step, value: get() })
  if (opts.gradient) r.style.setProperty('--track', opts.gradient)
  const row = h('div', { class: 'slider' + (opts.gradient ? ' grad' : '') }, h('span', { class: 'slider-label', text: label, title: t('双击恢复默认', 'Double-click to reset') }), r, val)
  const upd = (v, final) => {
    v = clamp(Number(v), min, max)
    r.value = v
    val.value = v
    set(v, final)
  }
  r.addEventListener('input', () => upd(r.value, false))
  r.addEventListener('change', () => upd(r.value, true))
  val.addEventListener('change', () => upd(val.value, true))
  row.querySelector('.slider-label').addEventListener('dblclick', () => upd(opts.def ?? 0, true))
  r.addEventListener('dblclick', () => upd(opts.def ?? 0, true))
  row.sync = () => {
    r.value = get()
    val.value = get()
  }
  return row
}

function renderAdjust(body) {
  const target = adjustTarget()
  // 调整图层：直接改它的参数；普通图层：沿用尚未应用的参数（刚从调整图层切回来则清空）
  if (target) A.p = target.adjust
  else if (A.layer) A.p = {}
  A.layer = target
  const p = A.p
  const rows = []
  const changed = (final) => {
    if (target) {
      touch('adjust-live')
      if (final) commit(t('修改调整图层', 'Edit adjustment layer'))
    } else schedulePreview()
    refreshButtons()
  }
  const slide = (label, key, min = -100, max = 100, opts) => {
    const r = sliderRow(label, key, min, max, 1, () => p[key] || 0, (v, final) => {
      p[key] = v
      changed(final)
    }, opts)
    rows.push(r)
    return r
  }
  const head = h('div', { class: 'panel-head' }, h('span', { class: 'panel-title', text: target ? t('调整图层：', 'Adjustment layer: ') + target.name : t('调整当前图层', 'Adjust the current layer') }))
  body.appendChild(head)
  if (!target) body.appendChild(h('p', { class: 'hint', text: t('拖动滑块实时预览；“应用”改动当前图层（有选区时只改选区），“调整图层”可以随时再改。', 'Drag sliders to preview. Apply changes the current layer (only the selection, if any); an adjustment layer stays editable.') }))

  body.appendChild(
    section(t('基础', 'Basic'), true, [
      slide(t('曝光', 'Exposure'), 'exposure'),
      slide(t('亮度', 'Brightness'), 'brightness'),
      slide(t('对比度', 'Contrast'), 'contrast'),
      slide(t('高光', 'Highlights'), 'highlights'),
      slide(t('阴影', 'Shadows'), 'shadows'),
      slide(t('白色', 'Whites'), 'whites'),
      slide(t('黑色', 'Blacks'), 'blacks')
    ])
  )
  body.appendChild(
    section(t('颜色', 'Color'), true, [
      slide(t('色温', 'Temperature'), 'temperature', -100, 100, { gradient: 'linear-gradient(90deg,#4a8cff,#ddd,#ffb43a)' }),
      slide(t('色调', 'Tint'), 'tint', -100, 100, { gradient: 'linear-gradient(90deg,#3fbf5f,#ddd,#d34fd3)' }),
      slide(t('自然饱和度', 'Vibrance'), 'vibrance'),
      slide(t('饱和度', 'Saturation'), 'saturation', -100, 100, { gradient: 'linear-gradient(90deg,#888,#f24,#fd3,#3c6,#39f,#c3f)' }),
      slide(t('色相', 'Hue'), 'hue', -180, 180, { gradient: 'linear-gradient(90deg,#0ff,#00f,#f0f,#f00,#ff0,#0f0,#0ff)' })
    ])
  )
  body.appendChild(section(t('细节', 'Detail'), false, [slide(t('锐化', 'Sharpen'), 'sharpen', 0, 100), slide(t('清晰度', 'Clarity'), 'clarity'), slide(t('降噪', 'Noise reduction'), 'denoise', 0, 100), slide(t('模糊', 'Blur'), 'blur', 0, 50)]))
  body.appendChild(section(t('效果', 'Effects'), false, [slide(t('晕影', 'Vignette'), 'vignette'), slide(t('颗粒', 'Grain'), 'grain', 0, 100), slide(t('褪色', 'Fade'), 'fade', 0, 100)]))
  body.appendChild(section(t('曲线', 'Curves'), false, curveEditor(p, changed)))
  body.appendChild(section(t('色阶', 'Levels'), false, levelsEditor(p, changed)))
  body.appendChild(section(t('HSL 分色调整', 'HSL'), false, hslEditor(p, changed)))
  body.appendChild(section(t('色彩平衡', 'Color balance'), false, balanceEditor(p, changed)))
  body.appendChild(section('LUT', false, lutEditor(p, changed)))
  if (!target) {
    body.appendChild(section(t('预设滤镜', 'Presets'), true, presetGrid(p)))
    body.appendChild(section(t('一键处理', 'One-click'), true, quickButtons()))
  }

  // 底部按钮
  const foot = h('div', { class: 'panel-foot' })
  if (!target) {
    const apply = h('button', { class: 'btn primary', text: t('应用', 'Apply'), onclick: applyNow })
    const asLayer = h('button', { class: 'btn', text: t('调整图层', 'Adjustment layer'), title: t('把这些调整做成一个可以随时修改的图层', 'Keep these adjustments as an editable layer'), onclick: asAdjustLayer })
    const reset = h('button', { class: 'btn', text: t('重置', 'Reset'), onclick: () => resetAdjust(body) })
    const cmp = h('button', { class: 'btn icon', html: I.compare, title: t('按住看原图', 'Hold to see the original') })
    cmp.addEventListener('pointerdown', () => {
      A.hold = true
      V.preview = null
      invalidate()
    })
    const release = () => {
      if (!A.hold) return
      A.hold = false
      V.preview = A.previewCanvas || null
      invalidate()
    }
    cmp.addEventListener('pointerup', release)
    cmp.addEventListener('pointerleave', release)
    foot.append(reset, cmp, h('span', { class: 'grow' }), asLayer, apply)
    A.buttons = [apply, asLayer, reset]
  } else {
    foot.append(h('button', { class: 'btn', text: t('重置', 'Reset'), onclick: () => {
      for (const k of Object.keys(target.adjust)) delete target.adjust[k]
      commit(t('重置调整图层', 'Reset adjustment layer'))
      showTab('adjust')
    } }), h('span', { class: 'grow' }), h('button', { class: 'btn', text: t('合并到图像', 'Rasterize'), onclick: () => ops.rasterize(target) }))
  }
  body.appendChild(foot)
  A.rows = rows
  refreshButtons()
}

function refreshButtons() {
  if (!A.buttons) return
  const def = isDefault(A.p)
  A.buttons.forEach((b) => (b.disabled = def))
}

function resetAdjust(body) {
  A.p = {}
  endPreview()
  clear(body)
  renderAdjust(body)
}

function syncAdjustLayer() {
  // 选中的图层变了（调整图层 ↔ 普通图层）时重画面板
  const target = adjustTarget()
  if (target !== A.layer) showTab('adjust')
}

/* ---- 实时预览（worker 里算缩小的画面） ---- */

function schedulePreview() {
  clearTimeout(A.previewTimer)
  A.previewTimer = setTimeout(runPreview, 30)
}
async function runPreview() {
  if (isDefault(A.p)) {
    endPreview()
    return
  }
  if (A.busy) {
    A.again = true
    return
  }
  A.busy = true
  try {
    // 预览：当前图层调整后的合成（只算视口需要的分辨率）
    // 预览按视口分辨率算：对合成画面调色，有选区时只在选区内生效
    const maxSide = Math.min(1600, Math.max(600, Math.round(Math.max(V.w, V.h) * (V.dpr || 1))))
    const src = scaled(composite(), maxSide)
    const img = ctx2d(src).getImageData(0, 0, src.width, src.height)
    const out = await ops.runWorker('adjust', img, { params: A.p })
    if (A.again || isDefault(A.p)) return // 参数又变了，结果作废（finally 里重算）
    if (D.sel) mixMask(img, out, scaled(D.sel.mask, maxSide), 1)
    const c = canvas(out.width, out.height)
    ctx2d(c).putImageData(out, 0, 0)
    A.previewCanvas = c
    if (!A.hold) V.preview = c
    invalidate()
  } catch (e) {
    console.error(e)
  } finally {
    A.busy = false
    if (A.again) {
      A.again = false
      runPreview()
    }
  }
}
export function endPreview() {
  A.previewCanvas = null
  if (V.preview) {
    V.preview = null
    invalidate()
  }
}

async function applyNow() {
  const p = A.p
  if (isDefault(p)) return
  const l = activeLayer()
  if (!l || l.kind !== 'raster') {
    toast(t('请先选中一个位图图层，或者用“调整图层”', 'Select a raster layer, or use an adjustment layer'))
    return
  }
  await ops.applyAdjustments(t('调整', 'Adjust'), p)
  A.p = {}
  endPreview()
  showTab('adjust')
}
function asAdjustLayer() {
  const p = A.p
  if (isDefault(p)) return
  const l = newLayer('adjust', { name: t('调整', 'Adjustment'), adjust: structuredClone(p), mask: D.sel ? D.sel.mask : null })
  addFrameLayer(l)
  A.p = {}
  endPreview()
  commit(t('新建调整图层', 'New adjustment layer'))
  showTab('adjust')
}

/* ---- 曲线 ---- */

function curveEditor(p, changed) {
  let ch = 'rgb'
  const size = 220
  const cv = h('canvas', { class: 'curve', width: size * 2, height: size * 2 })
  const sel = h('span', { class: 'seg' }, ['rgb', 'r', 'g', 'b'].map((c) => h('button', { class: 'seg-btn' + (c === 'rgb' ? ' on' : ''), text: c.toUpperCase(), onclick: (e) => {
    ch = c
    ;[...sel.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget))
    draw()
  } })))
  const pts = () => {
    p.curves = p.curves || {}
    if (!p.curves[ch]) p.curves[ch] = [[0, 0], [255, 255]]
    return p.curves[ch]
  }
  let hist = null
  const draw = () => {
    const x = cv.getContext('2d')
    const s = cv.width
    x.clearRect(0, 0, s, s)
    x.fillStyle = 'rgba(128,128,128,.08)'
    x.fillRect(0, 0, s, s)
    if (!hist) {
      const c = scaled(composite(), 400)
      hist = histogram(ctx2d(c).getImageData(0, 0, c.width, c.height))
    }
    const hd = ch === 'rgb' ? hist.l : hist[ch]
    const mx = Math.max(...hd) || 1
    x.fillStyle = ch === 'r' ? 'rgba(255,80,80,.3)' : ch === 'g' ? 'rgba(80,200,80,.3)' : ch === 'b' ? 'rgba(80,130,255,.3)' : 'rgba(160,160,160,.3)'
    for (let i = 0; i < 256; i++) {
      const hh = (Math.sqrt(hd[i] / mx) * s) | 0
      x.fillRect((i / 256) * s, s - hh, s / 256 + 1, hh)
    }
    x.strokeStyle = 'rgba(128,128,128,.35)'
    x.lineWidth = 1
    for (let i = 1; i < 4; i++) {
      x.beginPath()
      x.moveTo((i * s) / 4, 0)
      x.lineTo((i * s) / 4, s)
      x.moveTo(0, (i * s) / 4)
      x.lineTo(s, (i * s) / 4)
      x.stroke()
    }
    x.beginPath()
    x.moveTo(0, s)
    x.lineTo(s, 0)
    x.stroke()
    const lut = curveLut(pts())
    x.strokeStyle = ch === 'r' ? '#ff5555' : ch === 'g' ? '#44cc55' : ch === 'b' ? '#4f8ff7' : getComputedStyle(document.documentElement).getPropertyValue('--st-text')
    x.lineWidth = 3
    x.beginPath()
    for (let i = 0; i < 256; i++) {
      const px = (i / 255) * s
      const py = s - (lut[i] / 255) * s
      i ? x.lineTo(px, py) : x.moveTo(px, py)
    }
    x.stroke()
    for (const [a, b] of pts()) {
      x.beginPath()
      x.arc((a / 255) * s, s - (b / 255) * s, 9, 0, Math.PI * 2)
      x.fillStyle = '#fff'
      x.fill()
      x.strokeStyle = '#333'
      x.lineWidth = 2
      x.stroke()
    }
  }
  let dragI = -1
  const toV = (e) => {
    const r = cv.getBoundingClientRect()
    return [clamp(((e.clientX - r.left) / r.width) * 255, 0, 255), clamp((1 - (e.clientY - r.top) / r.height) * 255, 0, 255)]
  }
  cv.addEventListener('pointerdown', (e) => {
    const [vx, vy] = toV(e)
    const list = pts()
    dragI = list.findIndex(([a, b]) => Math.hypot(a - vx, b - vy) < 12)
    if (dragI < 0) {
      list.push([Math.round(vx), Math.round(vy)])
      list.sort((a, b) => a[0] - b[0])
      dragI = list.findIndex(([a]) => a === Math.round(vx))
    }
    cv.setPointerCapture(e.pointerId)
    draw()
    changed(false)
  })
  cv.addEventListener('pointermove', (e) => {
    if (dragI < 0) return
    const list = pts()
    const [vx, vy] = toV(e)
    const isEnd = dragI === 0 || dragI === list.length - 1
    const lo = dragI > 0 ? list[dragI - 1][0] + 1 : 0
    const hi = dragI < list.length - 1 ? list[dragI + 1][0] - 1 : 255
    list[dragI] = [isEnd && list.length > 2 ? list[dragI][0] : Math.round(clamp(vx, lo, hi)), Math.round(vy)]
    draw()
    changed(false)
  })
  cv.addEventListener('pointerup', () => {
    dragI = -1
    changed(true)
  })
  cv.addEventListener('dblclick', (e) => {
    // 双击删除点（两端保留）
    const [vx, vy] = toV(e)
    const list = pts()
    const i = list.findIndex(([a, b]) => Math.hypot(a - vx, b - vy) < 12)
    if (i > 0 && i < list.length - 1) {
      list.splice(i, 1)
      draw()
      changed(true)
    }
  })
  const reset = h('button', { class: 'link-btn', text: t('重置', 'Reset'), onclick: () => {
    p.curves = p.curves || {}
    p.curves[ch] = [[0, 0], [255, 255]]
    draw()
    changed(true)
  } })
  const presets = h('select', { class: 'inp small', onchange: (e) => {
    const v = e.target.value
    const map = { s: [[0, 0], [64, 48], [192, 210], [255, 255]], lin: [[0, 0], [255, 255]], bright: [[0, 0], [128, 160], [255, 255]], dark: [[0, 0], [128, 100], [255, 255]], fade: [[0, 30], [255, 240]], inv: [[0, 255], [255, 0]] }
    if (map[v]) {
      p.curves = p.curves || {}
      p.curves[ch] = map[v].map((q) => q.slice())
      draw()
      changed(true)
    }
    e.target.value = ''
  } }, h('option', { value: '', text: t('曲线预设…', 'Presets…') }), h('option', { value: 's', text: t('增强对比（S 曲线）', 'S-curve') }), h('option', { value: 'bright', text: t('提亮', 'Brighten') }), h('option', { value: 'dark', text: t('压暗', 'Darken') }), h('option', { value: 'fade', text: t('褪色', 'Fade') }), h('option', { value: 'inv', text: t('反相', 'Invert') }), h('option', { value: 'lin', text: t('直线', 'Linear') }))
  setTimeout(draw)
  return [h('div', { class: 'row' }, sel, h('span', { class: 'grow' }), presets, reset), cv, h('p', { class: 'hint', text: t('点击加点，拖动调整，双击删除', 'Click to add points, drag to adjust, double-click to remove') })]
}

/* ---- 色阶 ---- */

function levelsEditor(p, changed) {
  p.levels = p.levels || { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 }
  const L = p.levels
  const cv = h('canvas', { class: 'hist small', width: 440, height: 120 })
  setTimeout(() => {
    const c = scaled(composite(), 400)
    const hs = histogram(ctx2d(c).getImageData(0, 0, c.width, c.height)).l
    const x = cv.getContext('2d')
    const mx = Math.max(...hs) || 1
    x.fillStyle = 'rgba(160,160,160,.55)'
    for (let i = 0; i < 256; i++) {
      const hh = Math.sqrt(hs[i] / mx) * cv.height
      x.fillRect((i / 256) * cv.width, cv.height - hh, cv.width / 256 + 1, hh)
    }
  })
  const num = (label, key, min, max, step) => sliderRow(label, key, min, max, step, () => L[key], (v, final) => {
    L[key] = v
    changed(final)
  }, { def: key === 'gamma' ? 1 : key.endsWith('White') ? 255 : 0 })
  return [cv, num(t('输入黑场', 'Input black'), 'inBlack', 0, 254, 1), num(t('中间调', 'Gamma'), 'gamma', 0.1, 4, 0.01), num(t('输入白场', 'Input white'), 'inWhite', 1, 255, 1), num(t('输出黑场', 'Output black'), 'outBlack', 0, 255, 1), num(t('输出白场', 'Output white'), 'outWhite', 0, 255, 1)]
}

/* ---- HSL ---- */

function hslEditor(p, changed) {
  p.hsl = p.hsl || {}
  let band = 'red'
  const box = h('div')
  const chips = h('div', { class: 'chips' })
  const render = () => {
    clear(box)
    const b = (p.hsl[band] = p.hsl[band] || { h: 0, s: 0, l: 0 })
    box.append(
      sliderRow(t('色相', 'Hue'), 'h', -100, 100, 1, () => b.h, (v, f) => {
        b.h = v
        changed(f)
      }),
      sliderRow(t('饱和度', 'Saturation'), 's', -100, 100, 1, () => b.s, (v, f) => {
        b.s = v
        changed(f)
      }),
      sliderRow(t('明亮度', 'Luminance'), 'l', -100, 100, 1, () => b.l, (v, f) => {
        b.l = v
        changed(f)
      })
    )
  }
  for (const [id, , label, color] of HSL_BANDS)
    chips.appendChild(
      h('button', { class: 'chip' + (id === band ? ' on' : ''), title: t(label[0], label[1]), style: { '--c': color }, onclick: (e) => {
        band = id
        ;[...chips.children].forEach((c) => c.classList.toggle('on', c === e.currentTarget))
        render()
      } })
    )
  render()
  return [chips, box]
}

/* ---- 色彩平衡 ---- */

function balanceEditor(p, changed) {
  p.balance = p.balance || {}
  let tone = 'mids'
  const box = h('div')
  const seg = h('span', { class: 'seg' }, [
    ['shadows', t('阴影', 'Shadows')],
    ['mids', t('中间调', 'Midtones')],
    ['highlights', t('高光', 'Highlights')]
  ].map(([id, label]) => h('button', { class: 'seg-btn' + (id === tone ? ' on' : ''), text: label, onclick: (e) => {
    tone = id
    ;[...seg.children].forEach((c) => c.classList.toggle('on', c === e.currentTarget))
    render()
  } })))
  const render = () => {
    clear(box)
    const v = (p.balance[tone] = p.balance[tone] || [0, 0, 0])
    box.append(
      sliderRow(t('青 ↔ 红', 'Cyan ↔ Red'), 'r', -100, 100, 1, () => v[0], (x, f) => {
        v[0] = x
        changed(f)
      }, { gradient: 'linear-gradient(90deg,#0ff,#ddd,#f33)' }),
      sliderRow(t('洋红 ↔ 绿', 'Magenta ↔ Green'), 'g', -100, 100, 1, () => v[1], (x, f) => {
        v[1] = x
        changed(f)
      }, { gradient: 'linear-gradient(90deg,#f0f,#ddd,#3c3)' }),
      sliderRow(t('黄 ↔ 蓝', 'Yellow ↔ Blue'), 'b', -100, 100, 1, () => v[2], (x, f) => {
        v[2] = x
        changed(f)
      }, { gradient: 'linear-gradient(90deg,#fd0,#ddd,#36f)' })
    )
  }
  render()
  return [h('div', { class: 'row' }, seg), box]
}

/* ---- LUT ---- */

function lutEditor(p, changed) {
  const name = h('span', { class: 'muted', text: p.lut ? p.lutName || 'LUT' : t('未加载', 'None') })
  const amount = sliderRow(t('强度', 'Amount'), 'lutAmount', 0, 100, 1, () => Math.round((p.lutAmount == null ? 1 : p.lutAmount) * 100), (v, f) => {
    p.lutAmount = v / 100
    changed(f)
  }, { def: 100 })
  const load = h('button', { class: 'btn small', text: t('导入 .cube…', 'Import .cube…'), onclick: async () => {
    const files = await studio.dialog.open({ extensions: ['cube'], encoding: 'utf8', title: t('选择 3D LUT', 'Choose a 3D LUT') })
    if (!files || !files.length) return
    try {
      p.lut = parseCube(files[0].data)
      p.lutName = files[0].name
      name.textContent = files[0].name
      changed(true)
    } catch (e) {
      toast(e.message)
    }
  } })
  const rm = h('button', { class: 'link-btn', text: t('移除', 'Remove'), onclick: () => {
    delete p.lut
    delete p.lutName
    name.textContent = t('未加载', 'None')
    changed(true)
  } })
  return [h('div', { class: 'row' }, load, name, h('span', { class: 'grow' }), rm), amount]
}

/* ---- 预设 ---- */

function presetGrid(p) {
  const grid = h('div', { class: 'presets' })
  const src = scaled(composite(), 120)
  for (const pr of PRESETS) {
    const c = canvas(src.width, src.height)
    const x = ctx2d(c)
    x.drawImage(src, 0, 0)
    const d = x.getImageData(0, 0, c.width, c.height)
    applyAdjust(d, JSON.parse(JSON.stringify(pr.p)))
    x.putImageData(d, 0, 0)
    c.className = 'preset-thumb'
    grid.appendChild(
      h('button', { class: 'preset', title: t(pr.name[0], pr.name[1]), onclick: () => {
        for (const k of Object.keys(A.p)) delete A.p[k]
        Object.assign(A.p, JSON.parse(JSON.stringify(pr.p)))
        A.rows && A.rows.forEach((r) => r.sync && r.sync())
        schedulePreview()
        refreshButtons()
        // 重新渲染面板，让曲线等也显示出来
        const body = $('sideBody')
        const top = body.scrollTop
        clear(body)
        renderAdjust(body)
        body.scrollTop = top
      } }, c, h('span', { text: t(pr.name[0], pr.name[1]) }))
    )
  }
  return grid
}

function quickButtons() {
  const b = (label, fn, title) => h('button', { class: 'btn small', text: label, title: title || '', onclick: fn })
  const rasterOnly = (fn) => () => {
    const l = activeLayer()
    if (!l || l.kind !== 'raster') return toast(t('请先选中一个位图图层', 'Select a raster layer first'))
    fn()
  }
  return h(
    'div',
    { class: 'btn-grid' },
    b(t('自动增强', 'Auto enhance'), rasterOnly(async () => {
      const c = scaled(composite(), 800)
      const params = await ops.runWorker('auto', ctx2d(c).getImageData(0, 0, c.width, c.height))
      Object.assign(A.p, params)
      showTab('adjust')
      schedulePreview()
    }), t('自动调整色阶、白平衡和饱和度（可以再微调）', 'Auto levels, white balance and saturation (fine-tune afterwards)')),
    b(t('黑白', 'Grayscale'), rasterOnly(() => ops.applyAdjustments(t('黑白', 'Grayscale'), { mono: true }))),
    b(t('反相', 'Invert'), rasterOnly(() => ops.applyAdjustments(t('反相', 'Invert'), { invert: true }))),
    b(t('怀旧', 'Sepia'), rasterOnly(() => ops.applyAdjustments(t('怀旧', 'Sepia'), { sepia: 1 }))),
    b(t('阈值…', 'Threshold…'), rasterOnly(async () => {
      const v = await promptDlg(t('阈值（0–255）', 'Threshold (0–255)'), '128')
      if (v != null && v !== '') ops.applyAdjustments(t('阈值', 'Threshold'), { threshold: clamp(Number(v) || 128, 0, 255) })
    })),
    b(t('色调分离…', 'Posterize…'), rasterOnly(async () => {
      const v = await promptDlg(t('色阶数（2–32）', 'Levels (2–32)'), '4')
      if (v != null && v !== '') ops.applyAdjustments(t('色调分离', 'Posterize'), { posterize: clamp(Number(v) || 4, 2, 32) })
    })),
    b(t('自动纠偏', 'Auto straighten'), () => ops.autoStraighten(), t('检测画面倾斜角度并旋转校正', 'Detect the tilt and rotate to fix it')),
    b(t('去除背景', 'Remove background'), () => showTab('ai'))
  )
}

/* ================================================================ 图层 */

function layerThumb(l) {
  const c = canvas(44, 34)
  const x = ctx2d(c)
  if (l.kind === 'adjust') {
    x.fillStyle = '#777'
    x.fillRect(0, 0, 44, 34)
    x.fillStyle = '#fff'
    x.beginPath()
    x.arc(22, 17, 10, 0, Math.PI * 2)
    x.fill()
    x.fillStyle = '#222'
    x.beginPath()
    x.arc(22, 17, 10, -Math.PI / 2, Math.PI / 2)
    x.fill()
    return c
  }
  const f = F()
  const s = Math.min(44 / f.w, 34 / f.h)
  const w = f.w * s
  const hh = f.h * s
  // 棋盘格
  for (let yy = 0; yy < 34; yy += 5)
    for (let xx = 0; xx < 44; xx += 5) {
      x.fillStyle = ((xx + yy) / 5) % 2 ? '#bbb' : '#eee'
      x.fillRect(xx, yy, 5, 5)
    }
  const src = layerPixels(l)
  if (src) {
    if (l.kind === 'raster') x.drawImage(src, (44 - w) / 2 + (l.x || 0) * s, (34 - hh) / 2 + (l.y || 0) * s, src.width * s, src.height * s)
    else x.drawImage(src, (44 - w) / 2, (34 - hh) / 2, w, hh)
  }
  return c
}
function maskThumb(m) {
  const c = canvas(34, 34)
  const x = ctx2d(c)
  x.drawImage(m, 0, 0, 34, 34)
  return c
}

const KIND_LABEL = { raster: ['', ''], vector: ['标注', 'Annot.'], adjust: ['调整', 'Adjust'] }

function renderLayers() {
  if (P.tab !== 'layers' || !D.frames.length) return
  const body = $('sideBody')
  const top = body.scrollTop
  clear(body)
  const l = activeLayer()
  if (!l) return
  // 当前图层属性
  const blend = h('select', { class: 'inp', title: t('混合模式', 'Blend mode'), onchange: (e) => ops.setLayerProp(l, 'blend', e.target.value, t('混合模式', 'Blend mode')) }, BLENDS.map(([v, label]) => h('option', { value: v, text: t(label[0], label[1]), selected: v === l.blend })))
  const op = sliderRow(t('不透明度', 'Opacity'), 'opacity', 0, 100, 1, () => Math.round(l.opacity * 100), (v, final) => {
    l.opacity = v / 100
    if (final) commit(t('不透明度', 'Opacity'))
    else touch('opacity')
  }, { def: 100 })
  body.appendChild(h('div', { class: 'layer-props' }, blend, op))

  const list = h('div', { class: 'layer-list' })
  const ls = layers()
  for (let i = ls.length - 1; i >= 0; i--) {
    const L = ls[i]
    const row = h('div', { class: 'layer' + (L === l ? ' on' : '') + (L.visible ? '' : ' hidden-layer'), draggable: 'true' })
    row.append(
      h('button', { class: 'icon-btn', html: L.visible ? I.eye : I.eyeoff, title: t('显示 / 隐藏', 'Show / hide'), onclick: (e) => {
        e.stopPropagation()
        ops.setLayerProp(L, 'visible', !L.visible, L.visible ? t('隐藏图层', 'Hide layer') : t('显示图层', 'Show layer'))
      } }),
      layerThumb(L)
    )
    if (L.mask) {
      const mt = maskThumb(L.mask)
      mt.className = 'mask-thumb' + (L.maskOn ? '' : ' off')
      mt.title = t('蒙版（点击启用 / 停用，右键更多）', 'Mask (click to toggle, right-click for more)')
      mt.addEventListener('click', (e) => {
        e.stopPropagation()
        ops.toggleMask(L)
      })
      mt.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        setActive(L.id)
        menu({ x: e.clientX, y: e.clientY }, maskMenu(L))
      })
      row.appendChild(mt)
    }
    const name = h('span', { class: 'layer-name', text: L.name, title: L.name })
    name.addEventListener('dblclick', async (e) => {
      e.stopPropagation()
      const v = await promptDlg(t('重命名图层', 'Rename layer'), L.name)
      if (v) ops.setLayerProp(L, 'name', v, t('重命名图层', 'Rename layer'))
    })
    row.appendChild(name)
    const k = KIND_LABEL[L.kind]
    if (k[0]) row.appendChild(h('span', { class: 'badge', text: t(k[0], k[1]) }))
    if (L.blend !== 'source-over') row.appendChild(h('span', { class: 'badge', text: t((BLENDS.find((b) => b[0] === L.blend) || [0, ['', '']])[1][0], (BLENDS.find((b) => b[0] === L.blend) || [0, ['', '']])[1][1]) }))
    if (L.opacity < 1) row.appendChild(h('span', { class: 'badge', text: Math.round(L.opacity * 100) + '%' }))
    row.appendChild(
      h('button', { class: 'icon-btn' + (L.locked ? ' on' : ' dim'), html: I.lock, title: t('锁定', 'Lock'), onclick: (e) => {
        e.stopPropagation()
        ops.setLayerProp(L, 'locked', !L.locked, L.locked ? t('解锁图层', 'Unlock layer') : t('锁定图层', 'Lock layer'))
      } })
    )
    row.addEventListener('click', () => {
      setActive(L.id)
      renderLayers()
      if (P.tab === 'adjust') showTab('adjust')
    })
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      setActive(L.id)
      renderLayers()
      menu({ x: e.clientX, y: e.clientY }, layerMenu(L))
    })
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/layer', L.id)
      row.classList.add('dragging')
    })
    row.addEventListener('dragend', () => row.classList.remove('dragging'))
    row.addEventListener('dragover', (e) => {
      if (![...e.dataTransfer.types].includes('text/layer')) return
      e.preventDefault()
      const r = row.getBoundingClientRect()
      row.classList.toggle('drop-above', e.clientY < r.top + r.height / 2)
      row.classList.toggle('drop-below', e.clientY >= r.top + r.height / 2)
    })
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'))
    row.addEventListener('drop', (e) => {
      e.preventDefault()
      const id = e.dataTransfer.getData('text/layer')
      const src = ls.find((q) => q.id === id)
      const r = row.getBoundingClientRect()
      const above = e.clientY < r.top + r.height / 2
      row.classList.remove('drop-above', 'drop-below')
      if (!src || src === L) return
      // 列表是倒序显示的：“上面”= 更高的索引
      const target = ls.indexOf(L) + (above ? 1 : 0)
      const from = ls.indexOf(src)
      ops.reorderLayer(src, from < target ? target - 1 : target)
    })
    list.appendChild(row)
  }
  body.appendChild(list)
  const foot = h(
    'div',
    { class: 'panel-foot icons' },
    h('button', { class: 'icon-btn', html: I.plus, title: t('新建图层', 'New layer'), onclick: () => ops.addLayer('raster') }),
    h('button', { class: 'icon-btn', html: I.sliders, title: t('新建调整图层', 'New adjustment layer'), onclick: () => {
      showTab('adjust')
      toast(t('调好以后点“调整图层”', 'Set the adjustments, then click “Adjustment layer”'))
    } }),
    h('button', { class: 'icon-btn', html: I.text, title: t('新建标注图层', 'New annotation layer'), onclick: () => ops.addLayer('vector') }),
    h('button', { class: 'icon-btn', html: I.mask, title: t('添加蒙版（有选区时按选区）', 'Add mask (from selection, if any)'), onclick: () => ops.addMask(activeLayer(), true) }),
    h('button', { class: 'icon-btn', html: I.dup, title: t('复制图层', 'Duplicate'), onclick: () => ops.duplicateLayer() }),
    h('button', { class: 'icon-btn', html: I.merge, title: t('向下合并', 'Merge down'), onclick: () => ops.mergeDown() }),
    h('span', { class: 'grow' }),
    h('button', { class: 'icon-btn', html: I.more, title: t('更多', 'More'), onclick: (e) => menu(e.currentTarget, layerMenu(activeLayer()), { right: true }) }),
    h('button', { class: 'icon-btn', html: I.trash, title: t('删除图层', 'Delete layer'), onclick: () => ops.deleteLayer() })
  )
  body.appendChild(foot)
  body.scrollTop = top
}

function maskMenu(L) {
  return [
    { label: L.maskOn ? t('停用蒙版', 'Disable mask') : t('启用蒙版', 'Enable mask'), run: () => ops.toggleMask(L) },
    { label: t('反转蒙版', 'Invert mask'), run: () => ops.invertMask(L) },
    { label: t('应用蒙版', 'Apply mask'), run: () => ops.applyMask(L), disabled: L.kind !== 'raster' },
    { label: t('蒙版转选区', 'Mask to selection'), run: async () => {
      const { setSelection } = await import('./selection.js')
      setSelection(L.mask, 'new', t('蒙版转选区', 'Mask to selection'))
    } },
    '-',
    { label: t('删除蒙版', 'Delete mask'), run: () => ops.deleteMask(L) }
  ]
}
export function layerMenu(L) {
  return [
    { label: t('新建图层', 'New layer'), run: () => ops.addLayer('raster') },
    { label: t('新建标注图层', 'New annotation layer'), run: () => ops.addLayer('vector') },
    { label: t('复制图层', 'Duplicate layer'), key: 'Ctrl+J', run: () => ops.duplicateLayer(L) },
    { label: t('重命名…', 'Rename…'), run: async () => {
      const v = await promptDlg(t('重命名图层', 'Rename layer'), L.name)
      if (v) ops.setLayerProp(L, 'name', v, t('重命名图层', 'Rename layer'))
    } },
    '-',
    { label: t('上移', 'Move up'), run: () => ops.moveLayer(L, 1) },
    { label: t('下移', 'Move down'), run: () => ops.moveLayer(L, -1) },
    { label: t('向下合并', 'Merge down'), key: 'Ctrl+E', run: () => ops.mergeDown(L) },
    { label: t('合并所有图层', 'Flatten image'), key: 'Ctrl+Shift+E', run: () => ops.flatten() },
    { label: t('栅格化', 'Rasterize'), disabled: L.kind === 'raster', run: () => ops.rasterize(L) },
    '-',
    { label: t('添加蒙版（显示全部）', 'Add mask (reveal all)'), disabled: !!L.mask, run: () => ops.addMask(L, false) },
    { label: t('按选区添加蒙版', 'Add mask from selection'), disabled: !D.sel, run: () => ops.addMask(L, true) },
    L.mask ? { label: t('蒙版', 'Mask'), items: maskMenu(L) } : null,
    { label: t('图层透明度转选区', 'Selection from layer alpha'), disabled: L.kind !== 'raster', run: () => selectionFromAlpha(L) },
    '-',
    { label: L.locked ? t('解锁', 'Unlock') : t('锁定', 'Lock'), run: () => ops.setLayerProp(L, 'locked', !L.locked) },
    { label: t('删除图层', 'Delete layer'), run: () => ops.deleteLayer(L) }
  ]
}

/* ================================================================ 信息 */

let histCh = load('histCh', 'rgb')
export const INFO = { hover: null }

function renderInfo() {
  if (P.tab !== 'info' || !D.frames.length) return
  const body = $('sideBody')
  const top = body.scrollTop
  clear(body)
  const m = D.meta || {}
  const info = m.info || {}
  const f = F()
  const rows = [
    [t('文件', 'File'), m.fileName || '-'],
    [t('格式', 'Format'), (info.format || '-') + (info.compression ? ' · ' + info.compression : '')],
    [t('尺寸', 'Size'), `${f.w} × ${f.h} px  (${((f.w * f.h) / 1e6).toFixed(2)} MP)`],
    [t('文件大小', 'File size'), bytes(m.fileSize)],
    info.depth ? [t('位深', 'Bit depth'), info.depth + ' bit' + (info.depth > 8 ? t('（编辑时按 8 位）', ' (edited as 8-bit)') : '')] : null,
    info.colorSpace ? [t('色彩空间', 'Color space'), info.colorSpace] : null,
    info.iccName ? [t('ICC 配置文件', 'ICC profile'), info.iccName] : null,
    info.density && info.density.x ? ['DPI', Math.round(info.density.x) + (info.density.units && /Centimeter/i.test(info.density.units) ? ' /cm' : '')] : null,
    D.frames.length > 1 ? [D.kind === 'anim' ? t('帧数', 'Frames') : t('页数', 'Pages'), String(D.frames.length)] : null,
    [t('图层', 'Layers'), String(layers().length)],
    info.note ? [t('说明', 'Note'), info.note] : null
  ].filter(Boolean)
  body.appendChild(section(t('文件信息', 'File'), true, h('table', { class: 'kv' }, rows.map(([k, v]) => h('tr', {}, h('th', { text: k }), h('td', { text: v }))))))

  // 直方图
  const cv = h('canvas', { class: 'hist', width: 520, height: 200 })
  const seg = h('span', { class: 'seg' }, ['rgb', 'l', 'r', 'g', 'b'].map((c) => h('button', { class: 'seg-btn' + (c === histCh ? ' on' : ''), text: c === 'l' ? t('亮度', 'Luma') : c.toUpperCase(), onclick: (e) => {
    histCh = c
    store('histCh', c)
    ;[...seg.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget))
    drawHist(cv)
  } })))
  body.appendChild(section(t('直方图', 'Histogram'), true, [h('div', { class: 'row' }, seg), cv]))
  setTimeout(() => drawHist(cv))

  // 颜色
  const colorBox = h('div', { class: 'color-info' })
  body.appendChild(section(t('取色', 'Color'), true, [colorBox, h('p', { class: 'hint', text: t('鼠标移到图片上显示颜色；取色器（I）点击会复制颜色值', 'Hover the image to read colors; the picker (I) copies the value') })]))
  INFO.colorBox = colorBox
  renderColor()

  // 元数据
  const meta = m.exif
  if (meta && Object.keys(meta.groups || {}).length) {
    const sum = summary(meta)
    const parts = []
    if (sum.length) parts.push(h('table', { class: 'kv' }, sum.map(([k, v]) => h('tr', {}, h('th', { text: k }), h('td', { text: v })))))
    if (meta.gps) {
      parts.push(
        h('div', { class: 'row gps' }, h('span', { text: `GPS  ${meta.gps.lat.toFixed(6)}, ${meta.gps.lon.toFixed(6)}` }), h('span', { class: 'grow' }), h('button', { class: 'link-btn', text: t('在地图中查看', 'Show on map'), onclick: () => studio.openExternal(`https://www.openstreetmap.org/?mlat=${meta.gps.lat}&mlon=${meta.gps.lon}#map=15/${meta.gps.lat}/${meta.gps.lon}`) }))
      )
    }
    for (const [g, kv] of Object.entries(meta.groups)) {
      parts.push(h('details', { class: 'meta-group' }, h('summary', { text: g.toUpperCase() + ` (${Object.keys(kv).length})` }), h('table', { class: 'kv small' }, Object.entries(kv).map(([k, v]) => h('tr', {}, h('th', { text: k }), h('td', { text: v, title: v }))))))
    }
    body.appendChild(section(t('元数据（EXIF / IPTC / XMP）', 'Metadata (EXIF / IPTC / XMP)'), true, parts))
  } else body.appendChild(section(t('元数据', 'Metadata'), true, h('p', { class: 'hint', text: m.exifLoading ? t('读取中…', 'Reading…') : t('没有 EXIF 等元数据', 'No EXIF or other metadata') })))
  const metaBtns = h(
    'div',
    { class: 'btn-grid' },
    h('button', { class: 'btn small', text: t('编辑元数据…', 'Edit metadata…'), onclick: () => emit('cmd', 'editMeta') }),
    h('button', { class: 'btn small', text: t('清除隐私信息', 'Remove private info'), title: t('保存时去掉 GPS 位置、相机序列号等', 'Drop GPS location, camera serials etc. when saving'), onclick: () => emit('cmd', 'stripPrivate') }),
    h('button', { class: 'btn small', text: t('清除全部元数据', 'Remove all metadata'), onclick: () => emit('cmd', 'stripAll') })
  )
  body.appendChild(metaBtns)
  if (m.metaMode && m.metaMode !== 'keep') body.appendChild(h('p', { class: 'notice', text: m.metaMode === 'strip' ? t('保存时会清除全部元数据', 'All metadata will be removed when saving') : t('保存时会清除 GPS 和设备信息', 'GPS and device info will be removed when saving') }))
  body.scrollTop = top
}

function drawHist(cv) {
  const src = scaled(composite(), 600)
  const hs = histogram(ctx2d(src).getImageData(0, 0, src.width, src.height))
  const x = cv.getContext('2d')
  x.clearRect(0, 0, cv.width, cv.height)
  const chans = histCh === 'rgb' ? [['r', 'rgba(255,70,70,.55)'], ['g', 'rgba(60,200,80,.55)'], ['b', 'rgba(70,120,255,.55)']] : [[histCh, histCh === 'l' ? 'rgba(170,170,170,.8)' : histCh === 'r' ? 'rgba(255,70,70,.8)' : histCh === 'g' ? 'rgba(60,200,80,.8)' : 'rgba(70,120,255,.8)']]
  let mx = 1
  for (const [c] of chans) for (let i = 1; i < 255; i++) mx = Math.max(mx, hs[c][i])
  x.globalCompositeOperation = histCh === 'rgb' ? 'lighter' : 'source-over'
  for (const [c, col] of chans) {
    x.fillStyle = col
    x.beginPath()
    x.moveTo(0, cv.height)
    for (let i = 0; i < 256; i++) x.lineTo((i / 255) * cv.width, cv.height - Math.sqrt(Math.min(1, hs[c][i] / mx)) * cv.height)
    x.lineTo(cv.width, cv.height)
    x.fill()
  }
}

export function renderColor() {
  const box = INFO.colorBox
  if (!box || !box.isConnected) return
  clear(box)
  const c = INFO.hover
  if (!c) {
    box.appendChild(h('span', { class: 'muted', text: '—' }))
    return
  }
  const s = colorStrings(c.r, c.g, c.b, c.a)
  box.appendChild(h('div', { class: 'swatch-big', style: { background: s.rgb } }))
  const tbl = h('div', { class: 'color-vals' })
  for (const k of ['hex', 'rgb', 'hsl', 'cmyk'])
    tbl.appendChild(h('button', { class: 'color-val', title: t('点击复制', 'Click to copy'), onclick: () => copyText(s[k]) }, h('span', { class: 'muted', text: k.toUpperCase() }), h('span', { text: s[k] })))
  tbl.appendChild(h('div', { class: 'muted small', text: `x ${c.x}, y ${c.y}` }))
  box.appendChild(tbl)
}

/* ================================================================ 历史 */

function renderHistory() {
  if (P.tab !== 'history' || !D.frames.length) return
  const body = clear($('sideBody'))
  const list = h('div', { class: 'hist-list' })
  historyList().forEach((it, i) => {
    list.appendChild(h('button', { class: 'hist-item' + (it.current ? ' on' : ''), text: it.label, onclick: () => goto(i) }))
  })
  body.appendChild(list)
  const cur = list.querySelector('.on')
  if (cur) cur.scrollIntoView({ block: 'nearest' })
}

/* ================================================================ AI */

function card(icon, title, desc, controls) {
  return h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'card-ico', html: icon }), h('span', { class: 'card-title', text: title })), desc ? h('p', { class: 'hint', text: desc }) : null, controls)
}
function modelSelect(ids, key) {
  const cur = load(key, ids[0])
  const sel = h('select', { class: 'inp' }, ids.map((id) => h('option', { value: id, text: ai.modelInfo(id).label, selected: id === cur })))
  sel.addEventListener('change', () => store(key, sel.value))
  return sel
}

function renderAi(body) {
  body.appendChild(h('p', { class: 'hint', text: t('所有 AI 功能都在本机运行，图片不会上传。', 'All AI features run on this computer; images are never uploaded.') }))
  // 抠图
  const bgModel = modelSelect(['u2netp', 'ormbg'], 'ai.bgModel')
  const bgOut = h('select', { class: 'inp' }, [
    ['mask', t('加到图层蒙版（可修改）', 'As a layer mask (editable)')],
    ['layer', t('抠出成新图层', 'Cut out to a new layer')],
    ['replace', t('直接去掉背景', 'Erase the background')],
    ['select', t('只做成选区', 'As a selection')]
  ].map(([v, l]) => h('option', { value: v, text: l, selected: v === load('ai.bgOut', 'mask') })))
  bgOut.addEventListener('change', () => store('ai.bgOut', bgOut.value))
  body.appendChild(
    card(I.cut, t('抠图（去除背景）', 'Remove background'), t('自动识别主体，背景变透明。', 'Detects the subject and makes the background transparent.'), [
      h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('模型', 'Model') }), bgModel),
      h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('结果', 'Result') }), bgOut),
      h('button', { class: 'btn primary block', text: t('开始抠图', 'Remove background'), onclick: () => emit('cmd', 'removeBg', { model: bgModel.value, output: bgOut.value }) })
    ])
  )
  body.appendChild(
    card(I.heal, t('去除杂物', 'Remove objects'), t('用修复画笔涂抹不想要的东西（路人、电线、水印、文字），松开后自动用周围内容填补。也可以先做选区再点下面的按钮。', 'Paint over unwanted things (people, wires, watermarks, text) with the healing brush; it is filled in from the surroundings. Or make a selection and click the button below.'), [
      h('div', { class: 'row' }, h('button', { class: 'btn', text: t('使用修复画笔（J）', 'Healing brush (J)'), onclick: () => setTool('heal') }), h('button', { class: 'btn', text: t('填补选区', 'Fill selection'), onclick: () => emit('cmd', 'inpaintSelection') }))
    ])
  )
  const upModel = modelSelect(['swin2x', 'swin4x'], 'ai.upModel')
  body.appendChild(
    card(I.upscale, t('超分辨率放大', 'AI upscale'), t('用 AI 放大图片并补出细节。大图会比较慢（按块处理，可以取消）。', 'Enlarge with AI-generated detail. Large images take a while (processed in tiles; can be cancelled).'), [
      h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('倍数', 'Scale') }), upModel),
      h('button', { class: 'btn primary block', text: t('放大', 'Upscale'), onclick: () => emit('cmd', 'upscale', { model: upModel.value }) })
    ])
  )
  const lang = h('select', { class: 'inp' }, ai.OCR_LANGS.map(([v, l]) => h('option', { value: v, text: t(l[0], l[1]), selected: v === load('ai.ocrLang', 'chi_sim+eng') })))
  lang.addEventListener('change', () => store('ai.ocrLang', lang.value))
  const ocrOut = h('div', { class: 'ocr-out' })
  body.appendChild(
    card(I.ocr, t('文字识别（OCR）', 'Text recognition (OCR)'), t('识别图片里的文字（有选区时只识别选区）。', 'Recognize text in the image (only the selection, if any).'), [
      h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('语言', 'Language') }), lang),
      h('button', { class: 'btn primary block', text: t('识别文字', 'Recognize text'), onclick: () => emit('cmd', 'ocr', { lang: lang.value, out: ocrOut }) }),
      ocrOut
    ])
  )
  const bcOut = h('div', { class: 'ocr-out' })
  body.appendChild(
    card(I.qr, t('二维码 / 条形码', 'QR codes / barcodes'), t('识别图片里的二维码、条形码（QR、DataMatrix、PDF417、EAN、Code 128 等），或者生成新的。', 'Read QR codes and barcodes (QR, DataMatrix, PDF417, EAN, Code 128…) or make new ones.'), [
      h('div', { class: 'row' }, h('button', { class: 'btn', text: t('识别', 'Read'), onclick: () => emit('cmd', 'readBarcodes', { out: bcOut }) }), h('button', { class: 'btn', text: t('生成…', 'Generate…'), onclick: () => emit('cmd', 'makeBarcode') })),
      bcOut
    ])
  )
  const faceMode = h('select', { class: 'inp' }, [
    ['mosaic', t('马赛克', 'Mosaic')],
    ['blur', t('模糊', 'Blur')],
    ['solid', t('色块', 'Solid')],
    ['box', t('只框出来', 'Just outline')]
  ].map(([v, l]) => h('option', { value: v, text: l })))
  body.appendChild(
    card(I.face, t('人脸打码', 'Blur faces'), t('自动找到所有人脸并打码（保护隐私）。', 'Find all faces and redact them (privacy).'), [
      h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('方式', 'Style') }), faceMode),
      h('button', { class: 'btn primary block', text: t('检测并打码', 'Detect and redact'), onclick: () => emit('cmd', 'faces', { mode: faceMode.value }) })
    ])
  )
  body.appendChild(
    card(I.straight, t('自动纠偏 / 自动增强', 'Auto straighten / enhance'), null, [
      h('div', { class: 'row' }, h('button', { class: 'btn', text: t('自动纠偏', 'Auto straighten'), onclick: () => ops.autoStraighten() }), h('button', { class: 'btn', text: t('自动增强', 'Auto enhance'), onclick: () => {
        showTab('adjust')
        document.querySelector('.btn-grid .btn')?.click()
      } }))
    ])
  )
  // 模型管理
  const mgr = h('div', { class: 'models' })
  const refresh = async () => {
    clear(mgr)
    for (const id of Object.keys(ai.MODELS)) {
      const info = ai.modelInfo(id)
      const ready = await ai.isModelReady(id)
      const row = h('div', { class: 'model-row' }, h('span', { class: 'model-name', text: info.label }), h('span', { class: 'badge' + (ready ? ' ok' : ''), text: info.builtIn ? t('内置', 'Built in') : ready ? t('已下载', 'Downloaded') : t('未下载', 'Not downloaded') }))
      if (!info.builtIn) {
        row.appendChild(
          h('button', { class: 'link-btn', text: t('导入文件…', 'Import…'), title: t('离线时可以手动导入 .onnx 模型文件', 'Import the .onnx file manually when offline'), onclick: async () => {
            const f = await studio.dialog.open({ extensions: ['onnx'] })
            if (!f || !f.length) return
            await ai.importModel(id, f[0].data)
            toast(t('模型已导入', 'Model imported'))
            refresh()
          } })
        )
        if (ready)
          row.appendChild(
            h('button', { class: 'link-btn', text: t('删除', 'Delete'), onclick: async () => {
              await ai.cacheDelete(id)
              refresh()
            } })
          )
      }
      mgr.appendChild(row)
    }
  }
  refresh()
  body.appendChild(section(t('模型', 'Models'), false, mgr))
}

/* ================================================================ 开发 */

function renderDev(body) {
  const item = (icon, title, desc, cmd) => h('button', { class: 'dev-item', onclick: () => emit('cmd', cmd) }, h('span', { class: 'card-ico', html: icon }), h('span', { class: 'dev-text' }, h('span', { class: 'dev-title', text: title }), h('span', { class: 'dev-desc', text: desc })))
  body.append(
    item(I.image, t('生成图标套件', 'Generate app icons'), t('favicon.ico、Apple / Android / iOS / PWA / Electron 全套图标', 'favicon.ico, Apple / Android / iOS / PWA / Electron icon sets'), 'icons'),
    item(I.grid, t('雪碧图 / 纹理图集', 'Sprite sheet / atlas'), t('多张图合成一张，输出 CSS 和 JSON 坐标', 'Pack images into one, with CSS and JSON coordinates'), 'sprite'),
    item(I.cut, t('切图', 'Slice'), t('按网格或参考线切成多张图', 'Cut into tiles by grid or guides'), 'slice'),
    item(I.resize, t('响应式图片', 'Responsive images'), t('生成 1x / 2x / 3x 或多个宽度，附带 srcset 代码', 'Generate 1x / 2x / 3x or several widths with srcset code'), 'srcset'),
    item(I.canvas, t('九宫格（9-patch）', '9-patch'), t('设置可拉伸区域，预览拉伸效果，导出 .9.png', 'Set stretchable insets, preview, export .9.png'), 'ninepatch'),
    item(I.palette, t('主色 / 调色板', 'Palette'), t('提取主色，导出 CSS 变量 / Tailwind / JSON', 'Extract main colors as CSS variables / Tailwind / JSON'), 'palette'),
    item(I.film, t('占位图', 'Placeholders'), t('BlurHash、LQIP、主色', 'BlurHash, LQIP, dominant color'), 'placeholder'),
    item(I.copy, t('Base64 / Data URL', 'Base64 / Data URL'), t('复制为 Data URL、CSS、HTML、Markdown', 'Copy as data URL, CSS, HTML, Markdown'), 'base64'),
    item(I.eye, t('颜色对比度检查', 'Contrast checker'), t('WCAG AA / AAA', 'WCAG AA / AAA'), 'contrast'),
    item(I.code, t('SVG 优化 / 位图转 SVG', 'Optimize SVG / trace to SVG'), t('SVGO 压缩，或把位图描摹成矢量', 'Compress with SVGO, or trace a bitmap into vectors'), 'svg')
  )
}

export function refreshSide() {
  showTab(P.tab)
}
