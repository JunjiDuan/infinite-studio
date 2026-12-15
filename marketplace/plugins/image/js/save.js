/**
 * 把当前文档编码成文件：保存（原格式）、另存为、AI 工具、导出都走这里
 */
import { t, toast } from './core.js'
import { D, F, W, H, composite, flatFrames, layerPixels, atOpenState } from './doc.js'
import { encode, resizeTo } from './codec.js'
import { formatById } from './formats.js'
import { saveProject } from './project.js'
import { loadExif, writeJpegExif, stripJpegSegments, stripPngChunks } from './meta.js'

/** 这种格式能不能存多帧 / 多页 */
export function keepsFrames(fmt) {
  return !!(fmt.anim || fmt.pages)
}

/** 文档里有没有存成普通图片会丢掉的东西（多个图层、标注、调整图层、蒙版） */
export function hasLayerData() {
  return D.frames.some((f) => f.layers.length > 1 || f.layers.some((l) => l.kind !== 'raster' || l.mask || l.opacity < 1 || l.blend !== 'source-over' || l.x || l.y))
}

function psdFrame(f) {
  const ls = f.layers
    .filter((l) => l.kind !== 'adjust')
    .map((l) => ({
      name: l.name,
      canvas: l.kind === 'raster' ? l.canvas : layerPixels(l, f),
      x: l.kind === 'raster' ? l.x || 0 : 0,
      y: l.kind === 'raster' ? l.y || 0 : 0,
      opacity: l.opacity,
      blend: l.blend,
      visible: l.visible,
      mask: l.mask && l.maskOn ? l.mask : null
    }))
  return { canvas: composite({ frame: f }), layers: ls }
}

/** 按导出尺寸缩放 */
function scaleFrames(frames, opts) {
  const w0 = frames[0].canvas.width
  const h0 = frames[0].canvas.height
  let w = w0
  let h = h0
  if (opts.width && opts.height) {
    w = opts.width
    h = opts.height
  } else if (opts.width) {
    w = opts.width
    h = Math.max(1, Math.round((h0 * opts.width) / w0))
  } else if (opts.height) {
    h = opts.height
    w = Math.max(1, Math.round((w0 * opts.height) / h0))
  } else if (opts.scale && opts.scale !== 1) {
    w = Math.max(1, Math.round(w0 * opts.scale))
    h = Math.max(1, Math.round(h0 * opts.scale))
  }
  if (w === w0 && h === h0) return frames
  return frames.map((f) => Object.assign({}, f, { canvas: f.canvas.width === w0 && f.canvas.height === h0 ? resizeTo(f.canvas, w, h) : f.canvas }))
}

/** 原文件的 EXIF（piexif 对象），第一次用到时读取 */
async function exifObj() {
  const m = D.meta
  if (m.exifObj !== undefined) return m.exifObj
  try {
    m.exifObj = m.origBytes ? await loadExif(m.origBytes, m.info && m.info.exif) : null
  } catch (e) {
    m.exifObj = null
  }
  return m.exifObj
}

/**
 * 编码当前文档。
 * opts: encode 的参数 + { scale, width, height, allFrames（默认 true）, frame（只存某一帧）, meta: keep | privacy | strip }
 */
export async function encodeDoc(formatId, opts = {}) {
  const fmt = formatById(formatId)
  if (!fmt || !fmt.write) throw new Error(t('不能保存为这种格式：', 'Cannot save as: ') + (fmt ? fmt.label : formatId))
  if (fmt.write === 'project') return saveProject()
  let frames
  if (fmt.write === 'psd') frames = [psdFrame(opts.frame || F())]
  else if (keepsFrames(fmt) && opts.allFrames !== false && !opts.frame) frames = flatFrames()
  else {
    const f = opts.frame || F()
    frames = [{ canvas: composite({ frame: f }), delay: f.delay }]
  }
  frames = scaleFrames(frames, opts)
  const eo = Object.assign({ loop: D.loop }, opts)
  if (fmt.id === 'svg' || fmt.id === 'svgz') {
    // SVG 原图按放大倍数栅格化过：写回原来的显示尺寸
    const s = (D.meta.info && D.meta.info.svgScale) || 1
    if (!eo.svgWidth && s !== 1 && frames[0].canvas.width === W()) {
      eo.svgWidth = Math.round(W() / s)
      eo.svgHeight = Math.round(H() / s)
    }
  }
  let buf = await encode(frames, fmt.id, eo)
  if (fmt.write === 'jpeg') {
    const mode = opts.meta || D.meta.metaMode || 'keep'
    if (mode !== 'strip') {
      const ex = await exifObj()
      const edits = D.meta.metaEdits || null
      if (ex || edits) {
        try {
          buf = await writeJpegExif(buf, ex, mode, { w: frames[0].canvas.width, h: frames[0].canvas.height }, edits)
        } catch (e) {
          console.warn('exif', e)
        }
      }
    }
  }
  if (fmt.id === 'svgz') buf = await gzip(buf)
  return buf
}

async function gzip(buf) {
  const s = new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Response(s).arrayBuffer()
}

/** 保存时用的参数（原格式） */
export function saveOptions(fmt) {
  const o = {}
  if (fmt.quality) o.quality = D.meta.quality || fmt.quality
  if (fmt.id === 'webp' && D.meta.lossless) o.lossless = true
  if (fmt.id === 'gif') o.colors = 256
  if (fmt.id === 'cur' && D.meta.info && D.meta.info.hotspot) o.cursor = D.meta.info.hotspot
  if (fmt.id === 'tiff' && D.meta.info && D.meta.info.compression) o.compression = D.meta.info.compression
  const dn = D.meta.info && D.meta.info.density
  if (dn && dn.x) o.density = Math.round(/Centimeter/i.test(dn.units || '') ? dn.x * 2.54 : dn.x)
  if (o.compression && !/^(LZW|Zip|JPEG|NoCompression|RLE|Group4|Fax|LZMA|Zstd|WebP)$/.test(o.compression)) delete o.compression
  return o
}

let warnedLayers = false

/** IDE 保存（Ctrl S）：按原格式写回 */
export async function saveCurrent() {
  const fmt = D.meta.format
  if (!fmt) throw new Error('no document')
  if (!fmt.write)
    throw new Error(t(`${fmt.label} 格式不能写入。请用“另存为”（Ctrl+Shift+S）存成 PNG、JPEG、WebP、AVIF 等格式。`, `${fmt.label} cannot be written. Use Save As (Ctrl+Shift+S) to save as PNG, JPEG, WebP, AVIF…`))
  if (!fmt.layers && hasLayerData() && !warnedLayers) {
    warnedLayers = true
    toast(t('已合并图层保存。要保留图层和标注，请另存为 .isimg 工程或 .psd。', 'Saved with layers merged. To keep layers and annotations, save as an .isimg project or .psd.'))
  }
  const same = await losslessSave(fmt)
  if (same) return same
  if (fmt.write === 'jpeg' && D.frames.length > 1) toast(t('JPEG 只能存一页，已保存当前页', 'JPEG holds one page; saved the current page'))
  return encodeDoc(fmt.id, saveOptions(fmt))
}

/** 画面没改、只改了元数据：直接改原文件，不重新压缩 */
async function losslessSave(fmt) {
  const m = D.meta
  if (!m.origBytes || !atOpenState() || !m.metaDirty) return null
  const mode = m.metaMode || 'keep'
  if (fmt.id === 'jpeg') {
    const ex = await exifObj()
    const orient = ex && ex['0th'] ? ex['0th'][274] : 1
    if (orient && orient !== 1) return null // 有旋转标记：重新编码，避免方向出错
    if (mode === 'strip') return stripJpegSegments(m.origBytes)
    return writeJpegExif(m.origBytes, ex, mode, null, m.metaEdits || null)
  }
  if (fmt.id === 'png' && mode !== 'keep') return stripPngChunks(m.origBytes)
  return null
}
