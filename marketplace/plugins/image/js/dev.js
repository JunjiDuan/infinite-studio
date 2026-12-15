/**
 * 开发者工具：图标套件、雪碧图、切图、响应式图片、九宫格、调色板、占位图、Base64、对比度、SVG 优化 / 描摹
 */
import { t, h, clear, canvas, ctx2d, modal, form, toast, load, store, clamp, bytes, stem, withBusy, scaled, copyText, canvasBlob, hex, parseColor, extOf } from './core.js'
import { D, W, H, composite } from './doc.js'
import { encode, decode, resizeTo, libs } from './codec.js'
import { zipStore } from './rare.js'
import { S } from './tools.js'
import { addImageLayer } from './ops.js'

/* ---------------- 输出：写进工作区文件夹，或打包 ZIP ---------------- */

export function canWriteWs() {
  return !!(window.studio && studio.has && studio.has('fs.write') && (studio.permissions || []).includes('workspace-write') && D.meta.path)
}
const enc = new TextEncoder()
const toBytes = (d) => (typeof d === 'string' ? enc.encode(d) : d instanceof Uint8Array ? d : new Uint8Array(d))

/** files: [{ name: 'a/b.png', data }]；返回写入的说明 */
export async function writeOutput(files, folder, mode) {
  if (mode === 'folder' && canWriteWs()) {
    for (const f of files) await studio.fs.write(folder + '/' + f.name, typeof f.data === 'string' ? f.data : toBytes(f.data).buffer)
    toast(t(`已写入 ${files.length} 个文件到 ${folder}/`, `Wrote ${files.length} files to ${folder}/`))
    return { folder, files: files.map((f) => folder + '/' + f.name) }
  }
  const zip = zipStore(files.map((f) => ({ name: f.name, data: toBytes(f.data) })))
  await studio.exportFile(folder + '.zip', new Blob([zip], { type: 'application/zip' }))
  return { zip: folder + '.zip', files: files.map((f) => f.name) }
}
function outputField() {
  return {
    key: 'out',
    type: 'radio',
    label: t('输出', 'Output'),
    options: canWriteWs() ? [['folder', t('图片旁边的文件夹', 'Folder next to the image')], ['zip', t('ZIP 压缩包…', 'ZIP file…')]] : [['zip', t('ZIP 压缩包…', 'ZIP file…')]]
  }
}
const base = () => stem(D.meta.fileName || 'image')

async function png(c) {
  return new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer())
}

/** 正方形图标：留边、背景、圆角 */
function iconCanvas(src, size, o = {}) {
  const c = canvas(size, size)
  const x = ctx2d(c)
  const pad = Math.round((size * (o.padding || 0)) / 100)
  if (o.bg) {
    x.fillStyle = o.bg
    const r = (size * (o.radius || 0)) / 100
    x.beginPath()
    x.roundRect ? x.roundRect(0, 0, size, size, r) : x.rect(0, 0, size, size)
    x.fill()
  }
  const inner = size - pad * 2
  const s = Math.min(inner / src.width, inner / src.height)
  const w = Math.max(1, Math.round(src.width * s))
  const hh = Math.max(1, Math.round(src.height * s))
  x.drawImage(resizeTo(src, w, hh), Math.round((size - w) / 2), Math.round((size - hh) / 2))
  return c
}

/* ================================================================ 图标套件 */

const ICON_SETS = {
  favicon: t('网站 favicon（ico + png + apple-touch + manifest）', 'Website favicon (ico + png + apple-touch + manifest)'),
  pwa: t('PWA 图标（72–512，含 maskable）', 'PWA icons (72–512, incl. maskable)'),
  ios: t('iOS AppIcon.appiconset', 'iOS AppIcon.appiconset'),
  android: t('Android mipmap（ic_launcher）', 'Android mipmaps (ic_launcher)'),
  electron: t('Electron / 桌面应用（ico + icns + png）', 'Electron / desktop (ico + icns + png)'),
  windows: t('Windows 磁贴 / Store 图标', 'Windows tiles / Store logos')
}

export async function generateIconFiles(sets, o = {}) {
  const src = o.source || composite()
  const files = []
  const add = async (name, size, extra) => files.push({ name, data: await png(iconCanvas(src, size, Object.assign({}, o, extra))) })
  if (sets.includes('favicon')) {
    const ico = await encode([{ canvas: iconCanvas(src, 256, o) }], 'ico', { sizes: [16, 32, 48] })
    files.push({ name: 'favicon/favicon.ico', data: ico })
    await add('favicon/favicon-16x16.png', 16)
    await add('favicon/favicon-32x32.png', 32)
    await add('favicon/apple-touch-icon.png', 180, { bg: o.bg || '#ffffff', padding: Math.max(o.padding || 0, 8) })
    await add('favicon/android-chrome-192x192.png', 192)
    await add('favicon/android-chrome-512x512.png', 512)
    files.push({ name: 'favicon/site.webmanifest', data: JSON.stringify({ name: o.name || '', short_name: o.name || '', icons: [{ src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' }, { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' }], theme_color: o.theme || '#ffffff', background_color: o.bg || '#ffffff', display: 'standalone' }, null, 2) })
    files.push({ name: 'favicon/snippet.html', data: '<link rel="icon" href="/favicon.ico" sizes="any">\n<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">\n<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">\n<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">\n<link rel="manifest" href="/site.webmanifest">\n' })
  }
  if (sets.includes('pwa')) {
    const icons = []
    for (const s of [72, 96, 128, 144, 152, 192, 384, 512]) {
      await add(`pwa/icon-${s}x${s}.png`, s)
      icons.push({ src: `icons/icon-${s}x${s}.png`, sizes: `${s}x${s}`, type: 'image/png' })
    }
    // maskable：内容在中间 80% 的安全区里，背景铺满
    for (const s of [192, 512]) {
      await add(`pwa/maskable-${s}x${s}.png`, s, { bg: o.bg || '#ffffff', padding: 10 + (o.padding || 0), radius: 0 })
      icons.push({ src: `icons/maskable-${s}x${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'maskable' })
    }
    files.push({ name: 'pwa/manifest-icons.json', data: JSON.stringify({ icons }, null, 2) })
  }
  if (sets.includes('ios')) {
    // iOS 图标不能透明
    const list = [
      [20, 2, 'iphone'], [20, 3, 'iphone'], [29, 2, 'iphone'], [29, 3, 'iphone'], [40, 2, 'iphone'], [40, 3, 'iphone'], [60, 2, 'iphone'], [60, 3, 'iphone'],
      [20, 1, 'ipad'], [20, 2, 'ipad'], [29, 1, 'ipad'], [29, 2, 'ipad'], [40, 1, 'ipad'], [40, 2, 'ipad'], [76, 1, 'ipad'], [76, 2, 'ipad'], [83.5, 2, 'ipad'],
      [1024, 1, 'ios-marketing']
    ]
    const images = []
    const done = new Set()
    for (const [pt, sc, idiom] of list) {
      const px = Math.round(pt * sc)
      const name = `Icon-${px}.png`
      if (!done.has(px)) {
        done.add(px)
        await add('ios/AppIcon.appiconset/' + name, px, { bg: o.bg || '#ffffff', radius: 0 })
      }
      images.push({ size: `${pt}x${pt}`, idiom, filename: name, scale: sc + 'x' })
    }
    files.push({ name: 'ios/AppIcon.appiconset/Contents.json', data: JSON.stringify({ images, info: { version: 1, author: 'xcode' } }, null, 2) })
  }
  if (sets.includes('android')) {
    for (const [d, s] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
      await add(`android/mipmap-${d}/ic_launcher.png`, s)
      await add(`android/mipmap-${d}/ic_launcher_round.png`, s, { bg: o.bg, radius: 50 })
    }
    await add('android/playstore-icon.png', 512)
  }
  if (sets.includes('electron')) {
    files.push({ name: 'electron/icon.ico', data: await encode([{ canvas: iconCanvas(src, 256, o) }], 'ico', { sizes: [16, 24, 32, 48, 64, 128, 256] }) })
    files.push({ name: 'electron/icon.icns', data: await encode([{ canvas: iconCanvas(src, 1024, o) }], 'icns', { sizes: [16, 32, 64, 128, 256, 512, 1024] }) })
    await add('electron/icon.png', 512)
    await add('electron/icon@2x.png', 1024)
    for (const s of [16, 32, 48, 64, 128, 256, 512]) await add(`electron/icons/${s}x${s}.png`, s)
  }
  if (sets.includes('windows')) {
    for (const [n, s] of [['Square44x44Logo', 44], ['Square71x71Logo', 71], ['Square150x150Logo', 150], ['Square310x310Logo', 310], ['StoreLogo', 50]]) await add(`windows/${n}.png`, s)
    const wide = canvas(310, 150)
    const wx = ctx2d(wide)
    if (o.bg) {
      wx.fillStyle = o.bg
      wx.fillRect(0, 0, 310, 150)
    }
    wx.drawImage(iconCanvas(src, 120, o), 95, 15)
    files.push({ name: 'windows/Wide310x150Logo.png', data: await png(wide) })
  }
  return files
}

async function iconsDialog() {
  const last = load('dev.icons', { sets: ['favicon', 'pwa', 'electron'], padding: 0, bg: '#ffffff', useBg: false, radius: 0, out: canWriteWs() ? 'folder' : 'zip' })
  const sets = new Set(last.sets)
  const grid = h('div', { class: 'form' })
  for (const [k, label] of Object.entries(ICON_SETS)) {
    const c = h('input', { type: 'checkbox', checked: sets.has(k) })
    c.addEventListener('change', () => (c.checked ? sets.add(k) : sets.delete(k)))
    grid.appendChild(h('label', { class: 'form-row check' }, c, h('span', { text: label })))
  }
  const prev = h('div', { class: 'preview-box', style: { minHeight: '120px', gap: '12px' } })
  const f = form(
    [
      { type: 'node', node: grid },
      { type: 'section', label: t('样式', 'Style') },
      { key: 'padding', type: 'range', label: t('留边', 'Padding'), min: 0, max: 30, unit: '%' },
      { key: 'useBg', type: 'check', label: t('加背景色', 'Background color') },
      { key: 'bg', type: 'color', label: t('背景', 'Background') },
      { key: 'radius', type: 'range', label: t('圆角', 'Corner radius'), min: 0, max: 50, unit: '%' },
      { type: 'node', node: prev },
      outputField()
    ],
    last
  )
  const src = scaled(composite(), 1024)
  if (Math.abs(W() - H()) > 2) f.el.prepend(h('p', { class: 'notice', text: t('图片不是正方形，会居中放进正方形里。', 'The image is not square; it will be centered in a square.') }))
  const draw = () => {
    const v = f.get()
    clear(prev)
    for (const s of [16, 32, 64, 128]) {
      const c = iconCanvas(src, s, { padding: v.padding, bg: v.useBg ? v.bg : null, radius: v.radius })
      c.style.imageRendering = s < 64 ? 'pixelated' : 'auto'
      c.style.width = Math.max(s, 32) + 'px'
      prev.appendChild(c)
    }
  }
  f.on(draw)
  draw()
  const r = await modal({ title: t('生成图标套件', 'Generate app icons'), wide: true, body: f.el, buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('生成', 'Generate'), primary: true, value: () => f.get() }] })
  if (!r) return
  store('dev.icons', Object.assign({}, r, { sets: [...sets] }))
  if (!sets.size) return
  await withBusy(t('正在生成图标…', 'Generating icons…'), async () => {
    const files = await generateIconFiles([...sets], { source: composite(), padding: r.padding, bg: r.useBg ? r.bg : null, radius: r.radius })
    await writeOutput(files, base() + '-icons', r.out)
  })
}

/* ================================================================ 雪碧图 */

/** 简单的“货架”装箱：按高度排序，一行一行放 */
function packShelves(items, maxW, pad) {
  const sorted = items.slice().sort((a, b) => b.h - a.h)
  let x = pad
  let y = pad
  let rowH = 0
  let w = 0
  for (const it of sorted) {
    if (x + it.w + pad > maxW && x > pad) {
      x = pad
      y += rowH + pad
      rowH = 0
    }
    it.x = x
    it.y = y
    x += it.w + pad
    rowH = Math.max(rowH, it.h)
    w = Math.max(w, x)
  }
  return { w, h: y + rowH + pad }
}

export async function buildSprite(images, o = {}) {
  const pad = o.padding ?? 2
  const items = images.map((im) => ({ name: im.name, c: im.canvas, w: im.canvas.width, h: im.canvas.height }))
  let size
  if (o.layout === 'row') {
    let x = pad
    for (const it of items) {
      it.x = x
      it.y = pad
      x += it.w + pad
    }
    size = { w: x, h: Math.max(...items.map((i) => i.h)) + pad * 2 }
  } else if (o.layout === 'column') {
    let y = pad
    for (const it of items) {
      it.x = pad
      it.y = y
      y += it.h + pad
    }
    size = { w: Math.max(...items.map((i) => i.w)) + pad * 2, h: y }
  } else if (o.layout === 'grid') {
    const cw = Math.max(...items.map((i) => i.w))
    const chh = Math.max(...items.map((i) => i.h))
    const cols = o.cols || Math.ceil(Math.sqrt(items.length))
    items.forEach((it, i) => {
      it.x = pad + (i % cols) * (cw + pad) + Math.round((cw - it.w) / 2)
      it.y = pad + Math.floor(i / cols) * (chh + pad) + Math.round((chh - it.h) / 2)
    })
    size = { w: pad + cols * (cw + pad), h: pad + Math.ceil(items.length / cols) * (chh + pad) }
  } else {
    const area = items.reduce((s, i) => s + (i.w + pad) * (i.h + pad), 0)
    const maxW = Math.max(Math.max(...items.map((i) => i.w)) + pad * 2, Math.ceil(Math.sqrt(area) * 1.15))
    size = packShelves(items, maxW, pad)
  }
  const c = canvas(size.w, size.h)
  const x = ctx2d(c)
  for (const it of items) x.drawImage(it.c, it.x, it.y)
  const cls = o.prefix || 'sprite'
  const sheet = o.fileName || 'sprite.png'
  const css = [`.${cls} { display: inline-block; background-image: url(${sheet}); background-repeat: no-repeat; }`]
  const frames = {}
  for (const it of items) {
    const n = it.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-')
    css.push(`.${cls}-${n} { width: ${it.w}px; height: ${it.h}px; background-position: -${it.x}px -${it.y}px; }`)
    frames[it.name] = { frame: { x: it.x, y: it.y, w: it.w, h: it.h }, rotated: false, trimmed: false, spriteSourceSize: { x: 0, y: 0, w: it.w, h: it.h }, sourceSize: { w: it.w, h: it.h } }
  }
  const json = { frames, meta: { app: 'Infinite Studio', image: sheet, format: 'RGBA8888', size: { w: size.w, h: size.h }, scale: '1' } }
  return { canvas: c, css: css.join('\n') + '\n', json: JSON.stringify(json, null, 2) }
}

async function loadImageFiles(files) {
  const out = []
  for (const f of files) {
    try {
      const r = await decode(f.data, extOf(f.name))
      out.push({ name: f.name, canvas: r.frames[0].canvas })
    } catch (e) {
      toast(f.name + ': ' + e.message)
    }
  }
  return out
}

async function spriteDialog() {
  const files = await studio.dialog.open({ multiple: true, title: t('选择要合成的图片（可多选）', 'Choose images (multiple)') })
  if (!files || !files.length) return
  const imgs = await withBusy(t('正在读取…', 'Reading…'), () => loadImageFiles(files))
  if (!imgs || !imgs.length) return
  const last = load('dev.sprite', { layout: 'packed', padding: 2, prefix: 'sprite', out: canWriteWs() ? 'folder' : 'zip' })
  const prev = h('div', { class: 'preview-box' })
  const info = h('p', { class: 'hint' })
  const f = form(
    [
      { key: 'layout', type: 'radio', label: t('排列', 'Layout'), options: [['packed', t('紧凑', 'Packed')], ['grid', t('网格', 'Grid')], ['row', t('横排', 'Row')], ['column', t('竖排', 'Column')]] },
      { key: 'padding', type: 'number', label: t('间距', 'Padding'), min: 0, max: 64, unit: 'px' },
      { key: 'prefix', type: 'text', label: t('CSS 类名前缀', 'CSS class prefix') },
      outputField(),
      { type: 'node', node: prev },
      { type: 'node', node: info }
    ],
    last
  )
  let res = null
  const draw = async () => {
    res = await buildSprite(imgs, f.get())
    clear(prev).appendChild(res.canvas)
    info.textContent = `${imgs.length} ${t('张', 'images')} → ${res.canvas.width} × ${res.canvas.height} px`
  }
  f.on(draw)
  await draw()
  const r = await modal({
    title: t('雪碧图 / 纹理图集', 'Sprite sheet / atlas'),
    wide: true,
    body: f.el,
    buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('作为图层插入', 'Insert as layer'), value: 'layer' }, { label: t('导出', 'Export'), primary: true, value: 'export' }]
  })
  if (!r) return
  store('dev.sprite', f.get())
  const v = f.get()
  if (r === 'layer') return addImageLayer(res.canvas, 'sprite')
  await writeOutput([{ name: 'sprite.png', data: await png(res.canvas) }, { name: 'sprite.css', data: res.css }, { name: 'sprite.json', data: res.json }], (v.prefix || 'sprite') + '-sheet', v.out)
}

/* ================================================================ 切图 */

export function sliceRects(o) {
  const w = W()
  const hh = H()
  let xs = [0, w]
  let ys = [0, hh]
  if (o.mode === 'guides') {
    xs = [0, ...D.guides.filter((g) => g.dir === 'v').map((g) => Math.round(g.pos)).filter((p) => p > 0 && p < w), w].sort((a, b) => a - b)
    ys = [0, ...D.guides.filter((g) => g.dir === 'h').map((g) => Math.round(g.pos)).filter((p) => p > 0 && p < hh), hh].sort((a, b) => a - b)
  } else if (o.mode === 'size') {
    xs = []
    for (let x = 0; x < w; x += o.tileW) xs.push(x)
    xs.push(w)
    ys = []
    for (let y = 0; y < hh; y += o.tileH) ys.push(y)
    ys.push(hh)
  } else {
    xs = Array.from({ length: o.cols + 1 }, (_, i) => Math.round((w * i) / o.cols))
    ys = Array.from({ length: o.rows + 1 }, (_, i) => Math.round((hh * i) / o.rows))
  }
  const out = []
  for (let r = 0; r < ys.length - 1; r++) for (let c = 0; c < xs.length - 1; c++) if (xs[c + 1] > xs[c] && ys[r + 1] > ys[r]) out.push({ row: r, col: c, x: xs[c], y: ys[r], w: xs[c + 1] - xs[c], h: ys[r + 1] - ys[r] })
  return out
}

async function sliceDialog() {
  const hasGuides = D.guides.length > 0
  const last = load('dev.slice', { mode: hasGuides ? 'guides' : 'grid', rows: 2, cols: 2, tileW: 256, tileH: 256, format: 'png', out: canWriteWs() ? 'folder' : 'zip' })
  if (last.mode === 'guides' && !hasGuides) last.mode = 'grid'
  const info = h('p', { class: 'hint' })
  const f = form(
    [
      { key: 'mode', type: 'radio', label: t('方式', 'Mode'), options: [['grid', t('行列', 'Rows × columns')], ['size', t('固定大小', 'Tile size')], ['guides', t('按参考线', 'By guides')]] },
      { key: 'rows', type: 'number', label: t('行数', 'Rows'), min: 1, max: 100 },
      { key: 'cols', type: 'number', label: t('列数', 'Columns'), min: 1, max: 100 },
      { key: 'tileW', type: 'number', label: t('宽', 'Width'), min: 1, unit: 'px' },
      { key: 'tileH', type: 'number', label: t('高', 'Height'), min: 1, unit: 'px' },
      { key: 'format', type: 'select', label: t('格式', 'Format'), options: [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']] },
      outputField(),
      { type: 'node', node: info },
      { type: 'node', node: h('p', { class: 'hint', text: t('从标尺上往画面里拖可以添加参考线。', 'Drag from the rulers to add guides (View → Rulers).') }) }
    ],
    last
  )
  const upd = () => {
    const v = f.get()
    f.show('rows', v.mode === 'grid')
    f.show('cols', v.mode === 'grid')
    f.show('tileW', v.mode === 'size')
    f.show('tileH', v.mode === 'size')
    const n = sliceRects(sane(v)).length
    info.textContent = t(`将切成 ${n} 张`, `${n} tiles`)
  }
  const sane = (v) => Object.assign({}, v, { rows: clamp(v.rows || 1, 1, 100), cols: clamp(v.cols || 1, 1, 100), tileW: Math.max(1, v.tileW || 1), tileH: Math.max(1, v.tileH || 1) })
  f.on(upd)
  upd()
  const r = await modal({ title: t('切图', 'Slice'), body: f.el, buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('导出', 'Export'), primary: true, value: () => f.get() }] })
  if (!r) return
  store('dev.slice', r)
  const rects = sliceRects(sane(r))
  if (rects.length > 2000) return toast(t('太多了', 'Too many tiles'))
  await withBusy(t('正在切图…', 'Slicing…'), async () => {
    const full = composite()
    const files = []
    const ext = r.format === 'jpeg' ? 'jpg' : r.format
    for (const q of rects) {
      const c = canvas(q.w, q.h)
      ctx2d(c).drawImage(full, -q.x, -q.y)
      files.push({ name: `${base()}_${q.row + 1}_${q.col + 1}.${ext}`, data: await encode([{ canvas: c }], r.format, { quality: 90 }) })
    }
    await writeOutput(files, base() + '-slices', r.out)
  })
}

/* ================================================================ 响应式图片 */

async function srcsetDialog() {
  const last = load('dev.srcset', { mode: 'density', widths: '320, 640, 960, 1280, 1920', formats: ['webp', 'jpeg'], quality: 80, out: canWriteWs() ? 'folder' : 'zip' })
  const fmts = new Set(last.formats)
  const fbox = h('div', { class: 'check-grid' })
  for (const [k, label] of [['avif', 'AVIF'], ['webp', 'WebP'], ['jpeg', 'JPEG'], ['png', 'PNG']]) {
    const c = h('input', { type: 'checkbox', checked: fmts.has(k) })
    c.addEventListener('change', () => (c.checked ? fmts.add(k) : fmts.delete(k)))
    fbox.appendChild(h('label', {}, c, h('span', { text: label })))
  }
  const f = form(
    [
      { key: 'mode', type: 'radio', label: t('方式', 'Mode'), options: [['density', t('1x / 2x / 3x（当前尺寸 = 3x）', '1x / 2x / 3x (current size = 3x)')], ['widths', t('多个宽度（w）', 'Widths (w)')]] },
      { key: 'widths', type: 'text', label: t('宽度', 'Widths'), wide: true },
      { type: 'node', node: h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: t('格式', 'Formats') }), fbox) },
      { key: 'quality', type: 'range', label: t('质量', 'Quality'), min: 30, max: 100 },
      outputField()
    ],
    last
  )
  f.show('widths', last.mode === 'widths')
  f.on((k, v) => f.show('widths', v.mode === 'widths'))
  const r = await modal({ title: t('响应式图片', 'Responsive images'), body: f.el, buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('生成', 'Generate'), primary: true, value: () => f.get() }] })
  if (!r) return
  store('dev.srcset', Object.assign({}, r, { formats: [...fmts] }))
  if (!fmts.size) return
  await withBusy(t('正在生成…', 'Generating…'), async () => {
    const full = composite()
    const name = base()
    const order = ['avif', 'webp', 'jpeg', 'png'].filter((x) => fmts.has(x))
    const variants =
      r.mode === 'density'
        ? [1, 2, 3].map((d) => ({ w: Math.max(1, Math.round((W() * d) / 3)), tag: d + 'x', suffix: '@' + d + 'x' }))
        : String(r.widths)
            .split(/[\s,;]+/)
            .map(Number)
            .filter((n) => n > 0 && n <= W() * 2)
            .sort((a, b) => a - b)
            .map((w) => ({ w, tag: w + 'w', suffix: '-' + w }))
    const files = []
    const sources = []
    for (const fm of order) {
      const ext = fm === 'jpeg' ? 'jpg' : fm
      const set = []
      for (const v of variants) {
        const hh = Math.max(1, Math.round((H() * v.w) / W()))
        const c = resizeTo(full, v.w, hh)
        const fn = `${name}${v.suffix}.${ext}`
        files.push({ name: fn, data: await encode([{ canvas: c }], fm, { quality: r.quality, speed: 7 }) })
        set.push(`${fn} ${v.tag}`)
      }
      sources.push({ fm, set: set.join(', ') })
    }
    const fallback = sources[sources.length - 1]
    const sizes = r.mode === 'widths' ? ' sizes="(max-width: 768px) 100vw, 768px"' : ''
    const mid = variants[Math.min(1, variants.length - 1)]
    const midH = Math.round((H() * mid.w) / W())
    const html =
      '<picture>\n' +
      sources
        .slice(0, -1)
        .map((s) => `  <source type="image/${s.fm}" srcset="${s.set}"${sizes}>\n`)
        .join('') +
      `  <img src="${fallback.set.split(',')[0].split(' ')[0]}" srcset="${fallback.set}"${sizes} width="${mid.w}" height="${midH}" loading="lazy" decoding="async" alt="">\n</picture>\n`
    files.push({ name: 'picture.html', data: html })
    await writeOutput(files, name + '-responsive', r.out)
    copyText(html)
  })
}

/* ================================================================ 九宫格 */

export function makeNinePatch(src, ins) {
  const w = src.width
  const hh = src.height
  const c = canvas(w + 2, hh + 2)
  const x = ctx2d(c)
  x.drawImage(src, 1, 1)
  x.fillStyle = '#000'
  // 上 / 左：可拉伸区域；下 / 右：内容区域
  x.fillRect(1 + ins.left, 0, Math.max(1, w - ins.left - ins.right), 1)
  x.fillRect(0, 1 + ins.top, 1, Math.max(1, hh - ins.top - ins.bottom))
  const p = ins.padding || ins
  x.fillRect(1 + p.left, hh + 1, Math.max(1, w - p.left - p.right), 1)
  x.fillRect(w + 1, 1 + p.top, 1, Math.max(1, hh - p.top - p.bottom))
  return c
}
function stretch9(src, ins, tw, th) {
  const c = canvas(tw, th)
  const x = ctx2d(c)
  const w = src.width
  const hh = src.height
  const sx = [0, ins.left, w - ins.right, w]
  const sy = [0, ins.top, hh - ins.bottom, hh]
  const dx = [0, ins.left, tw - ins.right, tw]
  const dy = [0, ins.top, th - ins.bottom, th]
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const sw = sx[j + 1] - sx[j]
      const sh = sy[i + 1] - sy[i]
      const dw = dx[j + 1] - dx[j]
      const dh = dy[i + 1] - dy[i]
      if (sw > 0 && sh > 0 && dw > 0 && dh > 0) x.drawImage(src, sx[j], sy[i], sw, sh, dx[j], dy[i], dw, dh)
    }
  return c
}

async function ninePatchDialog() {
  const src = composite()
  const q = Math.round(Math.min(W(), H()) / 3)
  const f = form(
    [
      { key: 'left', type: 'number', label: t('左边不拉伸', 'Left inset'), min: 0, max: W() - 1, unit: 'px' },
      { key: 'right', type: 'number', label: t('右边不拉伸', 'Right inset'), min: 0, max: W() - 1, unit: 'px' },
      { key: 'top', type: 'number', label: t('上边不拉伸', 'Top inset'), min: 0, max: H() - 1, unit: 'px' },
      { key: 'bottom', type: 'number', label: t('下边不拉伸', 'Bottom inset'), min: 0, max: H() - 1, unit: 'px' },
      { key: 'pw', type: 'range', label: t('预览宽度', 'Preview width'), min: 100, max: 400, unit: '%' },
      { key: 'ph', type: 'range', label: t('预览高度', 'Preview height'), min: 100, max: 400, unit: '%' }
    ],
    { left: q, right: q, top: q, bottom: q, pw: 200, ph: 150 }
  )
  const prev = h('div', { class: 'preview-box' })
  const ins = () => {
    const v = f.get()
    return { left: clamp(v.left || 0, 0, W() - 1), right: clamp(v.right || 0, 0, W() - 1), top: clamp(v.top || 0, 0, H() - 1), bottom: clamp(v.bottom || 0, 0, H() - 1) }
  }
  const draw = () => {
    const v = f.get()
    const c = stretch9(src, ins(), Math.round((W() * v.pw) / 100), Math.round((H() * v.ph) / 100))
    clear(prev).appendChild(scaled(c, 600))
  }
  f.on(draw)
  draw()
  const r = await modal({
    title: t('九宫格（9-patch）', '9-patch'),
    wide: true,
    body: [f.el, prev],
    buttons: [{ label: t('取消', 'Cancel'), value: null }, { label: t('复制 CSS', 'Copy CSS'), value: 'css' }, { label: t('导出 .9.png', 'Export .9.png'), primary: true, value: 'png' }]
  })
  if (!r) return
  const i = ins()
  if (r === 'css') return copyText(`border-style: solid;\nborder-width: ${i.top}px ${i.right}px ${i.bottom}px ${i.left}px;\nborder-image: url(${base()}.png) ${i.top} ${i.right} ${i.bottom} ${i.left} fill stretch;\n`)
  await studio.exportFile(base() + '.9.png', await canvasBlob(makeNinePatch(src, i), 'image/png'))
}

/* ================================================================ 调色板 */

/** 中位切分取主色 → [{ hex, rgb, share }]，按占比排序 */
export function extractPalette(src, n = 8) {
  const c = scaled(src, 200)
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data
  const px = []
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) px.push([d[i], d[i + 1], d[i + 2]])
  if (!px.length) return []
  let boxes = [px]
  while (boxes.length < n) {
    // 切范围最大的那个盒子
    let bi = -1
    let best = -1
    let bch = 0
    boxes.forEach((b, i) => {
      if (b.length < 2) return
      for (let ch = 0; ch < 3; ch++) {
        let lo = 255
        let hi = 0
        for (const p of b) {
          if (p[ch] < lo) lo = p[ch]
          if (p[ch] > hi) hi = p[ch]
        }
        const score = (hi - lo) * Math.sqrt(b.length)
        if (score > best) {
          best = score
          bi = i
          bch = ch
        }
      }
    })
    if (bi < 0 || best <= 0) break
    const b = boxes[bi].sort((p, q) => p[bch] - q[bch])
    const mid = b.length >> 1
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid))
  }
  return boxes
    .map((b) => {
      const s = [0, 0, 0]
      for (const p of b) for (let k = 0; k < 3; k++) s[k] += p[k]
      const rgb = s.map((v) => Math.round(v / b.length))
      return { hex: hex(rgb[0], rgb[1], rgb[2]), rgb, share: b.length / px.length }
    })
    .sort((a, b) => b.share - a.share)
}

function paletteText(pal, kind) {
  const name = (i) => `color-${i + 1}`
  if (kind === 'css') return ':root {\n' + pal.map((p, i) => `  --${name(i)}: ${p.hex};`).join('\n') + '\n}\n'
  if (kind === 'scss') return pal.map((p, i) => `$${name(i)}: ${p.hex};`).join('\n') + '\n'
  if (kind === 'tailwind') return 'colors: {\n  brand: {\n' + pal.map((p, i) => `    ${(i + 1) * 100}: '${p.hex}',`).join('\n') + '\n  }\n}\n'
  if (kind === 'json') return JSON.stringify(pal.map((p) => p.hex), null, 2)
  if (kind === 'gpl') return 'GIMP Palette\nName: ' + base() + '\nColumns: 8\n#\n' + pal.map((p, i) => `${p.rgb.map((v) => String(v).padStart(3)).join(' ')}\t${name(i)}`).join('\n') + '\n'
  return pal.map((p) => p.hex).join('\n')
}

async function paletteDialog() {
  const src = composite()
  const f = form(
    [
      { key: 'n', type: 'range', label: t('颜色数', 'Colors'), min: 2, max: 24 },
      { key: 'kind', type: 'radio', label: t('格式', 'Format'), options: [['css', 'CSS'], ['scss', 'SCSS'], ['tailwind', 'Tailwind'], ['json', 'JSON'], ['gpl', 'GIMP .gpl']] }
    ],
    load('dev.palette', { n: 8, kind: 'css' })
  )
  const sw = h('div', { class: 'palette' })
  const out = h('textarea', { class: 'inp code-out', rows: 8, readonly: true })
  let pal = []
  const draw = () => {
    const v = f.get()
    pal = extractPalette(src, v.n)
    clear(sw)
    for (const p of pal) sw.appendChild(h('button', { class: 'pal-sw', title: Math.round(p.share * 100) + '%', onclick: () => copyText(p.hex) }, h('i', { style: { background: p.hex } }), h('span', { text: p.hex })))
    out.value = paletteText(pal, v.kind)
  }
  f.on(draw)
  draw()
  const r = await modal({
    title: t('主色 / 调色板', 'Palette'),
    wide: true,
    body: [f.el, sw, out],
    buttons: [{ label: t('关闭', 'Close'), value: null }, { label: t('插入色卡图层', 'Insert swatch layer'), value: 'layer' }, { label: t('复制', 'Copy'), primary: true, value: 'copy' }]
  })
  store('dev.palette', f.get())
  if (r === 'copy') copyText(out.value)
  if (r === 'layer' && pal.length) {
    const s = Math.max(24, Math.round(Math.min(W(), H()) / 12))
    const c = canvas(s * pal.length, s)
    const x = ctx2d(c)
    pal.forEach((p, i) => {
      x.fillStyle = p.hex
      x.fillRect(i * s, 0, s, s)
    })
    addImageLayer(c, t('色卡', 'Swatches'), 0, H() - s)
  }
}

/* ================================================================ 占位图 */

export async function placeholders(src, o = {}) {
  const { blurhashEncode } = await libs()
  const cx = o.x || 4
  const cy = o.y || 3
  const small = scaled(src, 64)
  const d = ctx2d(small).getImageData(0, 0, small.width, small.height)
  const blurhash = blurhashEncode(d.data, d.width, d.height, cx, cy)
  const tiny = scaled(src, o.lqip || 16)
  const lqipBlob = await canvasBlob(tiny, 'image/webp', 0.5)
  const lqip = await blobToDataUrl(lqipBlob)
  const pal = extractPalette(src, 4)
  const avg = [0, 0, 0]
  for (let i = 0; i < d.data.length; i += 4) for (let k = 0; k < 3; k++) avg[k] += d.data[i + k]
  const n = d.data.length / 4
  return { blurhash, lqip, dominant: pal[0] ? pal[0].hex : '#000000', average: hex(Math.round(avg[0] / n), Math.round(avg[1] / n), Math.round(avg[2] / n)), width: W(), height: H() }
}
function blobToDataUrl(b) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(r.result)
    r.onerror = rej
    r.readAsDataURL(b)
  })
}

async function placeholderDialog() {
  const p = await withBusy(t('正在计算…', 'Computing…'), () => placeholders(composite()))
  if (!p) return
  const row = (label, value, preview) =>
    h('div', { class: 'form-row' }, h('span', { class: 'form-label', text: label }), preview || null, h('input', { class: 'inp', readonly: true, value, style: { flex: 1, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '12px' } }), h('button', { class: 'btn small', text: t('复制', 'Copy'), onclick: () => copyText(value) }))
  const { blurhashDecode } = await libs()
  const bh = canvas(32, Math.max(1, Math.round((32 * H()) / W())))
  const px = blurhashDecode(p.blurhash, bh.width, bh.height)
  ctx2d(bh).putImageData(new ImageData(px, bh.width, bh.height), 0, 0)
  bh.style.width = '64px'
  bh.style.height = Math.round((64 * bh.height) / bh.width) + 'px'
  const lq = h('img', { src: p.lqip, style: { width: '64px', filter: 'blur(2px)' } })
  const sw = (c) => h('i', { style: { width: '22px', height: '22px', borderRadius: '4px', background: c, flex: 'none', border: '1px solid var(--st-line)' } })
  const css = `background: ${p.dominant} url("${p.lqip}") center / cover no-repeat;`
  await modal({
    title: t('占位图', 'Placeholders'),
    wide: true,
    body: h(
      'div',
      { class: 'form' },
      row('BlurHash', p.blurhash, bh),
      row('LQIP (WebP)', p.lqip, lq),
      row(t('主色', 'Dominant'), p.dominant, sw(p.dominant)),
      row(t('平均色', 'Average'), p.average, sw(p.average)),
      row('CSS', css),
      h('p', { class: 'hint', text: t(`LQIP ${bytes(p.lqip.length)}，适合在大图加载出来之前先显示。`, `LQIP is ${bytes(p.lqip.length)}; show it while the full image loads.`) })
    ),
    buttons: [{ label: t('关闭', 'Close'), value: null, primary: true }]
  })
}

/* ================================================================ Base64 */

async function base64Dialog() {
  const f = form(
    [
      { key: 'format', type: 'radio', label: t('格式', 'Format'), options: [['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP'], ['svg', 'SVG']] },
      { key: 'quality', type: 'range', label: t('质量', 'Quality'), min: 30, max: 100 },
      { key: 'max', type: 'number', label: t('最长边', 'Max side'), min: 1, max: 8192, unit: 'px' },
      { key: 'kind', type: 'radio', label: t('复制为', 'Copy as'), options: [['url', 'Data URL'], ['css', 'CSS'], ['html', 'HTML'], ['md', 'Markdown'], ['raw', 'Base64']] }
    ],
    Object.assign({ format: 'png', quality: 85, max: Math.max(W(), H()), kind: 'url' }, load('dev.b64', {}), { max: Math.min(load('dev.b64', {}).max || 99999, Math.max(W(), H())) })
  )
  const info = h('p', { class: 'hint' })
  const out = h('textarea', { class: 'inp code-out', rows: 6, readonly: true })
  let seq = 0
  const run = async () => {
    const my = ++seq
    const v = f.get()
    f.show('quality', v.format === 'jpeg' || v.format === 'webp')
    let url
    if (v.format === 'svg' && D.meta.svgText) url = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(D.meta.svgText)))
    else {
      const src = scaled(composite(), Math.max(1, v.max || 1))
      const fm = v.format === 'svg' ? 'svg' : v.format
      const buf = await encode([{ canvas: src }], fm, { quality: v.quality })
      url = await blobToDataUrl(new Blob([buf], { type: fm === 'svg' ? 'image/svg+xml' : 'image/' + fm }))
    }
    if (my !== seq) return
    const b64 = url.slice(url.indexOf(',') + 1)
    out.value = v.kind === 'css' ? `background-image: url("${url}");` : v.kind === 'html' ? `<img src="${url}" alt="">` : v.kind === 'md' ? `![](${url})` : v.kind === 'raw' ? b64 : url
    info.textContent = `${bytes(out.value.length)}` + (out.value.length > 100e3 ? t('  — 比较大，建议用普通图片文件', '  — large; a regular image file is better') : '')
  }
  let timer = 0
  f.on(() => {
    clearTimeout(timer)
    timer = setTimeout(run, 150)
  })
  run()
  const r = await modal({ title: 'Base64 / Data URL', wide: true, body: [f.el, out, info], buttons: [{ label: t('关闭', 'Close'), value: null }, { label: t('复制', 'Copy'), primary: true, value: 'copy' }] })
  store('dev.b64', f.get())
  if (r === 'copy') copyText(out.value)
}

/* ================================================================ 对比度 */

function luminance([r, g, b]) {
  const f = (v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
export function contrastRatio(a, b) {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

async function contrastDialog() {
  const f = form(
    [
      { key: 'fg', type: 'color', label: t('文字颜色', 'Text color') },
      { key: 'bg', type: 'color', label: t('背景颜色', 'Background') }
    ],
    { fg: S.fg || '#000000', bg: S.bg || '#ffffff' }
  )
  const demo = h('div', { class: 'contrast-demo' })
  const res = h('div')
  const draw = () => {
    const v = f.get()
    const a = parseColor(v.fg)
    const b = parseColor(v.bg)
    const r = contrastRatio([a.r, a.g, a.b], [b.r, b.g, b.b])
    demo.style.color = v.fg
    demo.style.background = v.bg
    demo.innerHTML = ''
    demo.append(t('示例文字 The quick brown fox', 'The quick brown fox jumps'), h('small', { text: t('小号正文 14px', 'Body text 14px') }))
    const mark = (ok) => h('span', { class: ok ? 'good' : 'bad', text: ok ? '✓' : '✗' })
    clear(res).append(
      h('div', { class: 'ratio', text: r.toFixed(2) + ' : 1' }),
      h('table', { class: 'kv' },
        h('tr', {}, h('th', { text: 'AA ' + t('正文', 'normal text') + ' (4.5)' }), h('td', {}, mark(r >= 4.5))),
        h('tr', {}, h('th', { text: 'AA ' + t('大字', 'large text') + ' (3)' }), h('td', {}, mark(r >= 3))),
        h('tr', {}, h('th', { text: 'AAA ' + t('正文', 'normal text') + ' (7)' }), h('td', {}, mark(r >= 7))),
        h('tr', {}, h('th', { text: 'AAA ' + t('大字', 'large text') + ' (4.5)' }), h('td', {}, mark(r >= 4.5))),
        h('tr', {}, h('th', { text: t('图形 / 控件 (3)', 'UI components (3)') }), h('td', {}, mark(r >= 3)))
      )
    )
  }
  f.on(draw)
  draw()
  await modal({ title: t('颜色对比度检查（WCAG）', 'Contrast checker (WCAG)'), body: [f.el, demo, res, h('p', { class: 'hint', text: t('可以先用取色器（I）在图上取前景色，Alt+点击取背景色。', 'Pick colors from the image with the picker (I); Alt-click sets the background color.') })], buttons: [{ label: t('关闭', 'Close'), value: null, primary: true }] })
}

/* ================================================================ SVG */

export async function optimizeSvg(text, o = {}) {
  const { optimize } = await import('../vendor/svgo.js')
  const r = optimize(text, { multipass: o.multipass !== false, floatPrecision: o.precision ?? 3, plugins: [{ name: 'preset-default', params: { overrides: { removeViewBox: false } } }, o.removeDimensions ? 'removeDimensions' : null].filter(Boolean) })
  return r.data
}

async function svgDialog() {
  const isSvg = !!D.meta.svgText
  const f = form(
    [
      { key: 'mode', type: 'radio', label: t('操作', 'Action'), options: isSvg ? [['optimize', t('SVGO 压缩', 'Optimize (SVGO)')], ['trace', t('位图描摹', 'Trace bitmap')]] : [['trace', t('位图描摹成矢量', 'Trace bitmap to vectors')]] },
      { key: 'precision', type: 'range', label: t('小数位', 'Precision'), min: 0, max: 6 },
      { key: 'removeDimensions', type: 'check', label: t('去掉 width / height（用 viewBox 自适应）', 'Remove width / height (scale with viewBox)') },
      { key: 'colors', type: 'range', label: t('颜色数', 'Colors'), min: 2, max: 64 },
      { key: 'detail', type: 'range', label: t('细节', 'Detail'), min: 1, max: 10 }
    ],
    Object.assign({ mode: isSvg ? 'optimize' : 'trace', precision: 3, removeDimensions: false, colors: 16, detail: 6 }, load('dev.svg', {}), isSvg ? {} : { mode: 'trace' })
  )
  const prev = h('div', { class: 'preview-box' })
  const info = h('p', { class: 'hint' })
  let out = ''
  let seq = 0
  const run = async () => {
    const my = ++seq
    const v = f.get()
    f.show('precision', v.mode === 'optimize')
    f.show('removeDimensions', v.mode === 'optimize')
    f.show('colors', v.mode === 'trace')
    f.show('detail', v.mode === 'trace')
    info.textContent = t('处理中…', 'Working…')
    try {
      if (v.mode === 'optimize') {
        out = await optimizeSvg(D.meta.svgText, v)
        info.textContent = `${bytes(new Blob([D.meta.svgText]).size)} → ${bytes(new Blob([out]).size)}`
      } else {
        const src = scaled(composite(), 1000)
        const k = 11 - v.detail
        const buf = await encode([{ canvas: src }], 'svg', { svgMode: 'trace', colors: v.colors, trace: { ltres: k / 4, qtres: k / 4, pathomit: k * 2 } })
        out = new TextDecoder().decode(buf)
        info.textContent = `${bytes(buf.byteLength)}, ${(out.match(/<path/g) || []).length} paths`
      }
      if (my !== seq) return
      clear(prev).appendChild(h('img', { src: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(out))) }))
    } catch (e) {
      info.textContent = e.message
    }
  }
  let timer = 0
  f.on(() => {
    clearTimeout(timer)
    timer = setTimeout(run, 250)
  })
  run()
  const r = await modal({ title: t('SVG 优化 / 描摹', 'Optimize / trace SVG'), wide: true, body: [f.el, prev, info], buttons: [{ label: t('关闭', 'Close'), value: null }, { label: t('复制代码', 'Copy code'), value: 'copy' }, { label: t('另存为…', 'Save as…'), primary: true, value: 'save' }] })
  store('dev.svg', f.get())
  if (!out) return
  if (r === 'copy') copyText(out)
  if (r === 'save') await studio.exportFile(base() + (f.get().mode === 'optimize' ? '.min.svg' : '.svg'), new Blob([out], { type: 'image/svg+xml' }))
}

/* ---------------- 入口 ---------------- */

export function runDev(cmd) {
  const map = { icons: iconsDialog, sprite: spriteDialog, slice: sliceDialog, srcset: srcsetDialog, ninepatch: ninePatchDialog, palette: paletteDialog, placeholder: placeholderDialog, base64: base64Dialog, contrast: contrastDialog, svg: svgDialog }
  const fn = map[cmd]
  if (!fn) return false
  fn().catch((e) => {
    console.error(e)
    toast(e.message || String(e))
  })
  return true
}
