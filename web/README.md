# iCode Web

Server/browser renderer for `icode-api`. Independent React/Vite/Tailwind
client; it does not import Electron renderer code. The desktop renderer is a
separate composition in `desktop/renderer`; both use `shared/` for tokens,
primitives and the API client.

```sh
pnpm install --ignore-workspace --frozen-lockfile
pnpm --ignore-workspace dev      # http://127.0.0.1:5174, proxies /v1
pnpm --ignore-workspace typecheck
pnpm --ignore-workspace test
pnpm --ignore-workspace build    # writes ../server/internal/webui/dist
```

The generated `dist` is embedded only when the Go server is built with
`-tags webdist`; the default build serves a placeholder page.

Set `ICODE_API_URL` to change the dev proxy target (default
`http://127.0.0.1:8787`). Authentication uses the same-origin `icode_auth`
cookie and the `icode_csrf` / `X-CSRF-Token` pair; the admin token is only sent
once by the setup form and is never stored.

## UI layer
## Language

The Web client ships English and Simplified Chinese. On first load it follows
the browser language (`zh-*` selects Chinese, with Traditional Chinese falling
back to English); the choice is then stored per browser. The auth screen and
the sidebar footer expose a one-tap switch. `src/i18n/catalog.ts` uses English
source strings as keys, so a missing Chinese entry falls back to English
instead of showing a blank label; parameters use `{name}` interpolation.


`src/components/ui` follows Ant Design's component APIs and implementation
patterns for `Button`, `Input`, `Form`, `Alert`, `Badge`, `Tree`, `Tabs`,
`Menu`, `Dialog`, `Select`, `Checkbox`, and `Field`, but does not import the
`antd` package. `Form.Item` owns label/help/error association and field
validation; `Input.Password` is exposed as `Input.Password`. `Tree` rows can
opt into a `⋯` trigger, right-click, long-press, and keyboard menu; `Menu` is a
portaled single-level context menu and `Dialog` is a portaled modal with focus
trapping.

Page-level composition lives in `src/pages`; auth-specific layout and decoration
live in `src/components/auth`.

The workbench tree expands a Host to its repositories through
`GET /v1/hosts/{hostId}/repos`. A repo row shows its default branch first and
the repository name second. Repos expand into their worktrees through
`GET /v1/hosts/{hostId}/repos/{repoId}/worktrees`; worktree rows show the
branch, a compact Primary marker, and any non-ready state. Worktrees expand
once more into sessions through
`GET /v1/hosts/{hostId}/sessions?worktreeId={worktreeId}`; session rows show
the title and lifecycle state.

The center is a worktree-scoped workspace. Selecting a session opens or
focuses its terminal tab and switches to that session's worktree; selecting a
worktree shows its previously opened tabs. File tabs and read-only revision
diff tabs live in the same per-worktree strip. Host and repo selection only
moves the tree highlight. Settings opens from the sidebar footer, not from a
global tab.

A right **Inspector** has five modes: **Files**, **Search**, **Changes**,
**History**, and **Context**. All modes are scoped to the active worktree (or
to the worktree of the last active file tab after a hot-exit reload). Context
reflects the active tree selection (host status and IDs, repository
branch/path/preparation, worktree branch/base/path, or session lifecycle, live
activity, provider/model, timestamps, and errors). At 1280px and wider it is a
300–460px column, resized by dragging its left edge (or with arrow keys when
focused), collapsed from its close button or the footer toggle. Below 1280px it
becomes a right-side drawer with a dimmed backdrop; the footer toggle still
opens it, and choosing a file closes the drawer so the file is visible.

## Files

**Browse files…** on a ready worktree opens the Inspector's Files mode (also
offered from the center's empty state and from file tabs). The tree reads
worktree-relative directories in pages through
`GET /v1/hosts/{hostId}/worktrees/{worktreeId}/files?path=…` and supports
lazy expansion, multi-select with Shift/Ctrl, typeahead, arrow-key navigation,
inline create/rename, cut/copy/paste, drag-drop move/copy, duplicate, a 20-step
undo, a trash view with restore, git decorations, ignore filters, and
sort/compact/nesting settings. On Linux, delete uses XDG trash through
`trashx` with an explicit permanent-delete fallback; other host platforms
report trash as unavailable and offer permanent delete directly. Paths stay
inside the worktree, and `.git` and symlinks stay hidden.

Clicking a file opens an editable **file tab**. A shared buffer store saves
with the read ETag (`file.write`), reports conflicts as a dialog with
Overwrite/Reload, recreates deleted files, and supports **Keep mine**,
`Ctrl/Cmd+S`, **Save all**, and Save/Discard/Cancel on dirty close. Monaco —
the desktop client's engine and themes — loads lazily; until it arrives (or if
it fails) a plain editable textarea keeps typing and saving usable. Text is
capped at 2 MiB; binary and oversized files are reported without data.

One files WebSocket per active worktree keeps tabs and the tree synchronized.
The host watches expanded directories plus open-tab parents and streams
`file.changed`; unsupported/WSL backends fall back to a visible 2-second poll.
Clean tabs reload silently, dirty tabs show a change banner with **Keep mine**,
and deleted tabs offer Recreate/Close. Single-click opens replace the current
preview tab; double-click or the first edit pins it. `Ctrl/Cmd+P` fuzzy-opens
a cached worktree index and accepts `path:line`. Hot exit stores file tabs and
dirty buffers in IndexedDB and restores them after a reload, with the browser's
native unload prompt while anything is dirty.

## Keyboard

`Ctrl/Cmd+P` opens quick open; `Ctrl/Cmd+S` saves the active file and
`Ctrl/Cmd+Shift+S` saves every dirty buffer. `Ctrl/Cmd+Shift+F` opens Inspector
Search and `Ctrl/Cmd+Shift+H` opens History (pre-filtered to the active file
when one is open). `Ctrl/Cmd+Enter` commits from the Changes message box. The
file tree supports arrows, Home/End, Enter,
`F2` rename, Delete (move to trash), `Ctrl/Cmd+A`, X/C/V, and `Ctrl/Cmd+Z`
undo; Monaco owns find and go-to-line from the editor.

## Source control

Inspector **Changes** is the Web SCM panel. It groups conflicted, staged,
unstaged, and untracked paths with per-file stage/unstage/discard actions,
group-level **Stage all** / **Unstage all**, and a draft commit composer.
**Commit** commits the index; **Commit all** stages every change first.
**Amend** loads the last commit message and rewrites it (or adds staged
changes). `Ctrl/Cmd+Enter` commits from the message box. Conflicted files open
in the normal editor with their conflict markers; **Mark resolved** stages the
file.

The header shows the branch, upstream, and ahead/behind counts. **Fetch**,
**Pull**, **Push**, and **Publish** (when there is no upstream yet) use the
repository's configured credentials and remotes; the actions menu adds
**Pull (rebase)**, **Push to…** (remote plus remote branch), **Merge branch…**
(local branch picker), **Discard all changes…**, and **Open history**. A merge,
rebase, cherry-pick, or revert in progress shows a banner with **Continue**
and **Abort**; Continue stays disabled until every conflict is resolved.

Working-tree diff tabs add **Stage hunk**, **Unstage hunk**, and **Discard
hunk** actions built from the exact Git diff, and refresh after any status
change. History's commit detail can **Cherry-pick**, **Revert**, or **Reset**
(soft/mixed/hard) with a confirmation that names the commit.

## Quick diff and blame

Opening a tracked file loads its HEAD baseline through `git.fileAtRevision`.
A 180 ms local line diff marks changed lines in the gutter, line background,
and overview ruler with `+N −M` counts. Clicking a mark or the header opens a
peek with the changed lines, Previous/Next, and **Stage**/**Discard**. Actions
build a single-file patch from the real unstaged Git diff
(`git.diff`/`git.applyPatch`) so they stay atomic; discard requires a second
confirm click and reloads the buffer. When the index already has staged changes
the peek explains that Git must finish them first. **Blame** toggles an inline
annotation on the caret line with author, relative time, summary, and commit
hover; it is hidden while the buffer has unsaved edits.

## Search and history

Search mode queries `file.search` with literal or Go RE2 regular expressions,
case/whole-word toggles, include/exclude globs, grouped results, cancellation,
and supersede. Literal replace previews a count, requires confirmation, and
reports per-file results; regex replace stays disabled. Opening a result opens
a permanent file tab at the matching line.

History mode pages `git.log` for all commits or the session-base range, with
an optional path filter. Rows show refs, merge markers, author, and age;
opening a commit shows its body and changed files, with per-parent comparison
for merges. Clicking a changed file opens a read-only unified diff tab that
renders the exact `git.revisionFileDiff` patch with collapsible context. History
never mutates the repository.


Terminal tabs are interactive. They issue a ticket through `POST /v1/ws-tickets`,
open the session's terminal WebSocket, and render the snapshot and live output
with xterm. When the tab is visible it asks the host for the session's input
lease; only the lease holder sends keystrokes and pastes, or fits and resizes
the shared PTY. The lease is released when the tab is hidden or closed, so a
desktop client can type again. If another client holds it, the tab stays
attached and read-only with a **Take over** action; without the lease a pane
narrower than the session's grid keeps the host size and scrolls. Closing a tab
detaches the view without stopping the session, and open terminals stay
mounted across tab, worktree, and Settings switches.

## Sidebar actions

Every host, repository, worktree, and session row has a context menu, opened
by right-click, a touch long-press, `Shift+F10`/ContextMenu, or the `⋯` button
shown on hover, keyboard focus, or selection.

- **Host**: Refresh, Copy host ID, Open folder…, Clone repository…; admins
  also get Rename host… and Revoke host….
- **Repository**: Refresh, Copy path, New worktree…, Rename repository…,
  Retry preparation… after a failed first commit, and Remove repository….
  Removal only unregisters it from iCode; the checkout stays on disk. Sessions
  must be removed first, and the action is hidden while preparation runs.
- **Worktree**: Open workspace, Browse files…, Refresh, Copy path, New session…;
  managed, ready, session-free worktrees can also be removed with a preview of
  dirty files and unmerged commits.
- **Session**: Open; Stop while live; Resume when the harness supports it;
  Restart, Rename…, and Remove… on terminal sessions. Unattended sessions hide
  Resume/Restart from non-admins.

Actions come from the existing Go routes; the Web client updates its cached
tree rows from returned snapshots rather than refetching. Forms run in a single
centered dialog and errors stay local: inside the form, or in an Alert above
the tree. The server stays authoritative for races and permissions.

**Open folder…** browses directories on the selected host (no native dialog is
available to a browser) and inspects the chosen folder: an existing Git
checkout is registered directly; an unborn repo or plain folder shows the
author identity fields and starts a background first commit. The dialog closes
as soon as the repository is registered; the repo row shows `Preparing`, then
`Ready` or `Preparation failed`. Preparing rows update from the host events
stream, and failed ones offer Retry.

**Clone repository…** takes a URL, an inferred folder name, and a parent folder
chosen with the same browser. It streams clone progress and can cancel with
safe cleanup. An HTTPS authentication prompt appears on `git_auth_required`;
after a successful authenticated clone the dialog offers to save the token to
the repository. An SSH URL shows the repo-scoped SSH panel: generate an
ed25519 key, copy the public key, test the connection, and verify host
fingerprints. SSH keys and known_hosts are stored under the repository's
`.git/icode/ssh`, never in `~/.ssh`. An empty remote hands off to the Open
folder adoption flow.

Resume and Restart relaunch the session and open or focus its tab. If the tab
already existed and the new incarnation is live, the client bumps the tab's
`attachRevision` so `TerminalPane` remounts and attaches a fresh controller;
Stop only updates the badge, and Remove closes the tab and moves selection to
its neighbour. Tree rows, preparation state, and session activity update live
from one events WebSocket per online host. A dropped socket reconnects with
backoff and refetches the loaded caches; a lagged stream triggers the same
resynchronization.

## Attention

The sidebar shows an **Attention** queue above Hosts, built from every online
host's sessions (`GET /v1/hosts/{hostId}/sessions` without a worktree filter).
Rows appear for failed sessions, waiting agents (permission, question, or plain
waiting), finished unread turns, and unrequested non-zero exits. Waiting and
failure outrank finished turns, and each row shows its age and host.

Opening a row loads the missing repo/worktree/session caches and opens the
session tab. A finished turn is marked read through
`POST /v1/hosts/{hostId}/sessions/{sessionId}/read`, which clears the host's
unread marker; the active tab also clears unread as soon as it arrives. At most
five rows are shown until **Show more** is used.

## Providers

Settings → Providers (admins) manages model providers per agent through
`POST/PATCH/DELETE /v1/providers`. A provider carries a name, base URL, model,
key, and — for Claude Code — whether the key is sent as a bearer token or as
`x-api-key`. Keys are encrypted by `icode-api` and never returned; editing
without a new key keeps the existing one. Curated presets fill the form but
stay editable.

Each agent has a **For new sessions** provider. The New session dialog still
requires a provider because the host cannot launch a model harness without one,
but it only exposes the choice when it matters: exactly one provider is used
silently, several show a select initialized from the remembered per-agent
choice (stored in `localStorage`), and none replaces the picker with an
explanation of what to add.
