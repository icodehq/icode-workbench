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
  <img src=".github/assets/branding/banner.png" alt="iCode Workbench — Run a fleet of agents. Keep the judgment. The open-source agent development environment for Claude Code, Codex, OpenCode, and Pi, with the desktop workbench and mobile companion." width="100%" />
</p>

<p align="center">
  <strong>Run a fleet of agents. Keep the judgment.</strong><br/>
  The open-source, cross-platform agent development environment for Claude Code, Codex, OpenCode, and Pi.<br/>
  Windows, Linux (including WSL2/WSLg), and macOS — local, WSL, and remote hosts
  in one workbench, with real terminals, Git worktrees, review in place, and a
  preview mobile companion for approvals on the go.
</p>

<p align="center">
  <a href="https://github.com/icodehq/icode-workbench/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/icodehq/icode-workbench?style=flat&color=08C"></a>
  <a href="https://github.com/icodehq/icode-workbench/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/icodehq/icode-workbench/total?style=flat&color=08C"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/icodehq/icode-workbench?style=flat&color=08C"></a>
  <img alt="Harnesses: Claude Code, Codex, OpenCode, Pi" src="https://img.shields.io/badge/harnesses-4-08C?style=flat">
  <img alt="Platforms: Windows, Linux, macOS" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-08C?style=flat">
  <img alt="Mobile: preview" src="https://img.shields.io/badge/mobile-preview-08C?style=flat">
  <img alt="Telemetry: none" src="https://img.shields.io/badge/telemetry-none-08C?style=flat">
  <img alt="Version: v0.105.0" src="https://img.shields.io/badge/version-v0.105.0-08C?style=flat">
  <img alt="Pre-1.0" src="https://img.shields.io/badge/status-pre--1.0-orange?style=flat">
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/mobile/"><strong>Mobile</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/guides/"><strong>Guides</strong></a> &nbsp;·&nbsp;
  <a href="#features"><strong>Features</strong></a> &nbsp;·&nbsp;
  <a href="#supported-harnesses"><strong>Harnesses</strong></a> &nbsp;·&nbsp;
  <a href="#install"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#architecture"><strong>Architecture</strong></a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><strong>Changelog</strong></a>
</p>

<p align="center">
  <sub><strong>Also from iCode</strong></sub><br/>
  <a href="https://github.com/icodehq/icode-dive">
    <strong>iCode Dive</strong>
  </a> — Say it. Dive does it. The open-source, voice-first computer-use harness.<br/>
  <a href="https://github.com/icodehq/icode-agent">
    <strong>iCode Agent</strong>
  </a> — The terminal coding agent that won't burn your context window.
</p>

<p align="center">
  <img src=".github/assets/workbench-048-review.png" alt="The iCode Workbench with a host tree, a worktree's sessions in the sidebar, a source diff in the center, and the Changes inspector on the right" width="960" />
</p>

<p align="center">
  <sub>A worktree's sessions in the sidebar, the diff under review, and Changes in the inspector.</sub>
</p>

## Download

Download the latest desktop installer from the
[GitHub Releases page](https://github.com/icodehq/icode-workbench/releases/latest)
or [the website](https://icodehq.vercel.app/workbench/#install).
CI builds each release from its tagged commit.

| Platform | Installer |
|---|---|
| **Windows x64** | NSIS installer (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg or zip |

Release builds sign when the CI signing credentials are configured; unsigned
builds still produce installers, and Windows SmartScreen or macOS Gatekeeper
will warn on first launch. On macOS, right-click the app and choose **Open** to
allow it. Android and iOS preview builds are covered under
[Mobile companion install](#mobile-companion-install-preview).

## Quick start

1. **Install iCode Workbench** for Windows, Linux or macOS from the download above.
   Optional: pair the preview mobile companion for approvals on the go.
2. **Make sure a supported harness is available** on `PATH` — Claude Code,
   Codex, OpenCode or Pi. Workbench runs the harness itself; it does not provide
   model API keys or replace your harness's credentials.
3. **Open a repository** in Workbench and create or choose a Git worktree.
4. **Start a session or task** in that worktree and pick your harness.
   Isolated sessions run on their own branch in their own worktree.
5. **Work and review in place.** Use the real terminal, inspect Changes, Files
   and History, and accept, reject or request changes without leaving the
   workbench. Mobile preview can carry approvals while you are away.

New to multi-agent workflows? See the [Start here](#start-here) guides and the
[Product tour](#product-tour) below.

## Voice-first front door: iCode Dive

[iCode Dive](https://github.com/icodehq/icode-dive) is the voice-first
computer-use harness and Orb for coding agents. Speak to your screen, let Dive
capture the visuals and ground the prompt, confirm by voice, then hand the task
to your coding agent. Workbench is the control room where the fleet runs and
where you keep the final review.

- **See and speak:** active-window capture, policy checks, approvals, Confirm
  Pill and voice I/O.
- **Hand off with context:** the Orb turns rough speech into a grounded prompt
  with captured visuals for Claude Code, Codex, OpenCode, Pi and other coding
  agents.
- **Separate products, same philosophy:** both are Apache-2.0, local-first and
  telemetry-free. Each works on its own; together they cover voice-first
  capture through fleet review.

[Download Dive](https://github.com/icodehq/icode-dive/releases/latest) ·
[Quick start](https://github.com/icodehq/icode-dive#quick-start) ·
[GitHub](https://github.com/icodehq/icode-dive)

## What is iCode Workbench?

**Run a fleet of agents. Keep the judgment.** iCode Workbench is an
open-source agent development environment (ADE) that runs the CLI coding
agents you already use — Claude Code, Codex, OpenCode, and Pi — as themselves,
inside isolated Git worktrees, across every machine you work on.

Open a repository, create a worktree on its own branch, and start one or more
real harness sessions inside it. Each session is the agent's own TUI in a real
PTY: it keeps its credentials, its prompts, and its terminal behavior. iCode
adds the environment around it — one host tree for local, WSL, and remote
machines; persistent terminals that outlive the window; a worktree-scoped
inspector for Changes, Files, and History; a real editor and previews in the
same checkout; and attention signals that come from the harness instead of
screen scraping.

**Status: v0.105.0.** The desktop app is the primary client and runs on Windows,
Linux (including WSL2/WSLg), and macOS x64/arm64. **iCode Mobile
(preview)** adds a native Expo companion for Android and iOS for paired desktops: live attention
across hosts, inline permission and question approvals, native session chat,
and a host-delivered workbench shell for Terminal, Changes, and Files. The
mobile app is in preview: CI builds Android APK/AAB and an unsigned iOS device
build; signed store builds require release signing credentials. See
[Mobile companion](#mobile-companion-preview) and [Known limitations](#known-limitations).

**iCode is the environment, not the agent.** It does not call model APIs and
does not replace the harness with a chat reimplementation. Your harness keeps
its TUI, credentials, and prompts; you keep the decisions.

## Why iCode Workbench?

- **Cross-platform desktop, one host tree.** iCode Workbench runs natively on
  Windows, Linux (including WSL2/WSLg), and macOS x64/arm64. A local host, a
  managed WSL guest, and other machines enrolled with `icodelet` share one
  sidebar. Sessions run where the code lives; the app does not care which
  platform that is.
- **Worktrees are the unit of work.** Each repository has its primary checkout
  plus any number of managed Git worktrees on their own branches. Sessions,
  files, diffs, and history are scoped to the worktree you opened, so parallel
  work never edits the same checkout.
- **Real terminals, not a chat reimplementation.** Each session is the harness's
  own TUI in a real PTY, with scrollback, colors, links, and permission prompts
  intact. A detached host owns the process, so closing the window or quitting
  the app does not stop an agent.
- **Review where the agent worked.** The inspector holds Changes, Files, and
  History for the active worktree. A persistent **Notes** shelf appears at the
  top of Changes whenever threads exist, while line-anchored comments stay
  inline in diffs. Collect a pending review across files and send one Request
  changes prompt to a live agent session in the same worktree; threads stay as
  Pending, Sent, Resolved, or Outdated for re-review. Diffs open as center tabs
  beside the terminal; stage, unstage, discard, commit, amend, pull, push,
  publish, and resolve conflicts without leaving the workbench.
- **A real editor and previews in the same checkout.** Monaco edits files in
  place; Markdown, HTML Design Mode, CSV, Office, PDF, images, audio, and video
  preview without opening another app. Nothing is a mockup of the file viewer
  next door.
- **Attention without scraping.** Claude Code hooks, OpenCode's managed TUI
  plugin, and native OSC 7501 status from Codex and Pi feed the session row and
  the needs-attention list. Activity never changes process state, and a restart
  resets it instead of showing stale work.
- **Approvals when you are away from the desk.** The mobile companion mirrors
  the same attention rules into an Inbox, lets you answer permissions and
  questions inline, and carries a chat, Terminal, Changes, and Files surface
  over a certificate-pinned connection.
- **Local-first, self-hosted.** State lives in SQLite on each host. There is no
  hosted service, no telemetry, and no model API call from iCode — your harness
  keeps its credentials and talks to the endpoint you configured.
- **Desktop and remote hosts, same data.** The desktop app embeds the host and
  API. The same Go servers can run standalone for remote hosts, and all clients
  share the host's durable state.

## Product tour

<p align="center">
  <img src=".github/assets/workbench-048-files.png" alt="The Files inspector and Monaco open on a TypeScript module in the worktree, beside a diff tab; the editor toolbar shows Blame, History, Save, and Copy path" width="960" />
</p>

<p align="center">
  <sub>Files and Monaco in the same worktree, with the diff one tab away.</sub>
</p>

<p align="center">
  <img src=".github/assets/mobile-inbox.png" alt="iCode Mobile preview: the Inbox with needs-you-now approval and question cards, Working now, and Done rows" width="280" />
  &nbsp;&nbsp;&nbsp;
  <img src=".github/assets/mobile-session.png" alt="iCode Mobile preview: a session chat with an inline needs-your-input approval card for running the checkout tests" width="280" />
</p>

<p align="center">
  <sub>iCode Mobile preview: the attention Inbox and an inline approval inside a session. Captured from the web preview demo desktop.</sub>
</p>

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
- **Managed worktrees** — create one on a new branch from any base ref, including
  local and remote branches from a searchable list. Each worktree is a workspace
  with its own tab strip.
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
a slow UI from blocking the agent. Links in terminal output are clickable:
HTTP(S) URLs, OSC 8 hyperlinks, and verified worktree file paths open through a
compact action popover, with Cmd/Ctrl-click opening directly and file paths
jumping to their line in the editor.

### Review in place

The persistent inspector is scoped to the active worktree:

- **Changes** — status, staged/unstaged groups, per-file additions and deletions,
  thread count badges, a commit composer with amend, and operations for fetch,
  pull, push, publish, merge, and conflicted merges. Checkout state is reported
  as it is, including in-progress operations.
  - **Notes shelf** — appears above the file list whenever the worktree has
    review threads, independent of any closable editor tab. It groups open
    threads by file, folds Resolved and Outdated threads, copies or clears
    notes, and hosts **Finish review → Request changes** for a chosen live
    agent session in the worktree. Chat sessions queue while busy; terminal
    agents receive a bracketed-paste submission when idle. Threads persist as
    Pending, Sent, Outdated, or Resolved for re-review.
  - **Inline review + All changes** — line-anchored threads stay on diff lines
    with the ReviewBar notes index, while **All changes** stacks every changed
    file with per-file Viewed markers that reset when a file's diff changes.
    Closing All changes keeps every thread and the Notes shelf intact.
- **Files** — a live worktree tree with inline filtering, compact single-child
  folder chains, name/type/modified sorting, folder scope breadcrumbs, ignored
  and dotfile toggles, paged folders, and remembered tree state. Copy files to
  the system clipboard for Explorer/Finder or paste copied files in with
  Ctrl/Cmd+V, sharing the same upload progress, cancel, retry, and undo flow as
  drag-and-drop on local, WSL, and remote hosts. Create,
  rename, duplicate, move, trash, restore,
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
capped at 64 MiB and never run macros; other binaries offer Open externally,
Save a copy, or Download.

Audio and video files (mp3, wav, m4a, aac, ogg/oga, flac, opus, mp4/m4v, mov,
webm) play in place with native controls. Media streams by HTTP range, so
seeking is immediate and large recordings are never copied whole; volume,
position, and playback speed are remembered per preview tab. Codec support
follows the Electron runtime, and unsupported files keep the same
Open externally / Save a copy / Download fallbacks.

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

### Mobile companion (preview)

The `mobile/` app is an Expo React Native companion for paired desktops. It is
a native client, not a shrunken web page:

- **Pair once with a pinned key.** Enable **Settings → Mobile** on the desktop;
  it starts a separate TLS mobile listener (off by default; the admin API stays
  loopback-only) and shows a one-time QR code. The phone proves possession of
  an Ed25519 device key, pins the desktop certificate, and stores its scoped
  device token in Keychain / Android Keystore.
- **Inbox across hosts.** The same attention rules as the desktop collect
  needs-permission, needs-answer, working, finished, failed, and dismissed
  states across every paired desktop. Permission and question requests can be
  answered inline; terminal items swipe to dismiss.
- **Native session chat.** Streaming transcripts, collapsible reasoning and tool
  rows, green/red file-edit diff cards, inline request cards, queued prompts
  with steer/send-now/remove and pause/resume, stop, attachments, `@` file
  mentions, and `/` commands.
- **Host-delivered workbench shell.** Terminal, Changes, and Files open in a
  hardened WebView (or sandboxed iframe in web preview). The host serves one
  versioned single-file bundle at `GET /m/v1/shell`; `fetch` and `WebSocket`
  calls are bridged back through the pinned transport and a read-only allowlist
  scoped to the active worktree and session terminal. Changes shows git status
  and unified diffs; Files browses and previews; Terminal reuses the shared
  `TerminalPane` with a native key rail.
- **Preview availability.** CI builds an Android APK/AAB and an unsigned iOS
  device app; signed store builds require release signing credentials. Android
  builds are **GMS-free** — no Google Play Services, Firebase, or ML Kit: QR
  scanning uses ZXing, local notifications use a small native module, and CI
  rejects APKs that contain Google Android components. This keeps Huawei/EMUI,
  AOSP, and de-Googled phones working. Pairing is LAN-first, local notifications
  are foreground-only, there is no remote relay yet, and the web shell is
  read-only (no stage, commit, or edit actions).

### Providers, or the machine's own login

A session without a provider runs on the host machine's own CLI configuration —
its login, settings, and environment — exactly as the CLI would. A provider is an
explicit per-session override with a model endpoint and key, managed in Settings.
Provider-backed sessions whose provider was removed fail with a clear message
instead of a generic host error.

### Desktop and standalone servers

The desktop app embeds `icode-api` and `icodelet`, adds native window chrome,
language and appearance settings, update controls, and packaging. The same Go
servers can run standalone for remote hosts; all clients go through the API and
share the host's durable state.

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
itself never answers a permission prompt. Claude Code terminal sessions start
with their bypass flag; see [Security model](#security-model).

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
7. **Step away.** Pair the mobile companion from **Settings → Mobile** to follow
   attention, answer approvals, chat, or open the read-only workbench shell from
   the phone.

> **iCode is the environment, not the agent.** It does not call model APIs and
> does not answer permission prompts. Your harness keeps its TUI, credentials,
> and prompts; you keep the decisions.

## Privacy by default

iCode is local-first. The app itself collects **no analytics, no telemetry, no
usage events, no account or install IDs, and no device IDs**. Prompts, code,
file paths, and conversation IDs never leave your machine through iCode.

| Call | When | What leaves | Where |
|---|---|---|---|
| Update check | On launch, then every six hours | App version and platform in a standard update request | GitHub Releases |
| Agent CLI | When you run a harness | Whatever that CLI sends to its vendor and the endpoint you configured | Your CLI's vendor / your provider |
| Git | When you fetch, pull, or push | Repository data | The remote you configured |
| Mobile pairing and mobile app | When you pair a phone or use the mobile app | Session, worktree, and workspace data needed for the screen you opened | Your paired desktop, over the configured LAN/TLS endpoint |
| Diagnostics | Only when you choose to copy or export | Exactly what the view shows | Wherever you send it |

The Go host and API store state in SQLite on the machines you enroll. There is no
iCode cloud in the data path. Mobile pairing and session traffic go directly to
the desktop's mobile listener; there is no relay service.

**Verify it:** [PRIVACY.md](PRIVACY.md) lists every outbound call;
`scripts/audit-telemetry.sh` runs in CI and fails if an analytics SDK or endpoint
is ever added.

**Policy:** iCode will never add telemetry. If that ever changes, it will be
opt-in, off by default, and announced in the changelog.

## Architecture

The desktop app is a thin Electron shell. All runtime logic lives in two Go
servers — `icode-api` as the single ingress, and `icodelet` on each host — and
the mobile companion is another client of the same API.

```text
Desktop window (Electron + React renderer)
  hosts · worktrees · sessions · terminal · review · editor
                         │
                         │ HTTPS / WSS (loopback admin session + CSRF)
                         ▼
                    icode-api
  accounts · providers · host registry · mobile gateway (/m/v1)
                         │
                         │ host token + TLS WebSocket (JSON-RPC)
                         ▼
                     icodelet  (one per host)
  PTYs · terminal snapshot · Git · files · sessions · SQLite
                         ▲
                         │ pinned HTTPS / WSS (/m/v1), device token
                         │
                  iCode Mobile (Expo)
  Inbox · chat · host-delivered workbench shell (WebView)
```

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
acknowledgements, and schema migrations. The API's own database holds accounts,
provider metadata, paired mobile devices, and migrations. There is no shared
cloud database.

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

### Mobile companion

The mobile gateway is mounted only on its own listener. It exposes pairing
(`POST /m/pair/claim`), device-authenticated `/m/v1` session and read-only
workbench routes, ticket-authenticated event/terminal sockets, and
`GET /m/v1/shell`. Every request requires a scoped `mdt_` device token; admin
routes are never mounted on the mobile listener. Pairing requires an Ed25519
signature over a single-use ticket, and the native transport pins the desktop
certificate for both HTTPS requests and WebSockets.

The host-delivered shell is one versioned HTML document built from
`desktop/renderer/src/mobile-shell`. It runs with no network origin of its own:
`fetch` and `WebSocket` are replaced by a bridge to the native side, which
checks a read-only allowlist for the configured worktree and opens only the
active session's terminal socket. Changes and Files are read-only; Terminal
reuses the shared `TerminalPane`.

### Security model

- The renderer is sandboxed with context isolation and Node disabled. The preload
  exposes named operations only.
- The API authenticates users, issues sessions and CSRF tokens, and enforces
  admin/member roles. Host connections use a host token and TLS; enrollment
  tokens are one-time.
- Provider secrets stay on the host or the API as configured; they are never
  logged and never sent to the renderer beyond the fields the UI needs.
- Mobile devices receive scoped bearer tokens; pairing tickets are single-use
  and short-lived; revoking a device invalidates its token immediately. The
  mobile listener is off by default and serves no admin endpoints.
- The mobile shell bridge enforces a native read-only route allowlist (files,
  file previews, file-index, git status/diff/log/blame/revision, and the active
  terminal socket); shell requests cannot escape the configured worktree.
- The bot/assistant control plane from the pre-rewrite app is **not** part of
  this release: there is no model-facing shell, control socket, or automatic
  review/merge.
- Claude Code terminal sessions always start with
  `--dangerously-skip-permissions`; this is not configurable. For Codex,
  OpenCode, and Pi, an explicit **Start without prompts** session uses that
  harness's own non-interactive mode. iCode never clicks through a permission
  prompt. Chat sessions use the harness's structured permission modes and
  surface permission and question requests in the transcript and Inbox.

## Install

Download the latest desktop installer from the
[Releases page](https://github.com/icodehq/icode-workbench/releases/latest).
CI builds each release from its tagged commit.

| Platform | Artifacts |
|---|---|
| **Windows x64** | NSIS installer (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg or zip |
| **Android (preview)** | APK + AAB CI artifacts (`mobile-android`) |
| **iOS (preview)** | Signed `.ipa` when Apple signing secrets are configured; otherwise an unsigned device app zip for verification |

Release builds sign when the CI signing credentials are configured; unsigned
builds still produce installers, and Windows SmartScreen or macOS Gatekeeper
will warn on first launch. On macOS, right-click the app and choose **Open** to
allow it. Android preview builds are debug-signed until `ANDROID_KEYSTORE_*`
secrets are configured.

The desktop app is a thin Electron shell around the same Go host and API the
standalone servers expose. Settings → Updates checks for a new release,
downloads it in the background, and installs it on request. On Windows the
update runs silently and relaunches iCode; on macOS and Linux it replaces the
app in place.

iCode is pre-1.0. Features and storage schemas may still change between
releases; the [changelog](CHANGELOG.md) records every user-visible change.

### Mobile companion install (preview)

1. **On the desktop:** open **Settings → Mobile**, enable mobile access, and
   show the pairing QR code (or paste the pairing payload).
2. **On the phone:** use a native development build (`pnpm ios` or
   `pnpm android` from `mobile/`), open **Add host**, and scan the QR code.
   The browser web preview is for UI review only and uses an in-memory demo
   desktop.
3. **Back on the desktop:** paired devices appear in **Settings → Mobile** and
   can be renamed or revoked at any time.

Mobile artifacts come from the `Mobile package (Android)` and `Mobile package
(iOS)` CI jobs and attach to releases as described in
[CI and releases](#ci-and-releases). Signed iOS builds need
`IOS_CERTIFICATE_BASE64`, `IOS_CERTIFICATE_PASSWORD`,
`IOS_PROVISIONING_PROFILE_BASE64`, and `IOS_TEAM_ID`; Android release signing
needs `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Without them the jobs still
build installable-debug Android packages and an unsigned iOS device app for
compile verification.

<details>
<summary><strong>Build from source</strong></summary>

**Requirements:** Node 24.x (`.nvmrc` pins 24.15.0), Corepack with pnpm 11.16.0,
Go 1.26, Git, and at least one harness on `PATH`. Linux also needs
`build-essential` and `python3`; macOS needs Xcode Command Line Tools.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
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

Mobile companion from source:

```bash
cd mobile
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test
pnpm web          # React Native Web preview with the in-memory demo desktop
pnpm ios          # native development build (macOS + Xcode)
pnpm android      # native development build (Android Studio / SDK)
```

The native projects are generated by Expo prebuild in CI (`android/` and
`ios/` are not checked in). Rebuild the host-delivered shell embed after
changing `desktop/renderer/src/mobile-shell`:

```bash
(cd desktop/renderer && pnpm run build:mobile-shell)
```

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) for the development flow.

</details>

### CI and releases

<details>
<summary><strong>Workflow details</strong></summary>

`.github/workflows/ci.yml` runs on pushes to `master`, pull requests, manual
dispatch, and via `workflow_call` from the release workflow:

- **Go** — Linux runs `go mod tidy -diff`, `gofmt`, `go vet`, `go test -race
  ./...`, `go build ./cmd/...` and cross-platform `go vet`; Windows runs `go
  vet`, `go test` and `go build`; macOS runs x64 and arm64 with `-race`.
- **Mobile (Expo)** — `pnpm install`, `pnpm typecheck`, and `pnpm test` in
  `mobile/`.
- **Mobile package (Android)** — Expo prebuild, release signing configuration
  when `ANDROID_KEYSTORE_*` secrets exist, and Gradle `assembleRelease
  bundleRelease`. Uploads `mobile-android` (APK + AAB).
- **Mobile package (iOS)** — Expo prebuild, CocoaPods, Xcode 26, and either an
  archive/export signed IPA or an unsigned device build for compile
  verification. Uploads `mobile-ios`.
- **Desktop renderer / shell** — typecheck, unit tests, UI boundary check,
  renderer build, and Node syntax/identity checks for the Electron shell.
- **Desktop packages** — Linux x64 (AppImage, deb, rpm), Windows x64 (NSIS),
  and macOS x64/arm64 (dmg, zip) with packaged smoke checks.
- **Update E2E** — packaged Windows updater test when requested or labeled.

`.github/workflows/release.yml` runs on `v*` tags or manual dispatch of an
existing tag: it checks that the tag matches `desktop/package.json` and root
`package.json`, calls `ci.yml` via `workflow_call`, downloads the desktop and
mobile artifacts, assembles update metadata, and publishes a GitHub Release.
Release notes come from the matching `CHANGELOG.md` section. Android APK/AAB
and any signed iOS IPA are attached; an unsigned iOS build remains a workflow
artifact. Prerelease tags publish as GitHub prereleases.

Signing secrets are optional for CI builds and enable verified release
artifacts: `WINDOWS_CSC_LINK` / `WINDOWS_CSC_KEY_PASSWORD` for Windows,
`MACOS_CSC_LINK` / `MACOS_CSC_KEY_PASSWORD` + `APPLE_*` for macOS,
`ANDROID_KEYSTORE_*` for Android, and `IOS_CERTIFICATE_*` /
`IOS_PROVISIONING_PROFILE_*` / `IOS_TEAM_ID` for iOS.

</details>

## Repository layout

| Path | Responsibility |
|---|---|
| `desktop/` | Electron shell: windows, embedded runtime, updater, packaging |
| `desktop/renderer` | Desktop workbench UI (hosts, worktrees, sessions, tabs, inspector, mobile shell source) |
| `server/` | Go host (`icodelet`) and API (`icode-api`): PTYs, Git, files, sessions, mobile gateway |
| `shared/` | Shared UI, typed client API, terminal, chat store, workbench logic, and i18n |
| `mobile/` | Expo React Native companion app, native transport module, shell bridge, web preview |
| `resources/build` | Installer icons and signing entitlements |
| `tests/release` | Packaged-update end-to-end scripts |
| `.github/workflows` | CI, release, mobile packaging, and telemetry audit workflows |

## Development

Before sending a change:

```bash
pnpm typecheck:renderer && pnpm test:renderer && pnpm build:renderer
(cd server && go test ./...)
(cd mobile && pnpm typecheck && pnpm test)
```

See [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) for prerequisites,
repository layout, CI, packaging, and the versioning convention.

## Roadmap

- **Mobile distribution** — store-ready signing and credentials, remote relay
  and remote push notifications beyond the LAN-first preview, and device
  validation on physical iOS/Android hardware.
- **Mobile workbench write actions** — stage, discard, commit, and file editing
  inside the host-delivered shell while keeping the allowlist explicit.
- **Harness catalog** — promote more CLI agents beyond the four first-class
  harnesses without losing per-harness activity coverage.
- **Signed installers** — signing and notarization for every desktop platform.

## Known limitations

- Four harnesses are first-class: Claude Code, Codex, OpenCode, and Pi. Activity
  detail varies by harness; rows without activity show lifecycle state only.
- iCode Workbench is pre-1.0; storage schemas, features, and packaging may change
  between releases.
- The mobile companion is a preview: pairing is LAN-first, there is no remote
  relay or remote push, notifications are foreground local notifications, and
  Android packages are debug-signed until release signing secrets are set; iOS
  builds are unsigned device apps until Apple signing secrets are set. No app
  store packages are published yet.
- The host-delivered mobile shell is read-only: Terminal, Changes, and Files;
  no stage, commit, discard, or edit actions yet.
- The desktop app and mobile companion are the UI clients; `icode-api` is a
  headless API. The old browser Web client was removed in 0.78.0.
- Claude Code terminal sessions always start with
  `--dangerously-skip-permissions`; chat sessions use structured permission
  modes. Activity is advisory and resets to `unknown` when the host restarts.
- Source Control is worktree-scoped; it does not manage stashes, tags,
  submodules, or arbitrary branch checkouts.

## iCode Workbench compared

iCode Workbench makes a different bet from a broad agent IDE: the worktree is
the unit of work, hosts are first-class, activity comes from the harness, and no
assistant owns the decision.

| | iCode Workbench | Orca (broad agent IDE) |
|---|---|---|
| Best for | Worktrees and review across local, WSL, and remote hosts | A broad agent IDE with chat, terminal, bots, remote, and mobile |
| License | Apache-2.0 | MIT |
| Agents | Four first-class harnesses: Claude Code, Codex, OpenCode, Pi | Any CLI agent; named integrations include Claude Code, Codex, Cursor CLI, Copilot, Gemini, and OpenCode |
| Isolation | Primary checkout plus managed Git worktrees; sessions, files, and diffs are worktree-scoped | One Git worktree per task, with its own terminal and browser tab |
| Review | Changes, Files, History, editor and previews in the worktree; stage, discard, commit, amend, fetch, pull, push, publish, merge, conflicts | Annotated diff review; draft commits and PRs; send review feedback or failed checks back to agents |
| Hosts | Local, managed WSL, and remote hosts enrolled with `icodelet`, in one tree | Remote Orca Servers (beta), SSH worktrees, experimental cloud VMs |
| Mobile | Native Expo companion preview: Inbox, chat, approvals, read-only workbench shell | Native mobile companion apps |
| Pricing | Free; bring your own agent subscriptions | Free; bring your own agent subscriptions; enterprise contact for org features |
| Maturity | Pre-1.0 | 1.4.x public releases |

Guides and comparisons: [Workbench vs Orca](https://icodehq.vercel.app/compare/orca/) ·
[Parallel agents guide](https://icodehq.vercel.app/guides/parallel-agents/) ·
[What is an ADE?](https://icodehq.vercel.app/guides/what-is-an-agent-development-environment/) ·
[Worktrees vs branches](https://icodehq.vercel.app/guides/worktrees-vs-branches/) ·
[Review AI-generated code](https://icodehq.vercel.app/guides/review-ai-generated-code/)

## Documentation

- [Privacy](PRIVACY.md) — every outbound call and the telemetry policy.
- [Changelog](CHANGELOG.md) — user-visible changes for every release.
- [Contributing](.github/CONTRIBUTING.md) — development setup, repository
  layout, CI, packaging, and versioning.
- [Translations](TRANSLATIONS.md) — how localized READMEs and UI catalogs are
  maintained.
- [Mobile README](mobile/README.md) — pairing, pinned transport, the
  host-delivered shell, and mobile CI signing.
- [Security](SECURITY.md) — reporting and security model.
- [Code of Conduct](CODE_OF_CONDUCT.md).
- Website: [icodehq.vercel.app](https://icodehq.vercel.app/)

## Community and support

- **Website:** [icodehq.vercel.app](https://icodehq.vercel.app/)
- **Issues:** [github.com/icodehq/icode-workbench/issues](https://github.com/icodehq/icode-workbench/issues)
- **Contributing:** [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)
- **Code of Conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **Security:** [SECURITY.md](SECURITY.md)
- **Translations:** [TRANSLATIONS.md](TRANSLATIONS.md)
- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Privacy:** [PRIVACY.md](PRIVACY.md)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=icodehq/icode-workbench&v=2)](https://github.com/icodehq/icode-workbench/graphs/contributors)

Thanks to everyone who contributed code, docs, reviews, and issue reports.

## Non-goals

- Replacing the coding agents themselves. iCode runs the harness; it does not
  call model APIs on its own.
- Answering permission prompts for you or merging changes automatically.
- A hosted account service or cloud database in the data path.
- Shipping a browser IDE or a bot/assistant control plane.
- Hidden telemetry or vendor lock-in.

## License

Apache-2.0. See [LICENSE](LICENSE). Third-party components and trademarks are
listed in [NOTICE](NOTICE).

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
