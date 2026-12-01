/** One commit, as the pane lists it. */
export type CommitRow = { sha: string; atMs: number; subject: string }

/** One worktree of the repository, as the pane lists it. */
export type WorktreeRow = {
  path: string
  /** folder name, with as many parent folders as it takes to tell two apart */
  name: string
  /** null when detached */
  branch: string | null
  head: string
  isMain: boolean
  isHere: boolean
  locked: boolean
  prunable: boolean
  /** a linked worktree whose folder or `.git` file is gone: git is not run there */
  isMissing: boolean
  /** changed paths from `git status --porcelain --untracked-files=all`; null when not read */
  dirty: number | null
  /** HEAD's committer time */
  commitMs: number | null
  /** latest of HEAD's commit, the worktree's git index and its newest Claude transcript */
  usedMs: number | null
  /** HEAD's subject */
  subject: string
}

/** The session's own worktree against the main worktree's branch. */
export type HereInfo = {
  path: string
  /** the main worktree's branch; null in the main worktree itself, or when it is detached or bare */
  base: string | null
  ahead: number | null
  behind: number | null
  /** base..HEAD, newest first, at most 20; null when the read failed */
  commits: CommitRow[] | null
  /** `git status --porcelain` lines, at most 12; null when the read failed */
  changes: string[] | null
  changeCount: number | null
}

export type Snapshot = {
  root: string
  /** the session is in the bare repository itself */
  isBare: boolean
  worktrees: WorktreeRow[]
  here: HereInfo | null
  /** when this read started */
  readAtMs: number
  /** when the last read of every worktree started (a light read keeps the others' rows) */
  fullAtMs: number
  error: string | null
  /** reads that failed without failing the snapshot */
  notes: string[]
}

export type SortKey = 'used' | 'commit' | 'name'

export type CommitDetail = { sha: string; lines: string[] }

declare module 'claude-code' {
  interface PluginState {
    'worktree-pane': {
      snapshot: Shaped<Snapshot | null>
      sort: SortKey
      /** path of the worktree whose detail is shown */
      selected: string | null
      commitDetail: Shaped<CommitDetail | null>
      isReading: boolean
      /** openOnStart already acted in this session (a reload must not reopen a closed pane) */
      isStartHandled: boolean
    }
  }
}
