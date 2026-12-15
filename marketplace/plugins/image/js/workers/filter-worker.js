/**
 * 滤镜 worker：大图调色、模糊、降噪、修复不卡界面
 * 消息：{ id, op, img: { data: ArrayBuffer, width, height }, ... } → { id, value: { data, width, height } }
 */
import * as F from '../filters.js'
import { inpaint } from '../inpaint.js'

self.onmessage = (e) => {
  const m = e.data
  try {
    const img = m.img ? new ImageData(new Uint8ClampedArray(m.img.data), m.img.width, m.img.height) : null
    let extra = null
    switch (m.op) {
      case 'adjust':
        if (m.params && m.params.lut) m.params.lut.data = new Float32Array(m.params.lut.data)
        F.applyAdjust(img, m.params)
        break
      case 'blur':
        F.gaussianBlur(img, m.sigma)
        break
      case 'motion':
        F.motionBlur(img, m.angle, m.dist)
        break
      case 'radial':
        F.radialBlur(img, m.cx, m.cy, m.amount)
        break
      case 'unsharp':
        F.unsharp(img, m.amount, m.radius, m.threshold)
        break
      case 'denoise':
        F.denoise(img, m.strength)
        break
      case 'median':
        F.median3(img)
        break
      case 'convolve':
        F.convolve(img, m.kernel, m.divisor, m.offset)
        break
      case 'pixelate':
        F.pixelate(img, m.size, m.rect)
        break
      case 'skew':
        extra = F.estimateSkew(img)
        break
      case 'auto':
        extra = F.autoParams(img)
        break
      case 'lanczos': {
        const o = F.resampleLanczos(img, m.w, m.h)
        self.postMessage({ id: m.id, value: { data: o.data.buffer, width: o.width, height: o.height } }, [o.data.buffer])
        return
      }
      case 'inpaint':
        inpaint(img, new Uint8Array(m.mask), { onProgress: (p) => self.postMessage({ id: m.id, progress: p }) })
        break
      default:
        throw new Error('unknown op ' + m.op)
    }
    if (extra !== null) self.postMessage({ id: m.id, value: extra })
    else self.postMessage({ id: m.id, value: { data: img.data.buffer, width: img.width, height: img.height } }, [img.data.buffer])
  } catch (err) {
    self.postMessage({ id: m.id, error: String((err && err.message) || err) })
  }
}
