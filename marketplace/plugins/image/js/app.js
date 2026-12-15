/**
 * 图片处理插件：入口。加载 / 保存、工具栏与菜单、快捷键、粘贴拖放、帧条、文件夹浏览、状态栏
 */
import { t, $, h, I, clear, canvas, ctx2d, on, emit, toast, load, store, extOf, menu, closeMenus, confirmDlg, promptDlg, copyImage, blobToCanvas, colorStrings, withBusy, initBusy, scaled } from './core.js'
import { D, F, W, H, layers, activeLayer, initDoc, commit, touch, undo, redo, canUndo, canRedo, isDirty, markSaved, composite, addFrameLayer, newLayer } from './doc.js'
import { V, invalidate, toDoc, toScreen, fit, setZoom, zoomStep, oneToOne, panBy, setOption, zoomLabel, initView, clearGuides } from './view.js'
import { decode } from './codec.js'
import { formatOf, sniff, ALL_EXTS } from './formats.js'
import { loadProject } from './project.js'
import { readMeta } from './meta.js'
import * as ops from './ops.js'
import * as tools from './tools.js'
import { S, ST, TOOLS, setTool } from './tools.js'
import { selectAll, deselect, invertSelection, featherSelection, growSelection, selectionFromAlpha } from './selection.js'
import { initPanels, buildTabs, showTab, INFO, renderColor, layerMenu, endPreview } from './panels.js'
import { initProps } from './props.js'
import * as dlg from './dialogs.js'
import { saveCurrent } from './save.js'
import * as act from './actions.js'
import { runDev } from './dev.js'
import { batchDialog } from './batch.js'
import { registerAgentTools } from './agent.js'

const st = { loaded: false, playing: 0, stripOn: load('strip', false), sideOn: load('side', true), clip: null, siblings: [] }

/* ================================================================ 加载 */

function showError(msg, detail) {
  const el = clear($('error'))
  el.hidden = false
  el.append(
    h('div', { style: { fontSize: '16px' }, text: msg }),
    detail ? h('pre', { text: detail }) : null,
    h('div', { class: 'row' }, h('button', { class: 'btn', text: t('用文本编辑器打开', 'Open in text editor'), onclick: () => studio.openText() }), h('button', { class: 'btn', text: t('重新加载', 'Reload'), onclick: () => studio.editor && studio.editor.reload() }))
  )
}

function blankDoc(w, hh, bg) {
  const c = canvas(w, hh)
  if (bg) {
    const x = ctx2d(c)
    x.fillStyle = bg
    x.fillRect(0, 0, w, hh)
  }
  return { frames: [{ canvas: c }], kind: 'single', info: { format: 'PNG' } }
}

async function onLoad(content, info) {
  // 语言随第一次 load 才到：界面若按另一种语言建好，就重建
  if (studio.locale !== builtLocale) applyLocale()
  $('error').hidden = true
  endPreview()
  stopPlay()
  const name = (info && info.fileName) || 'image.png'
  let ext = extOf(name)
  const bytesIn = content instanceof ArrayBuffer ? content : content && content.buffer ? content.buffer : typeof content === 'string' ? new TextEncoder().encode(content).buffer : new ArrayBuffer(0)
  const empty = bytesIn.byteLength === 0
  let decoded
  try {
    if (empty) decoded = blankDoc(1920, 1080, '#ffffff')
    else {
      const u8 = new Uint8Array(bytesIn)
      if (ext === 'isimg' || (sniff(u8) === 'isimg' && !formatOf(ext))) decoded = await withBusy(t('正在打开工程…', 'Opening project…'), () => loadProject(bytesIn))
      else {
        const slow = !formatOf(ext) || formatOf(ext).read !== 'native'
        decoded = slow ? await withBusy(t('正在解码…', 'Decoding…'), () => decode(bytesIn, ext)) : await decode(bytesIn, ext)
      }
      if (!decoded) throw new Error(t('无法解码这个文件', 'Cannot decode this file'))
    }
  } catch (e) {
    console.error(e)
    showError(t('无法打开这个图片', 'Cannot open this image'), String((e && e.message) || e))
    return
  }
  const fmt = decoded.format || formatOf(ext) || formatOf('png')
  initDoc(decoded)
  D.meta = {
    fileName: name,
    path: info && info.path,
    relPath: info && info.relPath,
    ext,
    format: ext === 'isimg' ? formatOf('isimg') : fmt,
    fileSize: bytesIn.byteLength,
    info: decoded.info || {},
    origBytes: empty ? null : bytesIn,
    svgText: decoded.svgText || null,
    exif: null,
    exifLoading: !empty,
    metaMode: 'keep',
    original: composite()
  }
  if (fmt.id === 'webp' && decoded.info && decoded.info.lossless) D.meta.lossless = true
  st.loaded = true
  V.compare = null
  fit()
  setTool(ST.tool || 'move')
  emit('loaded')
  emit('layers')
  emit('meta')
  emit('dirty', false)
  updateTitle()
  renderFrames()
  renderStrip()
  updateStatus()
  if (empty) {
    // 新建的空文件：问一下尺寸
    setTimeout(async () => {
      const r = await dlg.newImageDialog()
      if (r) replaceWithBlank(r)
    }, 50)
  } else {
    readMeta(bytesIn)
      .then((m) => {
        D.meta.exif = m
      })
      .catch(() => {})
      .finally(() => {
        D.meta.exifLoading = false
        emit('meta')
      })
  }
}

function replaceWithBlank(r) {
  initDoc(blankDoc(r.w, r.h, r.bg))
  D.meta.forceDirty = true
  D.meta.original = composite()
  fit()
  emit('layers')
  emit('meta')
  setDirty()
  renderFrames()
}

/* ================================================================ 保存 */

function setDirty() {
  const d = isDirty() || !!D.meta.forceDirty || !!D.meta.metaDirty
  studio.setDirty(d)
  $('bar').classList.toggle('dirty', d)
}

async function onSave() {
  return saveCurrent()
}

async function saveAs() {
  const fmt = D.meta.format
  const r = await dlg.exportDialog({ format: fmt && fmt.write ? fmt.id : 'png' })
  return r
}

/** Ctrl+S：原格式不能写时改走另存为 */
function save() {
  const fmt = D.meta.format
  if (!fmt || !fmt.write) {
    toast(t(`${fmt ? fmt.label : ''} 不能直接保存，请另存为其他格式`, `${fmt ? fmt.label : ''} cannot be saved directly; choose another format`))
    saveAs()
    return
  }
  studio.save()
}

/* ================================================================ 顶部工具栏 / 菜单 */

function tb(icon, title, fn, opts = {}) {
  const b = h('button', { class: 'tb-btn' + (opts.cls ? ' ' + opts.cls : ''), title, html: icon + (opts.label ? `<span>${opts.label}</span>` : ''), onclick: fn })
  if (opts.id) b.id = opts.id
  return b
}
const sep = () => h('span', { class: 'sep' })

function menus() {
  const hasSel = !!D.sel
  const l = activeLayer()
  const multi = D.frames.length > 1
  return {
    file: [
      { label: t('新建画布…', 'New canvas…'), icon: I.new, run: async () => {
        const r = await dlg.newImageDialog({ w: W(), h: H() })
        if (r && (!isDirty() || (await confirmDlg(t('替换当前画面？当前的修改会丢失（可以撤销前先另存为）。', 'Replace the current image? Unsaved changes will be lost.'), t('替换', 'Replace'), true)))) replaceWithBlank(r)
      } },
      { label: t('置入图片为图层…', 'Place image as layer…'), icon: I.open, run: placeFiles },
      '-',
      { label: t('保存', 'Save'), icon: I.save, key: 'Ctrl+S', run: save },
      { label: t('另存为 / 导出…', 'Save as / Export…'), icon: I.export, key: 'Ctrl+Shift+S', run: saveAs },
      { label: t('导出所有图层（PNG）', 'Export layers as PNG'), run: exportLayers },
      multi ? { label: t('导出所有帧 / 页（PNG）', 'Export all frames / pages (PNG)'), run: exportFrames } : null,
      '-',
      { label: t('批量处理…', 'Batch processing…'), icon: I.batch, run: () => batchDialog() },
      { label: t('复制图片到剪贴板', 'Copy image to clipboard'), icon: I.copy, key: 'Ctrl+Shift+C', run: () => copyImage(composite()) },
      D.meta.svgText ? { label: t('用文本编辑器打开 SVG', 'Open SVG in text editor'), icon: I.code, run: () => studio.openText() } : null,
      studio.has && studio.has('agent.send') ? { label: t('发给 AI 助手…', 'Ask the AI assistant…'), icon: I.sparkle, run: askAi } : null
    ],
    edit: [
      { label: t('撤销', 'Undo'), key: 'Ctrl+Z', disabled: !canUndo(), run: undo },
      { label: t('重做', 'Redo'), key: 'Ctrl+Shift+Z', disabled: !canRedo(), run: redo },
      '-',
      { label: t('剪切', 'Cut'), key: 'Ctrl+X', disabled: !hasSel, run: () => copySel(true) },
      { label: t('复制', 'Copy'), key: 'Ctrl+C', run: () => copySel(false) },
      { label: t('合并复制', 'Copy merged'), key: 'Ctrl+Shift+C', run: () => copySel(false, true) },
      { label: t('粘贴为新图层', 'Paste as layer'), key: 'Ctrl+V', run: () => toast(t('按 Ctrl+V 粘贴', 'Press Ctrl+V to paste')) },
      '-',
      { label: t('填充前景色', 'Fill with foreground'), key: 'Alt+Backspace', run: () => ops.clearSelection(S.fg) },
      { label: t('填充背景色', 'Fill with background'), key: 'Ctrl+Backspace', run: () => ops.clearSelection(S.bg) },
      { label: t('删除选区内容', 'Delete selection'), key: 'Delete', disabled: !hasSel, run: () => ops.clearSelection() },
      { label: t('描边…', 'Stroke…'), disabled: !hasSel, run: () => dlg.strokeSelectionDialog(S.fg) },
      { label: t('打码选区', 'Redact selection'), disabled: !hasSel, run: () => ops.redact([D.sel.bounds], S.mosaic.mode, S.mosaic.strength, S.mosaic.color) },
      { label: t('填补选区（去除杂物）', 'Content-aware fill'), disabled: !hasSel, run: () => runCmd('inpaintSelection') },
      '-',
      { label: t('滚轮缩放（否则滚动画面）', 'Mouse wheel zooms (otherwise scrolls)'), checked: V.wheelZoom, run: () => setOption('wheelZoom', !V.wheelZoom) }
    ],
    image: [
      { label: t('图像大小…', 'Image size…'), icon: I.resize, key: 'Ctrl+Alt+I', run: dlg.resizeDialog },
      { label: t('画布大小…', 'Canvas size…'), icon: I.canvas, key: 'Ctrl+Alt+C', run: dlg.canvasSizeDialog },
      { label: t('裁剪到选区', 'Crop to selection'), disabled: !hasSel, run: () => ops.crop(D.sel.bounds) },
      { label: t('裁掉透明 / 纯色边', 'Trim edges'), run: () => ops.trim() },
      '-',
      { label: t('向左旋转 90°', 'Rotate 90° CCW'), icon: I.rotl, run: () => ops.rotate90(-1) },
      { label: t('向右旋转 90°', 'Rotate 90° CW'), icon: I.rotr, run: () => ops.rotate90(1) },
      { label: t('旋转 180°', 'Rotate 180°'), run: ops.rotate180 },
      { label: t('任意角度…', 'Arbitrary angle…'), run: dlg.rotateDialog },
      { label: t('水平翻转', 'Flip horizontal'), icon: I.fliph, run: () => ops.flip(true) },
      { label: t('垂直翻转', 'Flip vertical'), icon: I.flipv, run: () => ops.flip(false) },
      { label: t('自动纠偏', 'Auto straighten'), icon: I.straight, run: ops.autoStraighten },
      '-',
      { label: t('调整…', 'Adjustments…'), icon: I.sliders, run: () => showTab('adjust') },
      { label: t('黑白', 'Grayscale'), run: () => ops.applyAdjustments(t('黑白', 'Grayscale'), { mono: true }) },
      { label: t('反相', 'Invert'), key: 'Ctrl+I', run: () => ops.applyAdjustments(t('反相', 'Invert'), { invert: true }) },
      { label: t('添加水印…', 'Add watermark…'), run: dlg.watermarkDialog },
      { label: t('编辑元数据…', 'Edit metadata…'), icon: I.info, run: () => runCmd('editMeta') },
      '-',
      {
        label: t('帧 / 页', 'Frames / pages'),
        icon: I.film,
        items: [
          { label: t('添加帧（复制当前帧）', 'Add frame (duplicate)'), run: dupFrame },
          { label: t('添加空白帧', 'Add blank frame'), run: () => addFrame(true) },
          { label: t('删除当前帧', 'Delete frame'), disabled: !multi, run: deleteFrame },
          { label: t('设为动画', 'Treat as animation'), checked: D.kind === 'anim', disabled: !multi, run: () => setKind('anim') },
          { label: t('设为多页', 'Treat as pages'), checked: D.kind === 'pages', disabled: !multi, run: () => setKind('pages') }
        ]
      }
    ],
    layer: [
      { label: t('新建图层', 'New layer'), icon: I.plus, key: 'Ctrl+Shift+N', run: () => ops.addLayer('raster') },
      { label: t('新建标注图层', 'New annotation layer'), run: () => ops.addLayer('vector') },
      { label: hasSel ? t('通过拷贝的图层', 'Layer via copy') : t('复制图层', 'Duplicate layer'), icon: I.dup, key: 'Ctrl+J', run: layerViaCopy },
      { label: t('置入图片…', 'Place image…'), run: placeFiles },
      '-',
      ...layerMenu(l).filter((x, i) => i > 3)
    ],
    select: [
      { label: t('全选', 'Select all'), key: 'Ctrl+A', run: selectAll },
      { label: t('取消选择', 'Deselect'), key: 'Ctrl+D', disabled: !hasSel, run: deselect },
      { label: t('反选', 'Invert selection'), key: 'Ctrl+Shift+I', disabled: !hasSel, run: invertSelection },
      '-',
      { label: t('羽化…', 'Feather…'), disabled: !hasSel, run: async () => {
        const v = await promptDlg(t('羽化半径（像素）', 'Feather radius (px)'), '4')
        if (v) featherSelection(Number(v) || 0)
      } },
      { label: t('扩展 / 收缩…', 'Expand / contract…'), disabled: !hasSel, run: async () => {
        const v = await promptDlg(t('像素（负数为收缩）', 'Pixels (negative contracts)'), '4')
        if (v) growSelection(Number(v) || 0)
      } },
      '-',
      { label: t('选择主体（AI）', 'Select subject (AI)'), icon: I.sparkle, run: () => runCmd('removeBg', { output: 'select' }) },
      { label: t('图层透明度转选区', 'Selection from layer alpha'), run: () => selectionFromAlpha(activeLayer()) }
    ],
    filter: [
      { label: t('高斯模糊…', 'Gaussian blur…'), run: () => dlg.filterDialog('blur') },
      { label: t('动感模糊…', 'Motion blur…'), run: () => dlg.filterDialog('motion') },
      { label: t('径向模糊…', 'Radial blur…'), run: () => dlg.filterDialog('radial') },
      '-',
      { label: t('USM 锐化…', 'Unsharp mask…'), run: () => dlg.filterDialog('unsharp') },
      { label: t('锐化', 'Sharpen'), run: () => dlg.quickFilter('sharpen') },
      { label: t('降噪…', 'Reduce noise…'), run: () => dlg.filterDialog('denoise') },
      { label: t('去除杂点', 'Despeckle'), run: () => dlg.quickFilter('median') },
      '-',
      { label: t('马赛克…', 'Pixelate…'), run: () => dlg.filterDialog('pixelate') },
      { label: t('浮雕', 'Emboss'), run: () => dlg.quickFilter('emboss') },
      { label: t('查找边缘', 'Find edges'), run: () => dlg.quickFilter('edges') }
    ],
    view: [
      { label: t('放大', 'Zoom in'), icon: I.zin, key: 'Ctrl+=', run: () => zoomStep(1) },
      { label: t('缩小', 'Zoom out'), icon: I.zout, key: 'Ctrl+-', run: () => zoomStep(-1) },
      { label: t('适合窗口', 'Fit to window'), icon: I.fit, key: 'Ctrl+0', run: fit },
      { label: t('实际像素 1:1', 'Actual pixels'), icon: I.one, key: 'Ctrl+1', run: oneToOne },
      '-',
      { label: t('和原图对比', 'Compare with original'), icon: I.compare, checked: !!V.compare, key: '\\', run: toggleCompare },
      { label: t('像素网格', 'Pixel grid'), checked: V.pixelGrid, run: () => setOption('pixelGrid', !V.pixelGrid) },
      { label: t('标尺', 'Rulers'), checked: V.rulers, key: 'Ctrl+R', run: () => setOption('rulers', !V.rulers) },
      { label: t('清除参考线', 'Clear guides'), disabled: !D.guides.length, run: clearGuides },
      {
        label: t('背景', 'Background'),
        items: [
          ['checker', t('棋盘格', 'Checkerboard')],
          ['white', t('白色', 'White')],
          ['gray', t('灰色', 'Gray')],
          ['black', t('黑色', 'Black')]
        ].map(([v, lb]) => ({ label: lb, checked: V.checker === v, run: () => setOption('checker', v) }))
      },
      '-',
      { label: t('显示右侧面板', 'Side panel'), checked: st.sideOn, key: 'Tab', run: toggleSide },
      { label: t('显示同文件夹的图片', 'Show images in this folder'), checked: st.stripOn, disabled: !D.meta.path, run: toggleStrip }
    ]
  }
}

function buildBar() {
  const bar = clear($('bar'))
  const mk = (id, label) => h('button', { class: 'tb-btn tb-menu', text: label, onclick: (e) => menu(e.currentTarget, menus()[id]) })
  bar.append(
    mk('file', t('文件', 'File')),
    mk('edit', t('编辑', 'Edit')),
    mk('image', t('图像', 'Image')),
    mk('layer', t('图层', 'Layer')),
    mk('select', t('选择', 'Select')),
    mk('filter', t('滤镜', 'Filter')),
    mk('view', t('视图', 'View')),
    sep(),
    tb(I.prev, t('撤销 (Ctrl+Z)', 'Undo (Ctrl+Z)'), undo, { id: 'bUndo' }),
    tb(I.next, t('重做 (Ctrl+Shift+Z)', 'Redo (Ctrl+Shift+Z)'), redo, { id: 'bRedo' }),
    sep(),
    tb(I.zout, t('缩小', 'Zoom out'), () => zoomStep(-1)),
    h('span', { class: 'zoom-box', id: 'zoomBox', title: t('点击输入缩放比例', 'Click to type a zoom level'), onclick: async () => {
      const v = await promptDlg(t('缩放（%）', 'Zoom (%)'), String(Math.round(V.zoom * 100)))
      if (v && Number(v) > 0) setZoom(Number(v) / 100)
    } }),
    tb(I.zin, t('放大', 'Zoom in'), () => zoomStep(1)),
    tb(I.fit, t('适合窗口 (Ctrl+0)', 'Fit (Ctrl+0)'), fit),
    tb(I.one, t('实际像素 (Ctrl+1)', 'Actual pixels (Ctrl+1)'), oneToOne),
    sep(),
    tb(I.rotl, t('向左旋转 90°', 'Rotate left'), () => ops.rotate90(-1)),
    tb(I.rotr, t('向右旋转 90°', 'Rotate right'), () => ops.rotate90(1)),
    tb(I.fliph, t('水平翻转', 'Flip horizontal'), () => ops.flip(true)),
    tb(I.resize, t('图像大小', 'Image size'), dlg.resizeDialog),
    tb(I.compare, t('和原图对比 (\\)', 'Compare with original (\\)'), toggleCompare, { id: 'bCompare' }),
    h('span', { class: 'grow' }),
    h('span', { class: 'file-name', id: 'fileName' }),
    tb(I.export, t('另存为 / 导出 (Ctrl+Shift+S)', 'Save as / Export (Ctrl+Shift+S)'), saveAs, { label: t('导出', 'Export') }),
    tb(I.save, t('保存 (Ctrl+S)', 'Save (Ctrl+S)'), save, { id: 'bSave' }),
    tb(I.layers, t('右侧面板 (Tab)', 'Side panel (Tab)'), toggleSide, { id: 'bSide' })
  )
  refreshBar()
}
function refreshBar() {
  const u = $('bUndo')
  if (!u) return
  u.disabled = !canUndo()
  $('bRedo').disabled = !canRedo()
  $('zoomBox').textContent = zoomLabel()
  $('bCompare').classList.toggle('on', !!V.compare)
  $('bSide').classList.toggle('on', st.sideOn)
}
function updateTitle() {
  const el = $('fileName')
  if (!el) return
  const f = D.meta.format
  el.textContent = (D.meta.fileName || '') + (f ? '  ·  ' + f.label : '')
  el.title = D.meta.relPath || D.meta.path || ''
}

function toggleSide() {
  st.sideOn = !st.sideOn
  store('side', st.sideOn)
  document.body.classList.toggle('side-hidden', !st.sideOn)
  refreshBar()
}

function toggleCompare() {
  if (V.compare) V.compare = null
  else {
    if (!D.meta.original) return toast(t('没有原图可以对比', 'No original to compare with'))
    V.compare = { other: D.meta.original, pos: 0.5, mode: 'split' }
  }
  invalidate()
  refreshBar()
}

/* ================================================================ 左侧工具栏 */

function buildTools() {
  const el = clear($('tools'))
  for (const tl of TOOLS) {
    if (!tl) {
      el.appendChild(h('span', { class: 'sep' }))
      continue
    }
    const key = tl.key.replace('shift+', 'Shift+').toUpperCase().replace('SHIFT+', 'Shift+')
    el.appendChild(h('button', { class: 'tb-btn', 'data-tool': tl.id, title: `${t(tl.label[0], tl.label[1])} (${key})`, html: tl.icon, onclick: () => setTool(tl.id) }))
  }
  const fgIn = h('input', { type: 'color', hidden: true })
  const bgIn = h('input', { type: 'color', hidden: true })
  const fg = h('button', { class: 'sw fg', title: t('前景色（画笔、填充）', 'Foreground color'), onclick: () => {
    fgIn.value = S.fg
    fgIn.click()
  } })
  const bg = h('button', { class: 'sw bg', title: t('背景色', 'Background color'), onclick: () => {
    bgIn.value = S.bg
    bgIn.click()
  } })
  fgIn.addEventListener('input', () => tools.setColor('fg', fgIn.value))
  bgIn.addEventListener('input', () => tools.setColor('bg', bgIn.value))
  const swap = h('button', { class: 'swap', title: t('交换颜色 (Shift+X)；D 恢复黑白', 'Swap (Shift+X); D resets'), text: '⇄', onclick: tools.swapColors })
  el.appendChild(h('div', { class: 'colors' }, bg, fg, swap, fgIn, bgIn))
  const paint = () => {
    fg.style.background = S.fg
    bg.style.background = S.bg
  }
  paint()
  on('colors', paint)
  const mark = () => el.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === ST.tool))
  mark()
  on('tool', mark)
}

/* ================================================================ 画布交互 */

let splitDrag = false
function nearSplit(e) {
  if (!V.compare || V.compare.mode === 'side') return false
  const r = V.cv.getBoundingClientRect()
  return Math.abs(e.clientX - r.left - V.w * (V.compare.pos ?? 0.5)) < 8
}

function bindStage() {
  const stage = $('stage')
  stage.addEventListener('pointerdown', (e) => {
    closeMenus()
    stage.focus({ preventScroll: true })
    if (st.playing) stopPlay()
    if (!st.loaded) return
    if (e.button === 0 && nearSplit(e)) {
      splitDrag = true
      stage.setPointerCapture(e.pointerId)
      return
    }
    if (e.target !== V.cv) return
    stage.setPointerCapture(e.pointerId)
    tools.pointerDown(e)
  })
  stage.addEventListener('pointermove', (e) => {
    if (!st.loaded) return
    if (splitDrag) {
      const r = V.cv.getBoundingClientRect()
      V.compare.pos = Math.min(1, Math.max(0, (e.clientX - r.left) / V.w))
      invalidate()
      return
    }
    if (nearSplit(e)) stage.style.cursor = 'ew-resize'
    tools.pointerMove(e)
    hover(e)
  })
  const up = (e) => {
    if (splitDrag) {
      splitDrag = false
      return
    }
    if (st.loaded) tools.onPointerUp(e)
  }
  stage.addEventListener('pointerup', up)
  stage.addEventListener('pointercancel', up)
  stage.addEventListener('pointerleave', () => {
    INFO.hover = null
    $('stPos').textContent = ''
    $('stColor').textContent = ''
  })
  stage.addEventListener('dblclick', (e) => st.loaded && tools.dblClick(e))
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!st.loaded) return
      e.preventDefault()
      const r = V.cv.getBoundingClientRect()
      const zoom = e.ctrlKey || e.metaKey || (V.wheelZoom && !e.shiftKey)
      if (zoom) {
        const k = Math.exp(-e.deltaY * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 0.01 : 0.0022))
        setZoom(V.zoom * k, e.clientX - r.left, e.clientY - r.top)
      } else if (e.shiftKey) panBy(-(e.deltaY || e.deltaX), 0)
      else panBy(-e.deltaX, -e.deltaY)
    },
    { passive: false }
  )
  stage.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    if (!st.loaded) return
    const p = toDoc(e.clientX, e.clientY)
    const c = ops.pickColor(p.x, p.y)
    const hasSel = !!D.sel
    menu({ x: e.clientX, y: e.clientY }, [
      { label: t('复制', 'Copy'), key: 'Ctrl+C', run: () => copySel(false) },
      { label: t('合并复制', 'Copy merged'), run: () => copySel(false, true) },
      hasSel ? { label: t('剪切', 'Cut'), key: 'Ctrl+X', run: () => copySel(true) } : null,
      '-',
      hasSel ? { label: t('取消选择', 'Deselect'), run: deselect } : { label: t('全选', 'Select all'), run: selectAll },
      hasSel ? { label: t('反选', 'Invert selection'), run: invertSelection } : null,
      hasSel ? { label: t('裁剪到选区', 'Crop to selection'), run: () => ops.crop(D.sel.bounds) } : null,
      hasSel ? { label: t('填补选区（去除杂物）', 'Content-aware fill'), run: () => runCmd('inpaintSelection') } : null,
      hasSel ? { label: t('打码', 'Redact'), run: () => ops.redact([D.sel.bounds], S.mosaic.mode, S.mosaic.strength, S.mosaic.color) } : null,
      '-',
      c ? { label: t('复制颜色 ', 'Copy color ') + colorStrings(c.r, c.g, c.b, c.a).hex, run: () => navigator.clipboard && studio.clipboard.writeText(colorStrings(c.r, c.g, c.b, c.a).hex) } : null,
      { label: t('图层', 'Layer'), items: layerMenu(activeLayer()) },
      { label: t('和原图对比', 'Compare with original'), checked: !!V.compare, run: toggleCompare }
    ])
  })
}

let hoverRaf = 0
let lastHover = null
function hover(e) {
  lastHover = e
  if (hoverRaf) return
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0
    const p = toDoc(lastHover.clientX, lastHover.clientY)
    const x = Math.floor(p.x)
    const y = Math.floor(p.y)
    const inside = x >= 0 && y >= 0 && x < W() && y < H()
    $('stPos').textContent = inside ? `${x}, ${y}` : ''
    const c = inside ? ops.pickColor(x, y) : null
    INFO.hover = c
    const sc = $('stColor')
    clear(sc)
    if (c) {
      const s = colorStrings(c.r, c.g, c.b, c.a)
      sc.append(h('i', { style: { background: s.rgb } }), h('span', { text: s.hex + (c.a < 255 ? ` α${Math.round((c.a / 255) * 100)}%` : '') }))
    }
    renderColor()
  })
}

function updateStatus() {
  if (!D.frames.length) return
  $('stSize').textContent = `${W()} × ${H()} px` + (D.frames.length > 1 ? `  ·  ${D.kind === 'anim' ? t('帧', 'frame') : t('页', 'page')} ${D.cur + 1}/${D.frames.length}` : '')
  $('stSel').textContent = D.sel && D.sel.bounds ? t('选区 ', 'Selection ') + `${Math.round(D.sel.bounds.w)} × ${Math.round(D.sel.bounds.h)}` : ''
  $('stZoom').textContent = zoomLabel()
  const def = tools.toolDef(ST.tool)
  $('stHint').textContent = def ? t(def.hint[0], def.hint[1]) : ''
}

/* ================================================================ 复制 / 粘贴 / 拖放 / 置入 */

async function copySel(cut, merged) {
  const sp = ops.selectedPixels(merged)
  st.clip = { canvas: sp.canvas, x: sp.x, y: sp.y, w: sp.canvas.width, h: sp.canvas.height, time: Date.now() }
  await copyImage(sp.canvas)
  if (cut) ops.clearSelection()
}

async function pasteCanvas(c, name) {
  let x = Math.round((W() - c.width) / 2)
  let y = Math.round((H() - c.height) / 2)
  // 刚从这里复制的：贴回原位置
  if (st.clip && st.clip.w === c.width && st.clip.h === c.height && Date.now() - st.clip.time < 10 * 60e3) {
    x = st.clip.x
    y = st.clip.y
  }
  if (c.width > W() * 1.5 || c.height > H() * 1.5) {
    // 比画面大很多：缩小到能放下
    const s = Math.min(W() / c.width, H() / c.height)
    c = scaled(c, Math.round(Math.max(c.width, c.height) * s))
    x = Math.round((W() - c.width) / 2)
    y = Math.round((H() - c.height) / 2)
  }
  ops.addImageLayer(c, name || t('粘贴', 'Pasted'), x, y)
  setTool('move')
}

async function addFilesAsLayers(files) {
  for (const f of files) {
    try {
      const r = await decode(f.data, extOf(f.name))
      await pasteCanvas(r.frames[0].canvas, f.name)
    } catch (e) {
      toast(f.name + ': ' + e.message)
    }
  }
}
async function placeFiles() {
  const files = await studio.dialog.open({ multiple: true, extensions: ALL_EXTS })
  if (files && files.length) await withBusy(t('正在置入…', 'Placing…'), () => addFilesAsLayers(files))
}

function bindPasteDrop() {
  document.addEventListener('paste', async (e) => {
    if (!st.loaded || isTyping(e.target)) return
    const items = [...(e.clipboardData ? e.clipboardData.items : [])]
    const img = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'))
    if (img) {
      e.preventDefault()
      const blob = img.getAsFile()
      try {
        const c = await blobToCanvas(blob)
        await pasteCanvas(c)
      } catch (err) {
        // 浏览器解不了的（例如 TIFF）交给解码器
        const ext = (blob.type.split('/')[1] || 'png').replace('x-', '')
        const r = await decode(await blob.arrayBuffer(), ext)
        await pasteCanvas(r.frames[0].canvas)
      }
      return
    }
    const text = e.clipboardData && e.clipboardData.getData('text/plain')
    if (text && /^\s*<svg[\s>]/i.test(text)) {
      e.preventDefault()
      const r = await decode(new TextEncoder().encode(text).buffer, 'svg')
      await pasteCanvas(r.frames[0].canvas, 'SVG')
    }
  })
  const drop = $('drop')
  let depth = 0
  document.addEventListener('dragenter', (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return
    depth++
    drop.hidden = false
  })
  document.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1)
    if (!depth) drop.hidden = true
  })
  document.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.types].includes('Files')) e.preventDefault()
  })
  document.addEventListener('drop', async (e) => {
    depth = 0
    drop.hidden = true
    if (!e.dataTransfer.files.length) return
    e.preventDefault()
    const files = []
    for (const f of e.dataTransfer.files) files.push({ name: f.name, data: await f.arrayBuffer() })
    await withBusy(t('正在添加…', 'Adding…'), () => addFilesAsLayers(files))
  })
}

function layerViaCopy() {
  if (!D.sel) return ops.duplicateLayer()
  const sp = ops.selectedPixels(false)
  const l = newLayer('raster', { name: activeLayer().name + t(' 拷贝', ' copy'), canvas: sp.canvas, x: sp.x, y: sp.y })
  addFrameLayer(l)
  D.sel = null
  commit(t('通过拷贝的图层', 'Layer via copy'))
  emit('layers')
}

async function exportLayers() {
  const { zipStore } = await import('./rare.js')
  const { canvasBlob } = await import('./core.js')
  const { layerPixels } = await import('./doc.js')
  const files = []
  let i = 0
  for (const l of layers()) {
    if (l.kind === 'adjust') continue
    const c = canvas(W(), H())
    const src = layerPixels(l)
    ctx2d(c).drawImage(src, l.kind === 'raster' ? l.x || 0 : 0, l.kind === 'raster' ? l.y || 0 : 0)
    files.push({ name: `${String(++i).padStart(2, '0')}-${l.name.replace(/[\\/:*?"<>|]+/g, '_')}.png`, data: new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer()) })
  }
  await studio.exportFile((D.meta.fileName || 'image').replace(/\.[^.]+$/, '') + '-layers.zip', new Blob([zipStore(files)]))
}
async function exportFrames() {
  const { zipStore } = await import('./rare.js')
  const { canvasBlob } = await import('./core.js')
  const files = []
  for (let i = 0; i < D.frames.length; i++) files.push({ name: `${String(i + 1).padStart(3, '0')}.png`, data: new Uint8Array(await (await canvasBlob(composite({ frame: D.frames[i] }), 'image/png')).arrayBuffer()) })
  await studio.exportFile((D.meta.fileName || 'image').replace(/\.[^.]+$/, '') + '-frames.zip', new Blob([zipStore(files)]))
}

async function askAi() {
  const q = await promptDlg(t('想让 AI 对这张图做什么？', 'What should the AI do with this image?'), t('请看一下这张图片，', 'Please look at this image and '))
  if (q) await studio.agent.send(q, { file: true })
}

/* ================================================================ 帧 / 页 */

function setFrame(i) {
  if (i < 0 || i >= D.frames.length || i === D.cur) return
  tools.finishText()
  D.cur = i
  D.sel = null
  touch('frame')
  emit('layers')
  emit('size')
  markFrames()
  updateStatus()
}
function dupFrame() {
  const f = F()
  const copy = { w: f.w, h: f.h, delay: f.delay, label: null, layers: f.layers.map((l) => Object.assign({}, l, { id: 'l' + Math.random().toString(36).slice(2), objects: l.objects ? l.objects.map((o) => Object.assign({}, o)) : undefined, adjust: l.adjust ? structuredClone(l.adjust) : undefined })) }
  copy.active = copy.layers[copy.layers.length - 1].id
  D.frames.splice(D.cur + 1, 0, copy)
  if (D.kind === 'single') D.kind = 'anim'
  D.cur++
  commit(t('添加帧', 'Add frame'))
  afterFrames()
}
function addFrame(blank) {
  if (!blank) return dupFrame()
  const l = newLayer('raster', { name: t('背景', 'Background'), canvas: canvas(W(), H()) })
  D.frames.splice(D.cur + 1, 0, { w: W(), h: H(), delay: F().delay || 100, label: null, layers: [l], active: l.id })
  if (D.kind === 'single') D.kind = 'anim'
  D.cur++
  commit(t('添加空白帧', 'Add blank frame'))
  afterFrames()
}
function deleteFrame() {
  if (D.frames.length < 2) return
  D.frames.splice(D.cur, 1)
  D.cur = Math.min(D.cur, D.frames.length - 1)
  if (D.frames.length === 1) D.kind = 'single'
  commit(t('删除帧', 'Delete frame'))
  afterFrames()
}
function moveFrame(from, to) {
  if (from === to) return
  const [f] = D.frames.splice(from, 1)
  D.frames.splice(to, 0, f)
  D.cur = to
  commit(t('移动帧', 'Move frame'))
  afterFrames()
}
function setKind(k) {
  D.kind = k
  commit(k === 'anim' ? t('设为动画', 'Treat as animation') : t('设为多页', 'Treat as pages'))
  renderFrames()
}
function afterFrames() {
  emit('layers')
  emit('size')
  renderFrames()
  updateStatus()
}

function stopPlay() {
  if (st.playing) clearTimeout(st.playing)
  st.playing = 0
  const b = $('frPlay')
  if (b) b.innerHTML = I.play
}
function play() {
  if (st.playing) return stopPlay()
  const step = () => {
    const n = (D.cur + 1) % D.frames.length
    D.cur = n
    touch('frame')
    markFrames()
    st.playing = setTimeout(step, Math.max(20, F().delay || 100))
  }
  st.playing = setTimeout(step, Math.max(20, F().delay || 100))
  $('frPlay').innerHTML = I.pause
}

let framesTimer = 0
function renderFrames() {
  const bar = $('frames')
  if (D.frames.length < 2) {
    bar.hidden = true
    stopPlay()
    return
  }
  bar.hidden = false
  clear(bar)
  const anim = D.kind === 'anim'
  const delay = h('input', { type: 'number', class: 'num', min: 10, max: 60000, step: 10, value: F().delay || 100, title: t('这一帧显示多久（毫秒）', 'Frame duration (ms)') })
  delay.addEventListener('change', () => {
    const v = Math.max(10, Number(delay.value) || 100)
    F().delay = v
    commit(t('帧时长', 'Frame duration'))
  })
  const ctl = h(
    'div',
    { class: 'fr-ctl' },
    h('div', { class: 'row' },
      h('button', { class: 'icon-btn', html: I.prev, title: t('上一帧 (PageUp)', 'Previous (PageUp)'), onclick: () => setFrame(D.cur - 1) }),
      anim ? h('button', { class: 'icon-btn', id: 'frPlay', html: st.playing ? I.pause : I.play, title: t('播放 / 暂停', 'Play / pause'), onclick: play }) : null,
      h('button', { class: 'icon-btn', html: I.next, title: t('下一帧 (PageDown)', 'Next (PageDown)'), onclick: () => setFrame(D.cur + 1) })
    ),
    anim ? h('div', { class: 'row' }, delay, h('span', { class: 'muted small', text: 'ms' })) : h('span', { class: 'muted small', text: t('多页文档', 'Multi-page') }),
    h('div', { class: 'row' },
      h('button', { class: 'icon-btn', html: I.dup, title: t('复制当前帧', 'Duplicate frame'), onclick: dupFrame }),
      h('button', { class: 'icon-btn', html: I.trash, title: t('删除当前帧', 'Delete frame'), onclick: deleteFrame })
    )
  )
  bar.appendChild(ctl)
  D.frames.forEach((f, i) => {
    const th = scaled(composite({ frame: f }), 100)
    const b = h('button', { class: 'fr' + (i === D.cur ? ' on' : ''), draggable: 'true', title: f.label || '' }, th, h('span', { text: anim ? `${i + 1} · ${f.delay || 100}ms` : f.label || String(i + 1) }))
    b.addEventListener('click', () => {
      stopPlay()
      setFrame(i)
    })
    b.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/frame', String(i)))
    b.addEventListener('dragover', (e) => {
      if ([...e.dataTransfer.types].includes('text/frame')) {
        e.preventDefault()
        b.classList.add('drop-before')
      }
    })
    b.addEventListener('dragleave', () => b.classList.remove('drop-before'))
    b.addEventListener('drop', (e) => {
      e.preventDefault()
      b.classList.remove('drop-before')
      const from = Number(e.dataTransfer.getData('text/frame'))
      moveFrame(from, from < i ? i - 1 : i)
    })
    bar.appendChild(b)
  })
  markFrames()
}
function markFrames() {
  const bar = $('frames')
  bar.querySelectorAll('.fr').forEach((b, i) => {
    b.classList.toggle('on', i === D.cur)
    if (i === D.cur && !st.playing) b.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  const d = bar.querySelector('.fr-ctl input')
  if (d) d.value = F().delay || 100
}
function refreshFrameThumbs() {
  if (D.frames.length < 2 || st.playing) return
  clearTimeout(framesTimer)
  framesTimer = setTimeout(() => {
    const b = $('frames').querySelectorAll('.fr')[D.cur]
    if (!b) return renderFrames()
    const th = scaled(composite(), 100)
    b.replaceChild(th, b.querySelector('canvas'))
  }, 300)
}

/* ================================================================ 同文件夹的图片 */

function toggleStrip() {
  st.stripOn = !st.stripOn
  store('strip', st.stripOn)
  renderStrip()
}
async function renderStrip() {
  const bar = $('strip')
  if (!st.stripOn || !D.meta.path || !(studio.has && studio.has('fs.list'))) {
    bar.hidden = true
    return
  }
  let items = []
  try {
    const exts = new Set(ALL_EXTS)
    items = (await studio.fs.list('.')).filter((it) => it.type === 'file' && exts.has(extOf(it.name))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  } catch (e) {
    bar.hidden = true
    return
  }
  st.siblings = items
  clear(bar)
  bar.hidden = items.length < 2
  const io = new IntersectionObserver((ents) => {
    for (const en of ents) {
      if (!en.isIntersecting) continue
      io.unobserve(en.target)
      thumb(en.target)
    }
  }, { root: bar })
  for (const it of items) {
    const b = h('button', { class: 'strip-item' + (it.name === D.meta.fileName ? ' on' : ''), title: it.name, onclick: () => openSibling(it) }, h('span', { class: 'strip-ext', text: extOf(it.name) }))
    b._item = it
    bar.appendChild(b)
    io.observe(b)
  }
  const cur = bar.querySelector('.on')
  if (cur) cur.scrollIntoView({ inline: 'center', block: 'nearest' })
}
async function thumb(b) {
  const it = b._item
  const f = formatOf(extOf(it.name))
  if (!f || (f.read !== 'native' && f.read !== 'svg')) return
  try {
    const blob = await studio.readAsset(it.path || it.name)
    if (!blob || blob.size > 40e6) return
    const bmp = await createImageBitmap(blob, { resizeHeight: 112, resizeQuality: 'medium' })
    const c = canvas(bmp.width, bmp.height)
    ctx2d(c).drawImage(bmp, 0, 0)
    clear(b).appendChild(c)
  } catch (e) {}
}
function openSibling(it) {
  if (it.name === D.meta.fileName) return
  studio.editor.open(it.path || it.name)
}
function stepSibling(d) {
  const list = st.siblings
  const i = list.findIndex((x) => x.name === D.meta.fileName)
  if (i < 0 || !list.length) return false
  const n = list[(i + d + list.length) % list.length]
  openSibling(n)
  return true
}

/* ================================================================ 命令（面板按钮等） */

async function runCmd(cmd, a = {}) {
  try {
    switch (cmd) {
      case 'removeBg':
        return await act.removeBg(a)
      case 'inpaintSelection':
        return await act.inpaintRegion()
      case 'upscale':
        return await act.upscaleImage(a)
      case 'ocr': {
        const r = await act.runOcr(a.lang)
        if (a.out) showOcr(a.out, r)
        return r
      }
      case 'readBarcodes': {
        const r = await act.readCodes()
        if (a.out) showCodes(a.out, r)
        return r
      }
      case 'makeBarcode':
        return await dlg.barcodeDialog()
      case 'faces': {
        const r = await act.redactFaces(a.mode)
        toast(r.faces.length ? t(`找到 ${r.faces.length} 张人脸`, `Found ${r.faces.length} faces`) : t('没有找到人脸', 'No faces found'))
        return r
      }
      case 'editMeta':
        if (await dlg.editMetaDialog()) metaChanged()
        return
      case 'stripPrivate':
        D.meta.metaMode = 'privacy'
        metaChanged()
        toast(t('保存时会去掉 GPS 位置和设备信息', 'GPS and device info will be removed when you save'))
        return
      case 'stripAll':
        D.meta.metaMode = 'strip'
        metaChanged()
        toast(t('保存时会清除全部元数据', 'All metadata will be removed when you save'))
        return
      default:
        if (!runDev(cmd)) console.warn('unknown command', cmd)
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return toast(t('已取消', 'Cancelled'))
    console.error(e)
    toast(String((e && e.message) || e))
  }
}
function metaChanged() {
  D.meta.metaDirty = true
  setDirty()
  emit('meta')
}

function showOcr(out, r) {
  clear(out)
  const ta = h('textarea', { class: 'inp', rows: 6 })
  ta.value = r.text.trim()
  const avg = r.lines.length ? Math.round(r.lines.reduce((s, l) => s + l.confidence, 0) / r.lines.length) : 0
  out.append(
    ta,
    h('div', { class: 'row' },
      h('span', { class: 'muted small', text: t(`${r.lines.length} 行，可信度 ${avg}%`, `${r.lines.length} lines, ${avg}% confidence`) }),
      h('span', { class: 'grow' }),
      h('button', { class: 'link-btn', text: t('框出文字', 'Outline'), onclick: () => outlineBoxes(r.lines.map((l) => l.bbox)) }),
      h('button', { class: 'link-btn', text: t('复制', 'Copy'), onclick: () => studio.clipboard.writeText(ta.value).then(() => toast(t('已复制', 'Copied'))) }),
      studio.has && studio.has('agent.send') ? h('button', { class: 'link-btn', text: t('发给 AI', 'Send to AI'), onclick: () => studio.agent.send(ta.value) }) : null
    )
  )
}
function showCodes(out, list) {
  clear(out)
  if (!list.length) return out.appendChild(h('p', { class: 'hint', text: t('没有识别到二维码或条形码', 'No codes found') }))
  for (const r of list) {
    out.appendChild(
      h('div', { class: 'card', style: { marginBottom: '6px' } },
        h('div', { class: 'row' }, h('span', { class: 'badge', text: r.format }), h('span', { class: 'grow' }), h('button', { class: 'link-btn', text: t('复制', 'Copy'), onclick: () => studio.clipboard.writeText(r.text).then(() => toast(t('已复制', 'Copied'))) }), /^https?:\/\//i.test(r.text) ? h('button', { class: 'link-btn', text: t('打开', 'Open'), onclick: () => studio.openExternal(r.text) }) : null),
        h('div', { style: { wordBreak: 'break-all', userSelect: 'text', fontSize: '12px' }, text: r.text })
      )
    )
  }
  outlineBoxes(list.map((r) => r.bounds).filter(Boolean))
}
/** 在画面上临时框出一些矩形（几秒后消失） */
function outlineBoxes(rects) {
  const fn = (x) => {
    x.save()
    x.strokeStyle = '#ff3b6b'
    x.lineWidth = 2
    for (const r of rects) {
      const a = toScreen(r.x, r.y)
      x.strokeRect(a.x, a.y, r.w * V.zoom, r.h * V.zoom)
    }
    x.restore()
  }
  V.overlays.push(fn)
  invalidate()
  setTimeout(() => {
    V.overlays = V.overlays.filter((q) => q !== fn)
    invalidate()
  }, 6000)
}

/* ================================================================ 键盘 */

function isTyping(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

function onKey(e) {
  if (!st.loaded) return
  if (!$('modal').hidden) return
  if (isTyping(e.target)) return
  const mod = e.ctrlKey || e.metaKey
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const done = () => {
    e.preventDefault()
    e.stopPropagation()
  }
  if (mod) {
    if (k === 's') {
      done()
      if (e.shiftKey) saveAs()
      else save()
      return
    }
    if (k === 'z' && !e.shiftKey) return done(), undo()
    if ((k === 'z' && e.shiftKey) || k === 'y') return done(), redo()
    if (k === 'c' && !e.shiftKey && !e.altKey) return done(), copySel(false)
    if (k === 'c' && e.shiftKey) return done(), copySel(false, true)
    if (k === 'c' && e.altKey) return done(), dlg.canvasSizeDialog()
    if (k === 'x') return done(), D.sel ? copySel(true) : null
    if (k === 'a') return done(), selectAll()
    if (k === 'd') return done(), deselect()
    if (k === 'i' && e.shiftKey) return done(), invertSelection()
    if (k === 'i' && e.altKey) return done(), dlg.resizeDialog()
    if (k === 'i') return done(), ops.applyAdjustments(t('反相', 'Invert'), { invert: true })
    if (k === 'j') return done(), layerViaCopy()
    if (k === 'e' && e.shiftKey) return done(), ops.flatten()
    if (k === 'e') return done(), ops.mergeDown()
    if (k === 'n' && e.shiftKey) return done(), ops.addLayer('raster')
    if (k === '0') return done(), fit()
    if (k === '1') return done(), oneToOne()
    if (k === '=' || k === '+') return done(), zoomStep(1)
    if (k === '-') return done(), zoomStep(-1)
    if (k === 'r') return done(), setOption('rulers', !V.rulers)
    if (k === "'") return done(), setOption('pixelGrid', !V.pixelGrid)
    if (k === 'backspace') return done(), ops.clearSelection(S.bg)
    if (k === 'v') return // 交给 paste 事件
    return
  }
  if (e.altKey && k === 'Backspace') return done(), ops.clearSelection(S.fg)
  if (tools.keyDown(e)) return done()
  if (k === 'Delete' || k === 'Backspace') {
    if (D.sel) return done(), ops.clearSelection()
    return
  }
  if (k === 'Escape') {
    if (D.sel) return done(), deselect()
    if (V.compare) return done(), toggleCompare()
    return
  }
  if (k === 'Tab') return done(), toggleSide()
  if (k === '\\') return done(), toggleCompare()
  if (k === 'PageDown' || k === 'PageUp') {
    const d = k === 'PageDown' ? 1 : -1
    if (D.frames.length > 1) return done(), setFrame(clamp(D.cur + d, 0, D.frames.length - 1))
    if (st.stripOn && stepSibling(d)) return done()
    return
  }
  if (k === 'd' && !e.shiftKey) {
    tools.setColor('fg', '#000000')
    tools.setColor('bg', '#ffffff')
    return done()
  }
  if (k === 'x' && e.shiftKey) return done(), tools.swapColors()
  // 工具快捷键
  const combo = (e.shiftKey ? 'shift+' : '') + k
  const tl = TOOLS.find((x) => x && x.key === combo)
  if (tl) return done(), setTool(tl.id)
}
function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v))
}

/* ================================================================ 启动 */

function boot() {
  // 先接上 IDE：界面初始化出错时也能收到文件
  studio.onLoad(onLoad)
  studio.onSave(onSave)
  registerAgentTools({ runCmd, setFrame })
  initBusy()
  initView()
  V.under.push(tools.under)
  V.overlays.push(tools.overlay)
  initPanels()
  initProps()
  applyLocale()
  bindStage()
  bindPasteDrop()
  document.body.classList.toggle('side-hidden', !st.sideOn)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('keyup', (e) => tools.keyUp(e))
  window.addEventListener('blur', () => tools.keyUp({ key: ' ' }))
  on('cmd', (c, a) => runCmd(c, a))
  on('history', () => {
    refreshBar()
    updateStatus()
  })
  on('dirty', setDirty)
  on('zoom', () => {
    refreshBar()
    updateStatus()
  })
  on('size', updateStatus)
  on('tool', updateStatus)
  on('doc', (what) => {
    if (what !== 'frame') refreshFrameThumbs()
    if (what === 'selection') updateStatus()
  })
  studio.onSaved(() => {
    markSaved()
    D.meta.forceDirty = false
    D.meta.metaDirty = false
    setDirty()
  })
  studio.onTheme && studio.onTheme(() => invalidate())
}

let builtLocale = null
function applyLocale() {
  builtLocale = studio.locale
  document.documentElement.lang = t('zh-CN', 'en')
  document.querySelector('#busy .busy-cancel').textContent = t('取消', 'Cancel')
  $('drop').textContent = t('松开鼠标，把图片添加为新图层', 'Drop to add images as layers')
  buildBar()
  buildTools()
  buildTabs()
  if (studio.commands && studio.has && studio.has('commands.register')) {
    const reg = (id, zh, en, fn) => studio.commands.register(id, t(zh, en), fn).catch(() => {})
    reg('export', '另存为 / 导出…', 'Save as / Export…', saveAs)
    reg('batch', '批量处理…', 'Batch processing…', batchDialog)
    reg('icons', '生成应用图标…', 'Generate app icons…', () => runDev('icons'))
    reg('remove-bg', '去除背景（AI）', 'Remove background (AI)', () => runCmd('removeBg', { output: 'mask' }))
    reg('ocr', '识别文字（OCR）', 'Recognize text (OCR)', () => showTab('ai'))
    reg('resize', '图像大小…', 'Image size…', dlg.resizeDialog)
  }
}

boot()
