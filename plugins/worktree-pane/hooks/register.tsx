/**
 * worktree-pane: every git worktree of the session's repository in a pane,
 * with its full name, branch, uncommitted count and two ages, sortable:
 *
 *   used    the latest of HEAD's commit, the worktree's git index file and its
 *           newest Claude Code transcript (~/.claude/projects/<encoded path>)
 *   commit  HEAD's committer time
 *
 * Above the list, the session's own worktree against the main worktree's
 * branch: ahead/behind, the commits since, and its uncommitted files. A file
 * from either list opens in place of the list as its diff or its text (read
 * from disk after a stat that refuses symlinks and paths outside the worktree,
 * or from git), until Back.
 *
 * `/worktrees` opens it, `/worktrees close` closes it. Whether the pane is up
 * is the engine's record (`$.ui.panes()`), never a flag of the mod's own. While
 * it is shown and drawing, it reads every worktree on open, on Refresh and every
 * 5 minutes; after a turn, a `/cd` or a directory change, and on the other
 * minute ticks, it re-reads only the session's own worktree. One read runs at a
 * time (./gate.ts). Git runs by argv with the inherited GIT_DIR-style variables
 * removed, literal pathspecs, fsmonitor off, optional locks and diff index
 * refresh off (neither a `git status` nor a diff of the mod's rewrites an index,
 * which would count as "used") and lazy fetching off (a partial clone never
 * fetches). Its own calls write nothing to a repository; a repository's clean
 * filters (Git LFS) still run when git compares a working-tree file.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, ProcessRunResult, Register } from 'claude-code'

import type { CommitDetail, FileView, HereInfo, Snapshot, SortKey, WorktreeRow } from '../types'
import { ReadGate } from './gate'
import type { Mode } from './gate'
import type { ChangedFile } from './git'
import {
  EMPTY_TREE,
  GIT_DIR,
  HEAD_COMMIT,
  REPO_INFO,
  STATUS,
  TOPLEVEL,
  WORKTREES,
  age,
  aheadBehindArgs,
  basename,
  blobArgs,
  changeWord,
  commitDiffArgs,
  commitFilesArgs,
  cutLines,
  diffHeaders,
  diffHunks,
  diffSections,
  drawCost,
  drawable,
  fileText,
  parseNameStatusZ,
  parseStatusZ,
  printable,
  statusText,
  untrackedDiffArgs,
  worktreeDiffArgs,
  displayNames,
  findHere,
  firstCwd,
  fit,
  gitArgv,
  gitdirOf,
  headsArgs,
  isSortKey,
  latest,
  longProjectDir,
  mapLimit,
  oneLine,
  parseAheadBehind,
  parseCommits,
  parseHeads,
  parseRepoInfo,
  parseWorktrees,
  projectDirName,
  samePath,
  sinceBaseArgs,
  sortWorktrees,
  stamp,
  worktreeOfAdmin,
} from './git'

const PANE = 'worktrees'
const COMMAND = 'worktrees'
const TITLE = 'Worktrees'
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
const GIT_TIMEOUT_MS = 10_000
const PARALLEL = 4
/** uncommitted files drawn until "… n more" is pressed */
const MAX_CHANGES = 12
/** a commit's files drawn until "… n more" is pressed */
const MAX_COMMIT_FILES = 15
/** files kept for a full list (uncommitted, or a commit's); past this the pane says how many are left out */
const MAX_LISTED_FILES = 200
const POLL_MS = 60_000
/** a poll reads every worktree this often; the ticks between read only the session's own */
const FULL_EVERY_MS = 5 * 60_000
/** a body narrower than this puts the ages on each row's second line */
const WIDE_COLUMNS = 50
/** a file preview's limits, in drawn (serialized) characters: a pane draws 100,000 in all */
const MAX_PREVIEW_CHARS = 60_000
const MAX_PREVIEW_LINES = 3_000
const MAX_READ_BYTES = 256_000
/**
 * Drawn (serialized) characters the two file lists share: a commit's list half of it, the
 * uncommitted list what the commit list leaves. The worktree rows take what the rest of the
 * drawing leaves, under the 100,000 a drawing may hold.
 */
const MAX_LISTS_COST = 45_000
/** what the whole drawing may take, a margin under the engine's 100,000 */
const MAX_DRAW_COST = 90_000

const snapshotAtom = atom({ plugin: 'worktree-pane', key: 'snapshot' } as const, null, { shape: 'snapshot-5' })
const sortAtom = atom({ plugin: 'worktree-pane', key: 'sort' } as const, 'used')
const selectedAtom = atom({ plugin: 'worktree-pane', key: 'selected' } as const, null)
const detailAtom = atom({ plugin: 'worktree-pane', key: 'commitDetail' } as const, null, { shape: 'detail-4' })
const readingAtom = atom({ plugin: 'worktree-pane', key: 'isReading' } as const, false)
const startAtom = atom({ plugin: 'worktree-pane', key: 'isStartHandled' } as const, false)
const fileAtom = atom({ plugin: 'worktree-pane', key: 'fileView' } as const, null, { shape: 'file-3' })
const allChangesAtom = atom({ plugin: 'worktree-pane', key: 'allChangesFor' } as const, null)

// Module state, reset by a reload: the reads' gate and the latest snapshot this module made
// (a dispatch's `$.state` reads are one moment against other dispatches' writes, so a read
// can miss a newer snapshot), and when the pane last drew and the last snapshot was published.
let gate: ReadGate<Snapshot> | null = null
let lastSnapshot: Snapshot | null = null
let renderedAtMs = 0
let publishedAtMs = 0
let lastPlacement = 'dock'
let commitAsk = 0
/** the commit the latest commit-list request is for */
let commitAskSha: string | null = null
let fileAsk = 0
/**
 * This load of the mod. A reload keeps the plugin state but not these counters: a file view an
 * earlier load opened (or wrote after this one closed it) is not drawn and goes at the next read.
 */
const MODULE_ID = `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`
/** which snapshot's refresh is the latest: an older one never writes over a newer one */
let refreshSeq = 0
/** how soon a refresh looks again at a file whose first read is still under way, and how often at most: a preview runs up to three git calls of GIT_TIMEOUT_MS each, and a read */
const REFRESH_RETRY_MS = 250
const REFRESH_TRIES = (3 * 10_000 + 5_000) / REFRESH_RETRY_MS

/** An error's first line, cut to 300 characters (never inside a surrogate pair): a note is one line, and a drawing has a size limit. */
const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0] ?? ''
  if (line.length <= 300) return line
  const end = /[\ud800-\udbff]/.test(line[299] ?? '') ? 299 : 300
  return `${line.slice(0, end)}…`
}

const failed = (err: unknown): ProcessRunResult => ({
  exitCode: 1,
  stdout: '',
  stderr: String(err),
  isStdoutTruncated: false,
  isStderrTruncated: false,
})

const git = ($: EngineInterface, args: readonly string[], cwd: string) =>
  $.process.run(gitArgv(args), { cwd, env: GIT_ENV, timeoutMs: GIT_TIMEOUT_MS }).catch(failed)

/**
 * git in a worktree's own top folder, never in a repository above it: a linked worktree whose
 * `.git` file went missing since the list was read is an error, not the enclosing repository.
 */
const gitAt = async ($: EngineInterface, args: readonly string[], root: string) => {
  // above where git really is (a worktree listed through a link has its real parent above it);
  // a worktree at the top of the disk has `/` above it
  const real = (await realPathOf($, root)).replace(/\/+$/, '')
  const parent = real.replace(/\/[^/]*$/, '') || '/'
  // the ceiling is a list split at ':': a parent with one in its name cannot be set, and the
  // environment's own setting, if any, stays
  const env = !parent.includes(':') ? { ...GIT_ENV, GIT_CEILING_DIRECTORIES: parent } : GIT_ENV
  return $.process.run(gitArgv(args), { cwd: root, env, timeoutMs: GIT_TIMEOUT_MS }).catch(failed)
}

/** stdout of a run that exited 0 and was not cut short; null otherwise */
const okOut = (run: ProcessRunResult) => (run.exitCode === 0 && !run.isStdoutTruncated ? run.stdout : null)

const mtimeOf = ($: EngineInterface, path: string) =>
  $.fs.stat(path).then(
    s => s.mtimeMs,
    () => null,
  )

const realPathOf = ($: EngineInterface, path: string) =>
  $.fs.stat(path, { resolve: true }).then(
    s => s.realPath ?? path,
    () => path,
  )

async function projectsDirOf($: EngineInterface): Promise<string | null> {
  const config = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  const home = await $.env.get('HOME').catch(() => undefined)
  const base = config || (home ? `${home}/.claude` : '')
  return base ? `${base.replace(/\/+$/, '')}/projects` : null
}

/** A transcript folder's `.jsonl` files, newest first; a symlinked one by its target's mtime. */
async function transcriptFiles($: EngineInterface, dir: string): Promise<{ path: string; mtimeMs: number }[]> {
  const entries = await $.fs.list(dir).catch(() => [])
  const files = await Promise.all(
    entries
      .filter(f => f.name.endsWith('.jsonl') && (f.kind === 'file' || f.isLink))
      .map(async f => ({
        path: `${dir}/${f.name}`,
        mtimeMs: f.kind === 'file' ? f.mtimeMs : ((await mtimeOf($, `${dir}/${f.name}`)) ?? 0),
      })),
  )
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/**
 * The newest transcript of this worktree that is newer than `than` (the git signals), or null.
 * Two folders whose paths differ only in punctuation share one transcript folder, so a
 * transcript whose first recorded `cwd` names another folder is passed over; one that records
 * none in its first 16 KB is taken. At most three are opened.
 */
async function newestOwnTranscript(
  $: EngineInterface,
  dir: string,
  owners: readonly string[],
  than: number | null,
): Promise<number | null> {
  const files = await transcriptFiles($, dir)
  for (const file of files.slice(0, 3)) {
    if (file.mtimeMs <= 0 || (than !== null && file.mtimeMs <= than)) return null
    const head = await $.fs.read(file.path, { length: 16_384 }).catch(() => null)
    // an unreadable transcript says nothing about whose it is
    if (head === null) continue
    const cwd = firstCwd(head)
    if (cwd === null || owners.some(owner => samePath(owner, cwd))) return file.mtimeMs
  }
  return null
}

const errorSnapshot = (readAtMs: number, error: string): Snapshot => ({
  root: '',
  isBare: false,
  worktrees: [],
  here: null,
  readAtMs,
  fullAtMs: readAtMs,
  repo: '',
  error,
  notes: [],
})

/**
 * Reads the repository. A light read re-reads only the session's own worktree and any
 * worktree whose HEAD moved, keeping the rest of `prev`; with no usable `prev` it reads all.
 */
async function readSnapshot($: EngineInterface, mode: Mode, prev: Snapshot | null): Promise<Snapshot> {
  const cwd = await $.session.cwd()
  const now = await $.clock.now()
  const fail = (error: string): Snapshot => ({ ...errorSnapshot(now, error), root: cwd })

  const infoRun = await git($, REPO_INFO, cwd)
  const info = parseRepoInfo(okOut(infoRun) ?? '')
  if (!info) return fail(firstLine(infoRun.stderr) || 'not a git repository')
  let root = cwd
  if (!info.isBare) {
    const top = await git($, TOPLEVEL, cwd)
    const topOut = okOut(top)
    if (topOut === null) return fail(firstLine(top.stderr) || 'not inside a work tree')
    root = oneLine(topOut)
  }

  const listed = await git($, WORKTREES, root)
  const listOut = okOut(listed)
  if (listOut === null) {
    return fail(listed.isStdoutTruncated ? 'git worktree list: output too long' : firstLine(listed.stderr) || 'git worktree list failed')
  }
  const all = parseWorktrees(listOut)
  const notes: string[] = []
  // git lists the main worktree first, bare or not; a bare one has no files to show
  const first = all[0]
  let mainPath = first && !first.bare ? first.path : null
  // A repository made with --separate-git-dir lists its git dir there, not the checkout, which
  // git records nowhere: only a session in that checkout (its git dir is the common dir) knows it.
  let isMainUnknown = false
  if (first && mainPath && !samePath(`${mainPath.replace(/\/+$/, '')}/.git`, info.commonDir)) {
    const ownRun = await git($, GIT_DIR, root)
    const own = okOut(ownRun)
    if (!info.isBare && own !== null && samePath(oneLine(own), info.commonDir)) mainPath = root
    else isMainUnknown = true
  }
  const entries = all
    .filter(w => !w.bare)
    .map(w => (w === first && mainPath && !isMainUnknown ? { ...w, path: mainPath } : w))

  const shas = [...new Set(entries.map(w => w.head).filter(Boolean))]
  const headsRun = shas.length > 0 ? await git($, headsArgs(shas), root) : null
  const headsOut = headsRun ? okOut(headsRun) : ''
  if (headsRun && headsOut === null) notes.push(`commit times not read: ${firstLine(headsRun.stderr) || 'git log failed'}`)
  const heads = parseHeads(headsOut ?? '')

  const projects = await projectsDirOf($)
  let projectFolders: Promise<string[]> | null = null
  const foldersOf = (dir: string) =>
    (projectFolders ??= $.fs.list(dir).then(
      list => list.map(f => f.name),
      () => [],
    ))
  const transcriptDir = async (realPath: string): Promise<string | null> => {
    if (!projects) return null
    const name = projectDirName(realPath)
    if (name.length <= 200) return `${projects}/${name}`
    const folder = longProjectDir(name, await foldersOf(projects))
    return folder ? `${projects}/${folder}` : null
  }

  const rootReal = info.isBare ? null : await realPathOf($, root)
  const reals = await mapLimit(entries, PARALLEL, w => realPathOf($, w.path))
  const hereIndex = rootReal === null ? -1 : findHere(entries.map(w => w.path), reals, root, rootReal)
  const names = displayNames(entries.map(w => w.path)).map((name, i) =>
    isMainUnknown && entries[i] === first ? `${name} (git dir; checkout unknown)` : name,
  )
  const isFull = mode === 'full' || !prev || prev.error !== null || prev.root !== root
  const kept = new Map(isFull || !prev ? [] : prev.worktrees.map(row => [row.path, row]))

  // The admin dirs under <common>/worktrees, by the worktree each belongs to: a checkout that is
  // gone keeps its admin dir, and so its index time. Read only when such a row turns up.
  let admins: Promise<Map<string, string>> | null = null
  const adminOf = async (path: string): Promise<string | null> => {
    admins ??= (async () => {
      const base = `${info.commonDir.replace(/\/+$/, '')}/worktrees`
      const map = new Map<string, string>()
      for (const dir of await $.fs.list(base).catch(() => [])) {
        if (dir.kind !== 'dir') continue
        const admin = `${base}/${dir.name}`
        const text = await $.fs.read(`${admin}/gitdir`).catch(() => null)
        const owner = text === null ? null : worktreeOfAdmin(text, admin)
        if (owner) map.set(owner, admin)
      }
      return map
    })()
    for (const [owner, admin] of await admins) if (samePath(owner, path)) return admin
    return null
  }

  const results = await mapLimit(
    entries.map((w, i) => ({ w, i, name: names[i] ?? basename(w.path) })),
    PARALLEL,
    async ({ w, i, name }) => {
      const isMain = i === 0 && !!first && !first.bare
      const real = reals[i] ?? w.path
      const isHere = i === hereIndex
      const head = heads.get(w.head)
      const commitMs = head?.atMs ?? null
      const old = kept.get(w.path)
      if (old && !isHere && old.head === w.head) {
        const row: WorktreeRow = {
          ...old,
          name,
          branch: w.branch ?? null,
          isMain,
          isHere,
          locked: w.locked,
          prunable: w.prunable,
          commitMs: commitMs ?? old.commitMs,
          usedMs: latest([old.usedMs, commitMs]),
          subject: head?.subject ?? old.subject,
        }
        return { row, files: null }
      }
      // A linked checkout must still hold its `.git` file: without it, git run in the folder
      // would read whichever repository encloses it (a locked worktree is never prunable).
      const dotGit = isMain ? null : await $.fs.read(`${w.path}/.git`).catch(() => null)
      const isMissing = isMain ? isMainUnknown : w.prunable || dotGit === null
      const gitdir = isMain ? info.commonDir : dotGit !== null ? gitdirOf(dotGit, w.path) : await adminOf(w.path)
      const status = isMissing ? null : await git($, STATUS, w.path)
      const statusOut = status ? okOut(status) : null
      const files = statusOut === null ? null : parseStatusZ(statusOut)
      // git can skip a folder it cannot open and still exit 0: the row keeps that warning
      const warning = statusOut !== null && status?.stderr.trim() ? firstLine(status.stderr) : null
      const indexMs = gitdir ? await mtimeOf($, `${gitdir}/index`) : null
      // a removed checkout keeps its transcript folder; a git dir listed for an unknown checkout has none
      const dir = isMain && isMainUnknown ? null : await transcriptDir(real)
      const claudeMs = dir ? await newestOwnTranscript($, dir, [real, w.path], latest([commitMs, indexMs])) : null
      const row: WorktreeRow = {
        path: w.path,
        name,
        branch: w.branch ?? null,
        head: w.head,
        isMain,
        isHere,
        locked: w.locked,
        prunable: w.prunable,
        isMissing,
        dirty: files ? files.length : null,
        warning,
        commitMs,
        usedMs: latest([commitMs, indexMs, claudeMs]),
        subject: head?.subject ?? '',
      }
      return { row, files }
    },
  )

  const hereRead = results.find(r => r.row.isHere)
  const mainRow = results.find(r => r.row.isMain)?.row
  const base = hereRead && !hereRead.row.isMain ? (mainRow?.branch ?? null) : null
  let here: HereInfo | null = null
  if (hereRead) {
    const sha = hereRead.row.head
    const [counted, since] =
      base && sha ? await Promise.all([git($, aheadBehindArgs(base, sha), root), git($, sinceBaseArgs(base, sha), root)]) : [null, null]
    const countOut = counted ? okOut(counted) : null
    const counts = countOut === null ? null : parseAheadBehind(countOut)
    const sinceOut = since ? okOut(since) : null
    const files = hereRead.files
    here = {
      path: hereRead.row.path,
      base,
      ahead: counts?.ahead ?? null,
      behind: counts?.behind ?? null,
      commits: !base ? [] : sinceOut === null ? null : parseCommits(sinceOut),
      changes: files ? files.slice(0, MAX_LISTED_FILES) : null,
      changeCount: files ? files.length : null,
    }
  }

  return {
    root,
    isBare: info.isBare,
    worktrees: results.map(r => r.row),
    here,
    readAtMs: now,
    fullAtMs: isFull || !prev ? now : prev.fullAtMs,
    repo: info.commonDir,
    error: null,
    notes,
  }
}

async function publish($: EngineInterface, snap: Snapshot): Promise<'stored' | 'older' | 'failed'> {
  // what the file view's owner was when this read was published: a refresh queued below
  // gives way to any press made after it
  const askAtPublish = fileAsk
  // the newest read wins, also over one a module had running before a reload; one that lost,
  // or whose write failed, changes nothing else
  let isNewest = false
  const isWritten = await update($, snapshotAtom, cur => {
    isNewest = !(cur && cur.readAtMs > snap.readAtMs)
    return isNewest ? snap : cur
  }).then(
    () => true,
    () => false,
  )
  if (!isWritten) return 'failed'
  if (!isNewest) return 'older'
  lastSnapshot = snap
  // an older snapshot's refresh stops here, before this one waits on anything
  const seq = ++refreshSeq
  publishedAtMs = await $.clock.now().catch(() => snap.readAtMs)
  // Selection and commit detail are checked in the updaters against what is stored then: a
  // read of this dispatch can be older than a click made meanwhile.
  const isListed = (path: string | null) => path !== null && snap.worktrees.some(w => w.path === path)
  await update($, selectedAtom, cur => (cur && !isListed(cur) ? null : cur)).catch(() => undefined)
  const hasCommit = (sha: string) => !!snap.here?.commits?.some(c => c.sha === sha)
  // a commit-list request still under way for a commit this snapshot no longer lists is dropped
  if (commitAskSha && !hasCommit(commitAskSha)) {
    commitAsk += 1
    commitAskSha = null
  }
  await update($, detailAtom, cur => (cur && !hasCommit(cur.sha) ? null : cur)).catch(() => undefined)
  later($, () => refreshFile($, snap, askAtPublish, seq))
  return 'stored'
}

/**
 * After a snapshot: an open file goes back to the list when the session left its worktree,
 * the checkout is gone or the read failed (whatever was pressed since); a working-tree file is
 * read again with its new status (a file no longer changed reads as unchanged), only while no
 * press has been made since the snapshot, and once its first read is done. Runs in a dispatch
 * of its own, so it reads the view as it is now.
 */
/**
 * A working-tree file's entry in a new status list: by path and status, then by path and kind
 * (a staged deletion and an untracked file can share a path), then the one entry at that path
 * (a file staged or unstaged since). When the list is not the whole of it (past the 200 kept,
 * or git skipped a folder it could not open), a file it does not show keeps what it was, and
 * one entry at the path proves nothing about the other kind. Null: no longer changed.
 */
function statusNow(changes: readonly ChangedFile[], isWhole: boolean, view: Pick<FileView, 'path' | 'code' | 'oldPath'>): ChangedFile | null {
  const isUntracked = (code: string) => code.trim() === '??'
  const atPath = changes.filter(f => f.path === view.path)
  const found =
    atPath.find(f => f.code === view.code) ??
    atPath.find(f => isUntracked(f.code) === isUntracked(view.code)) ??
    (isWhole && atPath.length === 1 ? atPath[0] : undefined)
  if (found) return found
  return isWhole ? null : { code: view.code, path: view.path, oldPath: view.oldPath }
}

async function refreshFile($: EngineInterface, snap: Snapshot, askAtPublish: number, seq: number, tries = 0): Promise<void> {
  // no newer snapshot, which has a refresh of its own; and no press since this one, which owns
  // the view: checked again after every wait
  const isLatest = () => seq === refreshSeq
  const isCurrent = () => isLatest() && fileAsk === askAtPublish
  if (!isLatest()) return
  const view = await read($, fileAtom).catch(() => null)
  if (!view || !isLatest()) return
  const here = snap.here
  const row = snap.worktrees.find(w => samePath(w.path, view.root))
  // gone, moved away, unreadable: the list again (a read under way, or one a press started, included)
  // another repository at the worktree's path, or a view an earlier load of the mod left: the list too
  const isForeign = view.repo !== snap.repo || view.owner !== MODULE_ID
  if (snap.error || isForeign || !here || !samePath(here.path, view.root) || !row || row.isMissing || (!view.sha && here.changes === null)) {
    await closeFile($)
    return
  }
  if (!isCurrent() || view.sha || here.changes === null) return
  if (view.isReading) {
    // the open's own read, of the status before this snapshot: look again when it is done
    if (tries < REFRESH_TRIES) {
      $.clock.after(REFRESH_RETRY_MS, () => {
        void refreshFile($, snap, askAtPublish, seq, tries + 1).catch(() => undefined)
      })
    }
    return
  }
  const isWhole = (here.changeCount ?? 0) <= here.changes.length && !row.warning
  const now = statusNow(here.changes, isWhole, view)
  await showFile($, { ...view, code: now?.code ?? '  ', oldPath: now ? now.oldPath : null }, isCurrent)
}

const gateOf = ($: EngineInterface): ReadGate<Snapshot> =>
  (gate ??= new ReadGate<Snapshot>(
    async mode => {
      const prev = lastSnapshot ?? (await read($, snapshotAtom).catch(() => null))
      const snap = await readSnapshot($, mode, prev).catch(async (err: unknown) =>
        errorSnapshot(await $.clock.now().catch(() => 0), firstLine(String(err))),
      )
      const fate = await publish($, snap)
      // the caller reports what the pane shows: a read it could not store is an error there
      if (fate === 'failed') return { ...snap, error: snap.error ?? 'the read could not be stored for the pane' }
      // a newer read already stored its snapshot: that is what the pane shows
      return fate === 'older' ? (lastSnapshot ?? snap) : snap
    },
    isBusy => update($, readingAtom, () => isBusy),
  ))

/** The pane is up, placed, the one shown, and drew since the last read. */
async function isWatched($: EngineInterface): Promise<boolean> {
  const pane = (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)
  if (!pane?.isPlaced || !pane.isShown) return false
  // The desktop app's own close mark raises no ui.close (2.1.330) and may leave the pane
  // listed: a pane that has not drawn since the last read is not being looked at.
  return renderedAtMs >= publishedAtMs
}

async function tick($: EngineInterface): Promise<void> {
  // a pane closed in a way no event reported: the open file's text goes with it (a failed
  // look at the panes is not a closed pane)
  const ask = fileAsk
  const panes = await $.ui.panes().catch(() => null)
  if (panes === null) return
  if (!panes.some(pane => pane.id === PANE)) {
    // a file opened since the look (a reopen and a press) is not this pane's
    if (await read($, fileAtom).catch(() => null)) await closeFile($, ask).catch(() => undefined)
    return
  }
  if (!(await isWatched($))) return
  const now = await $.clock.now()
  const isDue = !lastSnapshot || now - lastSnapshot.fullAtMs >= FULL_EVERY_MS
  await gateOf($).request(lastPlacement !== 'widget' && isDue ? 'full' : 'light')
}

/** After a turn or a directory change: the session's own worktree (all, when the repository changed). */
async function afterChange($: EngineInterface): Promise<void> {
  if (await isWatched($)) await gateOf($).request('light')
}

/**
 * Opens the pane, or retitles it in place when it is open. `isRaised` asks the surface to bring
 * it to the front as well, which it does only over an empty composer, and the pane then holds
 * the keyboard until Escape gives it back.
 */
async function openPane($: EngineInterface, isRaised = false) {
  return $.ui.open({ id: PANE, title: TITLE, columns: 64, ...(isRaised ? { focus: true as const } : {}) }).catch((err: unknown) => {
    $.ui.log(`worktree-pane: pane not opened: ${String(err)}`, { to: 'debug' })
    return null
  })
}

async function startUp($: EngineInterface, openOnStart: boolean): Promise<void> {
  const isUp = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE)
  if (isUp) {
    // a reload kept the pane up: read again in the new module
    await gateOf($).request('full')
    return
  }
  if (!openOnStart || (await read($, startAtom).catch(() => false))) return
  // nothing draws a pane in a `claude -p` run
  if ((await $.session.surfaces().catch(() => [])).length === 0) return
  await update($, startAtom, () => true).catch(() => undefined)
  const snap = await gateOf($).request('full')
  if (snap && !snap.error && snap.worktrees.some(w => w.isHere && !w.isMain)) await openPane($)
}

type Preview = Pick<FileView, 'source' | 'format' | 'note' | 'against'>
const noteOnly = (note: string, against: string | null = null): Preview => ({ source: null, format: 'source', note, against })

/**
 * The working-tree file a view names, checked before anything reads it: a symlink is named
 * (its target may be anywhere on the machine), anything but a regular file is a note, and a
 * path that lands outside the worktree (a folder swapped for a link since the list was read)
 * is refused. A string is the note to show instead.
 */
const GONE_NOTE = 'not read: the file is gone'

async function localFile($: EngineInterface, view: FileView): Promise<{ full: string; size: number; mtimeMs: number } | string> {
  const root = view.root.replace(/\/+$/, '')
  const full = `${root}/${view.path}`
  const stat = await $.fs.stat(full, { resolve: true }).catch((err: unknown) => String(err))
  // a refusal says why (its code, before any quoted path, which could hold the same letters);
  // anything else is a file that is not there
  if (typeof stat === 'string') return /\b(EACCES|EPERM)\b/.test(stat.split(/['"]/)[0] ?? '') ? `not read: ${firstLine(stat)}` : GONE_NOTE
  if (stat.isLink) return `symlink → ${stat.realPath ?? 'a missing target'}`
  if (stat.kind === 'dir') return 'a folder (a nested repository?): not shown'
  if (stat.kind !== 'file') return `not a file (${stat.kind})`
  const realRoot = (await realPathOf($, root)).replace(/\/+$/, '')
  if (!stat.realPath || !stat.realPath.startsWith(`${realRoot}/`)) return 'not read: the path leads outside the worktree'
  // read where the check landed, not the spelling again (which a swap since could redirect)
  return { full: stat.realPath, size: stat.size, mtimeMs: stat.mtimeMs }
}

/** What a diff with no hunk shows instead. */
function noHunkNote(run: ProcessRunResult): string {
  if (run.isStdoutTruncated) return 'the diff is too long to read here'
  const out = run.stdout
  if (!out.trim()) return 'no changes'
  if (/^new file mode /m.test(out)) return 'a new empty file'
  if (/^deleted file mode /m.test(out)) return 'an empty file, deleted'
  return 'no text change (a mode change, or a pure rename or copy)'
}

/** git's rule, a NUL in the first 8,000 bytes, taken over the first 8,000 characters. Anything else is text (an undecodable byte shows as a replacement mark, as in Diff). */
const isBinaryText = (text: string) => text.slice(0, 8_000).includes('\0')

/**
 * What a file view draws: its diff (a working-tree file against HEAD, or against the empty tree
 * before the first commit; an untracked one as all added; a commit's file against its first
 * parent) or its text (from disk, from the index for a file staged then deleted, from HEAD for
 * one deleted from the index, from git for a commit's), cut to whole hunks or lines that fit.
 * A symlink is named, never followed; a binary file is a note.
 */
async function readPreview($: EngineInterface, view: FileView, owns: () => boolean = () => true): Promise<Preview> {
  // a view taken over meanwhile (Back, another file) starts no further read
  const dropped = noteOnly('')
  // a byte that is not UTF-8 arrives as U+FFFD: that spelling names no file, or another one
  if (`${view.path}${view.oldPath ?? ''}`.includes('\ufffd')) return noteOnly('not opened: git lists this name with bytes that are not UTF-8')
  const code = view.code
  const isUntracked = code.trim() === '??'
  const isConflict = code.includes('U') || code === 'AA' || code === 'DD'
  if (view.mode === 'diff') {
    let args: string[]
    let against: string
    // an untracked file's size: one that is not empty always has a hunk once git is done
    let untrackedSize = 0
    if (view.sha) {
      // a first commit has no parent: its files are all new. Only git's own silent exit 1 says
      // so; a timeout or a failed start is a note.
      const parent = await gitAt($, ['rev-parse', '--verify', '--quiet', `${view.sha}^`], view.root)
      if (!owns()) return dropped
      const isRoot = parent.exitCode === 1 && parent.stdout === '' && parent.stderr.trim() === ''
      if (parent.exitCode !== 0 && !isRoot) return noteOnly(`no diff: ${firstLine(parent.stderr) || 'git rev-parse failed'}`)
      against = isRoot ? 'no parent here (a first commit, or a shallow clone\'s oldest): all new' : 'against its first parent'
      args = commitDiffArgs(view.sha, view.path, view.oldPath)
    } else if (isUntracked) {
      const local = await localFile($, view)
      if (typeof local === 'string') return noteOnly(local)
      if (!owns()) return dropped
      against = 'all new'
      untrackedSize = local.size
      // the path the check landed on, not the name again
      args = untrackedDiffArgs(local.full)
    } else {
      // Before the first commit there is no HEAD: compare with the empty tree. Only git's own
      // answer for that (exit 1, nothing said) counts; a timeout or a failed start is a note.
      const head = await gitAt($, HEAD_COMMIT, view.root)
      if (!owns()) return dropped
      const isUnborn = head.exitCode === 1 && head.stdout === '' && head.stderr.trim() === ''
      if (head.exitCode !== 0 && !isUnborn) return noteOnly(`no diff: ${firstLine(head.stderr) || 'git rev-parse failed'}`)
      const tree = isUnborn ? await gitAt($, EMPTY_TREE, view.root) : null
      const base = isUnborn ? (tree ? okOut(tree)?.trim() : null) : 'HEAD'
      if (!base) return noteOnly(`no diff: ${firstLine(tree?.stderr ?? '') || 'no commit to compare with'}`)
      against = isUnborn ? 'against nothing yet (no commit)' : 'against HEAD'
      args = worktreeDiffArgs(base, view.path, view.oldPath, code)
    }
    if (!owns()) return dropped
    const run = await gitAt($, args, view.root)
    // `diff --no-index` exits 1 when the files differ; exit 1 with no patch is a failure (a
    // timeout or a file that vanished reads as 1 too)
    const isDiffExit = isUntracked && run.exitCode === 1 && run.stdout.startsWith('diff --git ')
    if (run.exitCode !== 0 && !isDiffExit) return noteOnly(`no diff: ${firstLine(run.stderr) || 'git failed'}`, against)
    // a tracked path is also a prefix: only the sections that are this file's count, for the
    // binary and no-change notes too
    const headers = isUntracked ? null : diffHeaders(view.path, view.oldPath, code)
    const own = diffSections(run.stdout, headers)
    // git's own lines, never a changed line (which starts with a space, + or -): split at
    // newlines only, as a lone CR or U+2028 inside a line starts no line of git's
    const lines = own.split('\n')
    if (lines.some(line => line.startsWith('Binary files ') || line.startsWith('GIT binary patch'))) {
      return noteOnly('binary file: no text diff', against)
    }
    // Where output cut short was cut: git ends it inside a line (the last, unless it ends on a
    // newline). Only a cut inside a line of one of this file's own hunks can leave a hunk whose
    // counts add up yet whose last line is short: that hunk goes. (A cut before this file's
    // first section leaves no hunk, which noHunkNote calls too long to read.)
    const raw = run.stdout.split('\n')
    const partial = run.isStdoutTruncated && !run.stdout.endsWith('\n') ? (raw.pop() ?? '') : null
    let isOwn = headers === null
    let isInOwnHunk = false
    for (const line of raw) {
      if (line.startsWith('diff --git ')) {
        isOwn = headers === null || headers.includes(line)
        isInOwnHunk = false
      } else if (line.startsWith('@@ ')) {
        isInOwnHunk = isOwn
      }
    }
    const isOwnCut = partial !== null && isInOwnHunk && !partial.startsWith('diff') && !partial.startsWith('@@')
    const cut = diffHunks(drawable(own), MAX_PREVIEW_CHARS, MAX_PREVIEW_LINES, isOwnCut)
    // git ended without the change it owed (a kill reads as exit 1, which --no-index also uses for a difference)
    if (!cut && isUntracked && untrackedSize > 0 && !run.isStdoutTruncated) return noteOnly('no diff: git stopped before printing the change', against)
    if (!cut) return noteOnly(noHunkNote({ ...run, stdout: own }), against)
    if (cut.shown === 0) return noteOnly('the first change is too large to draw here: use File', against)
    const isCut = isOwnCut || cut.shown < cut.hunks
    return {
      source: cut.source,
      format: 'diff',
      note: isCut ? `first ${cut.shown} of ${cut.hunks}${run.isStdoutTruncated ? '+' : ''} changes shown` : null,
      against,
    }
  }
  let text: string
  let isPartial: boolean
  // where a file that is not on disk is read from: a commit's tree, its parent's for a file the
  // commit deleted, the index for one staged and then deleted, HEAD for one deleted from the index
  const rev = view.sha
    ? code.includes('D') ? `${view.sha}^` : view.sha
    : isConflict ? null
      : code[1] === 'D' ? ''
        : code[0] === 'D' ? 'HEAD'
          : null
  if (rev !== null) {
    if (!owns()) return dropped
    const run = await gitAt($, blobArgs(rev, view.path), view.root)
    if (run.exitCode !== 0) return noteOnly(`not read: ${firstLine(run.stderr) || 'git cat-file failed'}`)
    text = run.stdout
    isPartial = run.isStdoutTruncated
  } else {
    const local = await localFile($, view)
    if (typeof local === 'string') return noteOnly(isConflict && local === GONE_NOTE ? 'conflicted, and not on disk' : local)
    if (!owns()) return dropped
    const read = await $.fs.read(local.full, { length: MAX_READ_BYTES }).catch(() => null)
    if (read === null) return noteOnly('not read: the file could not be opened')
    text = read
    // a file that changed size or time since its stat may have grown past what was read (the
    // text's own length says nothing: an undecodable byte reads as a 3-byte mark)
    const after = await $.fs.stat(local.full).catch(() => null)
    const isChanged = !after || after.size !== local.size || after.mtimeMs !== local.mtimeMs
    isPartial = local.size > MAX_READ_BYTES || isChanged
  }
  if (isBinaryText(text)) return noteOnly('binary file: not shown')
  // a read cut short ends inside a line: that partial line is not drawn
  if (isPartial && !text.endsWith('\n') && text.includes('\n')) text = text.slice(0, text.lastIndexOf('\n') + 1)
  if (!isPartial && text.trim() === '') return noteOnly(text === '' ? 'empty file' : 'blank file: whitespace only')
  const cut = cutLines(drawable(text), MAX_PREVIEW_CHARS, MAX_PREVIEW_LINES)
  const isCut = isPartial || cut.isLineCut || cut.shown < cut.lines
  const total = isPartial ? 'a larger file' : `${cut.lines} line${cut.lines === 1 ? '' : 's'}`
  return {
    source: cut.source,
    format: 'source',
    note: !isCut
      ? null
      : cut.isLineCut
        ? `line 1 is too long to draw whole: its start shown (of ${total})`
        : `first ${cut.shown} line${cut.shown === 1 ? '' : 's'} shown (of ${total})`,
    against: null,
  }
}

/**
 * Opens a file view and fills it. A refresh (`refreshIsCurrent`, after a snapshot) keeps the old
 * text up meanwhile and owns nothing new: it writes only while that stays true. Each open owns
 * the view until a later one or Back; every write checks that inside its updater, as `update`
 * re-runs an updater after a race.
 */
async function showFile($: EngineInterface, view: FileView, refreshIsCurrent: (() => boolean) | null = null): Promise<void> {
  let isOwner = refreshIsCurrent
  if (!isOwner) {
    const ask = ++fileAsk
    isOwner = () => ask === fileAsk
    const isShown = await update($, fileAtom, cur => (isOwner?.() ? view : cur)).then(
      () => true,
      () => false,
    )
    if (!isShown) {
      // never leave an older "reading…" up: its read lost the view to this press
      await update($, fileAtom, cur => (isOwner?.() ? null : cur)).catch(() => undefined)
      return
    }
  }
  const owns = isOwner
  // a later press or Back took the view meanwhile: nothing to read for
  if (!owns()) return
  const shown = await readPreview($, view, owns).catch((err: unknown) => noteOnly(`not read: ${firstLine(String(err))}`))
  if (!owns()) return
  const done: FileView = { ...view, ...shown, isReading: false }
  const isWritten = await update($, fileAtom, cur => (owns() ? done : cur)).then(
    () => true,
    () => false,
  )
  // never leave "reading…" up because the text could not be stored
  if (!isWritten) {
    await update($, fileAtom, cur => (owns() ? { ...done, source: null, note: 'not shown: the preview could not be stored' } : cur)).catch(
      () => undefined,
    )
  }
}

/**
 * Back, Close, /worktrees: the list again, and no file text left in the plugin's state. With
 * `onlyIf`, nothing happens when a file was opened since that moment's `fileAsk`.
 */
async function closeFile($: EngineInterface, onlyIf?: number): Promise<void> {
  if (onlyIf !== undefined && onlyIf !== fileAsk) return
  const ask = ++fileAsk
  await update($, fileAtom, cur => (ask === fileAsk ? null : cur))
}

/** Each item with its key, a repeated key numbered (NUL then 2, …): two names that decode alike stay two rows. */
function uniqueKeys<T>(items: readonly T[], keyOf: (item: T) => string): [T, string][] {
  const seen = new Map<string, number>()
  return items.map(item => {
    const key = keyOf(item)
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    // NUL: no file name holds one, so no name can match a numbered key
    return [item, n === 1 ? key : `${key}\u0000${n}`]
  })
}

/** Runs `work` off the current dispatch, its failure swallowed. */
function later($: EngineInterface, work: () => Promise<void>): void {
  $.clock.after(0, () => {
    void work().catch(() => undefined)
  })
}

export const register: Register = (on, options) => {
  const openOnStart = options.openOnStart === true

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command
      .register({
        name: COMMAND,
        description: 'Show every git worktree with its branch and age in a pane (close closes, refresh re-reads)',
        argumentHint: '[close|refresh]',
        immediate: true,
      })
      .catch((err: unknown) => $.ui.log(`worktree-pane: /${COMMAND} not registered: ${String(err)}`, { to: 'debug' }))
    const stored = await $.store.get('sort').catch(() => undefined)
    if (isSortKey(stored)) await update($, sortAtom, () => stored).catch(() => undefined)
    // a reload can cut a read short: never leave "reading…" up, nor a file view it cannot finish
    // (a read still running in the old module copy keeps its own counter and may yet write once)
    await update($, readingAtom, () => false).catch(() => undefined)
    await closeFile($).catch(() => undefined)
    $.clock.every(POLL_MS, () => {
      void tick($).catch(() => undefined)
    })
    // off the start dispatch: the first prompt never waits for a scan
    later($, () => startUp($, openOnStart))
    return r
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'close' || arg === 'stop') {
      // the open file's text goes with the pane
      const isCleared = await closeFile($).then(
        () => true,
        () => false,
      )
      const err = await $.ui.close({ id: PANE }).then(
        () => null,
        (e: unknown) => String(e),
      )
      if (err) return { text: `worktrees: the pane could not be closed: ${printable(firstLine(err))}` }
      // a hook can keep a pane open without refusing the close
      const isStillOpen = (await $.ui.panes().catch(() => [])).some(pane => pane.id === PANE)
      if (isStillOpen) return { text: 'worktrees: the pane stayed open (a hook kept it).' }
      return { text: isCleared ? 'Worktrees pane closed.' : 'Worktrees pane closed; the open file could not be cleared from the plugin state.' }
    }
    // /worktrees always shows the list, whatever file was open
    await closeFile($).catch(() => undefined)
    const opened = await openPane($)
    if (!opened) return { text: 'worktrees: the pane could not be opened (see the debug log).' }
    // open behind another pane's tab (another plugin's, or a mod's): ask for it to the front
    const own = opened.isPlaced ? (await $.ui.panes().catch(() => [])).find(pane => pane.id === PANE) : undefined
    if (own && !own.isShown) await openPane($, true)
    const unplaced = opened.isPlaced ? '' : ' It shows once a surface places it.'
    const snap = await gateOf($).request('full')
    if (!snap) return { text: `Worktrees pane opened; a read was already running and the pane updates when it ends.${unplaced}` }
    if (snap.error) return { text: `worktrees: ${printable(firstLine(snap.error))}` }
    const sort = await read($, sortAtom)
    return { text: `Worktrees pane: ${snap.worktrees.length} worktrees, sorted by ${sort}.${unplaced} /worktrees close closes it.` }
  })

  // the session moved: read the new worktree
  on('command.run', { command: 'cd' }, async ($, e, next) => {
    const r = await next(e)
    later($, () => afterChange($))
    return r
  })

  on('classic.CwdChanged', async ($, e, next) => {
    const r = await next(e)
    later($, () => afterChange($))
    return r
  })

  // Every close of the pane, the person's own included (`ui.close`): the open file's text
  // goes with it. A pane closed without this event, and no longer listed, is caught by the tick.
  on('ui.close', async ($, e, next) => {
    // the file is closed for this close only: a reopen and a new file since keep theirs
    const ask = fileAsk
    const r = await next(e)
    if (e.id === PANE) later($, () => closeFile($, ask))
    return r
  })

  // Claude may have committed, branched or made a worktree during the turn
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) later($, () => afterChange($))
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Code } = $.ui.resolve(e)
    const [snap, sort, selected, detail, isReading, fileView, allChangesFor, now] = await Promise.all([
      read($, snapshotAtom),
      read($, sortAtom),
      read($, selectedAtom),
      read($, detailAtom),
      read($, readingAtom),
      read($, fileAtom),
      read($, allChangesAtom),
      $.clock.now(),
    ])
    renderedAtMs = now
    lastPlacement = e.props.placement
    const width = Math.max(24, e.props.bodyColumns - 1)
    const hereRow = snap?.worktrees.find(w => w.isHere)
    const here = snap?.here ?? null
    // Every string from git or the file system goes through printable() before a Text draws it:
    // one control character (a C1 byte in a file name, an ESC in a subject) refuses the drawing.
    const p = printable
    const branchOf = (w: WorktreeRow) => p(w.branch ?? `detached ${w.head.slice(0, 8)}`)
    const track = (h: HereInfo) =>
      h.base && h.ahead !== null && h.behind !== null ? `↑${h.ahead} ↓${h.behind} vs ${p(h.base)}` : ''
    const dirtyOf = (n: number | null) => (n === null ? '~?' : n > 0 ? `~${n}` : '')
    const title = p(snap?.isBare ? `${basename(snap.root)} (bare repository)` : basename(snap?.root ?? ''))

    // the desktop app's small form of a minimized pane: a glance, no controls
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Box flexDirection="column">
            <Text weight="semibold" mono={false} wrap="truncate-end">
              {hereRow ? p(hereRow.name) : title || 'worktrees'}
            </Text>
            <Text dimColor mono={false} wrap="truncate-end">
              {[hereRow ? branchOf(hereRow) : '', here ? track(here) : '', here ? dirtyOf(here.changeCount) : '']
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Box>
        </Box>
      )
    }

    const setSort = async (key: SortKey) => {
      await update($, sortAtom, () => key)
      await $.store.set('sort', key).catch(() => $.ui.toast('Could not keep the sort choice for later sessions'))
    }
    const copy = async (text: string, what: string) => {
      const done = await $.ui.copy({ text, surface: e.surface }).catch(() => ({ isCopied: false }))
      $.ui.toast(done.isCopied ? `Copied ${what}` : `Could not copy ${what}`)
    }
    const showCommit = async (sha: string) => {
      const ask = ++commitAsk
      commitAskSha = sha
      // a later press owns the detail: every write checks, inside its updater too
      const owned = (next: CommitDetail | null) => (cur: CommitDetail | null) => (ask === commitAsk ? next : cur)
      const current = await read($, detailAtom)
      if (current?.sha === sha) {
        await update($, detailAtom, owned(null))
        return
      }
      const out = await gitAt($, commitFilesArgs(sha), here?.path ?? snap?.root ?? '.')
      if (ask !== commitAsk) return
      const text = okOut(out)
      const files = text === null ? null : parseNameStatusZ(text)
      await update($, detailAtom, owned({
        sha,
        files: files ? files.slice(0, MAX_LISTED_FILES) : null,
        note:
          files === null
            ? `could not list files: ${out.isStdoutTruncated ? 'the list is too long to read here' : firstLine(out.stderr) || 'git show failed'}`
            : files.length === 0
              ? 'no files changed against the first parent'
              : null,
        fileCount: files?.length ?? 0,
        isAll: false,
      }))
    }
    const toggleCommitFiles = (sha: string) =>
      update($, detailAtom, d => (d && d.sha === sha ? { ...d, isAll: !d.isAll } : d))

    // A file opened from the list: its diff or its text in place of the list, until Back.
    const openFile = (file: ChangedFile, sha: string | null, root: string, mode?: FileView['mode']) =>
      showFile($, {
        root,
        path: file.path,
        oldPath: file.oldPath,
        code: file.code,
        sha,
        // an untracked file is all new: its text reads better than an all-green diff
        mode: mode ?? (file.code.trim() === '??' ? 'file' : 'diff'),
        source: null,
        format: 'source',
        note: null,
        against: null,
        repo: snap?.repo ?? '',
        owner: MODULE_ID,
        isReading: true,
      })
    const back = () => closeFile($).catch(() => undefined)

    // the session's own worktree's status warning first (its list may point at it), then the
    // read's notes and the other worktrees' warnings; five at most are drawn
    const warningOf = (w: WorktreeRow) => `${w.name}: ${w.warning}`
    const allNotes = [
      ...(hereRow?.warning ? [warningOf(hereRow)] : []),
      ...(snap?.notes ?? []),
      ...(snap?.worktrees ?? []).filter(w => w.warning && w !== hereRow).map(warningOf),
    ]
    const shownNotes = allNotes.slice(0, 5)
    const readLine = isReading
      ? 'reading…'
      : snap
        ? age(snap.readAtMs, now) === 'now'
          ? 'read just now'
          : `read ${age(snap.readAtMs, now)} ago`
        : ''
    // A line across the body, as no surface has a divider element. The terminal draws one cell per
    // character, so one less than the body fits (a full-width clip would add an ellipsis); the
    // desktop app draws the glyph narrower than the cells it reports, so it gets twice as many,
    // clipped at the edge with no ellipsis. Solid between sections, dashed between worktree rows.
    const ruleBase = Math.max(1, e.props.bodyColumns - 1)
    const ruleLength = e.surface === 'terminal' ? ruleBase : ruleBase * 2
    const rule = (key: string, isFaint = false) => (
      <Text key={key} dimColor mono wrap="clip" maxLines={1}>
        {(isFaint ? '┈' : '─').repeat(ruleLength)}
      </Text>
    )
    // the open file's text goes with the pane
    const closePane = async () => {
      await closeFile($).catch(() => undefined)
      await $.ui.close({ id: PANE })
    }
    const closeButton = <Button key="close" label="Close" role="dismiss" onPress={closePane} />
    // a view the snapshot no longer backs (a failed read, another worktree) is not drawn: its
    // queued refresh closes it
    const isStale =
      !!fileView &&
      (fileView.owner !== MODULE_ID ||
        (!!snap && (!!snap.error || fileView.repo !== snap.repo || !snap.here || !samePath(snap.here.path, fileView.root))))
    if (fileView && !isStale) {
      const v = fileView
      // a working-tree file reopens with the status the pane lists now (its refresh may not have run)
      const reopen = (mode: FileView['mode']) => {
        const fresh =
          !v.sha && here?.changes && samePath(here.path, v.root)
            ? statusNow(here.changes, (here.changeCount ?? 0) <= here.changes.length && !hereRow?.warning, v)
            : { code: v.code, path: v.path, oldPath: v.oldPath }
        return openFile({ code: fresh?.code ?? '  ', path: v.path, oldPath: fresh ? fresh.oldPath : null }, v.sha, v.root, mode)
      }
      // what the diff was taken against, as the read found it (HEAD, nothing yet, a first commit)
      const against = v.against ? ` · ${v.against}` : ''
      return (
        <Box flexDirection="column">
          <Box key="file-bar" flexDirection="row" columnGap={1}>
            <Button key="back" label="← Back" hotkey="b" onPress={back} />
            <Button key="mode:diff" label="Diff" hotkey="d" variant={v.mode === 'diff' ? 'primary' : undefined} onPress={() => reopen('diff')} />
            <Button key="mode:file" label="File" hotkey="f" variant={v.mode === 'file' ? 'primary' : undefined} onPress={() => reopen('file')} />
          </Box>
          <Box key="file-head" flexDirection="column">
            {/* the name first: the desktop app cuts a long line at its end, whatever wrap says */}
            <Text weight="semibold" mono wrap="truncate-end">
              {p(basename(v.path))}
            </Text>
            {v.path.includes('/') ? (
              <Text dimColor mono wrap="truncate-end">
                {p(v.path)}
              </Text>
            ) : null}
            <Text dimColor mono={false} wrap="truncate-end">
              {p(`${changeWord(v)} · ${v.sha ? `commit ${v.sha.slice(0, 7)}` : 'working tree'}${against}`)}
            </Text>
          </Box>
          {rule('rule:file-top')}
          <Box key="file-body" flexDirection="column">
            {v.isReading ? (
              <Text dimColor mono={false}>reading…</Text>
            ) : v.source !== null ? (
              <Code source={v.source} format={v.format} path={p(v.path)} startLine={v.format === 'source' ? 1 : undefined} />
            ) : null}
            {!v.isReading && v.note ? (
              <Text color={v.source === null ? undefined : 'yellow'} dimColor={v.source === null} mono={false} wrap="truncate-end">
                {p(v.note)}
              </Text>
            ) : null}
          </Box>
          {rule('rule:file-end')}
          <Box key="file-foot" flexDirection="row" columnGap={1}>
            <Button key="back-end" label="← Back" onPress={back} />
            {closeButton}
          </Box>
        </Box>
      )
    }

    const footer = (
      <Box key="footer" flexDirection="column">
        <Box flexDirection="row" columnGap={1}>
          <Button key="refresh" label="Refresh" hotkey="r" onPress={() => gateOf($).request('full')} />
          {/* the desktop app's own close mark raises no ui.close (2.1.330), so the pane closes itself */}
          {closeButton}
        </Box>
        <Text dimColor mono={false} wrap="truncate-end">
          {readLine}
        </Text>
        {shownNotes.map((note, i) => (
          <Text key={`note:${i}`} color="yellow" mono={false} wrap="truncate-end">
            {p(note)}
          </Text>
        ))}
        {allNotes.length > shownNotes.length ? (
          <Text key="notes-more" dimColor mono={false}>{`… ${allNotes.length - shownNotes.length} more notes`}</Text>
        ) : null}
      </Box>
    )

    if (!snap || snap.error) {
      return (
        <Box flexDirection="column">
          <Box key="error" flexDirection="column">
            <Text color={snap?.error ? 'red' : undefined} dimColor={!snap?.error} mono={false}>
              {snap?.error ? p(snap.error) : 'Reading worktrees…'}
            </Text>
          </Box>
          {rule('rule:end')}
          {footer}
        </Box>
      )
    }

    const mainRow = snap.worktrees.find(w => w.isMain)
    const rows = sortWorktrees(snap.worktrees, sort)
    const ageWidth = 7
    const isWide = e.props.bodyColumns >= WIDE_COLUMNS
    // A file list's rows: its first `shortLength` until "… n more" opens all that were kept, and
    // within `budget` drawn characters either way, so two opened lists of long paths still leave
    // the drawing room for the rest of the pane. A row costs its text three times (its path in
    // the Button's key, the drawn Text, and the label the Button takes from that Text) plus about
    // 250 characters of element structure.
    const rowCost = (text: string) => 3 * drawCost(text) + 250
    const listRows = (files: readonly ChangedFile[], isAll: boolean, shortLength: number, text: (f: ChangedFile) => string, budget: number) => {
      const rows: ChangedFile[] = []
      let cost = 0
      for (const file of files.slice(0, isAll ? undefined : shortLength)) {
        // a row too long for what is left is skipped, not the end: shorter ones after it still fit
        const next = cost + rowCost(text(file))
        if (next > budget) continue
        rows.push(file)
        cost = next
      }
      return { rows, cost }
    }
    // The two file lists share MAX_LISTS_COST: a commit's list a fixed half of it, the
    // uncommitted list what the commit list draws leaves. Each knows what opening it would draw
    // (`ifAll`) before the press: opening the uncommitted list changes nothing for the commit list.
    const isAllChanges = !!here && allChangesFor === here.path
    const openDetail = detail && here?.commits?.some(c => c.sha === detail.sha) ? detail : null
    const commitBudget = MAX_LISTS_COST / 2
    const commitDrawn = openDetail?.files ? listRows(openDetail.files, openDetail.isAll, MAX_COMMIT_FILES, fileText, commitBudget) : { rows: [], cost: 0 }
    const commitIfAll = openDetail?.files ? listRows(openDetail.files, true, MAX_COMMIT_FILES, fileText, commitBudget).rows.length : 0
    const changesBudget = MAX_LISTS_COST - commitDrawn.cost
    const changesDrawn = here?.changes ? listRows(here.changes, isAllChanges, MAX_CHANGES, statusText, changesBudget) : { rows: [], cost: 0 }
    const changesIfAll = here?.changes ? listRows(here.changes, true, MAX_CHANGES, statusText, changesBudget).rows.length : 0
    // Worktree rows get what the rest leaves of MAX_DRAW_COST: the lists, the commit rows, the
    // notes, an open worktree detail and the pane's own chrome. The session's own row and the
    // main one are always drawn.
    const commitRowsCost = (here?.commits ?? []).reduce((sum, c) => sum + 900 + 2 * drawCost(c.sha) + drawCost(c.subject.slice(0, width)), 0)
    const notesCost = shownNotes.reduce((sum, note) => sum + drawCost(note) + 150, 0)
    const rowsBudget = MAX_DRAW_COST - 6_000 - commitRowsCost - notesCost - commitDrawn.cost - changesDrawn.cost - (selected ? 2_000 : 0)
    // the session's own row, the main one and a selected one are drawn whatever they cost: their
    // cost comes off the budget first, and a row left out costs nothing
    const rowCostOf = (w: WorktreeRow) => ruleLength + 3 * drawCost(w.path) + 2 * drawCost(w.name) + drawCost(w.branch ?? '') + 1_100
    const isKept = (w: WorktreeRow) => w.isHere || w.isMain || w.path === selected
    let rowsCost = rows.filter(isKept).reduce((sum, w) => sum + rowCostOf(w), 0)
    const drawnRows: WorktreeRow[] = []
    for (const w of rows) {
      if (!isKept(w)) {
        if (rowsCost + rowCostOf(w) > rowsBudget) continue
        rowsCost += rowCostOf(w)
      }
      drawnRows.push(w)
    }
    // The end of a file list: a button for the rows opening it would draw, a count of rows the
    // drawing has no room for even then, and of what git listed past MAX_LISTED_FILES. The
    // drawn, hidden, undrawn and unlisted counts add up to git's total.
    const listEnd = (
      drawn: number,
      ifAll: number,
      kept: number,
      total: number,
      isAll: boolean,
      shortLength: number,
      key: string,
      toggle: () => unknown,
      indent: string,
    ) => {
      const hidden = isAll ? 0 : Math.max(0, ifAll - drawn)
      const undrawn = Math.max(0, kept - (isAll ? drawn : Math.max(drawn, ifAll)))
      const unlisted = Math.max(0, total - kept)
      // "first n only" only when the opened list draws more than that
      const canShorten = isAll && drawn > shortLength
      if (hidden === 0 && undrawn === 0 && unlisted === 0 && !canShorten) return null
      return (
        <Box key={`${key}:end`} flexDirection="column">
          {hidden > 0 ? (
            <Button key={`${key}:more`} plain onPress={toggle}>
              <Text dimColor mono={false}>{`${indent}… ${hidden} more: show all`}</Text>
            </Button>
          ) : canShorten ? (
            <Button key={`${key}:less`} plain onPress={toggle}>
              <Text dimColor mono={false}>{`${indent}show the first ${shortLength} only`}</Text>
            </Button>
          ) : null}
          {undrawn > 0 ? <Text dimColor mono={false}>{`${indent}… ${undrawn} more not drawn: too long for the pane`}</Text> : null}
          {unlisted > 0 ? <Text dimColor mono={false}>{`${indent}… ${unlisted} more not listed here (git lists them)`}</Text> : null}
        </Box>
      )
    }

    // Fonts are set on every Text: labels, names and ages in the surface's text face (ages with
    // digits of one width, so the columns line up), git's own output (status lines, SHAs, file
    // lists, paths) in its monospaced face. The terminal is monospaced throughout.
    // (The desktop app draws a Text that sits directly in the pane's top Box in its monospaced
    // face whatever `mono` says; the header and the legend each get a Box of their own.)
    return (
      <Box flexDirection="column">
        <Box key="head" flexDirection="column">
          <Text weight="semibold" mono={false} wrap="truncate-end">
            {hereRow ? p(hereRow.isMain ? `${hereRow.name} (main)` : hereRow.name) : title}
          </Text>
          {hereRow ? (
            <Text dimColor mono={false} wrap="truncate-end">
              {[branchOf(hereRow), here ? track(here) : ''].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
        </Box>
        {rule('rule:top')}

        {here?.base ? (
          <Box key="since" flexDirection="column">
            <Text weight="semibold" color="cyan" mono={false}>
              {here.commits === null
                ? `Commits since ${p(here.base)} (not read)`
                : `Commits since ${p(here.base)} (${here.commits.length}${here.ahead !== null && here.ahead > here.commits.length ? ` of ${here.ahead}` : ''})`}
            </Text>
            {here.commits?.length === 0 ? <Text dimColor mono={false}>none</Text> : null}
            {(here.commits ?? []).map(c => (
              <Box key={`c-row:${c.sha}`} flexDirection="column">
                <Box flexDirection="row">
                  <Box flexGrow={1} flexShrink={1}>
                    <Button key={`c:${c.sha}`} plain dimColor={detail?.sha !== c.sha} onPress={() => showCommit(c.sha)}>
                      <Text color="yellow" mono>{c.sha.slice(0, 7)}</Text>
                      {` ${p(fit(c.subject, width - 7 - ageWidth - 2))}`}
                    </Button>
                  </Box>
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor mono={false} tabular>{age(c.atMs, now)}</Text>
                  </Box>
                </Box>
                {detail?.sha === c.sha && detail.note ? (
                  <Text key="c-note" dimColor mono={false} wrap="truncate-end">{`    ${p(detail.note)}`}</Text>
                ) : null}
                {detail?.sha === c.sha && detail.files
                  ? (() => {
                      const drawn = commitDrawn.rows
                      return [
                        ...uniqueKeys(drawn, file => `cf:${c.sha}:${file.path}`).map(([file, key]) => (
                          <Button key={key} plain onPress={() => openFile(file, c.sha, here.path)}>
                            <Text dimColor mono wrap="truncate-end">{`    ${p(fileText(file))}`}</Text>
                          </Button>
                        )),
                        listEnd(drawn.length, commitIfAll, detail.files.length, detail.fileCount, detail.isAll, MAX_COMMIT_FILES, `cfiles:${c.sha}`, () => toggleCommitFiles(c.sha), '    '),
                      ]
                    })()
                  : null}
              </Box>
            ))}
            {rule('rule:since')}
          </Box>
        ) : null}

        {here ? (
          <Box key="changes" flexDirection="column">
            <Text weight="semibold" color="cyan" mono={false}>{`Uncommitted (${here.changeCount === null ? 'not read' : here.changeCount})`}</Text>
            {here.changeCount === 0 ? (
              <Text dimColor mono={false}>{hereRow?.warning ? 'none listed: git warned (see the note below)' : 'clean'}</Text>
            ) : null}
            {(() => {
              const files = here.changes ?? []
              // opened for this worktree only (isAllChanges): another worktree's list starts short
              const drawn = changesDrawn.rows
              const toggle = () => update($, allChangesAtom, cur => (cur === here.path ? null : here.path))
              return [
                // keyed by status and raw path (a key may hold any character; only drawn text is
                // checked): a staged deletion and an untracked file can share a path
                ...uniqueKeys(drawn, file => `f:${file.code.trim()}:${file.path}`).map(([file, key]) => (
                  <Button key={key} plain onPress={() => openFile(file, null, here.path)}>
                    <Text color="yellow" mono wrap="truncate-end">{`  ${p(statusText(file))}`}</Text>
                  </Button>
                )),
                listEnd(drawn.length, changesIfAll, files.length, here.changeCount ?? 0, isAllChanges, MAX_CHANGES, 'changes', toggle, '  '),
              ]
            })()}
            {rule('rule:changes')}
          </Box>
        ) : null}

        {/* narrow: the sort buttons take their own line under the heading instead of squeezing it */}
        <Box key="list-head" flexDirection={isWide ? 'row' : 'column'} columnGap={1}>
          <Box flexGrow={1}>
            <Text weight="semibold" color="cyan" mono={false}>{`Worktrees (${snap.worktrees.length})`}</Text>
          </Box>
          <Box flexDirection="row" columnGap={1} alignItems="center">
            <Text dimColor mono={false}>sort</Text>
            {(['used', 'commit', 'name'] as const).map(key => (
              <Button
                key={`sort:${key}`}
                label={key}
                variant={sort === key ? 'primary' : undefined}
                onPress={() => setSort(key)}
              />
            ))}
          </Box>
        </Box>
        {isWide ? (
          <Box key="cols" flexDirection="row">
            <Box flexGrow={1}>
              <Text dimColor mono={false}>{mainRow ? `  main: ${p(mainRow.branch ?? 'detached')}` : ' '}</Text>
            </Box>
            <Box width={ageWidth} justifyContent="flex-end">
              <Text dimColor mono={false} weight={sort === 'used' ? 'semibold' : undefined}>used</Text>
            </Box>
            <Box width={ageWidth} justifyContent="flex-end">
              <Text dimColor mono={false} weight={sort === 'commit' ? 'semibold' : undefined}>commit</Text>
            </Box>
          </Box>
        ) : null}
        {rule('rule:cols')}

        {uniqueKeys(drawnRows, w => w.path).map(([w, id], index) => {
          const isSelected = selected === w.path
          const dirty = dirtyOf(w.dirty)
          const flags = [w.locked ? 'locked' : '', w.prunable ? 'prunable' : w.isMissing ? 'missing' : '']
            .filter(Boolean)
            .join(' ')
          const nameRoom = width - 2 - (dirty ? dirty.length + 1 : 0) - (isWide ? ageWidth * 2 : 0)
          const ages = `used ${age(w.usedMs, now)} · commit ${age(w.commitMs, now)}`
          return (
            <Box key={`row:${id}`} flexDirection="column">
              {index > 0 ? rule(`rule:${id}`, true) : null}
              <Box flexDirection="row">
                <Text color="green">{w.isHere ? '● ' : '  '}</Text>
                <Box flexGrow={1} flexShrink={1} flexDirection="row">
                  <Button
                    key={`wt:${id}`}
                    plain
                    dimColor={!w.isHere && !isSelected}
                    label={p(fit(w.name, nameRoom))}
                    onPress={() => update($, selectedAtom, path => (path === w.path ? null : w.path))}
                  />
                  {dirty ? <Text color="yellow" mono={false} tabular>{` ${dirty}`}</Text> : null}
                </Box>
                {isWide ? (
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor={sort !== 'used'} mono={false} tabular>{age(w.usedMs, now)}</Text>
                  </Box>
                ) : null}
                {isWide ? (
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor={sort !== 'commit'} mono={false} tabular>{age(w.commitMs, now)}</Text>
                  </Box>
                ) : null}
              </Box>
              <Box flexDirection="row">
                <Box flexShrink={1}>
                  <Text dimColor mono={false} wrap="truncate-end">{`    ${branchOf(w)}${isWide ? '' : ` · ${ages}`}`}</Text>
                </Box>
                {flags ? <Text color="red" mono={false}>{` ${flags}`}</Text> : null}
              </Box>
              {isSelected ? (
                <Box key="wt-detail" flexDirection="column" borderStyle="round" borderDimColor paddingX={1} marginLeft={2}>
                  <Text mono>{p(w.path)}</Text>
                  <Text dimColor mono={false} wrap="truncate-end">{`HEAD ${w.head.slice(0, 8)} ${p(fit(w.subject, 300))}`}</Text>
                  <Text dimColor mono={false} tabular>{`used ${stamp(w.usedMs)}`}</Text>
                  <Text dimColor mono={false} tabular>{`commit ${stamp(w.commitMs)}`}</Text>
                  <Text dimColor mono={false}>
                    {w.isMissing
                      ? 'uncommitted: not read (checkout or its .git file is missing)'
                      : w.dirty === null
                        ? 'uncommitted: not read'
                        : `uncommitted: ${w.dirty} path${w.dirty === 1 ? '' : 's'}`}
                  </Text>
                  <Box flexDirection="row" columnGap={1}>
                    <Button key="copy-name" label="Copy name" onPress={() => copy(basename(w.path), 'name')} />
                    <Button key="copy-path" label="Copy path" onPress={() => copy(w.path, 'path')} />
                  </Box>
                </Box>
              ) : null}
            </Box>
          )
        })}
        {drawnRows.length < rows.length ? (
          <Box key="rows-undrawn" flexDirection="column">
            <Text dimColor mono={false}>{`  … ${rows.length - drawnRows.length} more worktrees not drawn: too many for the pane (git worktree list shows them)`}</Text>
          </Box>
        ) : null}
        {rule('rule:end')}
        <Box key="legend" flexDirection="column">
          <Text dimColor mono={false} wrap="truncate-end">
            ● this session · ~n uncommitted · ~? not read · click a file to open it
          </Text>
          <Text dimColor mono={false} wrap="truncate-end">
            used = latest of commit, git index, Claude session
          </Text>
        </Box>
        {footer}
      </Box>
    )
  })
}
