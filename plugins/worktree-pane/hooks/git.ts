// Pure git plumbing for worktree-pane: the argv each read runs, the parsers for
// their output, and the small formatting helpers. No engine calls here, so the
// tests run it as is. parseWorktrees, fit and basename are adapted from
// git-sidebar (davila7/claude-code-templates, MIT); see LICENSE.

import type { ChangedFile, CommitRow, SortKey, WorktreeRow } from '../types'

export type { ChangedFile }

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
 * Inherited variables that would point git at another repository, index or work tree, carry
 * `-c` settings from the caller, or change how a path or a diff is read: removed from every
 * git child. GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM stay: they name the person's own config
 * files, as ~/.gitconfig does.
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
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
  'GIT_DIFF_OPTS',
  'GIT_EXTERNAL_DIFF',
  'GIT_ATTR_SOURCE',
  'GIT_CONFIG',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_SHALLOW_FILE',
  'GIT_REFERENCE_BACKEND',
  // a trace target is a file git appends to
  'GIT_TRACE',
  'GIT_TRACE2',
  'GIT_TRACE2_EVENT',
  'GIT_TRACE2_PERF',
  'GIT_TRACE_PACKET',
  'GIT_TRACE_PERFORMANCE',
  'GIT_TRACE_SETUP',
  'GIT_TRACE_CURL',
  'GIT_TRACE_REFS',
  'GIT_TRACE_PACK_ACCESS',
  'GIT_TRACE_SHALLOW',
  'GIT_TRACE_FSMONITOR',
  'GIT_TRACE_PACKFILE',
  'GIT_TRACE_WORKING_TREE_ENCODING',
]

/**
 * The argv that runs `git <args>` with the routing variables removed, every path taken
 * literally (a `[id]` or a leading `:` is a name, not a pattern), fsmonitor off, and a diff
 * that neither refreshes the index (that would rewrite it, and count as "used") nor drops the
 * space of an empty context line.
 */
export function gitArgv(args: readonly string[]): string[] {
  return [
    'env', ...UNSET.flatMap(name => ['-u', name]),
    'git', '--literal-pathspecs',
    '-c', 'core.fsmonitor=false',
    // diff headers spelled one way, whatever the user's setting: diffHeaders matches them
    '-c', 'core.quotePath=true',
    '-c', 'diff.autoRefreshIndex=false',
    '-c', 'diff.suppressBlankEmpty=false',
    // a root commit shows its files, whatever the user's log.showRoot says
    '-c', 'log.showRoot=true',
    ...args,
  ]
}

/**
 * No colour, helper programs, textconv drivers, submodule log or order file; whole paths with
 * the usual a/ b/ prefixes (the headers diffSections matches); 3 lines of context.
 */
const SAFE_DIFF = [
  '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--submodule=short', '--ignore-submodules=none', '-O/dev/null',
  '--src-prefix=a/', '--dst-prefix=b/', '-U3', '--inter-hunk-context=0',
]

/**
 * A working-tree file against `base` (HEAD, or the empty tree before the first commit), staged
 * and unstaged together. A rename pairs with `-M`; a copy's source is usually unchanged, which
 * only `--find-copies-harder` looks at.
 */
export function worktreeDiffArgs(base: string, path: string, oldPath: string | null, code = ''): string[] {
  const pairing = !oldPath ? ['--no-renames'] : code.includes('C') ? ['-C', '--find-copies-harder'] : ['-M']
  return ['diff', base, ...SAFE_DIFF, ...pairing, '--', ...(oldPath ? [oldPath] : []), path]
}

/**
 * An untracked file as one added hunk (exits 1 when there is a difference, as --no-index does).
 * A relative path gets `./`, which keeps a file named `-` from being read as standard input;
 * an absolute one (where the pane's check landed) is taken as it is.
 */
export function untrackedDiffArgs(path: string): string[] {
  return ['diff', '--no-index', ...SAFE_DIFF, '--', '/dev/null', path.startsWith('/') ? path : `./${path}`]
}

/** One file's change in a commit, against its first parent for a merge. */
export function commitDiffArgs(sha: string, path: string, oldPath: string | null): string[] {
  return ['show', ...SAFE_DIFF, '--no-show-signature', '--diff-merges=first-parent', oldPath ? '-M' : '--no-renames', '--format=', sha, '--', ...(oldPath ? [oldPath] : []), path]
}

/**
 * A file as a revision stores it, raw: `rev` '' is the index (stage 0, spelled out, so a file
 * named `2:notes` is never read as stage 2 of `notes`).
 */
export function blobArgs(rev: string, path: string): string[] {
  // `blob`, not `-p`: a gitlink or a tree at that path is an error, never pretty-printed
  return ['cat-file', 'blob', rev === '' ? `:0:${path}` : `${rev}:${path}`]
}

/**
 * Whether HEAD names anything: before the first commit it exits 1 and says nothing. (Not
 * `HEAD^{commit}`, which says the same for a HEAD naming a missing object.)
 */
export const HEAD_COMMIT = ['rev-parse', '--verify', '--quiet', 'HEAD']
/** The empty tree's id in this repository's hash, to diff against before the first commit. */
export const EMPTY_TREE = ['hash-object', '-t', 'tree', '/dev/null']

/**
 * Parses `git status --porcelain -z`: `XY path` records, NUL-ended, with a rename or copy (an R
 * or C in either column) followed by its source path. Nothing is quoted under -z.
 */
export function parseStatusZ(out: string): ChangedFile[] {
  const fields = out.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i] ?? ''
    if (entry.length < 4 || entry[2] !== ' ') continue
    const code = entry.slice(0, 2)
    const isMove = /[RC]/.test(code)
    const oldPath = isMove ? (fields[++i] ?? '') || null : null
    files.push({ code, path: entry.slice(3), oldPath })
  }
  return files
}

/** Parses `--name-status -z`: `M\0path\0`, or `R100\0old\0new\0` for a rename or copy. */
export function parseNameStatusZ(out: string): ChangedFile[] {
  const fields = out.split('\0')
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length; i++) {
    const status = fields[i] ?? ''
    if (!/^[A-Z][0-9]*$/.test(status)) continue
    const code = status.slice(0, 1)
    if (code === 'R' || code === 'C') {
      const oldPath = fields[i + 1] ?? ''
      const path = fields[i + 2] ?? ''
      i += 2
      if (oldPath && path) files.push({ code, path, oldPath })
    } else {
      const path = fields[i + 1] ?? ''
      i += 1
      if (path) files.push({ code, path, oldPath: null })
    }
  }
  return files
}

/** A changed file as `git status` shows it: `XY path`, or `XY old -> new`. */
export function statusText(file: ChangedFile): string {
  return `${file.code} ${file.oldPath ? `${file.oldPath} -> ` : ''}${file.path}`
}

/** A commit's file as `--name-status` shows it: `M  path`, or `R  old -> new`. */
export function fileText(file: ChangedFile): string {
  return `${file.code}  ${file.oldPath ? `${file.oldPath} -> ` : ''}${file.path}`
}

/**
 * A string any Text can carry on one line: every control character (C0, DEL and C1, tab and
 * newline included) as U+FFFD, which the engine would refuse a whole drawing over, and the
 * bidi marks and controls, line separators, and the invisible or blank characters that would let
 * a name read as another: the no-break and other wide or narrow spaces, the soft hyphen, U+034F,
 * the Hangul, Khmer, Mongolian and braille blanks and fillers, U+200B, U+2060-U+206F, U+FEFF,
 * the annotation marks, the shorthand and musical format controls, the variation selectors but
 * the two emoji use (U+FE0E, U+FE0F), and the tag and supplementary-selector plane
 * (U+E0000-U+E0FFF). The two joiners stay: emoji and Persian names need them.
 */
export function printable(text: string): string {
  return text.replace(
    /[\x00-\x1f\x7f-\xa0\xad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2000-\u200b\u200e\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0d\ufeff\uffa0\ufff9-\ufffb]|\ud82f[\udca0-\udca3]|\ud834[\udd73-\udd7a]|[\udb40-\udb43][\udc00-\udfff]/g,
    '\ufffd',
  )
}

/** A path as git's diff header spells it (core.quotePath on): C-quoted when it holds a quote, backslash, control or non-ASCII byte. */
export function quotedPath(path: string): string {
  if (!/["\\\x00-\x1f\x7f-\uffff]/.test(path)) return path
  const named: Record<number, string> = { 7: '\\a', 8: '\\b', 9: '\\t', 10: '\\n', 11: '\\v', 12: '\\f', 13: '\\r', 34: '\\"', 92: '\\\\' }
  let out = ''
  for (const byte of new TextEncoder().encode(path)) {
    out += named[byte] ?? (byte < 0x20 || byte >= 0x7f ? `\\${byte.toString(8).padStart(3, '0')}` : String.fromCharCode(byte))
  }
  return `"${out}"`
}

/**
 * The `diff --git` header lines a diff of this path may print. A rename's source shows as its
 * own section when git does not pair the two; a copy's source is another file, never shown.
 */
export function diffHeaders(path: string, oldPath: string | null, code = ''): string[] {
  const pair = (a: string, b: string) => `diff --git ${quotedPath(`a/${a}`)} ${quotedPath(`b/${b}`)}`
  if (!oldPath) return [pair(path, path)]
  return code.includes('C') ? [pair(oldPath, path), pair(path, path)] : [pair(oldPath, path), pair(path, path), pair(oldPath, oldPath)]
}

/** The diff with only the sections under one of `headers` (all of it when null). */
export function diffSections(diff: string, headers: readonly string[] | null): string {
  if (headers === null) return diff
  const out: string[] = []
  let isWanted = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff ')) isWanted = headers.includes(line)
    if (isWanted) out.push(line)
  }
  return out.join('\n')
}

/** What the change is, in words: `modified`, `added`, `renamed from x`, … */
export function changeWord(file: ChangedFile): string {
  const code = file.code.trim()
  if (code === '') return 'no longer changed'
  if (code === '??') return 'untracked'
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflicted'
  if (code.includes('R')) return `renamed from ${file.oldPath ?? '?'}`
  if (code.includes('C')) return `copied from ${file.oldPath ?? '?'}`
  if (code.includes('D')) return 'deleted'
  if (code.includes('A')) return 'added'
  if (code.includes('T')) return 'type changed'
  return 'modified'
}

/**
 * Text the Code element can draw: CRLF as LF, every control character but tab and newline (C1
 * too) as U+FFFD, and the bidi controls and line separators that would make code read other
 * than it runs ("Trojan Source") as U+FFFD too.
 */
export function drawable(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '\ufffd')
}

/**
 * What a string costs in a drawing, which the engine measures serialized: a quote, backslash,
 * tab or newline is written as two characters.
 */
export function drawCost(text: string): number {
  // a quote, backslash and the named escapes (\b \f \n \r \t) take two; any other C0 control six (\u0001)
  const two = text.match(/["\\\x08\x0c\n\r\t]/g)?.length ?? 0
  const six = text.match(/[\x00-\x07\x0b\x0e-\x1f]/g)?.length ?? 0
  return text.length + two + 5 * six
}

/** Whether a hunk holds as many old and new lines as its `@@ -a,b +c,d @@` header says: a cut one does not. */
function isWholeHunk(lines: readonly string[]): boolean {
  const m = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[0] ?? '')
  if (!m) return false
  let old = 0
  let now = 0
  for (const line of lines.slice(1)) {
    if (line.startsWith('\\')) continue
    if (line.startsWith('-')) old += 1
    else if (line.startsWith('+')) now += 1
    else {
      old += 1
      now += 1
    }
  }
  return old === Number(m[1] ?? 1) && now === Number(m[2] ?? 1)
}

/**
 * A diff's hunks alone: every file header (`diff --git` up to the next `@@`) is left out, so a
 * type change or an unpaired rename, which git prints as two sections, still reads as hunks.
 * With `headers`, only the sections under one of those `diff --git` lines count: a pathspec
 * also matches what lies under a folder of that name. Whole hunks only, within `maxCost`
 * (drawCost) and `maxLines`, and only hunks whose lines match their header: a hunk cut in two
 * would not parse. `shown` 0 means even the first is too large. Null with no hunk.
 */
export function diffHunks(
  diff: string,
  maxCost: number,
  maxLines: number,
  headers: readonly string[] | null = null,
  isCutShort = false,
): { source: string; hunks: number; shown: number } | null {
  const hunks: string[][] = []
  let hunk: string[] | null = null
  let isWanted = headers === null
  for (const line of diff.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('diff ')) {
      hunk = null
      isWanted = headers === null || headers.includes(line)
    } else if (line.startsWith('@@ ')) {
      hunk = isWanted ? [line] : null
      if (hunk) hunks.push(hunk)
    } else if (hunk) {
      hunk.push(line)
    }
  }
  // a hunk whose lines do not add up was cut short: it and everything after it are left out.
  // Output cut inside the wanted section with every hunk adding up was cut inside the last
  // hunk's last line (a line that still counts as one): that hunk goes. `isCutShort` is for
  // the caller to say only when the cut fell in this section.
  const whole = hunks.findIndex(lines => !isWholeHunk(lines))
  if (whole >= 0) hunks.length = whole
  else if (isCutShort) hunks.pop()
  if (hunks.length === 0) return null
  const kept: string[] = []
  let cost = 0
  let lines = 0
  for (const lines_ of hunks) {
    const text = lines_.join('\n')
    // the newline joining two hunks is drawn as two characters
    const next = cost + (kept.length > 0 ? 2 : 0) + drawCost(text)
    if (next > maxCost || lines + lines_.length > maxLines) break
    kept.push(text)
    cost = next
    lines += lines_.length
  }
  return { source: kept.join('\n'), hunks: hunks.length, shown: kept.length }
}

/**
 * The text cut to whole lines within `maxCost` (drawCost) and `maxLines`. When even the first
 * line does not fit (a minified file), its start is kept instead and `isLineCut` says so.
 */
export function cutLines(text: string, maxCost: number, maxLines: number): { source: string; lines: number; shown: number; isLineCut: boolean } {
  const all = text.replace(/\n$/, '').split('\n')
  const kept: string[] = []
  let cost = 0
  for (const line of all) {
    const next = cost + (kept.length > 0 ? 2 : 0) + drawCost(line)
    if (kept.length >= maxLines || next > maxCost) break
    kept.push(line)
    cost = next
  }
  if (kept.length === 0 && maxLines > 0) {
    const first = all[0] ?? ''
    let end = 0
    for (let c = 0; end < first.length; end++) {
      c += drawCost(first[end] ?? '')
      if (c > maxCost) break
    }
    // never end on the first half of a surrogate pair
    if (end > 0 && /[\ud800-\udbff]/.test(first[end - 1] ?? '')) end -= 1
    return { source: first.slice(0, end), lines: all.length, shown: 1, isLineCut: true }
  }
  return { source: kept.join('\n'), lines: all.length, shown: kept.length, isLineCut: false }
}

/** Whether the folder is a bare repository, then the absolute common git dir. */
export const REPO_INFO = ['rev-parse', '--is-bare-repository', '--path-format=absolute', '--git-common-dir']
export const TOPLEVEL = ['rev-parse', '--show-toplevel']
/** The session worktree's own git dir: the common dir itself in the main checkout. */
export const GIT_DIR = ['rev-parse', '--path-format=absolute', '--git-dir']
export const WORKTREES = ['worktree', 'list', '--porcelain', '-z']
/** Every untracked file and every submodule change counts, whatever status.showUntrackedFiles or a submodule's ignore setting says. */
export const STATUS = ['status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none']

/** Commit time and subject of each HEAD, one process for all; unknown SHAs are skipped. */
export function headsArgs(shas: readonly string[]): string[] {
  return ['log', '--no-walk=unsorted', '--ignore-missing', '--no-show-signature', '--encoding=UTF-8', '--format=%H%x09%ct%x09%s', ...shas, '--']
}

/** `<behind>\t<ahead>` of a worktree's HEAD commit against a local branch. */
export function aheadBehindArgs(base: string, head: string): string[] {
  return ['rev-list', '--left-right', '--count', `refs/heads/${base}...${head}`, '--']
}

/** Commits on a worktree's HEAD that the base branch does not have, newest first. */
export function sinceBaseArgs(base: string, head: string, count = 20): string[] {
  // the full id: an abbreviation can also name a ref, or grow ambiguous; the pane shows its first 7
  return ['log', `-n${count}`, '--no-show-signature', '--encoding=UTF-8', '--format=%H%x09%ct%x09%s', `refs/heads/${base}..${head}`, '--']
}

/** The files one commit touched, against its first parent for a merge. */
export function commitFilesArgs(sha: string): string[] {
  return ['show', '--no-color', '--no-show-signature', '--diff-merges=first-parent', '--no-relative', '--ignore-submodules=none', '-O/dev/null', '-M', '--name-status', '-z', '--format=', sha, '--']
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
export const oneLine = (out: string) => out.replace(/\n$/, '')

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
