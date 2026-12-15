/**
 * .isimg 工程文件：ZIP（只存储）里放 project.json + 每个图层 / 蒙版的 PNG + 合成预览
 * 保留图层、蒙版、调整图层、可编辑的标注、帧、参考线。
 */
import { canvas, canvasBlob, blobToCanvas } from './core.js'
import { zipStore, unzip } from './rare.js'
import { D, flatFrames } from './doc.js'

const VERSION = 1

async function png(c) {
  return new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer())
}

export async function saveProject() {
  const files = []
  let n = 0
  const ref = async (c) => {
    if (!c) return null
    const name = `layers/${++n}.png`
    files.push({ name, data: await png(c) })
    return name
  }
  const frames = []
  for (const f of D.frames) {
    const ls = []
    for (const l of f.layers) {
      const o = { id: l.id, kind: l.kind, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, maskOn: l.maskOn, x: l.x || 0, y: l.y || 0 }
      if (l.kind === 'raster') o.canvas = await ref(l.canvas)
      if (l.mask) o.mask = await ref(l.mask)
      if (l.objects) o.objects = l.objects.map((q) => Object.assign({}, q, { _hidden: undefined }))
      if (l.adjust) {
        const a = Object.assign({}, l.adjust)
        if (a.lut) a.lut = { size: a.lut.size, min: a.lut.min, max: a.lut.max, data: Array.from(a.lut.data) }
        o.adjust = a
      }
      ls.push(o)
    }
    frames.push({ w: f.w, h: f.h, delay: f.delay, label: f.label, active: f.active, layers: ls })
  }
  const flat = flatFrames()
  files.unshift({ name: 'preview.png', data: await png(flat[D.cur] ? flat[D.cur].canvas : flat[0].canvas) })
  const json = { app: 'Infinite Studio image', version: VERSION, kind: D.kind, cur: D.cur, loop: D.loop, guides: D.guides, frames, source: D.meta.sourceName || null }
  files.unshift({ name: 'project.json', data: new TextEncoder().encode(JSON.stringify(json)) })
  return zipStore(files)
}

/** → 解码结果（给 initDoc 用），额外带 project 字段 */
export async function loadProject(buf) {
  const z = await unzip(buf)
  const pj = z.get('project.json')
  if (!pj) throw new Error('project.json missing')
  const json = JSON.parse(new TextDecoder().decode(pj))
  const img = async (name) => (name && z.get(name) ? blobToCanvas(new Blob([z.get(name)], { type: 'image/png' })) : null)
  const frames = []
  for (const f of json.frames) {
    const layers = []
    for (const l of f.layers) {
      const o = Object.assign({}, l)
      o.canvas = l.kind === 'raster' ? (await img(l.canvas)) || canvas(f.w, f.h) : null
      o.mask = l.mask ? await img(l.mask) : null
      if (o.adjust && o.adjust.lut) o.adjust.lut = Object.assign({}, o.adjust.lut, { data: Float32Array.from(o.adjust.lut.data) })
      layers.push(o)
    }
    frames.push({ canvas: layers.find((l) => l.canvas) ? layers.find((l) => l.canvas).canvas : canvas(f.w, f.h), w: f.w, h: f.h, delay: f.delay, label: f.label, layers, active: f.active })
  }
  return { frames, kind: json.kind || 'single', info: { format: 'Infinite Studio project', layers: frames[0].layers.length, loop: json.loop || 0 }, project: json }
}
