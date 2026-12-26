/**
 * 插件市场：读取仓库 marketplace/registry.json，下载插件包（zip）、校验 sha256、解压安装。
 * 插件页面通过 studio-plugin://<id>/ 协议加载，和 IDE 界面不同源，拿不到 window.api。
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol } from 'electron'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { AGENT_TOOL_NAME_RE, hostMatches, LOCALE_CODE_RE, MARKET_REPO, PLUGIN_API, PLUGIN_PERMISSIONS, WEB_HOST_RE, WEB_SITE_ID_RE, type AgentToolDecl, type MarketResult, type PluginManifest, type PluginPermission, type RemotePlugin, type WebPanelInfo, type WebSite } from '../shared/plugins'
import { tm } from './i18n'
import { clearWebPanelData } from './webPanel'

export const PLUGIN_SCHEME = 'studio-plugin'

const REGISTRY_URLS = [
  // raw 只缓存几分钟，新版本最快能看到；国内访问不稳定时用 jsDelivr 镜像（缓存较久）
  `https://raw.githubusercontent.com/${MARKET_REPO}/main/marketplace/registry.json`,
  `https://cdn.jsdelivr.net/gh/${MARKET_REPO}@main/marketplace/registry.json`
]
const MAX_PACKAGE = 200 * 1024 * 1024
const MAX_UNPACKED = 500 * 1024 * 1024
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

export const pluginsDir = () => path.join(app.getPath('userData'), 'plugins')
const registryCache = () => path.join(pluginsDir(), '.registry.json')

/* ---------------- 版本 ---------------- */

function parseVer(v: string): number[] {
  return String(v).replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0)
}

export function compareVersions(a: string, b: string): number {
  const x = parseVer(a)
  const y = parseVer(b)
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

/* ---------------- registry ---------------- */

function validRemote(p: unknown): p is RemotePlugin {
  const r = p as RemotePlugin
  return (
    !!r &&
    typeof r.id === 'string' &&
    ID_RE.test(r.id) &&
    typeof r.name === 'string' &&
    typeof r.version === 'string' &&
    typeof r.sha256 === 'string' &&
    /^[0-9a-f]{64}$/i.test(r.sha256) &&
    Array.isArray(r.urls) &&
    r.urls.every((u) => typeof u === 'string' && /^https:\/\//.test(u))
  )
}

let memo: { at: number; list: RemotePlugin[] } | null = null

/**
 * main 分支最新的提交号。按提交号取文件（raw / jsDelivr）内容永远不变，CDN 缓存不会给出旧列表；
 * 按分支名取时，raw 会缓存几分钟、jsDelivr 会缓存很久，刚发布的插件可能看不到。
 * 拿不到（GitHub API 限流、网络不通）时返回 null，退回按分支名取。
 */
async function latestCommit(): Promise<string | null> {
  try {
    const r = await net.fetch(`https://api.github.com/repos/${MARKET_REPO}/commits/main`, {
      headers: { accept: 'application/vnd.github.sha', 'user-agent': 'InfiniteStudio' },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store'
    })
    if (!r.ok) return null
    const sha = (await r.text()).trim()
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null
  } catch {
    return null
  }
}

/** 分支地址 → 同一文件在某个提交下的地址（raw 的 /main/ 和 jsDelivr 的 @main/） */
function atCommit(url: string, sha: string): string {
  return url.replace(`/${MARKET_REPO}/main/`, `/${MARKET_REPO}/${sha}/`).replace(`/${MARKET_REPO}@main/`, `/${MARKET_REPO}@${sha}/`)
}

async function fetchRegistry(force: boolean): Promise<RemotePlugin[]> {
  if (!force && memo && Date.now() - memo.at < 10 * 60 * 1000) return memo.list
  let lastErr: unknown = null
  const sha = await latestCommit()
  const urls = sha ? [...REGISTRY_URLS.map((u) => atCommit(u, sha)), ...REGISTRY_URLS] : REGISTRY_URLS
  for (const url of urls) {
    try {
      const r = await net.fetch(url + `?t=${Date.now()}`, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      const data = (await r.json()) as { plugins?: unknown[] }
      const list = (data.plugins ?? []).filter(validRemote)
      // 插件包也先按提交号下载：jsDelivr 的 @main 可能还停在旧提交上，新包会 404
      if (sha) for (const p of list) p.urls = [...new Set([...p.urls.map((u) => atCommit(u, sha)), ...p.urls])]
      memo = { at: Date.now(), list }
      await fs.mkdir(pluginsDir(), { recursive: true })
      await fs.writeFile(registryCache(), JSON.stringify(data), 'utf8').catch(() => undefined)
      return list
    } catch (e) {
      lastErr = e
    }
  }
  // 离线时用上次成功获取的列表
  try {
    const data = JSON.parse(await fs.readFile(registryCache(), 'utf8')) as { plugins?: unknown[] }
    return (data.plugins ?? []).filter(validRemote)
  } catch {
    throw new Error(tm('无法连接到插件仓库：{0}', String((lastErr as Error)?.message ?? lastErr)))
  }
}

/* ---------------- 已安装 ---------------- */

function validManifest(m: unknown): m is PluginManifest {
  const x = m as PluginManifest
  if (!x || typeof x.id !== 'string' || !ID_RE.test(x.id) || typeof x.name !== 'string' || typeof x.version !== 'string') return false
  if (x.editor) {
    if (typeof x.editor.entry !== 'string' || !Array.isArray(x.editor.extensions)) return false
    x.editor.extensions = x.editor.extensions.filter((e) => typeof e === 'string' && /^\.[\w.-]+$/.test(e)).map((e) => e.toLowerCase())
  }
  if (x.newFile && (typeof x.newFile.label !== 'string' || typeof x.newFile.extension !== 'string' || !/^\.[\w.-]+$/.test(x.newFile.extension))) delete x.newFile
  x.permissions = Array.isArray(x.permissions) ? x.permissions.filter((p): p is PluginPermission => (PLUGIN_PERMISSIONS as readonly string[]).includes(p)) : []
  x.minApi = Number.isInteger(x.minApi) && (x.minApi as number) > 0 ? x.minApi : 1
  x.publisher = String(x.publisher ?? '')
  x.description = String(x.description ?? '')
  // 语言包：locale 字段齐全才算，否则当普通的生产力工具
  const l = x.locale
  if (l && (typeof l.code !== 'string' || !LOCALE_CODE_RE.test(l.code) || typeof l.strings !== 'string' || !safeRel(l.strings))) delete x.locale
  if (x.locale) x.locale.name = typeof x.locale.name === 'string' && x.locale.name ? x.locale.name : x.locale.code
  x.category = x.category === 'locale' && x.locale ? 'locale' : x.category === 'llm' ? 'llm' : 'productivity'
  if (x.category !== 'locale') delete x.locale
  // 网页面板：要声明 webPanel 权限，网站列表里只留下字段齐全的
  const wp = x.permissions.includes('webPanel') ? validWebPanel(x.webPanel) : null
  if (wp) x.webPanel = wp
  else delete x.webPanel
  // AI 工具：只给有编辑器页面的插件
  const tools = x.editor ? validAgentTools(x.agentTools) : []
  if (tools.length) x.agentTools = tools
  else delete x.agentTools
  return true
}

function validAgentTools(v: unknown): AgentToolDecl[] {
  if (!Array.isArray(v)) return []
  const out: AgentToolDecl[] = []
  for (const raw of v.slice(0, 40)) {
    const d = raw as AgentToolDecl
    if (!d || typeof d.name !== 'string' || !AGENT_TOOL_NAME_RE.test(d.name) || out.some((x) => x.name === d.name)) continue
    if (typeof d.description !== 'string' || !d.description) continue
    const schema = d.inputSchema && typeof d.inputSchema === 'object' && !Array.isArray(d.inputSchema) ? d.inputSchema : { type: 'object', properties: {} }
    out.push({
      name: d.name,
      description: d.description.slice(0, 4000),
      inputSchema: schema,
      readOnly: d.readOnly === true,
      timeout: typeof d.timeout === 'number' && d.timeout > 0 ? Math.min(900, d.timeout) : undefined
    })
  }
  return out
}

function validWebPanel(v: unknown): WebPanelInfo | null {
  const w = v as WebPanelInfo | undefined
  if (!w || typeof w !== 'object' || !Array.isArray(w.sites)) return null
  const sites: WebSite[] = []
  for (const raw of w.sites.slice(0, 32)) {
    const s = raw as WebSite
    if (!s || typeof s.id !== 'string' || !WEB_SITE_ID_RE.test(s.id) || sites.some((x) => x.id === s.id)) continue
    if (typeof s.name !== 'string' || !s.name || typeof s.url !== 'string') continue
    let home: URL
    try {
      home = new URL(s.url)
    } catch {
      continue
    }
    if (home.protocol !== 'https:') continue
    const hosts = Array.isArray(s.hosts) ? s.hosts.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()).filter((x) => WEB_HOST_RE.test(x)).slice(0, 64) : []
    // 首页本身必须在允许的网址里
    if (!hosts.some((p) => hostMatches(home.hostname, p))) hosts.unshift(home.hostname)
    const input = Array.isArray(s.input) ? s.input.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 300).slice(0, 16) : []
    sites.push({
      id: s.id,
      name: s.name.slice(0, 60),
      url: home.href,
      icon: typeof s.icon === 'string' && safeRel(s.icon) ? s.icon : undefined,
      description: typeof s.description === 'string' ? s.description.slice(0, 200) : undefined,
      hosts,
      input
    })
  }
  if (!sites.length) return null
  return { title: typeof w.title === 'string' && w.title ? w.title.slice(0, 60) : undefined, sites }
}


export async function readManifest(dir: string): Promise<PluginManifest | null> {
  try {
    const m = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as unknown
    return validManifest(m) ? m : null
  } catch {
    return null
  }
}

async function listInstalled(): Promise<PluginManifest[]> {
  const out: PluginManifest[] = []
  const entries = await fs.readdir(pluginsDir(), { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (!e.isDirectory() || !ID_RE.test(e.name)) continue
    const m = await readManifest(path.join(pluginsDir(), e.name))
    if (m && m.id === e.name) out.push(m)
  }
  return out
}

/* ---------------- zip ---------------- */

/** 解压 zip（只支持“存储”和“deflate”，插件打包脚本只产生这两种） */
export function unzip(buf: Buffer): { name: string; data: Buffer }[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error(tm('插件包不是有效的 zip 文件'))
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out: { name: string; data: Buffer }[] = []
  let total = 0
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(tm('插件包不是有效的 zip 文件'))
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nlen = buf.readUInt16LE(p + 28)
    const elen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8').replace(/\\/g, '/')
    p += 46 + nlen + elen + clen
    if (flags & 1) throw new Error(tm('插件包不能加密'))
    if (name.endsWith('/')) continue
    total += usize
    if (total > MAX_UNPACKED) throw new Error(tm('插件包解压后太大'))
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(start, start + csize)
    // 空文件不用解压：maxOutputLength 不能是 0（别的打包工具会把空文件也标成 deflate）
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? (usize === 0 ? Buffer.alloc(0) : inflateRawSync(raw, { maxOutputLength: usize })) : null
    if (!data) throw new Error(tm('插件包使用了不支持的压缩方式'))
    out.push({ name, data })
  }
  return out
}

/** 文件在包里的相对路径是否安全（不能跳出插件目录） */
function safeRel(name: string): boolean {
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false
  return !name.split('/').some((s) => s === '..' || s === '')
}

/* ---------------- 下载安装 ---------------- */

/** 改名。Windows 上杀毒软件、索引服务会短暂占用刚写完的文件，被占用时等一会儿再试 */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await fs.rename(from, to)
    } catch (e) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, 200 * (i + 1)))
    }
  }
}

async function download(urls: string[], size: number | undefined, onProgress: (got: number, total: number) => void): Promise<Buffer> {
  let lastErr: unknown = null
  for (const url of urls) {
    try {
      const r = await net.fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) })
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`)
      const total = Number(r.headers.get('content-length')) || size || 0
      const reader = r.body.getReader()
      const chunks: Buffer[] = []
      let got = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        got += value.length
        if (got > MAX_PACKAGE) throw new Error(tm('插件包太大'))
        chunks.push(Buffer.from(value))
        onProgress(got, total)
      }
      return Buffer.concat(chunks)
    } catch (e) {
      lastErr = e
    }
  }
  throw new Error(tm('下载失败：{0}', String((lastErr as Error)?.message ?? lastErr)))
}

const installing = new Set<string>()

async function install(id: string, send: (got: number, total: number) => void): Promise<PluginManifest> {
  if (installing.has(id)) throw new Error(tm('正在安装中'))
  installing.add(id)
  try {
    const list = await fetchRegistry(false)
    const r = list.find((p) => p.id === id)
    if (!r) throw new Error(tm('插件仓库里没有 {0}', id))
    if (r.minStudio && compareVersions(app.getVersion(), r.minStudio) < 0) throw new Error(tm('需要 Infinite Studio {0} 或更高版本', r.minStudio))
    if ((r.minApi ?? 1) > PLUGIN_API) throw new Error(tm('这个插件需要更新 Infinite Studio 才能使用'))
    const buf = await download(r.urls, r.size, send)
    const sum = createHash('sha256').update(buf).digest('hex')
    if (sum.toLowerCase() !== r.sha256.toLowerCase()) throw new Error(tm('校验失败：插件包和仓库登记的不一致'))

    let files = unzip(buf)
    // 包里多套了一层目录时去掉
    if (!files.some((f) => f.name === 'manifest.json')) {
      const top = files[0]?.name.split('/')[0]
      if (top && files.every((f) => f.name.startsWith(top + '/'))) files = files.map((f) => ({ ...f, name: f.name.slice(top.length + 1) }))
    }
    if (!files.every((f) => safeRel(f.name))) throw new Error(tm('插件包里有不安全的文件路径'))
    const mf = files.find((f) => f.name === 'manifest.json')
    if (!mf) throw new Error(tm('插件包里没有 manifest.json'))
    const manifest = JSON.parse(mf.data.toString('utf8')) as unknown
    if (!validManifest(manifest) || manifest.id !== id) throw new Error(tm('插件包的 manifest.json 无效'))
    if (manifest.locale && !files.some((f) => f.name === manifest.locale!.strings)) throw new Error(tm('插件包的 manifest.json 无效'))
    if ((manifest.minApi ?? 1) > PLUGIN_API) throw new Error(tm('这个插件需要更新 Infinite Studio 才能使用'))

    const root = pluginsDir()
    const staging = path.join(root, `.staging-${id}-${Date.now()}`)
    const target = path.join(root, id)
    await fs.mkdir(staging, { recursive: true })
    try {
      for (const f of files) {
        const dest = path.join(staging, ...f.name.split('/'))
        await fs.mkdir(path.dirname(dest), { recursive: true })
        await fs.writeFile(dest, f.data)
      }
      // 旧版先挪开，新版就位后再删：中途失败（文件被占用等）就把旧版放回去，不会两版都没了
      const old = path.join(root, `.old-${id}-${Date.now()}`)
      const hadOld = await renameRetry(target, old).then(
        () => true,
        (e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return false
          throw e
        }
      )
      try {
        await renameRetry(staging, target)
      } catch (e) {
        if (hadOld) await renameRetry(old, target)
        throw e
      }
      permCache.delete(manifest.id)
      if (hadOld) await fs.rm(old, { recursive: true, force: true }).catch(() => undefined)
    } catch (e) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
      throw e
    }
    return manifest
  } finally {
    installing.delete(id)
  }
}

/* ---------------- 插件页面协议 ---------------- */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream'
}

/**
 * 插件页面只能加载自己包里的资源，不能联网。
 * 页面里可以再嵌一层 iframe（srcdoc / blob / data，例如网页预览），它继承这里的限制。
 * 声明了 network 权限的插件可以加载 http(s) 资源，声明了 eval 的可以用 eval / new Function。
 */
function pluginCsp(perms: readonly string[] = []): string {
  const net = perms.includes('network') ? ' https: http:' : ''
  const evl = perms.includes('eval') ? " 'unsafe-eval'" : ''
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${evl} blob: data:${net}`,
    `style-src 'self' 'unsafe-inline' data: blob:${net}`,
    `img-src 'self' data: blob:${net}`,
    `font-src 'self' data: blob:${net}`,
    `media-src 'self' data: blob:${net}`,
    `connect-src 'self' data: blob:${net}`,
    "worker-src 'self' blob: data:",
    `frame-src 'self' blob: data:${net}`,
    "object-src 'none'",
    "form-action 'none'"
  ].join('; ')
}

/** 插件 id → 权限（页面请求时按 manifest 计算 CSP；安装 / 卸载后清掉） */
const permCache = new Map<string, string[]>()

async function pluginPerms(id: string): Promise<string[]> {
  let p = permCache.get(id)
  if (!p) {
    p = (await readManifest(path.join(pluginsDir(), id)))?.permissions ?? []
    permCache.set(id, p)
  }
  return p
}

/** 必须在 app ready 之前调用 */
export function registerPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])
}

function serve(): void {
  protocol.handle(PLUGIN_SCHEME, async (req) => {
    try {
      const url = new URL(req.url)
      const id = url.hostname
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html'
      if (!ID_RE.test(id) || !safeRel(rel)) return new Response('Bad request', { status: 400 })
      const base = path.join(pluginsDir(), id)
      const file = path.join(base, ...rel.split('/'))
      if (!file.startsWith(base + path.sep)) return new Response('Forbidden', { status: 403 })
      const data = await fs.readFile(file)
      return new Response(data, {
        headers: {
          'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'content-security-policy': pluginCsp(await pluginPerms(id)),
          'cache-control': 'no-cache'
        }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

/* ---------------- IPC ---------------- */

async function wrap<T>(fn: () => Promise<T>): Promise<MarketResult<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) }
  }
}

export function registerMarketIpc(): void {
  serve()
  // AI 工具的截图：截取插件标签所在的区域，太大的缩小一些（省 token）
  ipcMain.handle('market:capture', async (e, rect: { x: number; y: number; width: number; height: number }) => {
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0)
    const r = { x: n(rect?.x), y: n(rect?.y), width: n(rect?.width), height: n(rect?.height) }
    if (r.width < 2 || r.height < 2) return null
    // 最小化 / 隐藏的窗口截出来是空白的：不要假装截到了
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win && (win.isMinimized() || !win.isVisible())) return null
    const img = await e.sender.capturePage(r).catch(() => null)
    if (!img || img.isEmpty()) return null
    const size = img.getSize()
    const out = size.width > 1600 ? img.resize({ width: 1600, quality: 'good' }) : img
    return out.toPNG().toString('base64')
  })
  ipcMain.handle('market:registry', (_e, force: boolean) => wrap(() => fetchRegistry(!!force)))
  ipcMain.handle('market:installed', () => listInstalled())
  ipcMain.handle('market:install', (e, id: string) =>
    wrap(() =>
      install(String(id), (got, total) => {
        if (!e.sender.isDestroyed()) e.sender.send('market:progress', id, got, total)
      })
    )
  )
  ipcMain.handle('market:uninstall', (_e, id: string) =>
    wrap(async () => {
      if (!ID_RE.test(String(id))) throw new Error(tm('未知插件：{0}', id))
      // 网页面板的登录状态、缓存也一起删掉
      const m = await readManifest(path.join(pluginsDir(), id))
      if (m?.webPanel) await clearWebPanelData(m).catch(() => undefined)
      await fs.rm(path.join(pluginsDir(), id), { recursive: true, force: true })
      permCache.delete(id)
    })
  )
  // 插件页面导出文件（PNG、Markdown 等）：弹出另存为对话框
  ipcMain.handle('market:exportFile', async (e, name: string, data: Uint8Array | string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const safe = path.basename(String(name || 'export')).replace(/[<>:"|?*]/g, '_')
    const opts = { defaultPath: path.join(app.getPath('documents'), safe) }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    await fs.writeFile(r.filePath, typeof data === 'string' ? data : Buffer.from(data))
    return r.filePath
  })

  /* ----- 插件接口 v2 用到的主进程能力（渲染进程已检查过路径范围和权限，这里再查一次权限） ----- */

  ipcMain.handle('market:stat', async (_e, p: string) => {
    try {
      const st = await fs.stat(String(p))
      return { type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtime: st.mtimeMs }
    } catch {
      return null
    }
  })

  ipcMain.handle('market:mkdirp', async (_e, p: string) => {
    await fs.mkdir(String(p), { recursive: true })
  })

  ipcMain.handle('market:move', async (_e, from: string, to: string) => {
    try {
      await fs.access(String(to))
      throw new Error(tm('已存在同名文件：{0}', path.basename(String(to))))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await fs.mkdir(path.dirname(String(to)), { recursive: true })
    await fs.rename(String(from), String(to))
  })

  // 用户在对话框里选的文件：任意位置都可以读（用户自己选的）
  ipcMain.handle('market:openFiles', async (e, opts: { title?: string; extensions?: string[]; multiple?: boolean; directory?: boolean }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const exts = Array.isArray(opts?.extensions) ? opts.extensions.map((x) => String(x).replace(/^\./, '')).filter((x) => /^[\w.-]+$/.test(x)) : []
    const o: Electron.OpenDialogOptions = {
      title: opts?.title ? String(opts.title).slice(0, 100) : undefined,
      properties: [opts?.directory ? 'openDirectory' : 'openFile', ...(opts?.multiple ? (['multiSelections'] as const) : [])],
      filters: exts.length ? [{ name: exts.join(', '), extensions: exts }] : undefined
    }
    const r = win ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o)
    return r.canceled ? [] : r.filePaths
  })

  ipcMain.handle('market:readExternal', async (_e, p: string) => {
    const st = await fs.stat(String(p))
    if (st.size > 100 * 1024 * 1024) throw new Error('too large')
    return new Uint8Array(await fs.readFile(String(p)))
  })

  ipcMain.handle('market:clipboard', async (_e, id: string, op: 'read' | 'write', text?: string) => {
    if (op === 'write') {
      clipboard.writeText(String(text ?? ''))
      return true
    }
    if (!(await pluginPerms(String(id))).includes('clipboard-read')) throw new Error('permission denied: clipboard-read')
    return clipboard.readText()
  })

  // 插件发起的网络请求（声明了 network 权限）：走主进程，不受页面跨域限制
  ipcMain.handle(
    'market:fetch',
    async (_e, id: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; timeout?: number }) => {
      if (!ID_RE.test(String(id)) || !(await pluginPerms(String(id))).includes('network')) throw new Error('permission denied: network')
      if (!/^https?:\/\//i.test(String(url))) throw new Error('only http(s) URLs')
      const r = await net.fetch(String(url), {
        method: init?.method ? String(init.method).toUpperCase() : 'GET',
        headers: init?.headers && typeof init.headers === 'object' ? init.headers : undefined,
        body: init?.body == null ? undefined : typeof init.body === 'string' ? init.body : Buffer.from(init.body),
        signal: AbortSignal.timeout(Math.min(Math.max(Number(init?.timeout) || 60000, 1000), 300000)),
        redirect: 'follow'
      })
      const buf = new Uint8Array(await r.arrayBuffer())
      if (buf.byteLength > 100 * 1024 * 1024) throw new Error('response too large')
      const headers: Record<string, string> = {}
      r.headers.forEach((v, k) => (headers[k] = v))
      return { status: r.status, statusText: r.statusText, url: r.url, headers, body: buf }
    }
  )
}
