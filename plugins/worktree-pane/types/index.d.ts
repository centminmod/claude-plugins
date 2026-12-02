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
  /** changed paths from `git status --porcelain -z --untracked-files=all --ignore-submodules=none`; null when not read */
  dirty: number | null
  /** what `git status` warned about (a folder it could not open) while still exiting 0; null when nothing */
  warning: string | null
  /** HEAD's committer time */
  commitMs: number | null
  /** latest of HEAD's commit, the worktree's git index and its newest Claude transcript */
  usedMs: number | null
  /** HEAD's subject */
  subject: string
}

/** A changed file: git's status code (two letters for a working-tree file, one for a commit's), its path, a rename's or copy's source. */
export type ChangedFile = { code: string; path: string; oldPath: string | null }

/** The session's own worktree against the main worktree's branch. */
export type HereInfo = {
  path: string
  /** the main worktree's branch; null in the main worktree itself, or when it is detached or bare */
  base: string | null
  ahead: number | null
  behind: number | null
  /** base..HEAD, newest first, at most 20; null when the read failed */
  commits: CommitRow[] | null
  /** `git status --porcelain -z` entries, at most 200 kept (the pane draws 12 until asked, then as many as its drawing budget holds); null when the read failed */
  changes: ChangedFile[] | null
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
  /** the repository's common git dir, which tells one repository from another at the same path; '' when not read */
  repo: string
  error: string | null
  /** reads that failed without failing the snapshot */
  notes: string[]
}

export type SortKey = 'used' | 'commit' | 'name'

export type CommitDetail = {
  sha: string
  /** `--name-status -z` entries, at most 200 kept (the pane draws 15 until asked, then as many as its drawing budget holds); null when not read */
  files: ChangedFile[] | null
  /** why there are no files to show: not read, or none changed */
  note: string | null
  /** files git listed, which can be more than `files` */
  fileCount: number
  /** the list is opened (drawn past its first 15, as far as the drawing budget holds) */
  isAll: boolean
}

/** One file opened from the pane: a working-tree change, or one file of a commit. */
export type FileView = {
  /** the worktree the path is relative to */
  root: string
  path: string
  /** a rename's or copy's source */
  oldPath: string | null
  /** git's status code: two letters for a working-tree file (`??`, ` M`), one for a commit's */
  code: string
  /** the commit, or null for the working tree */
  sha: string | null
  mode: 'diff' | 'file'
  /** what is drawn, already cut to fit; null while reading or when only a note shows */
  source: string | null
  format: 'diff' | 'source'
  /** why nothing is drawn, or what was left out */
  note: string | null
  /** what a diff was taken against, as the header says it ("against HEAD", "all new", …); null for text */
  against: string | null
  /** the snapshot's `repo` when the view was opened: another repository at the same path closes it */
  repo: string
  /** which load of the mod opened the view: one an earlier load left behind is not followed */
  owner: string
  isReading: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'worktree-pane': {
      snapshot: Shaped<Snapshot | null>
      sort: SortKey
      /** path of the worktree whose detail is shown */
      selected: string | null
      commitDetail: Shaped<CommitDetail | null>
      /** the file opened in place of the list; null shows the list */
      fileView: Shaped<FileView | null>
      /** the worktree whose uncommitted list is opened in full (not its first 12 lines); null for none */
      allChangesFor: string | null
      isReading: boolean
      /** openOnStart already acted in this session (a reload must not reopen a closed pane) */
      isStartHandled: boolean
    }
  }
}
