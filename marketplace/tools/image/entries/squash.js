// MozJPEG 编码、OxiPNG 无损压缩（单线程版本，不用 SharedArrayBuffer）
import mozjpegFactory from '@jsquash/jpeg/codec/enc/mozjpeg_enc.js'
import { defaultOptions as jpegDefaults } from '@jsquash/jpeg/meta.js'
import oxiInit, { optimise_raw, optimise } from '@jsquash/oxipng/codec/pkg/squoosh_oxipng.js'

let moz = null
export async function initMozjpeg(wasmBytes) {
  if (!moz) {
    const mod = await WebAssembly.compile(wasmBytes)
    moz = mozjpegFactory({ noInitialRun: true, instantiateWasm: (imports, cb) => { WebAssembly.instantiate(mod, imports).then((inst) => cb(inst, mod)); return {} } })
  }
  return moz
}
export async function mozjpegEncode(imageData, options) {
  const m = await moz
  const r = m.encode(imageData.data, imageData.width, imageData.height, { ...jpegDefaults, ...options })
  return r.buffer
}
let oxiReady = null
export function initOxipng(wasmBytes) {
  if (!oxiReady) oxiReady = oxiInit(wasmBytes)
  return oxiReady
}
export async function oxipngOptimise(pngBytes, level = 2, interlace = false) {
  await oxiReady
  return optimise(new Uint8Array(pngBytes), level, interlace, true).buffer
}
export async function oxipngRaw(imageData, level = 2) {
  await oxiReady
  return optimise_raw(imageData.data, imageData.width, imageData.height, level, false, true).buffer
}
