import { ipcMain } from 'electron'
import type { Worker } from 'node:worker_threads'
import type { ReplaceResult, SearchOptions, SearchResult } from '../shared/types'
import { tm } from './i18n'
import { buildRegex } from './searchCore'
import createWorker from './search.worker?nodeWorker'
import type { SearchJob, SearchReply } from './search.worker'

/** 处理一个文件超过这么久（文件都不大于 1 MB）：正则陷入了灾难性回溯 */
const STALL_MS = 10_000

/** 每个窗口只保留最新一次搜索，旧的直接结束 */
const latest = new Map<number, () => void>()

/** 在工作线程里跑一个任务。stalled：卡住被结束；cancelled：被新的搜索取代 */
function start(job: SearchJob, onStep?: (m: Extract<SearchReply, { type: 'step' }>) => void): { done: Promise<{ result?: SearchResult; stalled?: boolean; cancelled?: boolean }>; cancel: () => void } {
  let cancel = () => {}
  const done = new Promise<{ result?: SearchResult; stalled?: boolean; cancelled?: boolean }>((resolve, reject) => {
    const progress = new SharedArrayBuffer(4)
    const counter = new Int32Array(progress)
    const worker: Worker = createWorker({ workerData: { job, progress } })
    let seen = -1
    let at = Date.now()
    const finish = (fn: () => void) => {
      clearInterval(timer)
      void worker.terminate()
      fn()
    }
    const timer = setInterval(() => {
      const n = Atomics.load(counter, 0)
      if (n !== seen) {
        seen = n
        at = Date.now()
      } else if (Date.now() - at > STALL_MS) finish(() => resolve({ stalled: true }))
    }, 500)
    worker.on('message', (m: SearchReply) => {
      if (m.type === 'step') onStep?.(m)
      else if (m.type === 'done') finish(() => resolve({ result: m.result }))
      else finish(() => reject(new Error(m.message)))
    })
    worker.on('error', (e) => finish(() => reject(e)))
    cancel = () => finish(() => resolve({ cancelled: true }))
  })
  return { done, cancel: () => cancel() }
}

export function registerSearchIpc(): void {
  ipcMain.handle('search:run', async (e, _reqId: number, root: string, query: string, opts: SearchOptions): Promise<SearchResult | null> => {
    const wc = e.sender.id
    latest.get(wc)?.()
    latest.delete(wc)
    if (!query) return { files: [], total: 0, truncated: false }
    try {
      buildRegex(query, opts)
    } catch (err) {
      return { files: [], total: 0, truncated: false, error: tm('正则表达式无效：{0}', (err as Error).message) }
    }
    const { done, cancel } = start({ kind: 'search', root, query, opts })
    latest.set(wc, cancel)
    try {
      const r = await done
      if (r.stalled) return { files: [], total: 0, truncated: false, error: tm('这个正则表达式太耗时，搜索已停止') }
      return r.result ?? null
    } finally {
      if (latest.get(wc) === cancel) latest.delete(wc)
    }
  })

  ipcMain.handle('search:replace', async (_e, query: string, opts: SearchOptions, replacement: string, targets: string[]): Promise<ReplaceResult> => {
    const res: ReplaceResult = { files: 0, replaced: 0, failed: [] }
    const { done } = start({ kind: 'replace', query, opts, replacement, targets }, ({ step }) => {
      if ('error' in step) res.failed.push({ path: step.file, message: step.error })
      else {
        res.files++
        res.replaced += step.count
      }
    })
    if ((await done).stalled) res.stalled = true
    return res
  })
}
