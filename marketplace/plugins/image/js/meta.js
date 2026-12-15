/**
 * 元数据：读取 EXIF / IPTC / XMP / GPS / ICC（exifr），JPEG 写回 EXIF（piexifjs），清除隐私信息
 */
import { t } from './core.js'
import { libs } from './codec.js'

/** 读取所有能读到的元数据 → { groups: { name: { key: value } }, gps, raw, orientation } */
export async function readMeta(bytes) {
  const { exifr } = await libs()
  let all = null
  try {
    all = await exifr.parse(bytes, { tiff: true, ifd0: true, exif: true, gps: true, interop: false, ifd1: false, iptc: true, xmp: true, icc: true, jfif: true, ihdr: true, makerNote: false, userComment: true, translateValues: true, reviveValues: true, mergeOutput: false, sanitize: true })
  } catch (e) {
    all = null
  }
  const groups = {}
  if (all) {
    for (const g of Object.keys(all)) {
      const v = all[g]
      if (!v || typeof v !== 'object') continue
      const rows = {}
      for (const k of Object.keys(v)) {
        let val = v[k]
        if (val == null) continue
        if (val instanceof Date) val = val.toLocaleString()
        else if (val instanceof Uint8Array || ArrayBuffer.isView(val)) val = `[${val.length} bytes]`
        else if (Array.isArray(val)) val = val.length > 12 ? `[${val.length} values]` : val.join(', ')
        else if (typeof val === 'object') val = JSON.stringify(val).slice(0, 200)
        rows[k] = String(val)
      }
      if (Object.keys(rows).length) groups[g] = rows
    }
  }
  let gps = null
  try {
    const g = await exifr.gps(bytes)
    if (g && isFinite(g.latitude) && isFinite(g.longitude)) gps = { lat: g.latitude, lon: g.longitude }
  } catch (e) {}
  return { groups, gps, hasExif: !!(all && (all.ifd0 || all.exif)), hasGps: !!gps }
}

/** 常用字段（信息面板顶部的摘要） */
export function summary(meta) {
  const g = meta.groups || {}
  const pick = (...keys) => {
    for (const grp of Object.values(g)) for (const k of keys) if (grp[k]) return grp[k]
    return null
  }
  const rows = []
  const add = (label, v) => v && rows.push([label, v])
  add(t('相机', 'Camera'), [pick('Make'), pick('Model')].filter(Boolean).join(' '))
  add(t('镜头', 'Lens'), pick('LensModel', 'Lens'))
  add(t('拍摄时间', 'Taken'), pick('DateTimeOriginal', 'CreateDate', 'DateTime'))
  const f = pick('FNumber')
  const exp = pick('ExposureTime')
  const iso = pick('ISO', 'ISOSpeedRatings')
  const fl = pick('FocalLength')
  const parts = []
  if (fl) parts.push(fl + 'mm')
  if (f) parts.push('f/' + f)
  if (exp) parts.push(Number(exp) < 1 ? '1/' + Math.round(1 / Number(exp)) + 's' : exp + 's')
  if (iso) parts.push('ISO ' + iso)
  add(t('参数', 'Exposure'), parts.join('  '))
  add(t('作者', 'Artist'), pick('Artist', 'creator', 'By-line'))
  add(t('版权', 'Copyright'), pick('Copyright', 'rights', 'CopyrightNotice'))
  add(t('软件', 'Software'), pick('Software', 'CreatorTool'))
  add(t('描述', 'Description'), pick('ImageDescription', 'description', 'Caption'))
  return rows
}

/* ---------------- JPEG EXIF ---------------- */

function toBinary(u8) {
  let s = ''
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
  return s
}
function fromBinary(s) {
  const u8 = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 255
  return u8
}

/** 从原文件里取出 EXIF（piexif 对象）；不是 JPEG 时用 magick 给的原始 EXIF */
export async function loadExif(origBytes, rawExif) {
  const { piexif } = await libs()
  try {
    const u8 = new Uint8Array(origBytes)
    if (u8[0] === 0xff && u8[1] === 0xd8) return piexif.load(toBinary(u8))
    if (rawExif) {
      let r = new Uint8Array(rawExif)
      const head = String.fromCharCode(r[0], r[1], r[2], r[3])
      if (head !== 'Exif') {
        const n = new Uint8Array(r.length + 6)
        n.set([0x45, 0x78, 0x69, 0x66, 0, 0])
        n.set(r, 6)
        r = n
      }
      return piexif.load(toBinary(r))
    }
  } catch (e) {}
  return null
}

/**
 * 把 EXIF 写进新编码的 JPEG。
 * mode: keep（保留，方向归 1、尺寸更新）| privacy（去掉 GPS、相机序列号等）| strip（不写）
 * edits: { Artist, Copyright, ImageDescription }
 */
export async function writeJpegExif(jpeg, exif, mode, size, edits) {
  if (mode === 'strip' || (!exif && !edits)) return jpeg
  const { piexif } = await libs()
  const ex = exif ? JSON.parse(JSON.stringify(exif)) : { '0th': {}, Exif: {}, GPS: {}, '1st': {}, thumbnail: null }
  ex['0th'] = ex['0th'] || {}
  ex.Exif = ex.Exif || {}
  ex['0th'][piexif.ImageIFD.Orientation] = 1
  ex['0th'][piexif.ImageIFD.Software] = 'Infinite Studio'
  if (size) {
    ex.Exif[piexif.ExifIFD.PixelXDimension] = size.w
    ex.Exif[piexif.ExifIFD.PixelYDimension] = size.h
  }
  // 缩略图和新画面对不上，去掉
  ex.thumbnail = null
  ex['1st'] = {}
  if (mode === 'privacy') stripPrivate(ex, piexif)
  if (edits) {
    const enc = (s) => unescape(encodeURIComponent(s))
    if (edits.Artist != null) ex['0th'][piexif.ImageIFD.Artist] = enc(edits.Artist)
    if (edits.Copyright != null) ex['0th'][piexif.ImageIFD.Copyright] = enc(edits.Copyright)
    if (edits.ImageDescription != null) ex['0th'][piexif.ImageIFD.ImageDescription] = enc(edits.ImageDescription)
    if (edits.DateTimeOriginal != null) ex.Exif[piexif.ExifIFD.DateTimeOriginal] = edits.DateTimeOriginal
  }
  // 删掉 piexif 不会写的类型（避免报错）
  for (const ifd of ['0th', 'Exif', 'GPS', 'Interop']) {
    if (!ex[ifd]) continue
    for (const k of Object.keys(ex[ifd])) {
      const v = ex[ifd][k]
      if (v === undefined || v === null || (typeof v === 'number' && !isFinite(v))) delete ex[ifd][k]
    }
  }
  try {
    const bin = piexif.dump(ex)
    return fromBinary(piexif.insert(bin, toBinary(new Uint8Array(jpeg)))).buffer
  } catch (e) {
    console.warn('EXIF write failed', e)
    return jpeg
  }
}
function stripPrivate(ex, piexif) {
  ex.GPS = {}
  const drop0 = [piexif.ImageIFD.Make, piexif.ImageIFD.Model, piexif.ImageIFD.HostComputer, piexif.ImageIFD.Artist]
  for (const k of drop0) if (k != null) delete ex['0th'][k]
  const dropE = [piexif.ExifIFD.BodySerialNumber, piexif.ExifIFD.LensSerialNumber, piexif.ExifIFD.CameraOwnerName, piexif.ExifIFD.LensMake, piexif.ExifIFD.LensModel, piexif.ExifIFD.MakerNote, piexif.ExifIFD.UserComment, piexif.ExifIFD.ImageUniqueID]
  for (const k of dropE) if (k != null) delete ex.Exif[k]
  delete ex['0th'][piexif.ImageIFD.GPSTag]
}

/** 直接清除 JPEG 文件里的元数据（不重新编码，画质不变） */
export function stripJpegSegments(jpeg, keepIcc = true) {
  const u8 = new Uint8Array(jpeg)
  if (u8[0] !== 0xff || u8[1] !== 0xd8) return jpeg
  const out = [u8.subarray(0, 2)]
  let i = 2
  while (i + 4 <= u8.length) {
    if (u8[i] !== 0xff) break
    const marker = u8[i + 1]
    if (marker === 0xda) {
      out.push(u8.subarray(i))
      break
    }
    const len = (u8[i + 2] << 8) | u8[i + 3]
    const seg = u8.subarray(i, i + 2 + len)
    const isApp = marker >= 0xe1 && marker <= 0xef
    const isIcc = marker === 0xe2 && String.fromCharCode(...u8.subarray(i + 4, i + 15)) === 'ICC_PROFILE'
    const isAdobe = marker === 0xee
    const isCom = marker === 0xfe
    if ((isApp && !(keepIcc && isIcc) && !isAdobe) || isCom) {
      /* 去掉 */
    } else out.push(seg)
    i += 2 + len
  }
  const n = out.reduce((s, p) => s + p.length, 0)
  const res = new Uint8Array(n)
  let o = 0
  for (const p of out) {
    res.set(p, o)
    o += p.length
  }
  return res.buffer
}

/** PNG：去掉文本块和 eXIf（不重新编码） */
export function stripPngChunks(png) {
  const u8 = new Uint8Array(png)
  if (u8[0] !== 0x89 || u8[1] !== 0x50) return png
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const out = [u8.subarray(0, 8)]
  let i = 8
  while (i + 12 <= u8.length) {
    const len = dv.getUint32(i)
    const type = String.fromCharCode(u8[i + 4], u8[i + 5], u8[i + 6], u8[i + 7])
    const chunk = u8.subarray(i, i + 12 + len)
    if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(type)) out.push(chunk)
    i += 12 + len
    if (type === 'IEND') break
  }
  const n = out.reduce((s, p) => s + p.length, 0)
  const res = new Uint8Array(n)
  let o = 0
  for (const p of out) {
    res.set(p, o)
    o += p.length
  }
  return res.buffer
}
