/**
 * 工具属性栏（#props）：随当前工具 / 选中的标注变化
 */
import { t, $, h, I, clear, on, store, clamp } from './core.js'
import { D } from './doc.js'
import { S, ST, toolDef, selectedObject, styleSelected, deleteSelectedObject, CROP_RATIOS, setCropRatio, applyCrop, setTool, measureInfo, straightenByMeasure, setColor } from './tools.js'
import { selectAll, deselect, invertSelection } from './selection.js'
import { FONTS } from './objects.js'
import { invalidate, zoomStep, fit, oneToOne } from './view.js'

const save = () => store('tools', S)

// 标注类型 → 设置分组
const GROUP = { rect: 'shape', ellipse: 'shape', line: 'arrow', arrow: 'arrow', pen: 'pen', text: 'text', marker: 'marker' }

export function initProps() {
  for (const ev of ['tool', 'objsel', 'toolopts', 'crop', 'measure', 'loaded']) on(ev, render)
  on('doc', () => {
    // 裁剪框尺寸、选中对象的样式（撤销后）可能变了
    if (ST.tool === 'crop' || ST.sel) renderSoon()
  })
  render()
}

let timer = 0
function renderSoon() {
  clearTimeout(timer)
  timer = setTimeout(render, 60)
}

/* ---- 小控件 ---- */

function lbl(text) {
  return h('span', { class: 'lbl', text })
}
function pp(...kids) {
  return h('span', { class: 'pp' }, ...kids)
}
function numBox(label, get, set, min, max, step = 1, unit) {
  const r = h('input', { type: 'range', min, max, step, value: get() })
  const n = h('input', { type: 'number', class: 'num', min, max, step, value: get() })
  const upd = (v, final) => {
    v = clamp(Number(v) || 0, min, max)
    r.value = v
    n.value = v
    set(v, final)
  }
  r.addEventListener('input', () => upd(r.value, false))
  r.addEventListener('change', () => upd(r.value, true))
  n.addEventListener('change', () => upd(n.value, true))
  return pp(lbl(label), r, n, unit ? lbl(unit) : null)
}
function colorBox(label, get, set, allowNone) {
  const v = get()
  const inp = h('input', { type: 'color', class: 'inp-color' + (v ? '' : ' none'), value: v || '#000000', title: label })
  inp.addEventListener('input', () => inp.classList.remove('none'))
  inp.addEventListener('change', () => set(inp.value))
  const kids = [lbl(label), inp]
  if (allowNone)
    kids.push(
      h('button', { class: 'icon-btn' + (v ? ' dim' : ' on'), title: t('无', 'None'), html: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.8 12.2l8.4-8.4" stroke="currentColor" stroke-width="1.5"/></svg>', onclick: () => set(null) })
    )
  return pp(...kids)
}
function check(label, get, set) {
  const c = h('input', { type: 'checkbox', checked: !!get() })
  c.addEventListener('change', () => set(c.checked))
  return h('label', { class: 'pp', style: { cursor: 'pointer' } }, c, lbl(label))
}
function seg(options, get, set) {
  const el = h(
    'span',
    { class: 'seg' },
    options.map(([v, label, icon]) =>
      h('button', {
        class: 'seg-btn' + (String(v) === String(get()) ? ' on' : ''),
        title: label,
        html: icon ? icon : '',
        text: icon ? undefined : label,
        onclick: (e) => {
          ;[...el.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget))
          set(v)
        }
      })
    )
  )
  return el
}
function select(options, get, set) {
  const s = h('select', { class: 'inp small' }, options.map(([v, label]) => h('option', { value: v, text: label, selected: String(v) === String(get()) })))
  s.addEventListener('change', () => set(s.value))
  return s
}
function btn(label, fn, icon, primary) {
  return h('button', { class: primary ? 'btn small primary' : 'tb-btn', html: icon ? icon + (label ? `<span>${label}</span>` : '') : undefined, text: icon ? undefined : label, title: label, onclick: fn })
}
const sep = () => h('span', { class: 'sep' })

/**
 * 修改某个设置分组：保存默认值；如果选中了同类标注，一起改它
 */
function setter(group, key, opts = {}) {
  return (v, final = true) => {
    S[group][key] = v
    save()
    const s = selectedObject()
    if (s && GROUP[s.obj.type] === group && final !== false) {
      const patch = { [key]: key === 'fill' && group === 'shape' ? v || null : v }
      styleSelected(patch, opts.label)
    }
    if (opts.redraw) render()
    invalidate()
  }
}
/** 当前生效的值：选中了同类标注时用它的值 */
function getter(group, key) {
  return () => {
    const s = selectedObject()
    if (s && GROUP[s.obj.type] === group && s.obj[key] !== undefined) return s.obj[key]
    return S[group][key]
  }
}

/* ---- 各工具 ---- */

function shapeProps(type) {
  const g = 'shape'
  const out = [
    colorBox(t('描边', 'Stroke'), getter(g, 'stroke'), (v) => setter(g, 'stroke', { redraw: true })(v), true),
    colorBox(t('填充', 'Fill'), getter(g, 'fill'), (v) => setter(g, 'fill', { redraw: true })(v), true),
    numBox(t('线宽', 'Width'), getter(g, 'lw'), setter(g, 'lw'), 1, 60)
  ]
  if (type === 'rect') out.push(numBox(t('圆角', 'Radius'), getter(g, 'radius'), setter(g, 'radius'), 0, 200))
  out.push(
    numBox(t('不透明度', 'Opacity'), () => Math.round(getter(g, 'opacity')() * 100), (v, f) => setter(g, 'opacity')(v / 100, f), 5, 100, 5, '%'),
    check(t('虚线', 'Dashed'), getter(g, 'dash'), setter(g, 'dash')),
    check(t('阴影', 'Shadow'), getter(g, 'shadow'), setter(g, 'shadow'))
  )
  return out
}
function arrowProps(type) {
  const g = 'arrow'
  const out = [colorBox(t('颜色', 'Color'), getter(g, 'stroke'), setter(g, 'stroke')), numBox(t('线宽', 'Width'), getter(g, 'lw'), setter(g, 'lw'), 1, 60)]
  if (type === 'arrow')
    out.push(
      pp(lbl(t('箭头', 'Head')), seg([
        ['solid', t('实心', 'Solid')],
        ['open', t('线条', 'Open')]
      ], getter(g, 'head'), setter(g, 'head'))),
      check(t('双向', 'Both ends'), getter(g, 'both'), setter(g, 'both'))
    )
  out.push(
    numBox(t('不透明度', 'Opacity'), () => Math.round(getter(g, 'opacity')() * 100), (v, f) => setter(g, 'opacity')(v / 100, f), 5, 100, 5, '%'),
    check(t('虚线', 'Dashed'), getter(g, 'dash'), setter(g, 'dash')),
    check(t('阴影', 'Shadow'), getter(g, 'shadow'), setter(g, 'shadow'))
  )
  return out
}
function penProps() {
  const g = 'pen'
  return [
    colorBox(t('颜色', 'Color'), getter(g, 'stroke'), setter(g, 'stroke')),
    numBox(t('线宽', 'Width'), getter(g, 'lw'), setter(g, 'lw'), 1, 80),
    numBox(t('不透明度', 'Opacity'), () => Math.round(getter(g, 'opacity')() * 100), (v, f) => setter(g, 'opacity')(v / 100, f), 5, 100, 5, '%'),
    check(t('荧光笔', 'Highlighter'), getter(g, 'highlighter'), setter(g, 'highlighter'))
  ]
}
function textProps() {
  const g = 'text'
  const fonts = Object.keys(FONTS).map((k) => [k, { sans: t('黑体 / 无衬线', 'Sans'), serif: t('宋体 / 衬线', 'Serif'), mono: t('等宽', 'Mono'), round: t('圆体', 'Rounded'), hand: t('手写', 'Handwriting'), impact: 'Impact' }[k] || k])
  return [
    select(fonts, getter(g, 'font'), setter(g, 'font')),
    numBox(t('字号', 'Size'), getter(g, 'size'), setter(g, 'size'), 6, 400),
    colorBox(t('颜色', 'Color'), getter(g, 'color'), setter(g, 'color')),
    check(t('粗体', 'Bold'), getter(g, 'bold'), setter(g, 'bold')),
    check(t('斜体', 'Italic'), getter(g, 'italic'), setter(g, 'italic')),
    colorBox(t('描边', 'Outline'), getter(g, 'outline'), (v) => setter(g, 'outline', { redraw: true })(v), true),
    numBox(t('描边宽', 'Outline width'), getter(g, 'outlineW'), setter(g, 'outlineW'), 0, 20),
    colorBox(t('背景', 'Background'), getter(g, 'bg'), (v) => setter(g, 'bg', { redraw: true })(v), true),
    seg([
      ['left', t('左', 'Left')],
      ['center', t('中', 'Center')],
      ['right', t('右', 'Right')]
    ], getter(g, 'align'), setter(g, 'align')),
    check(t('阴影', 'Shadow'), getter(g, 'shadow'), setter(g, 'shadow'))
  ]
}
function markerProps() {
  const g = 'marker'
  return [
    numBox(t('大小', 'Size'), getter(g, 'r'), setter(g, 'r'), 6, 120),
    colorBox(t('底色', 'Fill'), getter(g, 'fill'), setter(g, 'fill')),
    colorBox(t('数字', 'Number'), getter(g, 'color'), setter(g, 'color')),
    colorBox(t('外圈', 'Ring'), getter(g, 'ring'), (v) => setter(g, 'ring', { redraw: true })(v), true)
  ]
}

function selProps() {
  const out = [
    pp(lbl(t('模式', 'Mode')), seg([
      ['new', t('新选区', 'New')],
      ['add', t('添加（Shift）', 'Add (Shift)')],
      ['sub', t('减去（Alt）', 'Subtract (Alt)')],
      ['int', t('交叉', 'Intersect')]
    ], () => S.sel.mode, (v) => {
      S.sel.mode = v
      save()
    }))
  ]
  if (ST.tool === 'wand')
    out.push(
      numBox(t('容差', 'Tolerance'), () => S.wand.tol, (v) => {
        S.wand.tol = v
        save()
      }, 0, 255),
      check(t('连续', 'Contiguous'), () => S.wand.contiguous, (v) => {
        S.wand.contiguous = v
        save()
      }),
      check(t('所有图层', 'All layers'), () => S.wand.all, (v) => {
        S.wand.all = v
        save()
      })
    )
  else
    out.push(
      numBox(t('羽化', 'Feather'), () => S.sel.feather, (v) => {
        S.sel.feather = v
        save()
      }, 0, 200, 1, 'px')
    )
  out.push(sep(), btn(t('全选', 'Select all'), selectAll), btn(t('取消选择', 'Deselect'), deselect), btn(t('反选', 'Invert'), invertSelection))
  return out
}

function cropProps() {
  const c = ST.crop
  const out = [pp(lbl(t('比例', 'Ratio')), select(CROP_RATIOS.map(([v, l]) => [v, t(l[0], l[1])]), () => S.crop.ratio, (v) => setCropRatio(v)))]
  if (c) {
    const w = h('input', { type: 'number', class: 'num', value: Math.round(c.w), min: 1 })
    const hh = h('input', { type: 'number', class: 'num', value: Math.round(c.h), min: 1 })
    const apply = () => {
      const nw = Math.max(1, Number(w.value) || 1)
      const nh = Math.max(1, Number(hh.value) || 1)
      ST.crop = Object.assign({}, ST.crop, { w: nw, h: nh })
      invalidate()
    }
    w.addEventListener('change', apply)
    hh.addEventListener('change', apply)
    out.push(pp(lbl('W'), w, lbl('H'), hh, lbl('px')), lbl(`x ${Math.round(c.x)}, y ${Math.round(c.y)}`))
  }
  out.push(h('span', { class: 'grow' }), btn(t('取消', 'Cancel'), () => setTool('move')), btn(t('裁剪', 'Crop'), applyCrop, null, true))
  return out
}

function brushProps(key) {
  const out = [
    numBox(t('大小', 'Size'), () => S[key].size, (v) => {
      S[key].size = v
      save()
      invalidate()
    }, 1, 500, 1, 'px'),
    numBox(t('硬度', 'Hardness'), () => Math.round(S[key].hardness * 100), (v) => {
      S[key].hardness = v / 100
      save()
    }, 0, 100, 1, '%'),
    numBox(t('不透明度', 'Opacity'), () => Math.round(S[key].opacity * 100), (v) => {
      S[key].opacity = v / 100
      save()
    }, 1, 100, 1, '%')
  ]
  if (key === 'brush') out.unshift(colorBox(t('颜色', 'Color'), () => S.fg, (v) => setColor('fg', v)))
  return out
}

function render() {
  const bar = clear($('props'))
  if (!D.frames.length) return
  const s = selectedObject()
  // 移动工具选中了标注：显示它的样式
  const type = s ? s.obj.type : null
  const tool = ST.tool
  const def = toolDef(tool)
  const title = s && tool === 'move' ? { rect: t('矩形', 'Rectangle'), ellipse: t('椭圆', 'Ellipse'), line: t('直线', 'Line'), arrow: t('箭头', 'Arrow'), pen: t('手绘', 'Pen'), text: t('文字', 'Text'), marker: t('编号', 'Marker') }[type] : def ? t(def.label[0], def.label[1]) : ''
  bar.appendChild(h('span', { class: 'pp-title', text: title }))
  let items = []
  const kind = s && (tool === 'move' || GROUP[tool]) ? type : tool
  switch (kind) {
    case 'rect':
    case 'ellipse':
      items = shapeProps(kind)
      break
    case 'line':
    case 'arrow':
      items = arrowProps(kind)
      break
    case 'pen':
      items = penProps()
      break
    case 'text':
      items = textProps()
      break
    case 'marker':
      items = markerProps()
      break
    case 'marquee':
    case 'ellsel':
    case 'lasso':
    case 'wand':
      items = selProps()
      break
    case 'crop':
      items = cropProps()
      break
    case 'brush':
    case 'eraser':
      items = brushProps(kind)
      break
    case 'fill':
      items = [
        colorBox(t('颜色', 'Color'), () => S.fg, (v) => setColor('fg', v)),
        numBox(t('容差', 'Tolerance'), () => S.fill.tol, (v) => {
          S.fill.tol = v
          save()
        }, 0, 255),
        check(t('连续', 'Contiguous'), () => S.fill.contiguous, (v) => {
          S.fill.contiguous = v
          save()
        }),
        check(t('按所有图层取样', 'Sample all layers'), () => S.fill.all, (v) => {
          S.fill.all = v
          save()
        })
      ]
      break
    case 'mosaic':
      items = [
        pp(lbl(t('方式', 'Style')), seg([
          ['mosaic', t('马赛克', 'Mosaic')],
          ['blur', t('模糊', 'Blur')],
          ['solid', t('色块', 'Solid')]
        ], () => S.mosaic.mode, (v) => {
          S.mosaic.mode = v
          save()
          render()
        })),
        S.mosaic.mode === 'solid'
          ? colorBox(t('颜色', 'Color'), () => S.mosaic.color, (v) => {
              S.mosaic.color = v
              save()
            })
          : numBox(t('强度', 'Strength'), () => S.mosaic.strength, (v) => {
              S.mosaic.strength = v
              save()
            }, 2, 80),
        pp(lbl(t('形状', 'Shape')), seg([
          ['rect', t('矩形', 'Rectangle')],
          ['ellipse', t('椭圆', 'Ellipse')]
        ], () => S.mosaic.shape, (v) => {
          S.mosaic.shape = v
          save()
        }))
      ]
      break
    case 'heal':
      items = [
        numBox(t('大小', 'Size'), () => S.heal.size, (v) => {
          S.heal.size = v
          save()
          invalidate()
        }, 2, 400, 1, 'px')
      ]
      break
    case 'picker':
      items = [
        pp(lbl(t('取样', 'Sample')), seg([
          [1, t('单个像素', 'Point')],
          [3, '3×3'],
          [5, '5×5'],
          [11, '11×11']
        ], () => S.picker.sample, (v) => {
          S.picker.sample = Number(v)
          save()
        }))
      ]
      break
    case 'measure': {
      const m = measureInfo()
      if (m)
        items = [
          lbl(`${t('长度', 'Length')} ${m.len.toFixed(1)} px`),
          lbl(`${t('角度', 'Angle')} ${m.angle.toFixed(2)}°`),
          lbl(`Δx ${m.dx.toFixed(0)}  Δy ${m.dy.toFixed(0)}`),
          sep(),
          btn(t('按这条线拉直', 'Straighten along this line'), straightenByMeasure)
        ]
      break
    }
    case 'zoom':
    case 'hand':
      items = [btn(t('缩小', 'Zoom out'), () => zoomStep(-1), I.zout), btn(t('放大', 'Zoom in'), () => zoomStep(1), I.zin), btn(t('适合窗口', 'Fit'), fit, I.fit), btn('1:1', oneToOne, I.one)]
      break
  }
  items.forEach((n) => n && bar.appendChild(n))
  // 提示
  if (def && !s && kind === tool && !['crop', 'measure'].includes(tool) && items.length < 5) bar.appendChild(h('span', { class: 'pp-hint', text: t(def.hint[0], def.hint[1]) }))
  if (s && tool === 'move') bar.appendChild(btn(t('删除', 'Delete'), deleteSelectedObject, I.trash))
}
export { render as renderProps }
