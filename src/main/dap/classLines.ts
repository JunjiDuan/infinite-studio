import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * 读编译出来的 .class 文件里的行号表，找出源文件的某一行属于哪个类。
 * jdb 的断点要写成“类名:行号”，内部类、匿名类里的行只能写在它们自己的类上（Outer$1:12），写成外层类不会命中。
 */
interface ClassInfo {
  name: string
  source: string | null
  lines: Set<number>
}

function parseClass(b: Buffer): ClassInfo | null {
  if (b.length < 10 || b.readUInt32BE(0) !== 0xcafebabe) return null
  const utf8 = new Map<number, string>()
  const classes = new Map<number, number>()
  let p = 10
  const count = b.readUInt16BE(8)
  for (let i = 1; i < count; i++) {
    const tag = b[p++]
    if (tag === 1) {
      const n = b.readUInt16BE(p)
      utf8.set(i, b.toString('utf8', p + 2, p + 2 + n))
      p += 2 + n
    } else if (tag === 5 || tag === 6) {
      // long / double 占两个位置
      p += 8
      i++
    } else if (tag === 15) p += 3
    else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      if (tag === 7) classes.set(i, b.readUInt16BE(p))
      p += 2
    } else p += 4
  }
  const name = (utf8.get(classes.get(b.readUInt16BE(p + 2)) ?? 0) ?? '').replace(/\//g, '.')
  p += 6
  p += 2 + b.readUInt16BE(p) * 2
  const info: ClassInfo = { name, source: null, lines: new Set() }
  const attrs = (at: number): number => {
    let q = at + 2
    for (let n = b.readUInt16BE(at); n > 0; n--) {
      const attr = utf8.get(b.readUInt16BE(q))
      const len = b.readUInt32BE(q + 2)
      const body = q + 6
      if (attr === 'SourceFile') info.source = utf8.get(b.readUInt16BE(body)) ?? null
      else if (attr === 'Code') {
        const codeEnd = body + 8 + b.readUInt32BE(body + 4)
        attrs(codeEnd + 2 + b.readUInt16BE(codeEnd) * 8)
      } else if (attr === 'LineNumberTable') for (let i = 0; i < b.readUInt16BE(body); i++) info.lines.add(b.readUInt16BE(body + 4 + i * 4))
      q = body + len
    }
    return q
  }
  // 字段、方法：访问标志、名字、描述符各 2 字节，然后是属性
  for (let part = 0; part < 2; part++) {
    let n = b.readUInt16BE(p)
    p += 2
    while (n-- > 0) p = attrs(p + 6)
  }
  attrs(p)
  return info
}

/** 源文件编译出的所有类。classDir 是这个包的 .class 所在目录 */
export function classesOf(classDir: string, sourceName: string): ClassInfo[] {
  const out: ClassInfo[] = []
  let names: string[] = []
  try {
    names = readdirSync(classDir).filter((n) => n.endsWith('.class'))
  } catch {
    return out
  }
  for (const n of names) {
    try {
      const c = parseClass(readFileSync(path.join(classDir, n)))
      if (c?.source === sourceName) out.push(c)
    } catch {
      /* 读不懂的 .class 跳过 */
    }
  }
  return out
}

/** 某一行属于哪个类：外层类优先（new Runnable() { 这一行外层类和匿名类里都有），没有代码的行返回 null */
export function classAt(classes: ClassInfo[], line: number): string | null {
  const hits = classes.filter((c) => c.lines.has(line)).map((c) => c.name)
  return hits.sort((a, b) => a.split('$').length - b.split('$').length || a.length - b.length)[0] ?? null
}
