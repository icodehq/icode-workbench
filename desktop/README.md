# iCode desktop shell (spike)

Thin Electron shell for the rewrite. It owns the window, menu, Go-host
supervision, navigation policy and logging. It does **not** own product UI or
business logic.

The desktop and server have different positioning, so they are separate
compositions:

- `desktop/renderer/` — desktop UI: local-first projects, sessions, review; no
  auth, hosts, teams or tenancy. This is the target.
- `web/` — server/browser UI: auth, hosts, teams, remote worktrees.

Both use `shared/` for tokens, primitives and the API client. The shell now
loads the desktop renderer (`desktop/renderer`) by default. `web/` remains the
server/browser client and is not the desktop UI.

The shell uses the legacy product identity (`iCode`, `dev.icode.app`, executable
`icode`) and the legacy profile directory in place. There is no side-by-side
`iCode Next` profile and no `workbench` child root: the old profile,
`icode.sqlite`, worktrees and Chromium data stay where they are, and the new
host/API databases, TLS material and WSL scope are added to the same tree. On
first launch the shell imports matching repositories, worktrees and sessions from
the old `icode.sqlite`; the old database is read through a snapshot and is never
modified. Bots, assistant conversations and tasks are retired and are not
imported. `ICODE_PROFILE_DIR` (or Electron's `--user-data-dir`) remains an
explicit developer/test override.

## Run (embedded)

The shell can bootstrap the whole local stack. When these exist, it is the
default:

- `desktop/runtime/bin/icode-api`
- `desktop/runtime/bin/icodelet`
- `desktop/renderer/dist/index.html`

```sh
# Build the runtime once (Linux/macOS names shown; add .exe on Windows)
cd server
go build -o ../desktop/runtime/bin/icode-api ./cmd/icode-api
go build -o ../desktop/runtime/bin/icodelet ./cmd/icodelet

# Build the desktop renderer
cd ../desktop/renderer && pnpm install --ignore-workspace && pnpm build

# Run the shell from the repo root
pnpm exec electron desktop
```

On first run the shell imports the legacy host rows, mints an enrollment token,
starts `icode-api`, enrolls a local `icodelet` host, starts the host, and waits
for it to connect. State lives directly in the iCode profile root
(`~/.config/iCode` on Linux, `%APPDATA%\iCode` on Windows, `~/Library/Application Support/iCode` on macOS):
`api.db`/`admin.token`/`master.key` for the API, `host.db`/`host.json` for the
local host, `tls/` for the loopback certificate, and `worktrees/` for local
managed worktrees. Later runs reuse the enrollment.

The same import is available manually and is what the shell and WSL bridge
run before starting a host:

```sh
icodelet migrate --legacy-db <profile>/icode.sqlite --data-dir <host-data> \
  --host-kind local
icodelet migrate --legacy-db <profile>/icode.sqlite --data-dir <guest-host-data> \
  --host-kind wsl --distro Ubuntu-26.04
```

It snapshots the legacy database, filters by host kind (and distro), preserves
repository/worktree/session IDs, and records a marker in `host.db` so a later
launch does not re-import rows the user removed.

The window loads `icode://app/`. The custom protocol serves the built renderer
from `desktop/renderer/dist` and proxies `/v1` to the embedded API over HTTPS,
adding `Authorization: Bearer <admin token>` in the main process. The admin
token is never exposed to the renderer, and no external dev server is needed.

The embedded API listens on an ephemeral loopback port with TLS. On first run
the shell calls `icode-api local-cert` to create a loopback-only CA and server
certificate under `<profile>/tls`. Each launch rewrites `apiUrl` in the
host's `host.json` before starting `icodelet`, passes the CA via `--api-ca`, so
the enrolled host follows the new port and trusts the certificate. The renderer
accepts exactly this leaf certificate (fingerprint match, loopback hostname) for
its ticket WebSockets; everything else uses the default verifier. Set
`ICODE_EMBEDDED_PORT` to pin a port.

## Run (renderer dev against an external API)

Run the renderer and the API yourself, then point the shell at Vite:

```sh
# 1. Desktop renderer (first time: install its isolated deps)
cd desktop/renderer && pnpm install --ignore-workspace
pnpm dev            # http://127.0.0.1:5175

# 2. Shell (from the repo root)
ICODE_WEB_URL=http://127.0.0.1:5175 pnpm exec electron desktop
```

The Vite dev server proxies `/v1` to `127.0.0.1:8787` and injects the admin token
in the Vite process (`ICODE_ADMIN_TOKEN=... pnpm dev`). Setting any
`ICODE_WEB_URL` disables embedded mode. `?preview=1` still opens the typed mock
design screen.

On WSL2, Electron uses WSLg; keep `DISPLAY` / `WAYLAND_DISPLAY` set. If Chromium's
setuid sandbox is unavailable, launch with `--no-sandbox` for the spike only.

## Projects

- `Add project` is available from the rail `+`, the empty state, and the
  no-projects prompt. The dialog inspects the folder on the host, then registers
  it with `POST /v1/hosts/{host}/repos`.
- `Browse…` uses the native folder picker through the preload bridge
  (`dialog:pick-directory`); typing an absolute path works without it.
- Only an existing Git checkout can be added in this slice. Unborn or gitless
  folders explain that initialization is not wired yet; a parent folder lists
  its repositories for selection.
- Repos and worktrees are selectable in the rail. Selection is remembered
  across refreshes; the first available repo and ready worktree are chosen when
  nothing is remembered.
- The `+` on a repo row creates a managed worktree. Branch and base ref are
  optional: blank generates a branch, and the base defaults to the repo's
  default branch. The new worktree is selected immediately and appears in the
  rail as `managed`.
- Repo/worktree add, change and removal events update the rail directly without
  a reload.
- The `×` on a repo row removes the project registration only: the checkout and
  files stay on disk. Sessions must be removed first.
- Managed worktree rows have a `×` with a removal preview (dirty files,
  unmerged commits, missing checkout), a branch-delete checkbox, and a warning
  that uncommitted changes are discarded. Primary worktrees cannot be removed;
  sessions must be removed first.

## Workbench

The desktop renderer uses the shared workbench composition: a host tree, tabbed
workspace, and a Files/Search/Changes/History/Context inspector.

- Project onboarding supports opening an existing Git folder, cloning a remote,
  preparing an unborn checkout, creating managed worktrees, and starting
  sessions from the host tree.
- `Ctrl/Cmd+K` opens the command palette; `Ctrl/Cmd+P` opens quick open;
  `Ctrl/Cmd+Shift+F` opens search; `Ctrl/Cmd+Shift+H` opens history;
  `Ctrl/Cmd+Shift+S` saves all files.
- The sidebar pins and reorders repositories/worktrees/sessions from the
  context menu and remembers the result per window.
- The terminal supports `Ctrl/Cmd+F` find and a copy/paste/select-all/clear
  context menu.
- The interface ships with English, Chinese, German, Spanish, French, Japanese,
  Korean, and Brazilian Portuguese catalogs. The older catalogs are merged by
  English source string; strings added by the new desktop fall back to English.

### Known gaps

- WSL support covers the default distro: a Windows build auto-starts a bridge
  when the packaged Linux guest binaries are present, and the guest registers as
  a normal host. The guest reuses the legacy scope exactly:
  `~/.icode/host/<scope>/` holds the guest binary and host database, and
  `~/.icode/worktrees/<scope>/` is the managed worktree root. The bridge
  snapshots the Windows `icode.sqlite` and imports matching WSL repositories,
  worktrees and sessions before the guest starts. Multi-distro management and
  WSL provider/harness onboarding are still pending.
- Session split panes and the old sleep state are not ported. Stop frees the
  PTY and Resume still works from the stored resume token.
- Settings is a full page: appearance/theme, language, agents & harnesses,
  providers, file-tree/editor/source-control preferences, host runtime, update
  status and network status. Manual proxy, full update check/download and WSL
  settings are still pending.
- Legacy migration covers repositories, primary and managed worktrees, and
  sessions, and seeds the locale from `preferences.json`. Proxy/update
  preferences and provider credentials still need their own import, and old
  sessions resume only after a provider is configured for their harness. The
  desktop package is versioned 0.47.0 above the installed 0.46.0 and embeds the
  same GitHub update feed. CI builds NSIS on a native Windows runner and runs
  the 0.46-to-0.47 update E2E before publishing; this WSL host cannot run
  `makensis` locally.

## Sessions and terminal

The center pane can start a real agent session and attach its terminal.

- `Start session` opens a flat dialog that lists detected harnesses and model
  providers. If the chosen agent has no provider, the same dialog switches to a
  provider form with presets; the key is encrypted by the local API and is
  never returned to the renderer.
- `createSession` returns the session; the renderer selects it and mounts the
  shared xterm pane.
- The terminal pane requests a single-use terminal ticket through the proxied
  `/v1` endpoint, then opens `wss://127.0.0.1:<embedded port>/v1/hosts/…/terminal?ticket=…`
  directly. The ticket is the auth; the admin bearer token never enters the
  renderer. The API accepts the `icode://app` origin for these ticket WebSockets.
- The pane requests the input lease on attach; only the lease holder can type
  or resize the shared PTY.

Host events keep the workbench live: session create/update/activity/remove
events update the rail and selected session in place; repo/worktree changes,
reconnects and dropped events trigger a silent refresh. No reload is needed to
see a session started from another client.

Auto-update and signing hooks exist (see Packaging). Remote/multi-user auth is
still out of scope.

## Providers

- `Providers` in the title bar opens the model-provider manager: list, add,
  edit, delete, and test connectivity against the attached host.
- The form supports the four provider harnesses and presets; editing keeps the
  existing key unless a new one is entered. Keys stay encrypted in the local API
  and are never returned to the renderer.
- Probe results show latency on success or the sanitized error code/message.

## Review and session controls

- The Changes tab can stage, unstage and discard individual files or all
  changes, then commit staged files with a message. Discard is confirmed and
  restores from HEAD; untracked files are deleted.
- Status refreshes after every action, when the active session's state or
  activity changes, on window focus, and from the header refresh button. The
  diff selection survives a refresh when the path still exists.
- Session controls sit in the center header: Stop while live, Resume/Restart
  for finished sessions, and Remove with confirmation. Removing a live session
  stops it first. A restart or resume remounts the terminal on the new
  incarnation.
- Commit, stage and discard use the existing `git/*` routes; all are
  worktree-scoped and require no admin gate.
- A branch bar above the Changes toolbar shows upstream/ahead/behind. `Fetch`
  updates remote refs in place. `Pull` appears when the branch is behind its
  upstream and asks for confirmation before merging upstream into the worktree.
  `Push` appears when there is no upstream or local commits to send, and always
  asks for confirmation.
- Managed worktrees also get `Merge…`: committed changes from the source branch
  are merged into the primary checkout. A conflict leaves the primary worktree
  with conflict markers and selects it so the conflicts are visible.
- While a merge/rebase/cherry-pick/revert is in progress, a banner shows the
  unresolved count with Continue and Abort. Conflicted rows get a resolve
  action: open the file in the editor, remove markers, save, then Mark resolved
  to stage it. Continue finishes the operation; Abort discards its state.
- The Files tab is a lazy file tree with git decorations, multi-selection,
  typeahead, inline create/rename, context-menu cut/copy/duplicate/rename/trash,
  drag-drop move/copy, undo, trash restore, and a filterable trash view.
  `.git` is hidden and binary/too-large files get explicit states.
- Editable files open in Monaco with Save / Ctrl+S and Save all. Buffers are
  kept per worktree and survive tab/worktree switches and renderer reloads
  (hot exit). Saves use the buffer's ETag; a 409 shows an inline
  Overwrite/Reload conflict, and a deleted file offers Recreate.
- Search supports literal and RE2 queries, match-case/whole-word, include and
  exclude globs, cancellable results, and literal Replace all with a per-file
  skip report.
- History shows the worktree log with refs, paged loading, commit detail,
  revision diffs, and cherry-pick/revert/reset actions.
- The editor includes quick diff against HEAD, hunk-level stage/discard,
  inline blame, and a conflict merge bar with Ours/Theirs/Both per block.
  Mark resolved stages the file; Continue finishes the merge.
- The inspector is resizable on wide windows and becomes a drawer below
  1,280 px.

### Git authentication

Push and pull report `git_auth_required` distinctly and offer SSH key setup.
The auth view can generate a repo-scoped ed25519 key under `.git/icode/ssh`
(private key mode 0600), show its fingerprint, and copy the public key for the
Git host. The host installs a repository-local `core.sshCommand` and pins
`known_hosts`, so the key applies only to that repository. It never reads or
writes `~/.ssh`, and iCode does not store Git passwords. HTTPS remotes still
need the host's credential helper or repository-scoped token support; an SSH
remote such as `git@github.com:owner/repo.git` is required for the generated key
to be used.

## Packaging

The product version is `desktop/package.json` (`0.47.0`); the root package is
kept at the same version for tooling compatibility.

```sh
node desktop/scripts/package.cjs                                   # current platform, unpacked
node desktop/scripts/package.cjs --platform win --arch x64         # win-unpacked
node desktop/scripts/package.cjs --platform win --arch x64 --archive    # Windows zip
node desktop/scripts/package.cjs --platform win --arch x64 --installer  # NSIS + latest.yml
node desktop/scripts/package.cjs --platform linux --arch x64 --installer # AppImage + deb + rpm
node desktop/scripts/package.cjs --platform mac --arch arm64 --installer # dmg + zip
```

The script builds the renderer, cross-builds `icode-api`/`icodelet` for the
selected platform (`GOOS`/`GOARCH`), builds the Windows WSL guest binaries, then
runs electron-builder. Outputs:

- `desktop/release/<platform>-unpacked/` for development or smoke runs
- `desktop/release/iCode-<version>-setup-x64.exe`, `.exe.blockmap`, `latest.yml`
- `desktop/release/iCode-<version>-linux-<arch>.AppImage`, `.deb`, `.rpm`,
  `latest-linux.yml`
- `desktop/release/iCode-<version>-mac-<arch>.dmg`, `.zip`, `.zip.blockmap`,
  `latest-mac.yml`
- `resources/app.asar` with `main.cjs`, `preload.cjs` and `renderer/dist`
- `resources/runtime/bin/{icode-api,icodelet}` outside the asar so they remain
  executable
- Windows targets also include `resources/runtime/bin/wsl/icodelet-linux-{amd64,arm64}`;
  the shell starts `icodelet wsl-bridge` for the default WSL distro when these
  are present. Set `ICODE_WSL=0` to disable it for diagnostics.
- `resources/app-update.yml` with the same GitHub feed as the installed app.

Run the unpacked Linux build with:

```sh
desktop/release/linux-unpacked/icode --no-sandbox
```

The Linux AppImage and Windows `win-unpacked` were launched manually with the
legacy profile; the Windows package started both the local host and the default
WSL host and imported 14 repositories / 23 worktrees / 24 sessions from the
legacy database. NSIS packaging still fails under this WSL host (`makensis`
stack smashing), so GitHub Actions builds installers on native Windows and macOS
runners.

### GitHub Actions and releases

- CI (`.github/workflows/ci.yml`) runs the Web client, Go host tests on Linux,
  Windows and macOS, the desktop renderer checks, then builds native
  installers: Windows NSIS, Linux AppImage/deb/rpm, and macOS dmg/zip for x64
  and arm64. Package jobs verify `latest*.yml` against the installers before
  uploading.
- Release (`.github/workflows/release.yml`) runs on a `v*` tag. It resolves the
  tag against `desktop/package.json`, merges the per-architecture macOS metadata,
  and publishes the installers, blockmaps and channel files to the GitHub
  release. A tag must match `desktop/package.json`; the changelog section for
  that version supplies the release notes.
- The `update-e2e` job installs the published 0.46 installer, serves the new
  NSIS build through a local update feed, and verifies that the old app's
  updater installs and relaunches the rewrite at the new version. It is opt-in
  for dispatches/PRs and runs before publishing on a release.
- Signing uses the standard electron-builder secrets
  (`WINDOWS_CSC_*`, `MACOS_CSC_*`, `APPLE_*`); without them CI produces unsigned
  artifacts and skips signature verification.

### Auto-update

By default the package embeds the same GitHub feed as the installed app
(`icodehq/icode-workbench`, releases). A generic feed can override it at build
time:

```sh
ICODE_UPDATE_FEED=https://updates.example.com/icode \
  node desktop/scripts/package.cjs --platform linux --arch x64 --installer
```

electron-builder writes `resources/app-update.yml` into the app and
`latest.yml`, `latest-linux.yml` and per-architecture `latest-mac.yml` into
`desktop/release/`. The release workflow merges the macOS files and publishes
them with the installers and blockmaps. Packaged builds check for updates eight
seconds after the window loads, prompt Download, then prompt Restart and install
once the download completes. Downloads are never silent.
`ICODE_UPDATE_URL=https://…` overrides the embedded feed at runtime for
testing.

Auto-update needs an installer format electron-updater supports: NSIS on
Windows, AppImage on Linux, and dmg/zip on macOS (`--installer`). `dir` builds
and the Windows zip are not self-updating. Running an AppImage without the
AppImage runtime (for example from WSLg) logs `APPIMAGE env is not defined` and
skips update checks. Without `ICODE_UPDATE_FEED` the build embeds the GitHub
feed for `icodehq/icode-workbench` releases; a tagged release publishes the
installers and channel files through GitHub Actions.

### Signing

Packaging reads electron-builder's standard signing environment; no certificate
or identity is configured in the repository:

- Windows: `CSC_LINK` (path or base64 of a `.pfx`) and `CSC_KEY_PASSWORD`.
- macOS: `CSC_LINK` / `CSC_KEY_PASSWORD` for signing, plus electron-builder's
  notarization variables (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`,
  `APPLE_TEAM_ID`, or an App Store Connect API key). Signing and notarization
  require a macOS build host.
- Linux: AppImage builds are unsigned.

Unsigned Windows/macOS builds run with OS warnings and are not suitable for
distribution. Certificates, notarization credentials and a hosted feed remain
deployment setup outside this repo.

## Window chrome

The window is frameless on Windows/Linux: `desktop/renderer` draws a 36 px title
bar with a drag region, double-click-to-maximize, and minimize/maximize/close
buttons wired through the preload bridge (`window.icodeShell.window`). macOS
uses `titleBarStyle: 'hiddenInset'` and keeps the native traffic lights; the
renderer reserves the left inset and omits the custom buttons.

Corners are rounded: `roundedCorners: true` handles Windows 11 (build 22000+)
and macOS natively. Linux uses a transparent window plus a 12 px CSS radius on
the app frame; the radius drops to 0 when maximized. Windows 10 has no native
frameless rounding, so it falls back to square there.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `ICODE_WEB_URL` | unset | External URL to load (e.g. `http://127.0.0.1:5175`). Setting it disables embedded mode. |
| `ICODE_EMBEDDED` | auto | `1` forces embedded mode; `0` leaves detection on `ICODE_WEB_URL` and runtime files. |
| `ICODE_EMBEDDED_PORT` | ephemeral | Pins the embedded API port instead of allocating one. |
| `ICODE_PROFILE_DIR` | platform iCode profile | Overrides the profile/data root for development and tests. The default is the legacy `iCode` profile in `app.getPath('appData')`. |
| `ICODE_UPDATE_URL` | unset | Packaged builds only: generic update feed override (http/https). Build-time feed is `ICODE_UPDATE_FEED`; see Packaging. |
| `ICODE_HOST_BIN` | unset | Optional external host binary the shell spawns in non-embedded mode. |
| `ICODE_HOST_ARGS` | `[]` | JSON array of external host arguments. |
| `ICODE_DEVTOOLS` | unset | `1` opens DevTools detached. |
| `ICODE_THEME` | system | `dark` or `light` forces the renderer's `prefers-color-scheme`. |
| `ICODE_SMOKE` | unset | `1` captures the window and quits after load. |
| `ICODE_SMOKE_DELAY` | `1500` | Milliseconds to wait before the smoke screenshot. |
| `ICODE_SCREENSHOT` | `$TMPDIR/icode-shell.png` | Smoke screenshot path. |

Logs go to `app.getPath('logs')/main.log` (Linux: `~/.config/iCode/logs/main.log`).
Renderer console messages, `did-fail-load`, `render-process-gone` and
`unresponsive` are all written there. A load failure replaces the window with a
real error page instead of leaving it white.

## Deliberately out of scope

- Business logic, tray, deep links and a broader IPC surface.
- Auto-restarting the Go host. The spike logs host exit and stays alive.
- Remote/multi-user auth. The embedded runtime is loopback-only TLS; there is no
  remote listener story yet.
- Provisioning signing certificates, notarization credentials and a hosted
  update feed. Packaging supports them; the repository publishes neither.
- TypeScript/build step for the shell. `main.cjs`/`preload.cjs` are plain
  CommonJS on purpose; the renderer has its own TypeScript/Vite build.
