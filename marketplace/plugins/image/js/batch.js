/**
 * 批量处理：缩放、调色、水印、去背景、清除元数据、转换格式、重命名
 * 不改动当前打开的图片；每个文件：解码 → 处理 → 编码 → 写出
 */
import { t, h, clear, canvas, ctx2d, modal, form, toast, load, store, bytes, stem, extOf, busy, busyProgress, nextFrame, dirOf } from './core.js'
import { D } from './doc.js'
import { decode, encode, resizeTo } from './codec.js'
import { formatOf, formatById, outputChoices, ALL_EXTS } from './formats.js'
import { PRESETS } from './filters.js'
import { runWorker, drawWatermark } from './ops.js'
import * as ai from './ai.js'
import { loadExif, writeJpegExif } from './meta.js'
import { canWriteWs } from './dev.js'
import { zipStore } from './rare.js'

export const BATCH_DEFAULTS = {
  resize: 'none', // none | fit | width | height | exact | scale
  w: 1920,
  h: 1080,
  scale: 50,
  noEnlarge: true,
  adjust: 'none', // none | auto | <preset id>
  watermark: '',
  wmPosition: 'br',
  wmOpacity: 60,
  removeBg: false,
  format: 'keep',
  quality: 85,
  meta: 'keep', // keep | privacy | strip
  rename: '{name}',
  out: 'folder',
  folder: 'output'
}

function targetSize(w, h, o) {
  let nw = w
  let nh = h
  if (o.resize === 'fit') {
    const s = Math.min(o.w / w, o.h / h)
    nw = w * s
    nh = h * s
  } else if (o.resize === 'width') {
    nw = o.w
    nh = (h * o.w) / w
  } else if (o.resize === 'height') {
    nh = o.h
    nw = (w * o.h) / h
  } else if (o.resize === 'exact') {
    nw = o.w
    nh = o.h
  } else if (o.resize === 'scale') {
    nw = (w * o.scale) / 100
    nh = (h * o.scale) / 100
  }
  if (o.noEnlarge && o.resize !== 'exact' && (nw > w || nh > h)) return [w, h]
  return [Math.max(1, Math.round(nw)), Math.max(1, Math.round(nh))]
}

/** 处理一张：bytes + 原文件名 → { name, data, w, h } */
export async function processOne(bytes, name, o, index) {
  const ext = extOf(name)
  const r = await decode(bytes, ext)
  const srcFmt = r.format || formatOf(ext)
  let fmt = o.format === 'keep' ? srcFmt : formatById(o.format)
  if (!fmt || !fmt.write) fmt = formatById('png')
  const keepFrames = (fmt.anim || fmt.pages) && r.frames.length > 1
  let frames = (keepFrames ? r.frames : r.frames.slice(0, 1)).map((f) => ({ canvas: f.canvas, delay: f.delay }))
  for (const f of frames) {
    let c = f.canvas
    if (o.removeBg) {
      const m = await ai.removeBackground(c, { model: o.bgModel || 'u2netp' })
      const out = canvas(c.width, c.height)
      const x = ctx2d(out)
      x.drawImage(c, 0, 0)
      const md = ctx2d(m).getImageData(0, 0, m.width, m.height)
      const od = x.getImageData(0, 0, out.width, out.height)
      for (let i = 0; i < od.data.length; i += 4) od.data[i + 3] = (od.data[i + 3] * md.data[i]) / 255
      x.putImageData(od, 0, 0)
      c = out
    }
    const [nw, nh] = targetSize(c.width, c.height, o)
    if (nw !== c.width || nh !== c.height) {
      if (o.resize === 'exact') {
        // 填满再居中裁剪，不变形
        const s = Math.max(nw / c.width, nh / c.height)
        const tmp = resizeTo(c, Math.round(c.width * s), Math.round(c.height * s))
        const out = canvas(nw, nh)
        ctx2d(out).drawImage(tmp, Math.round((nw - tmp.width) / 2), Math.round((nh - tmp.height) / 2))
        c = out
      } else c = resizeTo(c, nw, nh)
    }
    if (o.adjust && o.adjust !== 'none') {
      const x = ctx2d(c)
      const img = x.getImageData(0, 0, c.width, c.height)
      let params
      if (o.adjust === 'auto') params = await runWorker('auto', img)
      else params = (PRESETS.find((p) => p.id === o.adjust) || {}).p
      if (params) {
        const out = await runWorker('adjust', img, { params })
        if (c === f.canvas) c = canvas(c.width, c.height)
        ctx2d(c).putImageData(out, 0, 0)
      }
    }
    if (o.watermark) {
      if (c === f.canvas) {
        const cp = canvas(c.width, c.height)
        ctx2d(cp).drawImage(c, 0, 0)
        c = cp
      }
      const m = Math.min(c.width, c.height)
      drawWatermark(ctx2d(c), c.width, c.height, { text: o.watermark, size: Math.max(10, Math.round(m * 0.04)), color: '#ffffff', outline: 'rgba(0,0,0,.6)', bold: true, opacity: (o.wmOpacity ?? 60) / 100, position: o.wmPosition || 'br' })
    }
    f.canvas = c
  }
  let buf = await encode(frames, fmt.id, { quality: o.quality, loop: r.info && r.info.loop })
  if (fmt.write === 'jpeg' && o.meta !== 'strip' && (srcFmt && srcFmt.id) === 'jpeg') {
    try {
      const ex = await loadExif(bytes, r.info && r.info.exif)
      if (ex) buf = await writeJpegExif(buf, ex, o.meta, { w: frames[0].canvas.width, h: frames[0].canvas.height })
    } catch (e) {}
  }
  const outName =
    (o.rename || '{name}')
      .replace(/\{name\}/g, stem(name))
      .replace(/\{n\}/g, String(index + 1).padStart(3, '0'))
      .replace(/\{w\}/g, frames[0].canvas.width)
      .replace(/\{h\}/g, frames[0].canvas.height)
      .replace(/\{ext\}/g, ext) +
    '.' +
    (o.format === 'keep' && fmt === srcFmt && fmt.exts.includes(ext) ? ext : fmt.exts[0])
  return { name: outName, data: buf, w: frames[0].canvas.width, h: frames[0].canvas.height, inBytes: bytes.byteLength, outBytes: buf.byteLength }
}

/**
 * sources: [{ name, data? , path? }]；有 path 没有 data 时从工作区读
 * 返回 { done: [{ from, to, bytes }], failed: [{ from, error }] }
 */
export async function runBatch(sources, o, onProgress, signal) {
  o = Object.assign({}, BATCH_DEFAULTS, o)
  const results = []
  const failed = []
  const used = new Set()
  for (let i = 0; i < sources.length; i++) {
    if (signal && signal.aborted) break
    const s = sources[i]
    onProgress && onProgress(i, sources.length, s.name)
    try {
      const data = s.data || (await studio.fs.read(s.path))
      const r = await processOne(data, s.name, o, i)
      // 避免重名覆盖
      let nm = r.name
      for (let k = 2; used.has(nm.toLowerCase()); k++) nm = r.name.replace(/(\.[^.]+)$/, `-${k}$1`)
      used.add(nm.toLowerCase())
      r.name = nm
      results.push(Object.assign(r, { from: s.path || s.name }))
    } catch (e) {
      failed.push({ from: s.path || s.name, error: e.message || String(e) })
    }
    await nextFrame()
  }
  let written = []
  if (results.length) {
    const files = results.map((r) => ({ name: r.name, data: r.data }))
    if (o.out === 'folder' && canWriteWs()) {
      const folder = o.folder || 'output'
      for (const f of files) await studio.fs.write(folder.replace(/\/$/, '') + '/' + f.name, f.data)
      written = files.map((f) => folder.replace(/\/$/, '') + '/' + f.name)
    } else if (o.out === 'return') {
      written = files.map((f) => f.name)
    } else {
      const zip = zipStore(files.map((f) => ({ name: f.name, data: new Uint8Array(f.data) })))
      await studio.exportFile('images.zip', new Blob([zip], { type: 'application/zip' }))
      written = ['images.zip']
    }
  }
  return {
    done: results.map((r, i) => ({ from: r.from, to: written[i] || r.name, width: r.w, height: r.h, bytes: r.outBytes, before: r.inBytes })),
    failed
  }
}

/** 当前图片所在文件夹里的图片（相对当前文件） */
async function siblingImages() {
  const items = await studio.fs.list('.')
  const set = new Set(ALL_EXTS)
  return items.filter((it) => it.type === 'file' && set.has(extOf(it.name))).map((it) => ({ name: it.name, path: it.name }))
}

export async function batchDialog() {
  let sources = []
  const list = h('div', { class: 'file-list' })
  const count = h('span', { class: 'muted' })
  const showList = () => {
    clear(list)
    for (const s of sources.slice(0, 300)) list.appendChild(h('div', {}, h('span', { class: 'fl-name', text: s.name }), h('span', { class: 'muted', text: s.data ? bytes(s.data.byteLength) : '' })))
    if (sources.length > 300) list.appendChild(h('div', { class: 'muted', text: `… +${sources.length - 300}` }))
    count.textContent = t(`${sources.length} 个文件`, `${sources.length} files`)
  }
  const pick = h('button', { class: 'btn small', text: t('选择文件…', 'Choose files…'), onclick: async () => {
    const files = await studio.dialog.open({ multiple: true, extensions: ALL_EXTS })
    if (files && files.length) {
      sources = sources.concat(files.map((f) => ({ name: f.name, data: f.data })))
      showList()
    }
  } })
  const folderBtn = h('button', { class: 'btn small', text: t('当前文件夹的全部图片', 'All images in this folder'), onclick: async () => {
    try {
      const add = await siblingImages()
      const have = new Set(sources.map((s) => s.path).filter(Boolean))
      sources = sources.concat(add.filter((a) => !have.has(a.path)))
      showList()
    } catch (e) {
      toast(e.message)
    }
  } })
  const clearBtn = h('button', { class: 'link-btn', text: t('清空', 'Clear'), onclick: () => {
    sources = []
    showList()
  } })
  const last = Object.assign({}, BATCH_DEFAULTS, load('batch', {}))
  if (!canWriteWs()) last.out = 'zip'
  const f = form(
    [
      { type: 'node', node: h('div', { class: 'row' }, pick, D.meta.path ? folderBtn : null, h('span', { class: 'grow' }), count, clearBtn) },
      { type: 'node', node: list },
      { type: 'section', label: t('尺寸', 'Size') },
      {
        key: 'resize',
        type: 'select',
        label: t('缩放', 'Resize'),
        options: [
          ['none', t('不缩放', 'None')],
          ['fit', t('限制在宽 × 高以内', 'Fit within W × H')],
          ['width', t('固定宽度', 'Width')],
          ['height', t('固定高度', 'Height')],
          ['exact', t('裁剪成宽 × 高', 'Crop to W × H')],
          ['scale', t('百分比', 'Percent')]
        ]
      },
      { key: 'w', type: 'number', label: t('宽', 'Width'), min: 1, unit: 'px' },
      { key: 'h', type: 'number', label: t('高', 'Height'), min: 1, unit: 'px' },
      { key: 'scale', type: 'number', label: t('比例', 'Scale'), min: 1, max: 1000, unit: '%' },
      { key: 'noEnlarge', type: 'check', label: t('不放大小图', "Don't enlarge smaller images") },
      { type: 'section', label: t('处理', 'Processing') },
      { key: 'adjust', type: 'select', label: t('调色', 'Adjust'), options: [['none', t('不调整', 'None')], ['auto', t('自动增强', 'Auto enhance')], ...PRESETS.map((p) => [p.id, t(p.name[0], p.name[1])])] },
      { key: 'removeBg', type: 'check', label: t('去除背景（AI，较慢）', 'Remove background (AI, slower)') },
      { key: 'watermark', type: 'text', label: t('文字水印', 'Text watermark'), placeholder: t('留空不加', 'Empty = none') },
      { key: 'wmPosition', type: 'select', label: t('水印位置', 'Position'), options: [['br', t('右下', 'Bottom right')], ['bl', t('左下', 'Bottom left')], ['tr', t('右上', 'Top right')], ['tl', t('左上', 'Top left')], ['c', t('居中', 'Center')], ['tile', t('平铺', 'Tiled')]] },
      { type: 'section', label: t('输出', 'Output') },
      { key: 'format', type: 'select', label: t('格式', 'Format'), options: [['keep', t('保持原格式', 'Keep format')], ...outputChoices().filter(([id]) => id !== 'isimg' && id !== 'psd')] },
      { key: 'quality', type: 'range', label: t('质量', 'Quality'), min: 1, max: 100 },
      { key: 'meta', type: 'radio', label: t('元数据', 'Metadata'), options: [['keep', t('保留', 'Keep')], ['privacy', t('去隐私', 'No GPS/device')], ['strip', t('清除', 'Remove')]] },
      { key: 'rename', type: 'text', label: t('文件名', 'File name'), hint: t('{name} 原名  {n} 序号  {w}×{h} 尺寸', '{name} original  {n} number  {w}×{h} size') },
      {
        key: 'out',
        type: 'radio',
        label: t('保存到', 'Save to'),
        options: canWriteWs() ? [['folder', t('工作区文件夹', 'Workspace folder')], ['zip', t('ZIP 压缩包…', 'ZIP file…')]] : [['zip', t('ZIP 压缩包…', 'ZIP file…')]]
      },
      { key: 'folder', type: 'text', label: t('文件夹', 'Folder'), hint: t('相对当前图片所在的文件夹', 'Relative to the current image’s folder') }
    ],
    last
  )
  const vis = () => {
    const v = f.get()
    f.show('w', ['fit', 'width', 'exact'].includes(v.resize))
    f.show('h', ['fit', 'height', 'exact'].includes(v.resize))
    f.show('scale', v.resize === 'scale')
    f.show('noEnlarge', v.resize !== 'none' && v.resize !== 'exact')
    f.show('wmPosition', !!v.watermark)
    f.show('folder', v.out === 'folder')
    const fm = v.format === 'keep' ? null : formatById(v.format)
    f.show('quality', !fm || !!fm.quality)
  }
  f.on(vis)
  vis()
  showList()
  const r = await modal({
    title: t('批量处理', 'Batch processing'),
    wide: true,
    body: f.el,
    buttons: [
      { label: t('取消', 'Cancel'), value: null },
      { label: t('开始', 'Start'), primary: true, value: () => f.get(), validate: () => sources.length > 0 || (toast(t('请先添加文件', 'Add files first')), false) }
    ]
  })
  if (!r) return
  store('batch', Object.assign({}, r))
  const ctrl = new AbortController()
  busy(t('批量处理…', 'Processing…'), 0, () => ctrl.abort())
  let res
  try {
    res = await runBatch(sources, r, (i, n, name) => busyProgress(`${i + 1} / ${n}  ${name}`, i / n), ctrl.signal)
  } catch (e) {
    toast(e.message)
    return
  } finally {
    busy(false)
  }
  const saved = res.done.reduce((s, d) => s + (d.before - d.bytes), 0)
  await modal({
    title: t('批量处理完成', 'Batch finished'),
    body: [
      h('p', { class: 'dlg-text', text: t(`完成 ${res.done.length} 个，失败 ${res.failed.length} 个。`, `${res.done.length} done, ${res.failed.length} failed.`) + (saved > 0 ? t(`共节省 ${bytes(saved)}。`, ` Saved ${bytes(saved)} in total.`) : '') + (r.out === 'folder' && res.done.length ? '\n' + dirOf(res.done[0].to) : '') }),
      res.failed.length ? h('div', { class: 'file-list' }, res.failed.map((x) => h('div', {}, h('span', { class: 'fl-name', text: x.from }), h('span', { class: 'bad', text: x.error })))) : null
    ],
    buttons: [{ label: t('好', 'OK'), primary: true, value: true }]
  })
}

