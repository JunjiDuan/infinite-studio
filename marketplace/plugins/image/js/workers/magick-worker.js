/**
 * ImageMagick worker：读写浏览器不认识的格式（HEIC、JPEG 2000、JPEG XL、TIFF、PSD、RAW、EXR、DDS、FITS、DICOM…）。
 *
 * 消息：{ id, op, ... } → { id, value } 或 { id, error }
 *   init  { wasm: ArrayBuffer }
 *   read  { bytes, format? }        → { frames: [{ w, h, data, delay, x, y, label }], info }
 *   write { frames, format, opts }  → ArrayBuffer
 *   formats                         → [{ format, read, write, description }]
 */
import { initializeImageMagick, ImageMagick, MagickImage, MagickImageCollection, MagickFormat, MagickReadSettings, Magick, ColorSpace, Density, DensityUnit, GifDisposeMethod, CompressionMethod, QuantizeSettings, DitherMethod } from '../../vendor/magick.js'

let ready = null

export function init(wasm) {
  if (!ready) ready = initializeImageMagick(new Uint8Array(wasm))
  return ready
}

/** 扩展名 → ImageMagick 的格式名（只列出需要指明格式才能读的；其余靠文件头识别） */
const HINT = {
  tga: 'TGA', icb: 'TGA', vda: 'TGA', vst: 'TGA',
  dcm: 'DCM', dicom: 'DCM',
  sgi: 'SGI', bw: 'SGI', rgba: 'SGI',
  ras: 'SUN', sun: 'SUN',
  pcd: 'PCD', pcds: 'PCDS',
  wbmp: 'WBMP', otb: 'OTB', mtv: 'MTV', hrz: 'HRZ', pix: 'PIX',
  xbm: 'XBM', xpm: 'XPM', palm: 'PALM', pdb: 'PDB',
  cal: 'CALS', cals: 'CALS', fits: 'FITS', fts: 'FITS', fit: 'FITS',
  cin: 'CIN', dpx: 'DPX', viff: 'VIFF', xv: 'VIFF',
  rla: 'RLA', rle: 'RLE', sct: 'SCT', sfw: 'SFW', wpg: 'WPG',
  ff: 'FARBFELD', farbfeld: 'FARBFELD', qoi: 'QOI', v: 'VIPS', vips: 'VIPS',
  pict: 'PICT', pct: 'PICT', mng: 'MNG', jng: 'JNG', miff: 'MIFF',
  exr: 'EXR', hdr: 'HDR', pfm: 'PFM', phm: 'PHM', dds: 'DDS',
  ase: 'ASEPRITE', aseprite: 'ASEPRITE', xcf: 'XCF', ora: 'ORA',
  six: 'SIXEL', sixel: 'SIXEL', fax: 'FAX', g3: 'G3',
  // 相机 RAW
  '3fr': '3FR', arw: 'ARW', cr2: 'CR2', cr3: 'CR3', crw: 'CRW', dcr: 'DCR', dng: 'DNG', erf: 'ERF', iiq: 'IIQ',
  k25: 'K25', kdc: 'KDC', mef: 'MEF', mos: 'MOS', mrw: 'MRW', nef: 'NEF', nrw: 'NRW', orf: 'ORF', pef: 'PEF',
  raf: 'RAF', rw2: 'RW2', rwl: 'RWL', sr2: 'SR2', srf: 'SRF', srw: 'SRW', x3f: 'X3F', raw: 'DNG',
  // 不加提示也能识别，加上更稳
  heic: 'HEIC', heif: 'HEIF', hif: 'HEIC', avif: 'AVIF', jxl: 'JXL',
  jp2: 'JP2', j2k: 'J2K', j2c: 'J2C', jpc: 'JPC', jpf: 'JP2', jpx: 'JP2', jpm: 'JP2',
  psd: 'PSD', psb: 'PSB', tif: 'TIFF', tiff: 'TIFF', ptif: 'PTIF'
}

function fmtOf(name) {
  const key = String(name || '').toUpperCase()
  const v = MagickFormat[Object.keys(MagickFormat).find((k) => MagickFormat[k] === key) ?? '']
  return v || null
}

function frameOf(img) {
  img.depth = 8
  if (img.colorSpace !== ColorSpace.sRGB && img.colorSpace !== ColorSpace.Gray && img.colorSpace !== ColorSpace.Undefined) {
    try {
      img.colorSpace = ColorSpace.sRGB
    } catch (e) {}
  }
  const w = img.width
  const h = img.height
  let data = null
  img.getPixels((px) => {
    data = px.toByteArray(0, 0, w, h, 'RGBA')
  })
  const page = img.page
  return {
    w,
    h,
    data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    delay: (img.animationDelay || 0) * 10,
    x: page ? page.x : 0,
    y: page ? page.y : 0,
    label: img.label || null
  }
}

export async function read(bytes, format, opts = {}) {
  await ready
  const settings = new MagickReadSettings()
  const hint = HINT[String(format || '').toLowerCase()]
  if (hint) {
    const f = fmtOf(hint)
    if (f) settings.format = f
  }
  // 矢量格式（SVG / MVG）按 2 倍密度光栅化不够清楚时由调用方传 density
  if (opts.density) settings.density = new Density(opts.density, opts.density, DensityUnit.PixelsPerInch)
  const out = { frames: [], info: {} }
  ImageMagick.readCollection(new Uint8Array(bytes), settings, (col) => {
    // 动画（GIF / MNG 等）需要先“合成”成完整的帧；PSD 的第一张是合成图，后面是图层
    const fmt0 = col[0] ? String(col[0].format) : ''
    const isPsd = fmt0 === 'PSD' || fmt0 === 'PSB'
    if (!isPsd && col.length > 1 && (fmt0 === 'GIF' || fmt0 === 'MNG' || fmt0 === 'APNG' || fmt0 === 'WEBP')) col.coalesce()
    const first = col[0]
    out.info = {
      format: fmt0,
      width: first ? first.width : 0,
      height: first ? first.height : 0,
      depth: first ? first.depth : 8,
      colorSpace: first ? String(first.colorSpace) : '',
      hasAlpha: first ? first.hasAlpha : false,
      density: first && first.density ? { x: first.density.x, y: first.density.y, units: String(first.density.units) } : null,
      pages: col.length,
      iterations: first ? first.animationIterations : 0,
      compression: first ? Object.keys(CompressionMethod).find((k) => CompressionMethod[k] === first.compression) || null : null,
      icc: null,
      comment: first ? first.comment : null
    }
    if (first) {
      try {
        const cp = first.getColorProfile && first.getColorProfile()
        if (cp) {
          out.info.icc = cp.data ? cp.data.byteLength : null
          out.info.iccName = cp.description || iccDescription(cp.data)
        }
      } catch (e) {}
      const exif = first.getProfile('exif')
      if (exif) {
        const d = exif.data
        out.info.exif = d ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : null
      }
    }
    const max = opts.maxFrames || 500
    for (let i = 0; i < col.length && i < max; i++) {
      const img = col[i]
      if (opts.autoOrient !== false) {
        try {
          img.autoOrient()
        } catch (e) {}
      }
      const fr = frameOf(img)
      fr.page = i
      out.frames.push(fr)
    }
  })
  return out
}

function iccDescription(d) {
  if (!d || d.length < 132) return null
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength)
  const n = dv.getUint32(128)
  for (let i = 0; i < n && 132 + i * 12 + 12 <= d.length; i++) {
    const o = 132 + i * 12
    const sig = String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3])
    if (sig !== 'desc') continue
    const off = dv.getUint32(o + 4)
    const type = String.fromCharCode(d[off], d[off + 1], d[off + 2], d[off + 3])
    if (type === 'desc') {
      const len = dv.getUint32(off + 8)
      return new TextDecoder('latin1').decode(d.subarray(off + 12, off + 12 + len - 1))
    }
    if (type === 'mluc') {
      const cnt = dv.getUint32(off + 8)
      if (!cnt) return null
      const len = dv.getUint32(off + 20)
      const so = dv.getUint32(off + 24)
      const s = d.subarray(off + so, off + so + len)
      let str = ''
      for (let k = 0; k + 1 < s.length; k += 2) str += String.fromCharCode((s[k] << 8) | s[k + 1])
      return str
    }
  }
  return null
}

/**
 * frames: [{ w, h, data: ArrayBuffer(RGBA), delay? }]
 * opts: { quality, lossless, compression, colors, gray, density, defines: { 'webp:lossless': 'true' }, iterations }
 */
export async function write(frames, format, opts = {}) {
  await ready
  const f = fmtOf(format)
  if (!f) throw new Error('Unsupported output format: ' + format)
  const images = frames.map((fr) => {
    const s = new MagickReadSettings()
    s.format = MagickFormat.Rgba
    s.width = fr.w
    s.height = fr.h
    const img = MagickImage.create(new Uint8Array(fr.data), s)
    img.depth = 8
    if (opts.quality != null) img.quality = Math.round(opts.quality)
    if (fr.delay != null) img.animationDelay = Math.max(0, Math.round(fr.delay / 10))
    if (opts.iterations != null) img.animationIterations = opts.iterations
    if (opts.density) img.density = new Density(opts.density, opts.density, DensityUnit.PixelsPerInch)
    if (opts.gray) img.colorSpace = ColorSpace.Gray
    if (opts.colors) {
      const q = new QuantizeSettings()
      q.colors = opts.colors
      q.ditherMethod = opts.dither === false ? DitherMethod.No : DitherMethod.FloydSteinberg
      img.quantize(q)
    }
    if (opts.compression && CompressionMethod[opts.compression] != null) {
      img.setCompression(CompressionMethod[opts.compression])
      img.settings.compression = CompressionMethod[opts.compression]
    }
    if (opts.defines) for (const k in opts.defines) img.settings.setDefine(k, String(opts.defines[k]))
    if (fr.delay != null && f === MagickFormat.Gif) img.gifDisposeMethod = GifDisposeMethod.Background
    return img
  })
  let out = null
  try {
    if (images.length === 1) {
      images[0].write(f, (d) => {
        out = d.slice().buffer
      })
    } else {
      const col = MagickImageCollection.create()
      for (const img of images) col.push(img)
      col.write(f, (d) => {
        out = d.slice().buffer
      })
      // collection 释放时会一起释放里面的图片
      col.dispose()
      return out
    }
  } finally {
    if (images.length === 1) images[0].dispose()
  }
  return out
}

export async function formats() {
  await ready
  return Magick.supportedFormats.map((x) => ({ format: String(x.format), read: x.supportsReading, write: x.supportsWriting, description: x.description }))
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = async (e) => {
    const m = e.data
    try {
      let value
      let transfer = []
      if (m.op === 'init') value = await init(m.wasm).then(() => true)
      else if (m.op === 'read') {
        value = await read(m.bytes, m.format, m.opts)
        transfer = value.frames.map((f) => f.data)
      } else if (m.op === 'write') {
        value = await write(m.frames, m.format, m.opts)
        transfer = [value]
      } else if (m.op === 'formats') value = await formats()
      else throw new Error('unknown op ' + m.op)
      self.postMessage({ id: m.id, value }, transfer)
    } catch (err) {
      self.postMessage({ id: m.id, error: String((err && err.message) || err) })
    }
  }
}
