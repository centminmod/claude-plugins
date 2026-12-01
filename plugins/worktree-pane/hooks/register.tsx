/**
 * worktree-pane: every git worktree of the session's repository in a pane,
 * with its full name, branch, uncommitted count and two ages, sortable:
 *
 *   used    the latest of HEAD's commit, the worktree's git index file and its
 *           newest Claude Code transcript (~/.claude/projects/<encoded path>)
 *   commit  HEAD's committer time
 *
 * Above the list, the session's own worktree against the main worktree's
 * branch: ahead/behind, the commits since, and its uncommitted files.
 *
 * `/worktrees` opens it, `/worktrees close` closes it. Whether the pane is up
 * is the engine's record (`$.ui.panes()`), never a flag of the mod's own. While
 * it is shown and drawing, it reads every worktree on open, on Refresh and every
 * 5 minutes; after a turn, a `/cd` or a directory change, and on the other
 * minute ticks, it re-reads only the session's own worktree. One read runs at a
 * time (./gate.ts). Git runs by argv with the inherited GIT_DIR-style variables
 * removed, fsmonitor off, optional locks off (a `git status` of the mod's never
 * rewrites an index, which would count as "used") and lazy fetching off (a
 * partial clone never fetches). Nothing here writes to a repository.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, ProcessRunResult, Register } from 'claude-code'

import type { HereInfo, Snapshot, SortKey, WorktreeRow } from '../types'
import { ReadGate } from './gate'
import type { Mode } from './gate'
import {
  GIT_DIR,
  REPO_INFO,
  STATUS,
  TOPLEVEL,
  WORKTREES,
  age,
  aheadBehindArgs,
  basename,
  commitFilesArgs,
  displayNames,
  fileLines,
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
  statusLines,
  worktreeOfAdmin,
} from './git'

const PANE = 'worktrees'
const COMMAND = 'worktrees'
const TITLE = 'Worktrees'
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
const GIT_TIMEOUT_MS = 10_000
const PARALLEL = 4
const MAX_CHANGES = 12
const MAX_COMMIT_FILES = 15
const POLL_MS = 60_000
/** a poll reads every worktree this often; the ticks between read only the session's own */
const FULL_EVERY_MS = 5 * 60_000
/** a body narrower than this puts the ages on each row's second line */
const WIDE_COLUMNS = 50

const snapshotAtom = atom({ plugin: 'worktree-pane', key: 'snapshot' } as const, null, { shape: 'snapshot-2' })
const sortAtom = atom({ plugin: 'worktree-pane', key: 'sort' } as const, 'used')
const selectedAtom = atom({ plugin: 'worktree-pane', key: 'selected' } as const, null)
const detailAtom = atom({ plugin: 'worktree-pane', key: 'commitDetail' } as const, null, { shape: 'detail-2' })
const readingAtom = atom({ plugin: 'worktree-pane', key: 'isReading' } as const, false)
const startAtom = atom({ plugin: 'worktree-pane', key: 'isStartHandled' } as const, false)

// Module state, reset by a reload: the reads' gate and the latest snapshot this module made
// (a dispatch's own `$.state` reads are one moment, so a read never reads back its own write),
// and when the pane last drew and the last snapshot was published.
let gate: ReadGate<Snapshot> | null = null
let lastSnapshot: Snapshot | null = null
let renderedAtMs = 0
let publishedAtMs = 0
let lastPlacement = 'dock'
let commitAsk = 0

const firstLine = (text: string) => text.trim().split('\n')[0] ?? ''

const failed = (err: unknown): ProcessRunResult => ({
  exitCode: 1,
  stdout: '',
  stderr: String(err),
  isStdoutTruncated: false,
  isStderrTruncated: false,
})

const git = ($: EngineInterface, args: readonly string[], cwd: string) =>
  $.process.run(gitArgv(args), { cwd, env: GIT_ENV, timeoutMs: GIT_TIMEOUT_MS }).catch(failed)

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
    const head = await $.fs.read(file.path, { length: 16_384 }).catch(() => '')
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
        return { row, lines: null }
      }
      // A linked checkout must still hold its `.git` file: without it, git run in the folder
      // would read whichever repository encloses it (a locked worktree is never prunable).
      const dotGit = isMain ? null : await $.fs.read(`${w.path}/.git`).catch(() => null)
      const isMissing = isMain ? isMainUnknown : w.prunable || dotGit === null
      const gitdir = isMain ? info.commonDir : dotGit !== null ? gitdirOf(dotGit, w.path) : await adminOf(w.path)
      const status = isMissing ? null : await git($, STATUS, w.path)
      const statusOut = status ? okOut(status) : null
      const lines = statusOut === null ? null : statusLines(statusOut)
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
        dirty: lines ? lines.length : null,
        commitMs,
        usedMs: latest([commitMs, indexMs, claudeMs]),
        subject: head?.subject ?? '',
      }
      return { row, lines }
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
    const lines = hereRead.lines
    here = {
      path: hereRead.row.path,
      base,
      ahead: counts?.ahead ?? null,
      behind: counts?.behind ?? null,
      commits: !base ? [] : sinceOut === null ? null : parseCommits(sinceOut),
      changes: lines ? lines.slice(0, MAX_CHANGES) : null,
      changeCount: lines ? lines.length : null,
    }
  }

  return {
    root,
    isBare: info.isBare,
    worktrees: results.map(r => r.row),
    here,
    readAtMs: now,
    fullAtMs: isFull || !prev ? now : prev.fullAtMs,
    error: null,
    notes,
  }
}

async function publish($: EngineInterface, snap: Snapshot): Promise<void> {
  lastSnapshot = snap
  // the newest read wins, also over one a module had running before a reload
  await update($, snapshotAtom, cur => (cur && cur.readAtMs > snap.readAtMs ? cur : snap)).catch(() => undefined)
  publishedAtMs = await $.clock.now().catch(() => snap.readAtMs)
  const selected = await read($, selectedAtom).catch(() => null)
  if (selected && !snap.worktrees.some(w => w.path === selected)) await update($, selectedAtom, () => null).catch(() => undefined)
  const detail = await read($, detailAtom).catch(() => null)
  if (detail && !snap.here?.commits?.some(c => c.sha === detail.sha)) await update($, detailAtom, () => null).catch(() => undefined)
}

const gateOf = ($: EngineInterface): ReadGate<Snapshot> =>
  (gate ??= new ReadGate<Snapshot>(
    async mode => {
      const prev = lastSnapshot ?? (await read($, snapshotAtom).catch(() => null))
      const snap = await readSnapshot($, mode, prev).catch(async (err: unknown) =>
        errorSnapshot(await $.clock.now().catch(() => 0), String(err)),
      )
      await publish($, snap)
      return snap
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
  if (!(await isWatched($))) return
  const now = await $.clock.now()
  const isDue = !lastSnapshot || now - lastSnapshot.fullAtMs >= FULL_EVERY_MS
  await gateOf($).request(lastPlacement !== 'widget' && isDue ? 'full' : 'light')
}

/** After a turn or a directory change: the session's own worktree (all, when the repository changed). */
async function afterChange($: EngineInterface): Promise<void> {
  if (await isWatched($)) await gateOf($).request('light')
}

async function openPane($: EngineInterface) {
  return $.ui.open({ id: PANE, title: TITLE, columns: 64 }).catch((err: unknown) => {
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
  if (snap?.worktrees.some(w => w.isHere && !w.isMain)) await openPane($)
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
    // a reload can cut a read short: never leave "reading…" up
    await update($, readingAtom, () => false).catch(() => undefined)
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
      await $.ui.close({ id: PANE }).catch(() => undefined)
      return { text: 'Worktrees pane closed.' }
    }
    const opened = await openPane($)
    if (!opened) return { text: 'worktrees: the pane could not be opened (see the debug log).' }
    const unplaced = opened.isPlaced ? '' : ' It shows once a surface places it.'
    const snap = await gateOf($).request('full')
    if (!snap) return { text: `Worktrees pane opened; a read was already running and the pane updates when it ends.${unplaced}` }
    if (snap.error) return { text: `worktrees: ${snap.error}` }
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

  // Claude may have committed, branched or made a worktree during the turn
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) later($, () => afterChange($))
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const [snap, sort, selected, detail, isReading, now] = await Promise.all([
      read($, snapshotAtom),
      read($, sortAtom),
      read($, selectedAtom),
      read($, detailAtom),
      read($, readingAtom),
      $.clock.now(),
    ])
    renderedAtMs = now
    lastPlacement = e.props.placement
    const width = Math.max(24, e.props.bodyColumns - 1)
    const hereRow = snap?.worktrees.find(w => w.isHere)
    const here = snap?.here ?? null
    const branchOf = (w: WorktreeRow) => w.branch ?? `detached ${w.head.slice(0, 8)}`
    const track = (h: HereInfo) =>
      h.base && h.ahead !== null && h.behind !== null ? `↑${h.ahead} ↓${h.behind} vs ${h.base}` : ''
    const dirtyOf = (n: number | null) => (n === null ? '~?' : n > 0 ? `~${n}` : '')
    const title = snap?.isBare ? `${basename(snap.root)} (bare repository)` : basename(snap?.root ?? '')

    // the desktop app's small form of a minimized pane: a glance, no controls
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          <Text weight="semibold" wrap="truncate-end">
            {hereRow?.name ?? (title || 'worktrees')}
          </Text>
          <Text dimColor wrap="truncate-end">
            {[hereRow ? branchOf(hereRow) : '', here ? track(here) : '', here ? dirtyOf(here.changeCount) : '']
              .filter(Boolean)
              .join(' · ')}
          </Text>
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
      const current = await read($, detailAtom)
      if (current?.sha === sha) {
        await update($, detailAtom, () => null)
        return
      }
      const out = await git($, commitFilesArgs(sha), here?.path ?? snap?.root ?? '.')
      // a later press owns the detail
      if (ask !== commitAsk) return
      const text = okOut(out)
      const lines = text === null ? [`could not list files: ${firstLine(out.stderr) || 'git show failed'}`] : fileLines(text)
      const more = lines.length - MAX_COMMIT_FILES
      await update($, detailAtom, () => ({
        sha,
        lines:
          lines.length === 0
            ? ['no files changed against the first parent']
            : more > 0
              ? [...lines.slice(0, MAX_COMMIT_FILES), `… ${more} more`]
              : lines,
      }))
    }

    const readLine = isReading
      ? 'reading…'
      : snap
        ? age(snap.readAtMs, now) === 'now'
          ? 'read just now'
          : `read ${age(snap.readAtMs, now)} ago`
        : ''
    const footer = (
      <Box key="footer" flexDirection="column" marginTop={1}>
        <Box flexDirection="row" columnGap={1}>
          <Button key="refresh" label="Refresh" hotkey="r" onPress={() => gateOf($).request('full')} />
          {/* the desktop app's own close mark raises no ui.close (2.1.330), so the pane closes itself */}
          <Button key="close" label="Close" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />
        </Box>
        <Text dimColor wrap="truncate-end">
          {readLine}
        </Text>
        {(snap?.notes ?? []).map((note, i) => (
          <Text key={`note:${i}`} color="yellow" wrap="truncate-end">
            {note}
          </Text>
        ))}
      </Box>
    )

    if (!snap || snap.error) {
      return (
        <Box flexDirection="column">
          <Text color={snap?.error ? 'red' : undefined} dimColor={!snap?.error}>
            {snap?.error ?? 'Reading worktrees…'}
          </Text>
          {footer}
        </Box>
      )
    }

    const mainRow = snap.worktrees.find(w => w.isMain)
    const rows = sortWorktrees(snap.worktrees, sort)
    const ageWidth = 7
    const isWide = width >= WIDE_COLUMNS

    return (
      <Box flexDirection="column">
        <Text weight="semibold" wrap="truncate-end">
          {hereRow ? (hereRow.isMain ? `${hereRow.name} (main)` : hereRow.name) : title}
        </Text>
        {hereRow ? (
          <Text dimColor wrap="truncate-end">
            {[branchOf(hereRow), here ? track(here) : ''].filter(Boolean).join(' · ')}
          </Text>
        ) : null}

        {here?.base ? (
          <Box key="since" flexDirection="column" marginTop={1}>
            <Text weight="semibold" color="cyan">
              {here.commits === null
                ? `Commits since ${here.base} (not read)`
                : `Commits since ${here.base} (${here.commits.length}${here.ahead !== null && here.ahead > here.commits.length ? ` of ${here.ahead}` : ''})`}
            </Text>
            {here.commits?.length === 0 ? <Text dimColor>none</Text> : null}
            {(here.commits ?? []).map(c => (
              <Box key={`c-row:${c.sha}`} flexDirection="column">
                <Box flexDirection="row">
                  <Box flexGrow={1} flexShrink={1}>
                    <Button key={`c:${c.sha}`} plain dimColor={detail?.sha !== c.sha} onPress={() => showCommit(c.sha)}>
                      <Text color="yellow">{c.sha}</Text>
                      {` ${fit(c.subject, width - c.sha.length - ageWidth - 2)}`}
                    </Button>
                  </Box>
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor>{age(c.atMs, now)}</Text>
                  </Box>
                </Box>
                {detail?.sha === c.sha
                  ? detail.lines.map((line, i) => (
                      <Text key={`c-file:${i}`} dimColor wrap="truncate-end">{`    ${line}`}</Text>
                    ))
                  : null}
              </Box>
            ))}
          </Box>
        ) : null}

        {here ? (
          <Box key="changes" flexDirection="column" marginTop={1}>
            <Text weight="semibold" color="cyan">{`Uncommitted (${here.changeCount === null ? 'not read' : here.changeCount})`}</Text>
            {here.changeCount === 0 ? <Text dimColor>clean</Text> : null}
            {(here.changes ?? []).map((line, i) => (
              <Text key={`ch:${i}`} color="yellow" wrap="truncate-end">{`  ${line}`}</Text>
            ))}
            {here.changeCount !== null && here.changes && here.changeCount > here.changes.length ? (
              <Text dimColor>{`  … ${here.changeCount - here.changes.length} more`}</Text>
            ) : null}
          </Box>
        ) : null}

        <Box key="list-head" flexDirection="row" marginTop={1} columnGap={1}>
          <Box flexGrow={1}>
            <Text weight="semibold" color="cyan">{`Worktrees (${snap.worktrees.length})`}</Text>
          </Box>
          <Text dimColor>sort</Text>
          {(['used', 'commit', 'name'] as const).map(key => (
            <Button
              key={`sort:${key}`}
              label={key}
              variant={sort === key ? 'primary' : undefined}
              onPress={() => setSort(key)}
            />
          ))}
        </Box>
        {isWide ? (
          <Box key="cols" flexDirection="row">
            <Box flexGrow={1}>
              <Text dimColor>{mainRow ? `  main: ${mainRow.branch ?? 'detached'}` : ' '}</Text>
            </Box>
            <Box width={ageWidth} justifyContent="flex-end">
              <Text dimColor weight={sort === 'used' ? 'semibold' : undefined}>used</Text>
            </Box>
            <Box width={ageWidth} justifyContent="flex-end">
              <Text dimColor weight={sort === 'commit' ? 'semibold' : undefined}>commit</Text>
            </Box>
          </Box>
        ) : null}

        {rows.map(w => {
          const isSelected = selected === w.path
          const dirty = dirtyOf(w.dirty)
          const flags = [w.locked ? 'locked' : '', w.prunable ? 'prunable' : w.isMissing ? 'missing' : '']
            .filter(Boolean)
            .join(' ')
          const nameRoom = width - 2 - (dirty ? dirty.length + 1 : 0) - (isWide ? ageWidth * 2 : 0)
          const ages = `used ${age(w.usedMs, now)} · commit ${age(w.commitMs, now)}`
          return (
            <Box key={`row:${w.path}`} flexDirection="column">
              <Box flexDirection="row">
                <Text color="green">{w.isHere ? '● ' : '  '}</Text>
                <Box flexGrow={1} flexShrink={1} flexDirection="row">
                  <Button
                    key={`wt:${w.path}`}
                    plain
                    dimColor={!w.isHere && !isSelected}
                    label={fit(w.name, nameRoom)}
                    onPress={() => update($, selectedAtom, path => (path === w.path ? null : w.path))}
                  />
                  {dirty ? <Text color="yellow">{` ${dirty}`}</Text> : null}
                </Box>
                {isWide ? (
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor={sort !== 'used'}>{age(w.usedMs, now)}</Text>
                  </Box>
                ) : null}
                {isWide ? (
                  <Box width={ageWidth} justifyContent="flex-end">
                    <Text dimColor={sort !== 'commit'}>{age(w.commitMs, now)}</Text>
                  </Box>
                ) : null}
              </Box>
              <Box flexDirection="row">
                <Box flexShrink={1}>
                  <Text dimColor wrap="truncate-end">{`    ${branchOf(w)}${isWide ? '' : ` · ${ages}`}`}</Text>
                </Box>
                {flags ? <Text color="red">{` ${flags}`}</Text> : null}
              </Box>
              {isSelected ? (
                <Box key="wt-detail" flexDirection="column" borderStyle="round" borderDimColor paddingX={1} marginLeft={2}>
                  <Text>{w.path}</Text>
                  <Text dimColor wrap="truncate-end">{`HEAD ${w.head.slice(0, 8)} ${w.subject}`}</Text>
                  <Text dimColor>{`used ${stamp(w.usedMs)}`}</Text>
                  <Text dimColor>{`commit ${stamp(w.commitMs)}`}</Text>
                  <Text dimColor>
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
        <Text dimColor wrap="truncate-end">
          ● this session · ~ uncommitted (~? not read) · used = latest of commit, git index, Claude session
        </Text>
        {footer}
      </Box>
    )
  })
}
