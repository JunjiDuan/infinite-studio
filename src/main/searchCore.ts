/** 搜索 / 替换的实现。在工作线程里运行（见 search.worker.ts），不能依赖 electron */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { SearchFile, SearchMatch, SearchOptions, SearchResult } from '../shared/types'
import { ignoreFilter } from './ignore'
import { decodeText, encodeText, type DecodedText } from './textCodec'

const MAX_MATCHES = 5000
const MAX_FILE_BYTES = 1024 * 1024

/** 算作“单词”的字符：\w 之外还有带音标的字母、假名、汉字、谚文等（\b 只认 ASCII，中文永远没有边界） */
const W = '[\\w\\u00c0-\\u024f\\u0370-\\u1fff\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff]'
/** 单词边界：两侧不同时是单词字符。匹配的内容本身以符号开头 / 结尾时（$foo）那一侧不作要求 */
const EDGE = `(?:(?<!${W})|(?!${W}))`

export function buildRegex(query: string, o: SearchOptions): RegExp {
  const src = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(o.wholeWord ? `${EDGE}(?:${src})${EDGE}` : src, o.caseSensitive ? 'g' : 'gi')
}

async function* walk(root: string): AsyncGenerator<string> {
  const queue = [root]
  while (queue.length) {
    const dir = queue.shift()!
    let items
    try {
      items = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const ignored = ignoreFilter(items.map((d) => d.name))
    for (const d of items) {
      if (ignored(d.name)) continue
      const p = path.join(dir, d.name)
      if (d.isDirectory()) queue.push(p)
      else if (d.isFile()) yield p
    }
  }
}

async function readDecoded(file: string): Promise<DecodedText | 'too-large' | null> {
  try {
    const stat = await fs.stat(file)
    if (stat.size > MAX_FILE_BYTES) {
      // 图片、压缩包等二进制文件本来就不搜，不算“跳过”
      const h = await fs.open(file, 'r')
      try {
        const { buffer, bytesRead } = await h.read(Buffer.alloc(8000), 0, 8000, 0)
        return buffer.subarray(0, bytesRead).includes(0) ? null : 'too-large'
      } finally {
        await h.close()
      }
    }
    const buf = await fs.readFile(file)
    if (buf.subarray(0, 8000).includes(0)) return null
    return decodeText(buf)
  } catch {
    return null
  }
}

/** 展开替换文本里的 $1、$<name>、$& 等（和 String.prototype.replace 的规则一致） */
function expand(rep: string, line: string, m: RegExpMatchArray): string {
  return rep.replace(/\$(?:([$&`'])|(\d{1,2})|<([^>]*)>)/g, (all, sym?: string, num?: string, name?: string) => {
    if (sym === '$') return '$'
    if (sym === '&') return m[0]
    if (sym === '`') return line.slice(0, m.index)
    if (sym === "'") return line.slice(m.index! + m[0].length)
    if (num !== undefined) {
      const n = Number(num)
      if (n >= 1 && n < m.length) return m[n] ?? ''
      // $12 但只有 1 个分组：当作 $1 后面跟着 2
      const d = Number(num[0])
      if (num.length === 2 && d >= 1 && d < m.length) return (m[d] ?? '') + num[1]
      return all
    }
    return m.groups ? (m.groups[name!] ?? '') : all
  })
}

/**
 * 逐行替换，和搜索的匹配方式保持一致（搜索是一行一行匹配的：^ $ 对每一行生效，不会跨行匹配）。
 * 空匹配跳过：搜索结果里不显示它们，也就不能在那些位置插入替换文本。
 */
export function replaceLines(text: string, re: RegExp, rep: string, literal: boolean): { text: string; count: number } {
  let count = 0
  // 奇数位是换行符本身，原样保留（\r\n / \n 不变）
  const parts = text.split(/(\r?\n)/)
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]
    let out = ''
    let at = 0
    for (const m of line.matchAll(re)) {
      if (!m[0].length) continue
      count++
      out += line.slice(at, m.index) + (literal ? rep : expand(rep, line, m))
      at = m.index + m[0].length
    }
    if (at) parts[i] = out + line.slice(at)
  }
  return { text: parts.join(''), count }
}

/** 截取匹配附近的一段作为预览，去掉行首缩进 */
function preview(line: string, index: number, len: number): { preview: string; at: number } {
  let start = Math.max(0, index - 32)
  while (start < index && /\s/.test(line[start])) start++
  const text = (start > 0 ? '…' : '') + line.slice(start, index + len + 120)
  return { preview: text, at: index - start + (start > 0 ? 1 : 0) }
}

/** tick：每处理一个文件调用一次，主进程据此判断是不是卡在某个正则上了 */
export async function searchFiles(root: string, query: string, opts: SearchOptions, tick: () => void): Promise<SearchResult> {
  const re = buildRegex(query, opts)
  const files: SearchFile[] = []
  let total = 0
  let skippedLarge = 0
  for await (const file of walk(root)) {
    tick()
    const d = await readDecoded(file)
    if (d === 'too-large') skippedLarge++
    if (d === null || d === 'too-large') continue
    const matches: SearchMatch[] = []
    const lines = d.text.split(/\r?\n/)
    for (let i = 0; i < lines.length && total < MAX_MATCHES; i++) {
      const line = lines[i]
      re.lastIndex = 0
      let m: RegExpExecArray | null
      while ((m = re.exec(line)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++
          continue
        }
        matches.push({ line: i + 1, col: m.index + 1, len: m[0].length, ...preview(line, m.index, m[0].length) })
        if (++total >= MAX_MATCHES) break
      }
    }
    if (matches.length) files.push({ path: file, matches })
    if (total >= MAX_MATCHES) return { files, total, truncated: true, skippedLarge }
  }
  return { files, total, truncated: false, skippedLarge }
}

export type ReplaceStep = { file: string; count: number } | { file: string; error: string }

/** 逐个文件替换，每个有结果的文件报告一次。一个文件失败不影响其余文件 */
export async function replaceFiles(query: string, opts: SearchOptions, replacement: string, targets: string[], tick: () => void, report: (s: ReplaceStep) => void): Promise<void> {
  const re = buildRegex(query, opts)
  for (const file of targets) {
    tick()
    const d = await readDecoded(file)
    if (d === null || d === 'too-large') continue
    try {
      // 编码认不出来的文件不改：写回去会把无效字节变成乱码
      if (d.lossy) throw new Error('unknown encoding')
      const { text: next, count } = replaceLines(d.text, re, replacement, !opts.regex)
      if (!count || next === d.text) continue
      // 按原编码写回：GBK 写不了的字符在 encodeText 里抛错，这个文件保持不变
      await fs.writeFile(file, encodeText(next, { encoding: d.encoding, bom: d.bom }))
      report({ file, count })
    } catch (e) {
      report({ file, error: String((e as Error)?.message ?? e) })
    }
  }
}
