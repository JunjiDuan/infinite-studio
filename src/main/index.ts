import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import type { Settings } from '../shared/types'
import { registerFsIpc } from './fsService'
import { registerProjectIpc } from './project'
import { registerGitIpc } from './git'
import { registerSearchIpc } from './search'
import { registerLspIpc } from './lsp'
import { registerTerminalIpc } from './terminal'
import { registerAccountIpc } from './account'
import { registerAppInfoIpc } from './appInfo'
import { registerPluginIpc } from './plugins'
import { registerMarketIpc, registerPluginScheme } from './market'
import { registerDebugIpc } from './debug'
import { registerJupyterIpc } from './jupyter'
import { registerAgentIpc } from './agents'
import { registerMcpBridgeIpc } from './mcpBridge'
import { registerSysmonIpc } from './sysmon'
import { registerIdeIpc } from './ide'
import { registerWebPanelIpc } from './webPanel'
import { registerAiIpc } from './ai'
import { registerCodeIndexIpc } from './codeIndex'
import { registerTestRunnerIpc } from './testRunner'
import { getLocalePack, getSavedLocale, setMainLocale, tm } from './i18n'

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')

function themeBg(theme: string | undefined): string {
  const bg: Record<string, string> = { paper: '#F7F5F0', ink: '#0E0E10', graphite: '#1E1F22', forest: '#131A17', tide: '#111821', mocha: '#1A1613', mist: '#F1F3F6' }
  return (theme && bg[theme]) || '#16151B'
}

const backupFile = () => settingsFile() + '.bak'

function parseSettings(raw: string): Settings | null {
  try {
    const v = JSON.parse(raw) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Settings) : null
  } catch {
    return null
  }
}

/** 设置文件损坏只提示一次 */
let warnedBroken = false

/**
 * 读设置。文件不存在（第一次启动）返回 null；内容损坏时留一份原文件，改用上次保存前的备份；
 * 其他读取错误（被占用、没权限）往外抛：这时不能当成“没有设置”，否则下一次保存会把其余设置全部清掉
 */
async function readSettingsStrict(): Promise<Settings | null> {
  let raw: string
  try {
    raw = await fs.readFile(settingsFile(), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  const s = parseSettings(raw)
  if (s) return s
  const backup = parseSettings(await fs.readFile(backupFile(), 'utf8').catch(() => ''))
  if (!warnedBroken) {
    warnedBroken = true
    const kept = settingsFile() + '.broken'
    await fs.copyFile(settingsFile(), kept).catch(() => undefined)
    // 提示框要等界面语言定下来再弹
    setTimeout(() => {
      void dialog.showMessageBox({
        type: 'warning',
        message: tm('设置文件已损坏'),
        detail: (backup ? tm('已恢复到上一次保存前的设置。') : tm('没有可用的备份，已使用默认设置。')) + '\n' + tm('损坏的文件保留在：{0}', kept)
      })
    }, 1500)
  }
  return backup
}

async function readSettings(): Promise<Settings | null> {
  return readSettingsStrict().catch((e) => {
    console.warn('读取设置失败', e)
    return null
  })
}

// 窗口只发改动过的字段，这里合并进磁盘上的设置：多个窗口各改各的，不会用自己手里的旧副本覆盖别的窗口的修改。
// 所有保存排成一队执行，读-合并-写之间不会被另一个窗口插进来
let saving: Promise<void> = Promise.resolve()
let pendingSaves = 0
let tmpSeq = 0

function saveSettings(patch: Partial<Settings>): Promise<void> {
  pendingSaves++
  const job = saving
    .then(async () => {
      if (!patch || typeof patch !== 'object') return
      const cur = await readSettingsStrict()
      const merged = { ...(cur ?? {}), ...patch } as Settings
      await fs.mkdir(path.dirname(settingsFile()), { recursive: true })
      const tmp = `${settingsFile()}.${process.pid}.${++tmpSeq}.tmp`
      try {
        await fs.writeFile(tmp, JSON.stringify(merged, null, 2), 'utf8')
        if (cur) await fs.writeFile(backupFile(), JSON.stringify(cur, null, 2), 'utf8').catch(() => undefined)
        await fs.rename(tmp, settingsFile())
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => undefined)
        throw e
      }
      setMainLocale(merged.locale, undefined, merged.plugins)
    })
    .finally(() => pendingSaves--)
  saving = job.catch(() => undefined)
  return job
}

type OpenRequest = { folder: string; file?: string; run?: string }

/**
 * prev：重新创建窗口时沿用旧窗口的位置和最大化状态；blank：新窗口不自动打开上次的文件夹；
 * open：新窗口打开指定的文件夹（新建项目后在新窗口打开），随后打开文件、在终端里运行命令
 */
async function createWindow(prev?: { bounds: Electron.Rectangle; maximized: boolean }, blank = false, open?: OpenRequest): Promise<BrowserWindow> {
  const settings = await readSettings()
  setMainLocale(settings?.locale, app.getLocale(), settings?.plugins)
  // 开发时用仓库里的图标；打包后图标已嵌进 exe
  const devIcon = path.join(app.getAppPath(), 'build', 'icon.png')
  const win = new BrowserWindow({
    width: prev?.bounds.width ?? 1440,
    height: prev?.bounds.height ?? 900,
    x: prev?.bounds.x,
    y: prev?.bounds.y,
    minWidth: 760,
    minHeight: 480,
    frame: false,
    show: false,
    title: 'Infinite Studio',
    icon: !app.isPackaged && existsSync(devIcon) ? devIcon : undefined,
    backgroundColor: themeBg(settings?.space?.theme),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => {
    if (prev?.maximized) win.maximize()
    win.show()
  })

  // 外部链接用系统浏览器打开，窗口本身禁止跳转
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })

  // 没有菜单栏，自己接管开发者工具和刷新快捷键
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return
    // F12 留给“转到定义”
    const devtools = input.control && input.shift && input.key.toLowerCase() === 'i'
    if (devtools) win.webContents.toggleDevTools()
    if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === 'r') win.webContents.reload()
  })

  const query: Record<string, string> = {}
  if (blank) query.blank = '1'
  if (open) {
    query.open = open.folder
    if (open.file) query.file = open.file
    if (open.run) query.run = open.run
  }
  const qs = new URLSearchParams(query).toString()
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(process.env['ELECTRON_RENDERER_URL'] + (qs ? '?' + qs : ''))
  } else {
    await win.loadFile(path.join(__dirname, '../renderer/index.html'), qs ? { query } : undefined)
  }
  return win
}

function senderWindow(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(e.sender)
}

function registerIpc(): void {
  ipcMain.on('win:minimize', (e) => senderWindow(e)?.minimize())
  ipcMain.on('win:toggleMaximize', (e) => {
    const w = senderWindow(e)
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.on('win:close', (e) => senderWindow(e)?.close())
  // 切换界面语言：新开一个窗口再销毁旧窗口（销毁会清理旧窗口的终端、语言服务、对话进程）
  ipcMain.on('win:reload', (e) => {
    const old = senderWindow(e)
    if (!old) return
    const prev = { bounds: old.getNormalBounds(), maximized: old.isMaximized() }
    void createWindow(prev).then((win) => (win.isVisible() ? old.destroy() : win.once('show', () => old.destroy())))
  })

  // 新开一个空白 IDE 窗口，位置相对当前窗口错开一点
  ipcMain.on('win:new', (e, open?: OpenRequest) => {
    const cur = senderWindow(e)
    const b = cur?.getNormalBounds()
    const req =
      open && typeof open.folder === 'string' && path.isAbsolute(open.folder)
        ? { folder: open.folder, file: typeof open.file === 'string' ? open.file : undefined, run: typeof open.run === 'string' ? open.run : undefined }
        : undefined
    void createWindow(b ? { bounds: { ...b, x: b.x + 28, y: b.y + 28 }, maximized: false } : undefined, true, req)
  })

  ipcMain.handle('settings:load', () => readSettings())
  // 界面语言要在页面脚本执行前就知道（界面是启动时一次性搭好的），所以用同步消息
  ipcMain.on('app:locale', (e) => (e.returnValue = getSavedLocale()))
  ipcMain.on('app:localePack', (e) => (e.returnValue = getLocalePack()))
  ipcMain.handle('settings:save', (_e, patch: Partial<Settings>) => saveSettings(patch))
  // 窗口关闭时还没存的改动：用同步消息保证送达，写盘照常排队（退出前会等它写完）
  ipcMain.on('settings:saveNow', (e, patch: Partial<Settings>) => {
    saveSettings(patch).catch((err) => console.warn('保存设置失败', err))
    e.returnValue = true
  })

  registerFsIpc()
  registerProjectIpc()
  registerGitIpc()
  registerSearchIpc()
  registerTerminalIpc()
  registerLspIpc()
  registerAccountIpc()
  registerAppInfoIpc()
  registerPluginIpc()
  registerMarketIpc()
  registerDebugIpc()
  registerJupyterIpc()
  registerAgentIpc()
  registerMcpBridgeIpc()
  registerSysmonIpc()
  registerIdeIpc()
  registerWebPanelIpc()
  registerAiIpc()
  registerCodeIndexIpc()
  registerTestRunnerIpc()
}

Menu.setApplicationMenu(null)
registerPluginScheme()

// 只运行一个实例：两个进程共用一份数据（设置、API Key、插件）会互相覆盖。再次启动时切到已有的窗口。
// 开发时不限制，免得和已安装的版本冲突
const primary = !app.isPackaged || app.requestSingleInstanceLock()
if (!primary) app.quit()
app.on('second-instance', () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => w.isVisible() || w.isMinimized())
  if (!win) return void createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

// 设置还在写盘时先等写完再退出
app.on('will-quit', (e) => {
  if (!pendingSaves) return
  e.preventDefault()
  void saving.then(() => app.quit())
})

app.whenReady().then(() => {
  if (!primary) return
  app.setAppUserModelId('studio.infinite.ide')
  registerIpc()
  // IDE 桥接服务每个窗口一个，窗口登记或第一次开终端时创建
  void createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
