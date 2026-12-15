/**
 * 自己实现的格式：ICNS 读写、ICO / CUR 写、KTX / KTX2 读、KTX 写、BC1–BC3 解压、动画 WebP 封装、ZIP（只存储）
 */

/* ---------------- 字节工具 ---------------- */

function concat(parts) {
  const n = parts.reduce((s, p) => s + p.byteLength, 0)
  const out = new Uint8Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p instanceof Uint8Array ? p : new Uint8Array(p), o)
    o += p.byteLength
  }
  return out
}
const ascii = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))
function u32be(n) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}
function u32le(n) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}

/* ---------------- ICO / CUR 写 ---------------- */

/** images: [{ png: Uint8Array, w, h }]；cursor: { x, y } 热点 */
export function writeIco(images, cursor) {
  const n = images.length
  const head = new Uint8Array(6 + 16 * n)
  const dv = new DataView(head.buffer)
  dv.setUint16(2, cursor ? 2 : 1, true)
  dv.setUint16(4, n, true)
  let off = head.length
  images.forEach((im, i) => {
    const o = 6 + i * 16
    head[o] = im.w >= 256 ? 0 : im.w
    head[o + 1] = im.h >= 256 ? 0 : im.h
    if (cursor) {
      dv.setUint16(o + 4, Math.round(cursor.x * (im.w / cursor.w || 1)), true)
      dv.setUint16(o + 6, Math.round(cursor.y * (im.h / cursor.h || 1)), true)
    } else {
      dv.setUint16(o + 4, 1, true)
      dv.setUint16(o + 6, 32, true)
    }
    dv.setUint32(o + 8, im.png.byteLength, true)
    dv.setUint32(o + 12, off, true)
    off += im.png.byteLength
  })
  return concat([head, ...images.map((im) => im.png)]).buffer
}

/* ---------------- ICNS ---------------- */

// PNG / JPEG 2000 条目
const ICNS_PNG = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024, ic11: 32, ic12: 64, ic13: 256, ic14: 512, icsb: 36, icsB: 36, sb24: 24, SB24: 48 }
const ICNS_RLE = { is32: [16, 's8mk'], il32: [32, 'l8mk'], ih32: [48, 'h8mk'], it32: [128, 't8mk'] }
const ICNS_ARGB = { ic04: 16, ic05: 32 }

/** 写 ICNS：sizes 里每个尺寸一个 PNG 条目 */
export function writeIcns(pngBySize) {
  const TYPE = { 16: 'icp4', 32: 'icp5', 64: 'icp6', 128: 'ic07', 256: 'ic08', 512: 'ic09', 1024: 'ic10' }
  const parts = []
  for (const size of Object.keys(pngBySize).map(Number).sort((a, b) => a - b)) {
    const type = TYPE[size]
    if (!type) continue
    const data = pngBySize[size]
    parts.push(ascii(type), u32be(8 + data.byteLength), data)
  }
  const body = concat(parts)
  return concat([ascii('icns'), u32be(8 + body.byteLength), body]).buffer
}

function unpackRle(src, start, count) {
  // ICNS 的 PackBits 变体：n<128 原样复制 n+1 个，n>=128 重复 n-125 次
  const out = new Uint8Array(count)
  let i = start
  let o = 0
  while (o < count && i < src.length) {
    const n = src[i++]
    if (n < 128) {
      for (let k = 0; k <= n && o < count; k++) out[o++] = src[i++]
    } else {
      const v = src[i++]
      for (let k = 0; k < n - 125 && o < count; k++) out[o++] = v
    }
  }
  return { out, end: i }
}

/**
 * 读 ICNS → [{ kind: 'png' | 'jp2' | 'rgba', data, w, h, type }]
 * PNG / JP2 交给调用方解码；老式 RLE 图标直接给出 RGBA
 */
export function readIcns(buf) {
  const u8 = new Uint8Array(buf)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const total = Math.min(dv.getUint32(4), u8.length)
  const entries = {}
  let o = 8
  while (o + 8 <= total) {
    const type = String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3])
    const len = dv.getUint32(o + 4)
    if (len < 8) break
    entries[type] = u8.subarray(o + 8, o + len)
    o += len
  }
  const out = []
  for (const type in entries) {
    const d = entries[type]
    if (ICNS_PNG[type] || ICNS_ARGB[type]) {
      if (d[0] === 0x89 && d[1] === 0x50) out.push({ kind: 'png', data: d, type, size: ICNS_PNG[type] || ICNS_ARGB[type] })
      else if (d[4] === 0x6a && d[5] === 0x50) out.push({ kind: 'jp2', data: d, type, size: ICNS_PNG[type] })
      else if (d[0] === 0xff && d[1] === 0x4f) out.push({ kind: 'jp2', data: d, type, size: ICNS_PNG[type] })
      else if (ICNS_ARGB[type] && String.fromCharCode(d[0], d[1], d[2], d[3]) === 'ARGB') {
        const s = ICNS_ARGB[type]
        const n = s * s
        const rgba = new Uint8ClampedArray(n * 4)
        let p = 4
        for (const ch of [3, 0, 1, 2]) {
          const r = unpackRle(d, p, n)
          p = r.end
          for (let k = 0; k < n; k++) rgba[k * 4 + ch] = r.out[k]
        }
        out.push({ kind: 'rgba', data: rgba, w: s, h: s, type })
      }
    } else if (ICNS_RLE[type]) {
      const [s, maskType] = ICNS_RLE[type]
      const n = s * s
      const rgba = new Uint8ClampedArray(n * 4)
      let p = type === 'it32' ? 4 : 0
      if (d.length === n * 3) {
        for (let k = 0; k < n; k++) {
          rgba[k * 4] = d[k * 3]
          rgba[k * 4 + 1] = d[k * 3 + 1]
          rgba[k * 4 + 2] = d[k * 3 + 2]
        }
      } else
        for (const ch of [0, 1, 2]) {
          const r = unpackRle(d, p, n)
          p = r.end
          for (let k = 0; k < n; k++) rgba[k * 4 + ch] = r.out[k]
        }
      const mask = entries[maskType]
      for (let k = 0; k < n; k++) rgba[k * 4 + 3] = mask && mask.length >= n ? mask[k] : 255
      out.push({ kind: 'rgba', data: rgba, w: s, h: s, type })
    }
  }
  // 同尺寸只留一个（PNG 优先），从大到小
  return out
}

/* ---------------- BCn 解压 ---------------- */

function rgb565(c) {
  return [(((c >> 11) & 31) * 255) / 31, (((c >> 5) & 63) * 255) / 63, ((c & 31) * 255) / 31]
}
function bc1Block(src, o, out, w, h, bx, by, alphaFromBc1) {
  const c0 = src[o] | (src[o + 1] << 8)
  const c1 = src[o + 2] | (src[o + 3] << 8)
  const p0 = rgb565(c0)
  const p1 = rgb565(c1)
  const pal = [p0, p1]
  const opaque = !alphaFromBc1 || c0 > c1
  if (c0 > c1 || !alphaFromBc1) {
    pal.push(p0.map((v, i) => (2 * v + p1[i]) / 3), p0.map((v, i) => (v + 2 * p1[i]) / 3))
  } else pal.push(p0.map((v, i) => (v + p1[i]) / 2), [0, 0, 0])
  const bits = src[o + 4] | (src[o + 5] << 8) | (src[o + 6] << 16) | (src[o + 7] << 24)
  for (let py = 0; py < 4; py++)
    for (let px = 0; px < 4; px++) {
      const x = bx * 4 + px
      const y = by * 4 + py
      if (x >= w || y >= h) continue
      const idx = (bits >>> (2 * (py * 4 + px))) & 3
      const c = pal[idx]
      const k = (y * w + x) * 4
      out[k] = c[0]
      out[k + 1] = c[1]
      out[k + 2] = c[2]
      if (alphaFromBc1) out[k + 3] = !opaque && idx === 3 ? 0 : 255
    }
}
function bc4Alpha(src, o, out, w, h, bx, by) {
  const a0 = src[o]
  const a1 = src[o + 1]
  const pal = [a0, a1]
  if (a0 > a1) for (let i = 1; i < 7; i++) pal.push(((7 - i) * a0 + i * a1) / 7)
  else {
    for (let i = 1; i < 5; i++) pal.push(((5 - i) * a0 + i * a1) / 5)
    pal.push(0, 255)
  }
  let bits = 0n
  for (let i = 0; i < 6; i++) bits |= BigInt(src[o + 2 + i]) << BigInt(8 * i)
  for (let py = 0; py < 4; py++)
    for (let px = 0; px < 4; px++) {
      const x = bx * 4 + px
      const y = by * 4 + py
      if (x >= w || y >= h) continue
      const idx = Number((bits >> BigInt(3 * (py * 4 + px))) & 7n)
      out[(y * w + x) * 4 + 3] = pal[idx]
    }
}
/** fmt: 'bc1' | 'bc1a' | 'bc2' | 'bc3' */
export function decodeBc(src, w, h, fmt) {
  const out = new Uint8ClampedArray(w * h * 4).fill(255)
  const bw = Math.ceil(w / 4)
  const bh = Math.ceil(h / 4)
  const bs = fmt === 'bc1' || fmt === 'bc1a' ? 8 : 16
  for (let by = 0; by < bh; by++)
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * bs
      if (fmt === 'bc1' || fmt === 'bc1a') bc1Block(src, o, out, w, h, bx, by, fmt === 'bc1a')
      else if (fmt === 'bc2') {
        bc1Block(src, o + 8, out, w, h, bx, by, false)
        for (let py = 0; py < 4; py++)
          for (let px = 0; px < 4; px++) {
            const x = bx * 4 + px
            const y = by * 4 + py
            if (x >= w || y >= h) continue
            const i = py * 4 + px
            const v = (src[o + (i >> 1)] >> ((i & 1) * 4)) & 15
            out[(y * w + x) * 4 + 3] = v * 17
          }
      } else {
        bc1Block(src, o + 8, out, w, h, bx, by, false)
        bc4Alpha(src, o, out, w, h, bx, by)
      }
    }
  return out
}

/* ---------------- KTX / KTX2 ---------------- */

const GL = { UNSIGNED_BYTE: 0x1401, RGBA: 0x1908, RGB: 0x1907, LUMINANCE: 0x1909, LUMINANCE_ALPHA: 0x190a, ALPHA: 0x1906, RED: 0x1903, RG: 0x8227, BGRA: 0x80e1 }
const GL_BC = { 0x83f0: 'bc1', 0x83f1: 'bc1a', 0x83f2: 'bc2', 0x83f3: 'bc3', 0x8c4c: 'bc1', 0x8c4d: 'bc1a', 0x8c4e: 'bc2', 0x8c4f: 'bc3' }

function expand(src, w, h, channels, order) {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const s = i * channels
    const d = i * 4
    if (order === 'L') {
      out[d] = out[d + 1] = out[d + 2] = src[s]
      out[d + 3] = 255
    } else if (order === 'LA') {
      out[d] = out[d + 1] = out[d + 2] = src[s]
      out[d + 3] = src[s + 1]
    } else if (order === 'A') {
      out[d + 3] = src[s]
    } else if (order === 'R') {
      out[d] = src[s]
      out[d + 3] = 255
    } else if (order === 'RG') {
      out[d] = src[s]
      out[d + 1] = src[s + 1]
      out[d + 3] = 255
    } else if (order === 'RGB') {
      out[d] = src[s]
      out[d + 1] = src[s + 1]
      out[d + 2] = src[s + 2]
      out[d + 3] = 255
    } else if (order === 'BGR') {
      out[d] = src[s + 2]
      out[d + 1] = src[s + 1]
      out[d + 2] = src[s]
      out[d + 3] = 255
    } else if (order === 'BGRA') {
      out[d] = src[s + 2]
      out[d + 1] = src[s + 1]
      out[d + 2] = src[s]
      out[d + 3] = src[s + 3]
    } else {
      out[d] = src[s]
      out[d + 1] = src[s + 1]
      out[d + 2] = src[s + 2]
      out[d + 3] = src[s + 3]
    }
  }
  return out
}

/** → { w, h, data: RGBA, info } */
export function readKtx(buf) {
  const u8 = new Uint8Array(buf)
  if (u8[1] === 0x4b && u8[5] === 0x32) return readKtx2(u8)
  const le = new DataView(u8.buffer, u8.byteOffset).getUint32(12, true) === 0x04030201
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const g = (o) => dv.getUint32(o, le)
  const glType = g(16)
  const glFormat = g(24)
  const glInternal = g(28)
  const w = g(36)
  const h = Math.max(1, g(40))
  const kvBytes = g(60)
  let o = 64 + kvBytes
  const size = g(o)
  o += 4
  const data = u8.subarray(o, o + size)
  const info = { format: 'KTX', glType, glFormat, glInternal }
  if (GL_BC[glInternal]) return { w, h, data: decodeBc(data, w, h, GL_BC[glInternal]), info: Object.assign(info, { compression: GL_BC[glInternal].toUpperCase() }) }
  if (glType !== GL.UNSIGNED_BYTE) throw new Error('KTX: unsupported pixel type 0x' + glType.toString(16))
  const map = { [GL.RGBA]: [4, 'RGBA'], [GL.RGB]: [3, 'RGB'], [GL.BGRA]: [4, 'BGRA'], [GL.LUMINANCE]: [1, 'L'], [GL.LUMINANCE_ALPHA]: [2, 'LA'], [GL.ALPHA]: [1, 'A'], [GL.RED]: [1, 'R'], [GL.RG]: [2, 'RG'] }
  const m = map[glFormat]
  if (!m) throw new Error('KTX: unsupported format 0x' + glFormat.toString(16))
  // KTX 每行按 4 字节对齐
  const rowBytes = w * m[0]
  const stride = (rowBytes + 3) & ~3
  const packed = new Uint8Array(rowBytes * h)
  for (let y = 0; y < h; y++) packed.set(data.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
  return { w, h, data: expand(packed, w, h, m[0], m[1]), info }
}

const VK = {
  9: [1, 'R'], 16: [2, 'RG'], 23: [3, 'RGB'], 29: [3, 'RGB'], 30: [3, 'BGR'], 36: [3, 'BGR'],
  37: [4, 'RGBA'], 43: [4, 'RGBA'], 44: [4, 'BGRA'], 50: [4, 'BGRA'],
  131: 'bc1', 132: 'bc1', 133: 'bc1a', 134: 'bc1a', 135: 'bc2', 136: 'bc2', 137: 'bc3', 138: 'bc3'
}
function readKtx2(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const vk = dv.getUint32(12, true)
  const w = dv.getUint32(20, true)
  const h = Math.max(1, dv.getUint32(24, true))
  const scheme = dv.getUint32(44, true)
  if (scheme !== 0) throw new Error(scheme === 1 ? 'KTX2: Basis Universal 压缩暂不支持 / BasisLZ is not supported' : 'KTX2: 超级压缩暂不支持 / supercompression is not supported')
  // 第 0 级（最大的那张）
  const off = Number(dv.getBigUint64(80, true))
  const len = Number(dv.getBigUint64(88, true))
  const data = u8.subarray(off, off + len)
  const m = VK[vk]
  const info = { format: 'KTX2', vkFormat: vk }
  if (!m) throw new Error('KTX2: unsupported vkFormat ' + vk)
  if (typeof m === 'string') return { w, h, data: decodeBc(data, w, h, m), info: Object.assign(info, { compression: m.toUpperCase() }) }
  return { w, h, data: expand(data, w, h, m[0], m[1]), info }
}

/** 写 KTX 1（RGBA8，未压缩，一级） */
export function writeKtx(rgba, w, h) {
  const head = new Uint8Array(64)
  head.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a])
  const dv = new DataView(head.buffer)
  const vals = [0x04030201, GL.UNSIGNED_BYTE, 1, GL.RGBA, 0x8058, GL.RGBA, w, h, 0, 0, 1, 1, 0]
  vals.forEach((v, i) => dv.setUint32(12 + i * 4, v, true))
  return concat([head, u32le(rgba.byteLength), new Uint8Array(rgba.buffer || rgba, rgba.byteOffset || 0, rgba.byteLength)]).buffer
}

/* ---------------- 动画 WebP 封装 ---------------- */

function riffChunks(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const out = []
  let o = 12
  while (o + 8 <= u8.length) {
    const id = String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3])
    const len = dv.getUint32(o + 4, true)
    out.push({ id, data: u8.subarray(o + 8, o + 8 + len) })
    o += 8 + len + (len & 1)
  }
  return out
}
function chunk(id, data) {
  const pad = data.byteLength & 1 ? new Uint8Array(1) : new Uint8Array(0)
  return concat([ascii(id), u32le(data.byteLength), data, pad])
}
function u24(n) {
  return new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255])
}
/** frames: [{ webp: Uint8Array（单帧 WebP 文件）, delay }]，w × h 画布 */
export function muxWebpAnim(frames, w, h, loop = 0) {
  const parts = []
  let hasAlpha = false
  for (const f of frames) {
    const ch = riffChunks(f.webp)
    const keep = ch.filter((c) => c.id === 'VP8 ' || c.id === 'VP8L' || c.id === 'ALPH')
    if (keep.some((c) => c.id === 'ALPH' || c.id === 'VP8L')) hasAlpha = true
    const payload = concat(keep.map((c) => chunk(c.id, c.data)))
    const head = concat([u24(0), u24(0), u24(w - 1), u24(h - 1), u24(Math.max(1, Math.round(f.delay || 100))), new Uint8Array([0b00000010])])
    parts.push(chunk('ANMF', concat([head, payload])))
  }
  const vp8x = new Uint8Array(10)
  vp8x[0] = 0b00000010 | (hasAlpha ? 0b00010000 : 0)
  vp8x.set(u24(w - 1), 4)
  vp8x.set(u24(h - 1), 7)
  const anim = new Uint8Array(6)
  new DataView(anim.buffer).setUint16(4, loop, true)
  const body = concat([ascii('WEBP'), chunk('VP8X', vp8x), chunk('ANIM', anim), ...parts])
  return concat([ascii('RIFF'), u32le(body.byteLength), body]).buffer
}

/* ---------------- ZIP（只存储，用于 .isimg 工程） ---------------- */

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(u8) {
  let c = 0xffffffff
  for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
/** files: [{ name, data: Uint8Array }] */
export function zipStore(files) {
  const enc = new TextEncoder()
  const locals = []
  const centrals = []
  let off = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data)
    const crc = crc32(data)
    const lh = new Uint8Array(30)
    const l = new DataView(lh.buffer)
    l.setUint32(0, 0x04034b50, true)
    l.setUint16(4, 20, true)
    l.setUint16(6, 0x0800, true)
    l.setUint32(14, crc, true)
    l.setUint32(18, data.length, true)
    l.setUint32(22, data.length, true)
    l.setUint16(26, name.length, true)
    locals.push(lh, name, data)
    const ch = new Uint8Array(46)
    const c = new DataView(ch.buffer)
    c.setUint32(0, 0x02014b50, true)
    c.setUint16(4, 20, true)
    c.setUint16(6, 20, true)
    c.setUint16(8, 0x0800, true)
    c.setUint32(16, crc, true)
    c.setUint32(20, data.length, true)
    c.setUint32(24, data.length, true)
    c.setUint16(28, name.length, true)
    c.setUint32(42, off, true)
    centrals.push(ch, name)
    off += 30 + name.length + data.length
  }
  const cd = concat(centrals)
  const end = new Uint8Array(22)
  const e = new DataView(end.buffer)
  e.setUint32(0, 0x06054b50, true)
  e.setUint16(8, files.length, true)
  e.setUint16(10, files.length, true)
  e.setUint32(12, cd.length, true)
  e.setUint32(16, off, true)
  return concat([...locals, cd, end]).buffer
}
/** → Map(name → Uint8Array)；支持存储和 deflate（用 DecompressionStream） */
export async function unzip(buf) {
  const u8 = new Uint8Array(buf)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--)
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  if (eocd < 0) throw new Error('not a zip file')
  const n = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const out = new Map()
  const dec = new TextDecoder()
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true)
    const csize = dv.getUint32(p + 20, true)
    const nlen = dv.getUint16(p + 28, true)
    const xlen = dv.getUint16(p + 30, true)
    const clen = dv.getUint16(p + 32, true)
    const lo = dv.getUint32(p + 42, true)
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen))
    const lnl = dv.getUint16(lo + 26, true)
    const lxl = dv.getUint16(lo + 28, true)
    const start = lo + 30 + lnl + lxl
    let data = u8.subarray(start, start + csize)
    if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())
    out.set(name, data)
    p += 46 + nlen + xlen + clen
  }
  return out
}

/* ---------------- ICO / CUR 读取 ---------------- */

/** → [{ w, h, png?: Uint8Array, rgba?: Uint8ClampedArray, hotspot? }] */
export function readIco(buf) {
  const u8 = new Uint8Array(buf)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const type = dv.getUint16(2, true)
  const n = dv.getUint16(4, true)
  const out = []
  for (let i = 0; i < n; i++) {
    const e = 6 + i * 16
    if (e + 16 > u8.length) break
    const size = dv.getUint32(e + 8, true)
    const off = dv.getUint32(e + 12, true)
    if (off + size > u8.length || size < 8) continue
    const data = u8.subarray(off, off + size)
    const hotspot = type === 2 ? { x: dv.getUint16(e + 4, true), y: dv.getUint16(e + 6, true) } : null
    if (data[0] === 0x89 && data[1] === 0x50) {
      out.push({ w: u8[e] || 256, h: u8[e + 1] || 256, png: data, hotspot })
      continue
    }
    try {
      out.push(Object.assign(decodeDib(data), { hotspot }))
    } catch (err) {
      /* 跳过读不了的条目 */
    }
  }
  return out
}

/** 图标里的 BMP（没有文件头，高度是两倍：XOR 图 + AND 蒙版） */
function decodeDib(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength)
  const hs = dv.getUint32(0, true)
  const w = dv.getInt32(4, true)
  const h = Math.abs(dv.getInt32(8, true)) / 2
  const bpp = dv.getUint16(14, true)
  const comp = dv.getUint32(16, true)
  if (comp !== 0 && comp !== 3) throw new Error('compressed DIB')
  let colors = dv.getUint32(32, true)
  if (!colors && bpp <= 8) colors = 1 << bpp
  const palOff = hs + (comp === 3 && hs === 40 ? 12 : 0)
  const pal = []
  for (let i = 0; i < colors && bpp <= 8; i++) pal.push([d[palOff + i * 4 + 2], d[palOff + i * 4 + 1], d[palOff + i * 4]])
  const xorOff = palOff + (bpp <= 8 ? colors * 4 : 0)
  const stride = Math.floor((w * bpp + 31) / 32) * 4
  const andStride = Math.floor((w + 31) / 32) * 4
  const andOff = xorOff + stride * h
  const out = new Uint8ClampedArray(w * h * 4)
  let anyAlpha = false
  for (let y = 0; y < h; y++) {
    const row = xorOff + (h - 1 - y) * stride
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      let r
      let g
      let b
      let a = 255
      if (bpp === 32) {
        b = d[row + x * 4]
        g = d[row + x * 4 + 1]
        r = d[row + x * 4 + 2]
        a = d[row + x * 4 + 3]
        if (a) anyAlpha = true
      } else if (bpp === 24) {
        b = d[row + x * 3]
        g = d[row + x * 3 + 1]
        r = d[row + x * 3 + 2]
      } else {
        const bit = x * bpp
        const byte = d[row + (bit >> 3)]
        const idx = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1)
        ;[r, g, b] = pal[idx] || [0, 0, 0]
      }
      out[o] = r
      out[o + 1] = g
      out[o + 2] = b
      out[o + 3] = a
    }
  }
  // 没有 alpha 通道时用 AND 蒙版（1 = 透明）
  if (bpp !== 32 || !anyAlpha) {
    for (let y = 0; y < h; y++) {
      const row = andOff + (h - 1 - y) * andStride
      for (let x = 0; x < w; x++) {
        const bit = row < d.length ? (d[row + (x >> 3)] >> (7 - (x & 7))) & 1 : 0
        out[(y * w + x) * 4 + 3] = bit ? 0 : 255
      }
    }
  }
  return { w, h, rgba: out }
}
