<h1 align="center">
  <a href="https://icodehq.vercel.app/"><img src=".github/assets/logo.svg" alt="iCode Workbench" width="48" valign="middle" /></a> iCode Workbench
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

<h2 align="center">Bots inside your agent workbench.</h2>

<p align="center">
  Open source. Bring your own Claude Code, Codex, OpenCode, Pi, or Antigravity —
  on this computer, in WSL, or on any enrolled host. Add Bots with roles,
  instructions, and private workspaces; put several in a group room with one
  shared timeline and workspace, where they hand work to each other and send
  repository workers that report back. Then review every diff and keep the
  final call.
</p>

<p align="center">
  <a href="https://github.com/icodehq/icode-workbench/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/icodehq/icode-workbench?style=flat&color=08C"></a>
  <a href="https://github.com/icodehq/icode-workbench/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/icodehq/icode-workbench/total?style=flat&color=08C"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/icodehq/icode-workbench?style=flat&color=08C"></a>
  <img alt="Harnesses: Claude Code, Codex, OpenCode, Pi, Antigravity" src="https://img.shields.io/badge/harnesses-5-08C?style=flat">
  <img alt="Platforms: Windows, Linux, macOS" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-08C?style=flat">
  <img alt="Mobile: preview" src="https://img.shields.io/badge/mobile-preview-08C?style=flat">
  <img alt="Telemetry: none" src="https://img.shields.io/badge/telemetry-none-08C?style=flat">
  <img alt="Version: v0.107.5" src="https://img.shields.io/badge/version-v0.107.5-08C?style=flat">
  <img alt="Pre-1.0" src="https://img.shields.io/badge/status-pre--1.0-orange?style=flat">
</p>

<p align="center">
  <a href="#download"><strong>Download</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="#bots-and-group-rooms"><strong>Bots</strong></a> &nbsp;·&nbsp;
  <a href="#features"><strong>Features</strong></a> &nbsp;·&nbsp;
  <a href="#supported-harnesses"><strong>Harnesses</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/mobile/"><strong>Mobile</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/guides/"><strong>Guides</strong></a> &nbsp;·&nbsp;
  <a href="#install"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#architecture"><strong>Architecture</strong></a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><strong>Changelog</strong></a>
</p>

<p align="center">
  <img src=".github/assets/workbench-bots-room.png" alt="iCode Workbench with the Bots sidebar, a group room where two Bot members reply and hand off work beside a repository worker card, and the Items, Members, and Files sidebar" width="960" />
</p>

<p align="center">
  <sub>Bots with their own workspaces and chats, group rooms with shared files and approvals, and repository workers that report back — beside the worktrees, review, editor, and terminals your agents already use.</sub>
</p>

<p align="center">
  <sub><strong>Also from iCode</strong> · <a href="https://github.com/icodehq/icode-dive"><strong>iCode Dive</strong></a> — Say it. Dive does it. The open-source, voice-first computer-use harness. · <a href="https://github.com/icodehq/icode-agent"><strong>iCode Agent</strong></a> — The terminal coding agent that won't burn your context window.</sub>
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

Release builds are unsigned on every platform for now (signing and notarization
are disabled); Windows SmartScreen or macOS Gatekeeper will warn on first
launch. On macOS, right-click the app and choose **Open** to allow it. Android
and iOS preview builds are covered under
[Mobile companion install](#mobile-companion-install-preview).

## Quick start

1. **Install iCode Workbench** for Windows, Linux, or macOS from the download above.
   Optional: pair the preview mobile companion for approvals on the go.
2. **Make sure a supported harness is available** on `PATH` — Claude Code,
   Codex, OpenCode, Pi, or Antigravity. Workbench runs the harness itself; it
   does not provide model API keys or replace your harness's credentials.
3. **Open a repository** in Workbench and create or choose a Git worktree.
4. **Start a session or task** in that worktree and pick your harness.
   Isolated sessions run on their own branch in their own worktree.
5. **Work and review in place.** Use the real terminal, inspect Changes, Files,
   and History, and accept, reject, or request changes without leaving the
   workbench. Mobile preview can carry approvals while you are away.
6. **Bring a team (optional).** Create a Bot with **New bot** (the **+** button
   in the **Bots** sidebar) — it gets its own role, instructions, private
   workspace, and chat — or start a group room with **New group chat**. From Bot
   Chat or a room, a Bot can dispatch repository workers to any connected host
   and report the result back into the conversation.

New to multi-agent workflows? Start with the [Features](#features) below and
[Bots and group rooms](#bots-and-group-rooms).

## Voice-first front door: iCode Dive

[iCode Dive](https://github.com/icodehq/icode-dive) is the voice-first
computer-use harness and Orb for coding agents. Speak to your screen, let Dive
capture the visuals and ground the prompt, confirm by voice, then hand the task
to your coding agent. Workbench is the control room where your agents run and
where you keep the final review.

- **See and speak:** active-window capture, policy checks, approvals, Confirm
  Pill and voice I/O.
- **Hand off with context:** the Orb turns rough speech into a grounded prompt
  with captured visuals for Claude Code, Codex, OpenCode, Pi and other coding
  agents.
- **Separate products, same philosophy:** both are Apache-2.0, local-first and
  telemetry-free. Each works on its own; together they cover voice-first
  capture through final review.

[Download Dive](https://github.com/icodehq/icode-dive/releases/latest) ·
[Quick start](https://github.com/icodehq/icode-dive#quick-start) ·
[GitHub](https://github.com/icodehq/icode-dive)

## What is iCode Workbench?

**Bots inside your agent workbench.** iCode Workbench is an open-source agent
development environment (ADE) that runs the CLI coding agents you already use —
Claude Code, Codex, OpenCode, Pi, and Antigravity — as themselves, inside
isolated Git worktrees, across every machine you work on. It also gives you
Bots: persistent teammates with roles, instructions, private workspaces, and
their own chat; group rooms where several Bots share one timeline and one
workspace and hand work to each other; and repository workers that a Bot can
dispatch to any connected host and report back into the conversation.

Open a repository, create a worktree on its own branch, and start one or more
real harness sessions inside it. Each session is the agent's own TUI in a real
PTY — or a structured Chat session where the harness supports it — and keeps its
credentials, prompts, and terminal behavior. iCode adds the environment around
it: one host tree for local, WSL, and remote machines; persistent terminals
that outlive the window; a worktree-scoped inspector for Changes, Files, and
History; a real editor and previews in the same checkout; Bots and group rooms
that coordinate work across hosts; and attention signals that come from the
harness instead of screen scraping.

**Status: v0.107.5.** The desktop app is the primary client and runs on Windows,
Linux (including WSL2/WSLg), and macOS x64/arm64. **iCode Mobile
(preview)** adds a native Expo companion for Android and iOS for paired desktops: live attention
across hosts, inline permission and question approvals, native session chat,
and a host-delivered workbench shell for Terminal, Changes, and Files. The
mobile app is in preview: CI builds Android APK/AAB and an unsigned iOS device
build; signing is disabled for now. See
[Mobile companion](#mobile-companion-preview) and [Known limitations](#known-limitations).

**iCode is the environment, not the agent.** It does not call model APIs and
does not replace the harness with a chat reimplementation. Your harness keeps
its TUI, credentials, and prompts; you keep the decisions. Bots follow the same
rule: they do not answer your sessions' permission prompts, do not merge
changes on their own, and can allow a repository worker's permission request
only when you turn on **Coordinator approvals** for that Bot (allowing for the
whole session is always yours).

## Why iCode Workbench?

- **Bots and group rooms.** Create persistent teammates with their own identity,
  instructions, private workspace, and chat — then bring several of them into a
  group room where owner posts and member replies share one timeline and one
  workspace. `@` mentions hand work between members with no limit on replies or
  hand-off depth, permission and question requests collect in one approval
  dock, and the room's Files panel shows the shared workspace beside each
  member's own.
- **Workers that report back.** A Bot can dispatch repository work to any
  repository on any connected host with `icodectl worker`. Each worker is a
  normal chat session in its own managed Git worktree; when it finishes, fails,
  or waits for input, its report wakes the Bot chat or room that dispatched it,
  so you keep the final say without babysitting the task.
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
- **Updates that don't drop sessions.** A detached per-user runtime manager and
  versioned session daemons keep PTYs, chat bridges, and harness processes alive
  across routine updates and host restarts; only an explicit **Stop & Quit**
  ends sessions.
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
  the needs-attention list; Antigravity reports lifecycle state in terminal
  sessions and streams structured chat turns over `agy acp`. Activity never
  changes process state, and a restart resets it instead of showing stale work.
- **Approvals when you are away from the desk.** The mobile companion mirrors
  the same attention rules into an Inbox, lets you answer permissions and
  questions inline, and carries a chat, Terminal, Changes, and Files surface
  over a certificate-pinned connection.
- **Local-first, self-hosted.** State lives locally on each host. There is no
  hosted service, no telemetry, and no model API call from iCode — your harness
  keeps its credentials and talks to the endpoint you configured.
- **Desktop and remote hosts, same data.** The desktop app embeds the host and
  API. The same Go servers can run standalone for remote hosts, and all clients
  share the host's durable state.

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Bots &amp; group rooms

Ask a Bot in plain language, or put several in a group room. Every Bot has its
own role, instructions, private workspace, and chat; rooms share one timeline
and one workspace, with `@` hand-offs, a shared approval dock, and repository
workers that report back. A supervisor Bot you explicitly grant **Can manage
bots** can recruit and manage other Bots and rooms through `icodectl`.

[How Bots work ↓](#bots-and-group-rooms)

</td>
<td width="50%">

  <img src=".github/assets/workbench-bots-room.png" alt="A group room in iCode Workbench with several Bot members: an owner post, member replies, a worker card, and the Items, Members, and Files sidebar" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worktrees &amp; sessions

Open a repository, cut a worktree on its own branch, and run real harness
sessions inside it — as many in parallel as you need. Sessions run in real PTYs
(or structured chat) where the code lives, on local, WSL, or remote hosts.

[Worktrees and sessions ↓](#projects-worktrees-and-sessions)

</td>
<td width="50%">

  <img src=".github/assets/workbench-worktrees.png" alt="A worktree on its own branch with several live harness sessions in the sidebar and a terminal in the center" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Review in place

Review the diff beside the terminal, anchor notes to exact lines, and send one
Request changes prompt to a live session in the same worktree. Stage, unstage,
commit, amend, pull, push, and resolve conflicts without leaving the workbench.

[Review in place ↓](#review-in-place)

</td>
<td width="50%">

  <img src=".github/assets/workbench-review.png" alt="iCode Workbench with a source diff in the center and the Changes inspector with the Notes shelf on the right" width="100%" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### A terminal that outlives the window

A detached host owns every PTY, so closing the window, switching tabs, or
updating iCode does not stop an agent. Reopen and reattach to the same running
process with its scrollback intact.

[Persistent terminals ↓](#a-terminal-that-outlives-the-window)

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### A real editor &amp; previews

Monaco edits files in place. Markdown, HTML Design Mode, CSV, Office, PDF,
images, audio, and video preview without opening another app — all in the same
checkout the agents work in.

[Editor and previews ↓](#a-real-editor-in-the-same-checkout)

</td>
<td width="50%">

  <img src=".github/assets/workbench-editor.png" alt="The Files inspector and Monaco open on a TypeScript module, with a rendered README preview tab open beside it in the tab strip" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Every host in one tree

This computer, a managed WSL guest, and other machines enrolled with
`icodelet` share one sidebar. Sessions run where the code lives; the app does
not care which platform that is.

[Hosts ↓](#one-workbench-every-host)

</td>
<td width="50%">

  <img src=".github/assets/workbench-hosts.png" alt="The sidebar showing a local host and a remote host enrolled with icodelet, with their projects, worktrees, and sessions" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Mobile companion (preview)

Pair a phone to follow attention across hosts, answer permission and question
requests inline, chat natively, and open the host-delivered Terminal, Changes,
and Files view over a pinned LAN connection — Changes and Files are read-only,
and Terminal attaches to the active session.

[Mobile companion ↓](#mobile-companion-preview)

</td>
<td width="50%">

  <img src=".github/assets/mobile-inbox.png" alt="iCode Mobile preview: the Inbox with needs-you-now approval and question cards, Working now, and Done rows" width="320" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### Providers, or your own login

Run a session on the machine's own CLI login and settings, exactly as the CLI
would — or override it with a provider for that session. Provider secrets stay
on the host or API and never reach the window.

[Providers ↓](#providers-or-the-machines-own-login)

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Five first-class harnesses

Claude Code, Codex, OpenCode, Pi, and Antigravity run as themselves — the real
TUI with resume, or structured chat through each harness's bridge adapter;
permission modes, activity signals where the harness reports them, and
detection per host.

[Supported harnesses ↓](#supported-harnesses)

</td>
<td width="50%">

  <img src=".github/assets/workbench-harnesses.png" alt="The new-session dialog with the Agent list open, showing Claude Code, Codex, OpenCode, Pi, and Antigravity available on this host" width="100%" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### Attention you can act on

Session rows show Working, Needs you, Needs permission, Finished, Stopped, or
Failed from harness hooks, OSC 7501, and managed plugins — never by scraping the
screen. One Attention list collects what needs you across projects.

[Attention ↓](#attention-you-can-act-on)

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### Updates that don't drop sessions

A detached runtime manager and versioned session daemons keep terminals, chat
bridges, and harness processes alive across routine updates and host restarts.
Only an explicit Stop &amp; Quit ends sessions.

[Updates ↓](#updates-in-the-app-without-losing-sessions)

</td>
</tr>
</table>

**Also in the box:**

- **[Bot management from the CLI (`icodectl`)](#bot-management-from-the-cli-icodectl)**: a supervisor Bot recruits and updates Bots, creates and manages rooms, posts, and answers member questions — within owner-set sub-Bot and depth limits and an audit log; every Bot can dispatch repository workers.
- **[Hand-offs with no limit](#group-rooms)**: Bots can `@` each other to hand work over; mentions and hand-offs are always scheduled, with no limit on replies per post, replies per member, or hand-off depth.
- **[Shared workspace & file index](#shared-workspace-files-and-approvals)**: every room gets a shared workspace on its host; the Files panel shows the shared workspace and each member's own, with writer-aware links and inline media previews.
- **[Prompt Sprite identity](#bots)**: 12 terminal-glyph characters × 6 matte accents with deterministic defaults, a flat picker, and identity kept in sync across sidebar rows, reply headers, member lists, and group marks.
- **Image paste in Bot and group chats**: paste a screenshot straight into Bot Chat or a room; it persists with the post and renders inline.
- **[Approvals on the go](#mobile-companion-preview)**: the mobile Inbox mirrors needs-you requests across paired desktops, with inline answers; terminal items swipe to dismiss.
- **[Notes shelf → Request changes](#review-in-place)**: collect diff-anchored notes and send one review prompt to a live session in the same worktree; threads stay as Pending, Sent, Outdated, or Resolved.
- **[Rich previews](#a-real-editor-in-the-same-checkout)**: HTML Design Mode, Markdown with KaTeX and Mermaid, CSV with inline cell editing, Office viewers, PDF, and streaming audio/video.
- **Drag-and-drop uploads**: drag files or folders from the OS into a worktree, with chunked upload, progress, cancel, retry, and one-step undo.
- **Persistent terminals**: the detached host owns the PTYs; sessions survive window close, host restarts, and routine updates.
- **Local, WSL, and remote hosts**: enroll more machines with `icodelet` and see them in one sidebar.
- **Open source, no telemetry**: Apache-2.0, local-first; [PRIVACY.md](PRIVACY.md) lists every outbound call and CI blocks analytics SDKs.
- **And many, many more**: we ship often, so the [changelog](CHANGELOG.md) is the real feature list.

## Bots and group rooms

Bots are persistent teammates inside Workbench. Each Bot has its own identity,
instructions, harness settings, private workspace, and chat. Bring several Bots
together in a group room and they share one timeline and one workspace: you
post, Bots reply, and Bots can hand work to each other with `@` mentions. When
a Bot needs code changed, it can dispatch repository workers to any connected
host and report the result back into the conversation.

### Bots

A Bot is a teammate on a host with its own private workspace folder, separate
from project worktrees. It runs on the host that owns its workspace, with a
harness, provider, model, permission mode, and operating instructions that you
choose in **Bot settings**. Instructions are appended to the agent's system
prompt when the harness supports it. Model and instructions from Bot settings
apply to new chats; each chat keeps the model it started with.

- **Identity** — every Bot gets a Prompt Sprite (one of 12 terminal-glyph
  characters with one of six matte accents), plus a name and a role. New Bot
  suggests a deterministic sprite; you can pick another in the sprite picker,
  and the same sprite follows the Bot across sidebar rows, reply headers,
  member lists, and group marks.
- **Home chat** — each Bot opens into Bot Chat, with the Bot's identity header
  and its **Activity** and **Files** panels. Stop or Resume from the workspace header or
  the sidebar row. Switching a Bot to another harness asks first, then stops
  and archives the current chat and starts a fresh one on the new harness;
  existing group-room seats keep the harness they already use.
- **Private workspace** — the Bot's files live in a dedicated workspace folder
  on its host. Browse and preview them in the **Files** panel; images, audio,
  and video stream in place.
- **Bots sidebar** — Bots and group rooms live in the **Bots** section of the
  sidebar with live status, one level of folders (name, icon, folding, and
  aggregated status dots), drag-and-drop ordering, and row menus.

### Bot Chat

Open a Bot to talk with it directly. Bot Chat and worktree Chat share the same
transcript, composer, attachments, `@` mentions, request cards, queue controls,
background-task dock, and file viewers; a Bot adds its identity header,
**Activity** and **Files** panels, and worker cards.

- Turns stream reasoning, tool calls, edits, and subagent rows; permission
  requests and questions appear inline and leave durable receipts in the dock.
- The composer supports attachments, image paste, `@` mention picking, and
  queued prompts with **Steer**, **Send now**, edit, delete, and pause/resume.
- Every Bot chat has the `icodectl` command line available through the
  `ICODE_CLI_COMMAND` environment variable, plus a short usage guide, so you
  can ask a Bot to dispatch coding work in plain language. Only a Bot you
  explicitly grant **Can manage bots** also gets the Bot and room management
  commands.

### Group rooms

A group room is one shared conversation with Bot members. Owner posts and
member replies live on one timeline; each member has one seat session in the
room, and every turn runs on that member's own harness, provider, model, and
permission mode. A room can include Bots from other connected hosts, but needs
at least one member on the room's host.

- **Who replies** — choose a **Coordinator** (the default replier when a post
  mentions no one), **All bots**, or **Only when mentioned**. The composer
  shows the live audience and `@` picks; a quoted reply addresses the quoted
  member automatically.
- **Hand-offs** — any member can `@` another member to hand work over.
  Mentions and hand-offs are always scheduled; there is no limit on replies
  per post, replies per member per post, or hand-off depth.
- **Commands** — a post that is `/compact [instructions]`, optionally preceded
  by `@member` mentions, sends a compact command to those members; words after
  the command steer the summary.
- **Queue and stop** — stop a member to cancel its active turns while its
  queued turns stay paused; stop the room to cancel active turns while queued
  turns are kept, and new posts can still be added. Resume delivers queued
  turns without losing history.
- **Approvals** — permission requests and questions from members collect in a
  multi-member approval dock with a member switcher; answers go straight to
  the host and leave a durable receipt.

### Shared workspace, files, and approvals

Every room gets a shared workspace folder on the room host. The right sidebar
has three tabs:

- **Items** — needs-you requests, workers, background tasks, and recent
  activity, with member filters.
- **Members** — member sprites, roles, presence, coordinator selection, and
  **Stop member**.
- **Files** — the shared workspace and each member's own workspace, with
  writer-aware links; images, audio, and video preview in place.

The room header shows the room mark (up to three member sprites between `{ }`),
status, and the reply mode. Repository workers dispatched from the room appear
as cards under the turn that started them (and in the room's worker strip), and
follow-up reports wake the room.

### Repository workers

A Bot can hand coding work to a repository worker instead of editing files
itself. Workers are normal chat sessions in their own managed Git worktrees,
running with the Bot's harness, provider, model, and permission mode.

- `worker start` runs a task on any repository on any connected host. Give it a
  complete brief; the worker works in a new worktree (or an existing one with
  `--worktree`), on a readable `icode/<title-slug>` branch by default.
- Up to four workers can be active per Bot. `worker list`, `show`, `read`,
  `send`, `stop`, and `cleanup` follow up or finish them; follow-ups resume the
  same session and worktree. `worker answer`, `approve`, `deny`, and `defer`
  handle a waiting worker's question or permission request.
- When a worker finishes, fails, or waits for input, its report wakes the Bot
  chat or room that dispatched it, and the worker shows as a card in the
  transcript. A worker started in a new worktree has that worktree cleaned up
  automatically once the worker has been settled (completed, failed, or stopped)
  for 24 hours — only when the host confirms the branch is merged, the checkout
  is clean, and no live session uses it. Workers started in an existing worktree
  are never auto-cleaned.
- Workers authenticate with revocable, Bot-scoped CLI tokens; deleting a Bot or
  removing its host stops its active workers and revokes its tokens.
- Worker questions and permission requests are pinned for you and wake the
  dispatching Bot. The Bot can answer a worker's question unless the request is
  marked person-only, and it can deny a permission request; it can allow a
  permission request once only when you turn on **Coordinator approvals** for
  that Bot. Allowing for the whole session is always a person's call.

### Bot management from the CLI (`icodectl`)

Every Bot chat gets `icodectl` (with an `icodelet bot-cli` fallback for WSL
and remote hosts), authenticated with that chat's Bot-scoped token.

- **Supervisor capability** — only a Bot explicitly granted **Can manage bots**
  in Bot settings can manage other Bots and rooms. The capability is off by
  default, has limits on sub-Bots and depth, is not inherited by recruited
  Bots, and every management write is recorded in an audit log. A
  recruited Bot inherits its supervisor's harness, provider, and model, and can
  only use its supervisor's permission mode or a stricter one;
  **Coordinator approvals** always starts off, and a recruited Bot cannot
  recruit further or manage bots.
- **Commands** — `icodectl me` (capability, limits, lineage);
  `bot list|show|create|update|chats|read` (`chats` and `read` are read-only
  and limited to the supervisor's own host);
  `group list|show|create|update|add-member|remove-member|post|turn retry|steer|send-now|respond --answer`.
- **Ceilings** — a supervisor can only manage Bots and rooms on its own host
  and within its own permissions. One-way-door actions — deleting a Bot,
  stopping or deleting a room, approving or denying room-member permission
  requests, and changing permission mode, harness, provider, workspace, or
  coordinator approvals — stay in the owner's desktop UI.

## In depth

### One workbench, every host

The sidebar is a tree: **hosts → projects → worktrees → sessions**. A host can
be this machine, a managed WSL distro, or another machine running `icodelet`.
Host rows show online state; project rows show preparation state; worktree rows
show branch and lifecycle; session rows show harness, title, live state, and
agent activity. The **Bots** section above Projects holds Bots and group rooms;
see [Bots and group rooms](#bots-and-group-rooms).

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
scrollback and alternate-screen state. Links in terminal output are clickable:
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
read, and failed or unexpected exits can be acknowledged and dismissed. Bots and
group rooms use their own status vocabulary — Working, Waiting, Idle, Stopped,
Offline — with the same idea: state comes from the runtime, never from scraping
the screen.

The same activity vocabulary is used for every harness that reports it. Sources
differ by harness:

| Harness | Activity source | Detail |
|---|---|---|
| Claude Code | Managed hooks (2.1.63+) + native OSC 7501 + titles | Tool name, permission and question waits, turn outcomes |
| Codex | Native OSC 7501 + titles | Working / needs you / finished; no tool name |
| OpenCode | Managed TUI plugin | Working, permission and question waits, turn outcomes |
| Pi | Native OSC 7501 (1.1.0+, `PI_PROGRAM_STATUS=1`) | Working / needs you / finished; compaction is not a turn |
| Antigravity | Lifecycle state; structured chat turns via `agy acp` | Terminal sessions report lifecycle state only; chat permission and question waits appear as approval cards |

### Mobile companion (preview)

The `mobile/` app is an Expo React Native companion for paired desktops. It is
a native client, not a shrunken web page:

- **Pair once with a pinned key.** Enable **Settings → Mobile** on the desktop;
  it starts a separate TLS mobile listener (off by default; the admin API stays
  loopback-only) and shows a one-time QR code. The phone proves possession of
  its device key, pins the desktop certificate, and stores its scoped device
  token in Keychain / Android Keystore.
- **Inbox across hosts.** The same attention rules as the desktop collect
  needs-permission, needs-answer, working, finished, failed, and dismissed
  states across every paired desktop. Permission and question requests can be
  answered inline; terminal items swipe to dismiss.
- **Native session chat.** Streaming transcripts, collapsible reasoning and tool
  rows, green/red file-edit diff cards, inline request cards, queued prompts
  with steer/send-now/remove and pause/resume, stop, attachments, `@` file
  mentions, and `/` commands.
- **Host-delivered workbench shell.** Terminal, Changes, and Files open in a
  sandboxed view served by the host and bridged back through the pinned
  connection under a read-only allowlist for the active worktree and session
  terminal. Changes shows git status and unified diffs; Files browses and
  previews; Terminal has a native key rail.
- **Preview availability.** CI builds an Android APK/AAB and an unsigned iOS
  device app; signing is disabled for now. Android
  builds are **GMS-free** — no Google Play Services, Firebase, or ML Kit: QR
  scanning and local notifications use small built-in modules, and CI
  rejects APKs that contain Google Android components. This keeps Huawei/EMUI,
  AOSP, and de-Googled phones working. Pairing is LAN-first, local notifications
  are foreground-only, there is no remote relay yet, and the shell's Changes and
  Files views are read-only (no stage, commit, or edit actions); Terminal
  attaches to the active session.

### Providers, or the machine's own login

A session without a provider runs on the host machine's own CLI configuration —
its login, settings, and environment — exactly as the CLI would. A provider is an
explicit per-session override with a model endpoint and key, managed in Settings.
Provider-backed sessions whose provider was removed fail with a clear message
instead of a generic host error. Bots choose their own harness, provider, model,
permission mode, and instructions in **Bot settings**.

### Desktop and standalone servers

The desktop app embeds the host, the API, and the runtime manager, and adds
native window chrome, language and appearance settings, update controls, and
packaging. The same Go servers can run standalone for remote hosts; all clients
go through the API and share the host's durable state.

### Sessions that can be managed without opening them

Every host, project, worktree, and session row has a context menu. A session
offers **Open**, **Stop**, **Resume**, **Restart**, **Rename…**, and **Remove…**
depending on its lifecycle, and a worktree offers **Open workspace**,
**Refresh**, **Copy path**, **Browse files…**, **New session…**, **Remove
worktree…**, and reordering. Removing a session stops a live PTY first; its
worktree and files are kept.

### Updates in the app, without losing sessions

A background `icode-runtime` manager owns the app's local services and
versioned session daemons. Terminals, chat bridges, and harness processes stay
alive across host, API, and runtime updates: a routine update or host restart
hands live sessions over instead of stopping them. An explicit **Stop & Quit**
is the action that ends sessions.

Settings → Updates shows the current version and live status, an automatic-check
toggle, **Check now**, **Download**, and **Restart & install** with download
progress. An in-app banner offers the same when a release is pending. Windows
updates install silently and relaunch iCode. After the first upgrade to the
continuous runtime, a one-time summary shows what changed and where the
pre-upgrade backup is; optional **Start the runtime at login** is off by default.

## Supported harnesses

iCode runs the harness itself, not a chat reimplementation, so its TUI,
permissions, and hooks keep working.

| Harness | Launch | Activity | Resume |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, title | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, title | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Managed TUI plugin | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, title | `--session` |
| **Antigravity** | `agy` | Structured chat via `agy acp`; lifecycle state in terminal sessions | `--conversation` / `--continue` |

Detection is tri-state and target-aware: available, unavailable after a real
probe, or a retryable detection failure. A CLI installed on Windows but missing
inside a WSL distro is reported correctly. A session you explicitly start with
**Start without prompts** uses that harness's own non-interactive mode; iCode
itself never answers a permission prompt. Claude Code terminal sessions start
with their bypass flag; see [Security model](#security-model).

**Antigravity** runs both as a terminal harness and as a structured Chat
harness. Structured chats run `agy acp` (Antigravity's Agent Client Protocol
server): text, reasoning, tool calls, plans, and usage stream into the Chat UI,
permission requests and questions map to the usual approval cards, Bot
instructions are appended through the ACP system-prompt extension, and models
come from `agy models`. Chats require a signed-in Antigravity CLI (version
1.5.5 or newer); an unsigned CLI reports `Antigravity CLI is not signed in. Run
agy login on the host, then try again.` Terminal sessions support **Start
without prompts** via `--dangerously-skip-permissions`.

## How it works

1. **Enroll a host.** The desktop app starts its embedded local host and, on
   Windows, its managed WSL guest. Add another machine with
   `icode-api enrollment-token` and `icodelet enroll`.
2. **Add a project.** Open an existing checkout, clone a URL, or initialize a
   folder on its first commit.
3. **Create a worktree.** Pick a base ref and branch; the host creates the
   checkout and records it.
4. **Start a session.** Choose a harness and either the machine configuration
   or a provider. The harness runs in a real PTY (or a structured Chat session
   for chat-capable agents) inside that worktree.
5. **Review.** Watch the session row, open Changes, Files, or History in the
   inspector, and stage or send the diff where you want it. A change is only
   final when you commit it.
6. **Bring a team (optional).** Create Bots and a group room; a Bot can dispatch
   repository workers to any connected host and wake when they report back.
7. **Close safely.** Quit the app and the agents keep running; reopen and
   reattach. Remove worktrees and sessions only after the preview names what
   would be lost.
8. **Step away.** Pair the mobile companion from **Settings → Mobile** to follow
   attention, answer approvals, chat, or open the workbench shell from the
   phone — Terminal attaches to the active session, and Changes and Files are
   read-only.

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

iCode stores its state locally on the machines you enroll. There is no iCode
cloud in the data path. Mobile pairing and session traffic go directly to the
desktop's mobile listener; there is no relay service. Bot CLI tokens, worker
dispatches, and Bot management records stay in your local iCode databases, and
the Bot CLI adds no outbound calls.

**Verify it:** [PRIVACY.md](PRIVACY.md) lists every outbound call;
`scripts/audit-telemetry.sh` runs in CI and fails if an analytics SDK or endpoint
is ever added.

**Policy:** iCode will never add telemetry. If that ever changes, it will be
opt-in, off by default, and announced in the changelog.

## Architecture

The desktop app is a thin Electron shell around local services: `icode-api`
(the single entry point), `icodelet` on each host, a background `icode-runtime`
manager, and the Node `icode-bridge` for structured chat.

```text
Desktop window (Electron + React)
  hosts · worktrees · sessions · Bots · group rooms · review · editor
                    │ HTTPS / WSS              ▲ pinned HTTPS / WSS
                    ▼                          │
                icode-api  ◄──────────── iCode Mobile (Expo)
                    │ host token + TLS WebSocket
                    ▼
                icodelet  (one per host)
  terminals · Git · files · sessions · Bots · group rooms
                    │
                    ▼
   harnesses: Claude Code · Codex · OpenCode · Pi · Antigravity
```

- **Hosts and the API.** `icode-api` is the only way in: accounts, providers,
  the host registry, group rooms, worker dispatch, and Bot CLI tokens. It
  forwards workspace and session calls to each enrolled `icodelet`. One machine
  can run both; the standalone servers use the same binaries and data model.
- **Session runtime and updates.** A background `icode-runtime` manager handles
  versioned upgrades and hands live sessions over across updates and host
  restarts, so terminals and agents keep running. An explicit **Stop & Quit**
  ends them.
- **Bots, groups, and workers.** Bots run on the host that owns their
  workspace. Group rooms, worker dispatches, and Bot management records live
  locally. Repository workers are chat sessions in managed Git worktrees.
- **Activity.** Activity comes from the harness: hooks for Claude Code, a
  managed plugin for OpenCode, native OSC 7501 status for Codex and Pi, and
  lifecycle state plus chat turns for Antigravity. It is advisory and resets on
  host restart.
- **Mobile companion.** The mobile listener is separate and off by default. A
  one-time pairing ticket and a pinned desktop certificate give the phone a
  scoped device token; the host-delivered shell is limited to the active
  worktree and the session terminal, and its Changes and Files views are
  read-only (no stage, commit, or edit actions).

### Security model

- The desktop UI is sandboxed: the renderer has no Node access, and the preload
  exposes named operations only.
- The API authenticates users and enforces admin/member roles. Host connections
  use a host token and TLS; enrollment tokens are one-time.
- Provider secrets stay on the host or the API, are never logged, and are never
  sent to the window beyond the fields the UI needs.
- Mobile devices receive scoped tokens that can be revoked at any time; pairing
  tickets are single-use and short-lived. The mobile listener is off by default,
  serves no admin endpoints, and the mobile shell cannot leave the configured
  worktree: its Changes and Files views are read-only (no stage, commit, or
  edit actions), and Terminal attaches to the active session's terminal.
- **Bots and group rooms stay local and scoped.** Bots run on the host that owns
  their workspace with revocable, Bot-scoped CLI tokens; deleting a Bot or
  removing its host stops its active workers and revokes its tokens. Only a Bot
  explicitly granted **Can manage bots** (owner-enabled, off by default, with
  limits on sub-Bots and depth, and not inherited) can manage other Bots and
  rooms through `icodectl`, and only on its own host and within its own
  permissions; every management write is recorded in an audit log. One-way-door
  actions — deleting a Bot, stopping or deleting a room, changing permission
  mode, harness, provider, workspace, or coordinator approvals, and approving
  or denying room-member permission requests — stay in the owner's desktop UI.
  Worker questions and permission requests are pinned for you and wake the
  dispatching Bot: it can answer a worker's question (person-only requests stay
  with you), deny a permission request, and allow a permission request once
  only when you turn on **Coordinator approvals** for that Bot; allowing for the
  whole session is always a person's call. There is no automatic review or
  merge.
- Claude Code terminal sessions always start with
  `--dangerously-skip-permissions`; this is not configurable. For Codex,
  OpenCode, Pi, and Antigravity, an explicit **Start without prompts** session
  uses that harness's own non-interactive mode. iCode never clicks through a
  permission prompt. Chat sessions use the harness's structured permission modes
  and surface permission and question requests in the transcript and Inbox.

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
| **iOS (preview)** | Unsigned device app zip for compile verification |

Release builds are unsigned on every platform for now (signing and notarization
are disabled); Windows SmartScreen or macOS Gatekeeper will warn on first
launch. On macOS, right-click the app and choose **Open** to allow it. Android
preview builds use the template debug signing key.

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
[CI and releases](#ci-and-releases). Signing is disabled for now, so the jobs
build template-debug-signed Android packages and an unsigned iOS device app for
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
- **Mobile package (Android)** — Expo prebuild and Gradle `assembleRelease
  bundleRelease` with the template debug signing key (signing is disabled for
  now). Uploads `mobile-android` (APK + AAB).
- **Mobile package (iOS)** — Expo prebuild, CocoaPods, Xcode 26, and an unsigned
  device build for compile verification. Uploads `mobile-ios`.
- **Desktop renderer / shell** — typecheck, unit tests, UI boundary check,
  renderer build, and Node syntax/identity checks for the Electron shell.
- **Desktop packages** — Linux x64 (AppImage, deb, rpm), Windows x64 (NSIS),
  and macOS x64/arm64 (dmg, zip) with runtime stage smoke and packaged smoke
  checks that require the local runtime to start.
- **Update E2E** — packaged Windows updater test when requested or labeled.

`.github/workflows/release.yml` runs on `v*` tags or manual dispatch of an
existing tag: it checks that the tag matches `desktop/package.json` and root
`package.json`, calls `ci.yml` via `workflow_call`, downloads the desktop and
mobile artifacts, assembles update metadata, and publishes a GitHub Release.
Release notes come from the matching `CHANGELOG.md` section. Android APK/AAB
and an unsigned iOS device build remain workflow artifacts. Prerelease tags
publish as GitHub prereleases.

Signing is disabled for now on every platform: CI builds do not read signing
secrets and release artifacts are unsigned.

</details>

## Repository layout

| Path | Responsibility |
|---|---|
| `desktop/` | Electron shell: windows, embedded runtime, updater, packaging |
| `desktop/renderer` | Desktop workbench UI (hosts, worktrees, sessions, tabs, inspector, Bots and group rooms, mobile shell source) |
| `bridge/` | Node bridge (`icode-bridge.mjs`) and harness adapters (Claude Code, Codex, OpenCode, Pi, Antigravity) for structured chat sessions |
| `server/` | Go runtime: API (`icode-api`), host (`icodelet`), session daemon (`icode-sessiond`), runtime manager (`icode-runtime`), Bot and worker CLI (`icodectl`) — PTYs, Git, files, sessions, bots, group rooms, mobile gateway |
| `shared/` | Shared UI, typed client API, terminal, chat store, workbench logic, and i18n |
| `mobile/` | Expo React Native companion app, native transport module, shell bridge, web preview |
| `resources/build` | Installer icons and NSIS include |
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
- **Harness catalog** — promote more CLI agents beyond the five first-class
  harnesses without losing per-harness activity coverage.
- **Bot management, stage 2B** — an owner-approval flow for one-way-door actions
  (deleting a Bot, stopping or deleting a room, approving or denying room-member
  permission requests) through `icodectl`, while those actions stay owner-only
  until then.
- **Signed installers** — signing and notarization for every desktop platform.

## Known limitations

- Five harnesses are first-class: Claude Code, Codex, OpenCode, Pi, and
  Antigravity. Activity detail varies by harness: Antigravity terminal sessions
  report lifecycle state only (structured chats show turns and approval cards),
  and rows without activity show lifecycle state only.
- Bots and group rooms are pre-1.0: a Bot is a global teammate with a private
  workspace on one host (not project-scoped); a group room is one timeline with
  one seat session per member, and the room and its shared workspace live on the
  room's host (a room needs at least one Bot on that host). Removing a member
  keeps the former seat's history read-only.
- The Bot management CLI is limited to supervisor Bots explicitly granted
  **Can manage bots** (own host, limits on sub-Bots and depth, not inherited).
  One-way-door actions such as deleting a Bot, stopping or deleting a room, and
  approving or denying room-member permission requests are not available through
  `icodectl` yet.
- A Bot can have up to four active repository workers at a time; workers run on
  the repository's host in managed Git worktrees.
- iCode Workbench is pre-1.0; storage schemas, features, and packaging may change
  between releases.
- The mobile companion is a preview: pairing is LAN-first, there is no remote
  relay or remote push, notifications are foreground local notifications, and
  signing is disabled for now, so Android packages use the template debug
  signing key and iOS builds are unsigned device apps. No app store packages
  are published yet.
- The host-delivered mobile shell's Changes and Files views are read-only (no
  stage, commit, discard, or edit actions yet); Terminal attaches to the active
  session and accepts input.
- The desktop app and mobile companion are the UI clients; `icode-api` is a
  headless API. The old browser Web client was removed in 0.78.0.
- Claude Code terminal sessions always start with
  `--dangerously-skip-permissions`; chat sessions use structured permission
  modes. Activity is advisory and resets to `unknown` when the host restarts.
- Source Control is worktree-scoped; it does not manage stashes, tags,
  submodules, or arbitrary branch checkouts.

## iCode Workbench compared

iCode Workbench makes a different bet from a broad agent IDE: the worktree is
the unit of work, hosts are first-class, activity comes from the harness, and
Bots work in rooms you supervise — the final call stays yours.

| | iCode Workbench | Orca (broad agent IDE) |
|---|---|---|
| Best for | Worktrees, review, Bots, and group rooms across local, WSL, and remote hosts | A broad agent IDE with chat, terminal, bots, remote, and mobile |
| License | Apache-2.0 | MIT |
| Agents | Five first-class harnesses: Claude Code, Codex, OpenCode, Pi, Antigravity | Any CLI agent; named integrations include Claude Code, Codex, Cursor CLI, Copilot, Gemini, and OpenCode |
| Isolation | Primary checkout plus managed Git worktrees; sessions, files, and diffs are worktree-scoped | One Git worktree per task, with its own terminal and browser tab |
| Review | Changes, Files, History, editor and previews in the worktree; stage, discard, commit, amend, fetch, pull, push, publish, merge, conflicts | Annotated diff review; draft commits and PRs; send review feedback or failed checks back to agents |
| Hosts | Local, managed WSL, and remote hosts enrolled with `icodelet`, in one tree | Remote Orca Servers (beta), SSH worktrees, experimental cloud VMs |
| Mobile | Native Expo companion preview: Inbox, chat, approvals, workbench shell (Terminal attaches to the active session; Changes and Files are read-only) | Native mobile companion apps |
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
  host-delivered shell, and mobile CI.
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
- Answering your permission prompts for you or merging changes automatically.
- A hosted account service or cloud database in the data path.
- Shipping a browser IDE or a hosted bot/assistant control plane. Bots, group
  rooms, and repository workers are part of the local workbench.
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
