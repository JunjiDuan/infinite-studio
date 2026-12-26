import { readdirSync } from 'node:fs'
import path from 'node:path'

/** 不管在哪里都忽略的目录（搜索、文件列表、索引、文件监听都不看） */
const ALWAYS = new Set(['.git', 'node_modules', '.next', '.venv', 'venv', '__pycache__', '.idea', '.vs'])
/** 可能是构建产物、也可能是普通源码目录的名字：旁边有项目文件时才当构建产物 */
const OUTPUT = new Set(['dist', 'out', 'release', 'target'])
const PROJECT_FILE =
  /^(package\.json|tsconfig.*\.json|Cargo\.toml|pom\.xml|(build|settings)\.gradle(\.kts)?|build\.sbt|CMakeLists\.txt|Makefile|meson\.build|go\.mod|pyproject\.toml|setup\.py|composer\.json|\.idea)$|\.(csproj|fsproj|vcxproj|sln|slnx|iml)$/i

/** 给出一个目录的全部条目名，返回“这个条目要不要忽略”的判断函数 */
export function ignoreFilter(names: string[]): (name: string) => boolean {
  let project: boolean | undefined
  return (name) => ALWAYS.has(name) || (OUTPUT.has(name) && (project ??= names.some((n) => PROJECT_FILE.test(n))))
}

/** 目录里有没有项目文件：文件监听的回调很频繁，结果缓存几秒 */
const projectDirs = new Map<string, { at: number; yes: boolean }>()
function isProjectDir(dir: string): boolean {
  const hit = projectDirs.get(dir)
  if (hit && Date.now() - hit.at < 5000) return hit.yes
  let yes = false
  try {
    yes = readdirSync(dir).some((n) => PROJECT_FILE.test(n))
  } catch {
    /* 目录已经不在了 */
  }
  if (projectDirs.size > 500) projectDirs.clear()
  projectDirs.set(dir, { at: Date.now(), yes })
  return yes
}

/** root 下的相对路径是否在被忽略的目录里 */
export function isIgnoredPath(root: string, rel: string): boolean {
  const segs = rel.split(/[\\/]/)
  return segs.some((s, i) => ALWAYS.has(s) || (OUTPUT.has(s) && isProjectDir(path.join(root, ...segs.slice(0, i)))))
}
