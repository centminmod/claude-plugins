// Run with: claude plugin test <this plugin's folder>
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { WorktreeRow } from '../types'
import { ReadGate } from '../hooks/gate'
import type { Mode } from '../hooks/gate'
import {
  STATUS,
  age,
  cells,
  commitFilesArgs,
  displayNames,
  fileLines,
  findHere,
  firstCwd,
  fit,
  gitArgv,
  gitdirOf,
  latest,
  longProjectDir,
  mapLimit,
  parseAheadBehind,
  parseCommits,
  parseHeads,
  parseRepoInfo,
  parseWorktrees,
  projectDirName,
  resolvePath,
  samePath,
  sortWorktrees,
  worktreeOfAdmin,
} from '../hooks/git'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = 1_800_000_000_000
const sec = (ms: number) => Math.floor(ms / 1000)

const MAIN = '/repo/app'
// git lists this worktree through a symlinked parent; the session's real path is FEAT
const FEAT = '/repo/app/.claude/worktrees/feat-x'
const FEAT_LISTED = '/link/app/.claude/worktrees/feat-x'
const SPIKE = '/other/wt/app'
const ZETA = '/repo/app/.claude/worktrees/zeta'
const LOST = '/repo/app/.claude/worktrees/lost'
const GONE = '/gone/old'
const BARE = '/repo/bare.git'
const SHA = {
  main: 'a'.repeat(40),
  feat: 'b'.repeat(40),
  spike: 'c'.repeat(40),
  zeta: 'e'.repeat(40),
  lost: 'f'.repeat(40),
  gone: 'd'.repeat(40),
}

const record = (...fields: string[]) => `${fields.join('\0')}\0\0`
const WORKTREE_OUT = [
  record(`worktree ${MAIN}`, `HEAD ${SHA.main}`, 'branch refs/heads/main'),
  record(`worktree ${FEAT_LISTED}`, `HEAD ${SHA.feat}`, 'branch refs/heads/feat-x'),
  record(`worktree ${SPIKE}`, `HEAD ${SHA.spike}`, 'branch refs/heads/spike', 'locked'),
  record(`worktree ${ZETA}`, `HEAD ${SHA.zeta}`, 'branch refs/heads/zeta-branch'),
  record(`worktree ${LOST}`, `HEAD ${SHA.lost}`, 'branch refs/heads/lost', 'locked moved to a drive'),
  record(`worktree ${GONE}`, `HEAD ${SHA.gone}`, 'detached', 'prunable gitdir file points to non-existent location'),
].join('')
const BARE_OUT = [
  record(`worktree ${BARE}`, 'bare'),
  record(`worktree ${FEAT}`, `HEAD ${SHA.feat}`, 'branch refs/heads/feat-x'),
].join('')
// made with --separate-git-dir: git lists the git dir, not the main checkout (MAIN)
const STORE = '/store/app.git'
const SEPARATE_OUT = [
  record(`worktree ${STORE}`, `HEAD ${SHA.main}`, 'branch refs/heads/main'),
  record(`worktree ${FEAT_LISTED}`, `HEAD ${SHA.feat}`, 'branch refs/heads/feat-x'),
].join('')

// HEAD commit times, chosen so the used, commit and name orders all differ
const HEADS = [
  `${SHA.main}\t${sec(NOW - 2 * DAY)}\tmain work`,
  `${SHA.feat}\t${sec(NOW - 10 * DAY)}\tfeat: start`,
  `${SHA.spike}\t${sec(NOW - DAY)}\tspike: try\tit`,
  `${SHA.zeta}\t${sec(NOW - 20 * DAY)}\tzeta`,
  `${SHA.lost}\t${sec(NOW - 3 * DAY)}\tlost`,
]
const SIGNATURE = ['gpg: Signature made Tue', 'No signature']

const STATUS_OUT: Record<string, string> = {
  [FEAT]: ' M a.ts\n?? b.ts\n?? newdir/c.ts\n',
  [FEAT_LISTED]: ' M a.ts\n?? b.ts\n?? newdir/c.ts\n',
  [SPIKE]: ' M c.ts\n',
  [MAIN]: '',
  [ZETA]: '',
}
const ADMIN = `${MAIN}/.git/worktrees`
const GITDIR: Record<string, string> = {
  [`${FEAT_LISTED}/.git`]: `gitdir: ${ADMIN}/feat-x\n`,
  [`${SPIKE}/.git`]: `gitdir: ${ADMIN}/app\n`,
  [`${ZETA}/.git`]: `gitdir: ${ADMIN}/zeta\n`,
  // each admin dir names its worktree's .git file: lost's checkout is gone, its admin dir is not
  [`${ADMIN}/feat-x/gitdir`]: `${FEAT_LISTED}/.git\n`,
  [`${ADMIN}/app/gitdir`]: `${SPIKE}/.git\n`,
  [`${ADMIN}/zeta/gitdir`]: `${ZETA}/.git\n`,
  [`${ADMIN}/lost/gitdir`]: '../../../.claude/worktrees/lost/.git\n',
}
const INDEX: Record<string, number> = {
  [`${MAIN}/.git/index`]: NOW - 10 * DAY,
  [`${ADMIN}/feat-x/index`]: NOW - 3 * HOUR,
  [`${ADMIN}/app/index`]: NOW - 30 * DAY,
  // the index decides zeta's "used" age: its commit is 20 days old
  [`${ADMIN}/zeta/index`]: NOW - 30 * MIN,
  // and lost's, found through its admin dir: its checkout is gone
  [`${ADMIN}/lost/index`]: NOW - 25 * MIN,
}
type TFile = { name: string; mtimeMs: number; cwd: string | null; isLink?: boolean }
const PROJECTS = '/home/u/.claude/projects'
// keyed by the real path's encoding: the listed (symlinked) spelling has no transcripts
const TRANSCRIPTS: Record<string, TFile[]> = {
  [`${PROJECTS}/-repo-app--claude-worktrees-feat-x`]: [
    { name: 's1.jsonl', mtimeMs: NOW - 20 * MIN, cwd: FEAT },
    // a session started in .../feat_x lands in the same folder: not feat-x's
    { name: 's2.jsonl', mtimeMs: NOW - 5 * MIN, cwd: '/repo/app/.claude/worktrees/feat_x' },
    { name: 'old.jsonl', mtimeMs: NOW - 9 * DAY, cwd: null },
  ],
  // a symlinked transcript counts by its target's time
  [`${PROJECTS}/-other-wt-app`]: [{ name: 'l.jsonl', mtimeMs: NOW - 10 * MIN, cwd: SPIKE, isLink: true }],
}
const transcriptAt = (path: string): TFile | undefined => {
  const cut = path.lastIndexOf('/')
  return TRANSCRIPTS[path.slice(0, cut)]?.find(f => f.name === path.slice(cut + 1))
}

type Run = { args: string; cwd: string; locks?: string; lazy?: string; isClean: boolean }
type World = {
  cwd: string
  isRepo: boolean
  isBare: boolean
  isSeparate: boolean
  hasSignatures: boolean
  failStatus: Set<string>
  surfaces: string[]
  isOpen: boolean
  runs: Run[]
  copied: string[]
  store: Record<string, unknown>
}

const newWorld = (cwd = FEAT): World => ({
  cwd,
  isRepo: true,
  isBare: false,
  isSeparate: false,
  hasSignatures: false,
  failStatus: new Set(),
  surfaces: ['desktop'],
  isOpen: false,
  runs: [],
  copied: [],
  store: {},
})

const statusRuns = (w: World, cwd: string) => w.runs.filter(r => r.args.startsWith('status') && r.cwd === cwd).length

// The engine beneath the plugin: a fake git, file system, store, panes, clock and home.
function world(on: On, w: World): MockClock {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/home/u' })
  const ok = (stdout: string) => ({
    value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  const no = (stderr: string) => ({
    value: { exitCode: 128, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('store.get', (_$, e) => ({ value: w.store[e.key] }) as never)
  on('store.set', (_$, e) => {
    w.store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }) as never)
  on('session.cwd', () => ({ value: w.cwd }) as never)
  on('session.surfaces', () => ({ value: w.surfaces }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  on('process.run', (_$, e) => {
    const at = e.argv.indexOf('git')
    const args = e.argv.slice(at + 3).join(' ')
    const cwd = e.init?.cwd ?? ''
    const isClean = e.argv[0] === 'env' && e.argv.includes('GIT_DIR') && e.argv[at + 2] === 'core.fsmonitor=false'
    w.runs.push({ args, cwd, locks: e.init?.env?.GIT_OPTIONAL_LOCKS, lazy: e.init?.env?.GIT_NO_LAZY_FETCH, isClean })
    const junk = w.hasSignatures ? SIGNATURE : []
    if (args.startsWith('rev-parse --is-bare-repository')) {
      if (!w.isRepo) return no('fatal: not a git repository (or any of the parent directories): .git\n')
      return ok(w.isBare ? `true\n${BARE}\n` : w.isSeparate ? `false\n${STORE}\n` : `false\n${MAIN}/.git\n`)
    }
    if (args === 'rev-parse --path-format=absolute --git-dir') {
      return ok(w.isSeparate && w.cwd === MAIN ? `${STORE}\n` : `${STORE}/worktrees/feat-x\n`)
    }
    if (args === 'rev-parse --show-toplevel') return w.isBare ? no('fatal: this operation must be run in a work tree\n') : ok(`${w.cwd}\n`)
    if (args === 'worktree list --porcelain -z') return ok(w.isBare ? BARE_OUT : w.isSeparate ? SEPARATE_OUT : WORKTREE_OUT)
    if (args.startsWith('log --no-walk')) return ok([...junk, ...HEADS].join('\n'))
    if (args === STATUS.join(' ')) return w.failStatus.has(cwd) ? no('fatal: index file corrupt') : ok(STATUS_OUT[cwd] ?? '')
    if (args.startsWith(`rev-list --left-right --count refs/heads/main...${SHA.feat}`)) return ok('3\t2\n')
    if (args.startsWith('log -n20')) {
      return ok([...junk, `1234567\t${sec(NOW - 3 * HOUR)}\tfeat: add x`, `89abcde\t${sec(NOW - DAY)}\tfeat: start`].join('\n'))
    }
    if (args.startsWith('show') && args.includes('89abcde')) return ok('')
    if (args.startsWith('show')) return ok([...junk, 'M\ta.ts', 'A\tb.ts'].join('\n'))
    return no(`unexpected ${args}`)
  })
  on('fs.stat', (_$, e) => {
    if (e.resolve) {
      const real = e.path.startsWith('/link/') ? `/repo/${e.path.slice('/link/'.length)}` : e.path
      return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: real !== e.path, realPath: real } } as never
    }
    const at = INDEX[e.path] ?? transcriptAt(e.path)?.mtimeMs
    if (at === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: { kind: 'file', size: 1, mtimeMs: at, isLink: false } } as never
  })
  on('fs.read', (_$, e) => {
    const transcript = transcriptAt(e.path)
    if (transcript) {
      const line = transcript.cwd === null ? '{"type":"summary"}' : `{"type":"user","cwd":${JSON.stringify(transcript.cwd)}}`
      return { value: `${line}\n` } as never
    }
    const text = GITDIR[e.path]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text } as never
  })
  on('fs.list', (_$, e) => {
    if (e.path === ADMIN) {
      return {
        value: ['feat-x', 'app', 'zeta', 'lost'].map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })),
      } as never
    }
    const files = TRANSCRIPTS[e.path]
    if (files === undefined) throw new Error(`ENOENT ${e.path}`)
    return {
      value: [
        ...files.map(f =>
          f.isLink
            ? { name: f.name, kind: 'other', size: 0, mtimeMs: 0, isLink: true }
            : { name: f.name, kind: 'file', size: 9, mtimeMs: f.mtimeMs, isLink: false },
        ),
        { name: 'notes.txt', kind: 'file', size: 9, mtimeMs: NOW, isLink: false },
      ],
    } as never
  })
  on('command.register', () => ({ value: { command: 'worktrees' } }) as never)
  on('ui.open', () => {
    w.isOpen = true
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', () => {
    w.isOpen = false
    return { value: undefined } as never
  })
  on('ui.panes', () =>
    ({
      value: w.isOpen ? [{ id: 'worktrees', title: 'Worktrees', isShown: true, isFocused: false, isPlaced: true }] : [],
    }) as never,
  )
  on('ui.copy', (_$, e) => {
    w.copied.push(e.text)
    return { value: { isCopied: true } } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.log', () => ({ value: undefined }) as never)
  return clock
}

/** Lets timer callbacks and the reads they start run to the end. */
const settle = async (clock: MockClock) => {
  for (let i = 0; i < 30; i++) await clock.advance(0)
}

const PANE = {
  plugin: 'worktree-pane',
  component: 'Pane',
  requestId: 'worktrees',
  props: {
    title: 'Worktrees',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 120 },
    view: {},
  },
} as const

const openPane = ($: Engine) =>
  $.command.run({
    command: 'worktrees',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })

const startSession = ($: Engine, cwd = FEAT) => $.session.start({ cwd, surface: 'desktop', isInteractive: true })

const rowOrder = async (ui: { findAll: (q: { type: string }) => Promise<{ key: string | undefined }[]> }) =>
  (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('wt:')).map(k => k.slice(3))

describe('git.ts', () => {
  test('parses NUL-separated worktree records, a path with a newline included', () => {
    const wts = parseWorktrees(WORKTREE_OUT)
    expect(wts.map(w => w.path)).toEqual([MAIN, FEAT_LISTED, SPIKE, ZETA, LOST, GONE])
    expect(wts[4]).toEqual(expect.objectContaining({ locked: true, prunable: false }))
    expect(wts[5]).toEqual(expect.objectContaining({ prunable: true }))
    expect(wts[5]?.branch).toBeUndefined()
    expect(parseWorktrees(record('worktree /w/line\nbreak', 'HEAD abc', 'detached'))[0]?.path).toBe('/w/line\nbreak')
    expect(parseWorktrees(BARE_OUT)[0]?.bare).toBe(true)
  })

  test('repository info, heads, commits and counts; signature lines are not commits', () => {
    expect(parseRepoInfo('false\n/r/.git\n')).toEqual({ isBare: false, commonDir: '/r/.git' })
    expect(parseRepoInfo('true\n/r.git\n')).toEqual({ isBare: true, commonDir: '/r.git' })
    expect(parseRepoInfo('fatal: nope\n')).toBeNull()

    const heads = parseHeads([...SIGNATURE, ...HEADS].join('\n'))
    expect(heads.size).toBe(5)
    expect(heads.get(SHA.spike)).toEqual({ atMs: sec(NOW - DAY) * 1000, subject: 'spike: try\tit' })

    expect(parseHeads('gpg: key\t1700000000\tsigned').size).toBe(0)
    expect(parseCommits([...SIGNATURE, 'gpg: key\t1700000000\tsigned', 'abcd123\t100\tone', 'bad\tx\ty'].join('\n'))).toEqual([
      { sha: 'abcd123', atMs: 100_000, subject: 'one' },
    ])
    expect(fileLines(['gpg: Good signature', 'M\ta.ts', 'R100\told\tnew', ''].join('\n'))).toEqual(['M\ta.ts', 'R100\told\tnew'])
    expect(parseAheadBehind('3\t2\n')).toEqual({ behind: 3, ahead: 2 })
    expect(parseAheadBehind('fatal')).toBeNull()
  })

  test('argv: inherited routing removed, fsmonitor off, every untracked file, first-parent merges, no signatures', () => {
    const argv = gitArgv(STATUS)
    expect(argv.slice(0, 3)).toEqual(['env', '-u', 'GIT_DIR'])
    expect(argv).toContain('GIT_INDEX_FILE')
    expect(argv.slice(argv.indexOf('git'))).toEqual(['git', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all'])
    expect(commitFilesArgs('abc')).toEqual(expect.arrayContaining(['--diff-merges=first-parent', '--no-show-signature']))
  })

  test('gitdir, project folder names and times', () => {
    expect(gitdirOf('gitdir: /r/.git/worktrees/x\n', '/w')).toBe('/r/.git/worktrees/x')
    expect(gitdirOf('gitdir: ../r/.git/worktrees/x', '/w/')).toBe('/r/.git/worktrees/x')
    expect(resolvePath('/a/b/.git/worktrees/x', '../../../wt/.git')).toBe('/a/b/wt/.git')
    expect(worktreeOfAdmin('/wt/x/.git\n', '/r/.git/worktrees/x')).toBe('/wt/x')
    expect(worktreeOfAdmin('../../../wt/x/.git\n', '/r/.git/worktrees/x')).toBe('/r/wt/x')
    expect(firstCwd('{"type":"summary"}\n{"cwd":"/a/\\"q\\"","x":1}\n{"cwd":"/b"}')).toBe('/a/"q"')
    expect(firstCwd('{"type":"summary"}')).toBeNull()
    expect(gitdirOf('gitdir: C:/r/.git/worktrees/x', 'C:/w')).toBe('C:/r/.git/worktrees/x')
    expect(gitdirOf('gitdir: /r/admin \n', '/w')).toBe('/r/admin ')
    expect(gitdirOf('nonsense', '/w')).toBeNull()
    expect(projectDirName('/Users/g/www_git/app/.claude/worktrees/x')).toBe('-Users-g-www-git-app--claude-worktrees-x')
    const long = `-${'a'.repeat(250)}`
    expect(longProjectDir(long, [`${long.slice(0, 200)}-x1y2z3`, 'other'])).toBe(`${long.slice(0, 200)}-x1y2z3`)
    expect(longProjectDir(long, ['other'])).toBeNull()
    expect(latest([null, 5, 0, undefined, 3])).toBe(5)
    expect(latest([null, 0])).toBeNull()
    // a huge transcript folder is no reason to fail: no spread into a call
    expect(latest(Array.from({ length: 300_000 }, (_, i) => i + 1))).toBe(300_000)
  })

  test('names, paths, sorting and formatting', () => {
    expect(displayNames([MAIN, FEAT, SPIKE])).toEqual(['app (repo)', 'feat-x', 'app (wt)'])
    expect(displayNames(['/app', '/other/app'])).toEqual(['app', 'app (other)'])
    expect(displayNames(['/a/wt/app', '/b/wt/app'])).toEqual(['app (a/wt)', 'app (b/wt)'])
    expect(samePath('/repo/app/', '/repo/app')).toBe(true)
    expect(samePath('/repo/app\\', '/repo/app')).toBe(false)
    // which row is the session's: exact first, else the one row that matches ignoring case
    expect(findHere(['/R/a', '/r/b'], ['/R/a', '/r/b'], '/r/b', '/r/b')).toBe(1)
    expect(findHere(['/R/App', '/r/b'], ['/R/App', '/r/b'], '/r/app', '/r/app')).toBe(0)
    expect(findHere(['/r/APP', '/r/App'], ['/r/APP', '/r/App'], '/r/app', '/r/app')).toBe(-1)
    expect(findHere(['/r/x'], ['/r/x'], '/r/app', '/r/app')).toBe(-1)
    const row = (name: string, usedMs: number | null, commitMs: number | null, isMain = false): WorktreeRow => ({
      path: `/${name}`, name, branch: name, head: '', isMain, isHere: false, locked: false, prunable: false,
      isMissing: false, dirty: 0, commitMs, usedMs, subject: '',
    })
    const rows = [row('b', 1, 30), row('main', 0, 0, true), row('a', null, 20), row('c', 3, 10)]
    expect(sortWorktrees(rows, 'used').map(r => r.name)).toEqual(['main', 'c', 'b', 'a'])
    expect(sortWorktrees(rows, 'commit').map(r => r.name)).toEqual(['main', 'b', 'a', 'c'])
    expect(sortWorktrees(rows, 'name').map(r => r.name)).toEqual(['main', 'a', 'b', 'c'])
    expect([age(null, NOW), age(NOW, NOW), age(NOW - 5 * MIN, NOW), age(NOW - 3 * HOUR, NOW)]).toEqual(['?', 'now', '5m', '3h'])
    expect([age(NOW - 2 * DAY, NOW), age(NOW - 30 * DAY, NOW), age(NOW - 90 * DAY, NOW), age(NOW - 800 * DAY, NOW)]).toEqual(['2d', '4w', '3mo', '2y'])
    expect(fit('feature/very-long', 8)).toBe('feature…')
    expect(cells('界界')).toBe(4)
    expect(fit('界界界', 4)).toBe('界…')
  })

  test('mapLimit keeps order and its limit', async () => {
    let running = 0
    let most = 0
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async n => {
      running += 1
      most = Math.max(most, running)
      await Promise.resolve()
      running -= 1
      return n * 10
    })
    expect(out).toEqual([10, 20, 30, 40, 50])
    expect(most).toBe(2)
  })
})

describe('the read gate', () => {
  const gateOf = (busy: (isBusy: boolean) => Promise<unknown> = async () => undefined) => {
    const modes: Mode[] = []
    let release: () => void = () => undefined
    let isHeld = false
    const gate = new ReadGate<number>(async mode => {
      modes.push(mode)
      if (isHeld) await new Promise<void>(r => (release = r))
      return modes.length
    }, busy)
    return { gate, modes, hold: (h: boolean) => (isHeld = h), release: () => release() }
  }

  test('a request while a read runs gets null at once and one more read follows, full winning', async () => {
    const g = gateOf()
    g.hold(true)
    const first = g.gate.request('light')
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(g.modes).toEqual(['light'])
    expect(await g.gate.request('light')).toBeNull()
    expect(await g.gate.request('full')).toBeNull()
    g.hold(false)
    g.release()
    expect(await first).toBe(2)
    expect(g.modes).toEqual(['light', 'full'])
  })

  test('a request made before the first read starts is served by that read', async () => {
    const g = gateOf()
    const first = g.gate.request('light')
    expect(await g.gate.request('full')).toBeNull()
    expect(await first).toBe(1)
    expect(g.modes).toEqual(['full'])
  })

  test('a request during the final busy write is not dropped', async () => {
    let releaseBusy: () => void = () => undefined
    let reached: () => void = () => undefined
    const atFinal = new Promise<void>(r => (reached = r))
    let isHeld = false
    const g = gateOf(async isBusy => {
      if (isBusy || isHeld) return
      isHeld = true
      reached()
      await new Promise<void>(r => (releaseBusy = r))
    })
    const first = g.gate.request('full')
    await atFinal
    expect(g.modes).toEqual(['full'])
    expect(await g.gate.request('light')).toBeNull()
    releaseBusy()
    await first
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(g.modes).toEqual(['full', 'light'])
  })

  test('a rejected busy write or read never wedges the gate', async () => {
    let calls = 0
    const g = gateOf(async () => {
      calls += 1
      if (calls === 1) throw new Error('state.set denied')
    })
    await g.gate.request('full')
    expect(await g.gate.request('full')).not.toBeNull()
    const bad = new ReadGate<number>(async () => {
      throw new Error('boom')
    }, async () => undefined)
    expect(await bad.request('full')).toBeNull()
    expect(await bad.request('full')).toBeNull()
  })
})

describe('the pane', () => {
  test('lists worktrees with ages and sorts by used, commit and name, on terminal and desktop', async ($, on) => {
    const w = newWorld()
    world(on, w)
    const opened = await openPane($)
    expect(opened.text).toContain('6 worktrees, sorted by used')
    const gitRuns = w.runs.filter(r => r.args !== '')
    expect(gitRuns.length).toBeGreaterThan(5)
    // routing variables removed, optional locks and lazy fetching off, on every git call
    expect(gitRuns.every(r => r.isClean && r.locks === '0' && r.lazy === '1')).toBe(true)
    // no status where git would read another repository: a prunable or a .git-less locked worktree
    expect(statusRuns(w, GONE) + statusRuns(w, LOST)).toBe(0)

    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      // used: spike 10m (a symlinked transcript), feat 20m (its own transcript under its real
      // path, not the 5m one from feat_x), lost 25m (its admin dir's index), zeta 30m (its index)
      expect(await rowOrder(ui)).toEqual([MAIN, SPIKE, FEAT_LISTED, LOST, ZETA, GONE])
      for (const used of ['10m', '20m', '25m', '30m']) {
        expect(await ui.find({ type: 'Text', text: new RegExp(`^${used}$`) })).toBeDefined()
      }
      expect(await ui.find({ type: 'Text', text: /^5m$/ })).toBeUndefined()
      // the session is feat-x although git lists it through a symlink
      expect(await ui.find({ type: 'Text', text: 'feat-x' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /↑2 ↓3 vs main/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: ' ~3' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Uncommitted (3)' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: / missing$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'read just now' })).toBeDefined()

      await ui.press({ key: 'sort:commit' })
      expect(await rowOrder(ui)).toEqual([MAIN, SPIKE, LOST, FEAT_LISTED, ZETA, GONE])
      await ui.press({ key: 'sort:name' })
      expect(await rowOrder(ui)).toEqual([MAIN, SPIKE, FEAT_LISTED, LOST, GONE, ZETA])
      await ui.press({ key: 'sort:used' })
      await ui.unmount()
    }
  })

  test('failed reads show as not read, never as clean', async ($, on) => {
    const w = newWorld()
    w.failStatus.add(FEAT_LISTED)
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: 'Uncommitted (not read)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'clean' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: ' ~?' })).toBeDefined()
    await ui.unmount()
  })

  test('signature lines from log.showSignature add no commits', async ($, on) => {
    const w = newWorld()
    w.hasSignatures = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: 'Commits since main (2)' })).toBeDefined()
    await ui.press({ key: 'c:1234567' })
    expect(await ui.find({ type: 'Text', text: /gpg/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /M\ta\.ts/ })).toBeDefined()
    await ui.unmount()
  })

  test('a session in the bare repository lists its linked worktrees', async ($, on) => {
    const w = newWorld(BARE)
    w.isBare = true
    world(on, w)
    expect((await openPane($)).text).toContain('1 worktrees')
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: 'bare.git (bare repository)' })).toBeDefined()
    expect(await rowOrder(ui)).toEqual([FEAT])
    await ui.unmount()
  })

  test('--separate-git-dir: the main checkout is known from inside it, and flagged unknown elsewhere', async ($, on) => {
    const w = newWorld(MAIN)
    w.isSeparate = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await rowOrder(ui)).toEqual([MAIN, FEAT_LISTED])
    expect(await ui.find({ type: 'Text', text: 'app (main)' })).toBeDefined()
    expect(statusRuns(w, MAIN)).toBe(1)
    await ui.unmount()

    w.cwd = FEAT
    w.runs.length = 0
    await openPane($)
    const linked = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await rowOrder(linked)).toEqual([STORE, FEAT_LISTED])
    expect((await linked.find({ key: `wt:${STORE}` }))?.text).toContain('checkout unknown')
    // git is never run in the git dir as if it were a checkout
    expect(statusRuns(w, STORE)).toBe(0)
    await linked.unmount()
  })

  test('a row shows its detail and copies its name; a commit shows its files; a merge says so', async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    await ui.press({ key: `wt:${SPIKE}` })
    expect(await ui.find({ type: 'Text', text: SPIKE })).toBeDefined()
    await ui.press({ key: 'copy-name' })
    expect(w.copied).toEqual(['app'])

    await ui.press({ key: 'c:1234567' })
    expect(await ui.find({ type: 'Text', text: /M\ta\.ts/ })).toBeDefined()
    await ui.press({ key: 'c:1234567' })
    expect(await ui.find({ type: 'Text', text: /M\ta\.ts/ })).toBeUndefined()
    await ui.press({ key: 'c:89abcde' })
    expect(await ui.find({ type: 'Text', text: /no files changed against the first parent/ })).toBeDefined()

    expect((await ui.find({ key: 'close' }))?.props.role).toBe('dismiss')
    await ui.press({ key: 'close' })
    expect(w.isOpen).toBe(false)
    await ui.unmount()
  })

  test('the poll reads while the pane is up and drawing, lightly between full reads, and stops after Close', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await startSession($)
    await settle(clock)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const spike = statusRuns(w, SPIKE)
    const feat = statusRuns(w, FEAT_LISTED)

    // a light read: only the session's own worktree
    await clock.advance(POLL_MS)
    await settle(clock)
    expect(statusRuns(w, FEAT_LISTED)).toBe(feat + 1)
    expect(statusRuns(w, SPIKE)).toBe(spike)

    // five minutes after the last full read, every worktree again
    for (let i = 0; i < 4; i++) {
      await ui.redraw()
      await clock.advance(POLL_MS)
      await settle(clock)
    }
    expect(statusRuns(w, SPIKE)).toBe(spike + 1)

    // still listed but no longer drawing (the desktop close mark): left alone after one read
    await ui.unmount()
    await clock.advance(POLL_MS)
    await settle(clock)
    const before = w.runs.length
    await clock.advance(2 * POLL_MS)
    await settle(clock)
    expect(w.runs.length).toBe(before)

    // drawing again: reads again
    const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await clock.advance(POLL_MS)
    await settle(clock)
    expect(w.runs.length).toBeGreaterThan(before)

    // closed: nothing more
    await again.press({ key: 'close' })
    const closed = w.runs.length
    await clock.advance(3 * POLL_MS)
    await settle(clock)
    expect(w.runs.length).toBe(closed)
    await again.unmount()
  })

  test('a turn reads the session worktree only; the closed pane reads nothing', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await startSession($)
    await settle(clock)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const spike = statusRuns(w, SPIKE)
    const feat = statusRuns(w, FEAT_LISTED)
    await $.turn.complete(TURN)
    await settle(clock)
    expect(statusRuns(w, FEAT_LISTED)).toBe(feat + 1)
    expect(statusRuns(w, SPIKE)).toBe(spike)

    // a subagent's turn reads nothing
    const afterMain = w.runs.length
    await $.turn.complete({ ...TURN, agentId: 'a1' })
    await settle(clock)
    expect(w.runs.length).toBe(afterMain)

    await ui.press({ key: 'close' })
    const before = w.runs.length
    await $.turn.complete(TURN)
    await settle(clock)
    expect(w.runs.length).toBe(before)
    await ui.unmount()
  })

  test('the sort choice is kept across sessions', async ($, on) => {
    const w = newWorld()
    w.store.sort = 'name'
    const clock = world(on, w)
    await startSession($)
    await settle(clock)
    expect((await openPane($)).text).toContain('sorted by name')
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'sort:commit' })
    await ui.unmount()
    expect(w.store.sort).toBe('commit')
  })

  test('the main worktree shows no base; a widget shows a glance', async ($, on) => {
    const w = newWorld(MAIN)
    world(on, w)
    await openPane($)
    const dock = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await dock.find({ type: 'Text', text: 'app (repo) (main)' })).toBeDefined()
    expect(await dock.find({ type: 'Text', text: /Commits since/ })).toBeUndefined()
    expect(w.runs.some(r => r.args.startsWith('rev-list'))).toBe(false)
    await dock.unmount()

    const widget = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
    expect(await widget.find({ type: 'Text', text: 'app (repo)' })).toBeDefined()
    expect(await widget.find({ type: 'Button' })).toBeUndefined()
    await widget.unmount()
  })

  test('outside a repository the pane says why', async ($, on) => {
    const w = newWorld('/tmp/none')
    w.isRepo = false
    world(on, w)
    expect((await openPane($)).text).toContain('not a git repository')
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await ui.find({ type: 'Text', text: /not a git repository/ })).toBeDefined()
    await ui.unmount()
  })
})

describe('openOnStart', () => {
  test('opens off the start dispatch in a linked worktree', { options: { openOnStart: true } }, async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await startSession($)
    expect(w.isOpen).toBe(false)
    await settle(clock)
    expect(w.isOpen).toBe(true)
  })

  test('stays closed in the main checkout', { options: { openOnStart: true } }, async ($, on) => {
    const w = newWorld(MAIN)
    const clock = world(on, w)
    await startSession($, MAIN)
    await settle(clock)
    expect(w.isOpen).toBe(false)
  })

  test('reads nothing where no surface draws a pane', { options: { openOnStart: true } }, async ($, on) => {
    const w = newWorld()
    w.surfaces = []
    const clock = world(on, w)
    await startSession($)
    await settle(clock)
    expect(w.isOpen).toBe(false)
    expect(w.runs.length).toBe(0)
  })
})

const POLL_MS = 60_000
const TURN = { answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as const
