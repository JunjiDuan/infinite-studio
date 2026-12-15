/**
 * 标注对象（矢量）：矩形、椭圆、直线、箭头、手绘、文字、编号标记
 * 坐标单位是图片像素。保存成图片时合并进画面；保存成 .isimg 工程时保留可编辑。
 */

export const FONTS = {
  sans: "'Segoe UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', 'SimSun', 'Songti SC', serif",
  mono: "Consolas, 'Cascadia Mono', 'Courier New', monospace",
  hand: "'Segoe Print', 'Comic Sans MS', 'KaiTi', cursive"
}

export function fontOf(o) {
  return `${o.italic ? 'italic ' : ''}${o.bold ? '700 ' : '400 '}${o.size || 24}px ${FONTS[o.font] || FONTS.sans}`
}

let measureCtx = null
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  return measureCtx
}
export function textBox(o) {
  const x = mctx()
  x.font = fontOf(o)
  const lines = String(o.text || '').split('\n')
  const lh = (o.size || 24) * 1.25
  let w = 0
  for (const l of lines) w = Math.max(w, x.measureText(l).width)
  const pad = o.bg ? (o.size || 24) * 0.35 : 0
  return { w: w + pad * 2, h: lines.length * lh + pad * 2, lh, pad, lines }
}

export function bbox(o) {
  switch (o.type) {
    case 'rect':
    case 'ellipse':
    case 'mosaicbox':
      return { x: o.x, y: o.y, w: o.w, h: o.h }
    case 'line':
    case 'arrow': {
      const pad = (o.lw || 2) * 2
      return { x: Math.min(o.x1, o.x2) - pad, y: Math.min(o.y1, o.y2) - pad, w: Math.abs(o.x2 - o.x1) + pad * 2, h: Math.abs(o.y2 - o.y1) + pad * 2 }
    }
    case 'pen': {
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (let i = 0; i < o.points.length; i += 2) {
        x0 = Math.min(x0, o.points[i])
        x1 = Math.max(x1, o.points[i])
        y0 = Math.min(y0, o.points[i + 1])
        y1 = Math.max(y1, o.points[i + 1])
      }
      const p = (o.lw || 2) / 2
      return { x: x0 - p, y: y0 - p, w: x1 - x0 + p * 2, h: y1 - y0 + p * 2 }
    }
    case 'text': {
      const b = textBox(o)
      const x = o.align === 'center' ? o.x - b.w / 2 : o.align === 'right' ? o.x - b.w : o.x
      return { x, y: o.y, w: b.w, h: b.h }
    }
    case 'marker':
      return { x: o.x - o.r, y: o.y - o.r, w: o.r * 2, h: o.r * 2 }
  }
  return { x: 0, y: 0, w: 0, h: 0 }
}

function arrowHead(x, x1, y1, x2, y2, lw, style) {
  const ang = Math.atan2(y2 - y1, x2 - x1)
  const len = Math.max(10, lw * 4.5)
  const spread = Math.PI / 7
  x.beginPath()
  x.moveTo(x2, y2)
  x.lineTo(x2 - len * Math.cos(ang - spread), y2 - len * Math.sin(ang - spread))
  if (style === 'open') {
    x.moveTo(x2, y2)
    x.lineTo(x2 - len * Math.cos(ang + spread), y2 - len * Math.sin(ang + spread))
    x.stroke()
  } else {
    x.lineTo(x2 - len * Math.cos(ang + spread), y2 - len * Math.sin(ang + spread))
    x.closePath()
    x.fill()
  }
  return len * Math.cos(spread)
}

function roundRect(x, rx, ry, w, h, r) {
  r = Math.max(0, Math.min(r || 0, Math.abs(w) / 2, Math.abs(h) / 2))
  x.beginPath()
  if (x.roundRect) x.roundRect(rx, ry, w, h, r)
  else x.rect(rx, ry, w, h)
}

export function drawObject(x, o) {
  if (o._hidden) return
  x.save()
  x.globalAlpha = o.opacity == null ? 1 : o.opacity
  x.lineJoin = 'round'
  x.lineCap = 'round'
  if (o.shadow) {
    x.shadowColor = 'rgba(0,0,0,.45)'
    x.shadowBlur = Math.max(2, (o.lw || o.size / 8 || 2) * 2)
    x.shadowOffsetY = Math.max(1, (o.lw || 2) / 2)
  }
  switch (o.type) {
    case 'rect':
    case 'ellipse': {
      if (o.type === 'rect') roundRect(x, o.x, o.y, o.w, o.h, o.radius)
      else {
        x.beginPath()
        x.ellipse(o.x + o.w / 2, o.y + o.h / 2, Math.abs(o.w / 2), Math.abs(o.h / 2), 0, 0, Math.PI * 2)
      }
      if (o.fill) {
        x.fillStyle = o.fill
        x.fill()
      }
      if (o.stroke && o.lw > 0) {
        x.strokeStyle = o.stroke
        x.lineWidth = o.lw
        if (o.dash) x.setLineDash([o.lw * 3, o.lw * 2])
        x.stroke()
      }
      break
    }
    case 'line':
    case 'arrow': {
      x.strokeStyle = o.stroke || '#e5534b'
      x.fillStyle = o.stroke || '#e5534b'
      x.lineWidth = o.lw || 2
      if (o.dash) x.setLineDash([o.lw * 3, o.lw * 2])
      let { x1, y1, x2, y2 } = o
      if (o.type === 'arrow') {
        x.setLineDash([])
        const back = arrowHead(x, x1, y1, x2, y2, o.lw || 2, o.head)
        const ang = Math.atan2(y2 - y1, x2 - x1)
        if (o.head !== 'open') {
          x2 -= back * 0.8 * Math.cos(ang)
          y2 -= back * 0.8 * Math.sin(ang)
        }
        if (o.both) {
          const b2 = arrowHead(x, x2, y2, x1, y1, o.lw || 2, o.head)
          if (o.head !== 'open') {
            x1 += b2 * 0.8 * Math.cos(ang)
            y1 += b2 * 0.8 * Math.sin(ang)
          }
        }
        if (o.dash) x.setLineDash([o.lw * 3, o.lw * 2])
      }
      x.beginPath()
      x.moveTo(x1, y1)
      x.lineTo(x2, y2)
      x.stroke()
      break
    }
    case 'pen': {
      const p = o.points
      if (p.length < 2) break
      x.strokeStyle = o.stroke || '#e5534b'
      x.lineWidth = o.lw || 3
      if (o.highlighter) {
        x.globalCompositeOperation = 'multiply'
        x.lineCap = 'butt'
      }
      x.beginPath()
      x.moveTo(p[0], p[1])
      if (p.length === 2) x.lineTo(p[0] + 0.01, p[1])
      // 平滑：中点二次曲线
      for (let i = 2; i < p.length - 2; i += 2) {
        const mx = (p[i] + p[i + 2]) / 2
        const my = (p[i + 1] + p[i + 3]) / 2
        x.quadraticCurveTo(p[i], p[i + 1], mx, my)
      }
      if (p.length >= 4) x.lineTo(p[p.length - 2], p[p.length - 1])
      x.stroke()
      break
    }
    case 'text': {
      const b = textBox(o)
      const bx = o.align === 'center' ? o.x - b.w / 2 : o.align === 'right' ? o.x - b.w : o.x
      if (o.bg) {
        x.save()
        x.shadowColor = 'transparent'
        x.fillStyle = o.bg
        roundRect(x, bx, o.y, b.w, b.h, (o.size || 24) * 0.25)
        x.fill()
        x.restore()
      }
      x.font = fontOf(o)
      x.textBaseline = 'top'
      x.textAlign = o.align || 'left'
      const tx = o.align === 'center' ? bx + b.w / 2 : o.align === 'right' ? bx + b.w - b.pad : bx + b.pad
      b.lines.forEach((line, i) => {
        const ty = o.y + b.pad + i * b.lh + (b.lh - (o.size || 24)) / 2
        if (o.outline && o.outlineW > 0) {
          x.strokeStyle = o.outline
          x.lineWidth = o.outlineW * 2
          x.strokeText(line, tx, ty)
        }
        x.fillStyle = o.color || '#ffffff'
        x.fillText(line, tx, ty)
      })
      break
    }
    case 'marker': {
      x.beginPath()
      x.arc(o.x, o.y, o.r, 0, Math.PI * 2)
      x.fillStyle = o.fill || '#e5534b'
      x.fill()
      if (o.ring) {
        x.lineWidth = Math.max(1.5, o.r * 0.12)
        x.strokeStyle = o.ring
        x.stroke()
      }
      x.shadowColor = 'transparent'
      x.fillStyle = o.color || '#ffffff'
      x.font = `700 ${Math.round(o.r * (String(o.n).length > 1 ? 1.05 : 1.25))}px ${FONTS.sans}`
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.fillText(String(o.n), o.x, o.y + o.r * 0.06)
      break
    }
  }
  x.restore()
}

function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const l2 = dx * dx + dy * dy
  let tt = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0
  tt = Math.max(0, Math.min(1, tt))
  const cx = x1 + tt * dx
  const cy = y1 + tt * dy
  return Math.hypot(px - cx, py - cy)
}

/** 点是否落在对象上（tol：容差，图片像素） */
export function hit(o, px, py, tol) {
  switch (o.type) {
    case 'rect':
    case 'ellipse': {
      const inside = px >= o.x - tol && px <= o.x + o.w + tol && py >= o.y - tol && py <= o.y + o.h + tol
      if (!inside) return false
      if (o.fill) return true
      const lw = (o.lw || 2) / 2 + tol
      if (o.type === 'rect') return px <= o.x + lw || px >= o.x + o.w - lw || py <= o.y + lw || py >= o.y + o.h - lw
      const cx = o.x + o.w / 2
      const cy = o.y + o.h / 2
      const rx = Math.abs(o.w / 2)
      const ry = Math.abs(o.h / 2)
      const d = Math.hypot((px - cx) / (rx || 1), (py - cy) / (ry || 1))
      return Math.abs(d - 1) * Math.min(rx, ry) <= lw
    }
    case 'line':
    case 'arrow':
      return distSeg(px, py, o.x1, o.y1, o.x2, o.y2) <= (o.lw || 2) / 2 + tol
    case 'pen': {
      for (let i = 0; i + 3 < o.points.length; i += 2) if (distSeg(px, py, o.points[i], o.points[i + 1], o.points[i + 2], o.points[i + 3]) <= (o.lw || 2) / 2 + tol) return true
      return o.points.length === 2 && Math.hypot(px - o.points[0], py - o.points[1]) <= (o.lw || 2) / 2 + tol
    }
    case 'text':
    case 'marker': {
      const b = bbox(o)
      return px >= b.x - tol && px <= b.x + b.w + tol && py >= b.y - tol && py <= b.y + b.h + tol
    }
  }
  return false
}

export function moveObject(o, dx, dy) {
  if (o.points) o.points = o.points.map((v, i) => v + (i % 2 ? dy : dx))
  if (o.x1 != null) {
    o.x1 += dx
    o.x2 += dx
    o.y1 += dy
    o.y2 += dy
  }
  if (o.x != null && o.type !== 'line' && o.type !== 'arrow') {
    o.x += dx
    o.y += dy
  }
}

/** 按新的包围盒缩放对象（from：原对象副本，b0：原包围盒，b1：新包围盒） */
export function resizeObject(o, from, b0, b1) {
  const sx = b0.w ? b1.w / b0.w : 1
  const sy = b0.h ? b1.h / b0.h : 1
  const mx = (v) => b1.x + (v - b0.x) * sx
  const my = (v) => b1.y + (v - b0.y) * sy
  if (from.points) o.points = from.points.map((v, i) => (i % 2 ? my(v) : mx(v)))
  if (from.x1 != null) {
    o.x1 = mx(from.x1)
    o.x2 = mx(from.x2)
    o.y1 = my(from.y1)
    o.y2 = my(from.y2)
  }
  if (from.type === 'rect' || from.type === 'ellipse') {
    o.x = b1.x
    o.y = b1.y
    o.w = b1.w
    o.h = b1.h
  } else if (from.type === 'text') {
    o.size = Math.max(4, from.size * Math.max(sx, sy))
    o.x = from.align === 'center' ? b1.x + b1.w / 2 : from.align === 'right' ? b1.x + b1.w : b1.x
    o.y = b1.y
  } else if (from.type === 'marker') {
    o.r = Math.max(4, from.r * Math.max(sx, sy))
    o.x = b1.x + b1.w / 2
    o.y = b1.y + b1.h / 2
  }
}
