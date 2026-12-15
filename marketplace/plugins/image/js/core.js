/**
 * 基础工具：翻译、DOM、图标、设置、画布、对话框、忙碌提示、事件
 */

export const t = (zh, en) => (window.studio && studio.t ? studio.t(zh, en) : zh)

/* ---------------- 设置（localStorage，每个插件单独一份） ---------------- */

export function load(k, d) {
  try {
    const v = JSON.parse(localStorage.getItem('image.' + k))
    return v == null ? structuredClone(d) : v
  } catch (e) {
    return structuredClone(d)
  }
}
export function store(k, v) {
  try {
    localStorage.setItem('image.' + k, JSON.stringify(v))
  } catch (e) {}
}

let seq = 0
export const uid = (p = 'o') => p + Date.now().toString(36) + (++seq).toString(36)

/* ---------------- 事件 ---------------- */

const listeners = new Map()
export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set())
  listeners.get(name).add(fn)
  return () => listeners.get(name).delete(fn)
}
export function emit(name, ...args) {
  const set = listeners.get(name)
  if (set)
    for (const fn of [...set]) {
      try {
        fn(...args)
      } catch (e) {
        console.error(e)
      }
    }
}

/* ---------------- DOM ---------------- */

export const $ = (id) => document.getElementById(id)
const SVG_TAGS = new Set(['svg', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'g'])
export function h(tag, attrs, ...kids) {
  const e = SVG_TAGS.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
  if (attrs)
    for (const k in attrs) {
      const v = attrs[k]
      if (v == null || v === false) continue
      if (k === 'class') e.setAttribute('class', v)
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v)
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v)
      else if (k === 'html') e.innerHTML = v
      else if (k === 'text') e.textContent = v
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') e[k] = v
      else e.setAttribute(k, v === true ? '' : v)
    }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue
    e.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c)
  }
  return e
}
export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild)
  return el
}

/* ---------------- 图标（24×24 线条） ---------------- */

function ico(d) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + d + '</svg>'
}
export const I = {
  undo: ico('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  redo: ico('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>'),
  move: ico('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'),
  hand: ico('<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11.5v-8a1.5 1.5 0 0 1 3 0V12M14 6.5a1.5 1.5 0 0 1 3 0V13M17 8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2a6 6 0 0 1-5-2.7L4.3 14a1.5 1.5 0 0 1 2.6-1.5L8 14"/>'),
  zoom: ico('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  marquee: ico('<path d="M4 7V4h3M10 4h4M17 4h3v3M20 10v4M20 17v3h-3M14 20h-4M7 20H4v-3M4 14v-4"/>'),
  ellsel: ico('<ellipse cx="12" cy="12" rx="9" ry="7" stroke-dasharray="3 3"/>'),
  lasso: ico('<path d="M7 17c-3-1-4-4-3-7 2-5 10-7 14-4s2 9-4 10c-2 .4-4 0-5-1"/><path d="M8 16c-1 2 0 4 2 5"/>'),
  wand: ico('<path d="m3 21 12-12M14 4v2M19 9h2M18 4l-1.5 1.5M16.5 10.5 18 12M12 3l.5 1"/><path d="m13 8 3 3"/>'),
  crop: ico('<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>'),
  brush: ico('<path d="M18.4 2.6a2 2 0 0 1 3 3L12 15l-3-3z"/><path d="M9 12c-2 0-4 1.5-4 4 0 1.7-1 3-3 3 1 1.5 3 2 5 2 3 0 5-2 5-5"/>'),
  eraser: ico('<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l10-10a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 19"/><path d="M22 21H7M5 11l9 9"/>'),
  fill: ico('<path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2a2 2 0 0 0 2.8 0z"/><path d="m5 2 5 5M2 13h15M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4z"/>'),
  gradient: ico('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18" stroke-opacity=".35"/>'),
  rect: ico('<rect x="3" y="5" width="18" height="14" rx="1.5"/>'),
  ellipse: ico('<ellipse cx="12" cy="12" rx="9" ry="7"/>'),
  line: ico('<path d="M5 19 19 5"/>'),
  arrow: ico('<path d="M5 19 19 5M10 5h9v9"/>'),
  pen: ico('<path d="M3 21c3-1 4-4 6-4s2 3 5 3 4-6 7-7"/>'),
  text: ico('<path d="M5 6V4h14v2M12 4v16M9 20h6"/>'),
  marker: ico('<circle cx="12" cy="12" r="9"/><path d="M11 9l2-1v8"/>'),
  mosaic: ico('<rect x="3" y="3" width="6" height="6"/><rect x="15" y="3" width="6" height="6"/><rect x="9" y="9" width="6" height="6"/><rect x="3" y="15" width="6" height="6"/><rect x="15" y="15" width="6" height="6"/>'),
  picker: ico('<path d="m2 22 1-1h3l9-9M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3z"/>'),
  ruler: ico('<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0z"/><path d="m14.5 12.5 2-2M11.5 9.5l2-2M8.5 6.5l2-2M17.5 15.5l2-2"/>'),
  heal: ico('<path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z"/><path d="m8.5 8.5 7 7M12 10h.01M10 12h.01M14 12h.01M12 14h.01"/>'),
  clone: ico('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><circle cx="7" cy="17" r="4"/>'),
  zin: ico('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>'),
  zout: ico('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>'),
  fit: ico('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
  one: ico('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><path d="M11 9.5 12.5 9v6"/>'),
  grid: ico('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>'),
  compare: ico('<path d="M12 3v18"/><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 10-2 2 2 2M17 10l2 2-2 2"/>'),
  more: ico('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  menu: ico('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  save: ico('<path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8M7 21v-7h10v7"/>'),
  export: ico('<path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/>'),
  rotl: ico('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
  rotr: ico('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  fliph: ico('<path d="M12 3v18M8 7 3 12l5 5zM16 7l5 5-5 5z"/>'),
  flipv: ico('<path d="M3 12h18M7 8l5-5 5 5zM7 16l5 5 5-5z"/>'),
  resize: ico('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  canvas: ico('<rect x="6" y="6" width="12" height="12" rx="1"/><path d="M3 3h3M18 3h3v3M21 18v3h-3M6 21H3v-3"/>'),
  eye: ico('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeoff: ico('<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  plus: ico('<path d="M12 5v14M5 12h14"/>'),
  trash: ico('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  dup: ico('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>'),
  up: ico('<path d="m6 15 6-6 6 6"/>'),
  down: ico('<path d="m6 9 6 6 6-6"/>'),
  merge: ico('<path d="M8 3v5a4 4 0 0 0 4 4 4 4 0 0 1 4 4v5M16 3v5a4 4 0 0 1-4 4"/>'),
  mask: ico('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="5" fill="currentColor" fill-opacity=".35"/>'),
  lock: ico('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  sliders: ico('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'),
  layers: ico('<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>'),
  info: ico('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  history: ico('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>'),
  sparkle: ico('<path d="M12 3 13.9 8.1 19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  code: ico('<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>'),
  folder: ico('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  batch: ico('<rect x="7" y="7" width="14" height="14" rx="2"/><path d="M3 17V5a2 2 0 0 1 2-2h12"/><path d="m11 14 2 2 4-4"/>'),
  play: ico('<path d="M7 4v16l13-8z"/>'),
  pause: ico('<path d="M8 4v16M16 4v16"/>'),
  prev: ico('<path d="m15 18-6-6 6-6"/>'),
  next: ico('<path d="m9 18 6-6-6-6"/>'),
  close: ico('<path d="M18 6 6 18M6 6l12 12"/>'),
  check: ico('<path d="m5 12 5 5L20 7"/>'),
  copy: ico('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>'),
  film: ico('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>'),
  text2: ico('<path d="M4 7V5h16v2M9 19h6M12 5v14"/>'),
  qr: ico('<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/>'),
  face: ico('<circle cx="12" cy="12" r="9"/><path d="M9 10h.01M15 10h.01M8.5 15a4.5 4.5 0 0 0 7 0"/>'),
  ocr: ico('<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8h10M7 12h10M7 16h6"/>'),
  upscale: ico('<rect x="3" y="11" width="10" height="10" rx="1"/><path d="M14 3h7v7M21 3l-8 8"/>'),
  cut: ico('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>'),
  straight: ico('<path d="M3 20h18"/><path d="m5 16 14-10"/><path d="M15 20a6 6 0 0 0-1.5-4"/>'),
  palette: ico('<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2a10 10 0 0 0 0 20 2 2 0 0 0 2-2c0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3a2 2 0 0 1 2-2h2.3A5.6 5.6 0 0 0 22 10c0-4.4-4.5-8-10-8z"/>'),
  image: ico('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>'),
  new: ico('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 12v6M9 15h6"/>'),
  open: ico('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 7v11a2 2 0 0 0 2 2h12l4-8H7l-4 8"/>'),
  doc: ico('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>'),
  shield: ico('<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>')
}

/* ---------------- 画布 ---------------- */

export function canvas(w, h) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}
export function ctx2d(c, opts) {
  return c.getContext('2d', Object.assign({ willReadFrequently: true }, opts || {}))
}
export function cloneCanvas(src) {
  const c = canvas(src.width, src.height)
  ctx2d(c).drawImage(src, 0, 0)
  return c
}
export function imageData(c) {
  return ctx2d(c).getImageData(0, 0, c.width, c.height)
}
export function fromImageData(d) {
  const c = canvas(d.width, d.height)
  ctx2d(c).putImageData(d, 0, 0)
  return c
}
export function canvasBlob(c, type = 'image/png', q) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, q))
}
export async function blobToCanvas(blob) {
  const bmp = await createImageBitmap(blob)
  const c = canvas(bmp.width, bmp.height)
  ctx2d(c).drawImage(bmp, 0, 0)
  bmp.close && bmp.close()
  return c
}
/** 缩小到最长边不超过 max（只缩小） */
export function scaled(src, max) {
  const s = Math.min(1, max / Math.max(src.width, src.height))
  if (s >= 1) return src
  // 分步缩小，画质好一些
  let cur = src
  let w = src.width
  let hh = src.height
  while (w * s < w / 2) {
    w = Math.max(1, Math.round(w / 2))
    hh = Math.max(1, Math.round(hh / 2))
    if (w < src.width * s) break
    const c = canvas(w, hh)
    const x = ctx2d(c)
    x.imageSmoothingQuality = 'high'
    x.drawImage(cur, 0, 0, w, hh)
    cur = c
  }
  const c = canvas(src.width * s, src.height * s)
  const x = ctx2d(c)
  x.imageSmoothingQuality = 'high'
  x.drawImage(cur, 0, 0, c.width, c.height)
  return c
}

/* ---------------- 颜色 ---------------- */

export function hex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')
}
export function parseColor(s) {
  s = String(s || '').trim()
  let m = /^#?([0-9a-f]{3,8})$/i.exec(s)
  if (m) {
    let v = m[1]
    if (v.length === 3 || v.length === 4) v = v.split('').map((c) => c + c).join('')
    const n = (i) => parseInt(v.slice(i, i + 2), 16)
    return { r: n(0), g: n(2), b: n(4), a: v.length === 8 ? n(6) / 255 : 1 }
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s)
  if (m) {
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(parseFloat)
    return { r: p[0], g: p[1], b: p[2], a: p[3] == null ? 1 : p[3] }
  }
  return { r: 0, g: 0, b: 0, a: 1 }
}
export function rgbToHsl(r, g, b) {
  r /= 255
  g /= 255
  b /= 255
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  let hh = 0
  let s = 0
  const l = (mx + mn) / 2
  if (mx !== mn) {
    const d = mx - mn
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    if (mx === r) hh = (g - b) / d + (g < b ? 6 : 0)
    else if (mx === g) hh = (b - r) / d + 2
    else hh = (r - g) / d + 4
    hh *= 60
  }
  return [hh, s * 100, l * 100]
}
export function rgbToCmyk(r, g, b) {
  const k = 1 - Math.max(r, g, b) / 255
  if (k >= 1) return [0, 0, 0, 100]
  return [((1 - r / 255 - k) / (1 - k)) * 100, ((1 - g / 255 - k) / (1 - k)) * 100, ((1 - b / 255 - k) / (1 - k)) * 100, k * 100]
}
export function colorStrings(r, g, b, a = 255) {
  const [hh, s, l] = rgbToHsl(r, g, b)
  const [c, m, y, k] = rgbToCmyk(r, g, b)
  return {
    hex: hex(r, g, b) + (a < 255 ? a.toString(16).padStart(2, '0') : ''),
    rgb: a < 255 ? `rgba(${r}, ${g}, ${b}, ${+(a / 255).toFixed(3)})` : `rgb(${r}, ${g}, ${b})`,
    hsl: `hsl(${Math.round(hh)}, ${Math.round(s)}%, ${Math.round(l)}%)`,
    cmyk: `cmyk(${Math.round(c)}%, ${Math.round(m)}%, ${Math.round(y)}%, ${Math.round(k)}%)`
  }
}

/* ---------------- 格式化 ---------------- */

export function bytes(n) {
  if (n == null || isNaN(n)) return '-'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(2) + ' MB'
}
export function baseName(p) {
  return String(p || '').split(/[\\/]/).pop()
}
export function stem(p) {
  return baseName(p).replace(/\.[^.]+$/, '')
}
export function extOf(p) {
  const m = /\.([^.\\/]+)$/.exec(String(p || ''))
  return m ? m[1].toLowerCase() : ''
}
export function dirOf(p) {
  const s = String(p || '').replace(/\\/g, '/')
  const i = s.lastIndexOf('/')
  return i >= 0 ? s.slice(0, i) : ''
}
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()))

/* ---------------- 提示、忙碌、对话框 ---------------- */

export function toast(text) {
  if (window.studio && studio.toast) studio.toast(text)
  else console.log(text)
}

let busyDepth = 0
let busyCancel = null
export function busy(text, progress, onCancel) {
  const el = $('busy')
  if (text === false) {
    busyDepth = Math.max(0, busyDepth - 1)
    if (!busyDepth) el.hidden = true
    return
  }
  if (text !== undefined && progress === undefined && !el.hidden) {
    /* 只更新文字 */
  } else if (el.hidden) busyDepth++
  el.hidden = false
  el.querySelector('.busy-text').textContent = text || ''
  const bar = el.querySelector('.busy-bar')
  bar.hidden = progress == null
  if (progress != null) bar.firstChild.style.width = Math.round(clamp(progress, 0, 1) * 100) + '%'
  const btn = el.querySelector('.busy-cancel')
  busyCancel = onCancel || null
  btn.hidden = !onCancel
}
export function busyProgress(text, p) {
  const el = $('busy')
  if (el.hidden) return
  if (text != null) el.querySelector('.busy-text').textContent = text
  const bar = el.querySelector('.busy-bar')
  bar.hidden = p == null
  if (p != null) bar.firstChild.style.width = Math.round(clamp(p, 0, 1) * 100) + '%'
}
/** 包一层忙碌提示执行；出错时提示 */
export async function withBusy(text, fn, onCancel) {
  busy(text, undefined, onCancel)
  await nextFrame()
  try {
    return await fn()
  } catch (e) {
    if (e && e.name === 'AbortError') toast(t('已取消', 'Cancelled'))
    else {
      console.error(e)
      toast(String((e && e.message) || e))
    }
    return undefined
  } finally {
    busy(false)
  }
}
export function initBusy() {
  const el = $('busy')
  el.querySelector('.busy-cancel').addEventListener('click', () => {
    if (busyCancel) busyCancel()
  })
}

/**
 * 模态对话框。
 * opts: { title, body: Node | Node[], buttons: [{ label, value, primary, danger }], wide, onOpen }
 * → Promise<value>（Esc / 关闭为 null）
 */
export function modal(opts) {
  return new Promise((resolve) => {
    const host = $('modal')
    const prevFocus = document.activeElement
    const box = h('div', { class: 'dlg' + (opts.wide ? ' wide' : '') + (opts.xwide ? ' xwide' : '') })
    const close = (v) => {
      document.removeEventListener('keydown', onKey, true)
      box.remove()
      if (!host.children.length) host.hidden = true
      if (prevFocus && prevFocus.focus) prevFocus.focus()
      resolve(v)
    }
    const onKey = (e) => {
      if (host.lastChild !== box) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(null)
      } else if (e.key === 'Enter' && !e.shiftKey && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON') {
        const p = (opts.buttons || []).find((b) => b.primary)
        if (p) {
          e.preventDefault()
          e.stopPropagation()
          if (p.validate && !p.validate()) return
          close(typeof p.value === 'function' ? p.value() : p.value)
        }
      }
    }
    document.addEventListener('keydown', onKey, true)
    box.appendChild(h('div', { class: 'dlg-head' }, h('span', { class: 'dlg-title', text: opts.title || '' }), h('button', { class: 'tb-btn', title: t('关闭', 'Close'), html: I.close, onclick: () => close(null) })))
    const body = h('div', { class: 'dlg-body' })
    ;[].concat(opts.body || []).forEach((n) => n && body.appendChild(n))
    box.appendChild(body)
    if (opts.buttons && opts.buttons.length) {
      const foot = h('div', { class: 'dlg-foot' })
      if (opts.footLeft) foot.appendChild(opts.footLeft)
      foot.appendChild(h('span', { class: 'grow' }))
      opts.buttons.forEach((b) =>
        foot.appendChild(
          h('button', {
            class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''),
            text: b.label,
            onclick: () => {
              if (b.validate && !b.validate()) return
              close(typeof b.value === 'function' ? b.value() : b.value)
            }
          })
        )
      )
      box.appendChild(foot)
    }
    host.appendChild(box)
    host.hidden = false
    box.close = close
    if (opts.onOpen) opts.onOpen(box, close)
    const first = box.querySelector('input:not([type=checkbox]):not([type=range]), select, textarea')
    if (first) first.focus()
    else box.querySelector('.dlg-foot .primary, .dlg-head .tb-btn')?.focus()
  })
}
export async function confirmDlg(text, okLabel, danger) {
  const v = await modal({
    title: t('确认', 'Confirm'),
    body: h('p', { class: 'dlg-text', text }),
    buttons: [
      { label: t('取消', 'Cancel'), value: false },
      { label: okLabel || t('确定', 'OK'), value: true, primary: true, danger }
    ]
  })
  return !!v
}
export async function promptDlg(title, value, label) {
  const inp = h('input', { type: 'text', class: 'inp wide', value: value || '' })
  const v = await modal({
    title,
    body: [label ? h('label', { class: 'lbl', text: label }) : null, inp],
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('确定', 'OK'), value: () => inp.value, primary: true }
    ]
  })
  return v
}

/**
 * 表单：fields = [{ key, label, type: number|range|select|check|color|text|textarea|radio, min, max, step, options: [[value, label]], unit, hint }]
 * → { el, get(), set(k, v), on(fn) }
 */
export function form(fields, values) {
  const vals = Object.assign({}, values)
  const inputs = {}
  const subs = []
  const fire = (k) => subs.forEach((fn) => fn(k, vals))
  const el = h('div', { class: 'form' })
  for (const f of fields) {
    if (f.type === 'section') {
      el.appendChild(h('div', { class: 'form-sec', text: f.label }))
      continue
    }
    if (f.type === 'node') {
      el.appendChild(f.node)
      continue
    }
    let inp
    const v = vals[f.key] !== undefined ? vals[f.key] : f.value
    vals[f.key] = v
    if (f.type === 'select') {
      inp = h('select', { class: 'inp' }, f.options.map((o) => h('option', { value: o[0], text: o[1], selected: String(o[0]) === String(v) })))
      inp.addEventListener('change', () => {
        vals[f.key] = typeof f.options[0][0] === 'number' ? Number(inp.value) : inp.value
        fire(f.key)
      })
    } else if (f.type === 'check') {
      inp = h('input', { type: 'checkbox', checked: !!v })
      inp.addEventListener('change', () => {
        vals[f.key] = inp.checked
        fire(f.key)
      })
    } else if (f.type === 'range') {
      const num = h('span', { class: 'range-val', text: fmtNum(v, f) })
      const r = h('input', { type: 'range', min: f.min, max: f.max, step: f.step || 1, value: v })
      r.addEventListener('input', () => {
        vals[f.key] = Number(r.value)
        num.textContent = fmtNum(vals[f.key], f)
        fire(f.key)
      })
      r.addEventListener('dblclick', () => {
        if (f.value === undefined) return
        r.value = f.value
        vals[f.key] = f.value
        num.textContent = fmtNum(f.value, f)
        fire(f.key)
      })
      inp = h('span', { class: 'range' }, r, num)
      inp.setValue = (x) => {
        r.value = x
        num.textContent = fmtNum(x, f)
      }
    } else if (f.type === 'color') {
      inp = h('input', { type: 'color', class: 'inp-color', value: v || '#000000' })
      inp.addEventListener('input', () => {
        vals[f.key] = inp.value
        fire(f.key)
      })
    } else if (f.type === 'textarea') {
      inp = h('textarea', { class: 'inp wide', rows: f.rows || 3, placeholder: f.placeholder || '' })
      inp.value = v == null ? '' : v
      inp.addEventListener('input', () => {
        vals[f.key] = inp.value
        fire(f.key)
      })
    } else if (f.type === 'radio') {
      inp = h(
        'span',
        { class: 'seg' },
        f.options.map((o) =>
          h('button', {
            class: 'seg-btn' + (String(o[0]) === String(v) ? ' on' : ''),
            text: o[1],
            type: 'button',
            onclick: (e) => {
              vals[f.key] = o[0]
              ;[...inp.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget))
              fire(f.key)
            }
          })
        )
      )
    } else {
      const isNum = f.type === 'number'
      inp = h('input', { type: isNum ? 'number' : 'text', class: 'inp' + (f.wide ? ' wide' : ''), min: f.min, max: f.max, step: f.step, placeholder: f.placeholder || '' })
      inp.value = v == null ? '' : v
      inp.addEventListener('input', () => {
        vals[f.key] = isNum ? (inp.value === '' ? null : Number(inp.value)) : inp.value
        fire(f.key)
      })
    }
    inputs[f.key] = inp
    const row = h('label', { class: 'form-row' + (f.type === 'check' ? ' check' : '') + (f.type === 'textarea' || f.block ? ' block' : '') })
    if (f.type === 'check') {
      row.appendChild(inp)
      row.appendChild(h('span', { text: f.label }))
    } else {
      row.appendChild(h('span', { class: 'form-label', text: f.label }))
      row.appendChild(inp)
      if (f.unit && f.type !== 'range') row.appendChild(h('span', { class: 'unit', text: f.unit }))
    }
    if (f.hint) row.appendChild(h('span', { class: 'form-hint', text: f.hint }))
    row.dataset.key = f.key
    el.appendChild(row)
  }
  return {
    el,
    get: () => Object.assign({}, vals),
    set(k, v) {
      vals[k] = v
      const inp = inputs[k]
      if (!inp) return
      if (inp.setValue) inp.setValue(v)
      else if (inp.type === 'checkbox') inp.checked = !!v
      else inp.value = v
    },
    show(k, visible) {
      const row = el.querySelector(`[data-key="${k}"]`)
      if (row) row.hidden = !visible
    },
    on(fn) {
      subs.push(fn)
    },
    input: (k) => inputs[k]
  }
}
function fmtNum(v, f) {
  if (f.fmt) return f.fmt(v)
  const d = f.step && f.step < 1 ? Math.min(3, String(f.step).split('.')[1]?.length || 2) : 0
  return Number(v).toFixed(d) + (f.unit || '')
}

/* ---------------- 菜单 ---------------- */

/** items: [{ label, icon, key, run, disabled, checked } | '-' | { label, items }] */
export function menu(anchor, items, opts = {}) {
  closeMenus()
  const el = h('div', { class: 'pop menu' })
  const build = (list, host) => {
    for (const it of list) {
      if (!it) continue
      if (it === '-') {
        host.appendChild(h('div', { class: 'menu-sep' }))
        continue
      }
      if (it.header) {
        host.appendChild(h('div', { class: 'menu-head', text: it.header }))
        continue
      }
      const row = h(
        'button',
        { class: 'menu-item' + (it.checked ? ' checked' : ''), disabled: !!it.disabled },
        h('span', { class: 'menu-ico', html: it.checked ? I.check : it.icon || '' }),
        h('span', { class: 'menu-label', text: it.label }),
        h('span', { class: 'menu-key', text: it.key || (it.items ? '›' : '') })
      )
      if (it.items) {
        const sub = h('div', { class: 'pop menu sub' })
        build(it.items, sub)
        row.appendChild(sub)
        row.classList.add('has-sub')
      } else
        row.addEventListener('click', (e) => {
          e.stopPropagation()
          closeMenus()
          it.run && it.run()
        })
      host.appendChild(row)
    }
  }
  build(items, el)
  document.body.appendChild(el)
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y, top: anchor.y, right: anchor.x }
  let x = opts.right ? r.right - el.offsetWidth : r.left
  let y = r.bottom + 2
  if (x + el.offsetWidth > innerWidth - 4) x = innerWidth - el.offsetWidth - 4
  if (y + el.offsetHeight > innerHeight - 4) y = Math.max(4, (r.top || y) - el.offsetHeight - 2)
  el.style.left = Math.max(4, x) + 'px'
  el.style.top = y + 'px'
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', esc, true)
  })
  function outside(e) {
    if (!el.contains(e.target)) closeMenus()
  }
  function esc(e) {
    if (e.key === 'Escape') {
      e.stopPropagation()
      closeMenus()
    }
  }
  el._cleanup = () => {
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('keydown', esc, true)
  }
  return el
}
export function closeMenus() {
  document.querySelectorAll('.pop.menu:not(.sub)').forEach((m) => {
    m._cleanup && m._cleanup()
    m.remove()
  })
}

/* ---------------- 文件 ---------------- */

export function download(name, data) {
  // 走 IDE 的另存为对话框
  return studio.exportFile(name, data)
}

export async function copyText(text) {
  try {
    if (studio.has && studio.has('clipboard.writeText')) await studio.clipboard.writeText(text)
    else await navigator.clipboard.writeText(text)
    toast(t('已复制', 'Copied'))
  } catch (e) {
    toast(t('复制失败：', 'Copy failed: ') + e.message)
  }
}

export async function copyImage(c) {
  try {
    const blob = await canvasBlob(c, 'image/png')
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    toast(t('图片已复制到剪贴板', 'Image copied to clipboard'))
  } catch (e) {
    toast(t('无法写入剪贴板：', 'Cannot write to clipboard: ') + e.message)
  }
}

/** 工作区里写文件（不是当前文件需要 workspace-write 权限） */
export async function writeWs(path, data) {
  if (data instanceof Blob) data = await data.arrayBuffer()
  return studio.fs.write(path, data)
}
