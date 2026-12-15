/**
 * 支持的格式：扩展名 → 读写方式
 *
 * read:  native（浏览器解码）/ magick（ImageMagick worker）/ psd / icns / ktx / svg / project
 * write: png / jpeg / webp / gif / magick / ico / cur / icns / ktx / svg / psd / project / null（只读）
 */
import { t } from './core.js'

const F = []
function def(id, exts, label, read, write, extra) {
  F.push(Object.assign({ id, exts, label, read, write }, extra || {}))
}

// 常用
def('png', ['png'], 'PNG', 'native', 'png', { mime: 'image/png', alpha: true, anim: true, lossless: true, group: 'web' })
def('apng', ['apng'], 'APNG', 'native', 'png', { mime: 'image/apng', alpha: true, anim: true, lossless: true, group: 'web' })
def('jpeg', ['jpg', 'jpeg', 'jfif', 'jpe', 'pjpeg', 'pjp'], 'JPEG', 'native', 'jpeg', { mime: 'image/jpeg', quality: 85, group: 'web' })
def('gif', ['gif'], 'GIF', 'native', 'gif', { mime: 'image/gif', alpha: true, anim: true, group: 'web' })
def('webp', ['webp'], 'WebP', 'native', 'webp', { mime: 'image/webp', alpha: true, anim: true, quality: 85, group: 'web' })
def('avif', ['avif'], 'AVIF', 'native', 'magick', { mime: 'image/avif', alpha: true, quality: 60, magick: 'AVIF', group: 'web' })
def('bmp', ['bmp', 'dib'], 'BMP', 'native', 'magick', { mime: 'image/bmp', alpha: true, magick: 'BMP', lossless: true, group: 'web' })
def('ico', ['ico'], 'ICO', 'ico', 'ico', { mime: 'image/x-icon', alpha: true, pages: true, group: 'icon' })
def('cur', ['cur'], 'CUR', 'ico', 'cur', { mime: 'image/x-icon', alpha: true, pages: true, group: 'icon' })
def('icns', ['icns'], 'ICNS (macOS)', 'icns', 'icns', { alpha: true, pages: true, group: 'icon' })
def('svg', ['svg'], 'SVG', 'svg', 'svg', { mime: 'image/svg+xml', alpha: true, group: 'vector' })
def('svgz', ['svgz'], 'SVGZ', 'svg', 'svg', { alpha: true, group: 'vector' })
// 新一代
def('heic', ['heic', 'heif', 'hif'], 'HEIC / HEIF', 'magick', null, { group: 'modern' })
def('jxl', ['jxl'], 'JPEG XL', 'magick', 'magick', { alpha: true, quality: 85, magick: 'JXL', group: 'modern' })
def('jp2', ['jp2', 'j2k', 'j2c', 'jpc', 'jpf', 'jpx', 'jpm'], 'JPEG 2000', 'magick', 'magick', { alpha: true, quality: 80, magick: 'JP2', group: 'modern' })
// 专业
def('tiff', ['tif', 'tiff'], 'TIFF', 'magick', 'magick', { alpha: true, pages: true, magick: 'TIFF', lossless: true, group: 'pro' })
def('psd', ['psd'], 'PSD', 'psd', 'psd', { alpha: true, layers: true, group: 'pro' })
def('psb', ['psb'], 'PSB', 'psd', null, { group: 'pro' })
def('tga', ['tga', 'icb', 'vda', 'vst'], 'TGA', 'magick', 'magick', { alpha: true, magick: 'TGA', lossless: true, group: 'pro' })
def('exr', ['exr'], 'OpenEXR', 'magick', 'magick', { alpha: true, magick: 'EXR', group: 'pro' })
def('hdr', ['hdr'], 'Radiance HDR', 'magick', 'magick', { magick: 'HDR', group: 'pro' })
def('dpx', ['dpx'], 'DPX', 'magick', 'magick', { magick: 'DPX', group: 'pro' })
def('cin', ['cin'], 'Cineon', 'magick', 'magick', { magick: 'CIN', group: 'pro' })
def('xcf', ['xcf'], 'GIMP XCF', 'magick', null, { group: 'pro' })
def('miff', ['miff'], 'MIFF', 'magick', 'magick', { alpha: true, magick: 'MIFF', group: 'pro' })
// 相机 RAW
const RAW = ['3fr', 'arw', 'cr2', 'cr3', 'crw', 'dcr', 'dng', 'erf', 'iiq', 'k25', 'kdc', 'mef', 'mos', 'mrw', 'nef', 'nrw', 'orf', 'pef', 'raf', 'raw', 'rw2', 'rwl', 'sr2', 'srf', 'srw', 'x3f']
def('raw', RAW, t('相机 RAW', 'Camera RAW'), 'magick', null, { group: 'raw' })
// 冷门 / 老格式
def('qoi', ['qoi'], 'QOI', 'magick', 'magick', { alpha: true, magick: 'QOI', lossless: true, group: 'legacy' })
def('pcx', ['pcx'], 'PCX', 'magick', 'magick', { magick: 'PCX', group: 'legacy' })
def('pnm', ['pnm'], 'PNM', 'magick', 'magick', { magick: 'PNM', group: 'legacy' })
def('pbm', ['pbm'], 'PBM', 'magick', 'magick', { magick: 'PBM', group: 'legacy' })
def('pgm', ['pgm'], 'PGM', 'magick', 'magick', { magick: 'PGM', group: 'legacy' })
def('ppm', ['ppm'], 'PPM', 'magick', 'magick', { magick: 'PPM', group: 'legacy' })
def('pam', ['pam'], 'PAM', 'magick', 'magick', { alpha: true, magick: 'PAM', group: 'legacy' })
def('pfm', ['pfm'], 'PFM', 'magick', 'magick', { magick: 'PFM', group: 'legacy' })
def('xbm', ['xbm'], 'XBM', 'magick', 'magick', { magick: 'XBM', group: 'legacy' })
def('xpm', ['xpm'], 'XPM', 'magick', 'magick', { alpha: true, magick: 'XPM', group: 'legacy' })
def('sgi', ['sgi', 'bw', 'rgba'], 'SGI', 'magick', 'magick', { alpha: true, magick: 'SGI', group: 'legacy' })
def('sun', ['ras', 'sun'], 'Sun Raster', 'magick', 'magick', { magick: 'SUN', group: 'legacy' })
def('wbmp', ['wbmp'], 'WBMP', 'magick', 'magick', { magick: 'WBMP', group: 'legacy' })
def('pict', ['pict', 'pct'], 'PICT', 'magick', 'magick', { magick: 'PICT', group: 'legacy' })
def('mng', ['mng'], 'MNG', 'magick', 'magick', { anim: true, magick: 'MNG', group: 'legacy' })
def('jng', ['jng'], 'JNG', 'magick', 'magick', { alpha: true, magick: 'JNG', group: 'legacy' })
def('viff', ['viff', 'xv'], 'VIFF', 'magick', 'magick', { magick: 'VIFF', group: 'legacy' })
def('ff', ['farbfeld'], 'farbfeld', 'magick', 'magick', { alpha: true, magick: 'FARBFELD', group: 'legacy' })
def('sixel', ['six', 'sixel'], 'Sixel', 'magick', 'magick', { magick: 'SIXEL', group: 'legacy' })
def('otb', ['otb'], 'OTB', 'magick', 'magick', { magick: 'OTB', group: 'legacy' })
def('mtv', ['mtv'], 'MTV', 'magick', 'magick', { magick: 'MTV', group: 'legacy' })
def('cals', ['cals'], 'CALS', 'magick', 'magick', { magick: 'CALS', group: 'legacy' })
def('pcd', ['pcd'], 'Photo CD', 'magick', null, { group: 'legacy' })
def('rla', ['rla'], 'RLA', 'magick', null, { group: 'legacy' })
def('sct', ['sct'], 'Scitex', 'magick', null, { group: 'legacy' })
def('wpg', ['wpg'], 'WordPerfect', 'magick', null, { group: 'legacy' })
def('ase', ['ase', 'aseprite'], 'Aseprite', 'magick', null, { group: 'legacy' })
def('vips', ['vips'], 'VIPS', 'magick', 'magick', { magick: 'VIPS', group: 'legacy' })
// 游戏 / 图形
def('dds', ['dds'], 'DDS', 'magick', 'magick', { alpha: true, magick: 'DDS', group: 'game' })
def('ktx', ['ktx'], 'KTX', 'ktx', 'ktx', { alpha: true, group: 'game' })
def('ktx2', ['ktx2'], 'KTX2', 'ktx', null, { group: 'game' })
// 科学 / 医学
def('fits', ['fits', 'fts', 'fit'], 'FITS', 'magick', 'magick', { magick: 'FITS', group: 'sci' })
def('dcm', ['dcm', 'dicom'], 'DICOM', 'magick', null, { group: 'sci' })
// 工程文件
def('isimg', ['isimg'], t('图片工程', 'Image project'), 'project', 'project', { alpha: true, layers: true, pages: true, group: 'project' })

export const FORMATS = F
const BY_EXT = new Map()
for (const f of F) for (const e of f.exts) BY_EXT.set(e, f)

export function formatOf(ext) {
  return BY_EXT.get(String(ext || '').toLowerCase().replace(/^\./, '')) || null
}
export function formatById(id) {
  return F.find((f) => f.id === id) || null
}
export const ALL_EXTS = F.flatMap((f) => f.exts)
export const WRITABLE = F.filter((f) => f.write)

/** 用文件头识别格式（扩展名不可信时） */
export function sniff(u8) {
  const s = (o, str) => str.split('').every((c, i) => u8[o + i] === c.charCodeAt(0))
  if (u8[0] === 0x89 && s(1, 'PNG')) return 'png'
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'jpeg'
  if (s(0, 'GIF8')) return 'gif'
  if (s(0, 'RIFF') && s(8, 'WEBP')) return 'webp'
  if (s(0, 'BM')) return 'bmp'
  if (s(4, 'ftyp')) {
    const brand = String.fromCharCode(u8[8], u8[9], u8[10], u8[11])
    if (/avif|avis/.test(brand)) return 'avif'
    if (/heic|heix|hevc|hevx|mif1|msf1|heim|heis/.test(brand)) return 'heic'
    if (/crx /.test(brand)) return 'raw'
    if (/jp2 |jpx |jpm /.test(brand)) return 'jp2'
  }
  if (u8[0] === 0xff && u8[1] === 0x0a) return 'jxl'
  if (s(4, 'JXL ')) return 'jxl'
  if (s(4, 'jP  ')) return 'jp2'
  if (u8[0] === 0xff && u8[1] === 0x4f && u8[2] === 0xff && u8[3] === 0x51) return 'jp2'
  if (s(0, '8BPS')) return u8[5] === 2 ? 'psb' : 'psd'
  if (s(0, 'icns')) return 'icns'
  if (s(0, 'qoif')) return 'qoi'
  if (s(0, 'DDS ')) return 'dds'
  if (u8[0] === 0xab && s(1, 'KTX 11')) return 'ktx'
  if (u8[0] === 0xab && s(1, 'KTX 20')) return 'ktx2'
  if (s(0, 'SIMPLE  =')) return 'fits'
  if (s(128, 'DICM')) return 'dcm'
  if (s(0, 'gimp xcf')) return 'xcf'
  if (s(0, '#?RADIANCE') || s(0, '#?RGBE')) return 'hdr'
  if (u8[0] === 0x76 && u8[1] === 0x2f && u8[2] === 0x31 && u8[3] === 0x01) return 'exr'
  if ((s(0, 'II*\0') || s(0, 'MM\0*')) && !s(8, 'CR')) return 'tiff'
  if (s(0, 'II*\0') && s(8, 'CR')) return 'raw'
  if (u8[0] === 0 && u8[1] === 0 && (u8[2] === 1 || u8[2] === 2) && u8[3] === 0 && u8.length > 22) {
    // ICO / CUR：第一项的数据偏移 = 6 + 16 × 图标数（TGA 的文件头也可能以 00 00 02 00 开头）
    const n = u8[4] | (u8[5] << 8)
    const off = (u8[18] | (u8[19] << 8) | (u8[20] << 16) | (u8[21] << 24)) >>> 0
    if (n > 0 && n < 256 && u8[9] === 0 && off === 6 + 16 * n) return u8[2] === 2 ? 'cur' : 'ico'
  }
  if (s(0, 'farbfeld')) return 'ff'
  if (s(0, 'PK\x03\x04')) return 'isimg'
  if (u8[0] === 0x1f && u8[1] === 0x8b) return 'svgz'
  if (u8[0] === 0x0a && u8[2] === 0x01) return 'pcx'
  if (u8[0] === 0x50 && u8[1] >= 0x31 && u8[1] <= 0x37) return 'pnm'
  const head = new TextDecoder().decode(u8.subarray(0, Math.min(u8.length, 512))).trimStart()
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head) || /<svg[\s>]/i.test(head)) return 'svg'
  if (/^\/\* XPM \*\//.test(head)) return 'xpm'
  if (/^#define\s/.test(head)) return 'xbm'
  return null
}

/** 输出格式选项：用在导出对话框和批量处理里 */
export function outputChoices() {
  return WRITABLE.filter((f) => f.id !== 'apng' && f.id !== 'svgz').map((f) => [f.id, f.label + ' (.' + f.exts[0] + ')'])
}

export function extensionFilter() {
  return ALL_EXTS
}
