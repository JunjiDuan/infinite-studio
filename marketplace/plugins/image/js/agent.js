/**
 * AI 工具（manifest.agentTools 的实现）。坐标都是图片像素，原点在左上角。
 */
import { t, canvas, ctx2d, uid, scaled, extOf, stem } from './core.js'
import { D, F, W, H, layers, layerById, setActive, activeLayer, commit, composite, vectorLayer, undo, redo, layerPixels } from './doc.js'
import * as ops from './ops.js'
import * as act from './actions.js'
import { summary } from './meta.js'
import { ADJUST_DEFAULTS, PRESETS, KERNELS } from './filters.js'
import { bbox } from './objects.js'
import { S } from './tools.js'
import { encodeDoc } from './save.js'
import { formatOf } from './formats.js'
import { runBatch } from './batch.js'
import { generateIconFiles, extractPalette, placeholders } from './dev.js'
import * as ai from './ai.js'
import { setSelection, shapeMask, rectPath, ellipsePath, deselect } from './selection.js'

const ws = (p) => (/^([a-z]:[\\/]|\/)/i.test(p) ? p : '/' + String(p).replace(/^\.\//, ''))
const round = (v) => Math.round(v * 10) / 10

function layerInfo(l, i) {
  const o = { id: l.id, index: i, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, mask: !!l.mask }
  if (l.kind === 'raster' && l.canvas) Object.assign(o, { x: l.x || 0, y: l.y || 0, width: l.canvas.width, height: l.canvas.height })
  if (l.kind === 'vector') o.objects = l.objects.length
  if (l.kind === 'adjust') o.adjust = l.adjust
  return o
}
function objectInfo(o, l) {
  const b = bbox(o)
  const out = { id: o.id, layer: l.id, type: o.type, box: { x: round(b.x), y: round(b.y), w: round(b.w), h: round(b.h) } }
  for (const k of ['text', 'n', 'stroke', 'fill', 'color', 'lw', 'size', 'x1', 'y1', 'x2', 'y2']) if (o[k] != null) out[k] = typeof o[k] === 'number' ? round(o[k]) : o[k]
  return out
}

function targetLayer(id) {
  if (!id) return activeLayer()
  const l = layerById(id) || layers().find((q) => q.name === id)
  if (!l) throw new Error('No layer with id or name ' + id)
  setActive(l.id)
  return l
}

/** 把 AI 给的对象参数整理成内部格式（默认值取当前工具设置） */
function toObject(a) {
  const type = a.type
  const lw = a.lineWidth ?? a.lw
  const base = { id: uid('o'), type }
  if (type === 'rect' || type === 'ellipse') return Object.assign(base, S.shape, { x: a.x, y: a.y, w: a.w, h: a.h, stroke: a.stroke === undefined ? S.shape.stroke : a.stroke || null, fill: a.fill || null, lw: lw ?? S.shape.lw, radius: a.radius ?? 0, opacity: a.opacity ?? 1, dash: !!a.dash, shadow: !!a.shadow })
  if (type === 'line' || type === 'arrow') return Object.assign(base, S.arrow, { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, stroke: a.stroke || a.color || S.arrow.stroke, lw: lw ?? S.arrow.lw, both: !!a.both, dash: !!a.dash, opacity: a.opacity ?? 1 })
  if (type === 'pen') return Object.assign(base, S.pen, { points: (a.points || []).flat(), stroke: a.stroke || a.color || S.pen.stroke, lw: lw ?? S.pen.lw, highlighter: !!a.highlighter, opacity: a.opacity ?? 1 })
  if (type === 'text') {
    const size = a.size || S.text.size
    return Object.assign(base, S.text, { x: a.x, y: a.y, text: String(a.text || ''), size, font: a.font || S.text.font, color: a.color || S.text.color, bold: a.bold ?? S.text.bold, italic: !!a.italic, bg: a.background || a.bg || '', outline: a.outline === undefined ? S.text.outline : a.outline || '', outlineW: a.outlineWidth ?? S.text.outlineW, align: a.align || 'left' })
  }
  if (type === 'marker') return Object.assign(base, S.marker, { x: a.x, y: a.y, n: a.n ?? a.text ?? 1, r: a.size || S.marker.r, fill: a.fill || a.color || S.marker.fill })
  throw new Error('Unknown object type ' + type)
}

/** 编辑对象时允许的字段 → 内部字段 */
function patchOf(a) {
  const p = {}
  const map = { lineWidth: 'lw', outlineWidth: 'outlineW', background: 'bg' }
  for (const [k, v] of Object.entries(a)) {
    if (['id', 'delete', 'layer'].includes(k)) continue
    p[map[k] || k] = v
  }
  if (p.points) p.points = p.points.flat()
  return p
}

function parseFrames(spec) {
  if (spec == null) return [D.cur]
  if (spec === 'all') return D.frames.map((_, i) => i)
  return [Math.max(0, Math.min(D.frames.length - 1, Number(spec) - 1))]
}

export function registerAgentTools(app) {
  if (!window.studio || !studio.tools) return
  const reg = (name, fn) => studio.tools.register(name, fn)

  reg('getInfo', () => {
    const m = D.meta
    const out = {
      file: m.fileName,
      format: m.format ? m.format.label : null,
      fileSize: m.fileSize,
      width: W(),
      height: H(),
      kind: D.kind,
      frames: D.frames.length,
      currentFrame: D.cur + 1,
      info: Object.fromEntries(Object.entries(m.info || {}).filter(([k, v]) => v != null && typeof v !== 'object' && k !== 'exif')),
      layers: layers().map(layerInfo).reverse(),
      activeLayer: F().active,
      selection: D.sel ? D.sel.bounds : null,
      guides: D.guides
    }
    if (D.frames.length > 1) out.frameDelays = D.frames.map((f) => f.delay)
    const objs = []
    for (const l of layers()) if (l.kind === 'vector') for (const o of l.objects) objs.push(objectInfo(o, l))
    if (objs.length) out.annotations = objs
    if (m.exif) {
      out.metadata = Object.fromEntries(summary(m.exif))
      if (m.exif.gps) out.gps = m.exif.gps
    }
    return out
  })

  reg('render', async (a = {}) => {
    const f = a.frame ? D.frames[Math.max(0, Math.min(D.frames.length - 1, a.frame - 1))] : F()
    let c
    if (a.layer) {
      const l = layerById(a.layer) || layers().find((q) => q.name === a.layer)
      if (!l) throw new Error('No layer ' + a.layer)
      c = canvas(f.w, f.h)
      const src = layerPixels(l, f)
      if (src) ctx2d(c).drawImage(src, l.kind === 'raster' ? l.x || 0 : 0, l.kind === 'raster' ? l.y || 0 : 0)
    } else c = composite({ frame: f })
    if (a.region) {
      const r = a.region
      const cc = canvas(Math.max(1, Math.round(r.w)), Math.max(1, Math.round(r.h)))
      ctx2d(cc).drawImage(c, -r.x, -r.y)
      c = cc
    }
    const max = Math.max(64, Math.min(2048, a.maxSize || 1024))
    const out = scaled(c, max)
    return studio.tools.image(out, `${c.width}×${c.height}px` + (out.width !== c.width ? ` (shown at ${out.width}×${out.height})` : ''))
  })

  reg('adjust', async (a = {}) => {
    let p = {}
    if (a.preset) {
      const pr = PRESETS.find((x) => x.id === a.preset)
      if (!pr) throw new Error('Unknown preset. Presets: ' + PRESETS.map((x) => x.id).join(', '))
      p = structuredClone(pr.p)
    }
    if (a.auto) {
      const src = scaled(composite(), 800)
      Object.assign(p, await ops.runWorker('auto', ctx2d(src).getImageData(0, 0, src.width, src.height)))
    }
    for (const k of Object.keys(ADJUST_DEFAULTS)) if (typeof a[k] === 'number') p[k] = a[k]
    for (const k of ['mono', 'invert']) if (a[k]) p[k] = true
    if (a.sepia) p.sepia = 1
    if (typeof a.threshold === 'number') p.threshold = a.threshold
    if (typeof a.posterize === 'number') p.posterize = a.posterize
    if (a.curve) p.curves = { rgb: a.curve }
    if (!Object.keys(p).length) throw new Error('No adjustment given')
    if (a.asLayer) {
      const { newLayer, addFrameLayer } = await import('./doc.js')
      addFrameLayer(newLayer('adjust', { name: a.preset || t('调整', 'Adjustment'), adjust: p, mask: D.sel ? D.sel.mask : null }))
      commit(t('新建调整图层', 'New adjustment layer'))
    } else {
      if (a.layer) targetLayer(a.layer)
      await ops.applyAdjustments(t('调整', 'Adjust'), p)
    }
    return { applied: p }
  })

  reg('filter', async (a) => {
    if (a.layer) targetLayer(a.layer)
    const n = a.name
    const args = {
      blur: () => ['blur', { sigma: a.radius ?? 4 }],
      motionBlur: () => ['motion', { angle: a.angle ?? 0, dist: a.distance ?? 20 }],
      radialBlur: () => ['radial', { amount: a.amount ?? 20, cx: a.x ?? W() / 2, cy: a.y ?? H() / 2 }],
      sharpen: () => ['unsharp', { amount: (a.amount ?? 80) / 100, radius: a.radius ?? 1.5, threshold: a.threshold ?? 2 }],
      denoise: () => ['denoise', { strength: a.amount ?? 40 }],
      despeckle: () => ['median', {}],
      pixelate: () => ['pixelate', { size: a.size ?? 12 }],
      emboss: () => ['convolve', { kernel: KERNELS.emboss[0], divisor: 1, offset: 128 }],
      edges: () => ['convolve', { kernel: KERNELS.edges[0], divisor: 1, offset: 0 }]
    }[n]
    if (!args) throw new Error('Unknown filter ' + n)
    const [op, arg] = args()
    await ops.applyFilter(n, op, arg)
    return { ok: true }
  })

  reg('transform', async (a) => {
    switch (a.action) {
      case 'rotate': {
        const d = ((Number(a.angle) % 360) + 360) % 360
        if (d === 90) ops.rotate90(1)
        else if (d === 270) ops.rotate90(-1)
        else if (d === 180) ops.rotate180()
        else ops.rotateBy(Number(a.angle), a.canvas || 'expand', a.background || null)
        break
      }
      case 'flip':
        ops.flip(a.direction !== 'vertical')
        break
      case 'resize': {
        let w = a.width
        let h = a.height
        if (a.scale) {
          w = W() * a.scale
          h = H() * a.scale
        } else if (w && !h) h = (H() * w) / W()
        else if (h && !w) w = (W() * h) / H()
        if (!w || !h) throw new Error('Give width and/or height, or scale')
        await ops.resize(w, h, a.method || 'lanczos')
        break
      }
      case 'crop':
        ops.crop({ x: a.x || 0, y: a.y || 0, w: a.width || W(), h: a.height || H() })
        break
      case 'canvasSize':
        ops.canvasSize(a.width || W(), a.height || H(), a.anchor ?? 4, a.background || null)
        break
      case 'trim':
        ops.trim(a.tolerance ?? 8)
        break
      case 'straighten':
        await ops.autoStraighten()
        break
      default:
        throw new Error('Unknown action ' + a.action)
    }
    return { width: W(), height: H() }
  })

  reg('annotate', (a) => {
    const l = a.layer ? targetLayer(a.layer) : vectorLayer(true)
    if (l.kind !== 'vector') throw new Error('Annotations go on an annotation (vector) layer')
    const added = (a.objects || []).map(toObject)
    l.objects = l.objects.concat(added)
    commit(t('添加标注', 'Add annotation'))
    return { layer: l.id, added: added.map((o) => objectInfo(o, l)) }
  })

  reg('editAnnotation', (a) => {
    for (const l of layers()) {
      if (l.kind !== 'vector') continue
      const o = l.objects.find((q) => q.id === a.id)
      if (!o) continue
      if (a.delete) l.objects = l.objects.filter((q) => q !== o)
      else {
        const n = Object.assign({}, o, patchOf(a))
        l.objects = l.objects.map((q) => (q === o ? n : q))
      }
      commit(a.delete ? t('删除标注', 'Delete annotation') : t('修改标注', 'Edit annotation'))
      return { ok: true }
    }
    throw new Error('No annotation with id ' + a.id)
  })

  reg('redact', async (a) => {
    const rects = (a.rects || []).map((r) => Object.assign({}, r, { ellipse: !!r.ellipse }))
    if (!rects.length) throw new Error('No rects')
    await ops.redact(rects, a.mode || 'mosaic', a.strength || 14, a.color || '#000000')
    return { redacted: rects.length }
  })

  reg('layers', async (a) => {
    const act = a.action
    if (act === 'add') ops.addLayer(a.kind === 'annotation' || a.kind === 'vector' ? 'vector' : 'raster', a.name ? { name: a.name } : undefined)
    else if (act === 'addImage') {
      const buf = await studio.fs.read(ws(a.path))
      const { decode } = await import('./codec.js')
      const r = await decode(buf, extOf(a.path))
      let c = r.frames[0].canvas
      if (a.width || a.height) {
        const w = a.width || (c.width * a.height) / c.height
        const h = a.height || (c.height * a.width) / c.width
        const { resizeTo } = await import('./codec.js')
        c = resizeTo(c, Math.round(w), Math.round(h))
      }
      ops.addImageLayer(c, a.name || stem(a.path), a.x ?? Math.round((W() - c.width) / 2), a.y ?? Math.round((H() - c.height) / 2))
    } else {
      const l = targetLayer(a.id)
      if (act === 'select') setActive(l.id)
      else if (act === 'duplicate') ops.duplicateLayer(l)
      else if (act === 'delete') ops.deleteLayer(l)
      else if (act === 'mergeDown') ops.mergeDown(l)
      else if (act === 'flatten') ops.flatten()
      else if (act === 'rasterize') ops.rasterize(l)
      else if (act === 'moveUp') ops.moveLayer(l, 1)
      else if (act === 'moveDown') ops.moveLayer(l, -1)
      else if (act === 'set') {
        for (const k of ['name', 'opacity', 'blend', 'visible', 'locked']) if (a[k] !== undefined) l[k] = a[k]
        if (a.x !== undefined && l.kind === 'raster') l.x = a.x
        if (a.y !== undefined && l.kind === 'raster') l.y = a.y
        commit(t('图层属性', 'Layer properties'))
      } else if (act === 'addMask') ops.addMask(l, true)
      else if (act === 'invertMask') ops.invertMask(l)
      else if (act === 'applyMask') ops.applyMask(l)
      else if (act === 'deleteMask') ops.deleteMask(l)
      else throw new Error('Unknown action ' + act)
    }
    return { layers: layers().map(layerInfo).reverse(), activeLayer: F().active }
  })

  reg('select', (a) => {
    if (a.action === 'none') {
      deselect()
      return { selection: null }
    }
    if (a.action === 'all') {
      setSelection(shapeMask(rectPath({ x: 0, y: 0, w: W(), h: H() }), 0), 'new', t('全选', 'Select all'))
    } else {
      const r = { x: a.x, y: a.y, w: a.width, h: a.height }
      setSelection(shapeMask(a.shape === 'ellipse' ? ellipsePath(r) : rectPath(r), a.feather || 0), a.mode || 'new', t('选区', 'Selection'))
    }
    return { selection: D.sel ? D.sel.bounds : null }
  })

  reg('removeBackground', async (a = {}) => act.removeBg({ model: a.quality === 'high' ? 'ormbg' : 'u2netp', output: a.output || 'mask' }))
  reg('upscale', async (a = {}) => act.upscaleImage({ model: a.scale === 4 ? 'swin4x' : 'swin2x' }))
  reg('inpaint', async (a = {}) => act.inpaintRegion(a.rects))
  reg('ocr', async (a = {}) => {
    const r = await act.runOcr(a.language || 'chi_sim+eng', a.region)
    return { text: r.text.trim(), lines: r.lines.map((l) => ({ text: l.text.trim(), confidence: Math.round(l.confidence), box: l.bbox })) }
  })
  reg('readBarcodes', async (a = {}) => act.readCodes(a.region))
  reg('detectFaces', async (a = {}) => {
    if (!a.redact || a.redact === 'none') {
      const faces = await ai.detectFaces(composite())
      return { faces: faces.map((f) => ({ x: Math.round(f.x), y: Math.round(f.y), w: Math.round(f.w), h: Math.round(f.h), score: Math.round(f.score * 100) / 100 })) }
    }
    return act.redactFaces(a.redact)
  })
  reg('generateBarcode', async (a) => {
    const r = await ai.makeBarcode(a.text, { format: a.format || 'QRCode', size: a.size || 512, ecLevel: a.ecLevel || 'M', fg: a.color || '#000000', bg: a.background || '#ffffff', quiet: true, hrt: true })
    if (a.path) {
      const isSvg = /\.svg$/i.test(a.path)
      const data = isSvg && r.svg ? r.svg : await (await new Promise((res) => r.canvas.toBlob(res, 'image/png'))).arrayBuffer()
      await studio.fs.write(ws(a.path), data)
      return { written: a.path }
    }
    ops.addImageLayer(r.canvas, a.format || 'QRCode', a.x ?? Math.round((W() - r.canvas.width) / 2), a.y ?? Math.round((H() - r.canvas.height) / 2))
    return { layer: F().active, width: r.canvas.width, height: r.canvas.height }
  })

  reg('watermark', (a) => {
    const m = Math.min(W(), H())
    ops.watermark({ text: a.text, size: a.size || Math.max(12, Math.round(m * 0.04)), color: a.color || '#ffffff', outline: a.outline === false ? null : 'rgba(0,0,0,.6)', bold: a.bold !== false, opacity: a.opacity ?? 0.6, position: a.position || 'br', angle: a.angle || 0 }, a.asLayer !== false)
    return { ok: true }
  })

  reg('export', async (a) => {
    const ext = extOf(a.path)
    const fmt = formatOf(ext)
    if (!fmt || !fmt.write) throw new Error('Cannot write .' + ext)
    const buf = await encodeDoc(fmt.id, { quality: a.quality, lossless: a.lossless, colors: a.colors, width: a.width, height: a.height, scale: a.scale, meta: a.metadata, allFrames: a.allFrames, sizes: a.sizes, optimize: a.optimize, svgMode: a.svgMode })
    await studio.fs.write(ws(a.path), buf)
    return { written: a.path, bytes: buf.byteLength, format: fmt.label }
  })

  reg('batch', async (a) => {
    let paths = a.paths || []
    if (a.extensions || a.folder) {
      const exts = new Set((a.extensions || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'tif', 'tiff', 'bmp', 'gif', 'avif']).map((e) => e.replace(/^\./, '').toLowerCase()))
      const all = await studio.fs.files({})
      const dir = a.folder ? ws(a.folder).replace(/\/$/, '') + '/' : '/'
      paths = paths.concat(all.filter((p) => p.startsWith(dir) && exts.has(extOf(p)) && (a.recursive || !p.slice(dir.length).includes('/'))))
    }
    if (!paths.length) throw new Error('No input files')
    const o = Object.assign({}, a.options || {}, { out: 'folder', folder: ws(a.output || 'output') })
    return runBatch(paths.map((p) => ({ name: p.split('/').pop(), path: ws(p) })), o)
  })

  reg('generateIcons', async (a = {}) => {
    const files = await generateIconFiles(a.sets || ['favicon', 'pwa', 'electron'], { source: composite(), padding: a.padding || 0, bg: a.background || null, radius: a.radius || 0 })
    const dir = ws(a.output || stem(D.meta.fileName || 'image') + '-icons').replace(/\/$/, '')
    for (const f of files) await studio.fs.write(dir + '/' + f.name, typeof f.data === 'string' ? f.data : f.data instanceof Uint8Array ? f.data.buffer : f.data)
    return { folder: dir, files: files.map((f) => f.name) }
  })

  reg('palette', async (a = {}) => {
    const pal = extractPalette(composite(), a.count || 8)
    const ph = await placeholders(composite())
    return { colors: pal.map((p) => ({ hex: p.hex, share: Math.round(p.share * 1000) / 10 })), blurhash: ph.blurhash, dominant: ph.dominant, average: ph.average }
  })

  reg('metadata', async (a = {}) => {
    const m = D.meta
    if (a.action === 'edit' || a.mode || a.artist !== undefined || a.copyright !== undefined || a.description !== undefined) {
      if (a.mode) m.metaMode = a.mode
      if (a.artist !== undefined || a.copyright !== undefined || a.description !== undefined) m.metaEdits = Object.assign({}, m.metaEdits, a.artist !== undefined ? { Artist: a.artist } : null, a.copyright !== undefined ? { Copyright: a.copyright } : null, a.description !== undefined ? { ImageDescription: a.description } : null)
      m.metaDirty = true
      studio.setDirty(true)
      return { mode: m.metaMode, edits: m.metaEdits || null, note: m.format && m.format.id === 'jpeg' ? 'Written when the file is saved.' : 'EXIF is only kept in JPEG; other formats are saved without it.' }
    }
    return m.exif ? { groups: m.exif.groups, gps: m.exif.gps } : { groups: {} }
  })

  reg('history', (a = {}) => {
    const n = Math.max(1, a.steps || 1)
    for (let i = 0; i < n; i++) (a.action === 'redo' ? redo : undo)()
    return { ok: true }
  })

  reg('frames', (a = {}) => {
    if (a.action === 'goto') app.setFrame(Math.max(0, Math.min(D.frames.length - 1, (a.frame || 1) - 1)))
    else if (a.action === 'setDelay') {
      for (const i of parseFrames(a.frame ?? 'all')) D.frames[i].delay = Math.max(10, a.delay || 100)
      commit(t('帧时长', 'Frame duration'))
    } else throw new Error('Unknown action ' + a.action)
    return { frames: D.frames.length, current: D.cur + 1, delays: D.frames.map((f) => f.delay) }
  })

  reg('screenshot', (a = {}) => {
    if (a.frame) app.setFrame(Math.max(0, Math.min(D.frames.length - 1, a.frame - 1)))
    return `Showing ${D.meta.fileName}, ${W()}×${H()}px`
  })
}
