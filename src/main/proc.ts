import { execFile, type ChildProcess } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'

const isWin = process.platform === 'win32'

/** 结束进程和它启动的所有子进程。非 Windows 上要求进程是用 detached 启动的（自成一个进程组） */
export function killTree(proc: ChildProcess): void {
  const pid = proc.pid
  if (!pid) return
  if (isWin) {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    proc.kill('SIGKILL')
  }
}

/**
 * 在 PATH 里找命令，按 PATH 的顺序返回所有命中。
 * 不用 where.exe：它按系统代码页输出，路径里有中文（例如用户名）时读出来是乱码。
 */
export function findOnPath(command: string): string[] {
  const exts = isWin ? (path.extname(command) ? [''] : ['.exe', '.cmd', '.bat', '.com']) : ['']
  const out: string[] = []
  for (const raw of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = raw.replace(/^"|"$/g, '')
    if (!dir) continue
    for (const ext of exts) {
      const p = path.join(dir, command + ext)
      try {
        const st = statSync(p)
        if (st.isFile() && (isWin || st.mode & 0o111) && !out.includes(p)) out.push(p)
      } catch {
        /* 没有 */
      }
    }
  }
  return out
}
