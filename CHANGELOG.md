# Changelog

All notable changes to iCode are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.108.1] - 2027-01-03

### Added

- **Local voice input.** Worktree Chat, Bot Chat, and Group Chat composers now
  include a microphone button that transcribes speech on the machine and inserts
  it at the current caret without sending the message. The Whisper Base
  multilingual ONNX model is downloaded on first use with progress, cancel,
  retry, and integrity verification, is not bundled in the installer, and runs
  offline after download; recognition prefers WebGPU fp16 and falls back to
  single-thread WASM q8, with automatic language detection and silence gating.
  Sending is blocked while recording or transcribing, Esc cancels, and closing
  or hiding the chat surface, switching views, or disabling voice input cancels
  the session and releases the microphone. Settings → Voice input manages the
  enabled state, input device selection with live level testing, language, model
  download/removal, and a local transcription test.
- **Bots sidebar layout sync and `icodectl layout`.** The Bots sidebar layout
  (folders, ordering, names, icons, and membership) is now stored once per owner
  in icode-api with a revision, atomic batch operations, `opId` idempotency so
  retries do not duplicate work, 409 conflict reporting, audit entries, and
  layout change events. The desktop app updates optimistically, persists pending
  operations across offline periods and reloads, keeps multiple windows from
  overwriting each other, retries or rolls back on conflict, keeps `folded` state
  local, and refreshes when the server revision advances on focus or polling.
  Supervisors with the **Can manage bots** capability can use `icodectl layout
  show`, `icodectl layout move`, and `icodectl layout folder
  create|rename|icon|move|delete`, resolving bots, groups, and folders by name
  with built-in guidance. Folder dialogs and sync errors are translated, with
  inline Retry.
- **Group and Bot workspace tabs persist.** Each room and Bot Chat remembers
  its open file tabs, active file, and right side panel across view switches,
  Settings round trips, and reloads. Member tabs refresh when member details
  change, removed members' tabs are dropped with fallback to the adjacent tab,
  and state is cleared after a group or Bot is deleted. Storage is bounded to
  24 file tabs per space and 50 spaces with least-recently-used eviction, and
  damaged stored data degrades safely instead of breaking the workspace.

### Changed

- **Processed group approvals and answers now appear in their reply cards.**
  The approval dock stays pending-only, and completed approvals and answers are
  shown with the member reply that requested them (falling back to the owning
  post when the turn is not present). Multiple receipts for one turn collapse
  into a summary with expandable details, and denied approvals keep an error
  tone.

### Fixed

- **Release CI formatting failure fixed.** Removed the extra blank lines in
  `server/internal/api/store.go` and
  `server/internal/api/store_migration_test.go` that made the Go (Linux)
  `gofmt -l .` check fail; there are no functional changes. This is the first
  published release of the 0.108 feature set — the `v0.108.0` tag was never
  published because of that formatting failure.

## [0.108.0] - 2027-01-03

### Added

- **Local voice input.** Worktree Chat, Bot Chat, and Group Chat composers now
  include a microphone button that transcribes speech on the machine and inserts
  it at the current caret without sending the message. The Whisper Base
  multilingual ONNX model is downloaded on first use with progress, cancel,
  retry, and integrity verification, is not bundled in the installer, and runs
  offline after download; recognition prefers WebGPU fp16 and falls back to
  single-thread WASM q8, with automatic language detection and silence gating.
  Sending is blocked while recording or transcribing, Esc cancels, and closing
  or hiding the chat surface, switching views, or disabling voice input cancels
  the session and releases the microphone. Settings → Voice input manages the
  enabled state, input device selection with live level testing, language, model
  download/removal, and a local transcription test.
- **Bots sidebar layout sync and `icodectl layout`.** The Bots sidebar layout
  (folders, ordering, names, icons, and membership) is now stored once per owner
  in icode-api with a revision, atomic batch operations, `opId` idempotency so
  retries do not duplicate work, 409 conflict reporting, audit entries, and
  layout change events. The desktop app updates optimistically, persists pending
  operations across offline periods and reloads, keeps multiple windows from
  overwriting each other, retries or rolls back on conflict, keeps `folded` state
  local, and refreshes when the server revision advances on focus or polling.
  Supervisors with the **Can manage bots** capability can use `icodectl layout
  show`, `icodectl layout move`, and `icodectl layout folder
  create|rename|icon|move|delete`, resolving bots, groups, and folders by name
  with built-in guidance. Folder dialogs and sync errors are translated, with
  inline Retry.
- **Group and Bot workspace tabs persist.** Each room and Bot Chat remembers
  its open file tabs, active file, and right side panel across view switches,
  Settings round trips, and reloads. Member tabs refresh when member details
  change, removed members' tabs are dropped with fallback to the adjacent tab,
  and state is cleared after a group or Bot is deleted. Storage is bounded to
  24 file tabs per space and 50 spaces with least-recently-used eviction, and
  damaged stored data degrades safely instead of breaking the workspace.

### Changed

- **Processed group approvals and answers now appear in their reply cards.**
  The approval dock stays pending-only, and completed approvals and answers are
  shown with the member reply that requested them (falling back to the owning
  post when the turn is not present). Multiple receipts for one turn collapse
  into a summary with expandable details, and denied approvals keep an error
  tone.

## [0.107.7] - 2027-01-02

### Fixed

- **Group room reply rows no longer turn blurry or gray.** Virtualized group
  transcript rows now position on integer pixels without `will-change`, and the
  reply avatar sprite is isolated in its own stacking context (group-room scope
  only) so Chromium keeps clipped rows on LCD subpixel text instead of promoting
  them to an Overlap layer. Visible rows stay crisp at 100%, 125%, and 150% zoom
  across scrolling, reloads, and new messages, with no measurable performance
  regression (virtual-row compositing layers removed, frame timing unchanged).

## [0.107.6] - 2027-01-02

### Changed

- **Files and watcher reconciliation are now path-scoped.** With compact folders
  enabled, the tree follows only genuine unary chains and no longer prefetches
  sibling directories when the root opens; ignored files remain hidden by default,
  and compact folder and compact row toggles join the Files actions menu. Watch
  bursts are coalesced, only the loaded directories affected by a batch are
  refreshed, polling probes just the current scope root and returns changed paths
  without a full refresh, the first watcher connection refreshes only missing or
  stale cached directories, and a full refresh is reserved for reconnect, rescan,
  or an explicit refresh. The files watch controller now distinguishes initial
  connect and reconnect from poll ticks. A bounded per-worktree cache keeps
  directory listings, selection, and scroll position (8 worktrees × 160
  directories, 30 s TTL, invalidated by option changes, watcher batches, and
  mutations), so returning to a worktree paints from cache. File tree rows are
  memoized with stable callbacks and rendered through a fixed-row-height virtual
  window that follows the 2K row metrics.
- **Inspector panels load on demand and long lists are virtualized.** Files,
  Search, Changes, and History panels are code-split with `React.lazy` and
  lazy-mounted, stay mounted but hidden when switching tabs, and a worktree switch
  loads only the active tab. Changes and History long lists use a virtual window,
  and their commit and change rows are memoized for stable updates.
- **Right inspector adopts the iCode design system.** A scoped `.ic-inspector`
  token sheet aligns the right inspector with the sidebar and chat styling (Geist
  type, hairlines, soft surfaces, 8px panels, 6px controls, 4px chips, and
  semantic status colors). Files gains a grouped toolbar with context breadcrumb,
  filter, and labelled icon buttons, neutral file icons, and faded ignored rows;
  Changes, History, and Search share unified headers, rows, review shelf, commit
  composer, detail bar, filters, and hit highlighting. The inspector scales type
  and row metrics on 2K displays, defaults to a 384px width on 2K with stored
  widths still taking priority, and includes dark tokens, reduced-motion, and
  pointer-coarse rules. There are no breaking API changes and no new dependencies.

## [0.107.5] - 2027-01-02

### Added

- **Repository settings dialog.** Repository rows now offer **Repository settings…**
  in their context menu, opening a dialog with the repository name, copyable path,
  owning host, default-branch picker over local and remote-tracking branches, and
  repository removal. Name and default-branch changes are validated on the host and
  saved atomically; a name-only save never rewrites or revalidates the stored default
  branch. The server rejects default-branch updates for hosts that do not advertise
  the new `repoDefaultBranch` capability with an upgrade hint (before calling an old
  host, so a combined save cannot partially apply), verifies that the host applied
  the change, warns when the current default branch is absent from the branch list,
  clears that warning once a branch is chosen, and reloads the branch list
  automatically after a `branch_not_found` save error. Selecting a host or repository
  row now shows its context in the Inspector instead of an empty worktree tab and
  returns to Changes when a worktree or session is selected.

### Changed

- **Group chat performance and paged room API (breaking).** Room loads are bounded and
  incremental. `GET /v1/groups/{id}` returns a room shell plus the newest transcript
  page (at most 40 posts and 1 MiB of serialized posts, always keeping the newest
  post), with `hasEarlier`/`beforeSequence` cursors; a new `/transcript` endpoint pages
  older posts by sequence, and new lazy endpoints return one turn's frozen rows
  (`/turns/{turnId}/rows`), the SQL-paginated file index (`/file-index`, default 1000
  and max 5000 entries, with `hasMore`), and Items panel data (`/items`, recent 8 turns
  optionally filtered by `memberId`, room workers capped at 100 with
  `workersTruncated`). The room snapshot no longer embeds `files` and turn snapshots
  no longer embed `frozen`; shell and Items payloads cap derived previews (queue post
  summaries 200 B, active streaming text 4 KiB, recent reply previews 2 KiB, worker
  reports 600 B). **The desktop client and server must be upgraded together because
  the room payload contract changed.** On the client, the group timeline is
  virtualized (with drag selections pinned into the mounted range), loaded pages and
  optimistic posts share one transcript reducer that reuses unchanged post and turn
  references, visible terminal turns fetch frozen rows through a bounded LRU cache
  (64 entries, 4 concurrent loads, cancelled when no longer visible), the Files panel
  loads on demand (15 s TTL, aborted when the panel closes), and the Items panel
  reloads from the server when its member filter changes.
- **Left sidebar redesign.** Bots and Projects now share one sidebar visual system:
  consistent row heights, type scale, radii, hover/selected surfaces, hairlines,
  focus rings, reduced-motion handling, a 320px default rail on 2000px+ windows, and
  larger metrics on 1800px+ displays. Bots rows are two-line (name plus role and host,
  or member count and host) with status moved to an avatar corner badge (working,
  needs you, offline), an orange needs-you count badge, calm single-line folder rows
  with a guide line for members, and group rooms drawn as overlapping member faces
  (up to three inside one avatar slot) with a `+N` badge. A single `+` button opens
  New bot, New group chat, and New folder. Projects rows gain repo icon tiles with the
  default branch as secondary text, a simpler Primary chip, hierarchy guide lines,
  multiline worktree and session rows only when a status line is shown, quiet
  session/worktree states reduced to a dot with accessible text, and harness marks
  unified on one neutral rounded-square tile. New sidebar strings are translated in
  Chinese.
- **Session Chat polish.** Worktree Chat and Bot Chat (leaving group rooms unchanged)
  now use a wider responsive reading column — 800px, 896px from 1536px, and near-full
  width with 32px gutters from 1920px (2K) — with larger, higher-contrast type; a
  restyled header and activity pills; user bubbles capped at 82% / 680px; roomier
  markdown (headings, lists, blockquotes, inline code, links, images, and horizontally
  scrollable tables with a shaded header); clearer foldable reasoning, tool, work, and
  subagent rows; consistent styling for the task dock, queue, cards, receipts, diffs,
  files, notices, worker reports, and subagent bar; and a larger composer textarea,
  focus ring, 32px primary button, and quieter picker hints. Surfaces and syntax
  colors follow light and dark theme tokens.
- **Chat code blocks share one header and syntax palette.** Every fenced code block
  now renders a header — the language name, or “Code” when no language is set — with
  wrap and copy actions in the same place instead of floating controls on bare blocks.
  Highlighting uses the same light/dark hljs colors as the markdown renderer, with
  consistent copy/wrap states and wrapped-line styling.

### Fixed

- **Group rooms stay contiguous and converge after missed events.** Live updates are
  coalesced (150 ms) instead of refetching per event; connected clients poll only the
  lightweight shell every 15 s and compare `transcriptVersion` to recover a lost
  `group.changed` event, while disconnected clients poll the bounded latest page every
  10 s. The transcript reducer rejects stale revisions and non-contiguous older pages,
  keeps loaded earlier history on overlapping or adjacent updates, refreshes the
  already-loaded earlier range after changes, and replaces a window with the latest
  page when a burst jumps past it so “Load earlier messages” can never leave a
  permanent hole. File-index failures are not cached so the next click or refresh
  retries, the Files panel cancels in-flight walks when closed, and file links fall
  back to the shared room workspace when attribution cannot be loaded.
- **Queued group turns re-notify subscribers when delivery falls back to waiting.**
  Host-offline or busy/waiting wake results now mark group changes so the queue
  refreshes even if the event hub flushed while the wake call was in flight.

## [0.107.4] - 2027-01-02

### Changed

- **README v4.** The README was rewritten around Bots and group rooms with refreshed
  workbench screenshots, and the Chinese translation was brought to full parity; the
  German, Spanish, French, Japanese, Korean, and Brazilian Portuguese overviews were
  synced with the new content.

### Fixed

- **Group room streaming no longer freezes the desktop app with React error #185.**
  Streamed transcript updates rebuilt the seat controller's view model, giving
  `useChatTaskStop` a fresh `tasks` array on every token; its effect then scheduled a
  no-op `setStoppingKeys` state update each time. During consecutive sync-lane store
  commits those pending updates accumulated React's nested update count until an
  external update (the seat registry report) threw `Maximum update depth exceeded`
  and left the room mounted on a stale frame. Skipping the no-op update when nothing
  is stopping removes the loop while keeping stop/prune/timeout behavior, 5-second
  polling, live group events, multi-seat streaming, and worker/file docks.
- **Completed worker strip clearly reads as finished.** When no worker is active and
  the room strip falls back to the most recent finished worker, it now shows
  `Recently finished` / `Completed` instead of the active dispatch wording and stops
  ticking an elapsed clock for the finished total duration.
- **Non-ASCII glob patterns match again (PR #102).** `globx` iterated pattern bytes
  and converted each byte to a rune, mangling multi-byte characters such as `é`;
  patterns are now walked by rune so non-ASCII literals match. Regression tests cover
  non-ASCII patterns.

## [0.107.3] - 2027-01-01

### Changed

- **Group hand-off limits removed.** Rooms no longer cap replies per post, replies per member per
  post, or hand-off depth, and the “hand-off limit reached” state, API field, and banner are gone;
  bot mentions and hand-offs are always scheduled. A non-blocking info log is still written when a
  hand-off goes beyond the old thresholds (no behaviour change).

### Fixed

- **Deleting a room is retry-safe and leaves no half-deleted state.** Deleting now stops seats
  (keeping history), removes the workspace with a bounded transient retry, and only then removes
  seat history and the room row. If the workspace folder cannot be removed (in use, permission
  denied, no space), the delete fails with the typed reason, relative path, and request ID, the
  room and its messages stay intact, and the dialog stays open with Retry.
- **Failed, cancelled, stopped, removed, archived, or relaunched sessions now clean up bridge and
  agent processes and keep state consistent.** A single bounded once-per-runtime cleanup closes the
  runtime chat, clears the owner binding, cleans terminal/shell PTYs, makes sessiond stop
  idempotent and isolates late `markClosed` events, closes agentbridge sessions once, and makes
  the bridge await child-process exit (bounded `taskkill /T /F` on Windows, SIGKILL on Unix),
  preventing “UI says failed while the background process is still alive”. A hard-killed bridge
  process cannot run its own shutdown, and its CLI child has no process-tree ownership yet.

## [0.107.2] - 2027-01-01

### Fixed

- **Host and launch failures now show their real cause instead of a bare
  `host operation failed`.** Host RPC errors carry typed causes (for example
  `path_busy`, `forbidden`, `storage_no_space`) with the operation and
  bots-relative path; launch failures surface their own cause first; API error
  responses carry a per-request `requestId` that is also logged and shown in
  the UI (delete-room dialog and session lifecycle errors, English and Chinese),
  and host RPC errors are logged.
- **Stopped, exited, or handed-off sessions can be resumed again, and launch
  failures report the stored cause instead of a fabricated
  `lost live transition`.** Session close latches and stream subscriptions are
  keyed by session and incarnation so an older run no longer blocks a newer
  one, and chat launch marks the session live before watching it and drains the
  handshake; a failed launch keeps the real stored error and cleans up its
  runtime, provider, and owner binding.
- **Antigravity sessions no longer become zombies when `agy` exits.** An idle
  or mid-turn `agy` exit (including a silent exit with code 1 and empty stderr)
  is detected and reported with the exit code and stderr tail; the current turn
  fails with that real reason, and the next message restarts `agy` and reloads
  the same session. Restart failures include the original detail and stderr
  tail, and bridge process exits keep `exit status N`.

## [0.107.0] - 2026-12-31

### Added

- **Bot management CLI — stage 2A (editing and daily collaboration).** Supervisor
  bots with the owner-enabled **Can manage bots** capability can now use
  `icodectl` to edit rooms (`group update`: rename and reply mode) and bots
  (`bot update`: name, role, instructions, and their own model only), post
  images to a room with `group post --attach`, retry/steer/send-now queued room
  turns (`group turn retry|steer|send-now`), read other bots' chats on the same
  host (`bot chats`, `bot read --chat --limit`), and answer room member
  questions (`group respond --answer`). Every new endpoint sits behind botCLI
  authentication and the `manageBots` gate, stays on the supervisor's own host,
  and records an audit entry for each write. One-way-door actions (bot delete,
  room stop/delete, changing permission mode, agent, provider, workspace, or
  coordinator approvals, and approving/denying permission requests) are rejected
  in stage 2A and reserved for stage 2B; `group turn` accepts no `--text` yet.

## [0.106.7] - 2026-12-31

### Fixed

- **Chat sessions failed with `chat event buffer full` during long or
  high-rate streams.** The session daemon now acknowledges processed events in
  batches instead of one ack round trip, spool rewrite and registry write per
  streamed delta, and the bridge runtime queues events for a slow consumer
  instead of terminating the session when its event buffer fills.

## [0.106.6] - 2026-12-31

### Fixed

- **Intermittent "Bad Gateway" after the desktop app stays open ~30 minutes.**
  The detached local runtime manager idle-stopped 30 minutes after the last
  control-plane call even while the app was open, leaving every action failing
  with a plain 502. The desktop shell now sends a lightweight `runtime.keepalive`
  control call every 5 minutes while the embedded app runs (ordinary Quit still
  lets the runtime idle-stop after 30 minutes), the local API proxy relaunches
  the runtime once (single-flight, bounded 8 s, 10 s cooldown) and retries the
  request after refreshing the endpoint when the API is unreachable, and
  connection-class failures return a JSON 503 with `error.code`
  `"runtime_unavailable"` and `Retry-After: 2` instead of a plain-text 502.
- **Opaque non-JSON 5xx errors in the client.** API errors without a JSON body
  no longer show the bare HTTP status text (such as "Bad Gateway"); 502/503
  show "Local runtime is unavailable. Restart iCode to reconnect." and 504
  shows the same clear message with code `gateway_timeout`. Idempotent
  GET/HEAD requests retry non-JSON 502/503/504 responses up to 3 attempts with
  bounded backoff, while non-idempotent methods, 4xx and JSON error responses
  are never retried.
- **Packaged desktop app could not start** because the runtime keepalive and
  proxy-guard modules were missing from the app bundle. Both modules are now
  included, and a packaging check fails when a module loaded by the desktop
  shell is left out of the bundle.
- **Windows release builds** failed on a runtime CLI test that assumed Unix
  temporary paths; the test now uses platform-neutral paths.

## [0.106.4] - 2026-12-31

### Fixed

- **Sessions closing immediately on resume/restart when an older incarnation
  exits.** The session daemon event stream is keyed by session ID, so a stale
  `pty.exit` from a previous incarnation of the same session closed the new
  terminal proxy right after spawn; the session was marked exited while the
  new harness process kept running. Terminal and chat proxies now ignore
  events from other incarnations, and `session.remove` only deletes a session
  whose incarnation matches. Added a regression test for stale-exit
  isolation.

## [0.106.3] - 2026-12-31

### Fixed

- **WSL hosts offline after upgrading, hiding repositories, worktrees and
  sessions.** The detached WSL guest host was started without `setsid`, so WSL
  tore the process down as soon as the `wsl.exe` invocation returned; the host
  never published its registry and the workbench showed the WSL host as
  offline with no repositories. The guest host now starts in its own session
  with `setsid` (with a short launch-shell settle delay so it finishes
  detaching), keeping the existing pidfile/args reuse rules. Existing guest
  host data is untouched.
- **Sessions failing to open or resume after the session daemon went idle.**
  A session daemon slot exits after five idle minutes without active sessions,
  but the host kept the closed slot client cached and handed it to the next
  session open/resume, failing with `sessiond: client closed`. Closed slot
  clients are now dropped as soon as their connection ends, ignored by slot
  selection, and session open/resume/terminal spawn retry once on a fresh
  slot if the cached connection closes in between.

## [0.106.1] - 2026-12-31

### Fixed

- **Windows startup after upgrading to 0.105.0/0.106.0.** The local runtime
  failed to start with `authenticode verification failed for icode-api` because
  release binaries were unsigned while runtime staging enforced Authenticode.
  Platform signing, notarization and the runtime signature gate are disabled
  for now on every platform; runtime staging still validates the manifest
  SHA256 hashes, file types and paths. CI now runs a runtime `stage` smoke
  against each packaged payload and requires the packaged smoke (and the
  Windows update E2E) to reach a ready local runtime, so a non-starting build
  fails before publishing. Users on 0.106.0 can install this update from the
  existing shell.

## [0.106.0] - 2026-12-30

### Added

- **Supervisor-only Bot and group management from the CLI.** A Bot explicitly
  granted the manage-Bots capability (with sub-Bot and depth quotas) can use
  `icodectl bot`, `icodectl group`, and `icodectl me` to recruit and update
  Bots, create and manage group rooms, and post to them. Owner settings
  expose the capability and creator lineage; every management action is
  written to an append-only audit log, and Bot-only access is enforced by the
  API.

### Changed

- **Group room header de-duplication.** The main-area header now has one side
  panel toggle instead of separate Items, Members and Files buttons (and the
  repeated member count). The right sidebar's tabs are the single switcher;
  the toggle reopens on the last active tab, its tooltip lists Items,
  Members and Files, and it carries the needs-you dot while the panel is
  closed.
- **Group worker strip width and Bot Chat-only status.** The in-room worker
  strip now matches the Background tasks dock width and alignment (centered,
  800px max, 1120px on wide displays, same narrow-screen margins). The Bots
  list row and the Bot Chat file-tab Home Chat status badge reflect only that
  Bot's own Bot Chat, so dispatched workers no longer turn them into Working
  or Needs you; group activity stays on the room row and worker strip, and
  worker requests stay in the Bot Chat dock.
- **Group room jump to latest and follow at bottom.** Group chat follows new
  posts, streaming replies, and room switches only while you are at the
  bottom. Scrolling up shows a floating Jump to latest button; clicking it
  returns to the bottom and resumes following.
- **Bots sidebar folders and unified drag ordering.** Bot rows and group
  chats can be organized into single-level folders with names, icons,
  folding, and aggregated status dots. Drag and drop, Move up / Move down,
  and Move to folder reorder folders and rows, with the layout stored on this
  computer.

## [0.105.0] - 2026-12-30

### Added

- **Uninterrupted upgrade continuity architecture.** A detached per-user
  `icode-runtime` manager now owns `icode-api`, `icodelet`, and versioned
  `icode-sessiond` slots from a stable launcher/version-slot layout with
  manifest SHA256 verification, current/previous/pin/GC/rollback, loopback
  TLS endpoint discovery, on-demand startup, and optional login start (off by
  default). Session-owner daemons keep PTYs/ConPTYs, chat bridges and harness
  processes, pending requests, queues, activity ingress, and event spools
  alive across API/host/manager restarts with a frozen daemon core protocol
  (v1), ack cursors, replay, and quota guards.
- **Continuous host and API upgrades.** Multi-slot host handover
  (quiesce → stop → start → adopt → two-phase ack commit), host-crash and
  manager-crash adoption, storage-move, apply failure rollback, and an
  explicit Stop & Quit that finalizes sessions only when requested. The
  renderer terminal pane auto-reconnects across API restarts with a fresh
  ticket, snapshot reset, and lease re-acquisition; Settings exposes runtime
  status, Restart host, Stop & Quit, and login-start controls.
- **First-upgrade continuity and downgrade protection.** First launch creates
  `continuity.json`, a verified pre-continuity profile backup, and a one-time
  first-boot summary dialog (`fromVersion`, `toVersion`, impacted sessions,
  backup path). `downgrade-check` blocks cross-architecture downgrades while
  sessions are live, and `downgrade-prepare` preserves a pre-downgrade backup
  and restores the backed-up pre-continuity host/API databases and identity
  material after Stop & Quit. Forced security updates enter restricted mode
  (new sessions/turns blocked) without silently stopping running sessions.
- **Platform and remote hardening.** Fixed macOS helper identity
  `dev.icode.runtime` (LaunchAgent opt-in), Windows ConPTY Job object,
  owner-only named-pipe DACL, Authenticode verification hooks, Linux
  systemd/XDG opt-in autostart, detached WSL guest host with guest runtime
  staging and stable Bot API proxy, remote host-only runtime mode with
  explicit `allowRemoteUpgrade` opt-in, and a packaged runtime payload with a
  real Node binary, `icode-bridge.mjs`, and `manifest.json` outside the app
  archive.

### Changed

- **Schema unification with v0.104.0.** Both sides previously used host.db
  v16 and API DB v13. The merged schema chain is now host.db v17 (`v16` Bot
  Identity `bots.avatar_sprite`/`avatar_accent`, `v17` continuity
  `session_owner_runtime`) and API DB v14 (`v13` Bot Identity
  `bot_group_members.avatar_sprite`/`avatar_accent`, `v14` continuity
  `hosts.protocol`). Migrations run sequentially from v0.102 profiles
  (host v15/API v11) and official v0.104.0 profiles (host v16/API v13),
  preserving Bot Identity values and continuity tables/columns; host
  pre-migration backups use `host.db.pre-v17.*`. Group Chat unification,
  Chat file path fixes, and Prompt Sprite Bot Identity from v0.104.0 are
  retained.
- **Architecture floor 0.104.0 → 0.105.0 and default upgrade source
  0.104.0.** Official v0.104.0 predates the continuity runtime and is treated
  as a cross-architecture downgrade: it requires Stop & Quit and
  `downgrade-prepare`, which restores the official v0.104.0 host v16/API v13
  (or older v0.102 host v15/API v11) schema. Normal packaged startup defaults
  to `fromVersion=0.104.0` → `toVersion=0.105.0` without requiring
  `ICODE_FROM_VERSION`.
- **Verification.** Release prep covers Go unit/race tests, renderer
  typecheck/vitest/Playwright, mobile and desktop tests, Linux packaging, real
  packaged Electron continuity, legacy v0.102 and official v0.104.0
  upgrade/downgrade flows, and Windows/macOS cross-compilation. Platform
  runtime items without real hosts remain tracked in
  `verification/upgrade-continuity/report.md`.

### Fixed

- **Windows platform CI and named-pipe IPC.** `localipc.Path()` is now
  idempotent for already-mapped `\\.\pipe\` endpoints and named pipes use
  overlapped handles so full-duplex JSON-RPC cannot deadlock between a pending
  read and response write. This fixes `icode-sessiond`, the runtime manager
  control pipe and host control dialing on Windows; activity preparation now
  preserves inherited process environments when a terminal has no explicit
  `Env`, and the Windows integration tests use cross-platform shells and
  absolute helper paths.
- **macOS long runtime socket paths.** `runtime.Paths.ManagerSocket()` falls
  back to a deterministic per-user short socket path derived from the runtime
  root hash when the default state path would exceed the Unix `sun_path`
  limit, keeping manager and CLI sockets identical. Continuity, localipc and
  runtime tests use short socket directories and exercise the fallback.
- **macOS runtime signature checks.** Synthetic test payloads and continuity
  test binaries are ad-hoc signed with the frozen `dev.icode.runtime`
  identifier before staging; production `VerifyPlatformSignature` behavior is
  unchanged. Dev/CI macOS packaging ad-hoc signs runtime helpers when no
  Developer ID is configured, and `ICODE_RELEASE=1` still requires a real
  signing identity (and now passes it to `codesign --sign`).
- **Windows login-start long paths.** The optional login task is created from
  a UTF-16 Task Scheduler XML definition (`schtasks /Create /XML`) with the
  current user's logon trigger and interactive-token principal, avoiding the
  261-character `/TR` limit; enable, detection and disable are verified with a
  long launcher/profile path.
- **Renderer composer autofocus race.** The initial 30 ms composer autofocus
  no longer steals focus from a control focused during the delay (such as the
  background-task dock toggle after Escape); a deterministic fake-timer
  regression test covers the case.
- **Chat permission/question state ordering.** Pending permission and question
  requests now mark their turn `waiting_input` before the request row is
  recorded, so history snapshots cannot briefly report a pending request on a
  still-streaming turn.
- **Session daemon registry shutdown race.** Slot registry writes are
  serialized with shutdown and skipped once shutdown begins, so a terminal or
  chat exiting concurrently cannot recreate `slots/<slot>.json` after cleanup
  (fixes the macOS Go CI temp-directory cleanup race).
- **Windows CI verification record.** `verification/upgrade-continuity/report.md`
  now records master CI run 52719591445, its four failing jobs, root causes
  and the corresponding fixes.

## [0.104.0] - 2026-12-30

### Added

- **Prompt Sprite Bot identity (Direction A).** Every Bot is drawn as one of
  12 original vector characters derived from terminal glyphs — chevron `>`,
  plus `+`, query `?`, at `@`, glob `*`, tilde `~`, hash `#`, slash `/`,
  cursor `▮`, brace `{ }`, bang `!`, and percent `%` — each with a complete
  full character for 40px+ surfaces and the 112px picker preview and a
  dedicated compact drawing for 18–28px rows, plus six matte accents
  (Cobalt, Teal, Plum, Terracotta, Rosewood, Slate), two capsule eyes with a
  subtle blink that respects reduced motion, and original SVG plus
  transparent PNG assets.
- **Deterministic identity resolution across TypeScript and Go.** Shared
  identity rules and the host `botavatar` package resolve a stored
  sprite/accent, known crew names and role hints, or a stable FNV-1a hash of
  the legacy shape/color and id; new Bots get a deterministic default
  (injectable in tests); `legacyAvatarFor` mirrors the identity back to
  legacy shape/color. A cross-language fixture locks TS ↔ Go parity.
- **Flat Sprite Picker.** Bot Settings and New Bot replace the old
  Shape × Color editor with a single-layer picker: 112px full preview, a
  12-sprite radio grid and six accent swatches, keyboard navigation, and
  save-to-everywhere sync. New Bot suggests a deterministic sprite from the
  name/role until the person picks one.
- **Group `{ }` mark and group member sync.** Group rooms frame up to three
  compact member sprites between braces with a mono `+N` (0/1/2/3/5+
  members) in sidebar rows and the larger header mark. Editing a Bot's
  identity updates its sidebar row, reply heads, member panel and group
  marks without reopening chats; `bot.update` and confirmed harness switches
  keep the same identity fields.
- **Prompt Sprite persistence and compatibility.** Host schema v16 adds
  `bots.avatar_sprite`/`avatar_accent`; API schema v13 adds
  `bot_group_members.avatar_sprite`/`avatar_accent` on top of the v12 Group
  Chat contract. Migrations are additive and leave legacy rows untouched —
  old Bots resolve deterministically on read — while protocol fields
  (`avatarSprite`/`avatarAccent`) are optional and old clients keep working
  with legacy shape/color. Invalid sprite/accent values are rejected.
- **Verification.** Unit, Go, Playwright and real Electron verification
  cover 12-sprite asset checks, legacy migration and restart stability,
  picker and save sync, group marks and member changes, decoupled
  Working/Needs you/Idle/Stopped states, light/dark harness comparison, and
  harness switch with identity preserved.

### Changed

- **Bot avatars and status are decoupled.** Bot rows, reply heads, member
  rows, pickers, workspace headers and empty states all use Prompt Sprites;
  the old Shape × Color editor and status-driven avatar styling (opacity
  fade for Stopped, eye reshaping for Working/Needs you) are removed.
  Status is shown only by the status dot and label; Stopped sprites stay at
  full opacity and only the capsule eyes blink.

## [0.103.1] - 2026-12-30

### Fixed

- **Readable chat file paths in edit, tool, and turn-diff rows.** Chat
  transcripts now display workspace-relative file paths with a muted directory
  and a primary file name, shortening only the middle of long directories so
  the file name, `+N −N` stats, and disclosure chevron stay visible. The full
  absolute path is preserved in tooltips, accessible labels, and raw row data,
  and duplicate absolute/relative file events collapse to one row. Renames
  format both sides the same way, workspace-outside paths fall back to
  `~/...` or a shortened tail with an outside marker, and missing workspace
  roots use a readable tail instead of a full absolute path. Path-like tool
  targets (such as Read and Write) use the same display while command, URL,
  query, and pattern targets stay unchanged; unified Group Chat member turns
  and mobile chat rows share the same display rules.

## [0.103.0] - 2026-12-30

### Added

- **Unified Group Chat model.** A Group is a single Chat: owner posts and
  member replies live on one timeline (`BotGroupPost` roots) with no Rooms,
  Threads, side chats, or per-thread seats. Each member has one Seat Session
  per Group; Group turns bind their Seat Session `sessionId` and
  host turn operation id (`operationId`), while removing a member keeps the former seat's
  history read-only and re-adding creates a new seat. Deleting a Group removes
  its seats and workspace.
- **Group Chat on the shared chat stack.** Group seats bridge the shared Chat
  controller, transcript projection, row renderer, composer, request card,
  queue cards, subagent view, and background-task dock instead of a separate
  chat UI. Group turns render shared work folds, edit diffs, turn diff
  rollups, subagent rows with full subagent history, background tasks,
  compaction rows, and reply/file links.
- **Group composer and audience controls.** Room composer supports member
  `@` mentions, ReplyMode (default responder / all bots / mentions only), live
  audience preview, per-recipient model/permission metadata, Codex context
  usage ring, per-room draft restore, `@Name /compact [instructions]` command
  audience handling, quoted replies that automatically address the quoted
  member, and Escape-to-stop while the picker is closed.
- **Approvals, queue, stop, and handoff controls.** Multi-member approval dock
  with member switcher, shared permission/question cards, durable dock
  receipts, and request cancellation; Group-level per-seat queue with
  Steer (real host `session.steer`), Send now (real `BotWake`), Edit/Delete,
  paused queue with Resume, and busy explanations; per-member and whole-room
  Stop cutoff that retains queued turns and lets new posts continue; durable
  handoff reservation, active-target and cutoff deduplication, and handoff
  limit reporting.
- **Group sidebar, status, and worker strip.** Right sidebar with Items,
  Members, and Files: Items aggregates Needs you / Workers / Background /
  Recent with member filters; Members shows unique seat ids, roles, presence,
  coordinator selection, and Stop member; Files keeps shared/member workspace
  trees and writer-aware file links. Header derives Working / Waiting / Idle /
  Stopped / Offline with a note, and the worker strip keeps repository Worker
  Sessions separate from seat background tasks.
- **Group API, host, and persistence.** API schema v12 adds Group revision,
  per-member stop cutoff, Group post commands, turn `session_id`/outcome/
  duration/frozen snapshots/queue fields/handoff state, and seat keep-history
  cleanup; new endpoints cover per-member stop, queue resume, steer, send now,
  and queue edit/delete. Group responses use `GroupMemberClose{KeepHistory}`,
  new seats skip resume, and turn completion keeps real host usage data.
  Frozen journal snapshots keep former-seat history readable when a seat is
  unavailable.
- **Group Chat verification evidence.** `verification/group-chat/` includes
  the contract, Coverage 44/44 report (C01–C22, I01–I22), Go/TypeScript/Vitest/
  UI-boundary/Playwright results, a real-Electron recording, 19 light/dark
  2560×1440 screenshots, raw logs, and an independent APPROVE review.

### Fixed

- **Live Group turns after wake.** Turns started from a room wake now emit
  `turn.started` even when a turn row already exists, and live turn projection
  synthesizes in-progress state so streaming deltas and file rows appear
  immediately.
- **Codex context usage retained after turn completion.** Host turn finish
  preserves usage written during a running turn (`usage_json` coalesce), so
  the real Codex context window stays available in history and after reload.
- **Stopping a Group member no longer drops queued turns.** Stop cancels
  active/delivering/waiting turns only; queued turns remain paused, and Resume
  or a new post can deliver them without losing history.
- **Approval decisions stay in the dock.** Answers call the real host
  permission/question response path and leave a durable receipt in the
  approval dock; the transcript no longer duplicates receipts.

### Notes

- **Group queue model.** Group queues are stored as Group-level queued turns
  per seat, not in the host seat `chat_queue`; Steer and Send now still call
  the real host `session.steer` and `BotWake` paths.
- **Approval answers in the room.** Consistent with the confirmed product
  decision, approval answers go directly to the host with a durable dock
  receipt and do not create a room owner post; this differs from the Orca
  room-post model.
- **Deferred concepts.** Room/Thread/per-thread seats, remote members and
  remote asks, peer mail, automation/item/report-generated posts, cross-thread
  Items, non-Claude compact events, non-Codex context windows, full offline
  subagent history for frozen turns, quiet wake, usage-limit lines, and
  unread/latest preview remain out of scope for this release and are not
  fabricated.
- **Verification notes.** The real-Electron recording is H.264 1920×1140
  (1920×1080 app frame plus a 60px subtitle bar); 2560×1440 evidence is
  provided by the 19 light/dark screenshots. The `compact_failed` warning is
  covered by Playwright/unit fixtures rather than the recorded Claude run.

## [0.102.0] - 2026-12-30

### Added

- **Safe Bot harness switching.** Changing a Bot's Harness in Bot settings
  with active chats now requires confirmation: the current Bot chats are
  stopped and archived (transcripts kept), the Bot configuration is updated,
  and a new Home Chat launches with the new Harness plus the selected
  provider, model, permission mode, and instructions. Failures roll back the
  old Bot configuration and restore/resume the previous chats. A new internal
  host method `bot.updateSwitch` performs the confirmed switch; older hosts
  return `host_unsupported` before changing anything and must be updated.
- **Legacy harness mismatch recovery.** When a Bot's configured Harness
  differs from its active Home Chat, Bot Chat and Bot settings show the chat's
  actual agent with a banner and a Start fresh repair action; no automatic
  migration is performed. Stale providers fail clearly and link to Bot
  settings, where the Provider field warns and requires a matching provider
  or Machine default.
- **Bot Harness switch verification evidence.** `verification/bot-harness-switch/`
  adds Go/Vitest/Playwright coverage and real-Electron verification evidence
  (screenshots, recording, raw logs, and independent review) for the switch,
  rollback, legacy repair, and stale-provider flows.

### Fixed

- **Bot chats bound to the old Harness after switching.** Existing Home Chats
  no longer silently keep running the previous Harness/provider handle while
  Bot settings show a different agent; switching replaces the chat instead of
  mutating existing sessions.
- **Group seats stay on their current agent during a switch.** Existing group
  room seats are not archived or modified; newly created or rebuilt seats use
  the Bot's new Harness. Provider/model/instructions changes apply to new
  chats while permission mode continues to sync immediately.

### Notes

- **Upgrade recovery.** If a Bot's configured Harness and existing Home Chat
  differ after upgrading, open the Bot page and follow the banner's Start
  fresh action (or switch Harness in Bot settings and confirm). Remote or
  older hosts must be updated to a host version that supports
  `bot.updateSwitch`.
- Real Antigravity end-to-end verification with a signed-in account remains
  a post-release smoke; this release verified Antigravity through the
  repository's ACP fixture wired through the real bridge adapter, host, API,
  and Session store.

## [0.101.0] - 2026-12-30

### Added

- **Antigravity harness mark.** Session rows now render the Antigravity mark
  on a light tile instead of the letter-tile fallback; the Antigravity
  trademark notice was added to NOTICE.

### Fixed

- **Mobile reasoning time.** Durations of 59.5 and 119.5 seconds now display
  as `1m` and `2m` instead of `60s` and `1m 60s`.

## [0.100.0] - 2026-12-30

### Added

- **Shared session chat surface for Worktree Chat and Bot Chat.** Both
  containers now render one `ChatSessionPane` backed by a shared Session
  view-model/controller, with container chrome (Worktree tabs/Inspector, Bot
  identity/Files/Worker strip/Bot Activity) kept separate from Session state.
  Worktree and Bot Chat gain the prototype concepts: active-turn status row
  with elapsed time and Stop, completed-turn work fold, per-file turn diff
  rollup, inline subagent details with full-history Open, background task rows
  plus dock roster with Stop/Stop all, queue cards with Steer/Send now/Delete,
  request cards with Allow once/Allow for session/Deny and dock receipts,
  compacted-context rows, and a real-usage context ring.
- **Reproducible chat UI verification evidence.** `verification/chat-ui/`
  records the implementation contract, real-Electron/Session-runtime harness,
  a 158s H.264 walkthrough with burned Chinese subtitles, 15 2560x1440
  light/dark screenshots, machine-readable `coverage.json`, raw test/ffprobe
  logs, and independent reviewer approval (36/36 concepts/interactions).

### Fixed

- **Session Activity after stopping a turn.** A live session with no active
  turn, request, or background task now reports Idle immediately instead of
  keeping a stale host `Working` state; Session snapshots refresh when an
  active turn settles or background tasks finish.
- **Queue, request, and task dock consistency.** Queued Send now creates the
  optimistic turn from the host turn id, resolved permission/question requests
  resume waiting turns, and the task dock keeps the current task run while
  retiring older settled runs.

## [0.99.2] - 2026-12-29

### Fixed

- **Windows test suite for worker worktree cleanup.** The worktree prune and
  reconcile tests now assert the checkout's leaf name instead of the full path
  git prints (which differs from `filepath.Join` in separator and letter case on
  Windows). Fixes the Windows CI failure that blocked the v0.99.0/v0.99.1
  release builds; no app behaviour change.

## [0.99.1] - 2026-12-29

### Fixed

- **Windows test suite for worker worktree cleanup.** The worktree prune and
  reconcile tests now compare `git worktree list` paths with the forward slashes
  git prints on every platform (fixes the Windows CI failure that blocked the
  v0.99.0 release build; no app behaviour change).

## [0.99.0] - 2026-12-29

### Added

- **Worker worktree reuse, readable branches and automatic cleanup.** Workers
  can now start in an existing managed worktree (`worker start --worktree
  <worktreeId>` or `--worktree branch:<name>`) instead of always creating a new
  worktree and branch — useful for verification and follow-ups on the same
  code. Cleanup for these shared-worktree workers removes only their session.
  New workers without `--branch` get a readable `icode/<title-slug>` branch
  name with `-2`, `-3` collision suffixes instead of `icode/wt_<hash>`. Merged,
  clean, idle worker-created worktrees are cleaned up automatically after a
  24-hour grace period (the session, worktree and merged branch), while
  unmerged, dirty, active, shared and primary checkouts are never touched.
  Bot and group prompt guidance now prefers reuse (`worker send` and the same
  worktree for checks) over opening more worktrees.

### Fixed

- **Stale Git worktree metadata from temporary profiles.** Host startup
  reconcile and teardown now prune prunable Git worktree registrations left in
  registered repositories when a temporary profile's worktrees disappear.

## [0.98.0] - 2026-12-29

### Added

- **Unified chat composer.** Chat, Bot Chat and Group Chat now share the same
  composer kernel, attachment handling and `@` mention picker. Group rooms use
  the shared picker with keyboard, mouse and multi-word member filtering.
- **Shared resizable right sidebar with Activity.** Bot Chat and Group Chat now
  use one right-sidebar shell with persisted width, drag/keyboard resize and
  closable tabs. Bot Chat's former Workers tab is **Activity** (needs-you,
  working, finished); Group Chat opens on a new **Activity** tab aggregating
  member pending requests and active workers, followed by **Members** and
  **Files**.
- **Audio and video preview for Bot, group and member files.** Media now streams
  through new `/file/media` endpoints with HTTP byte ranges for rooms, group
  members and Bot workspaces, backed by new `bot.file.stat/range` and
  `group.file.stat/range` host methods. Bot and Group file viewers reuse the
  shared `MediaPreview` player, so video seeking and audio playback work from
  file trees and Markdown links instead of showing a binary fallback.

### Changed

- Bot Chat and Group Chat sidebars default to Activity-first layouts while
  keeping inactive panels mounted so file trees survive tab switches.

## [0.97.0] - 2026-12-29

### Added

- **Group room worker cards and follow-up reports.** A repository worker started
  from a group room now shows as a card under the turn that dispatched it — with
  status, branch, elapsed time, error/report preview, Open and Stop — and its
  completion, failure, or input request wakes the member in the same room post
  instead of disappearing into its private seat session. Member rows also show
  a `worker` badge beside the name so it is no longer truncated behind host
  labels.

### Fixed

- **Provider errors in group rooms.** A turn whose only reply is a provider API
  error (for example `API Error: 402 Insufficient Balance`) now ends as a
  failed turn with a concise, actionable message and the room's Retry action
  instead of posting the raw error as a completed reply. Worker harness provider
  errors are treated the same way.
- **Group reply discipline.** Room prompts tell members to dispatch a worker in
  one short line, keep owner-facing updates concise, and keep worker briefs,
  worktree paths, CLI/relay details, and implementation checklists out of the
  room; the worker card carries the structured status. Members woken by a
  hand-off or worker update now hand a finished result or owner confirmation
  back to the room's Coordinator (via a real `@Name` mention) so the chain
  does not strand on a non-coordinator's message.

## [0.96.0] - 2026-12-29

### Added

- **Image paste in group rooms.** Paste an image from the clipboard (Ctrl/Cmd+V)
  into a group room composer to preview, remove, and send it with optional text.
  The image shows in the posted message and persists across reloads, and bots
  in the room can open and read the attached image — remote members receive a
  staged copy on their own computer. Bot chat image paste keeps working through
  the shared composer.
- **Group room progress and hand-off visibility.** A running member turn now
  streams its partial reply while working; a completed reply lists the members
  it actually handed off to (`Handed off to …`); and a member whose background
  repository worker is running shows `N worker(s)` plus Working presence even
  when its seat has no active turn. Room prompts tell bots to keep replies
  concise, use `@Name` only for concrete hand-offs (no acknowledgement
  ping-pong), and never claim a hand-off or verification that was not mentioned.

### Fixed

- **Automatic WSL Bot API access.** A managed WSL host now gets a guest-local
  Bot API forwarder from `wsl-bridge` (bound to the WSL-facing interface) and
  the API CA copied into the guest, so `icodectl` inside Bot chats reaches the
  control plane through `https://127.0.0.1:<port>` without a manual relay or
  per-command `ICODE_API_URL`/`ICODE_API_CA` overrides. The forwarder follows
  the API's ephemeral port across restarts.

## [0.95.1] - 2026-12-27

### Added

- **Group Coordinator (总管) and Replies modes.** A room now decides who
  answers posts that mention nobody: a chosen member (the Coordinator, 总管),
  all bots, or only mentioned bots. `Replies:` sits beside the composer and
  switches between All bots, any current member, and Only when mentioned;
  explicit `@Name` and `@everyone` always override it. Default repliers can
  hand work off by mentioning other members, the Members dock marks the
  Coordinator and its context menu gains Make coordinator, and removing the
  Coordinator falls back to Only when mentioned. Posts that reach no bot show
  "No bot was asked. Mention one with @Name or change Replies." The API
  stores `replyMode` (database v8; migrated rooms default to mentioned-only),
  accepts it on create and update, and exposes it in room snapshots.
- **Orca-style grouping UI.** New group and Manage members now share one
  picker: a name with a face-cluster preview and a suggestion built from the
  picked bots, at least two bots when creating, search, picked count, role
  and computer grouping, distinct-name checks, and the specific reason the
  form cannot be submitted. The Coordinator can be chosen while creating.

### Fixed

- **Shared workspace computer is derived, not asked.** The New group dialog
  no longer defaults Room computer to a host with no bots, which made Create
  impossible when every bot lived on another computer. The shared workspace
  computer now follows the picked bots (same computer, or the local one when
  picked, otherwise the first picked bot's computer) and can only be
  overridden among computers the picked bots live on.

## [0.95.0] - 2026-12-27

### Added

- **Bot group chats.** Bots can now work together in a group room alongside
  single Bots in the Bots sidebar: a room row shows stacked member faces,
  status, and working / Needs you counts. Rooms can be created, renamed,
  stopped, and deleted from the sidebar or room menu, and can mix Bots from
  the room's computer and other connected computers.
- **Mention posts and grouped replies.** Post in a room and mention members
  with `@Name` or `@everyone` (multi-word names supported; code spans
  ignored). Each mentioned Bot runs its own turn in its dedicated room
  session and its reply appears under the post, with avatars, roles, relative
  times, working / queued / offline / failed states, retry, and file links.
  Members can mention each other to hand work off, with per-post turn budgets
  that stop loops.
- **Room approvals.** Member permission and question requests are pinned
  above the composer in a group approval dock; any room viewer can answer,
  the first answer wins, and the decision leaves a receipt in the room.
  Pending requests survive room and API restarts.
- **Shared room workspace.** Every room host gets a `group-<slug>` workspace
  folder; members hosted there run in it, and the room's **Files** dock
  browses it with writer attribution, opening files in the centered viewer
  with `Room Chat` + file tabs, cross-file links, and clickable workspace
  paths in replies. Files changed by members on other computers are grouped
  under their computer and member, and open through that Bot's workspace.
- **Members dock and member menu.** The room's right dock has **Members** and
  **Files** tabs. Members shows each Bot's role, computer, and presence;
  **Add or remove members** manages the roster with duplicate-name and
  at-least-one-local-Bot validation. Right-click a member to open its chat,
  insert a mention, or remove it from the room with confirmation.
- **Host, API, and live updates.** Host schema v15 adds group workspaces and
  room member sessions (hidden from a Bot's Home Chat list and cleaned up
  with the Bot), with `group.workspace.*`, `group.member.*`, and
  `group.files.*` RPCs. The API server adds room timeline/orchestration
  tables and a group service for mention fan-out, turn polling, hand-offs,
  approvals, offline host queueing, recovery, and cleanup, plus group HTTP
  routes and a `/v1/groups/events` WebSocket for live room updates.

## [0.94.1] - 2026-12-26

### Fixed

- **Bots stay visible while Projects scrolls.** The left sidebar previously
  used one shared scroll container, so scrolling a long Projects list pushed
  the Bots section and its header out of view. Bots and Projects now scroll
  independently: the Bots section is capped at 40% of the sidebar height
  (natural height when shorter) with its own scroll and sticky header, and
  Projects fills the remaining space. A horizontal separator between them can
  be dragged, moved with the arrow keys, or double-clicked to reset, and its
  height is remembered per browser.

## [0.94.0] - 2026-12-26

### Added

- **Bot workspace files.** The Bot chat header now has a **Files** button
  beside **Workers**, and the right-hand Bot dock is a tabbed **Workers |
  Files** panel. The Files tab browses the Bot's workspace on its host with
  lazy folder expansion, paging (`Load more`), three-second silent refresh
  while visible, copy path, reveal in the OS file manager on the local host,
  active-file highlighting, and explicit loading, empty, and error states.
- **Bot file tabs and viewer.** Opening a file from the Files panel or from
  chat adds a tab beside a pinned **Home Chat** tab; the tab strip only
  appears while file tabs are open. The center opens a read-only viewer with
  rendered Markdown (Preview/Source toggle), read-only code and text through
  Monaco, raster and SVG image previews, relative Markdown links and images
  resolved inside the Bot workspace, reload/copy/reveal actions, and clear
  binary, too-large, missing, and retry states.
- **Clickable Bot file paths in chat.** In Bot chats only, inline code paths
  such as `notes/audit-pagination-rollout.md` and relative Markdown file
  links open the matching file tab; paths that leave the Bot workspace are
  refused with an error banner. Normal sessions and worker report cards are
  unchanged.
- **Bot file host and API.** New host RPCs `bot.files.list`, `bot.file.read`,
  and `bot.file.preview`, plus API routes
  `GET /v1/hosts/{hostId}/bots/{botId}/files`, `.../file`, and
  `.../file/preview`. The host resolves the Bot's workspace path from its Bot
  record and serves it through a confined `fsx` root, so traversal, absolute
  paths, symlink escapes, and binary/too-large limits behave like worktree
  files.

### Changed

- **Bot side dock.** Workers moved from a standalone panel into the shared
  Workers/Files dock; the header Files button and the dock tabs switch
  between them, and the close control is labelled "Close side panel".

## [0.93.0] - 2026-12-26

### Added

- **Worker cleanup from `icodectl`.** `icodectl worker cleanup <workerId>
  [--delete-branch] [--json]` cleans up a finished worker through the same path
  as the desktop Clean up… action: it removes the worker's session and worktree
  (and the branch with `--delete-branch`) and marks the worker cleaned while
  keeping its report and record. Active workers are rejected with a hint to
  stop them first. The Bot guide now teaches Bots to clean up workers after
  merging their branch instead of deleting worktrees with plain Git commands.
- **Bot cleanup API.** `POST /v1/bot/workers/{workerId}/cleanup` accepts an
  optional `{deleteBranch}` body and is scoped to the calling Bot. Cleanup
  responses can include `warnings` when the branch could not be deleted.

### Changed

- **Idempotent cleanup.** A worker whose worktree is already gone (the host
  reports `worktree_not_found`) is now marked cleaned instead of failing, and
  branch-deletion failures are reported as warnings in both the user and Bot
  cleanup responses.

## [0.92.1] - 2026-12-26

### Fixed

- **Restoring file tabs no longer steals the sidebar selection.** Leaving the
  Bot or Settings view for a project session could jump the selection and the
  center view back to a previously active worktree: hot-exit restore ran again
  when the workbench remounted and applied its saved active worktree. The
  hot-exit keeper now stays mounted across view switches, restores only once
  per page load, adopts the saved active worktree only when there is none,
  and never overrides a selection or navigation made after the restore began.
  Unsaved
  buffer protection also stays active while Bot or Settings views are open.

## [0.92.0] - 2026-12-26

### Added

- **Antigravity harness.** Google Antigravity CLI (`agy`) is now a first-class
  harness alongside Claude Code, Codex, OpenCode, and Pi, both as a terminal
  harness (resume via `agy --conversation` / `--continue`, version detection,
  and "Start without prompts" via `--dangerously-skip-permissions`) and as a
  structured Chat harness. Structured chats run `agy acp` (Antigravity's Agent
  Client Protocol server): sessions create and resume over ACP, assistant
  text, reasoning, tool calls, plans, and usage stream into the Chat UI with
  Antigravity's tool fields normalized, permission requests and questions map
  to the usual approval cards, Bot instructions are appended through
  `_meta.antigravity.systemPrompt.append`, and models come from `agy models`.
- **Antigravity capability gate and errors.** Chats require an Antigravity
  CLI that answers as an ACP server (version 1.5.5 or newer with resume and
  system-prompt support) and otherwise report a clear "run `agy update`"
  error. An unsigned CLI surfaces "Antigravity CLI is not signed in. Run
  `agy login` on the host, then try again." Antigravity labels were added to
  session rows, the inspector, review targets, and the new-session dialog.

## [0.91.0] - 2026-12-25

### Added

- **Clean up finished workers.** Finished workers in the Workers dock and
  worker report cards now offer **Clean up…**: it previews the worktree's
  uncommitted files, unmerged commits, and sessions, then removes the worker
  session and worktree (with an optional, unchecked by default "Delete the
  branch too"), reusing the worktree removal dialog. Cleaned workers are
  marked **Cleaned up** and can no longer be opened or cleaned again; their
  dispatch record and report remain available.
- **Worker cleanup API and storage.** New
  `POST /v1/hosts/{hostId}/bots/{botId}/workers/{workerId}/cleanup` endpoint
  removes a settled worker's session and worktree through the worker's host
  (`removeSessions: true`). It rejects active workers and workers without a
  worktree, returns the current worker when already cleaned, and reports a
  missing host as offline. API database schema v6 adds `cleaned_at` to
  `bot_dispatches`, exposed as `cleanedAt` on worker snapshots.

### Fixed

- **Removing missing worktrees.** "Remove worktree…" is now available for
  managed worktrees whose folder is missing, not only ready ones. The removal
  dialog explains that the folder is missing, shows uncommitted files as
  unknown, and disables deleting a branch that no longer exists.
- **Branch deletion on a missing worktree.** Removing a worktree whose
  checkout path is already gone now honors "Delete the branch too" instead of
  leaving the branch behind (Git still keeps branches checked out elsewhere).

## [0.90.0] - 2026-12-25

### Added

- **Start fresh in Bot chat.** The Bot workspace header menu now offers
  **Start fresh…**: after a confirmation dialog, the current conversation is
  stopped and archived and a new live conversation starts as the Bot's only
  chat. Archived conversations stay in host storage but are hidden from the
  Bot; if archiving or launching fails, the previous conversation is restored.
  There is no archived-conversation browser UI yet.

### Changed

- **One chat per Bot.** Bot workspaces now have a single conversation. The
  chat tab strip, side chats, the `+` new-chat button, tab keyboard
  navigation, and the tab context menu are gone; parallel work continues
  through repository workers in their own worktrees.
- **Bot workspace header.** The workspace opens with a header showing the Bot
  avatar, name, and status (Idle, Working, Needs you, Stopped) beside the
  Workers button and a `⋯` menu. Stop and Resume stay in the sidebar row menu
  and the stopped banner.
- **Workers panel simplification.** The Workers dock and the worker strip
  above the composer show a Bot's workers without per-chat filtering or
  chat-title suffixes. Worker dispatch, status, and `botChatId` routing are
  unchanged.
- **Host schema v14.** Sessions gain an archived flag. Existing side chats
  (`botHome = false`) are marked archived instead of being deleted, and the
  unique Home-chat index now covers only active chats so a replacement Home
  can sit beside the archived one.

### Removed

- Side-chat creation: `POST /v1/hosts/{hostId}/bots/{botId}/chats`, the
  `bot.chatCreate` host method, the `createBotChat` client call, and the Bot
  chat tab UI. The new `POST /v1/hosts/{hostId}/bots/{botId}/chats/fresh`
  endpoint (host method `bot.chatFresh`) powers Start fresh.

### Fixed

- Review-thread reveal now stops its retry loop once the document is gone,
  fixing an intermittent unhandled-error failure in the renderer test suite.

## [0.89.0] - 2026-12-24

### Added

- **Worker approvals and questions in Bot chat.** Waiting workers now pin their
  pending permission or question above the originating Bot chat composer, with
  Allow once / Allow for session / Deny and option-plus-free-text answers.
  Requests shown in the wrong chat stay visible through tab status dots, the
  Bot row, and the Workers panel.
- **Coordinator handling for workers.** Questions can be answered by the Bot
  from the task brief or handed back to the person with `worker defer`;
  permission requests can be denied with a reason, and single-action approvals
  are available only when the new per-Bot Coordinator approvals setting is on.
  `Allow for session` and person-only prompts always require a person, and the
  first answer wins.
- **Durable worker receipts.** Answers, denials, deferrals, and stops append
  compact receipt events to both the originating Bot chat and the worker
  session. Receipts are deduplicated and retried if a host is temporarily
  offline, and stale coordinator wakes are hidden from the transcript.
- **Worker-focused Bot workspace.** The Workers panel is hidden by default and
  opens from the tab strip, grouped into Needs you, Working, and Finished with
  whole-row open and hover Stop. Active workers for the current chat appear in a
  compact strip above the composer, and Bot chat tabs reflect worker status.
- **Origin chat navigation and report review.** Opening a worker remains a
  normal worktree session, while clicking the Bot row returns to the chat that
  dispatched it. Worker report cards now show elapsed time and changed-file
  stats, with Open worker and Review changes actions into the worktree session
  and its All changes tab.
- **Worker coordinator CLI and storage.** `icodectl` gains `worker answer`,
  `worker approve`, `worker deny`, and `worker defer`, and worker reads include
  pending request details. Host schema v13 stores the per-Bot Coordinator
  approvals switch; API schema v5 stores pending request snapshots, report
  stats, and worker receipts.

### Changed

- Bot worker wake prompts include request details, task context, and the
  coordinator actions allowed for the current approvals setting.
- Completed worker report wakes now include duration and changed-file summary
  lines instead of only the final message.

## [0.88.0] - 2026-12-24

### Added

- **Bot repository workers across hosts.** Bots can now dispatch coding work
  to any repository on any connected host with `icodectl`. `repo list` discovers
  repositories, while `worker start/list/show/read/send/stop` runs workers in
  their own managed Git worktrees and normal Chat sessions using the Bot's
  harness, provider, model, and permission mode. Up to four workers can be
  active per Bot; completed workers stop automatically and follow-ups resume
  the same session.
- **Automatic worker reports and wakes.** Each Bot chat receives the worker CLI
  and a short usage guide. Workers that finish, fail, or wait for
  permission/input send a report back to the dispatching Bot chat, waking it
  when live and idle and holding mail while the chat is busy or stopped.
  Waiting and failed workers surface on the Bot row.
- **Workers dock and report cards.** Bot workspaces now include a Workers panel
  with live status, branch, host/repo, report preview, Stop, and Open session.
  Worker reports render as compact transcript cards with title, status,
  repo/branch, and Markdown body; Open session jumps to the worker's worktree
  chat.
- **Bot-scoped CLI credentials.** Hosts mint signed, revocable Bot CLI tokens
  scoped to host, Bot, and chat; tokens are revoked when a Bot is deleted or its
  host is removed. The CLI is packaged as `icodectl` with a built-in
  `icodelet bot-cli` fallback for WSL and remote hosts.
- **Storage migrations.** Host schema v12 records chat-turn origin and worker
  reference; API schema v4 stores Bot CLI tokens, worker dispatches, and pending
  mail. Deleting a Bot or revoking its host stops active workers and cleans up
  tracking while preserving project worktrees and sessions.

### Changed

- Bot workspaces load worker summaries alongside chats, and sidebar status
  aggregates running and waiting workers as Working or Needs you.

## [0.87.1] - 2026-12-23

### Fixed

- **Bot workspace folder picker.** New bot and editable Bot settings now include
  a Browse button backed by the host directory browser, so a Bot workspace can
  be chosen from real host folders instead of typed manually. Workspace paths
  stay read-only once the Bot has chats.

## [0.87.0] - 2026-12-23

### Added

- **Bots with private workspaces.** Global Bots on each host now have their own
  configurable workspace, visual identity (8 shapes × 10 colors), Name, Role,
  Harness, permission mode, host, model, and operating instructions. The
  desktop sidebar lists Bots beside projects with live Home-chat status and a
  row menu for Open chat, Stop/Resume, Bot settings, Copy workspace path, and
  Delete bot.
- **Bot Chat and instruction injection.** Bots open into the existing Chat UI
  with a Home chat plus side chats. Instructions are appended to every Bot
  chat's harness system prompt when the harness advertises support, Model is
  persisted per chat, and lifecycle is limited to Stop/Resume with a stopped
  banner, disabled composer, and synced tab, sidebar, and Lifecycle state.
  Deleting a Bot stops its chats and removes its managed workspace without
  touching project worktrees or sessions.
- **Bot storage and APIs.** Host schema v11 adds global Bot records, Bot-targeted
  chat sessions, and per-chat model persistence with automatic migration,
  exposed through host RPC, HTTP endpoints, and the desktop client.

## [0.86.4] - 2026-12-23

### Added

- **Android terminal input and link actions.** The mobile workbench shell now
  shows a direct terminal input bar so tapping opens the Android keyboard,
  forwards typed bytes/backspace/Enter, and keeps the terminal and key rail
  above the IME. Tapping terminal URLs and file paths opens the link action
  popover on touch; mobile hides host-only open/reveal actions.

### Fixed

- **Android mobile actions with empty bodies.** The pinned OkHttp transport
  now sends an explicit empty body for bodyless POST endpoints, restoring
  mark-read, acknowledge, stop-turn, and queue actions.
- **Android WebView opaque-origin cookie access.** Shell API requests no
  longer throw when `document.cookie` is unavailable, restoring Terminal and
  Changes requests.
- **Chat composer and shell hidden by the Android keyboard.** Edge-to-edge
  windows now lift chat and terminal content by the reported IME height.
- **Native document attachments.** Files chosen through the system picker are
  read through `expo-file-system` so uploads no longer fail with
  `The file could not be read.`
- **Notification reliability.** Permission status refreshes when returning
  from system settings; notification taps open the target session after
  cold start or process death with a retained task.
- **Session and Inbox polish.** The session actions sheet respects the bottom
  safe area, failed "Load earlier messages" requests show an error, and the
  Inbox "across N hosts" count distinguishes paired desktops.
- **Pairing error clarity.** TLS certificate fingerprint mismatches now show a
  readable message instead of a native exception.

## [0.86.3] - 2026-12-22

### Fixed

- **Android 12 WebView compatibility for the mobile workbench shell.** The
  host-delivered shell now builds for ES2019, unwraps Tailwind's cascade layers
  and includes small `structuredClone`/`Array.prototype.at`-class polyfills so
  Android 12 AOSP WebViews (Chromium 91) can parse and style Changes, Files, and
  Terminal instead of failing with a syntax error or an unstyled page.
- **Android WebView crash when opening Terminal or Changes.** `ShellView` no
  longer forwards the iOS-only `dataDetectorTypes` prop to Android's Fabric
  WebView, whose generated prop parser rejected the string and aborted the app.

## [0.86.2] - 2026-12-22

### Fixed

- **Android no longer crashes on the Inbox screen.** Pressable controls used a
  raw CSS `cubic-bezier(...)` timing string that Reanimated rejects in native
  CSS transitions, throwing on the first rendered Button. The press transition
  now uses Reanimated's `cubicBezier()` helper; verified on Android 12 (API 31)
  and Android 16 (API 36).

## [0.86.1] - 2026-12-22

### Fixed

- **OSC 8 hyperlinks in TUI terminals open the browser again.** The link
  handler no longer discards `http(s)` OSC 8 payloads, which tools emit when
  `FORCE_HYPERLINK=1` is set, while still ignoring unsupported URI schemes and
  preserving file and `path:line` links. Re-entering the same link cell after
  its action popover closes now re-arms hover, and OSC hyperlink cells are
  recognized when withholding a click from a mouse-aware TUI.

## [0.86.0] - 2026-12-22

### Changed

- **Review notes now live in Changes instead of a separate Review tab.** The
  inspector is back to **Changes**, **Files**, and **History**. Whenever a
  worktree has review threads, a collapsible **Notes** shelf appears at the top
  of Changes with pending/sent/resolved/outdated counts, open threads grouped by
  file, folded Resolved and Outdated sections, Copy all, Clear all with
  confirmation, and **Finish review**. File rows show thread-count badges, and
  the shelf stays available after closing **All changes** or switching tabs.
- **Review controls stay contextual on diffs.** Single-file diffs and **All
  changes** keep inline thread cards, add a **Notes** index popover on the
  ReviewBar for jumping to any thread, fold Resolved threads at the bottom of
  each file, and show an empty-state hint when no notes exist. Clicking a shelf
  or index row scrolls to and highlights the matching inline thread.
- **Outdated threads are classified in the shelf.** Anchor checks run in the
  background with bounded concurrency and caching; truncated or binary diffs
  never mark threads outdated. Outdated threads stay out of Finish review and
  can be resolved or deleted from their folded section.
- **Unsaved note edits are guarded.** While an inline edit or reply contains
  unsaved text, Finish review, Resolve, Reopen, Delete, and Clear all are
  disabled until the draft is saved or discarded; edit and reply inputs share
  the 2000-character limit.
- **Review E2E coverage.** Added a Playwright review harness and fixture routes
  covering the Changes Notes shelf, diff annotation, Finish review delivery,
  Sent/Resolved/Reopen, All changes Viewed state, dirty-draft blocking, and
  Outdated classification.

### Fixed

- **Review threads follow files across staging changes.** Thread assignment now
  falls back to the file's current staged/unstaged/untracked/conflict scope
  instead of creating duplicate thread-only sections, and shelf navigation opens
  the scope where the file currently lives.

## [0.85.2] - 2026-12-21

### Changed

- **The `+` add-note button in diffs appears only on the hovered line.** The
  line-anchored review affordance is hidden until a diff row is hovered or the
  button receives keyboard focus, matching Orca and keeping diffs uncluttered.

## [0.85.1] - 2026-12-21

### Fixed

- **Android release APK no longer crashes immediately on launch.** Disable R8
  minification for Android release builds through the Expo config plugin
  `with-android-release-no-minify`. Expo SDK 58 enables R8 by default, and
  incomplete keep rules in Expo Modules v2 / `expo-crypto` stripped startup
  classes in minified release builds while debug builds worked.

## [0.85.0] - 2026-12-21

### Added

- **Review changes in place and send one Request changes to an agent.** Add
  line-anchored review threads to working-tree diffs, then finish the review
  from a diff, the new **Review** inspector tab, or the combined **All changes**
  center tab. Finish review batches every pending comment into one prompt for a
  chosen live agent session in the current worktree; chat sessions queue while
  busy, and idle terminal agents receive one bracketed-paste submission without
  stealing the terminal input lease. Threads stay in host SQLite as Pending,
  Sent, Outdated, or Resolved so a revision can be re-reviewed, replied to, or
  resolved without losing context. All changes stacks changed files with
  per-file Viewed markers that reset when a file's diff changes.

## [0.84.0] - 2026-12-20

### Added

- **Files tree clipboard works with the system file manager.** Copy files in
  the Files tree and paste them into Explorer or Finder on the local host, or
  copy files from the system file manager and press Ctrl/Cmd+V in the tree to
  import them. External imports reuse the drag-and-drop upload pipeline with
  progress, cancel, retry, undo, automatic conflict renaming, and support for
  local, WSL, and remote hosts. Paste always targets the selected folder (or
  the parent of the selected file), and the internal Cut/Copy/Paste state is
  shared across the workbench.

## [0.83.0] - 2026-12-20

### Added

- **The Files tree folds single-child folder chains.** Consecutive directories
  such as `src/features/auth` now render as one compact row in the right-side
  Files tree and its filter results. Selection, expansion, rename, drag, and
  open actions still target the deepest folder, and partially listed folders
  never merge. **Settings → Files → Compact folders** (on by default) restores
  the full hierarchy when turned off.

## [0.82.0] - 2026-12-20

### Added

- **Terminal links work again across desktop and mobile.** HTTP(S) URLs
  (including soft-wrapped links), OSC 8 hyperlinks, `file://` URIs, and
  worktree file paths are clickable in the terminal. A plain click opens a
  compact action popover with link/file actions and Copy; Cmd/Ctrl-click opens
  directly (Shift+Cmd/Ctrl opens a local file with the default app). File paths
  are verified against the host before becoming links and open in the center
  editor at their line; local hosts can also reveal or open them with the OS
  default app. Link clicks respect selections and are withheld from
  mouse-aware TUIs; hover shows destination tooltips. Hosts advertise OSC 8
  support with `FORCE_HYPERLINK=1`. On mobile, URLs open in the phone browser
  and file links open in the shell's file preview.

## [0.81.0] - 2026-12-20

### Added

- **Chat shows code edits as green/red diff cards across harnesses.** Claude
  Code edit/write tool results now appear as visible file-change rows with
  additions, deletions, and line-level coloring. The bridge emits
  `file.changed` from Claude's structured patch result when available; a
  shared projection fallback derives diffs from edit tool inputs for older
  transcripts and providers (including OpenCode and Pi), and expands Codex
  multi-file changes into one row per file. Desktop and mobile render the
  line-level green/red diff view, and mobile tool details also show diffs.

## [0.80.1] - 2026-12-20

### Fixed

- **Android mobile builds are now GMS-free.** The Android APK no longer bundles
  Google Play Services, Firebase, or ML Kit: pairing QR scanning uses ZXing
  through the local `icode-device` module, local notifications use Android's
  `NotificationManager`, and `expo-camera`/`expo-notifications` native code is
  excluded from Android autolinking. `expo-image-picker`'s optional Google
  Play Services metadata service is stripped from the merged manifest. This
  fixes immediate startup crashes on Huawei/EMUI and other devices without
  Google Play Services. CI now runs `mobile/scripts/verify-android-gms-free.mjs`
  against the release APK and fails if Google Android components return.

## [0.80.0] - 2026-12-19

### Added

- **iCode Mobile companion (preview).** A native Expo app in `mobile/` for
  paired desktops: QR pairing with an Ed25519 device-key proof and
  certificate-pinned HTTPS/WebSocket transport; an Inbox that aggregates live
  attention across paired desktops with inline permission and question
  actions; a searchable host → repo → worktree tree; native session chat with
  streaming transcripts, approvals, queued prompts, steer/stop, attachments,
  `@` file mentions, and `/` commands; and Settings with appearance, motion,
  notifications, and paired-desktop management.
- **Host-delivered workbench shell for mobile.** `icode-api` serves a
  versioned single-file shell at `GET /m/v1/shell` and read-only file/git
  routes on the mobile listener. The Session screen adds Chat, Terminal, and
  Changes tabs; Terminal reuses the shared terminal pane with a native key
  rail, and Changes/Files show git status, diffs, file browsing, and previews
  inside a hardened WebView bridged through a native read-only allowlist.
- **Mobile gateway and desktop controls.** `Settings → Mobile` enables a
  separate TLS mobile listener (off by default; the admin API stays
  loopback-only), shows a one-time pairing QR code and LAN endpoints, and lets
  you rename or revoke paired devices. Mobile device tokens reach only `/m/v1`
  session and read-only workbench routes, never admin endpoints.
- **Mobile packaging in CI.** New `Mobile package (Android)` and `Mobile
  package (iOS)` jobs prebuild the native projects and produce APK/AAB and
  IPA/unsigned iOS artifacts. Release builds attach Android packages and any
  signed IPA to the GitHub Release; Android uses the template debug key and
  iOS produces an unsigned device app until signing secrets are configured.

### Changed

- Mobile screens follow the mobile concept: brand header and online-hosts
  pill, large page titles, attention cards with inline Deny/Allow and numbered
  choices, Working now and Done rows, swipe-to-dismiss for terminal attention,
  and an inline host tree. Session chat uses flat tool/file checklist rows,
  inline request cards, and a two-row composer with harness chip, `@` file
  mentions, `/` command picker, and square send button.
- Mobile motion and input polish: press-scale feedback, animated segmented
  control and scanner sweep, haptics on pairing and destructive actions,
  44pt touch targets, and an in-app Settings → Motion toggle.

## [0.79.0] - 2026-12-18

### Added

- Windows now manages WSL hosts from Settings → WSL hosts. The card lists
  installed distributions, adds one as a host in a click, removes it, retries a
  failed bridge, and shows the current bridge state and error. Multiple distros
  can run side by side; a single non-utility distro is still added
  automatically on first run, and existing enrolled WSL identities are adopted.
  `wsl --set-default` is no longer needed to choose a host.

### Fixed

- WSL bridges enroll before slow guest provisioning and legacy migration, use
  a longer enrollment token, retry transient exits with backoff, and stop on
  permanent errors such as a revoked host. Removing or revoking a WSL host now
  stops its bridge before revoking the API host, so it no longer reconnects in
  the background. WSL distribution discovery is reported in the UI instead of
  only in `main.log`.

### Changed

- iCode Workbench is now licensed under the Apache License 2.0 (Apache-2.0).
  Existing releases keep the license they shipped with.

## [0.78.1] - 2026-12-18

### Fixed

- The desktop renderer lockfile keeps the PDF.js patch metadata required by
  frozen installs, so CI and release packaging apply the bundled viewer patch.

### Notes

- No GitHub release was published for 0.78.0; all changes listed under 0.78.0
  ship in 0.78.1.

## [0.78.0] - 2026-12-18

### Removed

- The browser Web client, its phone Web shell, the embedded Web UI served by
  `icode-api`, and the standalone Web deployment bundle are removed. The
  desktop app is the only UI client; `icode-api` is a headless API. Shared UI
  tests and the Chat Playwright harness now live under `desktop/renderer`.

## [0.77.0] - 2026-12-18

### Added

- New worktree now picks the base ref from a searchable list of local and
  remote branches instead of free text. Remote choices are refreshed before the
  worktree is created (falling back to the last fetched ref when offline), and a
  new branch matching the remote branch name adopts its upstream.

## [0.76.0] - 2026-12-18

### Fixed

- Claude Code sessions now report context compaction: the live activity line
  shows "Compacting context…" while `/compact` runs, and the transcript records
  a "Context compacted" notice with before/after token counts (or a warning if
  compaction fails) instead of going silent after the command.

## [0.75.0] - 2026-12-18

### Added

- The Changes commit composer has a sparkle button that drafts a conventional
  commit message from the entries that will be committed: staged changes, all
  working changes when Commit all is checked, or all working changes (opting
  into Commit all) when nothing is staged. The suggestion infers a type and
  scope, keeps a typed draft as the subject, and adds a file-summary body for
  multi-file changes. Generation is local and deterministic.
- The Changes commit composer is taller by default and resizable from its top
  edge: drag the handle or use the arrow keys, double-click to reset, and the
  chosen height is remembered per client.

## [0.74.0] - 2026-12-18

### Changed

- The right inspector now animates one tab underline between Changes, Files,
  and History, settles switched panes into place, uses larger press-responsive
  toolbar controls, and gives empty states and a clean working tree clearer
  visual feedback. Arrow keys move between inspector tabs. The resize handle
  highlights while dragging and eases keyboard and double-click width changes.

### Fixed

- Resizing the desktop right inspector now resizes the column instead of only
  updating the stored width.

## [0.73.0] - 2026-12-17

### Added

- The host now keeps an incrementally updated worktree file index and can
  filter it in memory. The Files filter sends the query, current folder scope,
  and visibility flags to the host and downloads only matching paths, with a
  match count when capped and an explicit note when the index budget is
  reached. Older hosts keep filtering locally with the full index. Quick Open
  shares the same incremental index and clears its client cache on file watch
  and sync events.

### Changed

- Files decoration and the Changes panel now share one worktree Git status
  snapshot, so a file change or panel switch no longer triggers duplicate
  `git status` requests. Watch bursts are coalesced, stats are loaded only when
  a subscriber needs them, and manual refresh or SCM actions refresh the shared
  snapshot.
- Directory listings reuse cached host snapshots and carry a revision token for
  consistent Load more pagination. The Files tree memoizes display rows, uses
  the correct compact row height in its virtual window, coalesces scroll
  updates with `requestAnimationFrame`, cancels superseded directory and index
  requests, and bounds directory loading concurrency.

## [0.72.1] - 2026-12-17

### Added

- Folder context menus in Files now include Open in terminal, which starts a
  plain shell session tab rooted at that worktree folder (or the current scope
  root from blank tree space). The starting folder is stored and validated as a
  worktree-relative path, preserved across Restart, and clear errors appear if
  the folder disappears or no shell is available. Shell terminals are not
  listed as agents, are not resumable conversations, and never enter the
  attention queue.
- Files can now be imported by dragging files or folders from the OS into the
  Files tree. Uploads are chunked through the API and staged outside the
  worktree, never overwrite existing names (conflicts get a numeric suffix),
  merge with existing folders, show byte progress with Cancel and Retry, and
  can be undone in one step. Dropping onto a folder targets that folder, onto a
  file targets its folder, and onto blank space targets the current scope.

### Changed

- The Files panel now hides Git-ignored entries by default, with Show dotfiles
  and Show Git Ignored Files toggles; ignored entries are dimmed when shown.
  Files use type-specific icons, directories list beyond the first page with a
  Load more footer, the panel filters indexed files inline, and tree state
  survives switching between Changes, Files, and History. Collapse all and
  Reveal active file are available from the toolbar and menu. Watch updates
  refresh only the affected loaded folders (including explicitly expanded
  ignored folders), empty and failed folders render inline, Undo/Redo covers
  file-manager actions, drag-and-drop expands folders on hover and auto-scrolls,
  and Find in folder scopes search to a directory. Local desktop hosts also
  expose Reveal in OS for a file or folder. The Files panel can be scoped to a
  subfolder with a clickable breadcrumb (applying the scope to filtering,
  search, and live watching) and sorts by name, type, or modified time with
  consistent server-side pagination.

## [0.71.0] - 2026-12-16

### Added

- HTML and HTM files now open in a sandboxed preview with a Source toggle.
  Relative assets load only through per-preview grants scoped to the page's
  folder; requests outside that scope prompt to allow the requested folder,
  and previews reject hidden paths and symlinks that resolve outside policy.
  Preview responses use a strict CSP and block external network access, while
  saved edits reload the frame automatically.
- HTML preview Design Mode lets you pick an element in the page, annotate it
  with a change request or question, review and edit annotations in a tray,
  copy them as Markdown, or insert them directly into a chat composer.
- The desktop app renders HTML previews in an isolated Electron webview on an
  `icode-preview://` origin backed by a persistent partition, so page storage
  survives reloads and restarts without sharing the workbench session.
  Webviews are pinned to a sandboxed preload with no Node or shell access,
  external navigation and non-preview requests are blocked, and the web build
  keeps using a sandboxed iframe.

## [0.70.0] - 2026-12-15

### Added

- CSV and TSV files now open in a virtualized table preview with sticky
  headers, delimiter detection and selection, inline cell editing, keyboard
  navigation, cell copy, and a Source toggle. Table edits rewrite only the
  changed record and preserve untouched rows' quoting and line endings.

## [0.69.8] - 2026-12-15

### Changed

- Polished chat interactions: action buttons respond on press, hover controls
  reveal immediately and linger before fading, the selection quote popover
  grows from the selection edge, the background task dock rotates and fades
  its disclosure, and dragging files over the composer shows a clear drop
  target. All motion follows the in-app Reduce motion setting.

## [0.69.7] - 2026-12-15

### Fixed

- Background tasks now keep a stable identity across turns, so tasks started
  in earlier turns can be stopped with Stop / Stop all and completed tasks no
  longer leave stale "running" rows and a permanent "Stopping…" state.
- The background task stop controls now clear their "Stopping…" state after
  the settle timeout even when no task update arrives.

## [0.69.6] - 2026-12-15

### Fixed

- The composer Stop button now uses a stronger outline and raised fill so its
  circle stays visible against the composer card.

## [0.69.5] - 2026-12-15

### Fixed

- The Changes panel now paints its last status snapshot immediately when
  reopened, coalesces bursts of file-watch refreshes, and limits Git numstat
  queries to changed paths (skipping them entirely when there are no tracked
  changes), cutting load time on WSL and network-mounted worktrees.

## [0.69.4] - 2026-12-15

### Fixed

- The Files tree now drops saved expanded directories that no longer exist
  instead of showing permanent "path not found" error rows after a repository
  refactor removed those paths.
- macOS arm64 release builds now use the macos-15 arm64 runner instead of the
  frequently queued macos-26 runner, so releases are not blocked waiting for a
  runner.

## [0.69.3] - 2026-12-15

### Fixed

- A newly opened empty chat now shows the harness's own avatar mark (Claude,
  Codex, and the other core harnesses) instead of a generic letter tile.

## [0.69.2] - 2026-12-15

### Fixed

- Streaming chat updates now render only the transcript rows that changed instead
  of rebuilding the full transcript on every token. Message timestamps cache the
  resolved timezone and skip re-rendering when unchanged, eliminating the heavy
  `Intl.DateTimeFormat` work that saturated the renderer and made terminal panes
  lag while a chat was active.
- Automatic wake-up turns now use a per-adapter nonce in their turn id, preventing
  a resumed session from colliding with an already-persisted turn and leaving the
  host thinking the session is idle; prompts typed while the model is working are
  queued instead of failing with an "active turn" error.

## [0.69.1] - 2026-12-15

### Changed

- The background task dock now matches Orca's behavior: it is collapsed by default,
  lists only active work, and disappears as soon as every task settles. Finished
  tasks remain in the transcript as durable rows, and a new run starts collapsed
  instead of reopening a long list of completed tasks.

## [0.69.0] - 2026-12-15

### Added

- Chat transcripts now offer Orca-style message actions. The newest assistant
  response keeps Copy message, scroll-to-top and timestamp controls visible
  while older responses reveal them on hover or keyboard focus; only the final
  response of each turn holds controls, and streaming turns hide them. User
  prompts show Sending… while unconfirmed, then hover/focus Copy and timestamp
  controls.
- Fenced code blocks now have a language header with Copy code and a persistent
  line-wrap toggle; bare fenced blocks show the same controls on hover. Copy
  uses the desktop shell clipboard when available and the browser Clipboard API
  otherwise, with inline Copied feedback and platform-aware code line endings.
- Right-clicking inside a transcript opens a context menu for the target:
  Copy selection with its shortcut, Add to chat, Copy link or Copy path,
  Copy code and Copy message. Selecting assistant prose also offers a floating
  Add to chat button; both paths append the selection as a Markdown blockquote
  to the composer without sending it.

## [0.68.0] - 2026-12-15

### Added

- Claude Code chats now show background tasks and subagents end to end.
  A compact task dock above the composer lists running and finished background
  tasks with per-task Stop, Stop all, elapsed time and token counts; durable
  task rows also appear in the transcript outside turn folds. Subagent
  invocations are grouped into roster rows with duplicate-label suffixes,
  shared elapsed/token summaries and expandable sibling details. Opening a
  subagent shows its own streamed transcript with prompt, tool calls,
  reasoning, breadcrumbs, a switcher for sibling/nested agents, status bar
  and Stop control, while the main transcript stays mounted underneath.
  Background work persists across reloads with scoped subagent journal rows,
  task/subagent snapshots, subagent history paging, model wake turns and
  session status that keeps background agents Working and shell/monitor work
  under Monitoring background tasks.

### Fixed

- Interrupted background tasks and subagents left by a host restart now
  settle as unverifiable instead of showing as permanently running, and a
  pinned transcript no longer snaps back to the bottom when content height
  changes while the reader scrolls up.

## [0.67.2] - 2026-12-15

### Fixed

- Resuming a chat session from the sidebar now clears the terminal banner
  and re-enables the composer immediately, instead of keeping the stale
  "host restarted" state until the next five-second snapshot poll.

## [0.67.1] - 2026-12-15

### Fixed

- Sending a chat prompt now jumps to the latest turn and resumes following
  even when the transcript was scrolled up. Pinned transcripts also keep
  following after history finishes loading and when the composer grows or
  shrinks.

## [0.67.0] - 2026-12-15

### Added

- Chat composer Ctrl+V now accepts files copied from Windows Explorer, macOS
  Finder, and Linux file managers through the desktop shell's native clipboard
  reader. Images become image attachments; other files are staged into the
  worktree with an `@` mention, and filename-only clipboard labels no longer
  get pasted as prompt text.

## [0.66.0] - 2026-12-15

### Changed

- Long chat transcripts now group consecutive thinking and tool calls into
  one collapsible work run, show recorded thinking durations such as
  "Thought for 2s", and fold settled-turn work behind a "Worked for ..."
  disclosure like Orca. Running turns stay expanded, while answers, file
  changes, plans, notices and receipts remain visible.

## [0.65.0] - 2026-12-15

### Changed

- Sent image attachments now render as thumbnails in the chat transcript
  instead of filename chips. New turns record attachment metadata with the
  turn, show the thumbnail immediately on send, open a full-size preview on
  click, and reload from history; older turns keep their name chips.

## [0.64.1] - 2026-12-14

### Fixed

- Claude Code terminal sessions no longer show Finished while Claude's
  background shells, monitors, or agents are still running. Stop hooks now
  read Claude's background task inventory: running background agents keep the
  session Working, shell/monitor-only work shows Monitoring background tasks,
  and terminal title/OSC completion no longer settles the session until a
  fresh Stop reports no live background tasks.

## [0.64.0] - 2026-12-14

### Changed

- The chat's "Jump to latest" control is now a compact circular down-arrow
  button pinned to the bottom center of the transcript just above the
  composer, fading in and out with a tooltip, instead of a floating text pill
  in the middle of the conversation.
- Very long chat transcripts no longer stop at a "Show earlier messages"
  button. An out-of-flow sentinel above the transcript prefetches hidden rows
  and older pages automatically as the reader approaches the top, preserving
  the reading position. Slow reads show a delayed loading label, failures
  offer Retry, and environments without IntersectionObserver fall back to a
  manual "Load earlier messages" control.

## [0.63.1] - 2026-12-14

### Fixed

- Sending a chat message now echoes the user bubble immediately, keeping its
  attachment names, and shows the Working indicator while the host accepts the
  turn. The transcript no longer sits silent between send and the first
  thought or tool call. A locally accepted turn also shows Working until its
  first event arrives.
- Switching tabs no longer stalls the UI while a long chat transcript is open:
  transcript rows and markdown bodies are memoized, so hidden panes and tab
  switches stop re-parsing every rendered markdown block. In a 60-turn,
  three-chat reproduction the switch main-thread task dropped from ~700 ms to
  ~35 ms with no long tasks. The same freeze no longer delays a hidden
  terminal's resume repaint when switching into it.
- Terminal input can no longer go silently dead after switching tabs: entering
  or clicking the terminal focuses it, a failed input-lease request retries
  instead of leaving it disabled with no banner, and a lease reply that never
  arrives falls back to retryable state after five seconds.

## [0.63.0] - 2026-12-14

### Changed

- Composer image attachments now render as thumbnails instead of name chips.
  A picked or pasted image shows immediately from a local preview, restored
  attachments load through a host-served preview route, and clicking a
  thumbnail opens the image full-size. The filename stays in the tooltip and
  the remove control moves to the tile corner.

### Fixed

- A queue surviving a restart is held only when prompts were already waiting
  at launch, so a prompt queued right after the session comes back is no longer
  paused by a late-running restart hold.

## [0.62.0] - 2026-12-14

### Changed

- Chat sends now carry a host-decided `queue-if-active` hint: the host queues
  the message only while a turn is running and starts it immediately otherwise.
  The client no longer chooses between send and queue from its own busy state,
  so a stale "running" state cannot strand a message in the queue.
- Stopping a chat turn pauses its waiting queue instead of sending the next
  prompt. The queue header shows why it is holding (stopped, failed, or
  restarted) and offers Resume. Waiting cards offer Send now while the session
  is idle, Steer while a turn is running, and Edit/Delete; Cmd/Ctrl+Enter on an
  empty composer sends the head card now.
- A queue left by a stop, failure, or host restart stays paused until it is
  resumed or a card is sent. Restarting or reconnecting a session no longer
  flushes queued prompts by itself.

### Fixed

- A prompt queued just as a turn ended can no longer be stranded: the host
  makes the send-or-queue decision at submit time, and a queued prompt whose
  turn fails to start returns to the queue paused instead of disappearing.
- Stopping a session now ends its open turn, so a stopped or restarted session
  no longer keeps showing a running turn in the transcript.

## [0.61.1] - 2026-12-14

### Fixed

- The composer's permission control now names the active mode next to its
  shield icon. The compact icon-only trigger left the four similar modes
  indistinguishable until the user hovered or opened the menu.

## [0.61.0] - 2026-12-14

### Changed

- The chat composer's control row now follows Orca: a compact attach button, an
  icon-only permission-mode menu with tooltips and per-mode descriptions, and a
  round Send/Stop button. `@` file mentions and `/` commands open from typed
  text instead of toolbar buttons.
- The desktop and Web clients now run one shared workbench implementation for
  the projects tree, workspace tabs, inspector, file editor, SCM panel,
  terminal, quick open, and dialogs. The chat pane, composer, transcript,
  queue, permission dock, and attachments use the same shared components in
  both clients.
- The shared UI primitives (Button, Input, Textarea, Tooltip, Popover,
  DropdownMenu, IconButton) are rebuilt on Radix and lucide. Menus, tooltips,
  composer controls, and dialogs now look and behave the same across the
  desktop and Web clients.

### Added

- A UI-boundary check in CI keeps app-only imports out of the shared modules
  that both clients consume.

### Fixed

- Resuming a chat session no longer leaves its last turn stuck as running. When
  the session returns to live, or its pane is shown again, the transcript
  resyncs from the host, so the composer returns to Send instead of staying on
  Stop, queueing messages, or failing sends with "turn is not active".

## [0.60.3] - 2026-12-14

### Fixed

- The storage migration tests now derive the repository's displayed
  worktree root from Git and compare the remaining path components. This
  avoids Windows CI's short/long temp-path spelling differences. This is
  a test-only fix; 0.60.3 supersedes 0.60.2, whose release build was
  blocked by that job, and contains the same storage and chat changes.

## [0.60.2] - 2026-12-14

### Fixed

- After a data move, each managed worktree's path key is recomputed once
  the destination directory exists. This keeps symlinked data roots (for
  example macOS `/var`) canonical and prevents the workspace consistency
  checks from marking moved worktrees inconsistent. 0.60.2 supersedes
  0.60.0 and 0.60.1, whose release builds were blocked by test-only
  failures.

## [0.60.1] - 2026-12-14

### Fixed

- The Windows Go test job no longer fails on the storage migration tests:
  `git worktree list` prints forward-slash paths, so the tests now compare
  normalized paths. This was a test-only failure; the migration itself
  worked on Windows. 0.60.1 supersedes 0.60.0, whose release build was
  blocked by that job, and contains the same storage and chat changes.

## [0.60.0] - 2026-12-14

### Added

- Settings → Storage lets you choose where a host keeps its data. Moving
  it migrates the host database, sessions, chat attachments, provider
  files, agent session directories, and all managed worktrees to the new
  location; stored worktree and attachment paths are rewritten and each
  worktree is re-linked with `git worktree repair`. The app profile,
  API database, TLS keys, logs, and Chromium cache stay in the fixed
  app-data folder. The old data is kept as a backup until you delete it
  from the Storage card.
- The Storage card shows host data and worktree usage, free space, the
  previous backup, and migration progress. Local hosts use a native
  folder picker; WSL hosts take a guest path (for example
  `/mnt/d/iCodeData`). Moving data is crash-safe: a failed move rolls
  back to the old location, and a recovery journal repairs interrupted
  Git links on the next host start.
- The desktop shell and WSL bridge now supervise their host processes and
  restart them after a move or an unexpected exit.

### Fixed

- The chat transcript now tails to the bottom when its pane becomes
  visible, when a terminal banner or dock shrinks the viewport, and when
  the session state changes. The initial tail happens before paint, so
  opening a session no longer shows an older scroll position first.

## [0.59.13] - 2026-12-13

### Fixed

- Creating a chat session on Windows no longer fails at the spawn stage
  when the harness CLI is an npm-installed `.cmd` shim, such as Claude
  Code installed with npm. Node 24 rejects batch files with
  `spawn EINVAL`, so iCode now resolves the shim to its real executable
  or script, runs scripts on the bridge's Node, and falls back to
  `cmd.exe` when needed. The fix covers Claude, Codex, OpenCode, and Pi.
- Session launch errors now include the underlying cause in the New
  Session dialog (`session launch failed at spawn: ...`) instead of only
  the failed stage. The full message remains on the failed session's
  status page.

## [0.59.12] - 2026-12-13

### Fixed

- The terminal pane no longer draws a rounded bordered card inside the
  pane. The xterm host now sits in a 4px gutter with no inner border or
  radius, matching Orca's pane padding; fit and scroll behavior are
  unchanged.

## [0.59.11] - 2026-12-13

### Fixed

- Confirmation dialogs no longer render an empty padded body when they
  have no extra content. The blank strip between the description and the
  footer is gone, so dialogs such as Remove session now go straight from
  the message to Cancel / Remove.

## [0.59.10] - 2026-12-13

### Changed

- The chat pane no longer renders a title/status header. The workspace tab
  and sidebar row already name the session, the tab badge and composer
  hint carry running state, and the stopped/failed banner keeps its
  actions. The transcript now starts at the top of the pane.
- Permissions moved into the composer control row, next to the mention,
  attach, and command buttons — the placement Orca uses. The label hides
  on narrow widths and the select compacts on phones.

### Removed

- The chat pane's duplicate History button and conversation dialog;
  session switching stays in the sidebar tree and tab strip.
- The chat-to-terminal handoff button and its pending/error banner. The
  host endpoint remains available but has no UI.

## [0.59.9] - 2026-12-13

### Added

- Settings → Motion now offers **Full animations** (the default) and
  **Reduce motion**. The choice is persisted and applied at startup, so a
  Windows "animations off" performance setting can no longer make chat
  pacing, fades, disclosures, spinners, and pulses look frozen. Selecting
  Reduce motion turns them off inside iCode.
- The terminal cursor now blinks when its pane is focused and draws an
  outline when unfocused. The input lease now gates stdin only, so passive
  and stopped terminals still show a live cursor.

### Changed

- iCode owns its motion preference instead of following the OS
  `prefers-reduced-motion` query. Shared `animate-pulse` / `animate-spin`
  utilities are restored under full motion and disabled under Reduce
  motion.

## [0.59.8] - 2026-12-13

### Added

- Tool runs, tool calls, and reasoning now share an animated disclosure:
  accessible open/close with a 200 ms / 180 ms height and opacity
  transition, a rotating chevron, and lazy content mounting. An opened
  thought stays open when its live row settles into the finished row.
- A live activity line now runs at the turn frontier with a spinner and
  "Thinking" or "Working…", and streams the current reasoning as Markdown
  under an expandable disclosure.
- Finished reasoning is journaled on Claude, OpenCode, and Pi (Codex
  already did), so thoughts survive the turn instead of disappearing with
  the live stream.
- Streamed assistant prose reveals over 350 ms, snapping to word
  boundaries, and newly arrived words and blocks fade in over 300 ms.
  Reduced motion disables pacing and fades.
- Settled activity lines fade and collapse over 580 ms instead of
  vanishing, and pinned transcripts follow paced growth at the bottom.
- Live tool-run summaries pulse while running.

### Changed

- The per-tool "running" badge is gone; the verb already conjugates
  ("Running", "Reading") and the live run summary carries the motion.
- Live reasoning moved out of the transcript rows into the activity line,
  removing the jump from below the streaming answer to above it.

## [0.59.7] - 2026-12-13

### Added

- The chat `/` menu now ranks and groups commands the way Orca does: exact,
  prefix, substring, and fuzzy matching (including aliases and argument
  hints), commands before skills, section headings, and skill paths with
  Project/Personal/Built-in/Plugin scopes. An exact name is the default
  Enter target even when it sits in the later section.
- Codex skills also open from a typed `$`, matching the agent's own sigil.
- Command metadata now crosses the host protocol: Claude's argument hints,
  aliases, and builtin flag, plus Codex skill file paths and scopes.

### Changed

- Enter on a leading `/` command now runs it immediately. Tab and mouse
  selection insert the token so arguments can follow; skills always insert.
- The composer's `@` and `/` toolbar buttons now insert their trigger and
  open the same inline picker as typing. The separate toolbar popovers are
  gone.

### Fixed

- OpenCode slash commands now execute through the server's command endpoint
  instead of reaching the model as plain prompt text. Turns complete from
  the event stream, with the command response as a fallback.

## [0.59.6] - 2026-12-13

### Added

- A host-side recursive file index now backs chat `@` mentions and Quick
  Open. The host builds one bounded index per worktree, caches it for 30
  seconds, and invalidates it on file mutations and worktree-changing Git
  operations. It is exposed at
  `GET /v1/hosts/{host}/worktrees/{worktree}/file-index`; clients fall back
  to the renderer crawl on older hosts.
- Quick Open and `@` now share a recent-file history, so recently opened or
  mentioned files rank first.

### Fixed

- `@` mention ranking now caps folder candidates, keeps empty-query results
  folder-free, labels truncated indexes, and sizes the picker to the
  composer width instead of a fixed 560px.

## [0.59.5] - 2026-12-13

### Added

- The chat composer's `+` now accepts any file. Images stay inline
  attachments; other files are staged into the worktree's ignored
  `.icode/drops/` folder and inserted as `@` references. Paste and drag
  follow the same image/reference split. A new host endpoint stages these
  files under `POST /v1/hosts/{host}/sessions/{session}/staged-files`.
- Chat tool runs now render as a collapsed, human-readable summary (for
  example `Read 2 files · Ran 1 command`) with category icons, per-call
  verbs and targets, colored diff lines, capped output, and a 30-call
  window. Raw tool call IDs are no longer shown.

### Fixed

- `@` file mentions now search the whole worktree recursively instead of
  only the current directory, reusing the quick-open index. Nested paths
  and folders are ranked, and paths containing spaces are quoted.
- The inline `@` and `/` pickers stack the description under the item
  instead of pushing it to the row edge, matching Orca's layout.

## [0.59.4] - 2026-12-13

### Fixed

- The chat composer now opens its pickers from typed text, matching Orca:
  `@` shows the inline file mention list (including `@dir/` path drill-down)
  and `/` shows commands and skills. Arrow keys move the highlight, Enter or
  Tab completes the token, and Escape dismisses the picker. The placeholder
  now advertises both triggers.

## [0.59.3] - 2026-12-13

### Fixed

- Chat sessions now work for WSL worktrees. Desktop packages ship
  `icode-bridge` with the WSL guest binary, install it into the guest, and
  start it with the Node binary discovered from the user's login shell. When
  Node is unavailable, WSL terminals keep working and Chat stays hidden.

## [0.59.2] - 2026-12-13

### Fixed

- Opening **New session…** from a worktree row now offers the **Surface**
  choice and permission mode, so Chat sessions can be created from the tree.
  Previously that dialog still created terminal sessions only; the choice
  existed only on the session status page.

## [0.59.1] - 2026-12-13

### Added

- Chat sessions: create a Chat session beside Terminal sessions from the New
  Session dialog, with a permission mode chosen at launch and kept editable in
  the chat header. Chat sessions run Claude, Codex, OpenCode, or Pi through the
  new `icode-bridge` sidecar, which normalizes provider events over JSON-RPC.
- A full chat surface in desktop and web: streaming markdown, collapsible
  reasoning, grouped tool runs, inline diffs, plans, notices, usage receipts,
  and resolved request receipts.
- Composer control plane: send, stop, host-owned queue with edit/delete/steer,
  steering on Claude and Codex where the adapter supports it, IME-safe Enter
  handling, per-session drafts, and truthful capability-gated controls.
- Image attachments: upload, clipboard paste, and drag/drop; host-staged
  attachments survive drafts and failed sends, travel with queued prompts, and
  restore when a queued prompt is deleted. Claude, Codex, and OpenCode receive
  images through their native input formats.
- Composer intelligence: `@` file mentions from the worktree and `/` commands
  and skills discovered from the live agent (Claude commands, Codex skills,
  OpenCode commands).
- Permission and question dock: allow once, always allow, deny; single and
  multi-select questions; recommended options, free-text answers, and receipts
  that record the answer on both clients.
- Conversation history for the worktree, and chat-to-terminal handoff that stops
  the chat and resumes the same provider conversation in a terminal session.
- Long-transcript handling with windowed rendering, native containment,
  older-page loading, scroll anchoring, and jump-to-latest; responsive chat
  layout with touch-sized controls and mobile-safe inputs.
- Capability-driven adapter support: steering (Claude, Codex), questions,
  images, commands, and permission modes are exposed per harness and hidden when
  the installed provider cannot honor them.
- Host persistence schema v6: chat turns, items, requests, provider handles,
  host-owned queue, and staged attachments with migration from v5.

### Fixed

- Claude activity hooks no longer fail with `PostToolUse:Read hook failed` when
  a Read or Bash result exceeds the ingress budget. The activity ingress now
  accepts payloads up to 1 MiB and records metadata without the body for larger
  payloads instead of returning HTTP 413.
- Desktop installers now ship `icode-bridge` and run it with Electron's bundled
  Node, so Chat sessions work in packaged builds without a system Node install.

## [0.58.0] - 2026-12-12

### Added

- Session tabs now have a right-click menu with Close tab, Close other
  sessions, Close sessions to the right, Rename session, and Stop session or
  Remove session… depending on lifecycle state. File and diff tabs keep their
  existing behavior.

## [0.57.0] - 2026-12-12

### Added

- The left tree now shows sessions as a compact list under each worktree. The
  worktree row carries a summary (`Running`, `2 sessions · 1 needs you`,
  `No sessions`) that stays visible while collapsed; expanding reveals the
  existing session rows and actions. Empty worktrees are leaves and no longer
  add a separate “No sessions” child row.
- Worktree summaries and rows are filled from the host-wide session list, so
  they are present before a worktree has ever been expanded; loading a worktree
  still refreshes its authoritative list.

## [0.56.3] - 2026-12-12

### Changed

- The right workbench inspector now contains only the review tabs. Its title,
  the session status strip, the session lifecycle actions, and the vertical
  “Review” label on the collapsed rail are gone; session actions stay on the
  session status page/banner and the tree and tab menus.

### Fixed

- Claude sessions receive a private `CLAUDE_CODE_TMPDIR` under the host data
  directory, so clipboard image paste keeps working when the system temp
  directory is full.

## [0.56.2] - 2026-12-11

### Fixed

- Image paste no longer reports “no image in clipboard” after Ctrl+V. The
  browser holds the OS clipboard while dispatching the paste event, so the
  terminal now waits briefly before forwarding `^V`; the harness's clipboard
  read otherwise fails with an open-clipboard error.

## [0.56.1] - 2026-12-11

### Fixed

- Ctrl+V now pastes clipboard images into Claude Code sessions on Windows and
  Linux. The hidden desktop application menu no longer intercepts terminal
  control chords, and an image-only clipboard is forwarded to the harness as
  `^V`; text paste keeps using the browser's native paste path.

## [0.56.0] - 2026-12-11

### Added

- Ended and unavailable sessions now open a real status page instead of a bare
  notice: it explains why the terminal is gone and offers Resume (when the
  harness supports it), Restart fresh, Close tab, and Remove.
- A terminal that dies after it was attached keeps its scrollback and shows the
  same lifecycle actions in its notice banner.
- The right inspector shows a compact session status strip above Review with
  the reason, worktree context, and lifecycle actions.
- Session snapshots load on demand for ended tabs; identity-based tab helpers
  apply resumed states and remount terminals when the new incarnation is live
  or starting.

### Changed

- Unavailable session rows explain themselves (`Host restarted · Resumable`,
  `Host restarted`, `Unavailable · Resumable`), and desktop terminal states are
  no longer masked by stale activity labels such as “Finished”.
- Session availability, lifecycle calls, and action error mapping are shared by
  the tree menu, status page, and inspector.

## [0.55.0] - 2026-12-11

### Added

- Audio and video preview in the desktop and web workbenches using native
  controls: mp3, wav, m4a, aac, ogg/oga, flac, opus, mp4/m4v, mov, and webm.
  Playback streams by HTTP byte range, so seeking is immediate and large files
  are never copied whole; there is no preview size cap.
- Volume, mute, position, and playback rate are remembered per preview tab
  while the app stays open (in memory only, intentionally not across restarts).
- Unsupported containers or codecs keep the binary fallbacks: Open externally
  or Save a copy on desktop, Download in the browser, plus Retry.

### Changed

- The binary fallback buttons are now shared by Office and media previews.

### Security

- The new `file.media` endpoint serves only the media extension allowlist with
  its declared MIME type, inline disposition, `nosniff`, no-store, CSP, and
  same-origin resource policy. `http.ServeContent` handles Range, `If-Range`,
  HEAD, 206, and 416 over 1 MiB host range reads; source changes truncate the
  response instead of splicing versions. No transcoding is performed, so codec
  support stays the browser/Electron runtime's responsibility.

## [0.54.0] - 2026-12-11

### Added

- Word, Excel, and PowerPoint files open in read-only previews shared by the
  desktop and web workbenches. DOCX renders page layout with zoom, fit-width,
  and find; XLSX/XLSM/XLSB/XLS/ODS render sheet tabs with a virtualized grid;
  PPTX/PPTM/PPSX/PPSM/POTX/POTM render slides with navigation, zoom, and find.
- Office tabs are stat-only, capped at 64 MiB, refresh when the watcher sees a
  change, and show deleted and too-large states instead of reading bytes.
- Binary files — legacy Office formats, archives, fonts, and media — now offer
  Open externally or Save a copy on desktop and Download in the browser. Macro
  formats ask for confirmation before opening or saving.
- A streaming `file.download` endpoint serves whole files in bounded 4 MiB host
  ranges for the desktop temp-file and browser download paths.

### Changed

- The host range primitive and the `file.range` allowlist now serve Office
  formats as well as PDF, with the same bounded reads.

### Security

- Office renderers run behind container sniffing, ZIP entry/size budgets with
  fflate-verified inflation, targeted removal of active DOM elements and unsafe
  URLs/CSS, blocked external media, and a read-only document model.
- Content security policies add `media-src`/`font-src` blob support and lock
  down `object-src`, `base-uri`, `form-action`, and `frame-src`.
- Downloads are streamed as same-origin attachments; the desktop writes them to
  a private temp directory and applies the Windows Internet-zone mark before
  handing the file to the OS.

## [0.53.0] - 2026-12-11

### Added

- PDF files open in a read-only viewer with continuous scroll, text selection,
  zoom and fit-width, page navigation, and Ctrl/Cmd+F find with match counts.
- Large PDFs stream through bounded host range reads (1 MiB requests, 4 MiB API
  ceiling) instead of transferring the whole file before the first page. The
  same lazy-loaded pdf.js viewer is shared by desktop and web.
- CMaps, standard fonts, WASM decoders, ICC profiles, and the pdf.js worker are
  bundled with both apps, so CJK text and JPEG 2000/JBIG2 images render offline.
- PDF tabs refresh when the watcher sees a change, show a deleted state, and
  remember zoom per document and scroll position while the tab stays open.
  Form fields render read-only.

### Changed

- Hosts expose bounded file ranges through `file.range`; the HTTP endpoint is
  gated to `.pdf` paths. The new previews are read through the existing
  authenticated JSON API on desktop and web.

### Security

- The desktop and web content security policies allow the pdf.js module worker
  and WASM evaluation, and file ranges stay inside the worktree through
  `os.Root`. PDF scripting and XFA stay disabled and form widgets are inert.

## [0.52.1] - 2026-12-11

### Fixed

- README logos and badge rows render inline again. Tailwind's image preflight
  had made every Markdown image block-level, which pushed the logo onto its own
  line and stacked shields.io badges vertically; `valign` is now forwarded too.
- Markdown typography now matches GitHub: 16px body text, GitHub's heading
  scale, 16px paragraph spacing, and a wider content column.

## [0.52.0] - 2026-12-10

### Added

- Markdown files open in a GitHub-style preview by default, with a Source
  toggle. Preview renders GFM tables, task lists, footnotes, details, alerts,
  syntax-highlighted code with copy buttons, KaTeX math, Mermaid diagrams, and
  a Contents menu built from the document headings.
- Relative links open files in the same worktree, same-page anchors scroll the
  document, and local images resolve through the worktree file API. Remote
  images load over HTTPS only, without a referrer.
- Quick Open and search results open Markdown at the requested line in Source;
  files with conflict markers do the same until they are resolved.

### Changed

- The desktop and web content security policies now allow HTTPS images for
  Markdown previews. Local images remain same-origin or `data:` URLs.

## [0.51.0] - 2026-12-10

### Added

- The Projects sidebar is resizable between 220 and 420 pixels. Drag its inner
  edge, use the arrow keys, or double-click to reset; the width is remembered.

### Fixed

- The Review inspector's resize handle now anchors to the inspector, so it
  resizes from the visible boundary instead of the viewport edge.

## [0.50.0] - 2026-12-10

### Added

- File tabs preview SVG, PNG, JPEG, GIF, WebP, AVIF, BMP, and ICO images.
  SVG opens in Preview with an editable Source toggle. Raster previews are
  read-only and support fit, 1:1, and zoom. Previews refresh from the file
  watcher and are capped at 4 MiB.

### Changed

- Raster image files no longer open as an opaque “Binary file” placeholder.
  Image buffers keep only metadata, so previews never enter hot-exit storage.

### Removed

- The files header no longer shows the internal “Polling” fallback label.
  Polling still runs silently when native file watching is unavailable.

## [0.49.6] - 2026-12-10

### Changed

- Working sessions use a dedicated blue status color in the sidebar and
  inspector, distinct from finished, waiting, and failed.

### Removed

- The Settings Network card, which only showed the operating-system proxy and
  offered no configurable action. It will return when manual proxy support
  exists.

## [0.49.5] - 2026-12-10

### Changed

- Settings shows the interface language as a single dropdown instead of a grid
  of buttons. The choice still applies immediately and is remembered per
  window.

## [0.49.4] - 2026-12-10

### Fixed

- The session context menu keeps Open available while a session action is in
  flight. Stop, Resume, Restart, Rename, and Remove are disabled only for the
  session whose action is pending, so other session rows stay usable.

## [0.49.3] - 2026-12-10

### Changed

- Attention moved out of the fixed sidebar section into a title-bar bell with a
  count badge. Clicking it opens a right-side drawer that groups sessions into
  Needs you and Recently finished, with open and dismiss actions.
- The drawer closes with Escape, its backdrop, or the close button; focus moves
  into the drawer, stays inside it, and returns to the bell when it closes. It
  follows the light and dark themes.

## [0.49.2] - 2026-12-10

### Changed

- The add-project menu acts on the host of the current selection (or the first
  online host) instead of listing an Open/Clone pair for every host. Other
  hosts keep their Open/Clone actions in the host row menu.

- The window control buttons are larger: 44px hit areas with 13px glyphs.

## [0.49.1] - 2026-12-10

### Fixed

- The session terminal follows the app theme: the light workbench now gets a
  light terminal, the dark workbench a dark one. Changing the theme updates
  open terminals immediately.

## [0.49.0] - 2026-12-10

### Changed

- The workbench adopts the Vercel design system: Geist / Geist Mono, white and
  near-black surfaces, 1px hairlines, 6px controls, no decorative shadows, and
  a single monochrome accent.
- Session terminals are dark in both app themes and use Geist Mono, framed by
  the light workbench chrome.
- Workspace tabs and the Review inspector use underline tabs. The Projects
  header is mono uppercase and the primary checkout uses a `Primary` badge.
- Legacy one-off type sizes and radii normalize to the Vercel scale across the
  desktop and web workbenches.

## [0.48.9] - 2026-12-10

### Changed

- The Files inspector follows VS Code's Explorer: New File, New Folder, and
  Refresh are visible actions, the footer action bar is gone, and right-click
  or `Shift+F10` opens the full file menu. Files and folders get the same menu
  VS Code gives them.
- Removing a session asks in a modal dialog instead of an inline sidebar
  alert, on desktop and web. Errors stay in the dialog.

### Fixed

- The Projects header stays opaque while the sidebar scrolls.

## [0.48.8] - 2026-12-10

### Changed

- The desktop sidebar no longer shows the command search box above the project
  tree; `Ctrl K` still opens the command palette.

## [0.48.7] - 2026-12-10

### Changed

- The desktop title bar shows the full **iCode Workbench** wordmark beside a
  padded brand mark, with the **i** in brand green. The bar is 44px tall, so
  the lockup no longer sits tight against the window edge.

## [0.48.6] - 2026-12-09

### Fixed

- The first Git status read on a cold Windows-mounted checkout no longer fails
  as a timeout: `git status` gets the mutation budget (30s) instead of the
  read budget (10s), and the status API waits long enough for it.

## [0.48.5] - 2026-12-09

### Fixed

- Session rows keep one status line. A live session shows what the agent is
  doing — working, needs you, finished — in place of a separate "Running"
  line above it.

## [0.48.4] - 2026-12-09

### Changed

- Sidebar session rows show a colored state dot again, plus the agent's
  activity — working, needs you, finished, or finished with errors — as a
  third line for live sessions. This restores the at-a-glance state the
  pre-rewrite sidebar had.

## [0.48.3] - 2026-12-09

### Fixed

- A Git read command that exceeds its time budget — for example `git status` on
  a slow drive — now reports that the Git command timed out instead of a
  generic "host operation failed".

## [0.48.2] - 2026-12-09

### Fixed

- Windows updates install silently and relaunch iCode instead of opening the
  NSIS installer wizard. The install call now matches the pre-rewrite updater:
  silent mode plus force-run.

## [0.48.1] - 2026-12-09

### Fixed

- A worktree can be removed from its context menu again even while sessions are
  attached. The confirmation reports how many sessions will be deleted; running
  sessions are stopped first, matching the pre-rewrite behaviour.

## [0.48.0] - 2026-12-09

### Added

- Sidebar rows can be reordered by dragging at every level — hosts, projects,
  worktrees, and sessions — with an accent drop line showing where the row
  lands. The order is remembered per client in local storage, and the context
  menu's **Move up** / **Move down** items cover keyboards and touch. Drags stay
  within one level, and the primary worktree stays first.

## [0.47.2] - 2026-12-09

### Fixed

- The terminal pane no longer clips its last row. The fit addon measures a
  border-box container, so the padded pane computed one row more than visible
  and cut off the agent's input box and footer; the inset now sits on a wrapper
  outside the measured terminal element.

## [0.47.1] - 2026-12-09

### Added

- The desktop app has update controls again. Settings → Updates shows the
  current version and live status, a **Check for updates automatically** toggle,
  **Check now**, **Download**, and **Restart & install**, plus download
  progress; an in-app banner also offers Download and Restart & install while an
  update is pending. Release builds check shortly after launch and every six
  hours, still require an explicit download, and never auto-install on quit.

### Changed

- Session creation no longer requires a model provider. A session without a
  provider runs on the host machine's own CLI configuration — its login,
  settings and environment — as the pre-rewrite app did. A provider is an
  explicit per-session override: New Session defaults to **Machine
  configuration** and remembers a provider only when one is explicitly chosen,
  and the session inspector shows which source is in use. Provider-backed
  sessions whose provider was removed now fail with a clear "provider is no
  longer available" message instead of a generic host error.
- Migrated sessions store an absent provider as NULL instead of an empty
  string, so sessions imported from the old app resume and restart again on
  their machine configuration.
- The attention queue only lists work that needs a person now. Signal exits
  (128+N, such as the SIGHUP a shutdown or update produces) no longer raise
  attention, and failed or unexpected exits carry a real exit time instead of
  a synthetic "now". Terminal items can be dismissed with ×, opening one
  acknowledges it, and the host acknowledges everything that already ended
  before it started, so migrated history does not flood the queue on upgrade.
  Reading a waiting or unread live session still clears it as before.
- Session rows show a real status: a non-signal abnormal exit (1–127) reads
  **Stopped (exit N)** with a warning tone, while signal exits (128+N) and
  requested stops read a plain **Stopped**. The harness name is not repeated in
  the status text, and the shell agent label is capitalized as **Shell**.
- Session rows identify their agent with the harness's own mark — Claude and
  Codex use their brand icons, OpenCode, Pi and Shell use compact glyphs, and
  unknown harnesses keep the letter tile. Marks are used only to identify the
  supported tools (see NOTICE). The desktop workbench carries the same provider,
  attention, status and avatar behavior as the Web client.
- The desktop app is the only desktop client: the repository no longer builds
  the legacy Electron application. `desktop/package.json` is the release
  version source; CI typechecks and builds the desktop renderer and packages the
  Linux, Windows, and macOS installers.

### Removed

- The legacy Electron application, its build configuration, compatibility
  gates, and WSL host artifact scripts (`src/`, `config/`,
  `electron.vite.config.ts`, the legacy tests and root package scripts) are
  removed from the repository. `desktop/` and `web/` remain, sharing `shared/`;
  local design references stay untracked.

## [0.47.0] - 2026-12-09

### Added

- The desktop rewrite updates the existing iCode profile in place instead of
  creating a sibling `iCode Next`/`workbench` data root. It keeps the legacy
  app identity (`iCode`, `dev.icode.app`, executable `icode`), stores the new
  API/host databases in the same profile, and imports matching repositories,
  primary and managed worktrees, and sessions from the old `icode.sqlite`
  through a read-only snapshot. The WSL bridge reuses the legacy
  `<home>/.icode/host/<scope>` and `<home>/.icode/worktrees/<scope>` paths, so
  existing WSL worktrees stay where they are. The locale is carried over from
  `preferences.json`; proxy/update preferences and provider credentials still
  need their own import. Bots, assistant conversations and tasks are retired
  and are not migrated.
- CI now builds the rewrite's native installers instead of the legacy app:
  Windows NSIS, Linux AppImage/deb/rpm, and macOS dmg/zip for x64 and arm64.
  Each package job verifies its `latest*.yml` and installer hashes, and the
  release workflow merges the per-architecture macOS metadata and publishes the
  installers, blockmaps and update channel files. The desktop package uses the
  legacy app identity and version `0.47.0`, so the installed 0.46 app updates
  through the same GitHub feed; an opt-in Windows E2E installs the published
  0.46 build and verifies the updater relaunches the rewrite.
- A phone shell for the Web workbench. It is selected once at boot by width
  and pointer type (`?ui=mobile` / `?ui=desktop` force either), so keyboard and
  rotation changes cannot swap the layout mid-task. The phone gets a
  session-first home with attention and status filters, a full-screen terminal
  with a thumb key bar and direct terminal input, a draggable worktree sheet for Files,
  Changes, and History, read-only file and unified-diff review, and
  history-backed back navigation. The Files tab switches between changed files
  and a drill-down browser of the whole worktree, with git letters on files,
  change dots on folders, a breadcrumb, and per-folder filtering. The Changes
  sheet can stage, unstage, resolve, and commit (optionally all changes), and
  the diff screen offers file- and hunk-level stage/unstage plus confirmed
  discard. Dialogs present as bottom sheets that follow the visual viewport so
  a focused field stays above the keyboard, and the worktree sheet hands the
  finger's release velocity to a spring that can be grabbed again mid-settle.
  The desktop shell is untouched, and the phone shell loads as a separate lazy
  chunk.
- Terminal input on the phone is the terminal itself: a short tap focuses
  xterm and opens the soft keyboard, so typing, backspace, and IME commits go
  straight to the PTY as on the desktop, with no separate composer. Scroll
  gestures never summon the keyboard (movement tracking plus any touchmove
  cancels the tap), and the compact rail above the keyboard still provides
  Esc, Tab, Ctrl+C, and the arrow keys.
- The phone shell can start sessions. **New session** picks from a flat list of
  ready worktrees across every online host (primary checkouts are marked),
  then the agent, provider, title, and, where allowed, an unattended start;
  the new session opens immediately. Session headers also expose a compact
  action sheet for rename, stop, and remove with confirmation dialogs, and the
  actions follow the desktop's lifecycle rules: stop while running, remove
  once the process has ended.
- The Web build now ships a PWA manifest, maskable icons, an Apple touch icon,
  safe-area layout, and the correct `application/manifest+json` content type
  for `.webmanifest`; phones also get an explicit **Use desktop site** link.
- Web workspace tabs can be reordered by dragging or with `Alt+Left/Right`;
  a live drop indicator shows the target slot. On narrow viewports the
  Inspector drawer tracks a rightward swipe 1:1, settles back with a spring
  when released early, and closes when the projected position passes the
  threshold. Tabs and rows also gained clearer press and selection feedback.
- Claude Code sessions always start with `--dangerously-skip-permissions`, on
  the desktop and the Go host, including create, restart, and resume. The
  per-session **Start without prompts** option remains for Codex, OpenCode, and
  Pi, persists across restart/resume/wake, and is off by default for those
  harnesses. Claude/Codex workspace trust is pre-seeded for every session on
  both the desktop and the Go host. The server API accepts
  `"approvalMode": "unattended"` only from an admin, including restart/resume.
- Instance-level Web authentication for `icode-api`: first-run admin setup,
  Argon2id passwords, server-side HttpOnly sessions, CSRF protection, login
  rate limiting, and admin-managed users with forced first-login password
  changes. All users share the same hosts, repositories, worktrees, and
  sessions; organizations and per-user resource ownership are intentionally
  out of scope.
- The first independent Web client slice under `server/web` (React/Vite/
  Tailwind) with setup, login, forced password change, an authenticated
  workbench shell, a Host tree backed by `GET /v1/hosts`, Host detail,
  Settings → Users, and Account. Its Button, Input, Form, Alert, Badge, Tree,
  and Tabs primitives follow Ant Design's APIs and behavior without taking an
  `antd` dependency. The built bundle can be embedded into `icode-api` with
  the `webdist` build tag.
- The Web workbench Host tree now expands into repositories. Repos load
  lazily from `GET /v1/hosts/{hostId}/repos` and show their default branch as
  the primary label. Host and repo load failures are retryable.
- Repositories in the Web workbench now expand into their worktrees. Worktrees
  load lazily from `GET /v1/hosts/{hostId}/repos/{repoId}/worktrees`; rows show
  the branch, a Primary marker, and non-ready states. Empty, missing-primary,
  truncated, and retryable error states are covered.
- Worktrees in the Web workbench now expand into sessions. Sessions load
  lazily from `GET /v1/hosts/{hostId}/sessions?worktreeId=...`; rows show the
  title and lifecycle state. Empty, truncated, and retryable error states are
  covered; terminal attachment remains a later slice.
- Removed the interim Web `Sessions | Settings` tab row and the metadata detail
  pages. The tree now acts only as navigation, the center is reserved for
  workspace tabs, and Settings opens from the sidebar footer.
- Worktree-scoped terminal tabs in the Web workbench. Selecting a session
  opens an xterm tab for its worktree; tabs stay mounted across worktree and
  Settings switches and stream the host snapshot and live output through a
  ticket WebSocket. Closing a tab detaches the view without stopping the
  session.
- Web terminal tabs are interactive. A visible tab acquires the session's
  input lease, sends keyboard and paste input, and fits/resizes the shared PTY
  only while holding it; hiding the tab releases the lease for desktop clients.
  If another client owns the input, the tab stays attached read-only and offers
  **Take over**. Large pastes are chunked under the host's input limit.
- The Web sidebar now consumes the host events WebSocket. Repositories,
  worktrees, sessions, preparation progress, removals, and activity update
  without a refresh; a dropped stream reconnects with backoff and refetches the
  loaded caches. Repositories also emit a removal event. The 3-second
  preparation poll is gone.
- A new **Attention** queue above the Web host tree aggregates needs-you
  sessions across online hosts: waiting for permission or an answer, failed,
  finished but unread, and unrequested non-zero exits. Opening a row loads the
  session's context and opens its tab; finished turns are marked read through a
  new `POST /v1/hosts/{hostId}/sessions/{sessionId}/read` route. Rows animate
  in, press and focus states are explicit, and the sticky host header uses a
  translucent material that falls back for reduced motion, transparency, and
  higher contrast.
- A read-only **Files** browser in the Web Inspector and file viewer tabs in the
  center. **Browse files…** on a ready worktree (or the center's empty state)
  shows worktree-relative folders and files with sizes and a breadcrumb; clicking
  a file opens it as a center tab in a read-only Monaco viewer — the desktop
  client's engine and themes — with syntax highlighting, line numbers, folding,
  find, and go-to-line for UTF-8 text up to 2 MiB; Monaco loads lazily when the
  first file opens. Binary and oversized files are reported without data. New
  host `file.list` / `file.read` methods and API routes sit on the existing
  path-safe `fsx` workspace reader; `.git` and symlinks stay hidden and paths
  cannot escape the worktree.
- A right **Inspector** with **Files** and **Context** modes. Files is the
  worktree file browser; Context reflects the active host, repository, worktree,
  or session with status, live activity, provider/model, paths, timestamps, and
  errors. At 1280px and wider it is a 300–460px column resizable from its left
  edge; below that it becomes a right-side drawer with a backdrop, and choosing
  a file closes the drawer. It collapses from its close button or the sidebar
  footer.
- Context menus on every Web sidebar row, opened by right-click, touch
  long-press, `Shift+F10`, or the `⋯` trigger. Hosts can refresh, copy their
  ID, add a repository, and — for admins — rename or revoke. Repositories can
  refresh, copy their path, create a worktree, or rename. Worktrees can open
  their workspace, refresh, copy their path, create a session, or be removed
  after a dirty/unmerged preview. Sessions can open, stop, resume, restart,
  rename, or be removed, with unattended resume/restart restricted to admins.
  Create and rename forms run in a shared dialog; Resume/Restart remount the
  terminal on the new incarnation. New Web UI primitives back the menus and
  forms: `Menu`, `Dialog`, `Select`, `Checkbox`, and `Field`.
- Web repository onboarding now matches the desktop flow: **Open folder…**
  browses host directories, inspects the folder (repository, unborn, non-git,
  or a parent of repositories), and registers or initializes it. Non-git and
  unborn folders are registered immediately and prepared by a durable
  background first-commit job with a `Preparing` row, retry, and restart
  resume. **Clone repository…** streams progress, supports cancellation and
  safe cleanup, prompts for HTTPS credentials, offers repo-scoped credential
  saving, and provides a repo-scoped SSH panel (generate key, copy public key,
  test connection, verify host fingerprints). SSH keys, `known_hosts`, and
  saved tokens live under the repository's `.git/icode/`, never in `~/.ssh` or
  `~/.git-credentials`. A `Progress` primitive backs the new dialogs.
  Repository rows also gained **Remove repository…**, which unregisters the
  repository and its worktrees while leaving the checkout on disk; sessions
  must be removed first.
- Settings → Providers in the Web client (admins) creates, edits, and removes
  model providers per agent, with curated presets and Claude Code's bearer-token
  versus `x-api-key` choice. Each agent has a **For new sessions** default. The
  New session dialog no longer presents a dead provider picker: an agent with
  one provider selects it silently, several providers show a select initialized
  from the remembered choice, and none explains what to add. Provider keys stay
  encrypted on `icode-api` and are never returned to the browser.
- The Web file viewer is now an editor. File tabs load into a shared buffer
  store and save with ETag preconditions through `file.write`; external edits
  surface as a conflict dialog with Overwrite/Reload, a deleted file can be
  recreated, and **Keep mine** adopts the current disk ETag. `Ctrl/Cmd+S` saves
  the active tab, **Save all** handles every dirty buffer, and closing a dirty
  tab offers Save/Discard/Cancel. The transport budget rose to 6 MiB while the
  2 MiB file-text cap remains; larger files report without data.
- The Web Inspector's Files mode is an expandable file manager instead of a
  one-directory browser: lazy directories, multi-select and range selection,
  typeahead, keyboard navigation, inline create/rename with validation, context
  menus, cut/copy/paste, drag-drop move and copy, duplicate, a 20-step undo,
  git decorations from `git.status`, ignore filters, sort/compact/nesting, and
  auto-reveal. On Linux, deleting uses XDG trash (`trashx`) with a trash view,
  restore, and an explicit permanent-delete fallback; other host platforms
  report trash as unavailable and offer permanent delete directly.
- The Web workbench now watches open worktrees: one ticket WebSocket drives
  `file.watch` stream events, expanded directories and open-tab parents form
  the watched roots, and WSL/unsupported backends fall back to visible 2-second
  polling. Clean tabs reload silently, dirty tabs show a changed banner and
  **Keep mine**, deleted tabs show Recreate/Close. Preview file tabs are
  replaced by the next single-click open and become permanent on double-click
  or first edit; pinned tabs survive close-all. `Ctrl/Cmd+P` fuzzy quick-open
  indexes the worktree and accepts `path:line`; IndexedDB hot exit restores
  file tabs and dirty buffers after a reload, with `beforeunload` protection.
- The Web Inspector gained **Search** and **History** modes. Search supports
  literal and Go RE2 regex queries, case/whole-word toggles, include/exclude
  globs (the new `globx` dialect), grouped results, cancellation/supersede, and
  literal replace with an explicit confirmation and per-file report. History
  pages `git.log` for all commits or the session-base range, filters by path,
  shows refs and merge markers, opens commit detail with per-parent comparison,
  and opens read-only unified diff tabs from `git.revisionFileDiff`.
- Quick diff and inline blame in the Web editor. After loading the HEAD
  baseline, local line changes are marked in the gutter, line background, and
  overview ruler with `+N −M` counts; clicking a mark opens a peek with the
  changed lines, Previous/Next, and **Stage**/**Discard** actions built from
  the file's real Git diff (`git.applyPatch`, with a two-click discard
  confirm and a reload after discard). If the file already has staged changes
  or the diff is untracked, the peek explains why actions are unavailable.
  Blame toggles on the caret line with author, relative time, summary, and a
  commit hover; it hides while the buffer has unsaved edits.
- The Web client now has a full **Source Control** surface in the Inspector.
  **Changes** groups conflicted, staged, unstaged, and untracked paths with
  per-file and group-level stage/unstage/discard, a draft commit composer with
  Commit, Commit all, and Amend, and `Ctrl/Cmd+Enter`. Working-tree diff tabs
  stage, unstage, or discard individual hunks; conflicting files open in the
  editor and can be marked resolved. The panel fetches, pulls, pushes or
  publishes, pushes to a chosen remote branch, and merges a local branch;
  merge/rebase/cherry-pick/revert operations show Continue/Abort and stay
  blocked until conflicts are resolved. History commit detail adds
  Cherry-pick, Revert, and soft/mixed/hard Reset. The host exposes the
  corresponding `git.stage/unstage/discardPaths/resolveConflict/commit/amend/
  remotes/fetch/pull/push/publish/pushTo/merge/continueOperation/
  abortOperation/cherryPick/revert/reset` methods over new API routes.

- The Web client is now bilingual. It follows the browser language on first
  load (Simplified Chinese or English), remembers an explicit choice, and
  exposes a one-tap language switch on the auth screen and in the sidebar.
  Chrome, auth, settings, Files, Search, Changes/SCM, History, quick diff,
  blame, and the workbench dialogs all use one catalog with English fallback.

- iCode Web now ships as a deployable tarball for Linux amd64 and arm64,
  containing `icode-api`, `icodelet`, the embedded Web client, and
  `start.sh`/`stop.sh`/`status.sh`. The startup script reads `icode.env`,
  starts the API and a local host, mints a one-time enrollment token and
  enrolls the host on first run, waits for health, and writes logs and PID
  files. `icode-api run --context-path=/icode` (and `ICODE_CONTEXT_PATH`)
  mounts the UI, API, and WebSockets under a URL prefix; the Web bundle uses
  relative assets and derives the prefix from the page URL, and `icodelet`
  keeps the prefix when connecting. A systemd unit and reverse-proxy example
  ship with the bundle. Build with `make -C server package-web`.

## [0.46.0] - 2026-11-30

### Changed

- Adding a project is now two explicit commands instead of one flow with a
  mode switch: **Open folder…** opens an existing folder, and **Clone
  repository…** clones a remote into a new folder. The New Work menu, the
  Projects header, the empty Projects row, and the empty workspace all offer
  both commands.
- Each command opens the Add Project dialog already set to its task, so the
  Open/Clone switch no longer appears when the entry point chose the mode.
- The Projects header "+" opens a small menu with the two commands instead of
  starting an unnamed add flow.
- The Add Project dialog is a proper modal now: it renders above the window,
  keeps Tab inside the dialog, locks the page behind it, closes on Escape
  when idle, and returns focus to whatever opened it.
- Its controls come from the design system: text fields, the WSL distro
  picker, checkboxes, buttons, progress and inline notices match the rest of
  the app.
- Running a project in WSL is one compact "Run in" picker instead of two large
  environment cards; elsewhere the picker is hidden because there is only one
  environment. Opening a folder shows the path field directly, with Browse as
  a secondary action.
- Cloning remembers the last destination folder per environment and shows it
  as a one-line "Clone into …" summary; Change reveals the folder and name
  fields. Authentication is one panel: HTTPS username/token by default, with
  "Use SSH instead" for keys, host-fingerprint confirmation and the
  post-clone credential persistence choice.
- The dialog lives in `components/projects/AddProjectDialog.tsx`.

## [0.45.0] - 2026-11-30

### Changed

- Checkboxes share one control across the app: a token-styled box over a native
  input, so keyboard, forms and assistive technology keep the platform
  checkbox while the box follows the app theme. It supports controlled and
  uncontrolled use, a mixed/indeterminate state, and presses down slightly on
  click. The task composer's "hold dependents" and the clone SSH/persist
  consents use it.
- Progress bars are a shared component with a determinate fill and a true
  indeterminate state (`value={null}`): no percentage is announced and a
  single accent segment travels across the rail, resting still when the user
  asks for reduced motion. The update download banner and the clone progress
  line use it.
- The Add Project dialog's Open/Clone switch is now a segmented control: a
  native radio group with a thumb that slides from the old option to the new
  one, so the two modes read as one moving object.

## [0.44.1] - 2026-11-30

### Fixed

- Bot turns no longer fail after a fixed two-minute deadline. A turn is now
  bounded by silence: it is stopped only after ten minutes without harness
  output, so a long model response can finish. Automated (proactive) turns keep
  a 45-minute hard ceiling; user-initiated turns have no total cap and can be
  stopped from the UI.
- A harness that does time out is retried once on a fresh process before the
  turn reports an error. A killed turn executes no actions, so the retry is
  side-effect free.

## [0.44.0] - 2026-11-29

### Changed

- Form selects are now app-owned comboboxes instead of the operating system's
  menu: the opened list follows the app theme, draws above the window, and
  shows group headings, disabled rows and a check on the selected option.
- The new-session Harness and branch pickers are searchable, with arrow,
  Home/End and Enter keyboard navigation, prefix type-ahead on the short lists,
  and the ARIA combobox/listbox pattern. Escape closes only the list, not the
  dialog that holds it.
- Text fields now carry the Ant input shell: prefix/suffix slots, addons, a
  hover clear button, and a character counter driven by `maxLength`
  (`showCount`/`count`). `onPressEnter`, outlined/filled/borderless/underlined
  variants and an error/warning status are available too, with
  `Input.Password` and `Input.Search` on the same export. Capped fields
  (session title, bot name and role, group name) show their limit.
- Design-system components live one per directory under `components/ui/`
  (`Button/index.tsx`, `Select/select-data.ts`, ...); imports are unchanged.

## [0.43.0] - 2026-11-29

### Changed

- Dialogs render above the whole window from their own overlay layer, so a
  short pane, a scrolled list or a toolbar can no longer clip a dialog or
  change where it stacks.
- While a dialog is open the page behind it stops scrolling and its controls
  become inert: clicks and Tab cannot reach the workspace, and assistive
  technology reads only the dialog. Closing the last dialog restores both.
- The shared dialog primitive is now named `Modal`, matching the Ant Design
  naming used in the design system.
- The modal accepts Ant-style slots: `title`, `closable`/`closeIcon`,
  `headerClassName`, and a `footer` (a node, or a function over the default
  Cancel/OK row) with `footerClassName`, `okText`, `cancelText`, `onOk`,
  `onCancel` and `confirmLoading`. Every dialog uses the prop API now; the
  header and footer rows are internal to `Modal`.

## [0.42.0] - 2026-11-29

### Changed

- Bot group rooms now have real pane management: close a split pane from its
  header, create or close an empty pane from the picker, and use the pane menu
  to split right/down, close the focused pane, or unsplit.
- Room tabs and split dividers show drag handles. Dragging a room over a pane
  previews where the new split will land; the divider is visibly resizable.
- "Needs you" in a bot group sits under the group header instead of below the
  room and composer. A task awaiting review shows its Review Decision first in
  the task Overview; after a decision it returns to its history position.

### Fixed

- Closing the last room in a split pane collapses the pane, and a persisted
  empty pane with no room to fill it is removed instead of leaving a blank half
  of the group workspace.
- Review actions are no longer below the evidence when a task needs a decision.

## [0.41.0] - 2026-11-29

### Changed

- Forms share one set of controls and labels. The new-session, bot, group and
  bot-settings forms use the same text fields, selects and textareas, with real
  labels that focus their control when clicked.
- Keyboard focus on a field shows the app-wide focus ring again, and a field
  marked invalid reads as destructive without per-form styling.
- Bot, group and bot-settings dialogs submit their primary action on Enter
  (bot settings does so from its identity tab), like the new-session form; the
  template filter keeps Enter for filtering.
- Inline preparation and warning notes keep their text at full contrast.

## [0.40.0] - 2026-11-29

### Changed

- Every confirmation and alert dialog now shares one frame. Focus is trapped
  while a dialog is open and restored to its trigger when it closes; Escape
  cancels; confirmations are announced as alert dialogs. Destructive
  confirmations start focused on Cancel, and alerts no longer carry a second
  close button beside Cancel.
- The new-session, file, removal, sleep, branch and update dialogs share the
  same buttons, so press feedback, hover and disabled states match. Long
  translated labels wrap instead of overflowing the panel.
- The bot, group, history and item dialogs use the same frame as well. Bot
  settings tabs now behave as real tabs, including arrow-key navigation.
- Archive and delete prompts use the app's own alert instead of the system
  confirm, and a confirmation opened from a settings dialog closes only itself
  on Escape. Caution prompts read amber; deletions stay red.

### Fixed

- A failed branch-list read in the new-session dialog offers Retry instead of a
  dead-end message.
- Bot home and side-chat panes fill the workspace width. They no longer shrink
  to a narrow centered column and leave unused space beside the Items rail.
- The chat reading column grows with large displays and fills the pane from
  1920px up. Bot and group transcripts and the composer no longer leave a
  fixed band of empty canvas on 2K and larger full-screen windows. Assistant
  responses and bot messages use the full column width; user bubbles stay
  bounded.

## [0.39.0] - 2026-11-28

### Changed

- **The new-session dialog is a single short form.** It asks only for the
  Harness, the start ref and branch name for a fresh worktree, and an optional
  session title. The repository and checkout come from the sidebar row the
  dialog was opened from; the repository picker, checkout picker, Harness
  search, availability count and per-Harness diagnostics are gone. Detection
  guidance now appears only when detection fails or nothing is launchable.

## [0.38.0] - 2026-11-27

### Added

- The group room now has a conversation-first layout. A single-room workspace
  drops the redundant tab strip and Items rail, and the header exposes an
  Items toggle when the work rail is needed.
- Single-room actions move to a header room menu with Pin and Close; untouched
  threads are numbered when several share the default title.
- The Needs list has one home at a time: the bottom dock when Items is closed,
  or the rail when it is open. Permission prompts stay in the dock.

### Changed

- The group chat uses a 13px body with a 10.5-11.5px metadata scale, larger
  message actions, a 24px tab close target, and an 11px split-divider hit area.
- The Needs dock is capped at 45vh and scrolls, so it cannot consume the room.
- New split panes are only offered at xl and above; an existing split can still
  be unsplit at narrower widths.

### Fixed

- Long group histories now scroll inside the room instead of pushing the
  composer out of the window.
- Room content fills the pane instead of shrinking to its content width, and
  split panes no longer overflow horizontally.
- The duplicate room header and empty Items rail are gone.

## [0.37.0] - 2026-11-27

### Added

- Project rows open a rich hover card with the full path, branch, session count
  and needs. It clamps to the viewport, follows RTL, and opens from keyboard
  focus as well as the pointer.
- Project, worktree, tree-session and pinned-session menus can move rows up or
  down, so ordering no longer requires a drag. Pinned sessions now follow pin
  order and can be dragged too.
- Large session groups render in 80-row windows with localized Show earlier and
  Show later controls. The active session always shifts the window and scrolls
  into view once its data and group are available.

### Fixed

- Project rows no longer reflow when the branch appears on hover; long branches
  truncate and stay available in the row title.
- Session and project counts cap at 999+ and 99+ while keeping the full value in
  accessible names; needs badges cap at 9+.
- Missing or empty branches fall back to an em dash, worktree rows use their
  branch as the accessible name, and failed-preparation dots expose their reason.
- 11px secondary text uses the full muted color, and the chevron toggles have
  24x24 hit targets while keeping their 16px glyphs.

### Changed

- Project rows and the Projects section controls have press feedback,
  focus-visible hover parity, and reduced-motion transitions.
- Session rows use content-visibility with intrinsic sizes, and the new batch
  controls are localized in all eight catalogs.

## [0.36.1] - 2026-11-27

### Added

- The Bots sidebar row menu can move a group or bot up or down, so reordering
  no longer requires a drag.
- The Bots sidebar shows a loading skeleton and an inline load error with Retry
  instead of a blank section.

### Fixed

- Long bot and group names are available from the row title and wrap in the
  hover card; long previews are clipped in accessible labels and tooltips.
- One-member groups say "1 member" in every locale, and needs counts keep their
  full value in accessible labels while the row stays compact.
- Emoji-first names get the correct avatar initial, broken avatar images fall
  back to initials, and a multi-character mascot renders as one grapheme.
- The Bots hover card clamps to the viewport using its real height and opens on
  the correct side in RTL; the selected-row accent follows the reading
  direction.
- The Bots search field has an accessible name, and groups with long rosters
  skip offscreen paint/layout with content-visibility.

### Changed

- Bots sidebar rows now have press and drag feedback, and keyboard focus opens
  the same hover card as the mouse.

## [0.36.0] - 2026-11-27

### Added

- **Bot home side chats.** A bot's pinned Home tab now sits beside side chats in
  the bot's own workspace. The `+` menu starts a New Home Chat or a chat on any
  available agent (Claude, Codex, OpenCode). The first owner message names a
  side chat; every chat has its own transcript, runtime, sandbox, unread dot and
  persisted tab, and closed chats can be reopened from Session History.
- **Per-chat agents.** A side chat remembers the agent it was started with,
  independently of the bot's configured harness priority. Its header shows the
  agent, and unavailable agents are disabled in the menu.
- **Global Session History.** A searchable dialog spans project sessions,
  tasks, group rooms and bot chats. Open it from the sidebar History button,
  Ctrl/Cmd+K, or a bot chat header; filter by kind and search titles, task
  prompts, and durable room/chat message bodies.
- **Workspace room tabs.** Group rooms are now tabs in a group workspace with
  split panes, drag reorder, pin, rename, color, copy tab ID,
  close-others/left/right/all, and hot-exit restore. Closing a room never
  deletes its thread.
- **Room history and thread discovery.** A room history dialog lists every
  thread, including closed rooms, and the group header offers a Threads menu.
- **Per-room unread.** Each room tracks message and bot-turn activity, lights
  only while hidden or unfocused, and clears when visible with the window
  attended. The sidebar group row previews the latest room and keeps a separate
  group-home unread flag.
- **Group workspace chrome.** One group header owns the name, member faces,
  reply mode, Threads menu, settings and Stop; one Items rail and one
  Needs-you dock stay group-wide while rooms split.

### Changed

- Replaced the fixed app-level bots tab strip with workspace-scoped tabs,
  matching the center workspace model used by project sessions. Settings,
  Schedules and Tasks keep a title bar.
- Bot home and group rooms share the workspace tab engine: pin order,
  move-to-split, drop zones and per-workspace split persistence.
- The first post to a group thread titles it from its first line, up to 80
  characters, and never retitles it. The thread cap is removed.
- Group room chrome moved to the workspace header and tab strip; each room pane
  keeps the transcript, composer, turn cards and local Stop.
- `assistant_threads` gains one Home thread per bot plus side chats (schema
  v38) and a per-chat harness (v39). Existing databases upgrade automatically.

### Fixed

- Bot chats and group rooms now merge local read watermarks so a refresh that
  left before a read cannot raise its unread count again, and per-group thread
  refreshes are coalesced during message bursts.
- A bot's Home tab cannot be closed; a new Home Chat demotes the old one to a
  side chat instead of discarding its transcript.

## [0.35.1] - 2026-11-27

### Fixed

- **@ mentions.** A bot's home composer now lists the owner's other bots when
  typing `@`, with arrow-key/Tab selection and Escape. The group mention
  picker tracks the input's real caret, so it opens reliably while typing.
- A bots smoke regression now asserts both mention pickers open.

## [0.35.0] - 2026-11-27

### Changed

- Bot home and group rooms share one composer: a rounded card that grows to
  eight lines, keeps a separate draft per chat across reloads, never sends on
  Enter while an IME is composing, queues messages while the bot is working,
  turns the primary button into Stop when nothing is typed, and gives the
  group mention picker arrow-key navigation with Enter/Tab and Escape.
- The composer attaches files by path (picker, drop or paste), shows chips
  with image previews, and offers dictation where the system speech
  recognizer exists.
- Slash commands: `/new`, `/stop` and `/settings` in a bot home; `/thread`,
  `/stop` and `/settings` in a group room.
- The bot composer shows an agent picker and a context ring for the last
  prompt against the prompt budget.

## [0.34.0] - 2026-11-27

### Added

- The New Bot dialog now has a **Run on** selector (Auto, this computer, or a
  WSL distro), matching bot settings. A template bot can be created on the same
  target as the project it supports instead of starting on Auto.
- **Bot memory is a file.** Each bot now owns a `MEMORY.md` with one fact per
  line, plus a `memory/` folder for topic notes. The Memory tab in bot settings
  shows what the bot knows, lets you add, reword and forget facts, lists topic
  files, and keeps a change history with Undo. Bot turns and task sessions load
  the newest 200 lines; `memory.add` and `memory.forget` write the file directly
  and mark the source as the bot. Existing bot-scoped memory moves into
  `MEMORY.md` on the first start after upgrading.
- **Group room approvals.** Claude permission requests from a group task's
  worker session now appear in the room's Needs you dock, where they can be
  allowed or denied without leaving the room.
- **Live worker preview.** The Needs you dock polls the waiting task's session
  and shows its latest output, with a reply box that writes to the same session.
- Waiting group tasks now post their own notification instead of being folded
  into the earlier started message.
- **Bot home folders.** Every bot gets `SOUL.md`, `AGENTS.md`, `CLAUDE.md`,
  `bot.json`, `MEMORY.md`, `memory/` and `skills/` under the app's data folder.
  The Memory tab can open the folder.
- **Memory upkeep.** Completed and canceled work leaves a dated line in
  `memory/journal/YYYY-MM.md`; an over-long `MEMORY.md` moves its oldest facts
  to `memory/archive.md` (at startup, every six hours, or from Tidy up in
  settings), and Undo restores them. A lost `MEMORY.md` is rebuilt from its
  change history, and a bot cannot quietly re-add a fact a recent tidy-up
  moved out.
- **Bot mail.** A bot can ask another bot directly with `peers.message`; the
  message runs in the recipient's home chat and its answer comes back to the
  sender. Mail is durable across restarts, waits for a busy recipient, and
  stops after one answer so bots cannot loop.
- **Bot skills.** A Skills tab in bot settings lists `skills/<name>/SKILL.md`,
  with create, edit and delete; each skill's text is loaded into the bot's
  prompts within the memory budget.
- **Bot automations.** An Automations tab schedules a recurring prompt in a
  bot's home chat (every 1 minute to 7 days), with pause and delete. Runs are
  durable, a busy bot retries in a minute, and a paused bot is not woken.

### Changed

- Memory no longer has proposed/active/archived states, per-bot approval, or
  project and group scopes; the bot's own file is the whole memory. Facts are
  marked with where they came from rather than requiring approval.
- Memory actions changed to `memory.add` (`text`) and `memory.forget` (`fact`).
- Schema v36 adds the durable bot-mail queue (`bot_peer_mail`); v37 adds
  scheduled bot automations (`bot_automations`).

## [0.33.0] - 2026-11-26

### Added

- **Yarcy is now an official template.** The Chief of Staff template creates a
  cross-project coordinator that tracks decisions, owners and follow-ups,
  alongside the other 24 templates.

### Changed

- **The built-in global assistant surface is gone.** The sidebar footer entry,
  Assistant tab, global assistant settings, notification section, command
  palette action and `assistant.*` IPC are removed. Bots, groups, Items and the
  task workbench are the only chat and work surfaces.
- The built-in assistant profile and main thread are archived by schema v35.
  Existing history stays in the database but is no longer resolved by the app.
- Auto-dispatch and notification settings live with each bot. Task
  notifications route to the task's bot thread; tasks without a bot remain in
  the task queue and Items view.

## [0.32.0] - 2026-11-26

### Added

- **Bots.** Persistent teammates with their own home chat, role, instructions,
  memory and agent settings. Create one from 24 official templates across
  coding, releases, support, planning, ops and personal work, or start blank.
  Bots support uploaded pictures or mascot/outfit avatars, pause/resume,
  archive, read/unread state, notification mute and per-bot unread badges.
- **Bot groups.** Shared rooms with threads, member management, reply modes
  (a chosen bot, all bots, or mentions only), @mention hand-offs, Stop,
  per-bot room sessions and quoted room context.
- **Items.** The task queue gains an owner-facing item view with derived
  statuses, comments, questions and answers, snooze, manual status overrides,
  attachments, links and worker reports.
- **Scoped memory.** Bot, project and group memory with proposed, active and
  archived states and explicit approval; only active entries enter prompts.
- **Bots in the main sidebar.** Groups and bots share one manual order with
  drag reorder, a resizable section, search, sort and filters (manual, agent,
  recent, name), hover cards, a collapsed preview and row context menus.
- **Dynamic center tabs** for bot home chats, group rooms and threads, and bot
  settings, with unread badges and per-tab close.
- New bot and group dialogs, bot settings (identity, agent, access, memory),
  group settings (members, default replier, reply mode, archive, delete), and
  group mute/read actions.
- Notification drawer sections for bots and groups.

### Changed

- The main sidebar is now Bots plus Projects and their workspaces. The old
  Team surface, Team tab, team sidebar and team IPC/store are removed; existing
  teams migrate to groups with a default thread and their messages preserved.
- Tasks are the worker layer behind Items. Task creation can target a bot and a
  group thread; task milestones appear in the room, and owner answers resume
  the worker.
- The global assistant is Yarcy throughout the README and UI. Its profile is no
  longer an owner-visible bot: a fresh install starts with an empty Bots roster
  and creates the first bot from a template.
- The harness catalog is trimmed to the supported entries (44 providers plus
  the shell).
- Databases migrate forward automatically through schema v33 on first launch.

## [0.31.0] - 2026-11-25

### Added

- Worktree rows in the sidebar now offer **Remove worktree…** in their context
  menu. Removal stops every session running in the checkout, removes it from
  disk, and deletes all sessions attached to it in one operation, with an
  optional branch deletion. Uncommitted or unmerged work still blocks removal;
  the dialog then names the files or commits and offers a deliberate discard.

## [0.30.2] - 2026-11-25

### Changed

- Removed the redundant + buttons on sidebar workspace rows. New tabs are
  created from the worktree bar's + or the row's context menu.
- The worktree bar's + now opens the New Session dialog directly instead of a
  dropdown menu, so an agent or terminal is chosen in one step.

### Fixed

- The worktree bar's new-tab button is now a centered 28px control with a
  14px icon, matching the tab row instead of sitting top-aligned and small.

## [0.30.1] - 2026-11-25

### Changed

- The sidebar is now project → workspace. Raw terminal sessions no longer get a
  row; agent sessions keep a compact status row under their workspace, and all
  sessions are switched and managed through the center tabs. Session actions
  (details, sleep, wake, restart, resume, remove) are on the session tab's
  context menu.
- Closing a running session or terminal tab now asks for confirmation, then
  kills the process and closes the tab. The worktree, branch and open editor
  buffers stay; agent sessions keep a stopped row under their workspace.
- The worktree bar's `+` now sits directly after the last tab instead of at the
  far edge of the bar.

### Fixed

- Selecting a session from the sidebar always brings its terminal forward, even
  when it was already the active session or its tab was hidden.
- Closing the focused tab falls back to the next open tab instead of leaving an
  empty pane, and the active session follows the terminal that is displayed.
- The split pane picker only lists tabs that are not already visible in another
  pane.
- Worktree headers in the sidebar show the branch instead of an identical
  "Shared workspace" label for every checkout.
- Selecting a workspace whose last session tab was closed reopens that stopped
  session instead of leaving the row inert.
- A slow Files directory restore no longer overwrites a selection the user made
  while it was loading.

## [0.30.0] - 2026-11-25

### Added

- **Center tabs are worktree-scoped.** Agent sessions, raw terminals, files and
  diffs now share one ordered tab list per worktree (or the default checkout).
  Splitting creates an empty pane with a tab picker; each pane remembers its own
  active tab and a tab is displayed in at most one pane. Closing a session tab
  hides it while its PTY keeps running; closing a file or diff tab closes it,
  with the usual unsaved-file prompt. Direct sessions that are not displayed
  stay mounted in a hidden terminal host, including across worktree switches.
- The worktree bar replaces the session header: workspace identity, the unified
  tab list, split/zoom controls, Save all/Close all, and a `+` menu for a new
  agent or raw terminal. Session actions remain on the tab context menu and the
  sidebar row menu.
- Files, buffers, review drafts, explorer position, file clipboard, Monaco model
  caches, file index and the split layout follow the worktree. Hot-exit v2 stores
  direct tabs by workspace and migrates session-scoped v1 payloads once after
  sessions load.

### Changed

- One files-watch host and one SCM controller serve a worktree; switching the
  owner session resubscribes IPC without dropping tabs or buffers.
- The app-close save resolves each worktree scope to a live owner session.

## [0.29.0] - 2026-11-24

### Added

- **The center is now the workbench tab surface.** The terminal, open files and
  diffs share one tab strip. A single click opens an italic preview tab that the
  next single click replaces; double-clicking, typing, saving or acting on a
  diff pins it. Hot-exit restores file tabs as permanent tabs, with their order
  and whether the editor or terminal was showing.
- **Diffs open in the center.** Clicking a working-tree, staged, untracked,
  conflict or committed-since-base row opens its diff in a center tab, beside
  the terminal, using the shared Source Control controller for hunk and conflict
  actions. A diff tab follows its path when a hunk moves it between the index and
  the worktree, and shows a stale notice if the change disappears entirely.
- Files and Source Control row actions, search results, quick open, the command
  palette and terminal links all route to the center editor.

### Changed

- The right inspector is a navigator: Files is a tree-only list and Source
  Control is a change list. The History panel keeps its own list/detail layout in
  the inspector.
- The Files watcher has one owner per session (`SessionFilesWatchHost`); the
  tree registers expanded folders and open tabs keep reconciliation alive while
  the editor is showing. Source Control keeps one controller per session.
- Inline blame follows the caret line only while the editor is the visible,
  focused center tab.

### Removed

- The unreachable in-session `layout="tabs"` Files/Changes/Search center branch
  and its duplicated test ids. `TaskWorkbench` keeps its own Files/Changes
  composition unchanged.

## [0.28.0] - 2026-11-24

### Changed

- Clicking a project row in the left sidebar now expands or collapses its
  sessions as well as opening the project, matching every other collapsible
  row. The disclosure arrow still toggles the group without changing the
  current view.

### Fixed

- Escape now dismisses an open context menu or popover before it dismisses the
  Files or Source Control detail pane. In Source Control it also clears a
  batch selection before closing the pane. Previously the pane's shortcut
  consumed the key first, so the menu, popover or selection stayed put.
- Unstaging a file's last hunk keeps its diff open: the view follows the file
  from **Staged changes** to **Changes** instead of closing the detail pane.

## [0.27.0] - 2026-11-24

### Added

- **Sessions repair their own workspaces.** Opening or retrying a session
  probes its checkout with filesystem evidence (no Git process in the common
  case), rebuilds a lost Git registration or index when that is safe, and
  re-creates a missing checkout from its owned branch. A background sweep after
  first paint repairs the rest without blocking the window.
- A session that cannot be repaired shows one plain problem panel with
  **Try again** and **Remove session**. When the directory still holds files
  that Git cannot re-attach, the panel offers **Start fresh (keep old files)**;
  the old directory is moved beside the new one, never deleted.
- Session details keep paths, branches, baselines, host authority and raw
  errors behind a collapsed **Technical details** section with a **Copy
  diagnostics** button.

### Changed

- Session state is now four user-facing labels: **Starting**, **Running**,
  **Stopped** and **Needs attention**. Worktree, Host, branch and path
  vocabulary is gone from the sidebar, header and details.
- The new-session dialog speaks in workspaces and project folders rather than
  worktrees and branch names.
- Windows worktree Git commands pass `core.longpaths` per command, so deep
  checkouts under `%APPDATA%` are less likely to fail.

### Fixed

- **A Host or PTY startup failure no longer marks the checkout failed.** Only a
  Git provisioning or verification failure can, which removes the misleading
  "Git does not recognise this directory" panel for process failures.
- "Check host" is gone; it only re-read a failed row and could not repair it.

## [0.26.2] - 2026-11-24

### Fixed

- Right-clicking the **Default checkout** row in the left sidebar now opens its
  actions — New session in the checkout, Copy path, Collapse/Expand — matching
  worktree rows. Both row types read one shared menu plan, so their actions
  cannot drift apart again.
- Worktree and Default checkout rows answer the keyboard Menu key (Shift+F10)
  as well as the pointer.

## [0.26.1] - 2026-11-24

### Fixed

- Right-clicking anywhere on a worktree row in the left sidebar opens
  **Worktree actions**. Previously only the branch label answered the
  right-click, so the add-session button and the row's padding did nothing.

### Changed

- Controls that answer a click show the hand cursor. Tailwind v4 leaves
  buttons on the default arrow, so the workbench sets the pointer in its base
  layer; disabled controls and drag handles keep their own cursors.

## [0.26.0] - 2026-11-24

### Fixed

- **A large monorepo no longer freezes the window when a session starts.** The
  Files and Source Control watchers skipped generated directories only when they
  sat at the checkout root, so a package-level `node_modules` was walked and
  watched file by file. On a 35,000-file checkout that meant 37,000 native
  watchers and a main process that stopped answering for minutes. Generated
  directories are now skipped at any depth; with the chokidar fallback that
  checkout needs about 500 watches instead of 37,000.
- **WSL checkouts are polled instead of watched through Windows.** A guest
  repository is owned by its distro, so translating its path and watching the
  Windows spelling could still descend into a large checkout from the main
  process. Files and Source Control now use their existing two-second polling
  fallback for every WSL target, and no watcher or native module is added to the
  guest artifacts.
- **Filesystem watchers run outside the Electron main process.** A dedicated
  watcher child now owns every physical watch. A crawl, a native watcher crash,
  or a failed subscription leaves Files and Source Control on their polling
  fallback and retries live mode a few times, instead of stalling the window.
  The watcher stops when the app does; it is never a detached process.
- **Local recursive watches use the operating system's native watcher.** The
  watcher child prefers `@parcel/watcher` (ReadDirectoryChangesW, FSEvents,
  inotify per directory) and prunes generated directories natively at any depth.
  A 35,000-file checkout no longer opens one handle per file; chokidar remains
  an automatic fallback when the native module cannot load.
- **The Files pane watches only visible directories.** It subscribes to the
  checkout root plus expanded folders and the parents of open tabs, and drops a
  folder's watch when it is collapsed. Windows and Linux use one shallow
  `fs.watch` per visible folder; macOS uses one recursive native subscription
  filtered to the visible set, avoiding descriptor pressure.

## [0.25.0] - 2026-11-23

> **Upgrading from 0.23.1 or 0.24.0:** those builds can be blocked by historical
> `unavailable` sessions. If the automatic update fails, remove the stale
> unavailable sessions or install this release manually once. The fix below
> applies to every later update.

### Added

- **Packaged update end-to-end check.** `pnpm smoke:update:win` installs an
  older build, serves the new installer through a local feed, and waits for the
  relaunched build to report its version. CI runs it on manual dispatch or with
  the `update-e2e` pull-request label.
- **Update diagnostics.** Auto-update logs now go to
  `userData/logs/update.log`, and a durable last-install journal lets the next
  launch report an interrupted install instead of silently reopening the old
  version.

### Fixed

- **Historical `unavailable` sessions no longer block updates.** Only a session
  whose own host cannot prove its state blocks an install; persisted tombstones
  no longer make `sleepLiveSessions` refuse every update. Unrelated host
  failures and the previous double-counted failure number are fixed at the same
  time. A live orphan is listed in the restart confirmation and stopped after
  the user consents.
- **The manual proxy now covers update downloads.** electron-updater uses its
  own net-session partition; the proxy runtime now applies the same policy to
  it, so a proxy configured only inside iCode no longer breaks downloads.
- **Update checks and downloads time out and can be cancelled.** A stalled feed
  request no longer leaves the app in `checking` forever, and a stalled download
  is aborted after two minutes without progress. The banner and Settings show a
  Cancel action while downloading.
- **Installer failures are surfaced.** The backend verifies that the downloaded
  installer exists before destroying windows, propagates electron-updater's
  synchronous install error, and records the attempt. Install errors show their
  session/process detail in the banner tooltip and Settings.
- **Concurrent install requests cannot run twice.** A double-clicked
  confirmation or a second window no longer schedules two teardowns from one
  ready state.
- **AppImage preflight checks the containing directory.** Replacing an AppImage
  needs directory write access, not only file write access.

### Changed

- **Prerelease tags publish as GitHub prereleases.** A `v*-beta.*` tag no longer
  becomes `latest` and breaks stable clients' update checks.
- **CI accepts signing secrets.** Windows and macOS packaging sign and verify
  artifacts when `WINDOWS_CSC_*`, `MACOS_CSC_*` and `APPLE_*` secrets are
  configured; unsigned development builds still work.
- Removed a state where the update detail was only visible in Settings; the
  banner tooltip now carries it. "Check now" is disabled while a downloaded
  update is ready instead of silently doing nothing.

## [0.24.0] - 2026-11-23

### Added

- **Resizable Projects and Tasks panes.** A horizontal seam divides the Projects
  list from the Tasks pane. Drag it to set the Tasks height, double-click to
  return to content-sized, and the committed height survives a relaunch. Tasks
  keeps at least 96px and Projects at least 140px; the stored preference is kept
  intact when the window shrinks. Collapsing Tasks makes the seam inert and
  preserves the last height for re-expansion.

### Changed

- **Project groups start collapsed.** Launching iCode shows the project list
  with every project group closed; expand a project with its chevron. Expansion
  is remembered while the window runs (including terminal focus mode) and resets
  on relaunch. The Projects section itself, the Default checkout and worktree
  group defaults, and the Tasks section behave as before.

## [0.23.1] - 2026-11-23

### Changed

- **WSL responsiveness.** Source Control, Files and checkout resolution no
  longer spawn one `wsl.exe` per guest request. A status refresh runs status and
  both numstat diffs in one guest script, simultaneous directory listings share
  one `find`, and checkout existence probes are cached for five seconds and
  single-flighted between Git and Files. Remote project availability is reused
  for ten seconds. The measured steady-state poll drops from about three
  spawns per second to under one; local targets are unchanged.

## [0.23.0] - 2026-11-23

### Added

- **In-app updates.** iCode checks the GitHub release feed shortly after launch
  and every six hours (disable it in **Settings → Updates**). Windows NSIS and
  packaged AppImage builds download on request and install after a restart.
  Unsigned macOS builds and deb/rpm installs link to the arch-matched download
  or release page instead. Restarting asks before ending live sessions, sleeps
  them first, and stops the detached terminal host and WSL holders so the
  installer can replace the app. The first build with this feature must still be
  installed manually once.

## [0.22.3] - 2026-11-23

### Fixed

- **Renderer busy-loop.** The removal-jobs subscription re-ran its load effect
  on every render because the shell's `onChanged` callback was recreated each
  time, so each state update scheduled another IPC read and pinned a CPU core.
  The hook now keeps its callbacks in latest-value refs, and the shell builds
  its refresh callback from stable members, so an idle window stops spinning
  and clicks no longer queue behind the loop.

## [0.22.2] - 2026-11-23

### Fixed

- **Private clone into a WSL project.** An authenticated clone no longer fails
  with "Invalid Git environment override." The one-attempt auth environment
  sets `SSH_ASKPASS` to suppress askpass prompts, but the guest Git executor
  admitted only `GIT_*` keys, so the credential preflight threw before
  `git ls-remote` ran. The guest allowlist now admits that exact key, and the
  streaming guest clone forwards it on both its direct and login-shell routes.

## [0.22.1] - 2026-11-23

### Fixed

- **Light appearance legibility.** Light-theme text is darker across the shell,
  source control, diffs and settings: primary ink is near-black, secondary and
  tertiary ink clear 7:1 and 5:1 on the panel, and the green/red status hues are
  deepened for text use. Filled danger and info buttons now pick their ink per
  appearance instead of assuming black. The terminal palette follows with a
  near-black default foreground and a 4.5:1 dynamic contrast floor, and the
  Monaco light theme uses the same ink.

## [0.22.0] - 2026-11-23

### Added

- **Authenticated clone.** Cloning a private repository now opens an in-dialog
  authentication step when Git reports an authentication failure. HTTPS
  credentials (username plus password or access token) are verified with
  `git ls-remote` before the clone and delivered through a one-attempt
  credential helper. The helper answers only the exact host and path, and its
  files are removed on success, failure, cancel or timeout. On WSL the handoff
  is a 0600 file plus a fixed helper script inside the distro. SSH is an equal
  entry point: check the key and agent, generate an ed25519 key with explicit
  consent, copy the public key, confirm and trust the host fingerprint, test
  access, then clone. After a successful HTTPS clone iCode offers to save the
  credential with the environment's existing helper, switch the origin to SSH,
  or opt in to the plaintext `store` helper with a warning. Background and
  agent Git operations still never prompt.

### Fixed

- WSL Git now carries the login shell's `SSH_AUTH_SOCK` into the direct spawn,
  so an agent started from the shell profile is visible to clone and fetch.
  The login-shell fallback also sets `GIT_TERMINAL_PROMPT=0` like the direct
  route instead of leaving the outcome to the profile.

## [0.21.0] - 2026-11-23

### Added

- **Copy Screen Content.** The terminal menu can copy the visible screen even
  when the program owns the selection, and terminal copy actions now report
  success or failure.

### Fixed

- **Terminal right-click with a program-owned selection.** A plain right-click
  now copies an existing terminal selection and otherwise opens the pane menu;
  Ctrl+right-click always opens the menu. In mouse-aware TUI programs such as
  Claude Code the right button is no longer forwarded to the program, so its
  own selection survives the menu. Alt+right-click still passes through.

## [0.20.0] - 2026-11-23

### Added

- **Sidebar drag reordering.** Projects, worktrees and sessions can be dragged
  to reorder the workspace sidebar. The order is stored in the app database, so
  it survives restarts; worktrees reorder within their project and sessions
  within their checkout group (the default checkout or a worktree).

## [0.19.2] - 2026-11-23

### Fixed

- **Session tab drag reordering.** Dragging a session tab now moves it to the
  target tab's slot. The drag source is tracked in a ref instead of React
  state, so `dragover` accepts the drop while the native drag loop is running;
  previously the drop never landed with real mouse input.

## [0.19.1] - 2026-11-22

### Fixed

- URL links in mouse-aware terminal programs, such as Claude Code, now open
  the link action popover on a plain click instead of doing nothing. The click
  is withheld from the program, and Ctrl/Cmd-click still opens the browser
  directly.

## [0.19.0] - 2026-11-22

### Added

- Terminal links. HTTP(S) URLs printed in terminal output are clickable, and a
  URL that soft-wraps across rows is detected as one link. A plain click opens a
  small action popover with **Open in Browser** and **Copy Link**;
  Cmd/Ctrl-click opens the browser directly. OSC 8 hyperlinks follow the same
  policy. Only http and https URLs can reach the OS browser, and a link click
  never overrides a text selection or a plain click in a mouse-aware TUI.

## [0.18.0] - 2026-11-22

### Added

- Terminal panes now provide a find bar, a pane context menu, platform-correct
  copy and paste shortcuts, copy-on-select with gutter trimming, OSC 52 TUI
  clipboard writes, and locally persisted terminal settings. Split, zoom, clear,
  reset, copy-context and close actions target the pane that opened the menu,
  not only the active session.

### Changed

- Upgraded xterm.js to the 6.1 beta family and added search and Unicode 11
  support. Live panes and read-only previews now share one terminal options
  builder.

## [0.17.3] - 2026-11-22

### Fixed

- OS notification clicks now land where the user can act: direct-session
  finishes and waits open the session terminal, task approvals open the task
  workbench, waiting and failed tasks open their terminal, review-ready tasks
  open Changes, and repo setup failures open the Mira card. Clicking a
  notification also restores a minimized window.

## [0.17.2] - 2026-11-22

### Changed

- A second readability pass on the workspace sidebar: project, session and task
  titles are 13px, worktree and default-checkout names 12px, state, branch,
  activity and task-status lines 11px, section headers 11px, and counts and
  badges 10px, with taller rows to match. The first pass in 0.17.1 still left
  secondary sidebar text hard to read.

## [0.17.1] - 2026-11-22

### Changed

- The workspace sidebar uses a readable type scale: session and task titles are
  12px, state, branch and activity lines are 10px, and section headers are 9px,
  with taller rows to match. Secondary sidebar text was previously as small as
  7.5px, and the footer status bar follows the same scale.

## [0.17.0] - 2026-11-21

### Added

- **Default checkout sessions.** Each project now shows an always-present
  **Default checkout** group — the repository's primary checkout, labelled with
  its live branch. Its **+** and the New Session dialog's **Run in** list start
  a terminal or agent in that folder without creating a worktree. Default-checkout
  sessions share the checkout with the user and each other, so agent sessions
  carry a persistent shared-checkout warning. Files, Search and Source Control
  work there, with Source Control showing repository-level changes that are not
  attributed to the session; review, annotate and merge remain worktree-only.
  Task, supervisor, Mira and CLI-created sessions still create isolated
  worktrees. No database migration is required: a default-checkout session is a
  session row without a worktree link. Legacy linkless sessions are presented in
  the same group and gain Files and repository-level Source Control.

## [0.16.0] - 2026-11-21

### Added

- Session rows and the session header now offer **Resume** for an exited or
  failed session whose harness conversation token was captured. Resume continues
  that conversation in a new process; **Restart** remains the explicit fresh
  start, and Resume never guesses a conversation when no token was recorded.

## [0.15.0] - 2026-11-21

### Added

- **New session** and task creation can start from a remote-tracking branch.
  The Start-from picker groups Local and Remote branches, refreshes the selected
  remote branch before creating the worktree, falls back to the last fetched ref
  when the refresh fails, and sets the branch upstream when its name matches the
  remote branch.

## [0.14.0] - 2026-11-21

### Added

- Session removal can delete the session's owned branch with its checkout.
  **Delete branch** is an explicit, default-off choice in the Remove dialog; the
  cleanup dialog still names uncommitted files and unmerged commits before one
  confirmation. Shared checkouts, active task chains and branches checked out in
  another worktree are refused before anything is deleted.

## [0.13.1] - 2026-11-21

### Changed

- The **New session** dialog lists only the Harnesses installed for the selected
  repository. Everything else folds behind **More agents**, and searching still
  reaches the full catalog.

## [0.13.0] - 2026-11-21

### Added

- App-wide network proxy settings under **Settings → Network** with System,
  Manual, and Off modes. Manual mode accepts separate HTTP and HTTPS proxy URLs
  plus a NO_PROXY list and applies them to provider tests, local Git, terminals,
  and WSL; System mode reuses the operating-system proxy and fills the
  non-Chromium environment where possible.
- WSL sessions and Git receive the proxy guest-side. Loopback proxies are
  rewritten to the Windows host gateway under WSL NAT, mirrored networking is
  left untouched, and a loopback-only proxy produces an actionable warning.
- POSIX GUI launches import proxy variables exported by the login shell.
- Provider tests and Git remote failures now distinguish proxy failures
  (`proxy_unreachable`, `proxy_auth_required`, `GIT_PROXY_FAILED`) from remote
  authentication or endpoint errors.

### Changed

- Local Git executors read the proxy environment for every command, so a
  settings change reaches clone, fetch, push, and session worktree operations
  without restarting the app.

### Fixed

- WSL guest commands without a configured proxy start synchronously again, so
  the guest-home probe cannot race the launcher.

### Notes

- Proxy authentication is not supported in this release; proxy URLs containing
  credentials are rejected.

## [0.12.0] - 2026-11-20

### Changed

- Add project registers a repository from the inspection's own resolution
  instead of running the same Git resolution twice, and runs the independent
  Git reads in parallel. The new project appears as soon as registration
  returns; the repository and session lists refresh in the background.
- WSL Add project resolves the repository in one guest script instead of a
  sequence of `wsl.exe` calls, and reuses a successful distro discovery for a
  few seconds.

## [0.11.0] - 2026-11-19

### Added

- Agent providers now use a shared recipe registry with 19 implemented
  endpoint recipes: Claude Code, Codex, OpenCode, OpenClaude, CodeBuddy,
  Kimi, ZCode, Qwen Code, Kilo, Continue, Pi, OMP, Ante, Copilot, Gemini,
  Aider, Goose, Grok and Mistral Vibe. A recipe becomes selectable in
  Settings only after its hands-on check against a local mock endpoint
  passes; the shipped list remains Claude Code, Codex and OpenCode until
  then.
- The provider settings card uses a harness picker with a recipe-aware form,
  protocol and documentation links, generated config-file previews, and
  protocol-family presets. API keys stay masked in the preview.
- Added a local provider verification harness: `pnpm verify:providers` runs
  the installed CLIs against a mock endpoint, and a support matrix records
  the verified CLI version for each recipe.

### Changed

- Provider harnesses are decoupled from the Mira, AI commit-message and
  supervisor model-harness set, so adding a provider cannot claim assistant
  behavior it does not support.
- Provider storage widened to the implemented recipe set (migration 20);
  existing provider rows and selections are preserved.
- Provider probes now run by protocol and cover Google GenAI endpoints.

### Fixed

- Agent-provider strings are translated in every supported language.

## [0.10.1] - 2026-11-19

### Changed

- Agent settings now live in one Agents & harnesses card with a single Agent
  status switch and one expandable list. The separate Harnesses, Agent status
  hooks and OpenCode cards are gone; “Show all 45 harnesses” reveals the full
  catalog.
- Managed status hooks now share one provider registry, one format-adapter map
  and one config-path default, removing four duplicate provider lists and five
  duplicated dispatch chains. On-disk hook and plugin layouts are unchanged.

### Fixed

- Harness counts in Settings and the sidebar use the detected catalog total
  instead of the stale placeholder of four.

## [0.10.0] - 2026-11-19

### Added

- iCode now exposes a 45-entry agent launch catalog alongside its terminal.
  The New Session picker has a primary/community split, alias-aware search,
  and per-harness launch arguments and required-command checks.
- Managed status hooks cover 21 agent CLIs, local and WSL: Gemini, Qwen Code,
  Cursor, Copilot, Grok, Kimi, Amp, Droid, OpenClaude, Qoder, Qoder China,
  CodeBuddy, Antigravity, Command Code, Devin, Muse, ZCode, Kiro, DeepSeek
  Harness, Jcode and Hermes. The default-on setting reports working, waiting
  and done without changing user-owned hooks, and the Settings card shows each
  provider's state and config path.
- OpenCode has a managed status plugin for 1.x and 2.x, with prompt/assistant
  previews, permission and question attention, and indented subagent rows.
- Sessions can report harness activity from managed plugins and terminal
  program/title evidence, and sleep/wake uses the expanded resume recipes.

### Changed

- Session harness IDs are validated by a seeded `harnesses` table (migration
  19). Provider injection and Mira remain deliberately limited to Claude,
  Codex and OpenCode.
- Workspace trust no longer falls through to Codex for unknown harnesses, and
  previews launch through the catalog's aliases and arguments.

### Fixed

- The OpenCode plugin reports an initial idle state when it loads, instead of
  leaving the session unknown.
- The WSL host build script strips CRLF so guest artifacts do not carry
  Windows line endings into shell execution.

## [0.9.17] - 2026-11-18

### Fixed

- A task-owned session stays out of its project's session list after the task is
  archived.
- The terminal's leftover viewport strip uses the terminal background, so the
  light theme no longer shows a black bar below the last rendered row.
- Mira's conversation selector formats its timestamp in the app language rather
  than the operating-system locale.

### Changed

- README screenshots are refreshed for the current workbench, with new figures
  for the session row menu and the warning-only removal dialog.
- The Files panel and workspace sidebar are split into focused controller hooks
  and view components. Session lifecycle actions share one typed plan and reach
  the surfaces as a single action bundle. No behavior change.

## [0.9.16] - 2026-11-17

### Changed

- Removing a session whose worktree has uncommitted changes or unmerged
  commits no longer requires typing the branch name. The cleanup dialog names
  the affected files or the retained branch, and one confirm completes the
  removal. The branch is still kept, and the standard removal dialog now says
  that uncommitted changes block removal instead of promising protection.

## [0.9.15] - 2026-11-17

### Added

- Session rows now offer Details, Sleep/Wake, Restart, and Remove in their
  right-click/Menu-key menu, alongside Pin. Lifecycle actions apply to the
  row's session without opening it, so a stuck, sleeping, or finished session
  can be restarted, put to sleep, inspected, or cleaned up from the sidebar.
  The session header menu and the row menu share one availability plan, and a
  row now shows its in-flight state while an action runs.

## [0.9.14] - 2026-11-17

### Added

- Session and task rows now answer a right-click, or the Menu key, with their
  own actions. Session rows offer Pin/Unpin. Task rows offer Retry, Continue,
  Cancel, Archive, Restore, and Pin as the task's state allows, so retrying a
  failed task or cleaning up a finished one no longer requires opening it
  first. Review decisions stay in the task view, where the proposal and diff
  are visible.

### Changed

- Pin/unpin is now only a menu action. The hover pin buttons on session and
  task rows, the unpin buttons in the Pinned section, and the accent pin
  marker on pinned project rows are gone, so a row click can no longer toggle
  pinning by accident.

## [0.9.13] - 2026-11-17

### Changed

- The project context menu no longer repeats view navigation. Clicking a
  project row opens its sessions and clicking a task row opens the Tasks view,
  so the menu keeps only actions the row click cannot perform.

## [0.9.12] - 2026-11-16

### Changed

- The project context menu is action-first: New session and Queue task lead,
  Sessions and Tasks are a checked pair that shows the open view, project
  actions follow, and Retry preparation moves to the top when a project needs
  attention. Session and task creation disable with a reason when the Host or
  first-commit preparation blocks them.
- Right-clicking anywhere on a project row opens its menu, including the
  chevron, branch chip, and trailing actions. The row stays highlighted while
  the menu is open, the ⋯ trigger reports its expanded state, and each menu is
  labelled with its project's name.
- Copy path confirms with a short success notice and reports clipboard
  failures instead of failing silently.

### Added

- Removing a project now asks for confirmation, showing the affected session
  and worktree counts and noting that uncommitted worktree changes are saved
  to a recovery ref first. The repository folder itself is not deleted.

## [0.9.11] - 2026-11-16

### Changed

- Panel resize bounds now match Termio's. The inspector's minimum is 240px and
  its default is 320px; its maximum is measured against the session surface,
  keeping 360px for the terminal. The Files and Changes list columns use
  180–460px with a 240px default, leave 260px for the detail, and switch to
  two columns at 600px.
- The Changes list divider double-clicks back to the default width, like the
  Files divider.

### Fixed

- The inspector's available-width measurement attaches when the session
  surface mounts, instead of only on first render, so its drag maximum is no
  longer computed from the whole window.

## [0.9.10] - 2026-11-16

### Changed

- Panel resizing is smooth across all five seams: workspace sidebar,
  inspector, Files list, Changes list, and split dividers. Live geometry is
  written straight to the DOM and React/persistence commits once on release,
  instead of re-rendering each panel's subtree on every pointer frame.
- Inspector panes re-measure once when a drag ends, so Files and Changes get
  one layout update rather than one per frame; the one/two-column switch now
  happens on release.
- Terminals follow a drag with a throttled refit and send the PTY a single
  settled resize on release, instead of resizing the shell throughout the
  drag.

### Added

- `pnpm perf:resize` drives all five seams with trusted CDP input and records
  frame-interval and long-task metrics in `artifacts/resize-perf/report.json`.

## [0.9.9] - 2026-11-16

### Changed

- The workspace sidebar is drag-resizable (240–400px) and remembered across
  launches; double-click the seam to reset it. At the narrowest widths the
  header drops the refresh verb so the brand and traffic lights keep their room.

## [0.9.8] - 2026-11-16

### Changed

- Search is its own inspector pane (and a Search tab in the task workbench),
  so the Files tree is only a tree. A result opens in Files, and a completed
  replace refreshes the tree and clean editor tabs.
- Changes is review-first: a one-line dock carries the staged/uncommitted
  counts and the primary action, and the commit composer expands only when
  asked. Merge banners and the dock stay visible while a diff is open.
- The Files tree column is drag-resizable (220–420px), both details have a close
  button, and Escape backs out of a detail (restoring a maximized one first).
- Each session remembers its inspector pane and open diff.

## [0.9.7] - 2026-11-16

### Changed

- The right inspector is now a master–detail surface, matching Termio's right
  panel. Files and Changes each get the full panel for their list, and an open
  file or diff takes the whole panel instead of sharing it with a 312px tree.
  The list is one toggle away; both columns return once the inspector is wider
  than 760px.
- The inspector width is drag-resizable (360–1000px) and remembered across
  launches; double-click the seam to reset it. Its old eyebrow and repo/branch
  header row is merged with the pane switch, and the detail can maximize to the
  window with Escape to restore.
- The Files tree header is one compact row with icon actions; rename, delete and
  duplicate appear only while something is selected.
- Changes opens on the changed-file list instead of auto-opening the first
  diff, so a diff never covers the list unbidden.

## [0.9.6] - 2026-11-16

### Changed

- Terminal colors now follow the app appearance. Light mode uses a palette
  drawn for the light canvas instead of inverting the dark one: ANSI white and
  bright white map to ink so agent output stays readable, every ANSI color
  clears 4.5:1, and light themes carry a contrast floor for colors programs set
  at runtime. Open terminals recolor in place when the appearance changes;
  dark mode keeps the existing afterglow palette.

## [0.9.5] - 2026-11-16

### Added

- Split view is now a nested tree. Sessions can split left, right, above or
  below the focused pane, and panes can combine both axes into any
  arrangement.
- Every divider resizes its own branch. Closing a session collapses its pane
  into the surviving sibling, and a tree that falls back to one pane returns
  to the single-pane view.
- Panes can be rearranged by dragging the grip in a pane header. Dropping on
  an edge re-splits the target on that side; dropping on its centre swaps the
  two panes.
- Split shortcuts: macOS uses `⌘D`, `⇧⌘D`, `⌥⌘` + arrows and `⇧⌘↩`; Windows
  and Linux use `Ctrl+Shift+D`, `Ctrl+Shift+Arrow`, `Ctrl+Alt+Arrow` and
  `Ctrl+Shift+Enter`. `⇧⌘W` / `Ctrl+Shift+W` closes the focused tab and
  collapses its pane, and the focused pane can also be zoomed from the tab
  strip.
- Split shortcuts start a sibling session with the focused harness in the same
  worktree, then place it beside the focused pane. The tab menu still places
  existing sessions.
- The command palette now lists split left/right/up/down, pane zoom and
  close-split actions for the active direct session.
- Split trees and divider ratios persist per project and are pruned against the
  live sessions when the app restarts.
- Projects can keep multiple independent split groups. Selecting a session
  reveals the group it belongs to; an ungrouped session opens as a single pane
  while the other groups stay saved.

### Changed

- A tab already shown in the split can move left, right, up or down of the
  focused pane instead of only to a fixed side; **Swap panes** exchanges it
  with the focused pane.

## [0.9.4] - 2026-11-15

### Added

- Split view can open in either direction. A session tab's menu now offers
  **Split left** and **Split right**, **Move to left pane** and **Move to right
  pane** while a split is open, and **Swap panes**.
- Selecting a session in either pane makes it the active session, so the tab
  strip, inspector and status strip agree with the pane you are using.

### Changed

- Selecting the session already shown in the right pane no longer reorders the
  panes. Pane order changes only through the explicit split actions, and
  **Close split view** is available from the same tab menu.

## [0.9.3] - 2026-11-15

### Fixed

- Switching between split panes, closing a split, or opening it again no
  longer re-attaches the terminal. Pane moves now keep the same xterm
  instance, buffer, scrollback and live status instead of briefly showing
  "Connecting" and replaying the host snapshot.

## [0.9.2] - 2026-11-15

### Added

- Worktree rows in the left sidebar can be collapsed. Their right-click menu
  offers New session, Copy path, Collapse/Expand, and Recover worktree when
  the checkout directory is missing.

### Fixed

- Selecting the session shown in the right split pane no longer collapses the
  split. The selected session becomes the left pane and the previous left
  session takes its place on the right, preserving the divider and size.

## [0.9.1] - 2026-11-15

### Added

- Several sessions — terminals and coding agents — can now run in one
  worktree. Start another from the worktree's add button in the sidebar, or
  choose **Run in** when creating a session. The sessions share one checkout
  and branch while keeping their own terminal, state, sleep and wake lifecycle.

### Changed

- Removing one of several sessions from a shared worktree detaches it without
  removing the checkout or disturbing the other sessions. Removing the last
  session still runs the existing dirty/unmerged cleanup flow.
- Source Control and Files now share one file watch per checkout, and merge
  actions are serialized per checkout so two sessions cannot mutate the same
  working tree at once.
- Existing sessions keep their worktree path, branch, baseline and branch
  ownership; the schema upgrade moves them to the shared model in place.

## [0.9.0] - 2026-11-14

### Changed

- The workbench now uses one persistent sidebar for projects, direct sessions
  and the cross-project task queue. Pinned projects, sessions and tasks are
  shortcuts and no longer hide the project tree.
- Direct sessions are organized as tabs with browser-style context menus and
  drag reordering, a resizable split view, and a persistent Changes/Files
  inspector. Focus mode leaves only the terminal.
- Mira, Settings and Schedules open as auxiliary tabs; task work opens as its
  own main surface rather than a page or app tab.
- The session status strip keeps branch, ahead/behind and blame context beside
  the terminal, while host, task slots and live counts stay in the sidebar
  footer.

### Removed

- Removed the primary activity rail, global top bar, project wall and global
  status bar.

### Fixed

- The session inspector gets more room at common window sizes, and split-pane
  headers keep the session title readable.

## [0.8.2] - 2026-11-12

### Fixed

- The Windows installer now recognizes a partial install by its Chromium
  resource files (`chrome_100_percent.pak` and `chrome_200_percent.pak`), so a
  cancelled first install whose executable is already gone is still cleaned
  up. This is the residue an interrupted install leaves when it stops after
  unpacking the framework assets.

## [0.8.1] - 2026-11-12

### Fixed

- The Windows installer now removes files left in the default per-user install
  directory by an interrupted install or by a previous install at another
  location; the uninstaller cleans the same orphaned directory. Only a
  directory that still carries iCode's own files is touched.
- Claude activity hooks no longer wait indefinitely when the ingress accepts
  a connection and then stalls; the hook exits after at most one second.
- Zero-byte connections to the activity ingress and the supervisor control
  plane are ignored instead of logged as errors. Windows named pipes are
  world-open, so security software and stray probes can open one and close it
  without sending a request; the shipped clients never do.
- Documented the `ELECTRON_RUN_AS_NODE` startup trap and the WAL caveat when
  checking `user_version` with an external tool.

## [0.8.0] - 2026-11-11

### Added

- New sessions and tasks can start from a chosen local branch and use an
  optional branch name. Session creation resolves the exact branch tip, and a
  duplicate or invalid name is refused before a worktree exists.
- Sessions and tasks can now **Merge…** into a target branch chosen at finish
  time. The session branch is updated from the target first, conflicts are
  resolved in the existing merge editor, and the target is fast-forwarded with
  a compare-and-swap. Merge records are durable, survive a restart, and expose
  Continue/Abort; accepting a task still does not merge it by itself.
- Dependency chains now share one chain branch. Each task keeps its own
  short-lived worktree, but a dependent starts only after every blocker has
  been merged into the chain branch; fan-in works when the blockers share the
  chain, and legacy chains retain their pre-merge behavior. SQLite migration
  v16 adds the chain fields and `merge_records`.
- **Push…** sends the session branch to an explicitly chosen remote and branch,
  setting upstream without merging. Push never satisfies a task dependency;
  only a local merge into the chain branch does.
- **Repository settings** (project menu → **Repository settings…**) lists the
  remotes Git stores for a checkout, recognizes GitHub and GitLab URLs, redacts
  embedded credentials, and offers Fetch, Edit, and Remove. **Push to…** now
  offers **Add remote…** and **Manage remotes…** when a repository has no
  remote. Git remains the source of truth; no remote is stored in SQLite.
- **Add project** can **Clone from URL** into a local or WSL target with
  streamed progress and cancellation. An interrupted or failed clone removes
  only the destination it created, a distinct fetch/push URL is shown
  read-only, and an empty remote continues through the existing unborn-repository
  setup so the first commit is still an explicit step.
- Clone, fetch, push, and pull authentication failures name the environment to
  fix (the system Git credential helper/SSH agent, or the selected WSL distro),
  and credential-bearing URLs are redacted from every Git error detail.
- **Instant project removal.** Removing a project unregisters it immediately
  and runs the remaining cleanup as a durable background job. The job stops
  sessions, aborts active merges, saves uncommitted worktree changes to
  recovery refs, removes iCode-created worktrees, retains branches, and deletes
  the project's tasks, schedules, supervisor bindings, and assistant audit
  rows. A status-bar cleanup indicator shows progress, retries failures, and
  offers Discard snapshots; the primary checkout and remote repository are
  never touched.

### Changed

- Merge and Push now live in Source Control. A contextual
  **Merge into `<target>`** primary action and anchored **Merge into branch…**
  / **Push to…** pickers replace the session/task header buttons and their full-screen
  modals. Push to… also absorbs the separate Push and Publish menu entries and
  defaults to the configured upstream, or origin plus the local branch when
  unpublished. Merge still requires a clean worktree.

### Fixed

- Opening a project now follows its contents: when a project has both direct
  sessions and tasks it opens Sessions, a task-only project opens Tasks, and a
  project with neither opens Sessions instead of an empty Tasks view.
- Terminal host startup failures, such as an unusable host directory, are
  reported as an unreachable host rather than an internal session error, so
  project cleanup waits and retries instead of failing.
- Continuing or aborting a merge from the Source Control operation banner now
  uses the merge service, so the target fast-forwards, the merge record lands
  in the correct state, and dependent tasks unblock.
- Stale conflicted merge records left by the old generic continue/abort path
  are reconciled at boot and can be aborted without a restart.

## [0.7.0] - 2026-11-10

### Added

- GitHub Releases now include the Linux, Windows, and macOS installers built by
  CI from the released tag. Pushing a `v*` tag publishes the release, and the
  workflow can be dispatched with an existing tag to backfill one.
- Mira now keeps a native harness conversation instead of replaying a
  truncated transcript. Claude, Codex and OpenCode are resumed by the
  harness's own session id; a changed harness or target starts a bridged
  conversation with a visible boundary, **New conversation** starts a clean
  one, and a failed resume falls back to reconstructed replay once. SQLite
  migration v11 adds `assistant_conversations`; retired rows keep the reason
  Mira started over.
- Mira's thread is now split into selectable conversation segments. The header
  chooses the current or an earlier conversation, each segment pages 50
  messages at a time with **Load earlier messages**, and **New conversation**
  starts a new visible segment. Proactive notifications are hidden from the
  transcript and stay in the notifications drawer, fed by a dedicated recent
  notifications query. A resumed turn's `## Since your last turn` digest now
  includes action results, failures and notifications, so write outcomes are
  not lost. SQLite migration v12 adds segment ranges (`start_seq`/`end_seq`);
  pre-v12 conversation rows are shown as one legacy segment.
- Failed or cancelled tasks can now be **continued** in their existing
  session and worktree: the same harness conversation where the harness
  supports resume, and the same uncommitted changes. **Retry** still starts a
  fresh attempt in a new worktree. SQLite migration v13 records each attempt's
  mode (`fresh` or `resume`).
- Tasks can now depend on one or more other tasks. A dependent starts only
  after every blocker reaches `completed`, a blocker can hold its dependents
  until its result is accepted, and the task detail shows blockers and
  dependents with a read-only chain graph tab. Dependencies can be changed
  while the dependent is queued and follow the newest attempt on retry or
  continue. SQLite migration v14 adds `task_dependencies`, the
  `hold_dependents` gate and a per-project concurrency limit. An edge orders
  starts; it does not transfer uncommitted work between worktrees.
- Full app-chrome localization for English, Simplified Chinese, Japanese,
  Korean, Spanish, Brazilian Portuguese, German and French: renderer UI,
  native menus, dialogs, folder pickers, OS notifications and user-facing
  application errors. A Language card in Settings offers System or a pinned
  language and applies changes without restarting. English is authoritative
  and the fallback; the other catalogs are AI-assisted and marked for native
  review in `src/shared/i18n/README.md`. Terminal, harness, Git and model output
  and user content are never translated. Persisted task, schedule and assistant
  text keeps the language it was written in.

- Agent providers: configure an API provider per harness (Claude Code, Codex,
  OpenCode) in **Settings → Agent providers**. iCode injects the endpoint, key,
  and model into the launched session's environment instead of writing the
  tool's global config, so plugins, hooks, and user settings stay untouched.
  Includes curated presets, encrypted key storage via Electron `safeStorage`,
  a real **Test connection** request, and a Settings preview of the exact
  launch inputs. SQLite migration v14 adds `providers` and
  `harness_provider_selection`; terminal-host protocol v2 adds per-session
  environment so Codex and OpenCode receive credentials without exposing them
  in argv or on disk.

### Changed

- Task admission is now bounded per project: by default at most one task per
  project runs at a time, in addition to the global limit. Raising the global
  limit lets different projects run in parallel; raising **Tasks per project**
  in Settings also lets one project run several. The lower of the two limits
  applies.
- The installer, executable and desktop icons now use the transparent green
  brand mark from the README instead of the retired black tile.
- Codex runs for Mira no longer use `--ephemeral` when resume is available, so
  the harness persists a resumable thread. Mira conversations now live in each
  harness's default state directory (`~/.claude`, `~/.codex`, OpenCode's data
  directory).
- iCode Workbench is now licensed under the GNU Affero General Public License
  v3.0 only (AGPL-3.0-only). A modified version made available to users over a
  network must offer them the corresponding source under section 13.
- Starting a new session no longer blocks on the whole WSL pipeline. The New
  Session dialog closes immediately and shows a pending surface while the main
  process works; the create path now caches the guest home and Harness
  discovery, batches the workspace/repository read and the worktree
  create+verify into one guest script each, prewarms the WSL host/relay, and
  reuses the create-time checkout proof on the first attach. On a warm WSL
  repository this cuts session creation from roughly 34 `wsl.exe` spawns to
  about 5; the first attach still verifies that the checkout exists.

### Fixed

- File watchers canonicalize their roots before subscribing, so a Windows 8.3
  short path cannot trip a libuv assertion and crash the process. The watcher
  integration test now closes chokidar before deleting its temp tree.
- Host tests wait longer for slow CI runners instead of a fixed three-second
  frame budget, and the scrollback test waits for xterm to drain rather than
  sleeping for a fixed 400 ms.
- A WSL shell session no longer reports its worktree as inconsistent after
  reconciliation. The desktop host runs `wsl.exe` from a Windows pty directory
  because a ConPTY cannot start in a Linux path; that cwd was being compared
  with the guest worktree, which blocked the terminal. The cwd comparison is
  now local-only, and guest checkouts keep the distro-side Git inspection.
- **Detect again** in the New Session dialog now re-detects the selected
  repository's execution target, including a WSL distro, instead of this
  machine.
- The Sessions workspace keeps its viewport height when the pending-session
  surface is visible, so the Files tree virtualizes instead of mounting every
  row.

### Security

- Updated the transitive `dompurify` dependency used by Monaco to 3.4.17,
  fixing the advisory inherited through `monaco-editor@0.57.0`.

## [0.6.0] - 2026-11-08

### Added

- A global **Mira** assistant: one conversation across every project, opened
  from a person item in the app rail (`Projects · Schedules ┊ Mira ┊
  Settings`). She has an avatar, live status, unread badge and OS
  notifications.
- Mira uses the installed Claude Code, Codex or OpenCode harness in one-shot
  read-only mode. The harness returns a typed JSON envelope; the main process
  validates and executes every action, so the model has no project cwd, shell
  or control socket.
- Cross-project actions: inspect projects, tasks, sessions and diffs; create,
  cancel and retry tasks; message task sessions and project supervisors; record
  non-binding review recommendations; remember durable preferences.
- Low-risk auto-dispatch for Mira-created tasks, with per-project and global
  daily caps, protected keywords and paths, audit rows, and a visible off
  switch. Human approval still gates higher-risk work; review and merge remain
  human-only.
- Proactive notifications for approvals, failed or waiting tasks, review-ready
  work, completed Mira/supervisor tasks and failed first-commit setup, with
  deduplication, an hourly budget and quiet hours.
- Live Mira progress: the run stage, elapsed time, thinking-token count and a
  streaming reply draft are shown while the harness works. Claude uses
  `stream-json`; the final envelope is still validated before any action runs.
- Mira replies render as Markdown: headings, bold/italic, inline code, fenced
  code, lists, GFM tables, blockquotes, rules and http(s) links. The parser is
  dependency-free and renders React nodes, never HTML; it also parses
  incrementally while text streams.
- A Mira settings card for persona name, run target (local or a WSL distro),
  preferred harness, auto-dispatch, notifications and quiet mode; the project
  header now opens the global conversation with a project context instead of
  starting a separate supervisor session.
- Task history instead of a growing working list: the default Tasks view shows
  active/review-pending work, completed/cancelled work moves to History, and
  retry predecessors collapse into the latest attempt. Archive/Restore and
  “Archive all finished” keep the row, review, session and retry chain intact;
  reviewed completions and cancellations auto-archive after seven days.
- Mira can archive a finished task (reversible); deleting a task remains a
  human-only concept and is not exposed to her.
- SQLite migration v9: assistant threads, messages, runs, memory, settings and
  actions; task provenance columns (`created_by_actor`, `assistant_run_id`,
  `approval_policy`) and `tasks_session_idx`.
- SQLite migration v10: `tasks.archived_at` and its history index.

### Fixed

- Large Claude stream-json turns no longer lose their final `result` event to
  the old 1 MB stdout cap. The cap is now 16 MB, and the streaming parser keeps
  the result event as it arrives even if the accumulated stdout is truncated.
- A timed-out or stopped Mira turn now kills the whole harness process tree.
  Windows npm shims leave the agent as a grandchild; killing only `cmd.exe`
  kept its stdout pipes open and left “Mira is working…” well past the
  deadline. Harness failures also surface the CLI's own error text.
- Task retries now carry Mira provenance and the policy that approved the
  original attempt.
- Task-linked sessions no longer raise a second OS notification from the
  activity broadcaster; the assistant notifier owns that delivery.

## [0.5.0] - 2026-11-07

### Added

- A project-scoped **Supervisor** session: a normal agent session with a narrow
  local control CLI. It can inspect tasks, propose tasks (which wait for human
  approval), cancel or retry only the tasks it created, steer their sessions,
  and record non-binding review recommendations.
- Task proposals use a new approval gate: pending proposals are visible in the
  Projects/Tasks views and never reach the dispatcher until a person approves
  them. Rejection is recorded as `approval-rejected`.
- Supervisor review recommendations sit beside the existing human Accept/Reject
  decision and never set that decision themselves.

### Changed

- The Projects wall's Work column is now **In flight**: live direct sessions plus
  running and queued tasks, excluding waiting tasks and finished work.
- **Needs** now aggregates everything that requires a person — task Answer/Retry/
  Review, direct agents waiting for input, and setup failures — shown as a total
  counter with a tooltip breakdown. The "Needs you" section includes waiting
  sessions.
- **Updated** is now **Last active**, based on agent activity, task, and setup
  timestamps instead of summary refresh time.
- Wall sorting and filters follow the new needs and in-flight aggregates.
- The appearance preference now defaults to Light; System and Dark remain
  available.

### Fixed

- Supervisor bootstrap prompts now wait for the agent TUI, use bracketed paste
  with CR line breaks, and submit with a separate Enter; Claude activity is used
  to retry a lost submit.
- Clicking Supervisor now opens the newly created session instead of leaving the
  project on the Tasks view.
- Review recommendations refresh the task UI immediately.
- Selecting any part of a task row now switches the workbench; Approve, Reject,
  Cancel and Retry still own their own clicks.
- Windows named-pipe control requests now use newline framing, so the response
  is not lost when a client half-closes the connection.

## [0.3.0] - 2026-11-06

### Changed

- The project row's leading dot now reports agent activity only: Needs you,
  Working, Done, Done · failed, or Activity unknown. Setup state and task
  attention remain in the Work/Needs columns and row bars, and projects with no
  live sessions have no dot.

## [0.2.0] - 2026-11-06

### Added

- Manage repositories directly from the All projects wall: a primary **Add
  project** action and a per-row **Remove repository** action, still guarded by
  the removal confirmation and worktree checks.
- Project rows now open a shared actions menu from either the `⋯` button or a
  right-click, with Open project, Pin/Unpin, Copy path, Retry preparation (when
  setup failed), and Remove repository. `Shift+F10` opens it from the keyboard.
- Files: VS Code-style explorer with live editing and search.
- Files: trash, undo, hot exit, and a virtualized explorer.
- Source Control: focused session changes view and AI-generated commit messages.

### Changed

- Repository registration is part of the All projects wall rather than a separate
  Repositories surface.
- Project, Source Control, and Files menus now share one floating-surface
  treatment: translucent background with a solid fallback, 10 px radius, tonal
  hover, muted icons, and a 150 ms entrance animation.
- The wall's per-project actions menu is compact (192 px) and portal-based.

### Removed

- The dedicated Repositories destination, its router surface, and its command
  palette entry.

### Fixed

- Project action menus are no longer clipped or layered under the project table;
  they render above the app, clamp to the viewport, and flip when space is tight.

## [0.1.0] - 2026-11-06

Initial release: the next-gen agentic development environment (ADE).

### Added

**Terminal and sessions**

- Real PTY sessions in an xterm.js workspace with resize, scrollback,
  alternate-screen round-tripping, and per-client flow control.
- Detached terminal Host that owns PTY truth and survives app exit; relaunching
  reattaches to the same session incarnation.
- Idempotent create-or-attach, terminal snapshots, orphan reporting, and
  profile-scoped sockets with token authentication.
- Session lifecycle: create, attach, restart, sleep/wake, and remove, with
  persisted observations always reconciled against Host truth.
- Isolated session worktrees: one checkout and `icode/ses_<id>` branch per
  session, with guarded removal and discard rules plus explicit recovery for
  missing worktrees.

**Development surfaces**

- In-session Files browser with create, rename, delete, search, Monaco editing,
  and file history.
- Changes review for uncommitted work: Conflicts, Staged, Changes, and Untracked
  sections with area-scoped diffs, staging, unstaging, and separate discard.
- Full Source Control parity: commit and amend, branches, history, stashes,
  submodules, tags, worktrees, sync/pull/push/publish, and discard.
- Tasks with concurrency slots and a task workbench, plus recurring schedules
  across projects.
- Claude Code hook-derived agent activity (`working`/`waiting`/`idle`), turn
  ordering, unread state, OS notifications, and a cross-project attention view.
- Claude Code, Codex, OpenCode, and shell Harness support with tri-state
  availability detection and real `--version` probes.

**Platform and operations**

- Repository registration for existing Git checkouts and first-commit
  initialization of folders, with local and WSL execution targets.
- SQLite persistence with WAL, append-only migrations, foreign keys, and
  corruption refusal that preserves the original database file.
- Linux under WSL2/WSLg with a pinned Linux Host artifact tree, native Windows
  hosts with PowerShell/ConPTY and named pipes, and macOS x64/arm64.
- Command palette, quick open, global shortcuts, themes, status bar, settings,
  and the redesigned product shell.
- Packaged Linux (AppImage/deb/rpm), Windows x64 (NSIS), and macOS x64/arm64
  (dmg/zip) artifacts, with compatibility gates and packaged smokes. Packages are
  unsigned.

### Security

- Sandboxed renderer with context isolation and Node disabled, a typed preload
  exposing named operations only, and fixed IPC channels validated with Zod
  schemas.
- Host authentication with a 32-byte `0600` token, versioned hello, and
  constant-time comparison; the Host refuses filesystems that cannot enforce
  `0700/0600`.
