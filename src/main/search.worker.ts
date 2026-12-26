import { parentPort, workerData } from 'node:worker_threads'
import type { SearchOptions, SearchResult } from '../shared/types'
import { replaceFiles, searchFiles, type ReplaceStep } from './searchCore'

/**
 * 搜索 / 替换的工作线程：用户写的正则可能陷入灾难性回溯，放在这里不会卡住主进程，
 * 主进程发现进度停住时直接结束这个线程。
 */
export type SearchJob =
  | { kind: 'search'; root: string; query: string; opts: SearchOptions }
  | { kind: 'replace'; query: string; opts: SearchOptions; replacement: string; targets: string[] }
export type SearchReply = { type: 'step'; step: ReplaceStep } | { type: 'done'; result?: SearchResult } | { type: 'error'; message: string }

const { job, progress } = workerData as { job: SearchJob; progress: SharedArrayBuffer }
const counter = new Int32Array(progress)
const tick = () => void Atomics.add(counter, 0, 1)
const post = (m: SearchReply) => parentPort!.postMessage(m)

const run = async (): Promise<SearchResult | undefined> => {
  if (job.kind === 'search') return searchFiles(job.root, job.query, job.opts, tick)
  await replaceFiles(job.query, job.opts, job.replacement, job.targets, tick, (step) => post({ type: 'step', step }))
  return undefined
}
run().then(
  (result) => post({ type: 'done', result }),
  (e) => post({ type: 'error', message: String((e as Error)?.message ?? e) })
)
