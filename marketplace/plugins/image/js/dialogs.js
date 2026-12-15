/**
 * 对话框：新建、图像大小、画布大小、旋转、滤镜（带实时预览）、水印、元数据、条码生成、另存为 / 导出（带压缩预览）
 */
import { t, h, clear, canvas, ctx2d, modal, form, toast, load, store, clamp, bytes, stem, withBusy, scaled, copyText } from './core.js'
import { D, F, W, H, composite, mixMask } from './doc.js'
import { V, invalidate } from './view.js'
import * as ops from './ops.js'
import { KERNELS } from './filters.js'
import { FONTS } from './objects.js'
import { formatById, outputChoices } from './formats.js'
import { encodeDoc, keepsFrames } from './save.js'
import { decode } from './codec.js'
import * as ai from './ai.js'

/* ================================================================ 新建 */

const NEW_PRESETS = [
  ['1920x1080', '1920 × 1080 (Full HD)'],
  ['1280x720', '1280 × 720 (HD)'],
  ['3840x2160', '3840 × 2160 (4K)'],
  ['1080x1080', t('1080 × 1080（方图）', '1080 × 1080 (square)')],
  ['1080x1920', t('1080 × 1920（竖屏）', '1080 × 1920 (portrait)')],
  ['1200x630', t('1200 × 630（分享卡片 / OG）', '1200 × 630 (social / OG)')],
  ['1024x1024', t('1024 × 1024（应用图标）', '1024 × 1024 (app icon)')],
  ['512x512', '512 × 512'],
  ['256x256', '256 × 256'],
  ['2480x3508', t('A4 300 DPI', 'A4 300 DPI')],
  ['800x600', '800 × 600'],
  ['custom', t('自定义', 'Custom')]
]

/** → { w, h, bg } 或 null */
export async function newImageDialog(defaults) {
  const last = load('newImage', { preset: '1920x1080', w: 1920, h: 1080, bg: 'white', color: '#ffffff' })
  const v = Object.assign({}, last, defaults || {})
  const f = form(
    [
      { key: 'preset', type: 'select', label: t('预设', 'Preset'), options: NEW_PRESETS },
      { key: 'w', type: 'number', label: t('宽度', 'Width'), min: 1, max: 30000, unit: 'px' },
      { key: 'h', type: 'number', label: t('高度', 'Height'), min: 1, max: 30000, unit: 'px' },
      {
        key: 'bg',
        type: 'radio',
        label: t('背景', 'Background'),
        options: [
          ['white', t('白色', 'White')],
          ['transparent', t('透明', 'Transparent')],
          ['black', t('黑色', 'Black')],
          ['color', t('其他颜色', 'Color')]
        ]
      },
      { key: 'color', type: 'color', label: t('背景颜色', 'Color') }
    ],
    v
  )
  f.show('color', v.bg === 'color')
  f.on((k, vals) => {
    if (k === 'preset' && vals.preset !== 'custom') {
      const [w, hh] = vals.preset.split('x').map(Number)
      f.set('w', w)
      f.set('h', hh)
    }
    if (k === 'w' || k === 'h') f.set('preset', 'custom')
    if (k === 'bg') f.show('color', vals.bg === 'color')
  })
  const r = await modal({
    title: t('新建图片', 'New image'),
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('创建', 'Create'), primary: true, value: () => f.get() }
    ]
  })
  if (!r) return null
  store('newImage', r)
  const bg = r.bg === 'white' ? '#ffffff' : r.bg === 'black' ? '#000000' : r.bg === 'color' ? r.color : null
  return { w: clamp(Math.round(r.w) || 1, 1, 30000), h: clamp(Math.round(r.h) || 1, 1, 30000), bg }
}

/* ================================================================ 图像大小 */

export async function resizeDialog() {
  const w0 = W()
  const h0 = H()
  const last = load('resize', { method: 'lanczos', lock: true, unit: 'px' })
  const f = form(
    [
      { key: 'unit', type: 'radio', label: t('单位', 'Unit'), options: [['px', t('像素', 'Pixels')], ['pct', t('百分比', 'Percent')]] },
      { key: 'w', type: 'number', label: t('宽度', 'Width'), min: 1, step: 1 },
      { key: 'h', type: 'number', label: t('高度', 'Height'), min: 1, step: 1 },
      { key: 'lock', type: 'check', label: t('保持比例', 'Keep proportions') },
      {
        key: 'method',
        type: 'select',
        label: t('算法', 'Resampling'),
        options: [
          ['lanczos', t('Lanczos（最清晰，适合缩小照片）', 'Lanczos (sharpest, best for photos)')],
          ['smooth', t('平滑（快）', 'Smooth (fast)')],
          ['bilinear', t('双线性', 'Bilinear')],
          ['pixel', t('邻近像素（像素画）', 'Nearest neighbor (pixel art)')]
        ]
      },
      { type: 'node', node: h('div', { class: 'hint', id: 'rsInfo' }) },
      { type: 'node', node: h('div', { class: 'row' }, ['25%', '50%', '75%', '200%', '300%', '400%'].map((p) => h('button', { class: 'btn small', text: p, onclick: () => {
        f.set('unit', 'pct')
        const k = parseInt(p, 10)
        f.set('w', k)
        f.set('h', k)
        unitBtns()
        info()
      } }))) },
      { type: 'node', node: h('p', { class: 'hint', text: t('想放大并补出细节，请用 AI 面板的“超分辨率放大”。', 'To enlarge with added detail, use AI upscale in the AI panel.') }) }
    ],
    { unit: last.unit, w: last.unit === 'pct' ? 100 : w0, h: last.unit === 'pct' ? 100 : h0, lock: last.lock, method: last.method }
  )
  const unitBtns = () => {
    const seg = f.el.querySelector('[data-key="unit"] .seg')
    if (seg) [...seg.children].forEach((b, i) => b.classList.toggle('on', (i === 0) === (f.get().unit === 'px')))
  }
  const px = () => {
    const v = f.get()
    if (v.unit === 'pct') return [Math.max(1, Math.round((w0 * (v.w || 0)) / 100)), Math.max(1, Math.round((h0 * (v.h || 0)) / 100))]
    return [Math.max(1, Math.round(v.w || 1)), Math.max(1, Math.round(v.h || 1))]
  }
  const info = () => {
    const [w, hh] = px()
    const el = f.el.querySelector('#rsInfo')
    if (el) el.textContent = `${w0} × ${h0}  →  ${w} × ${hh} px   (${((w * hh) / 1e6).toFixed(2)} MP)`
  }
  f.on((k, v) => {
    if (k === 'unit') {
      if (v.unit === 'pct') {
        f.set('w', Math.round((v.w / w0) * 1000) / 10)
        f.set('h', Math.round((v.h / h0) * 1000) / 10)
      } else {
        f.set('w', Math.round((w0 * v.w) / 100))
        f.set('h', Math.round((h0 * v.h) / 100))
      }
    }
    if (v.lock && (k === 'w' || k === 'h') && v[k]) {
      if (v.unit === 'pct') f.set(k === 'w' ? 'h' : 'w', v[k])
      else if (k === 'w') f.set('h', Math.max(1, Math.round((v.w * h0) / w0)))
      else f.set('w', Math.max(1, Math.round((v.h * w0) / h0)))
    }
    info()
  })
  setTimeout(info)
  const r = await modal({
    title: t('图像大小', 'Image size'),
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('确定', 'OK'), primary: true, value: () => f.get() }
    ]
  })
  if (!r) return
  store('resize', { method: r.method, lock: r.lock, unit: r.unit })
  const [w, hh] = px()
  if (w === w0 && hh === h0) return
  if (w * hh > 400e6) return toast(t('尺寸太大了', 'Too large'))
  await ops.resize(w, hh, r.method)
}

/* ================================================================ 画布大小 */

export async function canvasSizeDialog() {
  const w0 = W()
  const h0 = H()
  let anchor = 4
  const grid = h('div', { class: 'anchor-grid' })
  const drawGrid = () => {
    clear(grid)
    for (let i = 0; i < 9; i++)
      grid.appendChild(
        h('button', { class: 'anchor' + (i === anchor ? ' on' : ''), type: 'button', onclick: () => {
          anchor = i
          drawGrid()
        } })
      )
  }
  drawGrid()
  const f = form(
    [
      { key: 'w', type: 'number', label: t('宽度', 'Width'), min: 1, unit: 'px' },
      { key: 'h', type: 'number', label: t('高度', 'Height'), min: 1, unit: 'px' },
      { key: 'rel', type: 'check', label: t('相对（在原尺寸上增减）', 'Relative (add to the current size)') },
      { type: 'node', node: h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('位置', 'Anchor') }), grid) },
      { key: 'bg', type: 'radio', label: t('新区域', 'New area'), options: [['transparent', t('透明', 'Transparent')], ['white', t('白色', 'White')], ['color', t('颜色', 'Color')]] },
      { key: 'color', type: 'color', label: t('颜色', 'Color') }
    ],
    { w: w0, h: h0, rel: false, bg: 'transparent', color: '#000000' }
  )
  f.show('color', false)
  f.on((k, v) => {
    if (k === 'rel') {
      f.set('w', v.rel ? 0 : w0)
      f.set('h', v.rel ? 0 : h0)
    }
    if (k === 'bg') f.show('color', v.bg === 'color')
  })
  const r = await modal({
    title: t('画布大小', 'Canvas size'),
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('确定', 'OK'), primary: true, value: () => f.get() }
    ]
  })
  if (!r) return
  const w = r.rel ? w0 + (r.w || 0) : r.w
  const hh = r.rel ? h0 + (r.h || 0) : r.h
  if (!(w >= 1 && hh >= 1)) return
  ops.canvasSize(w, hh, anchor, r.bg === 'white' ? '#ffffff' : r.bg === 'color' ? r.color : null)
}

/* ================================================================ 任意角度旋转 */

export async function rotateDialog() {
  const f = form(
    [
      { key: 'deg', type: 'range', label: t('角度', 'Angle'), min: -180, max: 180, step: 0.1, value: 0, unit: '°' },
      { key: 'mode', type: 'radio', label: t('画布', 'Canvas'), options: [['expand', t('扩大以容纳', 'Expand to fit')], ['crop', t('裁掉空白边', 'Crop empty corners')], ['keep', t('保持原尺寸', 'Keep size')]] },
      { key: 'bg', type: 'radio', label: t('空白处', 'Empty area'), options: [['transparent', t('透明', 'Transparent')], ['white', t('白色', 'White')], ['black', t('黑色', 'Black')]] }
    ],
    { deg: 0, mode: 'expand', bg: 'transparent' }
  )
  const src = scaled(composite(), 1200)
  f.on((k, v) => {
    if (k !== 'deg' && k !== 'mode') return
    // 预览：直接旋转显示（不改尺寸）
    const c = canvas(src.width, src.height)
    const x = ctx2d(c)
    x.translate(c.width / 2, c.height / 2)
    x.rotate((v.deg * Math.PI) / 180)
    x.drawImage(src, -src.width / 2, -src.height / 2)
    x.setTransform(1, 0, 0, 1, 0, 0)
    // 网格线帮助对齐
    x.strokeStyle = 'rgba(255,255,255,.5)'
    x.lineWidth = 1
    for (let i = 1; i < 6; i++) {
      x.beginPath()
      x.moveTo((c.width * i) / 6, 0)
      x.lineTo((c.width * i) / 6, c.height)
      x.moveTo(0, (c.height * i) / 6)
      x.lineTo(c.width, (c.height * i) / 6)
      x.stroke()
    }
    V.preview = c
    invalidate()
  })
  const r = await modal({
    title: t('旋转', 'Rotate'),
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('确定', 'OK'), primary: true, value: () => f.get() }
    ]
  })
  V.preview = null
  invalidate()
  if (!r || !r.deg) return
  ops.rotateBy(r.deg, r.mode, r.bg === 'white' ? '#ffffff' : r.bg === 'black' ? '#000000' : null)
}

/* ================================================================ 滤镜（实时预览） */

const FILTERS = {
  blur: {
    title: ['高斯模糊', 'Gaussian blur'],
    fields: [{ key: 'radius', type: 'range', label: t('半径', 'Radius'), min: 0.5, max: 100, step: 0.5, value: 4, unit: 'px' }],
    args: (v, s) => ({ sigma: v.radius * s })
  },
  motion: {
    title: ['动感模糊', 'Motion blur'],
    fields: [
      { key: 'angle', type: 'range', label: t('角度', 'Angle'), min: -180, max: 180, value: 0, unit: '°' },
      { key: 'dist', type: 'range', label: t('距离', 'Distance'), min: 1, max: 300, value: 20, unit: 'px' }
    ],
    args: (v, s) => ({ angle: v.angle, dist: Math.max(1, v.dist * s) })
  },
  radial: {
    title: ['径向模糊', 'Radial blur'],
    fields: [
      { key: 'amount', type: 'range', label: t('数量', 'Amount'), min: 1, max: 100, value: 20 },
      { key: 'cx', type: 'range', label: t('中心 X', 'Center X'), min: 0, max: 100, value: 50, unit: '%' },
      { key: 'cy', type: 'range', label: t('中心 Y', 'Center Y'), min: 0, max: 100, value: 50, unit: '%' }
    ],
    args: (v, s, w, hh) => ({ amount: v.amount, cx: (v.cx / 100) * w, cy: (v.cy / 100) * hh })
  },
  unsharp: {
    title: ['USM 锐化', 'Unsharp mask'],
    fields: [
      { key: 'amount', type: 'range', label: t('数量', 'Amount'), min: 1, max: 300, value: 80, unit: '%' },
      { key: 'radius', type: 'range', label: t('半径', 'Radius'), min: 0.3, max: 30, step: 0.1, value: 1.5, unit: 'px' },
      { key: 'threshold', type: 'range', label: t('阈值', 'Threshold'), min: 0, max: 64, value: 2 }
    ],
    args: (v, s) => ({ amount: v.amount / 100, radius: Math.max(0.3, v.radius * s), threshold: v.threshold })
  },
  denoise: {
    title: ['降噪', 'Reduce noise'],
    fields: [{ key: 'strength', type: 'range', label: t('强度', 'Strength'), min: 1, max: 100, value: 40 }],
    args: (v) => ({ strength: v.strength })
  },
  pixelate: {
    title: ['马赛克', 'Pixelate'],
    fields: [{ key: 'size', type: 'range', label: t('格子大小', 'Cell size'), min: 2, max: 200, value: 12, unit: 'px' }],
    args: (v, s) => ({ size: Math.max(1, Math.round(v.size * s)) })
  }
}

export async function filterDialog(id) {
  const def = FILTERS[id]
  const f = form(def.fields, {})
  // 预览：缩小后的合成图
  const full = composite()
  const src = scaled(full, Math.min(1400, Math.max(600, Math.round(Math.max(V.w, V.h) * (V.dpr || 1)))))
  const s = src.width / full.width
  const srcData = ctx2d(src).getImageData(0, 0, src.width, src.height)
  const mask = D.sel ? scaled(D.sel.mask, Math.max(src.width, src.height)) : null
  let seq = 0
  let running = false
  let again = false
  const preview = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    const my = ++seq
    try {
      const args = def.args(f.get(), s, src.width, src.height)
      const out = await ops.runWorker(id, srcData, args)
      if (my !== seq || again) return
      if (mask) mixMask(srcData, out, mask, 1)
      const c = canvas(out.width, out.height)
      ctx2d(c).putImageData(out, 0, 0)
      V.preview = c
      invalidate()
    } finally {
      running = false
      if (again) {
        again = false
        preview()
      }
    }
  }
  let timer = 0
  f.on(() => {
    clearTimeout(timer)
    timer = setTimeout(preview, 40)
  })
  preview()
  const r = await modal({
    title: t(def.title[0], def.title[1]),
    body: [f.el, h('p', { class: 'hint', text: D.sel ? t('只作用于选区。', 'Applies to the selection only.') : t('作用于当前图层。', 'Applies to the current layer.') })],
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('确定', 'OK'), primary: true, value: () => f.get() }
    ]
  })
  seq++
  V.preview = null
  invalidate()
  if (!r) return
  const lay = F().layers.find((q) => q.id === F().active)
  const args = def.args(r, 1, lay && lay.canvas ? lay.canvas.width : W(), lay && lay.canvas ? lay.canvas.height : H())
  await ops.applyFilter(t(def.title[0], def.title[1]), id, args)
}

export function quickFilter(id) {
  if (id === 'median') return ops.applyFilter(t('去除杂点', 'Despeckle'), 'median', {})
  if (id === 'emboss') return ops.applyFilter(t('浮雕', 'Emboss'), 'convolve', { kernel: KERNELS.emboss[0], divisor: 1, offset: 128 })
  if (id === 'edges') return ops.applyFilter(t('查找边缘', 'Find edges'), 'convolve', { kernel: KERNELS.edges[0], divisor: 1, offset: 0 })
  if (id === 'sharpen') return ops.applyFilter(t('锐化', 'Sharpen'), 'convolve', { kernel: KERNELS.sharpenStrong[0], divisor: 1, offset: 0 })
}

/* ================================================================ 水印 */

export async function watermarkDialog() {
  const last = load('watermark', { kind: 'text', text: '© ' + new Date().getFullYear(), font: 'sans', size: 4, color: '#ffffff', outline: true, bold: true, opacity: 60, position: 'br', angle: 0, margin: 3, imgSize: 20, asLayer: true })
  let image = null
  const pickImg = h('button', { class: 'btn small', text: t('选择图片…', 'Choose image…'), onclick: async () => {
    const files = await studio.dialog.open({ extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'bmp'] })
    if (!files || !files.length) return
    try {
      const r = await decode(files[0].data, files[0].name.split('.').pop())
      image = r.frames[0].canvas
      pickImg.textContent = files[0].name
      draw()
    } catch (e) {
      toast(e.message)
    }
  } })
  const f = form(
    [
      { key: 'kind', type: 'radio', label: t('类型', 'Type'), options: [['text', t('文字', 'Text')], ['image', t('图片 / Logo', 'Image / logo')]] },
      { key: 'text', type: 'textarea', label: t('文字', 'Text'), rows: 2 },
      { key: 'font', type: 'select', label: t('字体', 'Font'), options: Object.keys(FONTS).map((k) => [k, { sans: t('无衬线', 'Sans'), serif: t('衬线', 'Serif'), mono: t('等宽', 'Mono'), hand: t('手写', 'Handwriting') }[k] || k]) },
      { key: 'size', type: 'range', label: t('大小', 'Size'), min: 1, max: 30, step: 0.5, unit: '%' },
      { key: 'color', type: 'color', label: t('颜色', 'Color') },
      { key: 'bold', type: 'check', label: t('粗体', 'Bold') },
      { key: 'outline', type: 'check', label: t('黑色描边（在亮背景上也看得清）', 'Dark outline (readable on light backgrounds)') },
      { type: 'node', node: h('div', { class: 'form-row', 'data-key': 'img' }, h('span', { class: 'form-label', text: t('图片', 'Image') }), pickImg) },
      { key: 'imgSize', type: 'range', label: t('宽度', 'Width'), min: 2, max: 100, unit: '%' },
      {
        key: 'position',
        type: 'select',
        label: t('位置', 'Position'),
        options: [
          ['br', t('右下', 'Bottom right')],
          ['bl', t('左下', 'Bottom left')],
          ['tr', t('右上', 'Top right')],
          ['tl', t('左上', 'Top left')],
          ['c', t('居中', 'Center')],
          ['bc', t('底部居中', 'Bottom center')],
          ['tc', t('顶部居中', 'Top center')],
          ['tile', t('平铺（防盗图）', 'Tiled (anti-theft)')]
        ]
      },
      { key: 'opacity', type: 'range', label: t('不透明度', 'Opacity'), min: 5, max: 100, unit: '%' },
      { key: 'angle', type: 'range', label: t('角度', 'Angle'), min: -90, max: 90, unit: '°' },
      { key: 'margin', type: 'range', label: t('边距', 'Margin'), min: 0, max: 20, step: 0.5, unit: '%' },
      { key: 'asLayer', type: 'check', label: t('作为单独的图层（以后可以移动或删除）', 'As a separate layer (can be moved or removed later)') }
    ],
    last
  )
  const optsOf = (v, w, hh) => {
    const m = Math.min(w, hh)
    const o = { opacity: v.opacity / 100, position: v.position, angle: v.angle, margin: Math.round((m * v.margin) / 100) }
    if (v.kind === 'image' && image) Object.assign(o, { image, size: v.imgSize })
    else Object.assign(o, { text: v.text, font: v.font, size: Math.max(6, Math.round((m * v.size) / 100)), color: v.color, bold: v.bold, outline: v.outline ? 'rgba(0,0,0,.6)' : null })
    return o
  }
  const vis = () => {
    const v = f.get()
    const img = v.kind === 'image'
    for (const k of ['text', 'font', 'size', 'color', 'bold', 'outline']) f.show(k, !img)
    f.show('imgSize', img)
    const row = f.el.querySelector('[data-key="img"]')
    if (row) row.hidden = !img
  }
  const base = scaled(composite(), 1400)
  const draw = () => {
    const c = canvas(base.width, base.height)
    const x = ctx2d(c)
    x.drawImage(base, 0, 0)
    ops.drawWatermark(x, c.width, c.height, optsOf(f.get(), c.width, c.height))
    V.preview = c
    invalidate()
  }
  f.on(() => {
    vis()
    draw()
  })
  vis()
  draw()
  const r = await modal({
    title: t('添加水印', 'Add watermark'),
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('添加', 'Add'), primary: true, value: () => f.get() }
    ]
  })
  V.preview = null
  invalidate()
  if (!r) return
  store('watermark', r)
  if (r.kind === 'image' && !image) return toast(t('没有选择图片', 'No image chosen'))
  ops.watermark(optsOf(r, W(), H()), r.asLayer)
}

/* ================================================================ 选区描边 / 羽化等 */

export async function strokeSelectionDialog(fg) {
  if (!D.sel) return toast(t('请先建立选区', 'Make a selection first'))
  const f = form(
    [
      { key: 'width', type: 'number', label: t('宽度', 'Width'), min: 1, max: 500, unit: 'px' },
      { key: 'color', type: 'color', label: t('颜色', 'Color') }
    ],
    { width: load('strokeW', 4), color: fg || '#000000' }
  )
  const r = await modal({ title: t('描边', 'Stroke'), body: f.el, buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('确定', 'OK'), primary: true, value: () => f.get() }] })
  if (!r) return
  store('strokeW', r.width)
  ops.strokeSelection(r.color, r.width)
}

/* ================================================================ 元数据 */

export async function editMetaDialog() {
  const e = D.meta.metaEdits || {}
  const sum = (D.meta.exif && D.meta.exif.groups) || {}
  const find = (k) => {
    for (const g of Object.values(sum)) if (g[k] != null) return String(g[k])
    return ''
  }
  const f = form(
    [
      { key: 'Artist', type: 'text', label: t('作者', 'Artist'), wide: true },
      { key: 'Copyright', type: 'text', label: t('版权', 'Copyright'), wide: true },
      { key: 'ImageDescription', type: 'textarea', label: t('描述', 'Description'), rows: 2 },
      {
        key: 'mode',
        type: 'radio',
        label: t('保存时', 'On save'),
        options: [
          ['keep', t('保留原有信息', 'Keep')],
          ['privacy', t('去掉 GPS 和设备信息', 'Remove GPS & device info')],
          ['strip', t('全部清除', 'Remove all')]
        ]
      },
      { type: 'node', node: h('p', { class: 'hint', text: t('JPEG 保存时写入 EXIF；其他格式保存时不带 EXIF（相当于已清除）。', 'EXIF is written when saving JPEG; other formats are saved without EXIF (already stripped).') }) }
    ],
    { Artist: e.Artist ?? find('Artist'), Copyright: e.Copyright ?? find('Copyright'), ImageDescription: e.ImageDescription ?? find('ImageDescription'), mode: D.meta.metaMode || 'keep' }
  )
  const r = await modal({ title: t('编辑元数据', 'Edit metadata'), body: f.el, buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('确定', 'OK'), primary: true, value: () => f.get() }] })
  if (!r) return false
  D.meta.metaEdits = { Artist: r.Artist, Copyright: r.Copyright, ImageDescription: r.ImageDescription }
  D.meta.metaMode = r.mode
  return true
}

/* ================================================================ 条码生成 */

export async function barcodeDialog() {
  const last = load('barcode', { text: 'https://', format: 'QRCode', size: 512, ecLevel: 'M', fg: '#000000', bg: '#ffffff', quiet: true, hrt: true })
  const f = form(
    [
      { key: 'text', type: 'textarea', label: t('内容', 'Content'), rows: 3 },
      { key: 'format', type: 'select', label: t('类型', 'Type'), options: ai.BARCODE_FORMATS.map((x) => [x, x]) },
      { key: 'size', type: 'number', label: t('大小', 'Size'), min: 32, max: 4096, unit: 'px' },
      { key: 'ecLevel', type: 'radio', label: t('容错', 'Error correction'), options: [['L', 'L 7%'], ['M', 'M 15%'], ['Q', 'Q 25%'], ['H', 'H 30%']] },
      { key: 'fg', type: 'color', label: t('前景', 'Foreground') },
      { key: 'bg', type: 'color', label: t('背景', 'Background') },
      { key: 'quiet', type: 'check', label: t('留白边', 'Quiet zone') },
      { key: 'hrt', type: 'check', label: t('条形码下方显示文字', 'Show text under linear barcodes') }
    ],
    last
  )
  const box = h('div', { class: 'preview-box' })
  const err = h('p', { class: 'hint bad' })
  let res = null
  const gen = async () => {
    const v = f.get()
    f.show('ecLevel', /QR|Aztec|PDF417/i.test(v.format))
    try {
      res = await ai.makeBarcode(v.text || ' ', v)
      clear(box).appendChild(res.canvas)
      res.canvas.style.imageRendering = 'pixelated'
      err.textContent = ''
    } catch (e) {
      res = null
      clear(box)
      err.textContent = e.message
    }
  }
  let timer = 0
  f.on(() => {
    clearTimeout(timer)
    timer = setTimeout(gen, 150)
  })
  gen()
  const r = await modal({
    title: t('生成二维码 / 条形码', 'Generate QR code / barcode'),
    wide: true,
    body: [h('div', { class: 'export', style: { gridTemplateColumns: '1fr 1fr', height: 'auto' } }, h('div', {}, f.el), h('div', {}, box, err))],
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('复制 SVG', 'Copy SVG'), value: 'svg' },
      { label: t('作为图层插入', 'Insert as layer'), primary: true, value: 'layer' }
    ]
  })
  store('barcode', f.get())
  if (!r || !res) return
  if (r === 'svg') {
    if (res.svg) {
      copyText(res.svg)
    }
    return
  }
  const c = res.canvas
  ops.addImageLayer(c, f.get().format, Math.round((W() - c.width) / 2), Math.round((H() - c.height) / 2))
}

/* ================================================================ 另存为 / 导出 */

const OPT_FIELDS = {
  quality: { key: 'quality', type: 'range', label: t('质量', 'Quality'), min: 1, max: 100 },
  lossless: { key: 'lossless', type: 'check', label: t('无损', 'Lossless') },
  progressive: { key: 'progressive', type: 'check', label: t('渐进式（网页加载时先显示模糊的整图）', 'Progressive') },
  s444: { key: 's444', type: 'check', label: t('不压缩颜色（4:4:4，红字等细节更清楚，文件更大）', 'Full chroma (4:4:4): sharper colored details, larger file') },
  pngColors: { key: 'colors', type: 'select', label: t('颜色数', 'Colors'), options: [[0, t('全彩（无损）', 'Full color (lossless)')], [256, t('256 色（体积小很多）', '256 colors (much smaller)')], [128, '128'], [64, '64'], [32, '32'], [16, '16'], [8, '8'], [4, '4'], [2, '2']] },
  optimize: { key: 'optimize', type: 'range', label: t('无损压缩力度', 'Lossless optimization'), min: 0, max: 6, hint: t('0 = 不优化；越大越慢、越小（OxiPNG）', '0 = off; higher is slower and smaller (OxiPNG)') },
  gifColors: { key: 'colors', type: 'range', label: t('颜色数', 'Colors'), min: 2, max: 256 },
  dither: { key: 'dither', type: 'check', label: t('抖动（渐变更平滑）', 'Dither (smoother gradients)') },
  speed: { key: 'speed', type: 'range', label: t('编码速度', 'Speed'), min: 0, max: 10, hint: t('越小越慢、文件越小', 'Lower is slower and smaller') },
  effort: { key: 'effort', type: 'range', label: t('压缩力度', 'Effort'), min: 1, max: 9 },
  tiffComp: { key: 'compression', type: 'select', label: t('压缩', 'Compression'), options: [['LZW', 'LZW'], ['Zip', 'ZIP (Deflate)'], ['JPEG', 'JPEG'], ['NoCompression', t('不压缩', 'None')]] },
  ddsComp: { key: 'compression', type: 'select', label: t('压缩', 'Compression'), options: [['DXT5', 'BC3 / DXT5'], ['DXT1', 'BC1 / DXT1'], ['NoCompression', t('不压缩 (RGBA)', 'None (RGBA)')]] },
  icoSizes: { key: 'sizes', type: 'node' },
  svgMode: { key: 'svgMode', type: 'radio', label: t('方式', 'Mode'), options: [['embed', t('嵌入位图', 'Embed bitmap')], ['trace', t('描摹成矢量', 'Trace to vectors')]] },
  traceColors: { key: 'traceColors', type: 'range', label: t('颜色数', 'Colors'), min: 2, max: 64 },
  background: { key: 'background', type: 'color', label: t('透明处填充', 'Fill transparency') },
  gray: { key: 'gray', type: 'check', label: t('灰度', 'Grayscale') },
  meta: { key: 'meta', type: 'radio', label: t('元数据', 'Metadata'), options: [['keep', t('保留', 'Keep')], ['privacy', t('去隐私', 'No GPS/device')], ['strip', t('清除', 'Remove')]] },
  density: { key: 'density', type: 'number', label: 'DPI', min: 1, max: 4800 }
}

function fieldsFor(fmt) {
  const id = fmt.id
  const out = []
  if (id === 'jpeg') out.push('quality', 'progressive', 's444', 'gray', 'background', 'meta')
  else if (id === 'png' || id === 'apng') out.push('pngColors', 'optimize')
  else if (id === 'webp') out.push('quality', 'lossless')
  else if (id === 'avif') out.push('quality', 'lossless', 'speed')
  else if (id === 'jxl') out.push('quality', 'lossless', 'effort')
  else if (id === 'jp2') out.push('quality', 'lossless')
  else if (id === 'gif') out.push('gifColors', 'dither')
  else if (id === 'tiff') out.push('tiffComp', 'density')
  else if (id === 'dds') out.push('ddsComp')
  else if (id === 'ico' || id === 'cur' || id === 'icns') out.push('icoSizes')
  else if (id === 'svg' || id === 'svgz') out.push('svgMode', 'traceColors')
  if (!fmt.alpha && id !== 'jpeg' && fmt.write) out.push('background')
  return out
}

const ICON_SIZES = { ico: [16, 20, 24, 32, 40, 48, 64, 96, 128, 256], cur: [16, 24, 32, 48, 64, 128, 256], icns: [16, 32, 64, 128, 256, 512, 1024] }

/**
 * 另存为 / 导出。
 * opts: { title, format（默认格式 id）, name（默认文件名）, onlyCurrent }
 * 返回保存的路径（或 true），取消时 null
 */
export async function exportDialog(opts = {}) {
  const last = load('export', {})
  const defFmt = opts.format || last.format || 'png'
  const st = Object.assign(
    { quality: 85, lossless: false, progressive: true, s444: false, colors: 0, optimize: 2, speed: 6, effort: 7, compression: 'LZW', svgMode: 'embed', traceColors: 16, background: '#ffffff', gray: false, meta: D.meta.metaMode || 'keep', density: 72, scale: 100, allFrames: true },
    last.opts || {},
    { format: defFmt }
  )
  let sizes = null
  const right = h('div', { class: 'export-side' })
  const cv = h('canvas')
  const cmpBox = h('div', { class: 'cmp' }, cv)
  const stats = h('div', { class: 'export-stats' })
  const left = h('div', { class: 'export-preview' }, cmpBox, stats)
  const body = h('div', { class: 'export' }, left, right)

  let f = null
  let split = 0.5
  let orig = null // 预览用的原图（缩放后）
  let enc = null // 编码后解码回来的画面
  let lastBuf = null
  let lastKey = ''
  let seq = 0
  const fmtObj = () => formatById(st.format)

  const build = () => {
    clear(right)
    const fmt = fmtObj()
    const fields = [
      { key: 'format', type: 'select', label: t('格式', 'Format'), options: outputChoices() },
      { key: 'scale', type: 'number', label: t('缩放', 'Scale'), min: 1, max: 800, unit: '%', hint: `${W()} × ${H()} → ${Math.round((W() * st.scale) / 100)} × ${Math.round((H() * st.scale) / 100)} px` }
    ]
    if (D.frames.length > 1 && keepsFrames(fmt)) fields.push({ key: 'allFrames', type: 'check', label: D.kind === 'anim' ? t('所有帧（动画）', 'All frames (animation)') : t('所有页', 'All pages') })
    for (const k of fieldsFor(fmt)) {
      if (k === 'icoSizes') {
        const all = ICON_SIZES[fmt.id] || ICON_SIZES.ico
        if (!sizes) sizes = new Set(all.filter((s) => s <= 256 && [16, 32, 48, 256, 128, 512, 1024].includes(s)))
        const grid = h('div', { class: 'check-grid' })
        for (const s of all) {
          const c = h('input', { type: 'checkbox', checked: sizes.has(s) })
          c.addEventListener('change', () => {
            c.checked ? sizes.add(s) : sizes.delete(s)
            schedule()
          })
          grid.appendChild(h('label', {}, c, h('span', { text: `${s}×${s}` })))
        }
        fields.push({ type: 'node', node: h('div', { class: 'form-row block' }, h('span', { class: 'form-label', text: t('包含的尺寸', 'Sizes') }), grid) })
        if (D.frames.length > 1) fields.push({ type: 'node', node: h('p', { class: 'hint', text: t('文档有多页时按原来的各页写入，忽略上面的尺寸。', 'Multi-page documents are written page by page; sizes above are ignored.') }) })
        continue
      }
      fields.push(OPT_FIELDS[k])
    }
    const mi = fields.indexOf(OPT_FIELDS.meta)
    if (mi >= 0 && !(D.meta.exif && D.meta.exif.hasExif)) fields.splice(mi, 1)
    f = form(fields, st)
    f.on((k, v) => {
      Object.assign(st, v)
      if (k === 'format') {
        const nf = fmtObj()
        if (nf.quality) st.quality = nf.quality
        sizes = null
        build()
      } else if (k === 'scale') build()
      vis()
      schedule()
    })
    vis()
    right.appendChild(f.el)
    if (fmt.id === 'heic') right.appendChild(h('p', { class: 'notice', text: t('HEIC 不能写入', 'HEIC cannot be written') }))
    if (!fmt.layers && hasLayers()) right.appendChild(h('p', { class: 'hint', text: t('图层会合并。要保留图层，请选“图片工程 (.isimg)”或 PSD。', 'Layers will be merged. Choose Image project (.isimg) or PSD to keep them.') }))
    if (fmt.id === 'isimg') right.appendChild(h('p', { class: 'hint', text: t('工程文件保存全部图层、标注、调整图层、蒙版和参考线，只能用本插件打开。', 'Project files keep all layers, annotations, adjustment layers, masks and guides; they open only in this plugin.') }))
  }
  const hasLayers = () => D.frames.some((fr) => fr.layers.length > 1)
  const vis = () => {
    if (!f) return
    const v = f.get()
    if (f.input('quality')) f.show('quality', !v.lossless)
    if (f.input('traceColors')) f.show('traceColors', v.svgMode === 'trace')
  }
  const encOpts = () => {
    const fmt = fmtObj()
    const o = { quality: st.quality, lossless: st.lossless, progressive: st.progressive, subsample: st.s444 ? '444' : undefined, colors: fmt.id === 'gif' ? st.colors || 256 : st.colors, optimize: st.optimize, dither: st.dither, speed: st.speed, effort: st.effort, gray: st.gray, background: st.background, meta: st.meta, allFrames: st.allFrames }
    if (fmt.id === 'tiff' || fmt.id === 'dds') o.compression = st.compression
    if (fmt.id === 'tiff') o.density = st.density
    if (fmt.id === 'svg' || fmt.id === 'svgz') {
      o.svgMode = st.svgMode
      if (st.svgMode === 'trace') o.colors = st.traceColors
    }
    if (sizes && sizes.size) o.sizes = [...sizes].sort((a, b) => a - b)
    if (st.scale && st.scale !== 100) o.scale = st.scale / 100
    return o
  }

  // 预览：编码 → 解码 → 和原图对比
  const draw = () => {
    const r = cmpBox.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.max(1, Math.round(r.width * dpr))
    cv.height = Math.max(1, Math.round(r.height * dpr))
    const x = cv.getContext('2d')
    x.clearRect(0, 0, cv.width, cv.height)
    if (!orig) return
    const s = Math.min(cv.width / orig.width, cv.height / orig.height)
    const dw = orig.width * s
    const dh = orig.height * s
    const ox = (cv.width - dw) / 2
    const oy = (cv.height - dh) / 2
    // 棋盘格
    x.save()
    x.beginPath()
    x.rect(ox, oy, dw, dh)
    x.clip()
    const cell = 8 * dpr
    for (let yy = oy; yy < oy + dh; yy += cell)
      for (let xx = ox; xx < ox + dw; xx += cell) {
        x.fillStyle = (Math.floor((xx - ox) / cell) + Math.floor((yy - oy) / cell)) % 2 ? '#cfcfcf' : '#f4f4f4'
        x.fillRect(xx, yy, cell, cell)
      }
    x.imageSmoothingQuality = 'high'
    x.drawImage(orig, ox, oy, dw, dh)
    if (enc) {
      const sx = ox + dw * split
      x.beginPath()
      x.rect(sx, oy, ox + dw - sx, dh)
      x.clip()
      for (let yy = oy; yy < oy + dh; yy += cell)
        for (let xx = ox; xx < ox + dw; xx += cell) {
          x.fillStyle = (Math.floor((xx - ox) / cell) + Math.floor((yy - oy) / cell)) % 2 ? '#cfcfcf' : '#f4f4f4'
          x.fillRect(xx, yy, cell, cell)
        }
      x.drawImage(enc, ox, oy, dw, dh)
    }
    x.restore()
    if (enc) {
      const sx = ox + dw * split
      x.fillStyle = '#fff'
      x.fillRect(sx - dpr, oy, 2 * dpr, dh)
      x.font = `${11 * dpr}px sans-serif`
      x.fillStyle = 'rgba(0,0,0,.55)'
      const l1 = t('原图', 'Original')
      const l2 = t('输出', 'Output')
      x.fillRect(sx - x.measureText(l1).width - 14 * dpr, oy + 6 * dpr, x.measureText(l1).width + 10 * dpr, 18 * dpr)
      x.fillRect(sx + 4 * dpr, oy + 6 * dpr, x.measureText(l2).width + 10 * dpr, 18 * dpr)
      x.fillStyle = '#fff'
      x.fillText(l1, sx - x.measureText(l1).width - 9 * dpr, oy + 19 * dpr)
      x.fillText(l2, sx + 9 * dpr, oy + 19 * dpr)
    }
  }
  const setSplit = (e) => {
    const r = cmpBox.getBoundingClientRect()
    const s = Math.min(r.width / orig.width, r.height / orig.height)
    const dw = orig.width * s
    const ox = (r.width - dw) / 2
    split = clamp((e.clientX - r.left - ox) / dw, 0, 1)
    draw()
  }
  cmpBox.addEventListener('pointerdown', (e) => {
    if (!orig) return
    cmpBox.setPointerCapture(e.pointerId)
    setSplit(e)
  })
  cmpBox.addEventListener('pointermove', (e) => {
    if (e.buttons && orig) setSplit(e)
  })

  let timer = 0
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(run, 250)
  }
  const keyOf = () => JSON.stringify([st.format, encOpts(), D.version])
  const run = async () => {
    const my = ++seq
    const fmt = fmtObj()
    lastBuf = null
    if (!fmt.write) {
      stats.textContent = t('这种格式不能写入', 'This format cannot be written')
      enc = null
      draw()
      return
    }
    stats.innerHTML = ''
    stats.appendChild(h('span', { text: t('正在压缩…', 'Encoding…') }))
    const t0 = performance.now()
    try {
      const o = encOpts()
      const buf = await encodeDoc(fmt.id, Object.assign({}, o, { allFrames: o.allFrames }))
      if (my !== seq) return
      const ms = performance.now() - t0
      lastBuf = buf
      lastKey = keyOf()
      // 解码回来看效果（工程 / PSD / 图标不需要）
      enc = null
      if (!['isimg', 'psd', 'ico', 'cur', 'icns', 'ktx'].includes(fmt.id)) {
        try {
          const d = await decode(buf, fmt.exts[0])
          if (my !== seq) return
          enc = d.frames[0].canvas
          if (orig && (enc.width !== orig.width || enc.height !== orig.height)) enc = scaledTo(enc, orig.width, orig.height)
        } catch (e) {
          enc = null
        }
      }
      const origSize = D.meta.fileSize || 0
      clear(stats)
      stats.append(
        h('span', {}, t('输出 ', 'Output '), h('b', { text: bytes(buf.byteLength) })),
        origSize ? h('span', { class: buf.byteLength < origSize ? 'good' : 'bad', text: (buf.byteLength < origSize ? '−' : '+') + Math.abs(Math.round((1 - buf.byteLength / origSize) * 100)) + '%' }) : null,
        origSize ? h('span', { class: 'muted', text: t('原文件 ', 'Original ') + bytes(origSize) }) : null,
        h('span', { class: 'grow' }),
        h('span', { class: 'muted', text: Math.round(ms) + ' ms' })
      )
      draw()
    } catch (e) {
      if (my !== seq) return
      clear(stats)
      stats.appendChild(h('span', { class: 'bad', text: e.message || String(e) }))
      enc = null
      draw()
    }
  }
  const scaledTo = (c, w, hh) => {
    const o = canvas(w, hh)
    ctx2d(o).drawImage(c, 0, 0, w, hh)
    return o
  }

  build()
  const name0 = opts.name || stem(D.meta.fileName || 'image')
  const result = await modal({
    title: opts.title || t('另存为 / 导出', 'Save as / Export'),
    xwide: true,
    body,
    onOpen: () => {
      orig = scaled(composite(), 1600)
      new ResizeObserver(draw).observe(cmpBox)
      run()
    },
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('保存…', 'Save…'), primary: true, value: 'save' }
    ]
  })
  seq++
  store('export', { format: st.format, opts: Object.assign({}, st, { format: undefined }) })
  if (!result) return null
  const fmt = fmtObj()
  if (!fmt.write) return null
  let buf = lastBuf && lastKey === keyOf() ? lastBuf : null
  if (!buf) buf = await withBusy(t('正在保存…', 'Saving…'), () => encodeDoc(fmt.id, encOpts()))
  if (!buf) return null
  const fileName = name0 + '.' + fmt.exts[0]
  const path = await studio.dialog.save(fileName, new Blob([buf]))
  if (path) toast(t('已保存：', 'Saved: ') + path)
  return path ? { path, format: fmt, bytes: buf } : null
}

