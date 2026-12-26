import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ipcMain, shell } from 'electron'
import type { GitBranch, GitChange, GitCommit, GitFile, GitLog, GitOp, GitStatus } from '../shared/types'
import { tm } from './i18n'
import { decodeLines, decodeText } from './textCodec'

/** 在 root 下运行 git，返回 stdout */
async function git(root: string, args: string[], opts: { timeout?: number } = {}): Promise<string> {
  return (await gitRaw(root, args, opts)).toString('utf8')
}

/** 同上，返回原始字节：文件内容不一定是 UTF-8 */
function gitRaw(root: string, args: string[], opts: { timeout?: number } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', '-c', 'log.showSignature=false', '-c', 'color.ui=false', ...args],
      {
        cwd: root,
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'buffer',
        windowsHide: true,
        timeout: opts.timeout ?? 0,
        // 路径按字面匹配（文件名里有 * ? [ 时不当通配符）；网络操作不在后台等终端输入
        env: { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
      },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stderr: String(stderr) }))
        else resolve(stdout)
      }
    )
  })
}

/** 把 git 的错误整理成一句话给界面显示 */
function gitError(e: unknown): Error {
  const err = e as NodeJS.ErrnoException & { stderr?: string }
  const msg = (err.stderr ?? '').trim() || err.message || String(e)
  // 去掉 hint: 开头的提示行，保留真正的错误
  const lines = msg.split(/\r?\n/).filter((l) => l.trim() && !/^hint:/i.test(l))
  return new Error(lines.slice(-6).join('\n') || msg)
}

const FS = '\x1f'
const RS = '\x1e'

/** 路径太多时分批，避免 Windows 命令行超长 */
async function inChunks(root: string, base: string[], paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 80) await git(root, [...base, '--', ...paths.slice(i, i + 80)])
}

function checkPaths(paths: unknown): string[] {
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && p && !p.startsWith('-'))) throw new Error('invalid paths')
  return paths as string[]
}

/**
 * 打开的文件夹在仓库里的前缀（例如打开 repo/frontend 时为 "frontend/"，就是仓库根目录时为 ""）。
 * git status / show --name-status 输出的路径总是相对仓库根目录，界面拿它们和打开的文件夹拼路径，
 * 所以要先换算成相对打开的文件夹。
 */
async function repoPrefix(root: string): Promise<string> {
  try {
    return (await git(root, ['rev-parse', '--show-prefix'])).trim()
  } catch {
    return ''
  }
}

/** 相对仓库根目录的路径 → 相对打开的文件夹（在文件夹外面时以 ../ 开头） */
function fromRepo(p: string, prefix: string): string {
  return prefix ? path.posix.relative(prefix.replace(/\/+$/, ''), p) : p
}

async function hasCommits(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])
    return true
  } catch {
    return false
  }
}

/** 解析 git status --porcelain=v2 -z --branch */
function parseStatus(out: string, prefix = ''): Omit<Extract<GitStatus, { ok: true }>, 'ok' | 'hasCommits'> {
  const res = { branch: null as string | null, detached: false, upstream: null as string | null, ahead: 0, behind: 0, staged: [] as GitFile[], changes: [] as GitFile[], conflicts: [] as GitFile[] }
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]
    if (!line) continue
    const kind = line[0]
    if (kind === '#') {
      const [, key, ...rest] = line.split(' ')
      const val = rest.join(' ')
      if (key === 'branch.head') {
        if (val === '(detached)') res.detached = true
        else res.branch = val
      } else if (key === 'branch.upstream') res.upstream = val
      else if (key === 'branch.ab') {
        const m = /\+(\d+) -(\d+)/.exec(val)
        if (m) {
          res.ahead = Number(m[1])
          res.behind = Number(m[2])
        }
      }
    } else if (kind === '1' || kind === '2') {
      const f = line.split(' ')
      const xy = f[1]
      // 1 XY sub mH mI mW hH hI path；2 XY sub mH mI mW hH hI Xscore path\0origPath
      const p = fromRepo(f.slice(kind === '1' ? 8 : 9).join(' '), prefix)
      const orig = kind === '2' ? parts[++i] : undefined
      const from = orig === undefined ? undefined : fromRepo(orig, prefix)
      if (xy[0] !== '.') res.staged.push({ path: p, status: xy[0], from: xy[0] === 'R' || xy[0] === 'C' ? from : undefined })
      if (xy[1] !== '.') res.changes.push({ path: p, status: xy[1] })
    } else if (kind === 'u') {
      res.conflicts.push({ path: fromRepo(line.split(' ').slice(10).join(' '), prefix), status: '!' })
    } else if (kind === '?') {
      res.changes.push({ path: fromRepo(line.slice(2), prefix), status: 'U' })
    }
  }
  const byPath = (a: GitFile, b: GitFile) => a.path.localeCompare(b.path)
  res.staged.sort(byPath)
  res.changes.sort(byPath)
  res.conflicts.sort(byPath)
  return res
}

async function currentRemote(root: string): Promise<string | null> {
  const out = await git(root, ['remote'])
  const remotes = out.split(/\r?\n/).filter(Boolean)
  return remotes.includes('origin') ? 'origin' : (remotes[0] ?? null)
}

async function runOp(root: string, op: GitOp): Promise<void> {
  const NET = { timeout: 5 * 60_000 }
  switch (op) {
    case 'fetch':
      await git(root, ['fetch', '--all', '--prune'], NET)
      return
    case 'pull':
      await git(root, ['pull'], NET)
      return
    case 'push': {
      const st = parseStatus(await git(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=no']))
      if (st.upstream) await git(root, ['push'], NET)
      else {
        if (!st.branch) throw new Error(tm('当前不在任何分支上'))
        const remote = await currentRemote(root)
        if (!remote) throw new Error(tm('仓库没有配置远程仓库'))
        await git(root, ['push', '-u', remote, st.branch], NET)
      }
      return
    }
    case 'sync':
      await git(root, ['pull'], NET)
      await runOp(root, 'push')
      return
    case 'undoCommit':
      await git(root, ['reset', '--soft', 'HEAD~1'])
      return
    case 'stash':
      await git(root, ['stash', 'push', '--include-untracked'])
      return
    case 'stashPop':
      await git(root, ['stash', 'pop'])
      return
  }
}

export function registerGitIpc(): void {
  ipcMain.handle('git:log', async (_e, root: string, limit: number): Promise<GitLog> => {
    // 目录不存在时 execFile 也报 ENOENT，先排除掉，免得误报“没装 git”
    if (!existsSync(root)) return { ok: false, reason: 'error', message: tm('找不到文件夹 {0}', root) }
    try {
      await git(root, ['rev-parse', '--is-inside-work-tree'])
    } catch (e) {
      const msg = String((e as { stderr?: string }).stderr ?? '')
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'no-git' }
      return { ok: false, reason: 'not-repo', message: msg.trim() }
    }
    try {
      const n = Math.max(1, Math.min(5000, limit | 0))
      const out = await git(root, ['log', '--all', '--date-order', `-n${n}`, `--format=%H${FS}%P${FS}%an${FS}%ae${FS}%at${FS}%D${FS}%s${RS}`])
      const commits: GitCommit[] = out
        .split(RS)
        .map((r) => r.replace(/^\s+/, ''))
        .filter(Boolean)
        .map((r) => {
          const [hash, parents, author, email, time, refs, subject] = r.split(FS)
          return {
            hash,
            parents: parents ? parents.split(' ') : [],
            author,
            email,
            time: Number(time) * 1000,
            refs: refs ? refs.split(', ').filter(Boolean) : [],
            subject: subject ?? ''
          }
        })
      return { ok: true, commits }
    } catch (e) {
      // 空仓库（还没有提交）时 git log 会报错
      const msg = String((e as { stderr?: string }).stderr ?? '')
      if (/does not have any commits|bad default revision/i.test(msg)) return { ok: true, commits: [] }
      return { ok: false, reason: 'error', message: msg.trim() || String(e) }
    }
  })

  ipcMain.handle('git:changes', async (_e, root: string, hash: string): Promise<GitChange[]> => {
    if (!/^[0-9a-f]{7,40}$/i.test(hash)) throw new Error(tm('无效的提交'))
    const [out, prefix] = await Promise.all([git(root, ['show', '--name-status', '--format=', '-M', '--first-parent', hash]), repoPrefix(root)])
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [status, ...paths] = line.split('\t').map((x, i) => (i ? fromRepo(x, prefix) : x))
        return { status: status[0], path: paths[paths.length - 1], from: paths.length > 1 ? paths[0] : undefined }
      })
  })

  ipcMain.handle('git:status', async (_e, root: string): Promise<GitStatus> => {
    if (!existsSync(root)) return { ok: false, reason: 'error', message: tm('找不到文件夹 {0}', root) }
    try {
      // 只列打开的文件夹里的改动（打开的是仓库的子文件夹时，外面的改动不显示）
      const out = await git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--', '.'])
      const prefix = await repoPrefix(root)
      const st = parseStatus(out, prefix)
      if (prefix) {
        // 提交的是整个暂存区：文件夹外面已暂存的（和冲突的）文件也要列出来，否则会在不知情的情况下一起提交
        const all = parseStatus(await git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=no']), prefix)
        st.staged = all.staged
        st.conflicts = all.conflicts
      }
      return { ok: true, hasCommits: await hasCommits(root), ...st }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'no-git' }
      const msg = String((e as { stderr?: string }).stderr ?? '')
      if (/not a git repository/i.test(msg)) return { ok: false, reason: 'not-repo' }
      return { ok: false, reason: 'error', message: msg.trim() || String(e) }
    }
  })

  ipcMain.handle('git:init', async (_e, root: string) => {
    try {
      await git(root, ['init'])
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:stage', async (_e, root: string, paths: string[] | null) => {
    try {
      // “全部”只针对打开的文件夹（和列表里显示的一致）
      if (paths === null) await git(root, ['add', '-A', '--', '.'])
      else await inChunks(root, ['add', '-A'], checkPaths(paths))
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:unstage', async (_e, root: string, paths: string[] | null) => {
    try {
      const head = await hasCommits(root)
      if (paths === null) {
        // 列表里有文件夹外面的已暂存文件，所以是整个暂存区
        if (head) await git(root, ['reset', '-q', 'HEAD'])
        else await git(root, ['rm', '-r', '-q', '--cached', '.'])
      } else if (head) await inChunks(root, ['reset', '-q', 'HEAD'], checkPaths(paths))
      else await inChunks(root, ['rm', '-r', '-q', '--cached'], checkPaths(paths))
    } catch (e) {
      throw gitError(e)
    }
  })

  /** 放弃工作区的修改；未跟踪的文件移到回收站（可以找回） */
  ipcMain.handle('git:discard', async (_e, root: string, tracked: string[], untracked: string[]) => {
    try {
      if (tracked.length) await inChunks(root, ['checkout', '-q'], checkPaths(tracked))
      const base = path.resolve(root)
      for (const p of checkPaths(untracked)) {
        const full = path.resolve(base, p)
        // 必须在打开的文件夹里面：只比前缀的话 C:\proj2 也会被当成在 C:\proj 下面
        const rel = path.relative(base, full)
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
        await shell.trashItem(full)
      }
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:commit', async (_e, root: string, message: string, opts: { amend?: boolean } = {}) => {
    const args = ['commit', '--quiet']
    if (opts.amend) args.push('--amend')
    if (message.trim()) args.push('-m', message)
    else if (opts.amend) args.push('--no-edit')
    else throw new Error(tm('请输入提交信息'))
    try {
      await git(root, args)
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:run', async (_e, root: string, op: GitOp) => {
    try {
      await runOp(root, op)
    } catch (e) {
      throw gitError(e)
    }
  })

  /** 某个版本里的文件内容：ref 为 'HEAD'、提交 hash、hash^，或 ':'（暂存区）。不存在时返回空字符串 */
  ipcMain.handle('git:show', async (_e, root: string, ref: string, file: string): Promise<string> => {
    if (!/^(HEAD|:|[0-9a-f]{7,40}\^?)$/i.test(ref) || file.startsWith('-')) throw new Error('invalid ref')
    try {
      // ./ 开头表示相对当前目录（打开的是仓库的子文件夹时，file 是相对这个子文件夹的）
      // 和打开文件时一样识别编码（UTF-8 / GBK），否则 GBK 文件的对比全是乱码
      return decodeText(await gitRaw(root, ['show', ref === ':' ? `:./${file}` : `${ref}:./${file}`])).text
    } catch {
      return ''
    }
  })

  /** 改动的统一 diff（AI 生成提交信息、代码审查用）；staged 为 true 时只看暂存区。太长时截断 */
  ipcMain.handle('git:diff', async (_e, root: string, staged: boolean): Promise<string> => {
    try {
      const out = decodeLines(await gitRaw(root, ['diff', ...(staged ? ['--cached'] : []), '--no-color', '--no-ext-diff', '-U3', '--relative']))
      return out.length > 200_000 ? out.slice(0, 200_000) + '\n… (diff truncated)' : out
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:lastMessage', async (_e, root: string): Promise<string> => {
    try {
      return (await git(root, ['log', '-1', '--format=%B'])).trim()
    } catch {
      return ''
    }
  })

  ipcMain.handle('git:branches', async (_e, root: string): Promise<GitBranch[]> => {
    try {
      const out = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(HEAD)', 'refs/heads', 'refs/remotes'])
      return out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => {
          const [ref, head] = l.split('\t')
          const remote = ref.startsWith('refs/remotes/')
          return { name: ref.replace(/^refs\/(heads|remotes)\//, ''), current: head === '*', remote }
        })
        .filter((b) => !(b.remote && b.name.endsWith('/HEAD')))
    } catch (e) {
      throw gitError(e)
    }
  })

  ipcMain.handle('git:checkout', async (_e, root: string, name: string, opts: { create?: boolean; remote?: boolean } = {}) => {
    if (!name || name.startsWith('-') || /[\s~^:?*[\\]/.test(name)) throw new Error(tm('无效的分支名'))
    try {
      if (opts.create) await git(root, ['checkout', '-q', '-b', name])
      else if (opts.remote) {
        // 远程分支：有同名本地分支就切过去，没有就新建跟踪分支
        const local = name.slice(name.indexOf('/') + 1)
        const exists = await git(root, ['rev-parse', '--verify', '-q', `refs/heads/${local}`]).then(
          () => true,
          () => false
        )
        if (exists) await git(root, ['checkout', '-q', local])
        else await git(root, ['checkout', '-q', '--track', name])
      } else await git(root, ['checkout', '-q', name])
    } catch (e) {
      throw gitError(e)
    }
  })
}
