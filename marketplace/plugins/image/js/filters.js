/**
 * 像素处理（纯函数，主线程和 worker 都能用）：调色、曲线、色阶、HSL、色彩平衡、LUT、模糊、锐化、降噪、晕影、颗粒…
 * 都直接修改传入的 ImageData。
 */

export const ADJUST_DEFAULTS = {
  exposure: 0, // -100..100（±2 档）
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  hue: 0, // -180..180
  saturation: 0,
  vibrance: 0,
  sharpen: 0, // 0..100
  clarity: 0, // -100..100
  blur: 0, // 半径 0..50
  denoise: 0, // 0..100
  vignette: 0, // -100..100
  grain: 0, // 0..100
  fade: 0 // 0..100：提升黑场
}

export function isDefault(p) {
  if (!p) return true
  for (const k in ADJUST_DEFAULTS) if (p[k] && p[k] !== ADJUST_DEFAULTS[k]) return false
  if (p.curves && Object.values(p.curves).some((c) => c && !identityCurve(c))) return false
  if (p.levels && !identityLevels(p.levels)) return false
  if (p.hsl && Object.values(p.hsl).some((b) => b && (b.h || b.s || b.l))) return false
  if (p.balance && Object.values(p.balance).some((b) => b && b.some((v) => v))) return false
  if (p.lut || p.mono || p.sepia || p.invert || p.threshold != null || p.posterize) return false
  return true
}
function identityCurve(pts) {
  return !pts || pts.every(([x, y]) => Math.abs(x - y) < 0.5)
}
function identityLevels(l) {
  return (l.inBlack || 0) === 0 && (l.inWhite ?? 255) === 255 && (l.gamma ?? 1) === 1 && (l.outBlack || 0) === 0 && (l.outWhite ?? 255) === 255
}

const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v)

/* ---------------- 曲线插值（单调三次） ---------------- */

export function curveLut(points) {
  const lut = new Uint8ClampedArray(256)
  if (!points || points.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i
    return lut
  }
  const p = points.slice().sort((a, b) => a[0] - b[0])
  const n = p.length
  const xs = p.map((q) => q[0])
  const ys = p.map((q) => q[1])
  // Fritsch–Carlson 单调插值，曲线不会过冲
  const d = []
  const m = new Array(n)
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1))
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const s = a * a + b * b
    if (s > 9) {
      const tt = 3 / Math.sqrt(s)
      m[i] = tt * a * d[i]
      m[i + 1] = tt * b * d[i]
    }
  }
  let k = 0
  for (let x = 0; x < 256; x++) {
    if (x <= xs[0]) {
      lut[x] = ys[0]
      continue
    }
    if (x >= xs[n - 1]) {
      lut[x] = ys[n - 1]
      continue
    }
    while (k < n - 2 && x > xs[k + 1]) k++
    const h = xs[k + 1] - xs[k]
    const tt = (x - xs[k]) / h
    const t2 = tt * tt
    const t3 = t2 * tt
    lut[x] = clamp8((2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + tt) * h * m[k] + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * m[k + 1])
  }
  return lut
}

/* ---------------- 色调 LUT（每个通道 256 项） ---------------- */

function toneLuts(p) {
  const L = [new Float32Array(256), new Float32Array(256), new Float32Array(256)]
  const exp = Math.pow(2, (p.exposure || 0) / 50)
  const br = (p.brightness || 0) * 1.0
  const ct = p.contrast || 0
  const cf = ct >= 0 ? 1 + ct / 50 : 1 + ct / 110
  const lv = p.levels || {}
  const inB = lv.inBlack || 0
  const inW = lv.inWhite ?? 255
  const gam = lv.gamma ?? 1
  const outB = lv.outBlack || 0
  const outW = lv.outWhite ?? 255
  const whites = (p.whites || 0) / 100
  const blacks = (p.blacks || 0) / 100
  const fade = (p.fade || 0) / 100
  const cur = p.curves || {}
  const cAll = cur.rgb ? curveLut(cur.rgb) : null
  const cCh = [cur.r, cur.g, cur.b].map((c) => (c && !identityCurve(c) ? curveLut(c) : null))
  for (let ch = 0; ch < 3; ch++)
    for (let i = 0; i < 256; i++) {
      let v = i / 255
      // 色阶
      v = (i - inB) / Math.max(1, inW - inB)
      v = v < 0 ? 0 : v > 1 ? 1 : v
      v = Math.pow(v, 1 / gam)
      v = (outB + v * (outW - outB)) / 255
      // 曝光（线性空间近似）
      if (exp !== 1) v = Math.pow(Math.min(1, Math.pow(v, 2.2) * exp), 1 / 2.2)
      // 白色 / 黑色：端点附近拉伸
      if (whites) v = v + whites * 0.35 * Math.pow(v, 3)
      if (blacks) v = v + blacks * 0.35 * Math.pow(1 - v, 3)
      // 亮度：中间调抬升（不剪切）
      if (br) v = br > 0 ? v + (br / 100) * 0.5 * (1 - v) * Math.sqrt(v) * 1.5 : v * (1 + br / 160)
      // 对比度：围绕 0.5 的 S 曲线
      if (ct) v = 0.5 + (v - 0.5) * cf
      if (fade) v = fade * 0.18 + v * (1 - fade * 0.18)
      v = v < 0 ? 0 : v > 1 ? 1 : v
      let o = v * 255
      if (cAll) o = cAll[Math.round(o)]
      if (cCh[ch]) o = cCh[ch][Math.round(clamp8(o))]
      L[ch][i] = o
    }
  return L
}

/* ---------------- 颜色空间 ---------------- */

function rgb2hsl(r, g, b, out) {
  const mx = r > g ? (r > b ? r : b) : g > b ? g : b
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b
  const l = (mx + mn) / 2
  let h = 0
  let s = 0
  if (mx !== mn) {
    const d = mx - mn
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0)
    else if (mx === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h /= 6
  }
  out[0] = h
  out[1] = s
  out[2] = l
}
function hue2rgb(p, q, tt) {
  if (tt < 0) tt += 1
  if (tt > 1) tt -= 1
  if (tt < 1 / 6) return p + (q - p) * 6 * tt
  if (tt < 1 / 2) return q
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
  return p
}
function hsl2rgb(h, s, l, out) {
  if (s === 0) {
    out[0] = out[1] = out[2] = l
    return
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  out[0] = hue2rgb(p, q, h + 1 / 3)
  out[1] = hue2rgb(p, q, h)
  out[2] = hue2rgb(p, q, h - 1 / 3)
}

// HSL 分色：8 个色带的中心色相（度）
export const HSL_BANDS = [
  ['red', 0, ['红', 'Red'], '#e5534b'],
  ['orange', 30, ['橙', 'Orange'], '#f0883e'],
  ['yellow', 60, ['黄', 'Yellow'], '#e3c84f'],
  ['green', 120, ['绿', 'Green'], '#57ab5a'],
  ['aqua', 180, ['青', 'Aqua'], '#39c5cf'],
  ['blue', 225, ['蓝', 'Blue'], '#4f8ff7'],
  ['purple', 270, ['紫', 'Purple'], '#a371f7'],
  ['magenta', 315, ['洋红', 'Magenta'], '#db61a2']
]
function bandWeights(hDeg, w) {
  for (let i = 0; i < 8; i++) {
    let d = Math.abs(hDeg - HSL_BANDS[i][1])
    if (d > 180) d = 360 - d
    const width = i === 0 || i === 1 || i === 2 ? 30 : 45
    w[i] = d >= width ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * d) / width)
  }
}

/* ---------------- 3D LUT ---------------- */

export function parseCube(text) {
  let size = 0
  let min = [0, 0, 0]
  let max = [1, 1, 1]
  const vals = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line[0] === '#') continue
    const parts = line.split(/\s+/)
    if (parts[0] === 'LUT_3D_SIZE') size = parseInt(parts[1])
    else if (parts[0] === 'DOMAIN_MIN') min = parts.slice(1, 4).map(Number)
    else if (parts[0] === 'DOMAIN_MAX') max = parts.slice(1, 4).map(Number)
    else if (/^[-\d.]/.test(parts[0]) && parts.length >= 3) vals.push(+parts[0], +parts[1], +parts[2])
  }
  if (!size || vals.length < size * size * size * 3) throw new Error('Invalid .cube LUT (only 3D LUTs are supported)')
  return { size, min, max, data: Float32Array.from(vals.slice(0, size * size * size * 3)) }
}
function applyLut3d(d, lut, amount) {
  const { size, data, min, max } = lut
  const n = size - 1
  const idx = (r, g, b) => (r + g * size + b * size * size) * 3
  for (let i = 0; i < d.length; i += 4) {
    const fr = ((d[i] / 255 - min[0]) / (max[0] - min[0])) * n
    const fg = ((d[i + 1] / 255 - min[1]) / (max[1] - min[1])) * n
    const fb = ((d[i + 2] / 255 - min[2]) / (max[2] - min[2])) * n
    const r0 = Math.max(0, Math.min(n, Math.floor(fr)))
    const g0 = Math.max(0, Math.min(n, Math.floor(fg)))
    const b0 = Math.max(0, Math.min(n, Math.floor(fb)))
    const r1 = Math.min(n, r0 + 1)
    const g1 = Math.min(n, g0 + 1)
    const b1 = Math.min(n, b0 + 1)
    const dr = fr - r0
    const dg = fg - g0
    const db = fb - b0
    for (let c = 0; c < 3; c++) {
      const c000 = data[idx(r0, g0, b0) + c]
      const c100 = data[idx(r1, g0, b0) + c]
      const c010 = data[idx(r0, g1, b0) + c]
      const c110 = data[idx(r1, g1, b0) + c]
      const c001 = data[idx(r0, g0, b1) + c]
      const c101 = data[idx(r1, g0, b1) + c]
      const c011 = data[idx(r0, g1, b1) + c]
      const c111 = data[idx(r1, g1, b1) + c]
      const c00 = c000 + (c100 - c000) * dr
      const c10 = c010 + (c110 - c010) * dr
      const c01 = c001 + (c101 - c001) * dr
      const c11 = c011 + (c111 - c011) * dr
      const c0 = c00 + (c10 - c00) * dg
      const c1 = c01 + (c11 - c01) * dg
      const v = (c0 + (c1 - c0) * db) * 255
      d[i + c] = d[i + c] + (v - d[i + c]) * amount
    }
  }
}

/* ---------------- 模糊（3 次盒式模糊 ≈ 高斯） ---------------- */

function boxesForGauss(sigma, n) {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1)
  let wl = Math.floor(wIdeal)
  if (wl % 2 === 0) wl--
  const wu = wl + 2
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4)
  const m = Math.round(mIdeal)
  const sizes = []
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu)
  return sizes
}
function boxH(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1)
  for (let i = 0; i < h; i++) {
    let ti = i * w
    let li = ti
    let ri = ti + r
    const fv = src[ti]
    const lv = src[ti + w - 1]
    let val = (r + 1) * fv
    for (let j = 0; j < r; j++) val += src[ti + Math.min(j, w - 1)]
    for (let j = 0; j <= r; j++) {
      val += src[Math.min(ri++, ti + w - 1)] - fv
      dst[ti++] = val * iarr
    }
    for (let j = r + 1; j < w - r; j++) {
      val += src[ri++] - src[li++]
      dst[ti++] = val * iarr
    }
    for (let j = Math.max(w - r, r + 1); j < w; j++) {
      val += lv - src[li++]
      dst[ti++] = val * iarr
    }
  }
}
function boxV(src, dst, w, h, r) {
  const iarr = 1 / (r + r + 1)
  for (let i = 0; i < w; i++) {
    let ti = i
    let li = ti
    let ri = ti + r * w
    const fv = src[ti]
    const lv = src[ti + w * (h - 1)]
    let val = (r + 1) * fv
    for (let j = 0; j < r; j++) val += src[ti + Math.min(j, h - 1) * w]
    for (let j = 0; j <= r; j++) {
      val += src[Math.min(ri, ti + w * (h - 1))] - fv
      ri += w
      dst[ti] = val * iarr
      ti += w
    }
    for (let j = r + 1; j < h - r; j++) {
      val += src[ri] - src[li]
      ri += w
      li += w
      dst[ti] = val * iarr
      ti += w
    }
    for (let j = Math.max(h - r, r + 1); j < h; j++) {
      val += lv - src[li]
      li += w
      dst[ti] = val * iarr
      ti += w
    }
  }
}
/** 单通道 Float32 高斯模糊（就地） */
export function blurChannel(ch, w, h, sigma) {
  if (sigma <= 0.3) return ch
  const tmp = new Float32Array(ch.length)
  for (const b of boxesForGauss(sigma, 3)) {
    const r = Math.min((b - 1) / 2, Math.floor(Math.min(w, h) / 2) - 1)
    if (r < 1) continue
    boxH(ch, tmp, w, h, r)
    boxV(tmp, ch, w, h, r)
  }
  return ch
}
function split(img, withAlpha) {
  const n = img.width * img.height
  const d = img.data
  const chs = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]
  if (withAlpha) chs.push(new Float32Array(n))
  for (let i = 0; i < n; i++) {
    // 预乘 alpha，透明边缘不会带出黑边
    const a = withAlpha ? d[i * 4 + 3] / 255 : 1
    chs[0][i] = d[i * 4] * a
    chs[1][i] = d[i * 4 + 1] * a
    chs[2][i] = d[i * 4 + 2] * a
    if (withAlpha) chs[3][i] = d[i * 4 + 3]
  }
  return chs
}
function hasAlpha(img) {
  const d = img.data
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true
  return false
}
export function gaussianBlur(img, sigma) {
  if (sigma <= 0.3) return img
  const w = img.width
  const h = img.height
  const alpha = hasAlpha(img)
  const chs = split(img, alpha)
  chs.forEach((c) => blurChannel(c, w, h, sigma))
  const d = img.data
  for (let i = 0; i < w * h; i++) {
    const a = alpha ? chs[3][i] : 255
    const k = alpha ? (a > 0 ? 255 / a : 0) : 1
    d[i * 4] = chs[0][i] * k
    d[i * 4 + 1] = chs[1][i] * k
    d[i * 4 + 2] = chs[2][i] * k
    if (alpha) d[i * 4 + 3] = a
  }
  return img
}

/** 亮度通道（0..255，Float32） */
function luma(img) {
  const n = img.width * img.height
  const d = img.data
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
  return y
}

/** USM 锐化：amount 0..3，radius 像素，threshold 0..255 */
export function unsharp(img, amount, radius, threshold = 0) {
  const w = img.width
  const h = img.height
  const y = luma(img)
  const b = blurChannel(Float32Array.from(y), w, h, radius)
  const d = img.data
  for (let i = 0; i < w * h; i++) {
    const diff = y[i] - b[i]
    if (Math.abs(diff) < threshold) continue
    const add = diff * amount
    d[i * 4] = clamp8(d[i * 4] + add)
    d[i * 4 + 1] = clamp8(d[i * 4 + 1] + add)
    d[i * 4 + 2] = clamp8(d[i * 4 + 2] + add)
  }
  return img
}

/** 引导滤波（自引导）降噪：保边平滑。strength 0..100 */
export function denoise(img, strength) {
  if (strength <= 0) return img
  const w = img.width
  const h = img.height
  const r = Math.max(1, Math.round(1 + strength / 25))
  const eps = Math.pow(strength / 100, 2) * 900 + 10
  const d = img.data
  const n = w * h
  const box = (src) => {
    const a = Float32Array.from(src)
    const tmp = new Float32Array(n)
    boxH(a, tmp, w, h, r)
    boxV(tmp, a, w, h, r)
    return a
  }
  for (let c = 0; c < 3; c++) {
    const I = new Float32Array(n)
    for (let i = 0; i < n; i++) I[i] = d[i * 4 + c]
    const mean = box(I)
    const sq = new Float32Array(n)
    for (let i = 0; i < n; i++) sq[i] = I[i] * I[i]
    const meanSq = box(sq)
    const A = new Float32Array(n)
    const B = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const v = meanSq[i] - mean[i] * mean[i]
      A[i] = v / (v + eps)
      B[i] = mean[i] - A[i] * mean[i]
    }
    const mA = box(A)
    const mB = box(B)
    for (let i = 0; i < n; i++) d[i * 4 + c] = clamp8(mA[i] * I[i] + mB[i])
  }
  return img
}

/** 中值滤波（3×3），去椒盐噪点 */
export function median3(img) {
  const w = img.width
  const h = img.height
  const src = new Uint8ClampedArray(img.data)
  const d = img.data
  const win = new Array(9)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++)
      for (let c = 0; c < 3; c++) {
        let k = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) win[k++] = src[((y + dy) * w + x + dx) * 4 + c]
        win.sort((a, b) => a - b)
        d[(y * w + x) * 4 + c] = win[4]
      }
  return img
}

/* ---------------- 主函数 ---------------- */

const pseudoRandom = (seed) => {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

export function applyAdjust(img, p) {
  if (!p || isDefault(p)) return img
  const w = img.width
  const h = img.height
  const d = img.data
  const n = w * h

  // 空间滤波放在调色前：降噪、模糊
  if (p.denoise) denoise(img, p.denoise)
  if (p.blur) gaussianBlur(img, p.blur / 2)

  const L = toneLuts(p)
  const hl = (p.highlights || 0) / 100
  const sh = (p.shadows || 0) / 100
  const temp = (p.temperature || 0) / 100
  const tint = (p.tint || 0) / 100
  const sat = (p.saturation || 0) / 100
  const vib = (p.vibrance || 0) / 100
  const hueShift = (p.hue || 0) / 360
  const hsl = p.hsl && Object.values(p.hsl).some((b) => b && (b.h || b.s || b.l)) ? HSL_BANDS.map((b) => p.hsl[b[0]] || { h: 0, s: 0, l: 0 }) : null
  const bal = p.balance && Object.values(p.balance).some((b) => b && b.some((v) => v)) ? p.balance : null
  const needHsl = hsl || sat || vib || hueShift
  const tmp = [0, 0, 0]
  const rgb = [0, 0, 0]
  const bw = new Float32Array(8)
  // 色温：暖 = 加红减蓝
  const kr = 1 + temp * 0.18 + tint * 0.06
  const kg = 1 - tint * 0.12
  const kb = 1 - temp * 0.22 + tint * 0.06

  // 阴影 / 高光需要局部亮度（模糊后的亮度），效果更自然
  let localY = null
  if (hl || sh) {
    localY = blurChannel(luma(img), w, h, Math.max(2, Math.min(w, h) / 60))
  }

  for (let i = 0; i < n; i++) {
    const o = i * 4
    let r = L[0][d[o]]
    let g = L[1][d[o + 1]]
    let b = L[2][d[o + 2]]
    if (localY) {
      const ly = localY[i] / 255
      // 阴影：暗处提亮；高光：亮处压暗
      const sw = sh * Math.pow(1 - ly, 2) * 90
      const hw = hl * Math.pow(ly, 2) * 90
      r += sw + hw
      g += sw + hw
      b += sw + hw
    }
    if (temp || tint) {
      r *= kr
      g *= kg
      b *= kb
    }
    if (bal) {
      const y = (0.299 * r + 0.587 * g + 0.114 * b) / 255
      const ws = Math.max(0, 1 - y * 2.5)
      const wh = Math.max(0, y * 2.5 - 1.5)
      const wm = 1 - ws - wh
      for (const [k, wt] of [
        ['shadows', ws],
        ['mids', wm],
        ['highlights', wh]
      ]) {
        const v = bal[k]
        if (!v || !wt) continue
        r += v[0] * 0.6 * wt
        g += v[1] * 0.6 * wt
        b += v[2] * 0.6 * wt
      }
    }
    if (needHsl) {
      rgb2hsl(clamp8(r) / 255, clamp8(g) / 255, clamp8(b) / 255, tmp)
      let hh = tmp[0]
      let s = tmp[1]
      let l = tmp[2]
      if (hsl) {
        bandWeights(hh * 360, bw)
        let dh = 0
        let ds = 0
        let dl = 0
        for (let k = 0; k < 8; k++) {
          if (!bw[k]) continue
          dh += bw[k] * (hsl[k].h || 0)
          ds += bw[k] * (hsl[k].s || 0)
          dl += bw[k] * (hsl[k].l || 0)
        }
        hh += dh / 360
        s = s * (1 + ds / 100)
        l = l + (dl / 100) * 0.5 * s * (dl > 0 ? 1 - l : l) * 2
      }
      if (hueShift) hh += hueShift
      if (vib) s = vib > 0 ? s * (1 + vib * (1 - s) * 1.5) : s * (1 + vib * (0.5 + s * 0.5))
      if (sat) s = s * (1 + sat)
      hh = hh - Math.floor(hh)
      s = s < 0 ? 0 : s > 1 ? 1 : s
      l = l < 0 ? 0 : l > 1 ? 1 : l
      hsl2rgb(hh, s, l, rgb)
      r = rgb[0] * 255
      g = rgb[1] * 255
      b = rgb[2] * 255
    }
    d[o] = clamp8(r)
    d[o + 1] = clamp8(g)
    d[o + 2] = clamp8(b)
  }

  if (p.lut) applyLut3d(d, p.lut, p.lutAmount == null ? 1 : p.lutAmount)
  if (p.mono) grayscale(img, p.mono === true ? null : p.mono)
  if (p.sepia) sepia(img, p.sepia)
  if (p.invert) invert(img)
  if (p.posterize) posterize(img, p.posterize)
  if (p.threshold != null) threshold(img, p.threshold)

  if (p.clarity) {
    // 大半径 USM，只作用于中间调
    const y = luma(img)
    const bl = blurChannel(Float32Array.from(y), w, h, Math.max(4, Math.min(w, h) / 80))
    const k = p.clarity / 100
    for (let i = 0; i < n; i++) {
      const yy = y[i] / 255
      const mid = 1 - Math.pow(2 * yy - 1, 2)
      const add = (y[i] - bl[i]) * k * mid * 0.9
      d[i * 4] = clamp8(d[i * 4] + add)
      d[i * 4 + 1] = clamp8(d[i * 4 + 1] + add)
      d[i * 4 + 2] = clamp8(d[i * 4 + 2] + add)
    }
  }
  if (p.sharpen) unsharp(img, (p.sharpen / 100) * 1.6, Math.max(0.8, Math.min(w, h) / 1500), 2)

  if (p.vignette) {
    const v = p.vignette / 100
    const cx = w / 2
    const cy = h / 2
    const maxd = Math.hypot(cx, cy)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const dd = Math.hypot(x - cx, y - cy) / maxd
        const f = Math.pow(Math.max(0, (dd - 0.35) / 0.65), 2)
        const o = (y * w + x) * 4
        if (v > 0) {
          const k = 1 - f * v * 0.85
          d[o] *= k
          d[o + 1] *= k
          d[o + 2] *= k
        } else {
          const k = -v * f * 0.85
          d[o] += (255 - d[o]) * k
          d[o + 1] += (255 - d[o + 1]) * k
          d[o + 2] += (255 - d[o + 2]) * k
        }
      }
  }
  if (p.grain) {
    const rnd = pseudoRandom(1234567)
    const a = (p.grain / 100) * 42
    for (let i = 0; i < n; i++) {
      const g = (rnd() + rnd() + rnd() - 1.5) * a
      const o = i * 4
      d[o] = clamp8(d[o] + g)
      d[o + 1] = clamp8(d[o + 1] + g)
      d[o + 2] = clamp8(d[o + 2] + g)
    }
  }
  return img
}

/* ---------------- 单项滤镜 ---------------- */

/** mix: { r, g, b } 通道混合权重（黑白滤镜） */
export function grayscale(img, mix) {
  const d = img.data
  const wr = mix ? mix.r : 0.299
  const wg = mix ? mix.g : 0.587
  const wb = mix ? mix.b : 0.114
  for (let i = 0; i < d.length; i += 4) {
    const y = clamp8(d[i] * wr + d[i + 1] * wg + d[i + 2] * wb)
    d[i] = d[i + 1] = d[i + 2] = y
  }
  return img
}
export function sepia(img, amount = 1) {
  const d = img.data
  const a = amount === true ? 1 : amount
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    d[i] = r + (clamp8(r * 0.393 + g * 0.769 + b * 0.189) - r) * a
    d[i + 1] = g + (clamp8(r * 0.349 + g * 0.686 + b * 0.168) - g) * a
    d[i + 2] = b + (clamp8(r * 0.272 + g * 0.534 + b * 0.131) - b) * a
  }
  return img
}
export function invert(img) {
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 255 - d[i]
    d[i + 1] = 255 - d[i + 1]
    d[i + 2] = 255 - d[i + 2]
  }
  return img
}
export function threshold(img, level = 128) {
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    d[i] = d[i + 1] = d[i + 2] = y >= level ? 255 : 0
  }
  return img
}
export function posterize(img, levels = 4) {
  const d = img.data
  const n = Math.max(2, levels)
  const step = 255 / (n - 1)
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.round(d[i] / step) * step
    d[i + 1] = Math.round(d[i + 1] / step) * step
    d[i + 2] = Math.round(d[i + 2] / step) * step
  }
  return img
}

/** 马赛克：size 像素格；rect 限定区域 */
export function pixelate(img, size, rect) {
  const w = img.width
  const h = img.height
  const d = img.data
  const x0 = rect ? Math.max(0, Math.floor(rect.x)) : 0
  const y0 = rect ? Math.max(0, Math.floor(rect.y)) : 0
  const x1 = rect ? Math.min(w, Math.ceil(rect.x + rect.w)) : w
  const y1 = rect ? Math.min(h, Math.ceil(rect.y + rect.h)) : h
  size = Math.max(2, Math.round(size))
  for (let by = y0; by < y1; by += size)
    for (let bx = x0; bx < x1; bx += size) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let c = 0
      const ex = Math.min(x1, bx + size)
      const ey = Math.min(y1, by + size)
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const o = (y * w + x) * 4
          r += d[o]
          g += d[o + 1]
          b += d[o + 2]
          a += d[o + 3]
          c++
        }
      r /= c
      g /= c
      b /= c
      a /= c
      for (let y = by; y < ey; y++)
        for (let x = bx; x < ex; x++) {
          const o = (y * w + x) * 4
          d[o] = r
          d[o + 1] = g
          d[o + 2] = b
          d[o + 3] = a
        }
    }
  return img
}

/** 动感模糊：沿角度方向平均 */
export function motionBlur(img, angleDeg, dist) {
  const w = img.width
  const h = img.height
  const src = new Uint8ClampedArray(img.data)
  const d = img.data
  const steps = Math.max(2, Math.round(dist))
  const ax = Math.cos((angleDeg * Math.PI) / 180)
  const ay = Math.sin((angleDeg * Math.PI) / 180)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let c = 0
      for (let s = -steps / 2; s <= steps / 2; s++) {
        const sx = Math.round(x + ax * s)
        const sy = Math.round(y + ay * s)
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue
        const o = (sy * w + sx) * 4
        r += src[o]
        g += src[o + 1]
        b += src[o + 2]
        a += src[o + 3]
        c++
      }
      const o = (y * w + x) * 4
      d[o] = r / c
      d[o + 1] = g / c
      d[o + 2] = b / c
      d[o + 3] = a / c
    }
  return img
}

/** 径向（缩放）模糊：从 (cx, cy) 向外 */
export function radialBlur(img, cx, cy, amount) {
  const w = img.width
  const h = img.height
  const src = new Uint8ClampedArray(img.data)
  const d = img.data
  const steps = 16
  const k = amount / 100 / 4
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let s = 0; s < steps; s++) {
        const f = 1 - (k * s) / steps
        const sx = Math.min(w - 1, Math.max(0, Math.round(cx + (x - cx) * f)))
        const sy = Math.min(h - 1, Math.max(0, Math.round(cy + (y - cy) * f)))
        const o = (sy * w + sx) * 4
        r += src[o]
        g += src[o + 1]
        b += src[o + 2]
        a += src[o + 3]
      }
      const o = (y * w + x) * 4
      d[o] = r / steps
      d[o + 1] = g / steps
      d[o + 2] = b / steps
      d[o + 3] = a / steps
    }
  return img
}

/** 浮雕 / 边缘检测 */
export function convolve(img, kernel, divisor = 1, offset = 0) {
  const w = img.width
  const h = img.height
  const src = new Uint8ClampedArray(img.data)
  const d = img.data
  const k = Math.sqrt(kernel.length) | 0
  const half = k >> 1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0
      let g = 0
      let b = 0
      for (let ky = 0; ky < k; ky++)
        for (let kx = 0; kx < k; kx++) {
          const sx = Math.min(w - 1, Math.max(0, x + kx - half))
          const sy = Math.min(h - 1, Math.max(0, y + ky - half))
          const o = (sy * w + sx) * 4
          const kv = kernel[ky * k + kx]
          r += src[o] * kv
          g += src[o + 1] * kv
          b += src[o + 2] * kv
        }
      const o = (y * w + x) * 4
      d[o] = clamp8(r / divisor + offset)
      d[o + 1] = clamp8(g / divisor + offset)
      d[o + 2] = clamp8(b / divisor + offset)
    }
  return img
}
export const KERNELS = {
  emboss: [[-2, -1, 0, -1, 1, 1, 0, 1, 2], 1, 0],
  edges: [[-1, -1, -1, -1, 8, -1, -1, -1, -1], 1, 0],
  sharpenStrong: [[0, -1, 0, -1, 5, -1, 0, -1, 0], 1, 0]
}

/* ---------------- 分析 ---------------- */

export function histogram(img, step = 1) {
  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const l = new Uint32Array(256)
  const d = img.data
  const s = Math.max(1, step) * 4
  for (let i = 0; i < d.length; i += s) {
    if (d[i + 3] === 0) continue
    r[d[i]]++
    g[d[i + 1]]++
    b[d[i + 2]]++
    l[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++
  }
  return { r, g, b, l }
}

/** 自动增强：根据直方图给出色阶 / 白平衡 / 饱和度参数 */
export function autoParams(img) {
  const hst = histogram(img, Math.max(1, Math.floor((img.width * img.height) / 400000)))
  const total = hst.l.reduce((a, b) => a + b, 0) || 1
  const pct = (arr, p) => {
    let acc = 0
    for (let i = 0; i < 256; i++) {
      acc += arr[i]
      if (acc >= total * p) return i
    }
    return 255
  }
  const lo = pct(hst.l, 0.005)
  const hi = pct(hst.l, 0.995)
  const mean = (arr) => {
    let s = 0
    for (let i = 0; i < 256; i++) s += arr[i] * i
    return s / total
  }
  const mr = mean(hst.r)
  const mg = mean(hst.g)
  const mb = mean(hst.b)
  const mid = (mr + mg + mb) / 3
  // 灰世界白平衡（只纠正一部分，避免过头）
  const temperature = Math.max(-40, Math.min(40, ((mb - mr) / Math.max(1, mid)) * 120))
  const tint = Math.max(-30, Math.min(30, ((mg - (mr + mb) / 2) / Math.max(1, mid)) * -120))
  const ml = mean(hst.l)
  const gamma = Math.max(0.6, Math.min(1.6, Math.log(0.5) / Math.log(Math.max(0.05, Math.min(0.95, (ml - lo) / Math.max(1, hi - lo))))))
  return {
    levels: { inBlack: Math.min(60, lo), inWhite: Math.max(195, hi), gamma: +gamma.toFixed(2), outBlack: 0, outWhite: 255 },
    temperature: Math.round(temperature),
    tint: Math.round(tint),
    vibrance: 18,
    clarity: 8
  }
}

/** 估计倾斜角度（度）：对边缘做投影，找让水平投影最“尖”的角度 */
export function estimateSkew(img) {
  const w = img.width
  const h = img.height
  const y = luma(img)
  // Sobel 垂直梯度的强边缘点
  const pts = []
  for (let j = 1; j < h - 1; j += 1)
    for (let i = 1; i < w - 1; i += 1) {
      const gy = y[(j + 1) * w + i] - y[(j - 1) * w + i]
      const gx = y[j * w + i + 1] - y[j * w + i - 1]
      if (Math.abs(gy) > 60 && Math.abs(gy) > Math.abs(gx) * 1.5) pts.push(i, j)
    }
  if (pts.length < 40) return 0
  let best = 0
  let bestScore = -1
  const score = (deg) => {
    const a = (deg * Math.PI) / 180
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    const bins = new Float32Array(h + w)
    for (let k = 0; k < pts.length; k += 2) {
      const v = Math.round(pts[k + 1] * ca - pts[k] * sa + w / 2)
      if (v >= 0 && v < bins.length) bins[v]++
    }
    let s = 0
    for (let k = 0; k < bins.length; k++) s += bins[k] * bins[k]
    return s
  }
  for (let deg = -15; deg <= 15; deg += 0.5) {
    const s = score(deg)
    if (s > bestScore) {
      bestScore = s
      best = deg
    }
  }
  for (let deg = best - 0.5; deg <= best + 0.5; deg += 0.1) {
    const s = score(deg)
    if (s > bestScore) {
      bestScore = s
      best = deg
    }
  }
  return Math.round(best * 10) / 10
}

/* ---------------- 预设 ---------------- */

export const PRESETS = [
  { id: 'vivid', name: ['鲜艳', 'Vivid'], p: { contrast: 12, vibrance: 35, saturation: 8, clarity: 10 } },
  { id: 'bw', name: ['黑白', 'B&W'], p: { mono: true, contrast: 10 } },
  { id: 'bwhigh', name: ['高对比黑白', 'B&W contrast'], p: { mono: { r: 0.4, g: 0.45, b: 0.15 }, contrast: 45, clarity: 20 } },
  { id: 'sepia', name: ['老照片', 'Sepia'], p: { sepia: 0.9, fade: 30, vignette: 30, grain: 18 } },
  { id: 'retro', name: ['复古', 'Retro'], p: { fade: 45, temperature: 18, saturation: -18, curves: { r: [[0, 20], [128, 135], [255, 245]], b: [[0, 30], [255, 220]] }, grain: 10 } },
  { id: 'film', name: ['胶片', 'Film'], p: { contrast: 8, fade: 25, curves: { rgb: [[0, 12], [64, 58], [192, 200], [255, 248]], g: [[0, 6], [255, 250]] }, saturation: -8, grain: 14 } },
  { id: 'cool', name: ['冷调', 'Cool'], p: { temperature: -28, tint: 4, vibrance: 10 } },
  { id: 'warm', name: ['暖调', 'Warm'], p: { temperature: 28, vibrance: 8 } },
  { id: 'faded', name: ['褪色', 'Faded'], p: { fade: 55, contrast: -15, saturation: -20 } },
  { id: 'tealorange', name: ['青橙', 'Teal & orange'], p: { contrast: 15, balance: { shadows: [-20, 0, 25], highlights: [25, 5, -25] }, vibrance: 15 } },
  { id: 'japan', name: ['日系清新', 'Airy'], p: { exposure: 18, contrast: -18, highlights: -20, shadows: 25, temperature: -8, saturation: -12, fade: 18 } },
  { id: 'cyber', name: ['赛博朋克', 'Cyberpunk'], p: { contrast: 20, tint: 35, temperature: -30, saturation: 25, clarity: 15 } },
  { id: 'drama', name: ['戏剧', 'Dramatic'], p: { contrast: 35, clarity: 40, saturation: -15, vignette: 35, highlights: -25, shadows: 10 } },
  { id: 'soft', name: ['柔和', 'Soft'], p: { contrast: -20, clarity: -25, highlights: -10, fade: 10 } },
  { id: 'hdr', name: ['HDR', 'HDR'], p: { shadows: 60, highlights: -60, clarity: 45, vibrance: 25 } },
  { id: 'noir', name: ['黑色电影', 'Noir'], p: { mono: { r: 0.25, g: 0.6, b: 0.15 }, contrast: 55, vignette: 50, grain: 22 } }
]

/* ---------------- 重采样 ---------------- */

/** Lanczos3 缩放（可分离，两遍） */
export function resampleLanczos(img, nw, nh) {
  const a = 3
  const sinc = (x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
  const kern = (x) => (x > -a && x < a ? sinc(x) * sinc(x / a) : 0)
  const pass = (src, sw, sh, dw, horizontal) => {
    // horizontal: 宽 sw → dw，高 sh 不变；否则高 sw → dw（转置思路）
    const lines = horizontal ? sh : sw
    const srcLen = horizontal ? sw : sh
    const out = new Float32Array((horizontal ? dw * sh : sw * dw) * 4)
    const scale = dw / srcLen
    const support = scale < 1 ? a / scale : a
    const fs = scale < 1 ? scale : 1
    for (let i = 0; i < dw; i++) {
      const center = (i + 0.5) / scale - 0.5
      const lo = Math.max(0, Math.floor(center - support))
      const hi = Math.min(srcLen - 1, Math.ceil(center + support))
      const ws = []
      let sum = 0
      for (let j = lo; j <= hi; j++) {
        const wv = kern((j - center) * fs)
        ws.push(wv)
        sum += wv
      }
      for (let k = 0; k < ws.length; k++) ws[k] /= sum || 1
      for (let l = 0; l < lines; l++) {
        let r = 0
        let g = 0
        let b = 0
        let al = 0
        for (let j = lo; j <= hi; j++) {
          const wv = ws[j - lo]
          const si = horizontal ? (l * sw + j) * 4 : (j * sw + l) * 4
          const A = src[si + 3]
          r += src[si] * A * wv
          g += src[si + 1] * A * wv
          b += src[si + 2] * A * wv
          al += A * wv
        }
        const di = horizontal ? (l * dw + i) * 4 : (i * sw + l) * 4
        const k2 = al > 0 ? 1 / al : 0
        out[di] = r * k2
        out[di + 1] = g * k2
        out[di + 2] = b * k2
        out[di + 3] = al
      }
    }
    return out
  }
  const w = img.width
  const h = img.height
  const f1 = pass(img.data, w, h, nw, true)
  const f2 = pass(f1, nw, h, nh, false)
  const out = new ImageData(nw, nh)
  for (let i = 0; i < f2.length; i++) out.data[i] = f2[i]
  return out
}
