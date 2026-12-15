/**
 * 交互工具：移动 / 抓手 / 缩放、选区（矩形 / 椭圆 / 套索 / 魔棒）、裁剪、画笔 / 橡皮擦 / 填充、
 * 标注（矩形 / 椭圆 / 直线 / 箭头 / 手绘 / 文字 / 编号）、打码、修复画笔、取色、测量
 */
import { t, $, h, I, canvas, ctx2d, cloneCanvas, load, store, emit, on, toast, clamp, hex, colorStrings, copyText, busy, uid } from './core.js'
import { D, W, H, activeLayer, layers, layerById, commit, touch, editableRaster, putRaster, vectorLayer, ensureRaster, composite, maskAlpha, setActive } from './doc.js'
import { V, invalidate, toDoc, toScreen, zoomStep, panBy, guideAt, startGuideDrag } from './view.js'
import { bbox, hit, moveObject, resizeObject, FONTS } from './objects.js'
import { setSelection, shapeMask, rectPath, ellipsePath, polyPath, wandMask, deselect } from './selection.js'
import { crop, redact, runWorker, rotateBy, pickColor, cancelFilters } from './ops.js'

/* ---------------- 共享状态 ---------------- */

const DEF = {
  fg: '#e5534b',
  bg: '#ffffff',
  brush: { size: 12, hardness: 0.85, opacity: 1 },
  eraser: { size: 24, hardness: 0.9, opacity: 1 },
  fill: { tol: 32, contiguous: true, all: false },
  shape: { stroke: '#e5534b', fill: '', lw: 4, radius: 0, dash: false, shadow: false, opacity: 1 },
  arrow: { stroke: '#e5534b', lw: 5, head: 'solid', both: false, dash: false, shadow: false, opacity: 1 },
  pen: { stroke: '#e5534b', lw: 4, highlighter: false, opacity: 1 },
  text: { size: 32, font: 'sans', color: '#ffffff', bold: true, italic: false, bg: '', outline: '#000000', outlineW: 2, align: 'left', shadow: false },
  marker: { r: 18, fill: '#e5534b', color: '#ffffff', ring: '#ffffff' },
  mosaic: { mode: 'mosaic', strength: 14, shape: 'rect', color: '#000000' },
  wand: { tol: 32, contiguous: true, all: true },
  sel: { mode: 'new', feather: 0 },
  crop: { ratio: 'free' },
  heal: { size: 28 },
  picker: { sample: 1 }
}
export const S = load('tools', DEF)
for (const k in DEF) if (typeof DEF[k] === 'object') S[k] = Object.assign({}, DEF[k], S[k] || {})
const save = () => store('tools', S)

export const ST = {
  tool: 'move',
  sel: null, // 选中的标注 { layer, id }
  editing: null, // 正在编辑的文字
  space: false,
  crop: null, // 裁剪框
  measure: null,
  lastColor: null
}

/* ---------------- 工具表 ---------------- */

export const TOOLS = [
  { id: 'move', key: 'v', icon: I.move, label: ['移动 / 选择对象', 'Move / select'], hint: ['拖动移动图层或标注；双击文字修改；Delete 删除选中的标注；方向键微调', 'Drag to move the layer or an annotation; double-click text to edit; Delete removes; arrow keys nudge'] },
  { id: 'hand', key: 'h', icon: I.hand, label: ['抓手（空格）', 'Hand (Space)'], hint: ['拖动画面', 'Drag to pan'] },
  { id: 'zoom', key: 'z', icon: I.zoom, label: ['缩放', 'Zoom'], hint: ['点击放大，按住 Alt 点击缩小', 'Click to zoom in, Alt-click to zoom out'] },
  null,
  { id: 'marquee', key: 'm', icon: I.marquee, label: ['矩形选区', 'Rectangle select'], hint: ['拖动选择；Shift 加选、Alt 减选、Shift+Alt 交叉；按住 Shift 开始画正方形', 'Drag to select; Shift add, Alt subtract, Shift+Alt intersect'] },
  { id: 'ellsel', key: 'shift+m', icon: I.ellsel, label: ['椭圆选区', 'Ellipse select'], hint: ['拖动选择；Shift 加选、Alt 减选', 'Drag to select; Shift add, Alt subtract'] },
  { id: 'lasso', key: 'l', icon: I.lasso, label: ['套索', 'Lasso'], hint: ['按住拖动画出选区', 'Drag freehand to select'] },
  { id: 'wand', key: 'w', icon: I.wand, label: ['魔棒', 'Magic wand'], hint: ['点击选择颜色相近的区域；Shift 加选、Alt 减选', 'Click to select similar colors; Shift add, Alt subtract'] },
  { id: 'crop', key: 'c', icon: I.crop, label: ['裁剪', 'Crop'], hint: ['拖出裁剪框，拖动边角调整；Enter 确认，Esc 取消', 'Drag a crop box, adjust the handles; Enter applies, Esc cancels'] },
  null,
  { id: 'brush', key: 'b', icon: I.brush, label: ['画笔', 'Brush'], hint: ['在当前图层上画；按住 Shift 画直线；Alt 点击取色；[ ] 调整大小', 'Paint on the layer; Shift for straight lines; Alt-click picks a color; [ ] change size'] },
  { id: 'eraser', key: 'e', icon: I.eraser, label: ['橡皮擦', 'Eraser'], hint: ['擦成透明；[ ] 调整大小', 'Erase to transparent; [ ] change size'] },
  { id: 'fill', key: 'g', icon: I.fill, label: ['油漆桶', 'Paint bucket'], hint: ['点击填充颜色相近的区域', 'Click to fill an area of similar color'] },
  null,
  { id: 'rect', key: 'r', icon: I.rect, label: ['矩形 / 高亮框', 'Rectangle / highlight'], hint: ['拖动画矩形；Shift 画正方形', 'Drag to draw; Shift for a square'] },
  { id: 'ellipse', key: 'o', icon: I.ellipse, label: ['椭圆', 'Ellipse'], hint: ['拖动画椭圆；Shift 画圆', 'Drag to draw; Shift for a circle'] },
  { id: 'line', key: 'shift+l', icon: I.line, label: ['直线', 'Line'], hint: ['拖动画直线；Shift 吸附 45°', 'Drag to draw; Shift snaps to 45°'] },
  { id: 'arrow', key: 'a', icon: I.arrow, label: ['箭头', 'Arrow'], hint: ['拖动画箭头；Shift 吸附 45°', 'Drag to draw; Shift snaps to 45°'] },
  { id: 'pen', key: 'p', icon: I.pen, label: ['手绘 / 荧光笔', 'Pen / highlighter'], hint: ['按住拖动手绘（可编辑的标注）', 'Drag to draw freehand (editable)'] },
  { id: 'text', key: 't', icon: I.text, label: ['文字', 'Text'], hint: ['点击添加文字；Ctrl+Enter 或点击别处完成', 'Click to add text; Ctrl+Enter or click elsewhere to finish'] },
  { id: 'marker', key: 'n', icon: I.marker, label: ['编号标记', 'Number marker'], hint: ['点击放置 1、2、3… 编号', 'Click to place numbered markers'] },
  null,
  { id: 'mosaic', key: 'x', icon: I.mosaic, label: ['打码（马赛克 / 模糊 / 遮挡）', 'Redact (mosaic / blur / bar)'], hint: ['拖出要打码的区域', 'Drag over the area to redact'] },
  { id: 'heal', key: 'j', icon: I.heal, label: ['去除杂物（修复画笔）', 'Remove object (healing brush)'], hint: ['涂抹要去掉的东西，松开后自动用周围内容填补', 'Paint over what to remove; it is filled from the surroundings when you release'] },
  { id: 'picker', key: 'i', icon: I.picker, label: ['取色器', 'Color picker'], hint: ['点击取前景色，Alt 点击取背景色；颜色值会复制到剪贴板', 'Click for the foreground color, Alt-click for the background; the value is copied'] },
  { id: 'measure', key: 'u', icon: I.ruler, label: ['测量', 'Measure'], hint: ['拖动测量距离和角度', 'Drag to measure distance and angle'] }
]
export const toolDef = (id) => TOOLS.find((x) => x && x.id === id)

const ANNOT = new Set(['rect', 'ellipse', 'line', 'arrow', 'pen', 'text', 'marker'])

export function setTool(id) {
  if (ST.tool === id) return
  finishText()
  if (ST.tool === 'crop' && id !== 'crop') ST.crop = null
  if (id !== 'measure') ST.measure = null
  ST.tool = id
  if (!ANNOT.has(id) && id !== 'move') ST.sel = null
  if (id === 'crop') ST.crop = { x: 0, y: 0, w: W(), h: H() }
  emit('tool', id)
  updateCursor()
  invalidate()
}

/* ---------------- 选中的标注 ---------------- */

export function selectedObject() {
  if (!ST.sel) return null
  const l = layerById(ST.sel.layer)
  if (!l || !l.objects) return null
  const o = l.objects.find((q) => q.id === ST.sel.id)
  return o ? { layer: l, obj: o } : null
}
export function selectObject(layer, obj) {
  ST.sel = obj ? { layer: layer.id, id: obj.id } : null
  if (layer) setActive(layer.id)
  emit('objsel')
  invalidate()
}
export function deleteSelectedObject() {
  const s = selectedObject()
  if (!s) return false
  s.layer.objects = s.layer.objects.filter((o) => o !== s.obj)
  ST.sel = null
  commit(t('删除标注', 'Delete annotation'))
  emit('objsel')
  return true
}
/** 修改选中对象的样式（属性栏） */
export function styleSelected(patch, label) {
  const s = selectedObject()
  if (!s) return
  const n = Object.assign({}, s.obj, patch)
  s.layer.objects = s.layer.objects.map((o) => (o === s.obj ? n : o))
  commit(label || t('修改标注', 'Edit annotation'))
}

function hitObject(p) {
  const tol = 4 / V.zoom
  const ls = layers()
  for (let i = ls.length - 1; i >= 0; i--) {
    const l = ls[i]
    if (l.kind !== 'vector' || !l.visible || l.locked) continue
    for (let k = l.objects.length - 1; k >= 0; k--) if (hit(l.objects[k], p.x, p.y, tol)) return { layer: l, obj: l.objects[k] }
  }
  return null
}

/** 选中对象的控制点（屏幕坐标） */
function handlesOf(o) {
  if (o.type === 'line' || o.type === 'arrow') {
    const a = toScreen(o.x1, o.y1)
    const b = toScreen(o.x2, o.y2)
    return [
      { k: 'p1', x: a.x, y: a.y },
      { k: 'p2', x: b.x, y: b.y }
    ]
  }
  const b = bbox(o)
  const a = toScreen(b.x, b.y)
  const c = toScreen(b.x + b.w, b.y + b.h)
  const mx = (a.x + c.x) / 2
  const my = (a.y + c.y) / 2
  const all = [
    { k: 'nw', x: a.x, y: a.y },
    { k: 'n', x: mx, y: a.y },
    { k: 'ne', x: c.x, y: a.y },
    { k: 'e', x: c.x, y: my },
    { k: 'se', x: c.x, y: c.y },
    { k: 's', x: mx, y: c.y },
    { k: 'sw', x: a.x, y: c.y },
    { k: 'w', x: a.x, y: my }
  ]
  return o.type === 'text' || o.type === 'marker' ? all.filter((q) => q.k.length === 2) : all
}
function handleAt(o, e) {
  const r = V.cv.getBoundingClientRect()
  const sx = e.clientX - r.left
  const sy = e.clientY - r.top
  return handlesOf(o).find((q) => Math.abs(q.x - sx) <= 6 && Math.abs(q.y - sy) <= 6) || null
}

/* ---------------- 指针事件（app.js 转过来） ---------------- */

let drag = null

function selMode(e) {
  if (e.shiftKey && e.altKey) return 'int'
  if (e.shiftKey) return 'add'
  if (e.altKey) return 'sub'
  return S.sel.mode
}

function constrain(p0, p, e, square) {
  if (!e.shiftKey) return p
  if (square) {
    const d = Math.max(Math.abs(p.x - p0.x), Math.abs(p.y - p0.y))
    return { x: p0.x + Math.sign(p.x - p0.x || 1) * d, y: p0.y + Math.sign(p.y - p0.y || 1) * d }
  }
  const a = Math.round(Math.atan2(p.y - p0.y, p.x - p0.x) / (Math.PI / 4)) * (Math.PI / 4)
  const len = Math.hypot(p.x - p0.x, p.y - p0.y)
  return { x: p0.x + Math.cos(a) * len, y: p0.y + Math.sin(a) * len }
}
const normRect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) })

export function pointerDown(e) {
  const p = toDoc(e.clientX, e.clientY)
  const tool = ST.space || e.button === 1 ? 'hand' : ST.tool
  if (ST.editing && tool !== 'text') finishText()
  if (tool === 'hand') {
    drag = { kind: 'pan', last: { x: e.clientX, y: e.clientY } }
    return
  }
  if (tool === 'zoom') {
    const r = V.cv.getBoundingClientRect()
    zoomStep(e.altKey ? -1 : 1, e.clientX - r.left, e.clientY - r.top)
    return
  }
  if (e.button === 2) return
  // 标注：先看是不是点在已有的对象 / 控制点上
  if (tool === 'move' || ANNOT.has(tool)) {
    const s = selectedObject()
    if (s) {
      const hd = handleAt(s.obj, e)
      if (hd) {
        drag = { kind: 'handle', h: hd.k, layer: s.layer, obj: s.obj, from: JSON.parse(JSON.stringify(s.obj)), b0: bbox(s.obj), p0: p }
        return
      }
    }
    const hitO = hitObject(p)
    if (hitO && (tool === 'move' || tool === hitO.obj.type || tool === 'text' || e.detail > 1)) {
      selectObject(hitO.layer, hitO.obj)
      if (e.detail > 1 && hitO.obj.type === 'text') {
        editText(hitO.layer, hitO.obj)
        return
      }
      drag = { kind: 'moveobj', layer: hitO.layer, obj: hitO.obj, p0: p, moved: false }
      return
    }
    if (tool === 'move') {
      const g = guideAt(e.clientX, e.clientY)
      if (g) {
        startGuideDrag(e, g)
        return
      }
      if (ST.sel) selectObject(null, null)
      const l = activeLayer()
      if (l && l.kind === 'raster' && !l.locked) drag = { kind: 'movelayer', layer: l, p0: p, x0: l.x || 0, y0: l.y || 0 }
      else if (l && l.locked) toast(t('图层已锁定', 'The layer is locked'))
      return
    }
  }
  switch (tool) {
    case 'marquee':
    case 'ellsel':
      drag = { kind: 'sel', shape: tool === 'marquee' ? 'rect' : 'ellipse', p0: p, p, mode: selMode(e) }
      break
    case 'lasso':
      drag = { kind: 'lasso', pts: [p.x, p.y], mode: selMode(e) }
      break
    case 'wand': {
      const src = S.wand.all ? composite() : layerCanvasFull(activeLayer())
      const m = wandMask(p.x, p.y, S.wand.tol, S.wand.contiguous, src)
      if (m) setSelection(m, selMode(e), t('魔棒', 'Magic wand'))
      break
    }
    case 'crop':
      cropDown(e, p)
      break
    case 'brush':
    case 'eraser':
      if (e.altKey && tool === 'brush') {
        pick(p, false)
        return
      }
      strokeStart(tool, p, e)
      break
    case 'heal':
      healStart(p)
      break
    case 'fill':
      bucket(p)
      break
    case 'rect':
    case 'ellipse':
    case 'line':
    case 'arrow':
    case 'pen':
      annotStart(tool, p)
      break
    case 'text':
      textAt(p)
      break
    case 'marker':
      addMarker(p)
      break
    case 'mosaic':
      drag = { kind: 'mosaic', p0: p, p }
      break
    case 'picker':
      pick(p, e.altKey)
      break
    case 'measure':
      ST.measure = { x1: p.x, y1: p.y, x2: p.x, y2: p.y }
      drag = { kind: 'measure' }
      break
  }
  invalidate()
}

export function pointerMove(e) {
  const p = toDoc(e.clientX, e.clientY)
  ST.hover = p
  if (!drag) {
    updateCursor(e)
    if (ST.tool === 'brush' || ST.tool === 'eraser' || ST.tool === 'heal') invalidate()
    return
  }
  switch (drag.kind) {
    case 'pan':
      panBy(e.clientX - drag.last.x, e.clientY - drag.last.y)
      drag.last = { x: e.clientX, y: e.clientY }
      break
    case 'movelayer': {
      let dx = Math.round(p.x - drag.p0.x)
      let dy = Math.round(p.y - drag.p0.y)
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0)
      drag.layer.x = drag.x0 + dx
      drag.layer.y = drag.y0 + dy
      drag.moved = dx || dy
      touch('move')
      break
    }
    case 'moveobj': {
      const dx = p.x - drag.p0.x
      const dy = p.y - drag.p0.y
      if (!drag.moved && Math.hypot(dx, dy) * V.zoom < 2) break
      if (!drag.moved) {
        // 第一次移动时复制一份对象（历史记录里的旧对象不变）
        const n = Object.assign({}, drag.obj, drag.obj.points ? { points: drag.obj.points.slice() } : null)
        drag.layer.objects = drag.layer.objects.map((o) => (o === drag.obj ? n : o))
        drag.obj = n
        drag.moved = true
      }
      moveObject(drag.obj, dx, dy)
      drag.p0 = p
      touch('move')
      break
    }
    case 'handle': {
      if (!drag.copied) {
        const n = Object.assign({}, drag.obj, drag.obj.points ? { points: drag.obj.points.slice() } : null)
        drag.layer.objects = drag.layer.objects.map((o) => (o === drag.obj ? n : o))
        drag.obj = n
        drag.copied = true
      }
      const o = drag.obj
      if (drag.h === 'p1' || drag.h === 'p2') {
        const other = drag.h === 'p1' ? { x: o.x2, y: o.y2 } : { x: o.x1, y: o.y1 }
        const q = constrain(other, p, e)
        if (drag.h === 'p1') {
          o.x1 = q.x
          o.y1 = q.y
        } else {
          o.x2 = q.x
          o.y2 = q.y
        }
      } else {
        const b = Object.assign({}, drag.b0)
        const k = drag.h
        if (k.includes('w')) {
          b.w = drag.b0.x + drag.b0.w - p.x
          b.x = p.x
        }
        if (k.includes('e')) b.w = p.x - drag.b0.x
        if (k.includes('n')) {
          b.h = drag.b0.y + drag.b0.h - p.y
          b.y = p.y
        }
        if (k.includes('s')) b.h = p.y - drag.b0.y
        if ((e.shiftKey || o.type === 'text' || o.type === 'marker') && k.length === 2 && drag.b0.w && drag.b0.h) {
          const s = Math.max(b.w / drag.b0.w, b.h / drag.b0.h)
          const nw = drag.b0.w * s
          const nh = drag.b0.h * s
          if (k.includes('w')) b.x = drag.b0.x + drag.b0.w - nw
          if (k.includes('n')) b.y = drag.b0.y + drag.b0.h - nh
          b.w = nw
          b.h = nh
        }
        if (b.w < 0) {
          b.x += b.w
          b.w = -b.w
        }
        if (b.h < 0) {
          b.y += b.h
          b.h = -b.h
        }
        resizeObject(o, drag.from, drag.b0, b)
      }
      touch('resize')
      break
    }
    case 'sel':
      drag.p = constrain(drag.p0, p, e, true)
      invalidate()
      break
    case 'lasso':
      drag.pts.push(p.x, p.y)
      invalidate()
      break
    case 'crop':
      cropMove(p, e)
      break
    case 'stroke':
      strokeMove(p, e)
      break
    case 'heal':
      healMove(p)
      break
    case 'annot':
      annotMove(p, e)
      break
    case 'mosaic':
      drag.p = constrain(drag.p0, p, e, true)
      invalidate()
      break
    case 'measure':
      ST.measure.x2 = p.x
      ST.measure.y2 = p.y
      if (e.shiftKey) {
        const q = constrain({ x: ST.measure.x1, y: ST.measure.y1 }, p, e)
        ST.measure.x2 = q.x
        ST.measure.y2 = q.y
      }
      emit('measure')
      invalidate()
      break
  }
}

export function pointerUp(e) {
  const d = drag
  drag = null
  if (!d) return
  switch (d.kind) {
    case 'movelayer':
      if (d.moved) commit(t('移动图层', 'Move layer'))
      break
    case 'moveobj':
      if (d.moved) commit(t('移动标注', 'Move annotation'))
      break
    case 'handle':
      if (d.copied) commit(t('调整标注', 'Resize annotation'))
      break
    case 'sel': {
      const r = normRect(d.p0, d.p)
      if (r.w < 1 || r.h < 1) {
        if (d.mode === 'new') deselect()
        break
      }
      setSelection(shapeMask(d.shape === 'rect' ? rectPath(r) : ellipsePath(r), S.sel.feather), d.mode, d.shape === 'rect' ? t('矩形选区', 'Rectangle selection') : t('椭圆选区', 'Ellipse selection'))
      break
    }
    case 'lasso':
      if (d.pts.length >= 6) setSelection(shapeMask(polyPath(d.pts), S.sel.feather), d.mode, t('套索', 'Lasso'))
      else if (d.mode === 'new') deselect()
      break
    case 'crop':
      cropUp()
      break
    case 'mosaic': {
      const r = normRect(d.p0, d.p)
      if (r.w >= 2 && r.h >= 2) {
        r.ellipse = S.mosaic.shape === 'ellipse'
        redact([r], S.mosaic.mode, S.mosaic.strength, S.mosaic.color).catch((err) => toast(err.message))
      }
      break
    }
    case 'measure':
      emit('measure')
      break
  }
  invalidate()
}

export function dblClick(e) {
  const p = toDoc(e.clientX, e.clientY)
  if (ST.tool === 'crop' && ST.crop) applyCrop()
  const hitO = hitObject(p)
  if (hitO && hitO.obj.type === 'text') editText(hitO.layer, hitO.obj)
}

function layerCanvasFull(l) {
  if (!l || l.kind !== 'raster') return composite()
  const c = canvas(W(), H())
  ctx2d(c).drawImage(l.canvas, l.x || 0, l.y || 0)
  return c
}

/* ---------------- 光标 ---------------- */

export function updateCursor(e) {
  const cv = V.cv
  if (!cv) return
  if (ST.space || (drag && drag.kind === 'pan')) return (cv.style.cursor = drag ? 'grabbing' : 'grab')
  let c = 'default'
  switch (ST.tool) {
    case 'hand':
      c = 'grab'
      break
    case 'zoom':
      c = e && e.altKey ? 'zoom-out' : 'zoom-in'
      break
    case 'brush':
    case 'eraser':
    case 'heal':
      c = 'none'
      break
    case 'text':
      c = 'text'
      break
    case 'move':
      c = 'default'
      if (e) {
        const s = selectedObject()
        const hd = s && handleAt(s.obj, e)
        if (hd) c = hd.k === 'p1' || hd.k === 'p2' ? 'crosshair' : hd.k + '-resize'
        else if (hitObject(toDoc(e.clientX, e.clientY))) c = 'move'
        else {
          const g = guideAt(e.clientX, e.clientY)
          if (g) c = g.dir === 'v' ? 'ew-resize' : 'ns-resize'
          else c = 'move'
        }
      }
      break
    case 'crop':
      c = 'crosshair'
      if (e && ST.crop) {
        const k = cropHandleAt(e)
        if (k) c = k === 'move' ? 'move' : k + '-resize'
      }
      break
    default:
      c = 'crosshair'
  }
  cv.style.cursor = c
}

/* ---------------- 画笔 / 橡皮擦 ---------------- */

function tip(size, hardness, color) {
  const s = Math.max(1, Math.ceil(size))
  const c = canvas(s, s)
  const x = ctx2d(c)
  const r = s / 2
  const g = x.createRadialGradient(r, r, 0, r, r, r)
  const hard = clamp(hardness, 0, 1)
  g.addColorStop(0, color)
  g.addColorStop(Math.min(0.99, hard), color)
  g.addColorStop(1, color.length === 7 ? color + '00' : 'rgba(0,0,0,0)')
  x.fillStyle = g
  x.fillRect(0, 0, s, s)
  return c
}

function strokeStart(tool, p, e) {
  const l = ensureRaster()
  if (l.locked) return toast(t('图层已锁定', 'The layer is locked'))
  const opt = tool === 'brush' ? S.brush : S.eraser
  const base = editableRaster(l)
  const stroke = canvas(W(), H())
  const st = { kind: 'stroke', tool, layer: l, base, stroke, opt, tip: tip(opt.size, opt.hardness, tool === 'brush' ? S.fg : '#000000'), last: p, work: cloneCanvas(base) }
  // Shift：和上一笔的终点连直线
  if (e.shiftKey && ST.lastStrokeEnd) {
    dab(st, ST.lastStrokeEnd, p)
  } else dab(st, p, p)
  l.canvas = st.work
  l.x = 0
  l.y = 0
  drag = st
  rebuild(st)
}
function dab(st, a, b) {
  const x = ctx2d(st.stroke)
  const size = st.opt.size
  const dist = Math.hypot(b.x - a.x, b.y - a.y)
  const step = Math.max(0.5, size * 0.12)
  const n = Math.max(1, Math.ceil(dist / step))
  for (let i = 0; i <= n; i++) {
    const tt = i / n
    const px = a.x + (b.x - a.x) * tt
    const py = a.y + (b.y - a.y) * tt
    x.drawImage(st.tip, px - size / 2, py - size / 2, size, size)
  }
}
let rebuildQueued = false
function rebuild(st) {
  if (rebuildQueued) return
  rebuildQueued = true
  requestAnimationFrame(() => {
    rebuildQueued = false
    const w = ctx2d(st.work)
    w.globalCompositeOperation = 'copy'
    w.drawImage(st.base, 0, 0)
    let s = st.stroke
    if (D.sel) {
      s = cloneCanvas(st.stroke)
      const sx = ctx2d(s)
      sx.globalCompositeOperation = 'destination-in'
      sx.drawImage(maskAlpha(D.sel.mask), 0, 0)
    }
    w.globalCompositeOperation = st.tool === 'eraser' ? 'destination-out' : 'source-over'
    w.globalAlpha = st.opt.opacity
    w.drawImage(s, 0, 0)
    w.globalAlpha = 1
    w.globalCompositeOperation = 'source-over'
    st.layer.v++
    touch('stroke')
  })
}
function strokeMove(p) {
  dab(drag, drag.last, p)
  drag.last = p
  rebuild(drag)
}
function strokeEnd(st) {
  ST.lastStrokeEnd = st ? st.last : null
  requestAnimationFrame(() => {
    const final = cloneCanvas(st.work)
    putRaster(st.layer, final)
    commit(st.tool === 'brush' ? t('画笔', 'Brush') : t('橡皮擦', 'Eraser'))
  })
}

/* ---------------- 修复画笔 ---------------- */

function healStart(p) {
  const l = ensureRaster()
  if (l.locked) return toast(t('图层已锁定', 'The layer is locked'))
  const m = canvas(W(), H())
  drag = { kind: 'heal', mask: m, last: p, layer: l }
  healDab(p, p)
}
function healDab(a, b) {
  const x = ctx2d(drag.mask)
  x.strokeStyle = '#fff'
  x.lineWidth = S.heal.size
  x.lineCap = 'round'
  x.lineJoin = 'round'
  x.beginPath()
  x.moveTo(a.x, a.y)
  x.lineTo(b.x + 0.01, b.y)
  x.stroke()
  invalidate()
}
function healMove(p) {
  healDab(drag.last, p)
  drag.last = p
}
let healPreview = null
// pointerUp 里 drag 已经清空，这里另外记下来
const _healEnd = async (st) => {
  const l = st.layer
  const c = editableRaster(l)
  const x = ctx2d(c)
  const img = x.getImageData(0, 0, c.width, c.height)
  const md = ctx2d(st.mask).getImageData(0, 0, c.width, c.height).data
  const bits = new Uint8Array(c.width * c.height)
  let any = 0
  for (let i = 0; i < bits.length; i++) if (md[i * 4 + 3] > 20) (bits[i] = 1), any++
  if (!any) return
  healPreview = st.mask
  busy(t('正在填补…', 'Filling…'), 0, cancelFilters)
  try {
    const out = await runWorker('inpaint', img, { mask: bits }, (p) => busy(t('正在填补…', 'Filling…'), p, cancelFilters))
    x.putImageData(out, 0, 0)
    putRaster(l, c)
    commit(t('去除杂物', 'Remove object'))
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message)
  } finally {
    healPreview = null
    busy(false)
    invalidate()
  }
}

/* ---------------- 油漆桶 ---------------- */

function bucket(p) {
  const l = ensureRaster()
  if (l.locked) return toast(t('图层已锁定', 'The layer is locked'))
  const src = S.fill.all ? composite() : layerCanvasFull(l)
  const m = wandMask(p.x, p.y, S.fill.tol, S.fill.contiguous, src)
  if (!m) return
  const c = editableRaster(l)
  const tmp = canvas(c.width, c.height)
  const tx = ctx2d(tmp)
  tx.fillStyle = S.fg
  tx.fillRect(0, 0, tmp.width, tmp.height)
  tx.globalCompositeOperation = 'destination-in'
  tx.drawImage(maskAlpha(m), 0, 0)
  if (D.sel) tx.drawImage(maskAlpha(D.sel.mask), 0, 0)
  ctx2d(c).drawImage(tmp, 0, 0)
  putRaster(l, c)
  commit(t('填充', 'Fill'))
}

/* ---------------- 标注 ---------------- */

function annotStart(tool, p) {
  const l = vectorLayer(true)
  if (l.locked) return toast(t('图层已锁定', 'The layer is locked'))
  let o
  const id = uid('o')
  if (tool === 'rect' || tool === 'ellipse') o = Object.assign({ id, type: tool, x: p.x, y: p.y, w: 0, h: 0 }, S.shape, { fill: S.shape.fill || null })
  else if (tool === 'line' || tool === 'arrow') o = Object.assign({ id, type: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y }, S.arrow)
  else o = Object.assign({ id, type: 'pen', points: [p.x, p.y] }, S.pen)
  if (tool === 'line') o.type = 'line'
  l.objects = l.objects.concat([o])
  drag = { kind: 'annot', layer: l, obj: o, p0: p }
  touch('annot')
}
function annotMove(p, e) {
  const o = drag.obj
  if (o.type === 'rect' || o.type === 'ellipse') {
    const q = constrain(drag.p0, p, e, true)
    Object.assign(o, normRect(drag.p0, q))
  } else if (o.type === 'line' || o.type === 'arrow') {
    const q = constrain(drag.p0, p, e)
    o.x2 = q.x
    o.y2 = q.y
  } else {
    const n = o.points.length
    if (Math.hypot(p.x - o.points[n - 2], p.y - o.points[n - 1]) * V.zoom >= 1.5) o.points.push(p.x, p.y)
  }
  touch('annot')
}
function annotEnd(st) {
  const o = st.obj
  const tiny = (o.type === 'rect' || o.type === 'ellipse') && (o.w < 2 || o.h < 2)
  const tinyLine = (o.type === 'line' || o.type === 'arrow') && Math.hypot(o.x2 - o.x1, o.y2 - o.y1) < 3
  if (tiny || tinyLine) {
    st.layer.objects = st.layer.objects.filter((q) => q !== o)
    touch('annot')
    return
  }
  commit(t('添加标注', 'Add annotation'))
  selectObject(st.layer, o)
}

function addMarker(p) {
  const l = vectorLayer(true)
  const n = l.objects.filter((o) => o.type === 'marker').reduce((m, o) => Math.max(m, Number(o.n) || 0), 0) + 1
  const o = Object.assign({ id: uid('o'), type: 'marker', x: p.x, y: p.y, n }, S.marker)
  l.objects = l.objects.concat([o])
  commit(t('添加编号', 'Add marker'))
  selectObject(l, o)
}

/* ---------------- 文字 ---------------- */

function textAt(p) {
  const l = vectorLayer(true)
  const o = Object.assign({ id: uid('o'), type: 'text', x: p.x, y: p.y - (S.text.size * 1.25) / 2, text: '' }, S.text)
  l.objects = l.objects.concat([o])
  touch('text')
  editText(l, o, true)
}

export function editText(l, o, isNew) {
  finishText()
  selectObject(l, o)
  const ta = h('textarea', { class: 'text-edit', spellcheck: 'false' })
  ta.value = o.text
  const place = () => {
    const b = bbox(Object.assign({}, o, { text: ta.value || ' ' }))
    const s = toScreen(b.x, b.y)
    Object.assign(ta.style, {
      left: s.x + 'px',
      top: s.y + 'px',
      font: `${o.italic ? 'italic ' : ''}${o.bold ? '700 ' : '400 '}${o.size * V.zoom}px ${FONTS[o.font] || FONTS.sans}`,
      lineHeight: o.size * 1.25 * V.zoom + 'px',
      color: o.color,
      minWidth: Math.max(40, b.w * V.zoom + 20) + 'px',
      height: b.h * V.zoom + 4 + 'px',
      textAlign: o.align || 'left',
      padding: (o.bg ? o.size * 0.35 * V.zoom : 0) + 'px'
    })
  }
  ST.editing = { layer: l, obj: o, ta, isNew, place }
  // 编辑时画面上先不画这段文字（只看输入框）
  o._hidden = true
  touch('text')
  $('stage').appendChild(ta)
  place()
  ta.addEventListener('input', place)
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault()
      finishText()
    }
  })
  ta.addEventListener('blur', () => setTimeout(() => ST.editing && ST.editing.ta === ta && finishText(), 0))
  setTimeout(() => {
    ta.focus()
    ta.select()
  })
}
export function finishText() {
  const ed = ST.editing
  if (!ed) return
  ST.editing = null
  const text = ed.ta.value.replace(/\s+$/, '')
  ed.ta.remove()
  delete ed.obj._hidden
  const l = ed.layer
  if (!text) {
    l.objects = l.objects.filter((o) => o !== ed.obj)
    if (ed.isNew) touch('text')
    else commit(t('删除文字', 'Delete text'))
    ST.sel = null
    emit('objsel')
    return
  }
  if (text === ed.obj.text && !ed.isNew) {
    touch('text')
    return
  }
  const n = Object.assign({}, ed.obj, { text })
  l.objects = l.objects.map((o) => (o === ed.obj ? n : o))
  commit(ed.isNew ? t('添加文字', 'Add text') : t('修改文字', 'Edit text'))
  selectObject(l, n)
}

/* ---------------- 取色 ---------------- */

function pick(p, toBg) {
  const c = pickColor(p.x, p.y, S.picker.sample)
  if (!c) return
  const hx = hex(c.r, c.g, c.b)
  if (toBg) S.bg = hx
  else S.fg = hx
  save()
  ST.lastColor = c
  emit('colors')
  copyText(colorStrings(c.r, c.g, c.b, c.a).hex)
}
export function setColor(which, v) {
  S[which] = v
  save()
  emit('colors')
}
export function swapColors() {
  const a = S.fg
  S.fg = S.bg
  S.bg = a
  save()
  emit('colors')
}

/* ---------------- 裁剪 ---------------- */

export const CROP_RATIOS = [
  ['free', ['自由', 'Free']],
  ['orig', ['原始比例', 'Original']],
  ['1:1', ['1:1', '1:1']],
  ['4:3', ['4:3', '4:3']],
  ['3:4', ['3:4', '3:4']],
  ['16:9', ['16:9', '16:9']],
  ['9:16', ['9:16', '9:16']],
  ['3:2', ['3:2', '3:2']],
  ['2:3', ['2:3', '2:3']],
  ['5:4', ['5:4', '5:4']],
  ['21:9', ['21:9', '21:9']]
]
function ratioValue() {
  const r = S.crop.ratio
  if (r === 'free') return 0
  if (r === 'orig') return W() / H()
  const [a, b] = r.split(':').map(Number)
  return a / b
}
export function setCropRatio(r) {
  S.crop.ratio = r
  save()
  const k = ratioValue()
  if (ST.crop && k) {
    // 以中心为准调整到这个比例，尽量大
    const c = ST.crop
    const cx = c.x + c.w / 2
    const cy = c.y + c.h / 2
    let w = c.w
    let hh = w / k
    if (hh > c.h) {
      hh = c.h
      w = hh * k
    }
    ST.crop = clampCrop({ x: cx - w / 2, y: cy - hh / 2, w, h: hh })
  }
  invalidate()
}
function clampCrop(c) {
  const x = clamp(c.x, 0, W() - 1)
  const y = clamp(c.y, 0, H() - 1)
  return { x, y, w: clamp(c.w, 1, W() - x), h: clamp(c.h, 1, H() - y) }
}
function cropHandleAt(e) {
  const c = ST.crop
  if (!c) return null
  const r = V.cv.getBoundingClientRect()
  const sx = e.clientX - r.left
  const sy = e.clientY - r.top
  const a = toScreen(c.x, c.y)
  const b = toScreen(c.x + c.w, c.y + c.h)
  const near = (v, w) => Math.abs(v - w) <= 7
  const inX = sx > a.x - 7 && sx < b.x + 7
  const inY = sy > a.y - 7 && sy < b.y + 7
  let k = ''
  if (inX && near(sy, a.y)) k += 'n'
  else if (inX && near(sy, b.y)) k += 's'
  if (inY && near(sx, a.x)) k += 'w'
  else if (inY && near(sx, b.x)) k += 'e'
  if (k) return k
  if (sx > a.x && sx < b.x && sy > a.y && sy < b.y) return 'move'
  return null
}
function cropDown(e, p) {
  const k = cropHandleAt(e)
  if (k) drag = { kind: 'crop', h: k, c0: Object.assign({}, ST.crop), p0: p }
  else {
    ST.crop = { x: clamp(p.x, 0, W()), y: clamp(p.y, 0, H()), w: 0, h: 0 }
    drag = { kind: 'crop', h: 'new', p0: { x: ST.crop.x, y: ST.crop.y } }
  }
}
function cropMove(p, e) {
  const k = ratioValue()
  const c0 = drag.c0
  let c
  if (drag.h === 'new') {
    let q = { x: clamp(p.x, 0, W()), y: clamp(p.y, 0, H()) }
    if (k) {
      const w = Math.abs(q.x - drag.p0.x)
      const hh = w / k
      q = { x: q.x, y: drag.p0.y + Math.sign(q.y - drag.p0.y || 1) * hh }
    }
    c = normRect(drag.p0, q)
  } else if (drag.h === 'move') {
    c = { x: clamp(c0.x + p.x - drag.p0.x, 0, W() - c0.w), y: clamp(c0.y + p.y - drag.p0.y, 0, H() - c0.h), w: c0.w, h: c0.h }
  } else {
    let x0 = c0.x
    let y0 = c0.y
    let x1 = c0.x + c0.w
    let y1 = c0.y + c0.h
    const hk = drag.h
    if (hk.includes('w')) x0 = clamp(p.x, 0, x1 - 1)
    if (hk.includes('e')) x1 = clamp(p.x, x0 + 1, W())
    if (hk.includes('n')) y0 = clamp(p.y, 0, y1 - 1)
    if (hk.includes('s')) y1 = clamp(p.y, y0 + 1, H())
    c = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
    if (k || e.shiftKey) {
      const kk = k || c0.w / c0.h
      if (hk === 'n' || hk === 's') c.w = c.h * kk
      else c.h = c.w / kk
      if (hk.includes('n')) c.y = y1 - c.h
      if (hk.includes('w')) c.x = x1 - c.w
    }
  }
  ST.crop = c
  emit('crop')
  invalidate()
}
function cropUp() {
  if (ST.crop && (ST.crop.w < 2 || ST.crop.h < 2)) ST.crop = { x: 0, y: 0, w: W(), h: H() }
  else if (ST.crop) ST.crop = clampCrop(ST.crop)
  emit('crop')
}
export function applyCrop() {
  if (!ST.crop) return
  const c = ST.crop
  ST.crop = null
  if (Math.round(c.w) === W() && Math.round(c.h) === H() && Math.round(c.x) === 0 && Math.round(c.y) === 0) {
    setTool('move')
    return
  }
  crop(c)
  setTool('move')
}
export function cancelCrop() {
  ST.crop = { x: 0, y: 0, w: W(), h: H() }
  invalidate()
}

/* ---------------- 叠加层绘制 ---------------- */

function drawHandles(x, list) {
  for (const q of list) {
    x.fillStyle = '#fff'
    x.strokeStyle = '#1f6feb'
    x.lineWidth = 1.5
    x.beginPath()
    x.rect(Math.round(q.x) - 4.5, Math.round(q.y) - 4.5, 9, 9)
    x.fill()
    x.stroke()
  }
}

export function overlay(x) {
  // 编辑中的文字对象不画（initView 之后 composite 会画；这里只画界面）
  const s = selectedObject()
  if (s && !ST.editing) {
    const b = bbox(s.obj)
    const a = toScreen(b.x, b.y)
    const c = toScreen(b.x + b.w, b.y + b.h)
    x.strokeStyle = '#1f6feb'
    x.lineWidth = 1
    x.setLineDash([4, 3])
    if (s.obj.type !== 'line' && s.obj.type !== 'arrow') x.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(c.x - a.x), Math.round(c.y - a.y))
    x.setLineDash([])
    drawHandles(x, handlesOf(s.obj))
  }
  const d = drag
  if (d && d.kind === 'sel') {
    const r = normRect(d.p0, d.p)
    const a = toScreen(r.x, r.y)
    x.strokeStyle = '#fff'
    x.setLineDash([4, 4])
    x.lineWidth = 1
    if (d.shape === 'rect') x.strokeRect(a.x + 0.5, a.y + 0.5, r.w * V.zoom, r.h * V.zoom)
    else {
      x.beginPath()
      x.ellipse(a.x + (r.w * V.zoom) / 2, a.y + (r.h * V.zoom) / 2, (r.w * V.zoom) / 2, (r.h * V.zoom) / 2, 0, 0, Math.PI * 2)
      x.stroke()
    }
    x.strokeStyle = '#000'
    x.lineDashOffset = 4
    if (d.shape === 'rect') x.strokeRect(a.x + 0.5, a.y + 0.5, r.w * V.zoom, r.h * V.zoom)
    else x.stroke()
    sizeTag(x, a.x, a.y + r.h * V.zoom + 6, Math.round(r.w) + ' × ' + Math.round(r.h))
  }
  if (d && d.kind === 'lasso') {
    x.strokeStyle = '#fff'
    x.lineWidth = 1
    x.setLineDash([4, 4])
    x.beginPath()
    for (let i = 0; i < d.pts.length; i += 2) {
      const q = toScreen(d.pts[i], d.pts[i + 1])
      i ? x.lineTo(q.x, q.y) : x.moveTo(q.x, q.y)
    }
    x.stroke()
  }
  if (d && d.kind === 'mosaic') {
    const r = normRect(d.p0, d.p)
    const a = toScreen(r.x, r.y)
    x.fillStyle = 'rgba(110,155,255,.25)'
    x.strokeStyle = '#6e9bff'
    x.lineWidth = 1.5
    x.beginPath()
    if (S.mosaic.shape === 'ellipse') x.ellipse(a.x + (r.w * V.zoom) / 2, a.y + (r.h * V.zoom) / 2, (r.w * V.zoom) / 2, (r.h * V.zoom) / 2, 0, 0, Math.PI * 2)
    else x.rect(a.x, a.y, r.w * V.zoom, r.h * V.zoom)
    x.fill()
    x.stroke()
  }
  // 裁剪框
  if (ST.tool === 'crop' && ST.crop) {
    const c = ST.crop
    const a = toScreen(c.x, c.y)
    const b = toScreen(c.x + c.w, c.y + c.h)
    x.fillStyle = 'rgba(0,0,0,.55)'
    x.beginPath()
    x.rect(0, 0, V.w, V.h)
    x.rect(a.x, a.y, b.x - a.x, b.y - a.y)
    x.fill('evenodd')
    x.strokeStyle = 'rgba(255,255,255,.5)'
    x.lineWidth = 1
    x.beginPath()
    for (let i = 1; i < 3; i++) {
      const gx = a.x + ((b.x - a.x) * i) / 3
      const gy = a.y + ((b.y - a.y) * i) / 3
      x.moveTo(Math.round(gx) + 0.5, a.y)
      x.lineTo(Math.round(gx) + 0.5, b.y)
      x.moveTo(a.x, Math.round(gy) + 0.5)
      x.lineTo(b.x, Math.round(gy) + 0.5)
    }
    x.stroke()
    x.strokeStyle = '#fff'
    x.lineWidth = 1.5
    x.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
    // 角标
    x.lineWidth = 4
    const L = 16
    for (const [cx, cy, dx, dy] of [
      [a.x, a.y, 1, 1],
      [b.x, a.y, -1, 1],
      [a.x, b.y, 1, -1],
      [b.x, b.y, -1, -1]
    ]) {
      x.beginPath()
      x.moveTo(cx + dx * L, cy)
      x.lineTo(cx, cy)
      x.lineTo(cx, cy + dy * L)
      x.stroke()
    }
    sizeTag(x, a.x, b.y + 8, Math.round(c.w) + ' × ' + Math.round(c.h))
  }
  // 测量
  if (ST.measure) {
    const m = ST.measure
    const a = toScreen(m.x1, m.y1)
    const b = toScreen(m.x2, m.y2)
    x.strokeStyle = '#ffd33d'
    x.lineWidth = 2
    x.beginPath()
    x.moveTo(a.x, a.y)
    x.lineTo(b.x, b.y)
    x.stroke()
    for (const q of [a, b]) {
      x.beginPath()
      x.arc(q.x, q.y, 4, 0, Math.PI * 2)
      x.fillStyle = '#ffd33d'
      x.fill()
    }
    const info = measureInfo()
    sizeTag(x, (a.x + b.x) / 2 + 8, (a.y + b.y) / 2 + 8, `${info.len.toFixed(1)} px · ${info.angle.toFixed(1)}°`)
  }
  // 笔刷光标
  const tool = ST.tool
  if (ST.hover && !ST.space && (tool === 'brush' || tool === 'eraser' || tool === 'heal')) {
    const size = tool === 'heal' ? S.heal.size : S[tool].size
    const q = toScreen(ST.hover.x, ST.hover.y)
    const r = Math.max(1, (size * V.zoom) / 2)
    x.lineWidth = 1
    x.strokeStyle = 'rgba(0,0,0,.8)'
    x.beginPath()
    x.arc(q.x, q.y, r, 0, Math.PI * 2)
    x.stroke()
    x.strokeStyle = 'rgba(255,255,255,.9)'
    x.beginPath()
    x.arc(q.x, q.y, Math.max(0.5, r - 1), 0, Math.PI * 2)
    x.stroke()
    x.fillStyle = '#fff'
    x.fillRect(q.x - 0.5, q.y - 3, 1, 6)
    x.fillRect(q.x - 3, q.y - 0.5, 6, 1)
  }
}
function sizeTag(x, lx, ly, text) {
  x.font = '11px ' + getComputedStyle(document.body).fontFamily
  const w = x.measureText(text).width + 10
  x.fillStyle = 'rgba(0,0,0,.7)'
  x.fillRect(lx, ly, w, 18)
  x.fillStyle = '#fff'
  x.textBaseline = 'middle'
  x.fillText(text, lx + 5, ly + 9)
}

/** 图片坐标系下的预览：修复画笔的涂抹区域 */
export function under(x) {
  const m = (drag && drag.kind === 'heal' && drag.mask) || healPreview
  if (m) {
    x.save()
    x.globalAlpha = 0.45
    const tint = canvas(m.width, m.height)
    const tx = ctx2d(tint)
    tx.drawImage(m, 0, 0)
    tx.globalCompositeOperation = 'source-in'
    tx.fillStyle = '#ff3b6b'
    tx.fillRect(0, 0, tint.width, tint.height)
    x.drawImage(tint, 0, 0)
    x.restore()
  }
}

export function measureInfo() {
  const m = ST.measure
  if (!m) return null
  const dx = m.x2 - m.x1
  const dy = m.y2 - m.y1
  return { dx, dy, len: Math.hypot(dx, dy), angle: (-Math.atan2(dy, dx) * 180) / Math.PI }
}
/** 按测量线拉直（让它变成水平或垂直） */
export function straightenByMeasure() {
  const i = measureInfo()
  if (!i || i.len < 2) return
  let a = i.angle
  // 离水平近就转到水平，离垂直近就转到垂直
  while (a > 45) a -= 90
  while (a < -45) a += 90
  ST.measure = null
  rotateBy(a, 'crop')
}

/* ---------------- 键盘 ---------------- */

export function keyDown(e) {
  if (ST.editing) return false
  const k = e.key
  if (k === ' ' && !e.repeat) {
    ST.space = true
    updateCursor()
    return true
  }
  if (ST.tool === 'crop' && ST.crop) {
    if (k === 'Enter') {
      applyCrop()
      return true
    }
    if (k === 'Escape') {
      setTool('move')
      return true
    }
  }
  if ((k === 'Delete' || k === 'Backspace') && ST.sel) return deleteSelectedObject()
  if (k === 'Escape' && ST.sel) {
    selectObject(null, null)
    return true
  }
  if (k === '[' || k === ']') {
    const key = ST.tool === 'heal' ? 'heal' : ST.tool === 'eraser' ? 'eraser' : 'brush'
    const cur = S[key].size
    S[key].size = clamp(Math.round(k === ']' ? cur * 1.2 + 1 : cur / 1.2 - 1), 1, 1000)
    save()
    emit('toolopts')
    invalidate()
    return true
  }
  if (k.startsWith('Arrow')) {
    const step = e.shiftKey ? 10 : 1
    const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0
    const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0
    const s = selectedObject()
    if (s) {
      const n = Object.assign({}, s.obj, s.obj.points ? { points: s.obj.points.slice() } : null)
      moveObject(n, dx, dy)
      s.layer.objects = s.layer.objects.map((o) => (o === s.obj ? n : o))
      commit(t('移动标注', 'Move annotation'))
      return true
    }
    if (ST.tool === 'move') {
      const l = activeLayer()
      if (l && l.kind === 'raster' && !l.locked) {
        l.x = (l.x || 0) + dx
        l.y = (l.y || 0) + dy
        commit(t('移动图层', 'Move layer'))
        return true
      }
    }
  }
  return false
}
export function keyUp(e) {
  if (e.key === ' ') {
    ST.space = false
    updateCursor()
  }
}

/* ---------------- pointerUp 需要拿到 drag：包装一下 ---------------- */

const _up = pointerUp
export function onPointerUp(e) {
  const d = drag
  if (d && d.kind === 'stroke') {
    drag = null
    strokeEnd(d)
    return
  }
  if (d && d.kind === 'heal') {
    drag = null
    healPreview = d.mask
    _healEnd(d)
    invalidate()
    return
  }
  if (d && d.kind === 'annot') {
    drag = null
    annotEnd(d)
    return
  }
  _up(e)
}

on('doc', () => {
  // 撤销后选中的对象可能已经不在了
  if (ST.sel && !selectedObject()) {
    ST.sel = null
    emit('objsel')
  }
  if (ST.editing && ST.editing.place) ST.editing.place()
})
on('zoom', () => ST.editing && ST.editing.place && ST.editing.place())
