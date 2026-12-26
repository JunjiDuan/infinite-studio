/** electron-vite：把模块打包成工作线程入口，返回创建线程的函数 */
declare module '*?nodeWorker' {
  import type { Worker, WorkerOptions } from 'node:worker_threads'
  export default function createWorker(options: WorkerOptions): Worker
}
