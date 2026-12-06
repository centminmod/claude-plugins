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
  changeWord,
  commitFilesArgs,
  untrackedDiffArgs,
  headsArgs,
  sinceBaseArgs,
  commitDiffArgs,
  worktreeDiffArgs,
  cutLines,
  diffHunks,
  diffSections,
  drawable,
  blobArgs,
  diffHeaders,
  drawCost,
  parseNameStatusZ,
  quotedPath,
  parseStatusZ,
  printable,
  statusText,
  displayNames,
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
  [FEAT]: ' M a.ts\0?? b.ts\0?? newdir/c.ts\0',
  [FEAT_LISTED]: ' M a.ts\0?? b.ts\0?? newdir/c.ts\0',
  [SPIKE]: ' M c.ts\0',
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
// files a preview opens; b.ts is a symlink to a key that must never be read
const FILES: Record<string, { text: string; target?: string; lands?: string; bytes?: number; grows?: boolean }> = {
  [`${FEAT_LISTED}/a.ts`]: { text: 'keep\nnew line\n' },
  [`${FEAT_LISTED}/b.ts`]: { text: 'PRIVATE KEY', target: '/home/u/.ssh/id_ed25519' },
  [`${FEAT_LISTED}/newdir/c.ts`]: { text: '\u0000\u0001PNG' },
  [`${FEAT_LISTED}/new.ts`]: { text: 'hello\n' },
  [`${FEAT_LISTED}/nel.ts`]: { text: 'a\u0085b\n' },
  [`${FEAT_LISTED}/err.ts`]: { text: 'x\n' },
  // not a link, yet it lands elsewhere (a parent folder swapped for one)
  [`${FEAT_LISTED}/escape.ts`]: { text: 'SECRET\n', lands: '/elsewhere/escape.ts' },
  [`${FEAT_LISTED}/late.bin`]: { text: `${'x'.repeat(100)}\u0000` },
  [`${FEAT_LISTED}/late.txt`]: { text: `${'x'.repeat(8100)}\u0000tail\n` },
  // two Latin-1 bytes the engine reads as U+FFFD: 18 bytes on disk, more once re-encoded
  [`${FEAT_LISTED}/latin1.txt`]: { text: 'caf\ufffd au lait\nna\ufffdve', bytes: 18 },
  // a log written to while the pane reads it: each stat finds it longer
  [`${FEAT_LISTED}/grows.log`]: { text: 'one\ntwo\nthr', grows: true },
}
const EMPTY_TREE_ID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const SAFE = '--no-color --no-ext-diff --no-textconv --no-relative --submodule=short --ignore-submodules=none -O/dev/null --src-prefix=a/ --dst-prefix=b/ -U3 --inter-hunk-context=0'
const real = (path: string) => (path.startsWith('/link/') ? `/repo/${path.slice('/link/'.length)}` : path)
const DIRS = [MAIN, FEAT, FEAT_LISTED, SPIKE, ZETA, LOST, GONE, BARE, STORE]
const A_DIFF = ['diff --git a/a.ts b/a.ts', 'index 1111111..2222222 100644', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', ' keep', '-old line', '+new line', ''].join('\n')
const NEW_DIFF = ['diff --git a/b.ts b/b.ts', 'new file mode 100644', '--- /dev/null', '+++ b/b.ts', '@@ -0,0 +1 @@', '+hello', ''].join('\n')

const transcriptAt = (path: string): TFile | undefined => {
  const cut = path.lastIndexOf('/')
  return TRANSCRIPTS[path.slice(0, cut)]?.find(f => f.name === path.slice(cut + 1))
}

type Run = { args: string; cwd: string; locks?: string; lazy?: string; ceiling?: string; isClean: boolean }
type World = {
  cwd: string
  isRepo: boolean
  isBare: boolean
  isSeparate: boolean
  hasSignatures: boolean
  /** no commit yet: HEAD does not resolve */
  isUnborn: boolean
  /** the HEAD probe itself fails (not "no commit") */
  headFails: boolean
  /** while set, every `git status` waits for it */
  statusHold: Promise<void> | null
  /** what every `git status` prints on stderr while still exiting 0 */
  statusWarn: string
  /** the commit-times read (`git log --no-walk`) fails */
  headsFail: boolean
  /** `rev-parse --verify --quiet` (the HEAD and parent probes) exits 1 and says why */
  probeFail: boolean
  /** git cuts the diff of a.ts short: a second hunk that still adds up, and the output flagged truncated */
  diffCut: boolean | 'newline' | 'header'
  /** git cuts the diff of docs inside docs/api.md's section, after docs's own */
  docsCut: boolean
  /** while set, every file read waits for it */
  readHold: Promise<void> | null
  /** commit 1234567's parent probe exits 1 silently, as for a first commit */
  rootCommit: boolean
  /** `$.ui.panes()` fails */
  panesFail: boolean
  /** how many stats a growing file has had */
  stats: number
  /** a close leaves the pane listed */
  keepOpen: boolean
  /** git diff --no-index stops after the header, as when killed: exit 1, no hunk */
  diffStops: boolean
  /** the repository's common git dir is another one, all else as it was */
  otherCommon: boolean
  /** the pane is open but another pane's tab is in front of it */
  isBehind: boolean
  /** opens that asked the surface to raise the pane */
  focusOpens: number
  failStatus: Set<string>
  /** `git status` output by cwd */
  statusOut: Record<string, string>
  /** commit 1234567's `--name-status` lines */
  commitFiles: string[]
  surfaces: string[]
  isOpen: boolean
  runs: Run[]
  reads: string[]
  copied: string[]
  store: Record<string, unknown>
}

const newWorld = (cwd = FEAT): World => ({
  cwd,
  isRepo: true,
  isBare: false,
  isSeparate: false,
  hasSignatures: false,
  isUnborn: false,
  headFails: false,
  statusHold: null,
  statusWarn: '',
  headsFail: false,
  probeFail: false,
  diffCut: false,
  docsCut: false,
  readHold: null,
  rootCommit: false,
  panesFail: false,
  stats: 0,
  keepOpen: false,
  diffStops: false,
  otherCommon: false,
  isBehind: false,
  focusOpens: 0,
  failStatus: new Set(),
  statusOut: { ...STATUS_OUT },
  commitFiles: ['M\ta.ts', 'A\tb.ts', 'D\tgone.ts'],
  surfaces: ['desktop'],
  isOpen: false,
  runs: [],
  reads: [],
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
    const args = e.argv.slice(at + 12).join(' ')
    const cwd = e.init?.cwd ?? ''
    const isClean =
      e.argv[0] === 'env' && e.argv.includes('GIT_DIR') && e.argv[at + 1] === '--literal-pathspecs' && e.argv[at + 3] === 'core.fsmonitor=false' &&
      e.argv[at + 5] === 'core.quotePath=true' && e.argv[at + 7] === 'diff.autoRefreshIndex=false'
    w.runs.push({ args, cwd, locks: e.init?.env?.GIT_OPTIONAL_LOCKS, lazy: e.init?.env?.GIT_NO_LAZY_FETCH, ceiling: e.init?.env?.GIT_CEILING_DIRECTORIES, isClean })
    const junk = w.hasSignatures ? SIGNATURE : []
    if (args.startsWith('rev-parse --is-bare-repository')) {
      if (!w.isRepo) return no('fatal: not a git repository (or any of the parent directories): .git\n')
      return ok(w.isBare ? `true\n${BARE}\n` : w.isSeparate ? `false\n${STORE}\n` : w.otherCommon ? 'false\n/elsewhere/app/.git\n' : `false\n${MAIN}/.git\n`)
    }
    if (args === 'rev-parse --path-format=absolute --git-dir') {
      return ok(w.isSeparate && w.cwd === MAIN ? `${STORE}\n` : `${STORE}/worktrees/feat-x\n`)
    }
    if (args === 'rev-parse --show-toplevel') return w.isBare ? no('fatal: this operation must be run in a work tree\n') : ok(`${w.cwd}\n`)
    if (args === 'worktree list --porcelain -z') return ok(w.isBare ? BARE_OUT : w.isSeparate ? SEPARATE_OUT : WORKTREE_OUT)
    if (args.startsWith('log --no-walk')) return w.headsFail ? no('fatal: bad object') : ok([...junk, ...HEADS].join('\n'))
    if (args === STATUS.join(' ') && w.statusHold) {
      const out = w.failStatus.has(cwd) ? no('fatal: index file corrupt') : ok(w.statusOut[cwd] ?? '')
      return w.statusHold.then(() => out) as never
    }
    if (args === STATUS.join(' ') && w.statusWarn) return { value: { exitCode: 0, stdout: w.statusOut[cwd] ?? '', stderr: `${w.statusWarn}\n`, isStdoutTruncated: false, isStderrTruncated: false } }
    if (args === STATUS.join(' ')) return w.failStatus.has(cwd) ? no('fatal: index file corrupt') : ok(w.statusOut[cwd] ?? '')
    if (args.startsWith(`rev-list --left-right --count refs/heads/main...${SHA.feat}`)) return ok('3\t2\n')
    if (args.startsWith('log -n20')) {
      return ok([...junk, `1234567\t${sec(NOW - 3 * HOUR)}\tfeat: add x`, `89abcde\t${sec(NOW - DAY)}\tfeat: start`].join('\n'))
    }
    if (args.startsWith('rev-parse --verify --quiet ') && w.probeFail) return { value: { exitCode: 1, stdout: '', stderr: 'fatal: unable to read index\n', isStdoutTruncated: false, isStderrTruncated: false } }
    if (args === 'rev-parse --verify --quiet 1234567^' && w.rootCommit) return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (args === 'rev-parse --verify --quiet 1234567^') return ok(`${SHA.main}\n`)
    // real git: a HEAD at a missing object still verifies; the diff against it then fails
    if (args === 'rev-parse --verify --quiet HEAD') return w.isUnborn ? { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } : ok(`${SHA.feat}\n`)
    if (args === 'hash-object -t tree /dev/null') return ok(`${EMPTY_TREE_ID}\n`)
    // every preview diff carries the safe flags, or the fake refuses it
    if (args.startsWith('diff ') && !args.includes(SAFE)) return no(`unsafe diff: ${args}`)
    if (args.startsWith('show ') && !args.includes('--name-status') && !args.includes(SAFE)) return no(`unsafe show: ${args}`)
    if (args.startsWith('diff HEAD') && w.headFails) return no('fatal: bad object HEAD')
    if (args.startsWith('diff HEAD') && args.endsWith('-- a.ts') && w.diffCut) {
      // cut inside a hunk's last line, right after a line's end, or inside the next file's header
      const stdout = w.diffCut === 'newline' ? A_DIFF : w.diffCut === 'header' ? `${A_DIFF}diff --` : `${A_DIFF}@@ -9,1 +9,1 @@\n-x\n+y`
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: true, isStderrTruncated: false } }
    }
    // a rename whose old path is now a folder: git prints the folder's files first, and the cut falls among them
    if (args.startsWith('diff HEAD') && args.endsWith('-M -- a z')) {
      const stdout = ['diff --git a/a/inner.txt b/a/inner.txt', 'new file mode 100644', '--- /dev/null', '+++ b/a/inner.txt', '@@ -0,0 +1,900 @@', '+x'].join('\n')
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: true, isStderrTruncated: false } }
    }
    if (args.startsWith('diff HEAD') && args.endsWith('-- a.ts')) return ok(A_DIFF)
    if (args.startsWith(`diff ${EMPTY_TREE_ID}`) && args.endsWith('-- a.ts')) return ok(A_DIFF)
    if (args.startsWith('diff HEAD') && args.endsWith('-- nel.ts')) return ok(['diff --git a/nel.ts b/nel.ts', '--- a/nel.ts', '+++ b/nel.ts', '@@ -1 +1 @@', '-a', '+a\u0085b', ''].join('\n'))
    // --no-index exits 1 when the files differ, and 1 for an error too (with no patch)
    if (args.startsWith('diff --no-index') && w.diffStops) {
      return { value: { exitCode: 1, stdout: 'diff --git a/new.ts b/new.ts\nnew file mode 100644\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (args.startsWith('diff --no-index') && args.endsWith(`-- /dev/null ${real(FEAT_LISTED)}/new.ts`)) return { value: { exitCode: 1, stdout: NEW_DIFF, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (args.startsWith('diff --no-index')) return { value: { exitCode: 1, stdout: '', stderr: "error: Could not access 'x'\n", isStdoutTruncated: false, isStderrTruncated: false } }
    if (args.startsWith('show') && args.includes('--name-status')) {
      return args.includes('89abcde') ? ok('') : ok(`${w.commitFiles.map(line => line.split('\t').join('\0')).join('\0')}\0`)
    }
    if (args.startsWith('show') && args.endsWith('1234567 -- a.ts')) return ok(A_DIFF)
    if (args === 'cat-file blob 1234567^:gone.ts') return ok('was here\n')
    if (args === 'cat-file blob :0:gone2.ts') return ok('from the index\n')
    if (args === 'cat-file blob :0:2:notes') return ok('the file named 2:notes\n')
    if (args.startsWith(`diff ${EMPTY_TREE_ID}`) && args.endsWith('-- staged.ts')) return ok(['diff --git a/staged.ts b/staged.ts', 'new file mode 100644', '--- /dev/null', '+++ b/staged.ts', '@@ -0,0 +1 @@', '+first', ''].join('\n'))
    // a deleted file `docs` whose path is now a folder: git prints the folder's files too
    if (args.startsWith('diff HEAD') && args.endsWith('-- cr.ts')) return ok(['diff --git a/cr.ts b/cr.ts', '--- a/cr.ts', '+++ b/cr.ts', '@@ -1 +1 @@', '-see', '+see\rBinary files are skipped', ''].join('\n'))
    if (args.startsWith('diff HEAD') && args.endsWith('-- docs') && w.docsCut) {
      const out = ['diff --git a/docs b/docs', 'deleted file mode 100644', '--- a/docs', '+++ /dev/null', '@@ -1 +0,0 @@', '-doc v1', 'diff --git a/docs/api.md b/docs/api.md', 'new file mode 100644', '--- /dev/null', '+++ b/docs/api.md', '@@ -0,0 +1,3 @@', '+api'].join('\n')
      return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: true, isStderrTruncated: false } }
    }
    if (args.startsWith('diff HEAD') && args.endsWith('-- docs')) return ok(['diff --git a/docs b/docs', 'deleted file mode 100644', '--- a/docs', '+++ /dev/null', '@@ -1 +0,0 @@', '-doc v1', 'diff --git a/docs/api.md b/docs/api.md', 'new file mode 100644', '--- /dev/null', '+++ b/docs/api.md', '@@ -0,0 +1 @@', '+api', ''].join('\n'))
    return no(`unexpected ${args}`)
  })
  on('fs.stat', (_$, e) => {
    // a listed file by its own spelling, or by the real path a first stat gave
    const file = FILES[e.path] ?? Object.entries(FILES).find(([key]) => real(key) === e.path && key !== e.path)?.[1]
    if (file) {
      return {
        value: {
          kind: 'file',
          // bytes on disk, as the engine counts; a growing file is longer at every look
          size: (file.bytes ?? new TextEncoder().encode(file.text).length) + (file.grows ? 10 * w.stats++ : 0),
          mtimeMs: NOW,
          isLink: file.target !== undefined,
          ...(e.resolve ? { realPath: file.target ?? file.lands ?? real(e.path) } : {}),
        },
      } as never
    }
    // a worktree folder resolves (through /link/ to /repo/); a path nothing knows does not exist
    if (e.resolve && DIRS.some(dir => samePath(dir, e.path))) {
      return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: real(e.path) !== e.path, realPath: real(e.path) } } as never
    }
    const at = INDEX[e.path] ?? transcriptAt(e.path)?.mtimeMs
    if (at === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: { kind: 'file', size: 1, mtimeMs: at, isLink: false } } as never
  })
  on('fs.read', (_$, e) => {
    w.reads.push(e.path)
    // the pane reads a file where its check landed: the real path of a listed one
    const file = Object.entries(FILES).find(([key]) => real(key) === e.path && key !== e.path)?.[1]
    // the first `length` bytes, as the engine reads them
    const length = (e as { length?: number }).length
    const bytes = new TextEncoder().encode(file?.text ?? '')
    const head = file && length !== undefined && bytes.length > length ? new TextDecoder().decode(bytes.slice(0, length)) : file?.text
    if (file) return (w.readHold ? w.readHold.then(() => ({ value: head })) : { value: head }) as never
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
  on('ui.open', (_$, e) => {
    w.isOpen = true
    // a focus open raises the pane over the tab in front of it
    if (e.focus) {
      w.focusOpens += 1
      w.isBehind = false
    }
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', () => {
    // a hook elsewhere can keep the pane open without refusing the close
    if (!w.keepOpen) w.isOpen = false
    return { value: undefined } as never
  })
  on('ui.panes', () => {
    if (w.panesFail) throw new Error('panes unavailable')
    return {
      value: w.isOpen ? [{ id: 'worktrees', title: 'Worktrees', isShown: !w.isBehind, isFocused: false, isPlaced: true }] : [],
    } as never
  })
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

/** the number a drawn Text matching `re` (one capture group) shows; fails the test when none is drawn */
const countIn = async (ui: { find: (q: { type: 'Text'; text: RegExp }) => Promise<{ text?: string } | undefined> }, re: RegExp) => {
  const shown = await ui.find({ type: 'Text', text: re })
  expect(shown).toBeDefined()
  return Number(re.exec(shown?.text ?? '')?.[1])
}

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
    expect(parseAheadBehind('3\t2\n')).toEqual({ behind: 3, ahead: 2 })
    expect(parseAheadBehind('fatal')).toBeNull()
  })

  test('argv: inherited routing removed, literal paths, fsmonitor off, no index refresh, every untracked file, -z, first-parent merges, no signatures', () => {
    const argv = gitArgv(STATUS)
    expect(argv.slice(0, 3)).toEqual(['env', '-u', 'GIT_DIR'])
    const unset = [
      'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS',
      'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_DIFF_OPTS', 'GIT_EXTERNAL_DIFF', 'GIT_ATTR_SOURCE', 'GIT_CONFIG',
      'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_SHALLOW_FILE', 'GIT_REFERENCE_BACKEND', 'GIT_TRACE', 'GIT_TRACE2',
      'GIT_TRACE2_EVENT', 'GIT_TRACE2_PERF', 'GIT_TRACE_PACKET', 'GIT_TRACE_PERFORMANCE', 'GIT_TRACE_SETUP', 'GIT_TRACE_CURL',
      'GIT_TRACE_REFS', 'GIT_TRACE_PACK_ACCESS', 'GIT_TRACE_SHALLOW', 'GIT_TRACE_FSMONITOR', 'GIT_TRACE_PACKFILE',
      'GIT_TRACE_WORKING_TREE_ENCODING',
    ]
    for (const name of unset) expect(argv[argv.indexOf(name) - 1]).toBe('-u')
    // the caller's own opt-out of replace refs stays
    expect(argv).not.toContain('GIT_NO_REPLACE_OBJECTS')
    expect(argv.slice(argv.indexOf('git'))).toEqual([
      'git', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=true', '-c', 'diff.autoRefreshIndex=false', '-c', 'diff.suppressBlankEmpty=false', '-c', 'log.showRoot=true',
      'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=none',
    ])
    expect(commitFilesArgs('abc')).toEqual(expect.arrayContaining(['--diff-merges=first-parent', '--no-show-signature', '-z', '--name-status', '--ignore-submodules=none']))
    // subjects come as UTF-8, whatever i18n.logOutputEncoding says
    expect(headsArgs(['abc'])).toContain('--encoding=UTF-8')
    expect(sinceBaseArgs('main', 'abc')).toContain('--encoding=UTF-8')
  })

  test('diff pairing: -M for a rename, copies looked for harder, no pairing otherwise', () => {
    expect(worktreeDiffArgs('HEAD', 'x', null)).toContain('--no-renames')
    expect(worktreeDiffArgs('HEAD', 'x', null)).not.toContain('-M')
    expect(worktreeDiffArgs('HEAD', 'new', 'old', 'R ')).toEqual(expect.arrayContaining(['-M', '--', 'old', 'new']))
    expect(worktreeDiffArgs('HEAD', 'new', 'old', 'R ')).not.toContain('--no-renames')
    expect(worktreeDiffArgs('HEAD', 'copy', 'src', 'C ')).toEqual(expect.arrayContaining(['-C', '--find-copies-harder']))
    expect(worktreeDiffArgs('HEAD', 'copy', 'src', 'C ')).not.toContain('-M')
    expect(commitDiffArgs('abc', 'x', null)).toContain('--no-renames')
    expect(commitDiffArgs('abc', 'new', 'old')).toContain('-M')
    // a name read as an option or standard input gets ./; the checked absolute path stays as it is
    expect(untrackedDiffArgs('-').at(-1)).toBe('./-')
    expect(untrackedDiffArgs('/w/x/-').at(-1)).toBe('/w/x/-')
    // a copy's source is another file: its own section is never this file's
    expect(diffHeaders('copy', 'src', 'C ')).toEqual(['diff --git a/src b/copy', 'diff --git a/copy b/copy'])
    expect(diffHeaders('new', 'old', 'R ')).toContain('diff --git a/old b/old')
    // output cut inside a hunk that no longer adds up: that hunk goes, the whole one before it stays
    expect(diffHunks(`${A_DIFF}@@ -9,2 +9,2 @@\n-x\n`, 1000, 100, true)?.hunks).toBe(1)
  })

  test('printable and drawable: every listed invisible character replaced, the joiners kept', () => {
    const hidden = ['\xa0', '\xad', '\u034f', '\u17b4', '\u180b', '\u2000', '\u200a', '\u2029', '\u202b', '\u202c', '\u202d', '\u202f', '\u205f', '\u3000', '\ufe00', '\u{1bca0}', '\u{1d173}', '\u{e0100}', '\u061c', '\u115f', '\u1160', '\u180e', '\u200b', '\u200e', '\u200f', '\u2028', '\u202a', '\u202e', '\u2060', '\u2066', '\u2069', '\u206f', '\u2800', '\u3164', '\ufeff', '\uffa0', '\ufff9', '\ufffb', '\u{e0001}', '\u{e0041}', '\u{e007f}']
    for (const c of hidden) expect(printable(`a${c}b`)).toBe('a\ufffdb')
    expect(printable('a\u200c\u200db')).toBe('a\u200c\u200db')
    // the emoji presentation selector stays
    expect(printable('\u2764\ufe0f')).toBe('\u2764\ufe0f')
    expect(printable('\u{1f44d}\u{1f3fd} \u{1f468}\u200d\u{1f469}')).toBe('\u{1f44d}\u{1f3fd} \u{1f468}\u200d\u{1f469}')
    for (const c of ['\u061c', '\u200e', '\u200f', '\u2028', '\u2029', '\u202a', '\u202e', '\u2066', '\u2069']) expect(drawable(`a${c}b`)).toBe('a\ufffdb')
    expect(drawable('a\tb\nc')).toBe('a\tb\nc')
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
      isMissing: false, dirty: 0, warning: null, commitMs, usedMs, subject: '',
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

describe('file preview helpers', () => {
  test('paths: -z records split, renames in either column, names kept as they are', () => {
    // git prints these raw under -z: spaces, an arrow, emoji, a C1 byte, a newline
    expect(parseStatusZ(' M a.ts\0?? dir with space/x.ts\0')).toEqual([
      { code: ' M', path: 'a.ts', oldPath: null },
      { code: '??', path: 'dir with space/x.ts', oldPath: null },
    ])
    expect(parseStatusZ('R  new.ts\0old -> x.ts\0 R moved.txt\0big.txt\0?? 😀\u0085\nname\0')).toEqual([
      { code: 'R ', path: 'new.ts', oldPath: 'old -> x.ts' },
      { code: ' R', path: 'moved.txt', oldPath: 'big.txt' },
      { code: '??', path: '😀\u0085\nname', oldPath: null },
    ])
    expect(parseStatusZ('bad\0')).toEqual([])
    expect(parseNameStatusZ('M\0a.ts\0R100\0old.ts\0new.ts\0C75\0s\0t\0D\0gone.ts\0')).toEqual([
      { code: 'M', path: 'a.ts', oldPath: null },
      { code: 'R', path: 'new.ts', oldPath: 'old.ts' },
      { code: 'C', path: 't', oldPath: 's' },
      { code: 'D', path: 'gone.ts', oldPath: null },
    ])
    expect(statusText({ code: 'R ', path: 'n', oldPath: 'o' })).toBe('R  o -> n')
    expect(printable('a\u0085b\u001b[1m\tc\nd')).toBe('a\ufffdb\ufffd[1m\ufffdc\ufffdd')
    expect([' M', '??', 'D ', 'A ', 'UU'].map(code => changeWord({ code, path: 'x', oldPath: null }))).toEqual([
      'modified', 'untracked', 'deleted', 'added', 'conflicted',
    ])
    expect(changeWord({ code: 'R ', path: 'n', oldPath: 'o' })).toBe('renamed from o')
  })

  test('drawing: every file header stripped, whole hunks only, whole lines only, control characters replaced', () => {
    const two = `${A_DIFF}@@ -9,1 +9,1 @@\n-x\n+y\n`
    expect(diffHunks(A_DIFF, 1000, 100)).toEqual({ source: '@@ -1,2 +1,2 @@\n keep\n-old line\n+new line', hunks: 1, shown: 1 })
    // drawn cost counts each newline as two characters: the first hunk costs 44, both 69
    expect(diffHunks(two, 68, 100)?.shown).toBe(1)
    expect(diffHunks(two, 69, 100)?.shown).toBe(2)
    expect(diffHunks(two, 1000, 4)?.shown).toBe(1)
    expect(diffHunks(two, 45, 100)?.hunks).toBe(2)
    expect(diffHunks(two, 10, 100)?.shown).toBe(0)
    // a type change: git prints two sections for one path; the second header is not drawn
    const typeChange = `${A_DIFF}diff --git a/a.ts b/a.ts\nnew file mode 120000\nindex 0000000..1\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1 @@\n+target\n`
    expect(diffHunks(typeChange, 1000, 100)?.source).toBe('@@ -1,2 +1,2 @@\n keep\n-old line\n+new line\n@@ -0,0 +1 @@\n+target')
    expect(diffHunks('Binary files a/x and b/x differ\n', 1000, 100)).toBeNull()
    expect(cutLines('a\nbb\nccc\n', 100, 2)).toEqual({ source: 'a\nbb', lines: 3, shown: 2, isLineCut: false })
    // an exact fit fits: separators are counted between lines only
    expect(cutLines('a\nbb\nccc\n', 5, 100)).toEqual({ source: 'a\nbb', lines: 3, shown: 2, isLineCut: false })
    expect(cutLines('a\nbb\nccc\n', 4, 100)).toEqual({ source: 'a', lines: 3, shown: 1, isLineCut: false })
    // a first line cut to fit counts each character as the drawing does: a control character is six
    expect(cutLines('\u0001'.repeat(100), 60, 10).source).toBe('\u0001'.repeat(10))
    expect(cutLines('x'.repeat(10), 10, 100)).toEqual({ source: 'x'.repeat(10), lines: 1, shown: 1, isLineCut: false })
    // a first line too long to draw whole keeps its start
    expect(cutLines(`${'y'.repeat(20)}\nz\n`, 8, 100)).toEqual({ source: 'y'.repeat(8), lines: 2, shown: 1, isLineCut: true })
    expect(drawCost('a"b\\c\td\ne')).toBe(13)
    // a hunk whose lines do not add up to its header was cut: it and what follows are left out
    expect(diffHunks('@@ -1,2 +1,2 @@\n-a\n+b\n', 1000, 100)).toBeNull()
    expect(diffHunks(`${A_DIFF}@@ -9,2 +9,2 @@\n-x\n`, 1000, 100)?.hunks).toBe(1)
    // output git cut short: its last hunk can end inside a line that still adds up, so it goes too
    expect(diffHunks(A_DIFF, 1000, 100, true)).toBeNull()
    expect(diffHunks(two, 1000, 100, true)?.hunks).toBe(1)
    // only the sections under the clicked file's own header count
    const folder = ['diff --git a/docs b/docs', '@@ -1 +0,0 @@', '-v1', 'diff --git a/docs/api.md b/docs/api.md', '@@ -0,0 +1 @@', '+api', ''].join('\n')
    expect(diffHunks(diffSections(folder, diffHeaders('docs', null)), 1000, 100)?.source).toBe('@@ -1 +0,0 @@\n-v1')
    expect(diffHeaders('n', 'o')).toEqual(['diff --git a/o b/n', 'diff --git a/n b/n', 'diff --git a/o b/o'])
    expect(quotedPath('a b.ts')).toBe('a b.ts')
    expect(quotedPath('a/é"\t.ts')).toBe('"a/\\303\\251\\"\\t.ts"')
    expect(blobArgs('', '2:notes')).toEqual(['cat-file', 'blob', ':0:2:notes'])
    expect(blobArgs('HEAD', 'x')).toEqual(['cat-file', 'blob', 'HEAD:x'])
    expect(printable('rtl\u202egnp.exe\u200b')).toBe('rtl\ufffdgnp.exe\ufffd')
    expect(drawable('a\r\nb\u0001\u0085\tc')).toBe('a\nb\ufffd\ufffd\tc')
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
      // solid rules after the header, the commits, the uncommitted files, the column labels and the
      // list; a dashed one between each two of the six rows
      const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
      const solid = texts.filter(t => /^─+$/.test(t))
      expect(solid.length).toBe(5)
      expect(texts.filter(t => /^┈+$/.test(t)).length).toBe(5)
      // exactly the body's width on the terminal (its clip would add an ellipsis); twice it on
      // desktop, whose glyph is narrower than its cells, clipped there with no ellipsis
      expect(solid[0]?.length).toBe(surface === 'terminal' ? 69 : 138)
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
    expect(await ui.find({ type: 'Text', text: /M {2}a\.ts/ })).toBeDefined()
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

  test('a row shows its detail and copies its name; a commit shows its files; one with none against its first parent says so', async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    await ui.press({ key: `wt:${SPIKE}` })
    expect(await ui.find({ type: 'Text', text: SPIKE })).toBeDefined()
    await ui.press({ key: 'copy-name' })
    expect(w.copied).toEqual(['app'])

    await ui.press({ key: 'c:1234567' })
    expect(await ui.find({ type: 'Text', text: /M {2}a\.ts/ })).toBeDefined()
    await ui.press({ key: 'c:1234567' })
    expect(await ui.find({ type: 'Text', text: /M {2}a\.ts/ })).toBeUndefined()
    await ui.press({ key: 'c:89abcde' })
    expect(await ui.find({ type: 'Text', text: /no files changed against the first parent/ })).toBeDefined()

    expect((await ui.find({ key: 'close' }))?.props.role).toBe('dismiss')
    await ui.press({ key: 'close' })
    expect(w.isOpen).toBe(false)
    await ui.unmount()
  })

  test('"… n more" opens the whole uncommitted list, and closes it again; past 200 the rest is counted', async ($, on) => {
    const w = newWorld()
    const changed = (n: number) => Array.from({ length: n }, (_, i) => `?? gen/f${String(i).padStart(3, '0')}.ts\0`).join('')
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = changed(20)
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const fileKeys = async () => (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('f:'))

    expect(await ui.find({ type: 'Text', text: 'Uncommitted (20)' })).toBeDefined()
    expect(await fileKeys()).toHaveLength(12)
    expect(await ui.find({ type: 'Text', text: /^ *… 8 more: show all$/ })).toBeDefined()
    await ui.press({ key: 'changes:more' })
    expect(await fileKeys()).toHaveLength(20)
    expect((await fileKeys()).at(-1)).toBe('f:??:gen/f019.ts')
    // the opened list's files open like the first twelve
    await ui.press({ key: 'f:??:gen/f019.ts' })
    expect(await ui.find({ type: 'Text', text: 'gen/f019.ts' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'not read: the file is gone' })).toBeDefined()
    await ui.press({ key: 'back' })
    expect(await fileKeys()).toHaveLength(20)
    await ui.press({ key: 'changes:less' })
    expect(await fileKeys()).toHaveLength(12)

    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = changed(205)
    await ui.press({ key: 'refresh' })
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'Uncommitted (205)' })).toBeDefined()
    // the button counts what opening reveals, the drawing's lack of room the rest of the 200
    // kept, and what git listed past 200 is counted apart: together git's 205
    const hidden = await countIn(ui, /^ *… (\d+) more: show all$/)
    const undrawn = await countIn(ui, /^ *… (\d+) more not drawn/)
    expect(hidden).toBeGreaterThan(88)
    expect(12 + hidden + undrawn).toBe(200)
    expect(await ui.find({ type: 'Text', text: /^ *… 5 more not listed here/ })).toBeDefined()
    await ui.press({ key: 'changes:more' })
    // opening draws exactly what the button said, and the counts still add up
    const opened = (await fileKeys()).length
    expect(opened).toBe(12 + hidden)
    expect(await ui.find({ type: 'Text', text: new RegExp(`^ *… ${200 - opened} more not drawn`) })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ *… 5 more not listed here/ })).toBeDefined()

    // long paths: the opened list stops where the drawing would run out of room, and says so
    const long = (n: number) => Array.from({ length: n }, (_, i) => `?? ${'d/'.repeat(100)}f${i}.ts\0`).join('')
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = long(150)
    await ui.press({ key: 'refresh' })
    await settle(clock)
    const drawn = (await fileKeys()).length
    expect(drawn).toBeLessThan(150)
    expect(await ui.find({ type: 'Text', text: new RegExp(`^ *… ${150 - drawn} more not drawn`) })).toBeDefined()
    expect(await ui.find({ key: 'refresh' })).toBeDefined()
    // paths so long that the opened list draws fewer than 12: no "first 12 only", which would change nothing
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = Array.from({ length: 20 }, (_, i) => `?? ${'d/'.repeat(1200)}f${i}.ts\0`).join('')
    await ui.press({ key: 'refresh' })
    await settle(clock)
    expect((await fileKeys()).length).toBeLessThan(12)
    expect(await ui.find({ key: 'changes:less' })).toBeUndefined()
    await ui.unmount()
  })

  test("a commit's \"… n more\" opens all its files, per commit; past 200 the rest is counted", async ($, on) => {
    const w = newWorld()
    const touched = (n: number) => Array.from({ length: n }, (_, i) => `M\tsrc/m${String(i).padStart(3, '0')}.ts`)
    w.commitFiles = touched(18)
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const fileKeys = async () => (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('cf:'))

    await ui.press({ key: 'c:1234567' })
    expect(await fileKeys()).toHaveLength(15)
    expect(await ui.find({ type: 'Text', text: /^ *… 3 more: show all$/ })).toBeDefined()
    await ui.press({ key: 'cfiles:1234567:more' })
    expect((await fileKeys()).at(-1)).toBe('cf:1234567:src/m017.ts')
    await ui.press({ key: 'cfiles:1234567:less' })
    expect(await fileKeys()).toHaveLength(15)
    // closing and reopening the commit starts short again
    await ui.press({ key: 'cfiles:1234567:more' })
    await ui.press({ key: 'c:1234567' })
    await ui.press({ key: 'c:1234567' })
    expect(await fileKeys()).toHaveLength(15)
    // so does switching to another commit and back
    await ui.press({ key: 'cfiles:1234567:more' })
    await ui.press({ key: 'c:89abcde' })
    await ui.press({ key: 'c:1234567' })
    expect(await fileKeys()).toHaveLength(15)

    w.commitFiles = touched(203)
    await ui.press({ key: 'c:1234567' })
    await ui.press({ key: 'c:1234567' })
    const hidden = await countIn(ui, /^ *… (\d+) more: show all$/)
    const undrawn = await countIn(ui, /^ *… (\d+) more not drawn/)
    expect(hidden).toBeGreaterThan(40)
    expect(15 + hidden + undrawn).toBe(200)
    await ui.press({ key: 'cfiles:1234567:more' })
    const opened = (await fileKeys()).length
    expect(opened).toBe(15 + hidden)
    expect(await ui.find({ type: 'Text', text: new RegExp(`^ *… ${200 - opened} more not drawn`) })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ *… 3 more not listed here/ })).toBeDefined()
    await ui.unmount()
  })

  test('a changed file opens as its diff, File shows its text, Back returns to the list', async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key: 'f:M:a.ts' })
      const diff = await ui.find({ type: 'Code' })
      expect(diff?.props.format).toBe('diff')
      // git's file header is gone: the Code element reads hunks
      expect(diff?.props.source).toBe('@@ -1,2 +1,2 @@\n keep\n-old line\n+new line')
      expect(await ui.find({ type: 'Text', text: 'modified · working tree · against HEAD' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'Uncommitted (3)' })).toBeUndefined()

      await ui.press({ key: 'mode:file' })
      const text = await ui.find({ type: 'Code' })
      expect(text?.props).toEqual(expect.objectContaining({ format: 'source', startLine: 1, source: 'keep\nnew line', path: 'a.ts' }))

      await ui.press({ key: 'back' })
      expect(await ui.find({ type: 'Code' })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: 'Uncommitted (3)' })).toBeDefined()
      await ui.unmount()
    }
  })

  test('an untracked file opens as its text; a binary file is a note; a symlink is named, never read, in either mode', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' M a.ts\0?? b.ts\0?? newdir/c.ts\0?? new.ts\0?? vanished.ts\0?? err.ts\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    await ui.press({ key: 'f:??:new.ts' })
    expect((await ui.find({ type: 'Code' }))?.props).toEqual(expect.objectContaining({ format: 'source', source: 'hello' }))
    // its diff is the new file as one added hunk (git diff --no-index exits 1 for a difference)
    await ui.press({ key: 'mode:diff' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -0,0 +1 @@\n+hello')
    await ui.press({ key: 'back' })

    await ui.press({ key: 'f:??:newdir/c.ts' })
    expect(await ui.find({ type: 'Text', text: 'binary file: not shown' })).toBeDefined()
    await ui.press({ key: 'back' })

    await ui.press({ key: 'f:??:b.ts' })
    expect(await ui.find({ type: 'Text', text: 'symlink → /home/u/.ssh/id_ed25519' })).toBeDefined()
    await ui.press({ key: 'mode:diff' })
    expect(await ui.find({ type: 'Text', text: 'symlink → /home/u/.ssh/id_ed25519' })).toBeDefined()
    // neither the link nor its target is read or diffed, in any spelling
    expect(w.reads.some(path => path.endsWith('/b.ts') || path.includes('.ssh'))).toBe(false)
    expect(w.runs.some(r => r.args.includes('--no-index') && (r.args.endsWith('/b.ts') || r.args.includes('.ssh')))).toBe(false)
    await ui.press({ key: 'back' })

    // git failing (exit 1 with no patch, as a timeout reads too) is an error, never "no changes"
    await ui.press({ key: 'f:??:err.ts' })
    await ui.press({ key: 'mode:diff' })
    expect(await ui.find({ type: 'Text', text: "no diff: error: Could not access 'x'" })).toBeDefined()
    await ui.press({ key: 'back' })
    // a file gone since the list was read is an error too
    await ui.press({ key: 'f:??:vanished.ts' })
    expect(await ui.find({ type: 'Text', text: 'not read: the file is gone' })).toBeDefined()
    await ui.press({ key: 'mode:diff' })
    expect(await ui.find({ type: 'Text', text: 'not read: the file is gone' })).toBeDefined()
    await ui.unmount()
  })

  test('control characters never reach a Text or Code: C1 bytes in names and text are replaced', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' M nel.ts\0?? a\u0085b.txt\0?? esc\u001b[1m.txt\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: '  ?? a\ufffdb.txt' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '  ?? esc\ufffd[1m.txt' })).toBeDefined()
    await ui.press({ key: 'f:M:nel.ts' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -1 +1 @@\n-a\n+a\ufffdb')
    await ui.press({ key: 'mode:file' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('a\ufffdb')
    await ui.unmount()
  })

  test('a staged deletion and an untracked file at one path get their own rows; a file deleted after staging reads from the index', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'D  new.ts\0?? new.ts\0AD gone2.ts\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ key: 'f:D:new.ts' })).toBeDefined()
    expect(await ui.find({ key: 'f:??:new.ts' })).toBeDefined()
    await ui.press({ key: 'f:AD:gone2.ts' })
    await ui.press({ key: 'mode:file' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('from the index')
    await ui.unmount()
  })

  test('before the first commit a staged file diffs against the empty tree, and says so; a HEAD that will not diff is a note, never an empty-tree diff', async ($, on) => {
    const w = newWorld()
    w.isUnborn = true
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'A  staged.ts\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:A:staged.ts' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -0,0 +1 @@\n+first')
    expect(await ui.find({ type: 'Text', text: 'added · working tree · against nothing yet (no commit)' })).toBeDefined()
    await ui.press({ key: 'back' })
    // a HEAD probe that fails for another reason never falls back to the empty tree
    w.isUnborn = false
    w.headFails = true
    await ui.press({ key: 'f:A:staged.ts' })
    expect(await ui.find({ type: 'Text', text: 'no diff: fatal: bad object HEAD' })).toBeDefined()
    expect(w.runs.filter(r => r.args.startsWith(`diff ${EMPTY_TREE_ID}`))).toHaveLength(1)
    await ui.unmount()
  })

  test('a HEAD or parent probe that fails with a reason is a note, never an empty-tree or root diff', async ($, on) => {
    const w = newWorld()
    w.probeFail = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Text', text: 'no diff: fatal: unable to read index' })).toBeDefined()
    expect(w.runs.filter(r => r.args.startsWith(`diff ${EMPTY_TREE_ID}`))).toHaveLength(0)
    await ui.press({ key: 'back' })
    await ui.press({ key: 'c:1234567' })
    await ui.press({ key: 'cf:1234567:a.ts' })
    expect(await ui.find({ type: 'Text', text: 'no diff: fatal: unable to read index' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /all new/ })).toBeUndefined()
    await ui.unmount()
  })

  test('a diff git cut short drops its last hunk, which may end inside a line, and says more was left out', async ($, on) => {
    const w = newWorld()
    w.diffCut = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -1,2 +1,2 @@\n keep\n-old line\n+new line')
    expect(await ui.find({ type: 'Text', text: /first 1 of 1\+ changes shown/ })).toBeDefined()
    await ui.unmount()
  })

  test('a file staged or unstaged while open keeps its row: untracked becomes added, and back', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? new.ts\0'
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:new.ts' })
    const next = async (status: string) => {
      w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = status
      await $.turn.complete(TURN)
      await settle(clock)
    }
    await next('A  new.ts\0')
    expect(await ui.find({ type: 'Text', text: 'added · working tree' })).toBeDefined()
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('hello')
    await next('?? new.ts\0')
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    // gone from the list, then back: still the same file
    await next('')
    expect(await ui.find({ type: 'Text', text: 'no longer changed · working tree' })).toBeDefined()
    await next('?? new.ts\0')
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    await ui.unmount()
  })

  test("a snapshot that lands during a file's first read is followed once that read is done", async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? new.ts\0'
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    let release = () => {}
    w.readHold = new Promise<void>(resolve => {
      release = resolve
    })
    const pressed = ui.press({ key: 'f:??:new.ts' })
    await settle(clock)
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'A  new.ts\0'
    await $.turn.complete(TURN)
    await settle(clock)
    release()
    w.readHold = null
    await pressed
    await clock.advance(300)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'added · working tree' })).toBeDefined()
    await ui.unmount()
  })

  test('a failed status read takes an open file back to the list, a first read under way included', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' M a.ts\0?? new.ts\0'
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    w.failStatus.add(FEAT).add(FEAT_LISTED)
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ key: 'refresh' })).toBeDefined()
    w.failStatus.clear()
    await ui.press({ key: 'refresh' })
    await settle(clock)
    let release = () => {}
    w.readHold = new Promise<void>(resolve => {
      release = resolve
    })
    const pressed = ui.press({ key: 'f:??:new.ts' })
    await settle(clock)
    w.failStatus.add(FEAT).add(FEAT_LISTED)
    await $.turn.complete(TURN)
    await settle(clock)
    release()
    w.readHold = null
    await pressed
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ key: 'refresh' })).toBeDefined()
    await ui.unmount()
  })

  test('a file that lands outside the worktree is refused; a NUL within 8,000 characters is binary, past them it is text', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? escape.ts\0?? late.bin\0?? late.txt\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:escape.ts' })
    expect(await ui.find({ type: 'Text', text: 'not read: the path leads outside the worktree' })).toBeDefined()
    expect(w.reads.some(path => path.endsWith('escape.ts'))).toBe(false)
    await ui.press({ key: 'back' })
    await ui.press({ key: 'f:??:late.bin' })
    expect(await ui.find({ type: 'Text', text: 'binary file: not shown' })).toBeDefined()
    await ui.press({ key: 'back' })
    await ui.press({ key: 'f:??:late.txt' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    await ui.unmount()
  })

  test("a commit whose parent git cannot see is all new, and says it may be a shallow clone's oldest", async ($, on) => {
    const w = newWorld()
    w.rootCommit = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'c:1234567' })
    await ui.press({ key: 'cf:1234567:a.ts' })
    expect(await ui.find({ type: 'Text', text: /no parent here \(a first commit, or a shallow clone's oldest\): all new$/ })).toBeDefined()
    await ui.unmount()
  })

  test('a preview runs git in the worktree only: never in a repository above its folder', async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    const previews = w.runs.filter(r => r.args.startsWith('diff HEAD') || r.args.startsWith('rev-parse --verify'))
    expect(previews.length).toBeGreaterThan(1)
    // the real parent: git compares the ceiling with where it really is, and this worktree is listed through a link
    expect(previews.every(r => r.ceiling === '/repo/app/.claude/worktrees')).toBe(true)
    expect(w.runs.find(r => r.args.startsWith('status'))?.ceiling).toBeUndefined()
    // so does a commit's file list
    await ui.press({ key: 'back' })
    await ui.press({ key: 'c:1234567' })
    expect(w.runs.find(r => r.args.includes('--name-status'))?.ceiling).toBe('/repo/app/.claude/worktrees')
    await ui.unmount()
  })

  test("/worktrees brings the pane to the front when another pane's tab hides it, and asks for nothing when it is shown", async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    expect(w.focusOpens).toBe(0)
    w.isBehind = true
    await openPane($)
    expect(w.focusOpens).toBe(1)
    expect(w.isBehind).toBe(false)
    await openPane($)
    expect(w.focusOpens).toBe(1)
  })

  test('/worktrees close says when the pane closed, and when a hook kept it open', async ($, on) => {
    const w = newWorld()
    world(on, w)
    const close = () =>
      $.command.run({ command: 'worktrees', args: 'close', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } })
    await openPane($)
    expect(JSON.stringify(await close())).toContain('Worktrees pane closed.')
    await openPane($)
    w.keepOpen = true
    expect(JSON.stringify(await close())).toContain('the pane stayed open (a hook kept it)')
  })

  test('a name git lists with bytes that are not UTF-8 is not opened, and two that decode alike keep their own rows', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' M x\ufffd.ts\0 M x\ufffd.ts\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ key: 'f:M:x\ufffd.ts' })).toBeDefined()
    expect(await ui.find({ key: 'f:M:x\ufffd.ts\u00002' })).toBeDefined()
    await ui.press({ key: 'f:M:x\ufffd.ts\u00002' })
    expect(await ui.find({ type: 'Text', text: 'not opened: git lists this name with bytes that are not UTF-8' })).toBeDefined()
    expect(w.runs.some(r => r.args.includes('x\ufffd.ts') && r.args.startsWith('diff'))).toBe(false)
    // a rename whose old name is one of them is not opened either
    await ui.press({ key: 'back' })
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'R  new.ts\0x\ufffd.ts\0'
    await ui.press({ key: 'refresh' })
    await ui.press({ key: 'f:R:new.ts' })
    expect(await ui.find({ type: 'Text', text: 'not opened: git lists this name with bytes that are not UTF-8' })).toBeDefined()
    await ui.unmount()
  })

  test("a changed line holding a lone CR before \"Binary files\" is text; a cut in another file's section leaves this file's hunks whole", async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' M cr.ts\0D  docs\0'
    w.docsCut = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:cr.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /binary/ })).toBeUndefined()
    await ui.press({ key: 'back' })
    await ui.press({ key: 'f:D:docs' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -1 +0,0 @@\n-doc v1')
    expect(await ui.find({ type: 'Text', text: /changes shown/ })).toBeUndefined()
    await ui.unmount()
  })

  test('a pane no longer listed takes the open file with it at the next tick; a failed look at the panes does not, nor keeps it past a session start', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await startSession($)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    w.panesFail = true
    await clock.advance(61_000)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    w.panesFail = false
    w.isOpen = false
    await clock.advance(61_000)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    w.isOpen = true
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    await startSession($)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    await ui.unmount()
  })

  test('a whole file with bytes that are not UTF-8 is read whole; a file that changed while read is partial', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? latin1.txt\0?? grows.log\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:latin1.txt' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('caf\ufffd au lait\nna\ufffdve')
    expect(await ui.find({ type: 'Text', text: /larger file|shown/ })).toBeUndefined()
    await ui.press({ key: 'back' })
    await ui.press({ key: 'f:??:grows.log' })
    expect(await ui.find({ type: 'Text', text: /of a larger file\)$/ })).toBeDefined()
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('one\ntwo')
    await ui.unmount()
  })

  test("a diff cut before the file's own section is too long to read, not unchanged; a cut on a line's end or in the next header keeps the last hunk", async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'R  z\0a\0 M a.ts\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:R:z' })
    expect(await ui.find({ type: 'Text', text: 'the diff is too long to read here' })).toBeDefined()
    await ui.press({ key: 'back' })
    for (const cut of ['newline', 'header'] as const) {
      w.diffCut = cut
      await ui.press({ key: 'f:M:a.ts' })
      expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -1,2 +1,2 @@\n keep\n-old line\n+new line')
      await ui.press({ key: 'back' })
    }
    await ui.unmount()
  })

  test('past the 200 kept, or beside a status warning, an open file keeps its status rather than take another entry at its path', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? new.ts\0'
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:new.ts' })
    // the staged deletion is listed; the untracked entry sorts past the 200 kept
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = `D  new.ts\0${Array.from({ length: 205 }, (_, i) => `?? a/f${String(i).padStart(3, '0')}.ts\0`).join('')}?? new.ts\0`
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    // git skipped a folder: a file it does not list may be under it
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ''
    w.statusWarn = "warning: could not open directory 'locked/': Permission denied"
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    await ui.unmount()
  })

  test("a commit's file too long for the list is skipped, not the end of it", async ($, on) => {
    const w = newWorld()
    w.commitFiles = [`M\t${'d/'.repeat(4000)}huge.ts`, ...Array.from({ length: 5 }, (_, i) => `M\tsrc/s${i}.ts`)]
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'c:1234567' })
    const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('cf:'))
    expect(keys).toEqual(Array.from({ length: 5 }, (_, i) => `cf:1234567:src/s${i}.ts`))
    expect(await ui.find({ type: 'Text', text: /^ *… 1 more not drawn/ })).toBeDefined()
    await ui.unmount()
  })

  test("an untracked file's diff that git ended before its change is a note, not an empty new file", async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? new.ts\0'
    w.diffStops = true
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:new.ts' })
    await ui.press({ key: 'mode:diff' })
    expect(await ui.find({ type: 'Text', text: 'no diff: git stopped before printing the change' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'a new empty file' })).toBeUndefined()
    await ui.unmount()
  })

  test("another repository at the worktree's path takes an open file back to the list", async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    // the same worktree path and rows, the same file listed, but another repository's git dir
    w.otherCommon = true
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ key: 'refresh' })).toBeDefined()
    // closed, not just hidden: the first repository back does not bring it back
    w.otherCommon = false
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    await ui.unmount()
  })

  test('a file named like an index stage reads from the index by its own name; a deleted file now a folder shows only its own hunk', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ' D 2:notes\0D  docs\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:D:2:notes' })
    await ui.press({ key: 'mode:file' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('the file named 2:notes')
    await ui.press({ key: 'back' })
    await ui.press({ key: 'f:D:docs' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('@@ -1 +0,0 @@\n-doc v1')
    await ui.unmount()
  })

  test('names that differ only in control characters keep their own rows and keys', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = '?? a\u0001b\0?? a\u0002b\0'
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ key: 'f:??:a\u0001b' })).toBeDefined()
    expect(await ui.find({ key: 'f:??:a\u0002b' })).toBeDefined()
    await ui.press({ key: 'f:??:a\u0002b' })
    expect(await ui.find({ type: 'Text', text: 'a\ufffdb' })).toBeDefined()
    await ui.unmount()
  })

  test('Close from a file view takes its text out of the state; a refresh follows the new status', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Text', text: 'modified · working tree · against HEAD' })).toBeDefined()
    // the file is staged and deleted while open: the next snapshot's status decides what is read
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'AD a.ts\0'
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'deleted · working tree · against HEAD' })).toBeDefined()
    await ui.press({ key: 'close' })
    expect(w.isOpen).toBe(false)
    await ui.unmount()
    // drawn again without /worktrees (which clears it anyway): nothing of the file is left
    const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await again.find({ type: 'Code' })).toBeUndefined()
    await again.unmount()
  })

  test('a refresh keeps an open untracked file untracked beside a staged deletion of its path, and keeps its status past the 200 kept', async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = 'D  new.ts\0?? new.ts\0'
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:??:new.ts' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('hello')
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('hello')
    // 205 new entries sort before it: past the 200 kept it is not listed, and stays what it was
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = `${Array.from({ length: 205 }, (_, i) => `?? a/f${String(i).padStart(3, '0')}.ts\0`).join('')}?? new.ts\0`
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Text', text: 'untracked · working tree' })).toBeDefined()
    await ui.unmount()
  })

  test("a worktree's status warning is a note, and an empty list beside one is not called clean", async ($, on) => {
    const w = newWorld()
    w.statusOut[FEAT] = w.statusOut[FEAT_LISTED] = ''
    w.statusWarn = "warning: could not open directory 'locked/': Permission denied"
    w.headsFail = true
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: 'none listed: git warned (see the note below)' })).toBeDefined()
    // the read's own note and every readable worktree's warning: five, all drawn
    expect(await ui.find({ type: 'Text', text: /^commit times not read: fatal: bad object/ })).toBeDefined()
    expect(await ui.findAll({ type: 'Text', text: /: warning: could not open directory/ })).toHaveLength(4)
    expect(await ui.find({ type: 'Text', text: /more notes$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /could not open directory 'locked\/'/ })).toBeDefined()
    // the session's own warning comes first: its list points at it
    const notes = await ui.findAll({ type: 'Text', text: /: warning: could not open directory|^commit times not read/ })
    expect(notes[0]?.text).toMatch(/^feat-x: warning/)
    // a light read reads the session's own worktree again (no warning now) and keeps the other
    // rows as they were, warnings included
    w.statusWarn = ''
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.findAll({ type: 'Text', text: /: warning: could not open directory/ })).toHaveLength(3)
    expect(await ui.find({ type: 'Text', text: /^feat-x: warning/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'clean' })).toBeDefined()
    await ui.unmount()
  })

  test('Back pressed after a snapshot is published, before its queued refresh runs: the list stays', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    let release: () => void = () => undefined
    w.statusHold = new Promise<void>(resolve => (release = resolve))
    await $.turn.complete(TURN)
    await clock.advance(0)
    // the read finishes and publishes; its refresh is queued on the clock, not yet run
    release()
    w.statusHold = null
    for (let i = 0; i < 200; i++) await Promise.resolve()
    await ui.press({ key: 'back' })
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Uncommitted (3)' })).toBeDefined()
    await ui.unmount()
  })

  test('an open file gives way to the list on /worktrees, and when the session leaves the repository', async ($, on) => {
    const w = newWorld()
    const clock = world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    await openPane($)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Uncommitted (3)' })).toBeDefined()

    // the session moves to another repository (one where this worktree is not listed)
    await ui.press({ key: 'f:M:a.ts' })
    w.isBare = true
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    // so does a move to another worktree of the same repository
    w.isBare = false
    await $.turn.complete(TURN)
    await settle(clock)
    await ui.press({ key: 'f:M:a.ts' })
    expect(await ui.find({ type: 'Code' })).toBeDefined()
    w.cwd = MAIN
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    w.cwd = FEAT
    // and a read that fails puts the list back too
    await $.turn.complete(TURN)
    await settle(clock)
    await ui.press({ key: 'f:M:a.ts' })
    w.isRepo = false
    await $.turn.complete(TURN)
    await settle(clock)
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /not a git repository/ })).toBeDefined()
    await ui.unmount()
  })

  test("a commit's file opens as its change in that commit", async ($, on) => {
    const w = newWorld()
    world(on, w)
    await openPane($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'c:1234567' })
    await ui.press({ key: 'cf:1234567:a.ts' })
    expect((await ui.find({ type: 'Code' }))?.props.format).toBe('diff')
    expect(await ui.find({ type: 'Text', text: 'modified · commit 1234567 · against its first parent' })).toBeDefined()
    expect(w.runs.some(r => r.args.startsWith('show') && r.args.includes('--no-ext-diff') && r.args.endsWith('1234567 -- a.ts'))).toBe(true)
    await ui.press({ key: 'back-end' })
    expect(await ui.find({ key: 'cf:1234567:a.ts' })).toBeDefined()
    // a file the commit deleted shows as it was in the parent
    await ui.press({ key: 'cf:1234567:gone.ts' })
    await ui.press({ key: 'mode:file' })
    expect((await ui.find({ type: 'Code' }))?.props.source).toBe('was here')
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

    // narrow: no age columns, the ages on each row's second line, the sort buttons still there
    const narrow = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 34 } })
    expect(await narrow.find({ type: 'Text', text: /^used$/ })).toBeUndefined()
    expect(await narrow.find({ type: 'Text', text: /· used \S+ · commit \S+$/ })).toBeDefined()
    expect(await narrow.find({ key: 'sort:name' })).toBeDefined()
    await narrow.unmount()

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
