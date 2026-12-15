/**
 * 内容感知填充（去除杂物）：多尺度 PatchMatch
 *
 * inpaint(img: ImageData, mask: Uint8Array（1 = 要填的像素）, opts) → ImageData（原地修改）
 * 思路：在图像金字塔从粗到细，对每个洞里的像素找“最像”的已知区域的小块，用这些小块投票合成颜色。
 */

const P = 3 // 块半径（7×7）

function downsample(img, mask) {
  const w = img.w
  const h = img.h
  const nw = Math.max(1, w >> 1)
  const nh = Math.max(1, h >> 1)
  const out = new Float32Array(nw * nh * 3)
  const m = new Uint8Array(nw * nh)
  for (let y = 0; y < nh; y++)
    for (let x = 0; x < nw; x++) {
      let r = 0
      let g = 0
      let b = 0
      let c = 0
      let holes = 0
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const sx = Math.min(w - 1, x * 2 + dx)
          const sy = Math.min(h - 1, y * 2 + dy)
          const i = sy * w + sx
          if (mask[i]) {
            holes++
            continue
          }
          r += img.d[i * 3]
          g += img.d[i * 3 + 1]
          b += img.d[i * 3 + 2]
          c++
        }
      const j = y * nw + x
      if (c) {
        out[j * 3] = r / c
        out[j * 3 + 1] = g / c
        out[j * 3 + 2] = b / c
      }
      m[j] = holes > 0 ? 1 : 0
    }
  return { img: { w: nw, h: nh, d: out }, mask: m }
}

/** 洞里的像素先用周围的颜色扩散填上（作为最粗一层的初值） */
function diffuseFill(img, mask) {
  const { w, h, d } = img
  const known = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) known[i] = mask[i] ? 0 : 1
  let remaining = mask.reduce((a, b) => a + b, 0)
  let guard = 0
  while (remaining > 0 && guard++ < w + h) {
    const next = []
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (known[i]) continue
        let r = 0
        let g = 0
        let b = 0
        let c = 0
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
          [1, 1],
          [-1, -1],
          [1, -1],
          [-1, 1]
        ]) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const j = ny * w + nx
          if (!known[j]) continue
          r += d[j * 3]
          g += d[j * 3 + 1]
          b += d[j * 3 + 2]
          c++
        }
        if (c) next.push(i, r / c, g / c, b / c)
      }
    if (!next.length) break
    for (let k = 0; k < next.length; k += 4) {
      const i = next[k]
      d[i * 3] = next[k + 1]
      d[i * 3 + 1] = next[k + 2]
      d[i * 3 + 2] = next[k + 3]
      known[i] = 1
      remaining--
    }
  }
}

function rand(n) {
  return (Math.random() * n) | 0
}

/** 一层的 PatchMatch + 投票 */
function solveLevel(img, mask, nnf, iters, onProgress) {
  const { w, h, d } = img
  // 有效的源块：整个块都不在洞里（边缘内缩 P）
  const valid = new Uint8Array(w * h)
  // 洞膨胀 P 后的补集
  const dil = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue
      for (let dy = -P; dy <= P; dy++)
        for (let dx = -P; dx <= P; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) dil[ny * w + nx] = 1
        }
    }
  const validList = []
  for (let y = P; y < h - P; y++) for (let x = P; x < w - P; x++) if (!dil[y * w + x]) (valid[y * w + x] = 1), validList.push(y * w + x)
  if (!validList.length) for (let i = 0; i < w * h; i++) if (!mask[i]) (valid[i] = 1), validList.push(i)
  if (!validList.length) return
  // 目标：洞膨胀区域里的像素（块中心）
  const targets = []
  for (let i = 0; i < w * h; i++) if (dil[i]) targets.push(i)

  const dist = (tx, ty, sx, sy, best) => {
    let s = 0
    for (let dy = -P; dy <= P; dy++) {
      const ty2 = ty + dy
      const sy2 = sy + dy
      if (ty2 < 0 || ty2 >= h || sy2 < 0 || sy2 >= h) {
        s += 3 * 65025 * (2 * P + 1)
        continue
      }
      for (let dx = -P; dx <= P; dx++) {
        const tx2 = tx + dx
        const sx2 = sx + dx
        if (tx2 < 0 || tx2 >= w || sx2 < 0 || sx2 >= w) {
          s += 3 * 65025
          continue
        }
        const a = (ty2 * w + tx2) * 3
        const b = (sy2 * w + sx2) * 3
        const dr = d[a] - d[b]
        const dg = d[a + 1] - d[b + 1]
        const db = d[a + 2] - d[b + 2]
        s += dr * dr + dg * dg + db * db
      }
      if (s > best) return s
    }
    return s
  }
  // 初始化 / 修正 NNF：不合法的随机给一个
  const nnD = new Float32Array(w * h).fill(Infinity)
  for (const i of targets) {
    let s = nnf[i]
    if (s < 0 || !valid[s]) s = validList[rand(validList.length)]
    nnf[i] = s
    nnD[i] = dist(i % w, (i / w) | 0, s % w, (s / w) | 0, Infinity)
  }
  for (let it = 0; it < iters; it++) {
    const forward = it % 2 === 0
    const order = forward ? targets : targets.slice().reverse()
    const step = forward ? 1 : -1
    for (const i of order) {
      const x = i % w
      const y = (i / w) | 0
      let best = nnD[i]
      let bs = nnf[i]
      // 传播：邻居的匹配平移一格
      for (const [nx, ny] of [
        [x - step, y],
        [x, y - step]
      ]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const ns = nnf[ny * w + nx]
        if (ns < 0) continue
        const cx = (ns % w) + (x - nx)
        const cy = ((ns / w) | 0) + (y - ny)
        if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue
        const c = cy * w + cx
        if (!valid[c]) continue
        const dd = dist(x, y, cx, cy, best)
        if (dd < best) {
          best = dd
          bs = c
        }
      }
      // 随机搜索：半径逐步减半
      let rad = Math.max(w, h)
      const bx = bs % w
      const by = (bs / w) | 0
      while (rad >= 1) {
        const cx = bx + rand(rad * 2 + 1) - rad
        const cy = by + rand(rad * 2 + 1) - rad
        if (cx >= 0 && cy >= 0 && cx < w && cy < h) {
          const c = cy * w + cx
          if (valid[c]) {
            const dd = dist(x, y, cx, cy, best)
            if (dd < best) {
              best = dd
              bs = c
            }
          }
        }
        rad >>= 1
      }
      nnf[i] = bs
      nnD[i] = best
    }
    // 投票：洞里每个像素取所有覆盖它的块对应位置颜色的加权平均
    const acc = new Float32Array(w * h * 4)
    for (const i of targets) {
      const x = i % w
      const y = (i / w) | 0
      const s = nnf[i]
      const sx = s % w
      const sy = (s / w) | 0
      const wt = Math.exp(-nnD[i] / (2 * 3 * 65025 * 0.02 * (2 * P + 1) * (2 * P + 1)))
      for (let dy = -P; dy <= P; dy++)
        for (let dx = -P; dx <= P; dx++) {
          const tx = x + dx
          const ty = y + dy
          const ux = sx + dx
          const uy = sy + dy
          if (tx < 0 || ty < 0 || tx >= w || ty >= h || ux < 0 || uy < 0 || ux >= w || uy >= h) continue
          const t = ty * w + tx
          if (!mask[t]) continue
          const u = (uy * w + ux) * 3
          acc[t * 4] += d[u] * wt
          acc[t * 4 + 1] += d[u + 1] * wt
          acc[t * 4 + 2] += d[u + 2] * wt
          acc[t * 4 + 3] += wt
        }
    }
    for (let t = 0; t < w * h; t++) {
      if (!mask[t] || acc[t * 4 + 3] <= 0) continue
      d[t * 3] = acc[t * 4] / acc[t * 4 + 3]
      d[t * 3 + 1] = acc[t * 4 + 1] / acc[t * 4 + 3]
      d[t * 3 + 2] = acc[t * 4 + 2] / acc[t * 4 + 3]
    }
    if (onProgress) onProgress(it / iters)
  }
}

export function inpaint(imageData, maskIn, opts = {}) {
  const w = imageData.width
  const h = imageData.height
  const src = imageData.data
  // 只处理洞周围的一块区域（加一圈上下文），大图也快
  let x0 = w
  let y0 = h
  let x1 = 0
  let y1 = 0
  let any = false
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (maskIn[y * w + x]) {
        any = true
        if (x < x0) x0 = x
        if (y < y0) y0 = y
        if (x > x1) x1 = x
        if (y > y1) y1 = y
      }
  if (!any) return imageData
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  const margin = Math.max(48, Math.round(Math.max(bw, bh) * (opts.context || 1.6)))
  const rx0 = Math.max(0, x0 - margin)
  const ry0 = Math.max(0, y0 - margin)
  const rx1 = Math.min(w - 1, x1 + margin)
  const ry1 = Math.min(h - 1, y1 + margin)
  const rw = rx1 - rx0 + 1
  const rh = ry1 - ry0 + 1
  // 区域太大时先缩小求解，再把结果放大回来（细节用原图补）
  const maxSide = opts.maxSide || 640
  const scale = Math.min(1, maxSide / Math.max(rw, rh))
  const sw = Math.max(8, Math.round(rw * scale))
  const sh = Math.max(8, Math.round(rh * scale))
  const base = { w: sw, h: sh, d: new Float32Array(sw * sh * 3) }
  const bmask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      // 区域采样
      const fx0 = rx0 + Math.floor(x / scale)
      const fy0 = ry0 + Math.floor(y / scale)
      const fx1 = Math.min(rx1, rx0 + Math.floor((x + 1) / scale) - 1)
      const fy1 = Math.min(ry1, ry0 + Math.floor((y + 1) / scale) - 1)
      let r = 0
      let g = 0
      let b = 0
      let c = 0
      let hole = 0
      for (let yy = fy0; yy <= Math.max(fy0, fy1); yy++)
        for (let xx = fx0; xx <= Math.max(fx0, fx1); xx++) {
          const i = yy * w + xx
          if (maskIn[i]) hole = 1
          else {
            r += src[i * 4]
            g += src[i * 4 + 1]
            b += src[i * 4 + 2]
            c++
          }
        }
      const j = y * sw + x
      bmask[j] = hole
      if (c) {
        base.d[j * 3] = r / c
        base.d[j * 3 + 1] = g / c
        base.d[j * 3 + 2] = b / c
      }
    }
  // 金字塔
  const pyr = [{ img: base, mask: bmask }]
  while (Math.min(pyr[pyr.length - 1].img.w, pyr[pyr.length - 1].img.h) > 24 && pyr.length < 7) pyr.push(downsample(pyr[pyr.length - 1].img, pyr[pyr.length - 1].mask))
  const top = pyr[pyr.length - 1]
  diffuseFill(top.img, top.mask)
  let nnf = null
  const total = pyr.length
  for (let L = pyr.length - 1; L >= 0; L--) {
    const { img, mask } = pyr[L]
    if (L < pyr.length - 1) {
      // 用上一层（粗）的结果放大，作为这一层洞里的初值；NNF 也放大
      const up = pyr[L + 1].img
      const upNnf = nnf
      nnf = new Int32Array(img.w * img.h).fill(-1)
      for (let y = 0; y < img.h; y++)
        for (let x = 0; x < img.w; x++) {
          const i = y * img.w + x
          const ux = Math.min(up.w - 1, x >> 1)
          const uy = Math.min(up.h - 1, y >> 1)
          const u = uy * up.w + ux
          if (mask[i]) {
            img.d[i * 3] = up.d[u * 3]
            img.d[i * 3 + 1] = up.d[u * 3 + 1]
            img.d[i * 3 + 2] = up.d[u * 3 + 2]
          }
          const s = upNnf[u]
          if (s >= 0) {
            const sx = Math.min(img.w - 1, (s % up.w) * 2 + (x & 1))
            const sy = Math.min(img.h - 1, ((s / up.w) | 0) * 2 + (y & 1))
            nnf[i] = sy * img.w + sx
          }
        }
    } else nnf = new Int32Array(img.w * img.h).fill(-1)
    const iters = L === 0 ? 6 : 5
    solveLevel(img, mask, nnf, iters, opts.onProgress ? (p) => opts.onProgress((total - 1 - L + p) / total) : null)
  }
  // 写回原图（缩小求解时用双线性放大）
  const out = pyr[0].img
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x
      if (!maskIn[i]) continue
      const fx = Math.min(sw - 1.001, Math.max(0, (x - rx0) * scale - 0.5 * (scale < 1 ? 1 : 0)))
      const fy = Math.min(sh - 1.001, Math.max(0, (y - ry0) * scale - 0.5 * (scale < 1 ? 1 : 0)))
      const ix = Math.floor(fx)
      const iy = Math.floor(fy)
      const ax = fx - ix
      const ay = fy - iy
      for (let c = 0; c < 3; c++) {
        const v00 = out.d[(iy * sw + ix) * 3 + c]
        const v10 = out.d[(iy * sw + Math.min(sw - 1, ix + 1)) * 3 + c]
        const v01 = out.d[(Math.min(sh - 1, iy + 1) * sw + ix) * 3 + c]
        const v11 = out.d[(Math.min(sh - 1, iy + 1) * sw + Math.min(sw - 1, ix + 1)) * 3 + c]
        src[i * 4 + c] = v00 * (1 - ax) * (1 - ay) + v10 * ax * (1 - ay) + v01 * (1 - ax) * ay + v11 * ax * ay
      }
      src[i * 4 + 3] = 255
    }
  // 缩小求解时加一点噪点，和周围的颗粒感一致
  if (scale < 0.9) {
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x
        if (!maskIn[i]) continue
        const n = (Math.random() - 0.5) * 6
        src[i * 4] += n
        src[i * 4 + 1] += n
        src[i * 4 + 2] += n
      }
  }
  return imageData
}
