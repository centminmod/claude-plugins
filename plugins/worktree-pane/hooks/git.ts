// Pure git plumbing for worktree-pane: the argv each read runs, the parsers for
// their output, and the small formatting helpers. No engine calls here, so the
// tests run it as is. parseWorktrees, fit and basename are adapted from
// git-sidebar (davila7/claude-code-templates, MIT); see LICENSE.

import type { CommitRow, SortKey, WorktreeRow } from '../types'

/** One record of `git worktree list --porcelain -z`. */
export type WorktreeEntry = {
  path: string
  head: string
  /** short branch name; absent when detached or bare */
  branch?: string
  bare: boolean
  locked: boolean
  prunable: boolean
}

/**
 * Inherited variables that would point git at another repository, index or work tree, or
 * carry `-c` settings from the caller: removed from every git child.
 */
const UNSET = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
]

/** The argv that runs `git <args>` with the routing variables removed and fsmonitor off. */
export function gitArgv(args: readonly string[]): string[] {
  return ['env', ...UNSET.flatMap(name => ['-u', name]), 'git', '-c', 'core.fsmonitor=false', ...args]
}

/** Whether the folder is a bare repository, then the absolute common git dir. */
export const REPO_INFO = ['rev-parse', '--is-bare-repository', '--path-format=absolute', '--git-common-dir']
export const TOPLEVEL = ['rev-parse', '--show-toplevel']
/** The session worktree's own git dir: the common dir itself in the main checkout. */
export const GIT_DIR = ['rev-parse', '--path-format=absolute', '--git-dir']
export const WORKTREES = ['worktree', 'list', '--porcelain', '-z']
/** Every untracked file counts, whatever status.showUntrackedFiles says. */
export const STATUS = ['status', '--porcelain', '--untracked-files=all']

/** Commit time and subject of each HEAD, one process for all; unknown SHAs are skipped. */
export function headsArgs(shas: readonly string[]): string[] {
  return ['log', '--no-walk=unsorted', '--ignore-missing', '--no-show-signature', '--format=%H%x09%ct%x09%s', ...shas, '--']
}

/** `<behind>\t<ahead>` of a worktree's HEAD commit against a local branch. */
export function aheadBehindArgs(base: string, head: string): string[] {
  return ['rev-list', '--left-right', '--count', `refs/heads/${base}...${head}`, '--']
}

/** Commits on a worktree's HEAD that the base branch does not have, newest first. */
export function sinceBaseArgs(base: string, head: string, count = 20): string[] {
  return ['log', `-n${count}`, '--no-show-signature', '--format=%h%x09%ct%x09%s', `refs/heads/${base}..${head}`, '--']
}

/** The files one commit touched, against its first parent for a merge. */
export function commitFilesArgs(sha: string): string[] {
  return ['show', '--no-color', '--no-show-signature', '--diff-merges=first-parent', '--name-status', '--format=', sha, '--']
}

const stripHeads = (ref: string) => ref.replace(/^refs\/heads\//, '')

/** Parses `git worktree list --porcelain -z`: NUL-separated fields, an empty field ends a record. */
export function parseWorktrees(out: string): WorktreeEntry[] {
  const list: WorktreeEntry[] = []
  let wt: WorktreeEntry | null = null
  for (const field of out.split('\0')) {
    if (field === '') {
      if (wt) list.push(wt)
      wt = null
    } else if (field.startsWith('worktree ')) {
      if (wt) list.push(wt)
      wt = { path: field.slice('worktree '.length), head: '', bare: false, locked: false, prunable: false }
    } else if (wt) {
      if (field.startsWith('HEAD ')) wt.head = field.slice(5)
      else if (field.startsWith('branch ')) wt.branch = stripHeads(field.slice(7))
      else if (field === 'bare') wt.bare = true
      else if (field === 'locked' || field.startsWith('locked ')) wt.locked = true
      else if (field === 'prunable' || field.startsWith('prunable ')) wt.prunable = true
    }
  }
  if (wt) list.push(wt)
  return list
}

/** One value printed on one line: the output without its final newline. */
export const oneLine = (out: string) => out.replace(/\r?\n$/, '')

/** Parses REPO_INFO's output; null when it is not a flag and a path. */
export function parseRepoInfo(out: string): { isBare: boolean; commonDir: string } | null {
  const cut = out.indexOf('\n')
  if (cut < 0) return null
  const flag = out.slice(0, cut).trim()
  const commonDir = oneLine(out.slice(cut + 1))
  if ((flag !== 'true' && flag !== 'false') || commonDir === '') return null
  return { isBare: flag === 'true', commonDir }
}

const SHA = /^[0-9a-f]{4,64}$/
const SECONDS = /^\d+$/

/** Parses `headsArgs` output into sha -> { atMs, subject }; other lines are ignored. */
export function parseHeads(out: string): Map<string, { atMs: number; subject: string }> {
  const heads = new Map<string, { atMs: number; subject: string }>()
  for (const line of out.split('\n')) {
    const [sha = '', at = '', ...rest] = line.replace(/\r$/, '').split('\t')
    if (SHA.test(sha) && SECONDS.test(at)) heads.set(sha, { atMs: Number(at) * 1000, subject: rest.join('\t') })
  }
  return heads
}

/** Parses `sinceBaseArgs` output; lines that are not a commit (a signature note) are ignored. */
export function parseCommits(out: string): CommitRow[] {
  const commits: CommitRow[] = []
  for (const line of out.split('\n')) {
    const [sha = '', at = '', ...rest] = line.replace(/\r$/, '').split('\t')
    if (SHA.test(sha) && SECONDS.test(at)) commits.push({ sha, atMs: Number(at) * 1000, subject: rest.join('\t') })
  }
  return commits
}

/** Parses the rev-list count; null when it is not two counts. */
export function parseAheadBehind(out: string): { behind: number; ahead: number } | null {
  const match = /^(\d+)\s+(\d+)\s*$/.exec(out.trim())
  return match ? { behind: Number(match[1]), ahead: Number(match[2]) } : null
}

/** Non-empty lines of `git status --porcelain`. */
export function statusLines(out: string): string[] {
  return out
    .split('\n')
    .map(line => line.replace(/\r$/, ''))
    .filter(line => line.trim() !== '')
}

/** `--name-status` lines (`M\tpath`, `R100\told\tnew`); anything else is dropped. */
export function fileLines(out: string): string[] {
  return statusLines(out).filter(line => /^[A-Z][0-9]*\t/.test(line))
}

const isAbsolute = (path: string) => path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)

/** `rel` against the folder `base`, `.` and `..` folded; an absolute `rel` stands alone. */
export function resolvePath(base: string, rel: string): string {
  if (isAbsolute(rel) && !rel.startsWith('/')) return rel
  const out: string[] = []
  for (const part of (rel.startsWith('/') ? rel : `${base}/${rel}`).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

/** The admin dir a linked worktree's `.git` file points to, absolute. */
export function gitdirOf(dotGit: string, worktreePath: string): string | null {
  const match = /^gitdir: ?(.*?)\r?$/m.exec(dotGit)
  const dir = match?.[1]
  if (!dir) return null
  return isAbsolute(dir) && !dir.startsWith('/') ? dir : resolvePath(worktreePath, dir)
}

/**
 * The worktree an admin dir belongs to, from its `gitdir` file (the path of the
 * worktree's `.git` file, relative to the admin dir under worktree.useRelativePaths).
 * It is there even when the checkout is gone.
 */
export function worktreeOfAdmin(gitdirFile: string, adminDir: string): string | null {
  const target = oneLine(gitdirFile).replace(/\r$/, '')
  if (!target) return null
  return resolvePath(adminDir, target).replace(/\/\.git$/, '')
}

/**
 * Which listed worktree the session is in: a match on the listed path or its real path;
 * else, on a case-insensitive volume, the one row that matches ignoring case; else -1.
 */
export function findHere(paths: readonly string[], reals: readonly string[], root: string, rootReal: string): number {
  const exact = paths.findIndex((p, i) => samePath(p, root) || samePath(reals[i], rootReal))
  if (exact >= 0) return exact
  const fold = (p: string) => p.replace(/\/+$/, '').toLowerCase()
  const hits = paths.flatMap((p, i) =>
    fold(p) === fold(root) || fold(reals[i] ?? p) === fold(rootReal) ? [i] : [],
  )
  return hits.length === 1 ? (hits[0] ?? -1) : -1
}

/** The first `"cwd"` a transcript records, or null when none is in the text read. */
export function firstCwd(text: string): string | null {
  const match = /"cwd":("(?:[^"\\]|\\.)*")/.exec(text)
  if (!match?.[1]) return null
  try {
    const cwd: unknown = JSON.parse(match[1])
    return typeof cwd === 'string' ? cwd : null
  } catch {
    return null
  }
}

/**
 * The folder name Claude Code keeps a working directory's transcripts under in
 * `~/.claude/projects`: every character outside [a-zA-Z0-9] becomes `-`. Claude Code
 * shortens a name past 200 characters to its first 200 plus `-` and a hash; `longProjectDir`
 * finds that one.
 */
export function projectDirName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-')
}

/** The one folder whose name is the name's first 200 characters, `-` and a suffix; null if not one. */
export function longProjectDir(name: string, folders: readonly string[]): string | null {
  const prefix = `${name.slice(0, 200)}-`
  const hits = folders.filter(folder => folder.startsWith(prefix))
  return hits.length === 1 ? (hits[0] ?? null) : null
}

/** The latest of the given times, ignoring unknowns; null when none is known. */
export function latest(times: readonly (number | null | undefined)[]): number | null {
  let best: number | null = null
  for (const t of times) {
    if (typeof t === 'number' && Number.isFinite(t) && t > 0 && (best === null || t > best)) best = t
  }
  return best
}

/** A path's parts; `\` separates only in a Windows path (`C:\…`). */
function partsOf(path: string): string[] {
  const parts = /^[A-Za-z]:\\/.test(path) ? path.split(/[\\/]/) : path.split('/')
  return parts.filter(part => part !== '')
}

export function basename(path: string): string {
  return partsOf(path).at(-1) ?? path
}

/**
 * Display names: the folder name, with as many parent folders as it takes to tell two
 * apart (`app (repo)`, `app (b/wt)`).
 */
export function displayNames(paths: readonly string[]): string[] {
  const parts = paths.map(partsOf)
  const depth = paths.map(() => 1)
  const label = (i: number) => {
    const ps = parts[i] ?? []
    const name = ps.at(-1) ?? paths[i] ?? ''
    const d = depth[i] ?? 1
    return d <= 1 ? name : `${name} (${ps.slice(-d, -1).join('/')})`
  }
  for (let round = 0; round < 64; round++) {
    const labels = paths.map((_, i) => label(i))
    const counts = new Map<string, number>()
    for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1)
    let isChanged = false
    labels.forEach((l, i) => {
      if ((counts.get(l) ?? 0) > 1 && (depth[i] ?? 1) < (parts[i]?.length ?? 0)) {
        depth[i] = (depth[i] ?? 1) + 1
        isChanged = true
      }
    })
    if (!isChanged) break
  }
  return paths.map((_, i) => label(i))
}

/** Paths compare equal across trailing separators. */
export function samePath(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false
  const trim = (p: string) => (/^[A-Za-z]:\\/.test(p) ? p.replace(/[\\/]+$/, '') : p.replace(/\/+$/, ''))
  return trim(a) === trim(b)
}

const byName = (a: WorktreeRow, b: WorktreeRow) => a.name.localeCompare(b.name)

/** Newest first; an unknown time sorts last. */
const byTime = (pick: (w: WorktreeRow) => number | null) => (a: WorktreeRow, b: WorktreeRow) =>
  (pick(b) ?? -1) - (pick(a) ?? -1) || byName(a, b)

/** The main worktree stays first; the linked ones follow in the chosen order. */
export function sortWorktrees(rows: readonly WorktreeRow[], key: SortKey): WorktreeRow[] {
  const compare = key === 'name' ? byName : byTime(key === 'commit' ? w => w.commitMs : w => w.usedMs)
  const main = rows.filter(w => w.isMain)
  const linked = rows.filter(w => !w.isMain).sort(compare)
  return [...main, ...linked]
}

export function isSortKey(value: unknown): value is SortKey {
  return value === 'used' || value === 'commit' || value === 'name'
}

/** A short age: `now`, `5m`, `3h`, `2d`, `5w`, `4mo`, `2y`; `?` when unknown. */
export function age(atMs: number | null, nowMs: number): string {
  if (atMs === null) return '?'
  const minutes = Math.max(0, Math.floor((nowMs - atMs) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 14) return `${days}d`
  if (days < 60) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.floor(days / 30)}mo`
  return `${Math.floor(days / 365)}y`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `YYYY-MM-DD HH:MM` in the host's local time; `unknown` when null. */
export function stamp(atMs: number | null): string {
  if (atMs === null) return 'unknown'
  const d = new Date(atMs)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** East Asian wide and emoji code points take two cells. */
function cellsOf(codePoint: number): number {
  const isWide =
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  return isWide ? 2 : 1
}

/** Cells the text takes. */
export function cells(text: string): number {
  let n = 0
  for (const ch of text) n += cellsOf(ch.codePointAt(0) ?? 0)
  return n
}

/** Cuts `text` to `width` cells with an ellipsis; never below 1. */
export function fit(text: string, width: number): string {
  const w = Math.max(1, Math.floor(width))
  if (cells(text) <= w) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const c = cellsOf(ch.codePointAt(0) ?? 0)
    if (used + c > w - 1) break
    out += ch
    used += c
  }
  return `${out}…`
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}
