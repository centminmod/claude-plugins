# worktree-pane

**A Claude Code mod that lists every git worktree of the session's repository
in a pane, with how long ago each was last used and last committed to.**

Claude Code sessions in worktrees end up in folders with generated names
(`adoring-thompson-737877`), and Git GUIs list them in a narrow dropdown. This
pane shows them all beside the conversation, with full names, branches and
ages, sortable, plus where the session's own worktree stands.

- `/worktrees` (or `/worktrees refresh`) opens the pane and reads every worktree.
  When the pane is already open behind another pane's tab, it asks for it to be
  brought to the front. The app does that only when the message box is empty,
  and the pane then has the keyboard: Escape gives it back.
- `/worktrees close` (or `stop`) closes it, as does its Close button (drawn as
  the surface's own close control where it has one).

## Install

This mod needs Claude Code v2.1.330 or later (it reads files in parts, which
needs v2.1.326, and was built against v2.1.330). The desktop app ships its own
copy of Claude Code, so keep the app updated too.

```
/plugin marketplace add centminmod/claude-plugins
/plugin install worktree-pane@centminmod
```

Then start a new session and run `/worktrees`. It draws in the terminal and in
the desktop app's Code tab.

## Examples

- **Find the worktree you were working in yesterday.** Run `/worktrees`, sort
  by **used**, and read the full name and branch of the top rows. **Copy name**
  copies it, to paste into GitHub Desktop's worktree filter.
- **See what a Claude worktree session changed before you merge it.** From a
  session inside that worktree, run `/worktrees`: it lists the commits since
  the main worktree's branch and the uncommitted files. Click a commit for its
  files, and a file for its diff.
- **Read a file without leaving the conversation.** Click an uncommitted
  file, then **File** (`f`) for its text (up to the limits under What it
  shows). **Back** (`b`) returns to the list.
- **Spot stale or broken worktrees.** Sort by **commit** to find old ones; the
  `prunable`, `missing` and `locked` flags show which need `git worktree prune`
  or attention.

## What it shows

- **This session's worktree**: its name and branch, and against the main
  worktree's branch: ahead/behind, the commits since (click one to list the
  files it touched, against the first parent for a merge), and its uncommitted
  files. Both file lists show their first lines (15 for a commit, 12
  uncommitted), then **… n more: show all** opens the rest of up to 200 kept.
  A drawing holds about 100,000 characters, so an opened list draws as many
  rows as fit and counts the rest, as it counts what git listed past 200: a
  commit's list has half the lists' room (about 75 short paths), the
  uncommitted list what the commit list leaves (about 150 short paths when no
  commit's files are open), fewer with long paths.
  A read that failed says `not read`, never `clean` or `none`; a `git status`
  that skipped a folder it could not open says so in a note, and an empty
  list beside one reads `none listed: git warned`. At most five notes are
  drawn, with a count of the rest.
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
- **Click a file** (an uncommitted one, or one a commit touched) to open it in
  place of the list: its diff first (an untracked file opens as its text), with
  **Diff** (`d`) and **File** (`f`) to switch and **Back** (`b`) to return.
  - Diff: a working-tree file against HEAD (against nothing yet before the
    first commit), an untracked one as all added, a commit's file against that
    commit's first parent (all new for a first commit, or for the oldest commit
    of a shallow clone, which the pane's check cannot tell apart). The header
    says which.
    Only the file's own sections are drawn, even where its path is now a
    folder.
  - File: the text on disk, or from git where the file is not on disk: from
    the index for a file deleted from the working tree (` D`, `AD`), from HEAD
    for one deleted from the index (`D `), from the commit for a commit's file
    (a file the commit deleted as it was before).
  - Only whole hunks or lines are drawn, up to 60,000 drawn characters and
    3,000 lines, with a note saying what was left out; a first line longer
    than that (a minified file) shows its start, and a hunk cut short is left
    out. A file with a NUL in its first 8,000 characters is binary (git's
    rule, which looks at the first 8,000 bytes) and is a note.
  - A symlink on disk is never read through: the target can be anywhere on
    the machine. File names it and where it resolves to, as does an untracked
    one's Diff; a tracked one's Diff is git's own, which compares the target
    path stored, never the file it points to. A path that leads outside the
    worktree, or a folder, is a note too. A symlink in a commit, or one
    deleted from disk, shows the target path git stores, as `git show` would.
  - With each new snapshot a working-tree file is read again with its new
    status. The pane goes back to the list when the session moves to another
    worktree or repository, when its checkout is gone, when the read of the
    worktree fails (a working-tree file also when its status read fails), on
    `/worktrees`, on Close, when the pane is closed any other way the engine
    reports, when another repository takes the worktree's folder (its git dir
    differs), and when a session starts. A file staged or unstaged while open
    keeps its place, with its new status.
  - While a file is open, the text shown is held in the session's plugin
    state, which other mods can read; **Back**, Close and `/worktrees` clear
    it, as does the next minute's tick once the pane is gone. The desktop
    app's own close mark can leave the pane listed: the text then stays until
    one of those. An unload of the mod runs none of its hooks, so the text
    stays until a session starts again; a view an earlier load of the mod left
    (after a reload) is not drawn, and goes at the next read.
- Click a worktree for its full path, HEAD subject and exact times, with
  **Copy name** (copies it, to paste into GitHub Desktop's worktree filter)
  and **Copy path**.
- File names and subjects are drawn with every control and bidi character,
  and the invisible or blank ones that would let a name pass for another
  (zero-width, no-break and other odd spaces, fillers, variation selectors,
  tag characters), shown as `�`. The two joiners and the emoji presentation
  selectors stay: emoji and some scripts need them.
- With very many worktrees the pane draws as many rows as fit (always the
  session's own, the main one and a selected one) and counts the rest.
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

One snapshot read runs at a time. A read asked for meanwhile runs once the
current one ends: the command or button that asked gets its answer at once,
and the one that started the current read waits for the queued ones too.
Opening a file or a commit's file list runs its own git calls beside it.

## What it runs

Only `git`, by argv with no shell, through `env -u` so an inherited `GIT_DIR`,
`GIT_WORK_TREE`, `GIT_INDEX_FILE`, pathspec or diff-option variable cannot
point it at another repository or change what it reads, and with:

- `--literal-pathspecs`: a file name is a name, never a pattern (`[id]`, `:x`).
- `-c core.fsmonitor=false`: no fsmonitor daemon is started per worktree.
- `-c diff.autoRefreshIndex=false` and `GIT_OPTIONAL_LOCKS=0`: neither a diff
  nor a `git status` of its own rewrites an index, which would count as "used".
- `-c diff.suppressBlankEmpty=false`: hunks keep the form the pane draws.
- `-c core.quotePath=true`: a diff header spells a file name one known way, so
  the pane can find the file's own section whatever the user's config says.
- `GIT_NO_LAZY_FETCH=1`: a partial clone never fetches. A commit whose files
  are not local shows "could not list files".
- `GIT_TERMINAL_PROMPT=0`: git never asks for anything.
- For a preview or a commit's file list, `GIT_CEILING_DIRECTORIES` set to
  the worktree's parent folder (`/` for one at the top of the disk): a
  checkout whose `.git` file went missing since the list was read is an
  error, never the repository around it. A parent folder with `:` in its
  name cannot be set that way, and keeps whatever the environment says.

The calls:

- `rev-parse` for the repository and the work tree.
- `worktree list --porcelain -z`.
- One `log --no-walk` for every HEAD.
- `status --porcelain -z --untracked-files=all --ignore-submodules=none` in
  each worktree (every submodule change counts, whatever its config says),
  four at a time. It is skipped where the checkout or its `.git` file is gone,
  since git would read the enclosing repository there.
- For the session's worktree: `rev-list --left-right --count` and
  `log base..HEAD`.
- On a click: `show --diff-merges=first-parent --ignore-submodules=none -M
  -O/dev/null --name-status -z`.
- On opening a file: `rev-parse --verify --quiet HEAD` (and, before the first
  commit, `hash-object -t tree /dev/null`, which writes nothing; for a
  commit's file, `rev-parse --verify --quiet <sha>^`), then `diff HEAD`
  (`-M` for a rename, `-C --find-copies-harder` for a copy, else
  `--no-renames`), `diff --no-index /dev/null ./<file>` (untracked),
  `show <sha> -- <file>` or `cat-file blob <rev>:<file>` (`:0:<file>` for the
  index). Every diff runs with `--no-color --no-ext-diff --no-textconv
  --no-relative --submodule=short --ignore-submodules=none -O/dev/null
  --src-prefix=a/ --dst-prefix=b/ -U3 --inter-hunk-context=0`, so no
  configured external diff, textconv, submodule or order-file setting applies.
- `log` and `show` run with `--no-show-signature` and `-c log.showRoot=true`,
  and `log` with `--encoding=UTF-8` whatever `i18n.logOutputEncoding` says;
  commits are looked up by their full id.
- Trace variables (`GIT_TRACE`, `GIT_TRACE2` and kin) and other
  repository-local ones are unset too, so no inherited variable makes git
  write a trace file. Trace2 targets set in your own git config
  (`trace2.eventTarget` and kin) still apply, as for any git command.

A repository's own clean filters still run when git compares a working-tree
file with what it stores: Git LFS's, for one, may add an object under
`.git/lfs`. They are that repository's programs, run as for any `git diff`.
`GIT_NO_LAZY_FETCH` needs git 2.45 or later; an older git may still fetch a
missing object in a partial clone.

It also:
- reads each linked worktree's `.git` file (or, when that is gone, git's admin
  folder for it);
- stats the worktree's git index;
- lists its Claude Code transcript folder, and reads the first 16 KB of a
  transcript that would set its "used" age. From that it takes only the first
  recorded `cwd`, to tell apart two worktrees whose folder names map to the
  same transcript folder (see Limits). No conversation text is kept, logged or
  sent anywhere;
- reads an opened file's first 256,000 bytes, after a stat that refuses
  symlinks, folders and paths outside the worktree, from the path that stat
  landed on (the engine's check is of that moment, not a hold on the file),
  and stats it again to see whether it changed meanwhile. A file read from
  git (`cat-file`) comes whole, up to git's 4 MiB of output, before the
  drawing limits apply.

Its own calls write nothing to any repository (the clean filters above aside)
and make no network calls.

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
- A file name that is not valid UTF-8 is listed with `�` in place of its odd
  bytes, and is not opened (the pane says so): that spelling names no file,
  or another one. A name that holds `�` itself is not opened either.
- A git call ended by a signal reads as exit 1. A HEAD or parent check killed
  that way without a word would read as "no commit yet" or "a first commit".
  An untracked file's diff cut off that way says git stopped early.
- A repository re-created at the same path with the same git dir path (a
  fresh clone where the old one was) is taken as the same repository.
- Not built for Windows paths.

## Troubleshooting

- **`/worktrees` is not a command.** The mod did not load: check
  `claude --version` is 2.1.330 or later and that the plugin is enabled in the
  **Installed** tab of `/plugin`, then start a new session.
- **The pane shows git's "not a git repository" error.** The session's folder
  is outside any repository. `/cd` into one; the pane follows.
- **`not read` or `~?`.** That git call failed, timed out (10 seconds) or
  printed more than 4 MiB (an unignored dependency folder can, as every
  untracked file is listed). Press
  **Refresh** (`r`) to retry. Running `git status` in that worktree yourself
  shows git's error.
- **Ages stop changing.** The pane reads only while it is shown and drawing.
  Switch back to it, or press **Refresh**.
- **A file shows a note instead of its text.** Binary files, symlinks,
  folders, paths outside the worktree and changes too large to draw are notes
  by design (see What it shows).
- **A list ends with "… n more not drawn".** Long paths, or a commit's
  share of the room (about 75 short paths), fill the pane's drawing budget;
  the rest are listed by `git status` or `git show --name-status`.

## Check it yourself

Before installing a mod, you can list what it hooks and calls without running
it. Clone this repo and run:

```bash
claude plugin validate plugins/worktree-pane
```

For this mod the report lists:

- **Hooks**: `session.start`, `command.run` for `/worktrees` and `/cd`,
  `classic.CwdChanged`, `ui.close`, `turn.complete`, and `ui.render` for its
  `Pane`.
- **Registers**: the `/worktrees` command (`$.command.register`).
- **State**: its own plugin state (`$.state.get` / `$.state.set`): the
  snapshot, the sort, the selected worktree, the open commit and file, which
  worktree's list is opened, the reading flag and whether the start was
  handled.
- **Calls**: the session's cwd and surfaces, the clock, `$.env.get` for
  `CLAUDE_CONFIG_DIR` and `HOME` (to find transcript folders), `$.fs.stat` /
  `list` / `read` (above), `$.store` for the sort choice, `$.ui` pane, copy,
  log and toast calls, and `$.process.run` for `git` only (launched through
  `env -u`).
- It also notes four "gating hook without .catch" lines. `/cd`,
  `classic.CwdChanged` and `ui.close` call `next` and then only queue work
  (a read, or clearing the open file). `/worktrees` answers the command
  itself: it clears the open file, opens the pane and waits for its own read;
  a pane that could not open, or a read that failed, is said in its reply.

To run its tests against the engine:

```sh
claude plugin test plugins/worktree-pane
```

## Turn it off

Disable it from the **Installed** tab in `/plugin`, or uninstall it from your
shell:

```bash
claude plugin uninstall worktree-pane@centminmod
```

## Support

Report bugs with the repository's
[bug form](https://github.com/centminmod/claude-plugins/issues/new/choose).
For install and usage questions, start with this README and the
[repository README](https://github.com/centminmod/claude-plugins#readme).
Report security issues privately, as
[SECURITY.md](https://github.com/centminmod/claude-plugins/blob/master/SECURITY.md)
describes.

## Licence

MIT. See [`LICENSE`](LICENSE).
