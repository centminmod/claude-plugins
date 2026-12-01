# worktree-pane

**A Claude Code mod that lists every git worktree of the session's repository
in a pane, with how long ago each was last used and last committed to.**

Claude Code sessions in worktrees end up in folders with generated names
(`adoring-thompson-737877`), and Git GUIs list them in a narrow dropdown. This
pane shows them all beside the conversation, with full names, branches and
ages, sortable, plus where the session's own worktree stands.

- `/worktrees` (or `/worktrees refresh`) opens the pane and reads every worktree.
- `/worktrees close` (or `stop`) closes it, as does its Close button (drawn as
  the surface's own close control where it has one).

## What it shows

- **This session's worktree**: its name and branch, and against the main
  worktree's branch: ahead/behind, the commits since (click one to list the
  files it touched, against the first parent for a merge), and its uncommitted
  files. A read that failed says `not read`, never `clean` or `none`.
- **Every worktree**: full name (with as many parent folders as it takes to
  tell two apart), branch, uncommitted count (`~3`, or `~?` when it could not
  be read), `locked` / `prunable` / `missing` flags, and two ages:
  - **used**: the latest of HEAD's commit, the worktree's git index file, and
    the newest Claude Code transcript for that folder
    (`~/.claude/projects/<folder>/*.jsonl`, or under `$CLAUDE_CONFIG_DIR`). A
    symlinked transcript counts by its target. A worktree whose checkout was
    removed still gets its index time, from git's admin folder for it.
  - **commit**: HEAD's committer time.
- **Sort** by used, commit or name; the main worktree stays first. The choice
  is kept across sessions.
- Click a worktree for its full path, HEAD subject and exact times, with
  **Copy name** (paste into GitHub Desktop's worktree filter) and **Copy path**.
- A session started in a bare repository lists its linked worktrees.
- A repository made with `git init --separate-git-dir`: git lists its git dir
  in place of the main checkout and records the checkout nowhere. A session in
  that checkout shows it; from a linked worktree the row reads
  `<git dir> (git dir; checkout unknown)` and git is not run there.
- The session's own row is found by path or real path; when neither matches
  exactly (a case-insensitive volume reached with other capitals), by the one
  row that matches ignoring case.
- Below 50 columns, each row's ages move to its second line.
- Minimized to a widget in the desktop app, it shows a two-line glance.

## When it reads

Whether the pane is up is the engine's own record (`$.ui.panes()`), so a pane
closed any way stops reading. It reads only while the pane is placed, the one
shown, and still drawing: the desktop app's own close mark raises no event a
mod can hear, so a pane that has stopped drawing is left alone.

- **Every worktree** on open, on Refresh, and every 5 minutes while it is open.
- **Only the session's own worktree** (plus any worktree whose HEAD moved)
  after each of Claude's turns, after `/cd` or another directory change, on the
  other minute ticks, and on every tick while it is a widget.

One read runs at a time. A read asked for meanwhile runs once the current one
ends, and a command or button never waits on a read it did not start.

## What it runs

Only `git`, by argv with no shell, through `env -u` so an inherited `GIT_DIR`,
`GIT_WORK_TREE`, `GIT_INDEX_FILE` or similar variable cannot point it at
another repository, and with:

- `-c core.fsmonitor=false`: no fsmonitor daemon is started per worktree.
- `GIT_OPTIONAL_LOCKS=0`: its own `git status` never rewrites an index, which
  would count as "used".
- `GIT_NO_LAZY_FETCH=1`: a partial clone never fetches. A commit whose files
  are not local shows "could not list files".
- `GIT_TERMINAL_PROMPT=0`: git never asks for anything.

The calls:

- `rev-parse` for the repository and the work tree.
- `worktree list --porcelain -z`.
- One `log --no-walk` for every HEAD.
- `status --porcelain --untracked-files=all` in each worktree, four at a time.
  It is skipped where the checkout or its `.git` file is gone, since git would
  read the enclosing repository there.
- For the session's worktree: `rev-list --left-right --count` and
  `log base..HEAD`.
- On a click: `show --diff-merges=first-parent --name-status`.
- `log` and `show` run with `--no-show-signature`.

It also:
- reads each linked worktree's `.git` file (or, when that is gone, git's admin
  folder for it);
- stats the worktree's git index;
- lists its Claude Code transcript folder, and reads the first 16 KB of a
  transcript that would set its "used" age. It writes nothing to any repository and
makes no network calls.

## Options

`openOnStart` (default `false`): open the pane when a session starts inside a
linked worktree (not the main checkout). It acts once per session, after the
session has started (the first prompt never waits for it), and only where a
surface can draw a pane. Set it in `/config`, or under `pluginConfigs` in
`~/.claude/settings.json`.

## Limits

- "used" can only see git and Claude Code activity. Editing files with another
  tool and never running git there leaves it at the latest of its three signals.
- Claude Code names transcript folders by replacing every character outside
  `[a-zA-Z0-9]` with `-`, so two paths that differ only there (`foo-bar`,
  `foo_bar`) share one folder. The pane opens a transcript only when it is
  newer than the git signals, at most three per worktree, and skips one whose
  first recorded `cwd` names another folder. One that records no `cwd` in its
  first 16 KB is taken as the worktree's.
- Not built for Windows paths.

## Tests

```sh
claude plugin test <this folder>
```

Requires Claude Code v2.1.287+.
