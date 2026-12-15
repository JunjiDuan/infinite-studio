#!/usr/bin/env node
/**
 * 生成图片处理插件的第三方库：marketplace/plugins/image/vendor/
 *
 *   cd marketplace/tools/image && npm ci && node build.mjs
 *
 * 只用 npm 上的包和固定地址下载的模型（许可证见 vendor/LICENSES.md）。
 * 大模型（高质量抠图、4 倍超分）不打进插件包，插件第一次用到时再下载（见 js/ai.js 的 MODELS）。
 */
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, '..', '..', 'plugins', 'image', 'vendor')
const NM = path.join(HERE, 'node_modules')

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const common = { bundle: true, format: 'esm', minify: true, legalComments: 'none', target: 'chrome120', logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } }
for (const name of ['libs', 'svgo', 'zxing', 'magick', 'squash']) {
  await build({ ...common, entryPoints: [path.join(HERE, 'entries', name + '.js')], outfile: path.join(OUT, name + '.js'), platform: 'browser', external: ['fs', 'path', 'crypto', 'module', 'url', 'worker_threads'] })
}

function copy(from, to) {
  const dst = path.join(OUT, to)
  mkdirSync(path.dirname(dst), { recursive: true })
  copyFileSync(path.join(NM, from), dst)
}
copy('@imagemagick/magick-wasm/dist/x86/magick.wasm', 'magick.wasm')
copy('zxing-wasm/dist/full/zxing_full.wasm', 'zxing_full.wasm')
copy('@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm', 'mozjpeg_enc.wasm')
copy('@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm', 'squoosh_oxipng_bg.wasm')
// ONNX Runtime（WASM 后端，单线程）
copy('onnxruntime-web/dist/ort.wasm.min.mjs', 'ort/ort.wasm.min.mjs')
copy('onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.mjs')
copy('onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort/ort-wasm-simd-threaded.wasm')
// Tesseract（OCR）：页面脚本、worker、内核（有 SIMD 用 simd-lstm，没有用 lstm）、中英文识别数据
copy('tesseract.js/dist/tesseract.min.js', 'tesseract/tesseract.min.js')
copy('tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js')
for (const f of ['tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js']) copy('tesseract.js-core/' + f, 'tesseract/core/' + f)
copy('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'tesseract/lang/eng.traineddata.gz')
copy('@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz', 'tesseract/lang/chi_sim.traineddata.gz')

// 小模型直接打进插件包（下载地址固定，校验 sha256）
const MODELS = [
  { file: 'models/u2netp.onnx', url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx', sha256: null },
  { file: 'models/ultraface-320.onnx', url: 'https://github.com/onnx/models/raw/main/validated/vision/body_analysis/ultraface/models/version-RFB-320.onnx', sha256: null },
  { file: 'models/swin2sr-x2.onnx', url: 'https://huggingface.co/Xenova/swin2SR-lightweight-x2-64/resolve/main/onnx/model_uint8.onnx', sha256: null }
]
const cacheDir = path.join(HERE, '.cache')
mkdirSync(cacheDir, { recursive: true })
const lock = existsSync(path.join(HERE, 'models.lock.json')) ? JSON.parse(readFileSync(path.join(HERE, 'models.lock.json'), 'utf8')) : {}
for (const m of MODELS) {
  const cached = path.join(cacheDir, path.basename(m.file))
  if (!existsSync(cached)) {
    console.log('下载', m.url)
    const r = await fetch(m.url, { redirect: 'follow' })
    if (!r.ok) throw new Error(`${m.url}: HTTP ${r.status}`)
    writeFileSync(cached, Buffer.from(await r.arrayBuffer()))
  }
  const sum = createHash('sha256').update(readFileSync(cached)).digest('hex')
  if (lock[m.file] && lock[m.file] !== sum) throw new Error(`${m.file} 的 sha256 和 models.lock.json 不一致`)
  lock[m.file] = sum
  mkdirSync(path.dirname(path.join(OUT, m.file)), { recursive: true })
  copyFileSync(cached, path.join(OUT, m.file))
}
writeFileSync(path.join(HERE, 'models.lock.json'), JSON.stringify(lock, null, 2) + '\n')

copyFileSync(path.join(HERE, 'LICENSES.md'), path.join(OUT, 'LICENSES.md'))

console.log('✔ vendor/ 已生成')
