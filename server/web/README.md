# iCode Web

Independent React/Vite/Tailwind client for `icode-api`. It does not import
Electron renderer code.

```sh
pnpm install --ignore-workspace --frozen-lockfile
pnpm --ignore-workspace dev      # http://127.0.0.1:5174, proxies /v1
pnpm --ignore-workspace typecheck
pnpm --ignore-workspace test
pnpm --ignore-workspace build    # writes ../internal/webui/dist
```

The generated `dist` is embedded only when the Go server is built with
`-tags webdist`; the default build serves a placeholder page.

Set `ICODE_API_URL` to change the dev proxy target (default
`http://127.0.0.1:8787`). Authentication uses the same-origin `icode_auth`
cookie and the `icode_csrf` / `X-CSRF-Token` pair; the admin token is only sent
once by the setup form and is never stored.

## UI layer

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
worktree shows its previously opened tabs. Host and repo selection only moves
the tree highlight. Settings opens from the sidebar footer, not from a global
tab.

Terminal tabs are interactive. They issue a ticket through `POST /v1/ws-tickets`,
open the session's terminal WebSocket, and render the snapshot and live output
with xterm. When the tab is visible it asks the host for the session's input
lease; only the lease holder sends keystrokes and pastes, or fits and resizes
the shared PTY. The lease is released when the tab is hidden or closed, so a
desktop client can type again. If another client holds it, the tab stays
attached and read-only with a **Take over** action; without the lease a pane
narrower than the session's grid keeps the host size and scrolls. Closing a tab
detaches the view without stopping the session, and open terminals stay
mounted across tab, worktree, and Settings switches. Reconnect and the file
viewer remain later slices.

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
- **Worktree**: Open workspace, Refresh, Copy path, New session…; managed,
  ready, session-free worktrees can also be removed with a preview of dirty
  files and unmerged commits.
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
