<h1 align="center">
  <img src=".github/assets/logo.svg" alt="iCode Workbench" width="64" valign="middle" /> iCode Workbench
</h1>

<p align="center">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="https://github.com/icodehq/icode-workbench/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/icodehq/icode-workbench?style=flat&color=08C"></a>
  <a href="https://github.com/icodehq/icode-workbench/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/icodehq/icode-workbench/total?style=flat&color=08C"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/github/license/icodehq/icode-workbench?style=flat&color=08C"></a>
  <img alt="Harnesses: Claude Code, Codex, OpenCode, Pi" src="https://img.shields.io/badge/harnesses-4-08C?style=flat">
  <img alt="Telemetry: none" src="https://img.shields.io/badge/telemetry-none-08C?style=flat">
  <img alt="Pre-1.0" src="https://img.shields.io/badge/status-pre--1.0-orange?style=flat">
</p>

<p align="center">
  <strong>Run a fleet of agents. Keep the judgment.</strong><br/>
  The open-source agent development environment for Claude Code, Codex, OpenCode, and Pi.<br/>
  Local, WSL, and remote hosts in one workbench, with real terminals, Git worktrees,
  and review in the checkout where the agent worked.
</p>

<p align="center">
  <strong>No telemetry. No cloud account. No analytics.</strong><br/>
  iCode has no hosted service, no install ID, and no analytics endpoint. The
  optional web client uses local accounts on your own API.
  <a href="PRIVACY.md">See every outbound call →</a>
</p>

<h3 align="center">
  <a href="https://icodehq.vercel.app/workbench/#install"><ins>Download</ins></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/guides/"><ins>Guides</ins></a> &nbsp;·&nbsp;
  <a href="#features"><ins>Features</ins></a> &nbsp;·&nbsp;
  <a href="#supported-harnesses"><ins>Harnesses</ins></a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><ins>Changelog</ins></a>
</h3>

<p align="center">
  <sub>Pre-1.0 · Windows x64 · Linux x64 (WSL2/WSLg) · macOS x64 / arm64</sub>
</p>

<p align="center">
  <img src=".github/assets/workbench-048-review.png" alt="The iCode Workbench with a host tree, a worktree's sessions in the sidebar, a source diff in the center, and the Changes inspector on the right" width="960" />
</p>

<p align="center">
  <sub>A worktree's sessions in the sidebar, the diff under review, and Changes in the inspector.</sub>
</p>

## Privacy by default

iCode is local-first. The app itself collects **no analytics, no telemetry, no
usage events, no account or install IDs, and no device IDs**. Prompts, code,
file paths, and conversation IDs never leave your machine through iCode.

| Call | When | What leaves | Where |
|---|---|---|---|
| Update check | On launch, then every six hours | App version and platform in a standard update request | GitHub Releases |
| Agent CLI | When you run a harness | Whatever that CLI sends to its vendor and the endpoint you configured | Your CLI's vendor / your provider |
| Git | When you fetch, pull, or push | Repository data | The remote you configured |
| Diagnostics | Only when you choose to copy or export | Exactly what the view shows | Wherever you send it |

The Go host and API store state in SQLite on the machines you enroll. There is no
iCode cloud in the data path.

**Verify it:** [PRIVACY.md](PRIVACY.md) lists every outbound call;
`scripts/audit-telemetry.sh` runs in CI and fails if an analytics SDK or endpoint
is ever added.

**Policy:** iCode will never add telemetry. If that ever changes, it will be
opt-in, off by default, and announced in the changelog.

## Install

Download the latest installer from the
[Releases page](https://github.com/icodehq/icode-workbench/releases/latest).
CI builds each release from its tagged commit.

| Platform | Artifacts |
|---|---|
| **Windows x64** | NSIS installer (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg or zip |

Release builds sign when the CI signing credentials are configured; unsigned
builds still produce installers, and Windows SmartScreen or macOS Gatekeeper
will warn on first launch. On macOS, right-click the app and choose **Open** to
allow it.

The desktop app is a thin Electron shell around the same Go host and API the web
client uses. Settings → Updates checks for a new release, downloads it in the
background, and installs it on request. On Windows the update runs silently and
relaunches iCode; on macOS and Linux it replaces the app in place.

iCode is pre-1.0. Features and storage schemas may still change between
releases; the [changelog](CHANGELOG.md) records every user-visible change.

<details>
<summary><strong>Build from source</strong></summary>

**Requirements:** Node 24.x (`.nvmrc` pins 24.15.0), Corepack with pnpm 11.16.0,
Go 1.26, Git, and at least one harness on `PATH`. Linux also needs
`build-essential` and `python3`; macOS needs Xcode Command Line Tools.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # or win / mac
```

| Command | Output |
|---|---|
| `node desktop/scripts/package.cjs --platform linux --arch x64 --installer` | AppImage, deb, rpm |
| `node desktop/scripts/package.cjs --platform win --arch x64 --installer` | NSIS installer (run on Windows) |
| `node desktop/scripts/package.cjs --platform mac --arch x64 --installer` | macOS x64 dmg / zip |
| `node desktop/scripts/package.cjs --platform mac --arch arm64 --installer` | macOS arm64 dmg / zip |

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) for the development flow.

</details>

<details>
<summary><strong>Troubleshooting</strong></summary>

- **Windows: iCode exits immediately and `--version` prints a Node version.**
  If iCode is started from an AI terminal or automation tool that exports
  `ELECTRON_RUN_AS_NODE=1`, Electron runs the executable as plain Node instead
  of the app: no window appears, the exit code is 0, and there is no iCode log.
  Clear the variable before launching (`Remove-Item Env:ELECTRON_RUN_AS_NODE`
  in PowerShell, `set ELECTRON_RUN_AS_NODE=` in cmd), or start iCode from the
  Start menu. The app cannot log this itself, because Electron never reaches
  application code in that mode.
- **A Git read timed out on a Windows-mounted checkout.** Checkouts under
  `/mnt` can be slow on a cold file cache, especially when a Windows checkout
  has CRLF line endings and WSL Git is comparing every file. Set
  `core.autocrlf true` in that repository (or check it out with consistent line
  endings) so `git status` only sees real changes.

</details>

## Why iCode Workbench?

iCode Workbench is the control room for the CLI agents you already run. It keeps
the agent's own terminal, credentials, and permission prompts, and adds the
things a terminal alone cannot give you: isolated checkouts, a fleet view, and
review in place.

- **Every host in one workbench.** A local host, a managed WSL guest, and other
  machines enrolled with `icodelet` share one sidebar. Sessions run where the
  code lives; the app does not care which platform that is.
- **Worktrees are the unit of work.** Each repository has its primary checkout
  plus any number of managed Git worktrees on their own branches. Sessions,
  files, diffs, and history are scoped to the worktree you opened, so parallel
  work never edits the same checkout.
- **Real terminals, not a chat reimplementation.** Each session is the harness's
  own TUI in a real PTY, with scrollback, colors, links, and permission prompts
  intact. A detached host owns the process, so closing the window or quitting
  the app does not stop an agent.
- **Review where the agent worked.** The inspector holds Changes, Files, and
  History for the active worktree. Diffs open as center tabs beside the
  terminal; stage, unstage, discard, commit, amend, pull, push, publish, and
  resolve conflicts without leaving the workbench.
- **Attention without scraping.** Claude Code hooks, OpenCode's managed TUI
  plugin, and native OSC 7501 status from Codex and Pi feed the session row and
  the needs-attention list. Activity never changes process state, and a restart
  resets it instead of showing stale work.
- **Local-first, self-hosted.** State lives in SQLite on each host. There is no
  hosted service, no telemetry, and no model API call from iCode — your harness
  keeps its credentials and talks to the endpoint you configured.
- **Desktop and browser, same data.** The desktop app embeds the host and API.
  The same web client can be served by `icode-api` for browser access, with
  accounts and admin/member roles.

## Features

### One workbench, every host

The sidebar is a tree: **hosts → projects → worktrees → sessions**. A host can
be this machine, a managed WSL distro, or another machine running `icodelet`.
Host rows show online state; project rows show preparation state; worktree rows
show branch and lifecycle; session rows show harness, title, live state, and
agent activity.

Hosts, projects, worktrees, and sessions can be reordered by dragging within
their level, and the context menu's **Move up** / **Move down** covers keyboards
and touch. The order is remembered per client. The primary worktree stays first.

### Projects, worktrees, and sessions

Add a project by opening an existing checkout, cloning a URL, or initializing a
folder (including its first commit). Repositories can live on any enrolled host.

- **Primary checkout** — the repository's own working copy, always available and
  labeled as primary.
- **Managed worktrees** — create one on a new branch from any base ref. Each
  worktree is a workspace with its own tab strip.
- **Sessions** — run one or more real harness sessions inside a worktree. The
  New Session dialog defaults to the machine's own CLI configuration and only
  overrides the provider when you choose one explicitly.
- **Removal** — removing a worktree or repository previews the dirty files and
  unmerged commits first. Removing a worktree with sessions stops running
  sessions and deletes their records with it, after telling you how many.

### A terminal that outlives the window

A detached host owns every PTY, the terminal emulation, and the exit truth.
Closing the window, switching tabs, or quitting the app does not stop an agent;
reopening reattaches to the same running process. Sessions keep their own
scrollback and alternate-screen state, and a per-client flow-control queue keeps
a slow UI from blocking the agent.

### Review in place

The persistent inspector is scoped to the active worktree:

- **Changes** — status, staged/unstaged groups, per-file additions and deletions,
  a commit composer with amend, and operations for fetch, pull, push, publish,
  merge, and conflicted merges. Checkout state is reported as it is, including
  in-progress operations.
- **Files** — a live worktree tree with inline filtering, name/type/modified
  sorting, folder scope breadcrumbs, ignored and dotfile toggles, paged folders,
  and remembered tree state. Create, rename, duplicate, move, trash, restore,
  reveal in OS, and undo; drag files or folders from the OS to upload them in
  chunks without overwriting existing names, with progress, Cancel, Retry, and
  one-step Undo; open a folder in a plain terminal tab from its context menu.
- **History** — paginated commits and per-file history.

The inspector is resizable, switches tabs with the mouse or arrow keys, and
keeps Changes and Files in sync through one shared Git status. Diffs open in
center tabs beside the terminal. Stage or unstage by file, folder, or hunk;
discard by file or folder. Open a file's quick diff against HEAD, inspect inline
blame, or jump to its history without leaving the editor.

### A real editor in the same checkout

Files open as preview tabs and are kept when you double-click or start typing.
The full-width editor is Monaco: syntax highlighting, quick diffs, inline blame,
file history, save, and external-change reload. Search results and quick open
(`Ctrl/Cmd+P`) open in the center. Unsaved buffers survive an ordinary restart
through hot exit.

Tabs also render what they can instead of showing bytes. HTML and HTM files open
in a sandboxed preview with a Source toggle; relative assets load only through
per-preview grants scoped to the page's folder, external network requests are
blocked, and saved edits reload the frame automatically. Design Mode picks an
element in the page, lets you annotate a change request or question, and copies
the notes as Markdown or inserts them into a chat composer. On desktop the
preview runs in an isolated Electron webview on its own persistent origin.

Markdown opens as a GitHub-style preview with GFM tables, task lists, footnotes,
KaTeX math, Mermaid diagrams, and copyable code, with a Source toggle for
editing. CSV and TSV files open as virtualized tables with sticky headers,
delimiter detection, inline cell editing, keyboard navigation, cell copy, and a
Source toggle; edits rewrite only the changed record and preserve untouched
quoting and line endings. Images preview in place (SVG keeps an editable source
view), and PDFs open in a read-only viewer with continuous scroll, text
selection, find, zoom, fit width, and page navigation. PDF pages stream from the
host in bounded ranges, so a large document opens without copying the whole
file; forms render read-only.

Word, Excel, and PowerPoint files open in read-only previews: page layout, zoom
and find for DOCX; sheet tabs and a virtualized grid for XLSX/XLSM/XLSB/XLS/ODS;
slide navigation, zoom, and find for PPTX/PPTM/PPSX/PPSM/POTX/POTM. Previews are
capped at 64 MiB and never run macros; other binaries offer Open externally or
Save a copy on desktop, and a download in the browser.

Audio and video files (mp3, wav, m4a, aac, ogg/oga, flac, opus, mp4/m4v, mov,
webm) play in place with native controls. Media streams by HTTP range, so
seeking is immediate and large recordings are never copied whole; volume,
position, and playback speed are remembered per preview tab. Codec support
follows the browser or Electron runtime, and unsupported files keep the same
Open externally / Save a copy / Download fallbacks.

<p align="center">
  <img src=".github/assets/workbench-048-files.png" alt="The Files inspector and Monaco open on a TypeScript module in the worktree, beside a diff tab; the editor toolbar shows Blame, History, Save, and Copy path" width="960" />
</p>

<p align="center">
  <sub>Files and Monaco in the same worktree, with the diff one tab away.</sub>
</p>

### Attention you can act on

Session rows show a colored state dot and one status line: **Working · tool**,
**Needs you**, **Needs permission**, **Needs an answer**, **Finished**,
**Finished with errors**, **Stopped**, or **Failed** (with a real exit code).
Unread activity is emphasized. The **Attention** list above the tree collects
waiting, unread, and failed sessions across projects; opening a session marks it
read, and failed or unexpected exits can be acknowledged and dismissed.

The same activity vocabulary is used for every harness that reports it. Sources
differ by harness:

| Harness | Activity source | Detail |
|---|---|---|
| Claude Code | Managed hooks (2.1.63+) + native OSC 7501 + titles | Tool name, permission and question waits, turn outcomes |
| Codex | Native OSC 7501 + titles | Working / needs you / finished; no tool name |
| OpenCode | Managed TUI plugin | Working, permission and question waits, turn outcomes |
| Pi | Native OSC 7501 (1.1.0+, `PI_PROGRAM_STATUS=1`) | Working / needs you / finished; compaction is not a turn |

### Providers, or the machine's own login

A session without a provider runs on the host machine's own CLI configuration —
its login, settings, and environment — exactly as the CLI would. A provider is an
explicit per-session override with a model endpoint and key, managed in Settings.
Provider-backed sessions whose provider was removed fail with a clear message
instead of a generic host error.

### Desktop and web

The desktop app embeds `icode-api` and `icodelet`, adds native window chrome,
language and appearance settings, update controls, and packaging. The same web
client can be served by a standalone `icode-api`: sign in from a browser, use
the responsive mobile layout, and manage users and roles from Settings. All
clients go through the API and share the host's durable state.

### Sessions that can be managed without opening them

Every host, project, worktree, and session row has a context menu. A session
offers **Open**, **Stop**, **Resume**, **Restart**, **Rename…**, and **Remove…**
depending on its lifecycle, and a worktree offers **Open workspace**,
**Refresh**, **Copy path**, **Browse files…**, **New session…**, **Remove
worktree…**, and reordering. Removing a session stops a live PTY first; its
worktree and files are kept.

### Updates in the app

Settings → Updates shows the current version and live status, an automatic-check
toggle, **Check now**, **Download**, and **Restart & install** with download
progress. An in-app banner offers the same when a release is pending. Windows
updates install silently and relaunch iCode.

## Supported harnesses

iCode runs the harness itself, not a chat reimplementation, so its TUI,
permissions, and hooks keep working.

| Harness | Launch | Activity | Resume |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, title | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, title | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Managed TUI plugin | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, title | `--session` |

Detection is tri-state and target-aware: available, unavailable after a real
probe, or a retryable detection failure. A CLI installed on Windows but missing
inside a WSL distro is reported correctly. A session you explicitly start with
**Start without prompts** uses that harness's own non-interactive mode; iCode
itself never answers a permission prompt.

## How it works

1. **Enroll a host.** The desktop app starts its embedded local host and, on
   Windows, its managed WSL guest. Add another machine with
   `icode-api enrollment-token` and `icodelet enroll`.
2. **Add a project.** Open an existing checkout, clone a URL, or initialize a
   folder on its first commit.
3. **Create a worktree.** Pick a base ref and branch; the host creates the
   checkout and records it.
4. **Start a session.** Choose a harness and either the machine configuration
   or a provider. The harness runs in a real PTY inside that worktree.
5. **Review.** Watch the session row, open Changes, Files, or History in the
   inspector, and stage or send the diff where you want it. A change is only
   final when you commit it.
6. **Close safely.** Quit the app and the agents keep running; reopen and
   reattach. Remove worktrees and sessions only after the preview names what
   would be lost.

> **iCode is the environment, not the agent.** It does not call model APIs and
> does not answer permission prompts. Your harness keeps its TUI, credentials,
> and prompts; you keep the decisions.

## Community & support

- **Issues:** [github.com/icodehq/icode-workbench/issues](https://github.com/icodehq/icode-workbench/issues)
- **Contributing:** [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)
- **Code of Conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **Security:** [SECURITY.md](SECURITY.md)
- **Translations:** [TRANSLATIONS.md](TRANSLATIONS.md)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Privacy:** [PRIVACY.md](PRIVACY.md)

## Developing

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) for prerequisites,
repository layout, CI, packaging, and the versioning convention.

Before sending a change:

```bash
pnpm typecheck:web && pnpm test:web && pnpm build:web
pnpm typecheck:renderer && pnpm build:renderer
(cd server && go test ./...)
```

<details>
<summary><strong>Engineering deep dive</strong></summary>

### Repository layout

| Path | Responsibility |
|---|---|
| `desktop/` | Electron shell: windows, embedded runtime, updater, packaging |
| `desktop/renderer` | Desktop workbench UI: hosts, worktrees, sessions, tabs, inspector |
| `web/` | Web workbench client served by `icode-api` |
| `server/` | Go host (`icodelet`) and API (`icode-api`): PTYs, Git, files, sessions |
| `shared/` | Shared UI, typed client API, terminal, and i18n code |
| `resources/build` | Installer icons and signing entitlements |
| `tests/release` | Packaged-update end-to-end scripts |

### Hosts and the API

`icode-api` is the only ingress every client uses. It owns accounts, sessions,
providers, and the host registry, and forwards workspace and session RPCs over a
TLS websocket to each enrolled `icodelet`. A single machine can run both: the
desktop app embeds them, and the standalone servers use the same binaries and
data model.

`icodelet` owns terminal truth. Each session is a real PTY plus a headless
terminal emulator; attaching returns a serialized snapshot with dimensions,
cursor, alternate-screen state, and bounded scrollback. Writes, resizes, data,
and exits carry both the durable session ID and a PTY incarnation, so a stale
handle cannot touch a restarted process. The managed WSL guest runs the same
host inside the distribution and is reached through a relay.

State is SQLite per host: repositories, worktrees, sessions, attention
acknowledgements, and schema migrations. The API's own database holds accounts
and provider metadata. There is no shared cloud database.

### Git and worktrees

Worktrees are first-class rows. The primary checkout is registered as
`kind=primary`; managed worktrees are created on their own branches. Git
operations run through the host, with bounded time budgets for reads, mutations,
network, and fetch. A worktree with sessions cannot be removed until those
sessions are stopped; removal with `removeSessions` stops live sessions, deletes
their records, and then removes the checkout. The branch is kept unless deletion
is explicitly requested.

### Activity

Claude Code gets an app-owned `--settings` overlay with HTTP hooks; OpenCode
gets an app-owned TUI plugin through `OPENCODE_TUI_CONFIG`; Codex and Pi emit
OSC 7501 program status natively. A ptyx output observer reads OSC 7501 and
terminal titles without altering output, and answers the capability probe.
Events from an old incarnation are rejected, stale events are dropped, and
duplicate deliveries are idempotent. Activity is in memory and is never
persisted; a host restart resets it to `unknown`.

### Security model

- The renderer is sandboxed with context isolation and Node disabled. The preload
  exposes named operations only.
- The API authenticates users, issues sessions and CSRF tokens, and enforces
  admin/member roles. Host connections use a host token and TLS; enrollment
  tokens are one-time.
- Provider secrets stay on the host or the API as configured; they are never
  logged and never sent to the renderer beyond the fields the UI needs.
- The bot/assistant control plane from the pre-rewrite app is **not** part of
  this release: there is no model-facing shell, control socket, or automatic
  review/merge.
- Claude Code sessions always start with
  `--dangerously-skip-permissions`; this is not configurable. For Codex,
  OpenCode, and Pi, an explicit **Start without prompts** session uses that
  harness's own non-interactive mode. iCode never clicks through a permission
  prompt.

</details>

## Status

iCode Workbench is in active development and iterating quickly. Features,
storage schemas, and packaging may change between releases. Use normal Git
hygiene on real work, and check the [changelog](CHANGELOG.md) before upgrading;
every user-visible change is recorded there.

## Star History

<p align="center">
  <a href="https://www.star-history.com/?repos=icodehq%2Ficode-workbench&type=date&legend=top-left">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&theme=dark&legend=top-left" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&legend=top-left" />
      <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&legend=top-left" />
    </picture>
  </a>
</p>
