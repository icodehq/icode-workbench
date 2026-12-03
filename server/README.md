# iCode server

Go module for the iCode host architecture. The two server binaries are built
from this module:

- `icode-api` — the master/control plane: pairing, auth, relay, push, routing.
- `icodelet` — the host agent: owns the workspace runtime (Git, files, PTY,
  watch) on the user's machine.

All clients (Electron, web, mobile, `icodectl`) talk only to `icode-api`;
`icodelet` connects outbound. A single-node deployment runs both server
binaries on the same machine.

## Layout

- `internal/execx` — command execution: bounded output capture, timeouts,
  cancellation, streaming, and process-tree termination on Windows, macOS, and
  Linux.
- `internal/gitx` — the Git layer: `Repository` (shared git dir: refs, worktree
  registry, remotes) and `Worktree` (one checkout: status, changes, index,
  integration, history), built on `execx`.
- `internal/ptyx` — the PTY runtime: `Process` (spawn/read/write/resize/tree
  kill) and `Manager`/`Session` (scrollback, multi-client attach, input lease,
  exit retention) on Unix PTYs and Windows ConPTY.
- `internal/fsx` — the workspace filesystem block: `Engine`/`Workspace`
  (containment with `os.Root`, list/read/stat/write/create/rename/copy/remove,
  ETags, atomic writes) and `Subscription` (visible-root watch with coalescing,
  overflow rescan, native + polling backends, `.gitignore` filtering).
- `internal/harness` — the CLI-agent catalog and launch-time detection:
  `Definition`/`Capabilities` (four first-class agents), `Detector` (PATH
  resolution, bounded probes, tri-state classification), resume recipe
  expansion, and the launch `Argv` handed to ptyx.
- `internal/provider` — model access for those four agents: `Config`/`Secret`/
  `Metadata`, pure recipes for Claude Code, Codex, OpenCode, and Pi, Pi's stable
  generated home, and the user-triggered connectivity probe.
- `internal/activity` — advisory per-session agent state and attention:
  OSC 7501/title observation from ptyx, loopback hook/plugin ingress, the
  app-owned Claude settings overlay, and the app-owned OpenCode TUI status
  plugin.
- `internal/session` — the composition root for durable sessions: managed
  worktree creation through gitx, provider/activity/ptyx launch composition,
  SQLite persistence, restart reconciliation, lifecycle operations, terminal
  attach, and event fan-out.
- `internal/protocol` — the host control wire: JSON-RPC 2.0 envelopes, DTOs,
  bounded WebSocket client/server, streams, heartbeats, and reconnect
  primitives. It does not import runtime packages.
- `internal/api` — `icode-api`: enrollment, host registry and grants, encrypted
  provider storage, client HTTP/WebSocket routes, and host-scoped forwarding.
- `internal/host` — `icodelet`: identity/enrollment, session service assembly,
  RPC handlers, terminal bridge, session subscriptions, and the remote provider
  resolver.
- `internal/lockfile` — small cross-platform process lock used by both servers.
- `cmd/icode-api`, `cmd/icodelet` — the two server binaries.

## gitx

- Real `git` binary, argv-only, never a shell. Paths are literal pathspecs and
  credential-bearing URLs are redacted from errors and progress details.
- Minimum Git 2.25; `worktree repair` additionally requires 2.30 and is
  feature-gated.
- Observe commands run concurrently; local mutations are serialized per
  worktree; ref/registry mutations per repository with `update-ref` CAS;
  network operations are long-running and stream progress.
- Network operations reuse the host's configured Git credential helper / SSH
  agent. Credential and SSH key management is intentionally not part of gitx.
- Product policy (session baselines, merge records, managed worktree paths,
  worktree health state machines) belongs above gitx, in `icodelet` services.

## ptyx

- Callers are OS-agnostic: `Config.Argv[0]` may be a bare name or a path. ptyx
  resolves PATH/PATHEXT, wraps Windows `.cmd`/`.bat` through ComSpec, and
  defaults `TERM` on Unix. No shell is involved.
- Raw PTY bytes, not a terminal emulator. A bounded byte ring backs reattach;
  a snapshot that evicted data is marked truncated and starts at a UTF-8
  boundary. Rendered snapshots are a later layer.
- Sessions fan out to several attachments without blocking the PTY reader;
  slow clients receive lag notices. One client holds the input lease.
  Exited sessions remain attachable until removed.
- `github.com/aymanbagabas/go-pty` is the only third-party dependency and is
  imported only by `internal/ptyx/go_pty*.go`; replacing the PTY backend does
  not touch the session layer.

## fsx

- `icodelet` runs inside the target environment, so fsx is always the local
  filesystem; there is no local/guest backend split. Session-to-worktree and
  execution-target resolution stay in the service layer.
- Every operation resolves through `os.Root`: workspace-relative slash paths,
  no `..` or absolute escapes, and symlinks that leave the root are rejected.
  List skips symlinks; Read/Stat follow contained ones; writes to symlinks are
  refused.
- Reads expose an opaque ETag (content hash for files within the read budget,
  stat identity for large files/directories). Writes can require absence or a
  matching ETag and stage beside the target before renaming.
- One ignore matcher serves list filtering, `Ignored`, and watch pruning:
  `.git` is always hidden; user patterns and an opt-in nested `.gitignore`
  chain are supported; `node_modules` and friends are watch-skipped at any
  depth but remain listable.
- Watch is scoped to visible roots (checkout root, expanded directories,
  open-file parents), shared across subscriptions, and emits coalesced
  `ChangeBatch` wake-ups with `Rescan` on overflow. Auto uses inotify /
  ReadDirectoryChangesW where reliable and polls on macOS (kqueue), network
  mounts, and WSL cross-filesystem paths. Trash, search, batch naming rules,
  copy-path, and multi-client fan-out are service-layer concerns.

## harness

- Stateless by design: catalog and detection only. It does not own sessions,
  PTYs, provider env, prompt framing, hook installation, activity status, or
  detection caching.
- The first-class catalog is deliberately small: Claude Code, Codex, OpenCode,
  and Pi. Other agents are custom definitions until promoted; adding one later
  is a table entry. Capabilities: Claude has Hook/Program/Title, Codex has
  Program/Title, OpenCode has the managed plugin, and Pi has native OSC 7501
  program status (Pi 1.1.0+). Terminal/shell resolution belongs to the session
  layer, not harness.
- Detection resolves the canonical name then aliases through execx's
  PATH/PATHEXT rules, checks `Requires`, and probes with a 10-second streamed
  call that keeps the first 8 KiB of each output stream. A noisy probe is not
  killed and cannot hide an early installation signature.
- `available` carries an `Argv` (resolved executable plus catalog launch args)
  that the session service passes to `ptyx.Spec.Argv`; Windows `.cmd` shims are
  handled by ptyx. `unavailable` is evidence; `detection_failed` is retryable.
- `Environ()` returns the environment snapshot used for detection. Launch the
  command with the same base environment. Login-PATH capture for nvm/asdf is a
  future hostenv layer, not a harness feature.

## provider

- Model access only: no sessions, PTYs, prompt framing, hooks, or status. The
  four recipes translate one provider config into Claude's env + `--model`,
  Codex's `-c` overrides + key env, OpenCode's inline `OPENCODE_CONFIG_CONTENT`,
  or Pi's `models.json` + `--provider icode --model`.
- Credentials are settings-owned. `Config` carries an opaque `Secret`;
  `Metadata` is the API/UI shape and never contains a key. The host settings
  layer stores/decrypts ciphertext and constructs `Config` with `NewSecret`.
  Provider does not persist keys, add a keychain dependency, or log/format/
  marshal a key.
- `Build` is pure and returns an opaque `Plan`; `Materialize` is the only writer
  and returns the secret-bearing `LaunchSpec`. `LaunchSpec.Env` is sensitive:
  never log or expose it. Pi is the only recipe that writes a config file,
  because its CLI reads `models.json`; that file contains
  `"apiKey": "$ICODE_PROVIDER_API_KEY"`, never the key. The real key stays in
  `LaunchSpec.Env`. `MaterializeScoped` writes a per-incarnation home and
  returns an idempotent cleanup; `NoSeed` skips host config. `Sweep` removes
  marker-owned ephemeral homes and legacy key-bearing homes.
- Pi's stable home copies `settings.json`, links `extensions`, and merges
  `providers.icode` into an existing JSONC `models.json` without dropping other
  providers; it never copies `auth.json`. `Remove` deletes only a marker-owned
  home. On Windows the mode bits are advisory; user-profile ACLs govern access.
- The probe is user-triggered (Settings "Test"), never on launch: one minimal
  request, 10-second timeout, no redirect following, 2 KiB body cap, sanitized
  messages, and stable status codes for auth/model/proxy/network outcomes.

## activity

- Advisory only: `unknown`/`idle`/`working`/`waiting`, `completed`/`failed`,
  unread attention, and OpenCode child snapshots. Activity never owns a PTY,
  session, process, or permission decision; a host restart resets it to
  `unknown`. State is in-memory and is never persisted.
- Sources: Claude's app-owned `--settings` HTTP hooks (observation only;
  `PermissionRequest` returns 204 so Claude falls back to its terminal prompt),
  native OSC 7501 from Claude/Codex/Pi, terminal-title correction, and the
  app-owned OpenCode TUI plugin. Pi only needs `PI_PROGRAM_STATUS=1` (Pi
  1.1.0+); there is no Pi extension.
- `Spec` carries harness capabilities from the session service. `Prepare`
  returns launch args/env and an `Observer`; the session service passes the
  observer to `ptyx.Spec.Observer`. `Prepared.Env` is sensitive because it may
  carry the provider's `OPENCODE_CONFIG_CONTENT`; never log it.
- Ingress is one loopback-only HTTP server (`127.0.0.1:0`) with a per-session
  token. Claude hooks and the OpenCode TUI plugin post bounded events; raw payloads,
  tool inputs, transcript paths, and provider secrets are never logged. The
  service must run in the same environment as the PTY; a split host needs an
  authenticated relay rather than exposing this listener.
- Claude/OpenCode assets live under the host-supplied activity root. No user
  settings, repository files, `~/.config/opencode`, or `tui.json` under the
  user's config directory are modified. OpenCode loads the app-owned TUI plugin
  through `OPENCODE_TUI_CONFIG`; the provider's `OPENCODE_CONFIG_CONTENT` is
  passed through unchanged. The TUI plugin requires the full TUI (`--mini`
  skips TUI plugins); OpenCode server plugins are not used because their loader
  can stall `opencode run`.
- `ptyx` observers see raw bytes before scrollback/fan-out and may return small
  control replies (the OSC 7501 probe). Output is not stripped; clients already
  tolerate OSC 7501. Replies bypass the human input lease but serialize on the
  PTY write lock.
- Version gates: Claude HTTP hooks 2.1.63+, Claude OSC 2.1.295+, Codex OSC
  0.163+ (Codex completes a turn on working→idle), Pi 1.1+. Pi manual `/compact`
  reports working→done; activity recognizes its fixed compaction status and
  settles to idle without a completed turn or unread attention. A failed
  compaction still reports failed.

## session

- A session is durable identity; an incarnation is one PTY launch. Persisted
  `starting`/`live` is never authoritative after a host restart: active rows
  become `unavailable`, no orphan process is adopted, and the managed worktree
  survives for explicit Resume/Restart/Remove.
- Create preflights the repository, harness, provider, base commit, branch, and
  managed path; inserts a `starting` intent row; creates the worktree through
  gitx; materializes provider files; prepares activity; spawns ptyx; then CASes
  the row to `live`. No DB transaction spans Git, PTY, provider, or activity.
- SQLite (`modernc.org/sqlite`, CGO-free) stores only session identity,
  worktree metadata, observation, and the resume token. Provider configs,
  launch env, and keys are never persisted.
- Provider files are materialized per incarnation and cleaned up on exit,
  failure, relaunch, and Remove. `AgentSessionRoot` holds stable per-session
  harness conversation directories; Pi receives `--session-id` on Create,
  `--session` on Resume, and `PI_CODING_AGENT_SESSION_DIR`; Restart allocates a
  new token. Remove deletes the session directory.
- Stop uses `ptyx.Session.Terminate`, retaining the exited scrollback; natural
  exit 0/requested stop is `exited`, while nonzero/read-error/kill-timeout is
  `failed`. Resume requires a stored token and token-based resume args (Claude
  and Pi in practice); Restart deliberately starts a fresh conversation.
- Remove is destructive by design: it refuses live sessions, force-removes the
  managed worktree even when dirty or unmerged, reports advisory discarded
  counts, and optionally force-deletes the session branch. It still refuses
  path/branch ownership mismatches, unregistered checkouts, and locked
  worktrees.
- Terminal attachment hides ptyx types, carries the incarnation, and rejects
  stale writes/resizes. Activity transitions are de-multiplexed off the
  activity callback and fanned out through bounded subscriptions with lag
  events.

## protocol

- One outbound WSS per host, JSON-RPC 2.0 envelopes with direction-prefixed IDs,
  bounded frames (8 MiB), bounded control params (1 MiB), and base64 terminal
  data. Both sides can issue requests; read loops dispatch responses and
  requests concurrently so nested `provider.resolve` cannot deadlock.
- Streams carry terminal snapshots/data and session events through
  `stream.event` notifications. Slow consumers receive a lag notice; terminal
  snapshots are chunked to stay inside the frame budget.
- A single writer goroutine per connection drains a bounded queue. Control
  responses are never dropped; terminal data may be lagged. Handler execution
  uses a bounded worker pool and returns `host_busy`/`api_busy` instead of
  blocking the read loop.
- `closed` errors are stable (`host_offline`, `api_offline`); pending calls fail
  when a connection ends. `OnReady` publishes the connection before its read
  loop starts.

## api

- `icode-api` owns host enrollment and the host registry, provider configuration
  and encrypted keys, ws tickets, and host-scoped forwarding. It never stores
  session records or session IDs.
- Enrollment tokens are one-time, expire (default 10 minutes), and are stored
  only as hashes. Host tokens are hashed too; a new connection for the same host
  supersedes the old one. Revocation closes the live connection.
- Provider configuration is AES-256-GCM encrypted as one JSON blob (base URL,
  model, auth style, key). Only ID, harness, name, and timestamps are plaintext.
  A `key_check` in `meta` detects a missing or wrong master key at startup.
  Metadata APIs never return keys or ciphertext.
- Session routes live under `/v1/hosts/{hostId}/...`; there is no scheduler,
  default host, or cross-host session listing. Host offline returns 503
  `host_offline` and never stale session data.
- Provider resolution is host-initiated and granted per in-flight
  create/probe/resume (5-minute, connection-scoped, rate-limited). Resume and
  Restart do one transient `session.get` to learn the provider ID; nothing is
  stored centrally.
- WebSocket clients use one-use 30-second tickets (`POST /v1/ws-tickets`) so
  browsers can connect without setting an Authorization header. HTTP uses the
  admin bearer token. v1 is single-writer: a process lock prevents two API
  instances against one data directory.

## host

- `icodelet` owns `host.json` (0600), the session SQLite database, worktrees,
  PTYs, activity ingress, and provider materialization. It connects outbound to
  the API and never exposes a public inbound port.
- `host.json` and the data directory are validated for symlinks and loose Unix
  permissions. A process lock prevents two agents from sharing a data directory.
- Provider configuration is resolved over the control connection for each
  Create/Resume/Probe; it is never cached or written to host storage.
- Terminal attach is a viewer: multiple clients can watch, but input uses one
  explicit lease (`acquire`/`takeover`/`release`). Disconnecting the control
  connection closes terminal bridges and subscriptions while leaving PTYs
  running.
- Stable harness conversation directories live under `agent-sessions/` and are
  removed only by session Remove. Pi uses `--session-id`/`--session` and
  `PI_CODING_AGENT_SESSION_DIR`.

## Running the servers

```sh
# API (TLS in production; loopback plaintext only with --insecure-dev)
go run ./cmd/icode-api run --data-dir /var/lib/icode-api \
  --listen :8787 --tls-cert api.pem --tls-key api-key.pem \
  --master-key-file /etc/icode/master.key

# Host
go run ./cmd/icodelet enroll --api https://api.example.com \
  --token ent_... --name workstation
go run ./cmd/icodelet run
```

`icode-api run` prints the admin token path, never the token. `icodelet enroll`
prints the host ID and data directory, never the host token. Self-hosted CAs use
`--api-ca`; local plaintext development requires `--insecure-dev` on both sides
and a loopback address.

## Requirements

Go 1.26 or newer. The module is CGO-free so every target cross-compiles.
`execx`, `gitx`, `harness`, `provider`, `activity`, and `protocol` are
stdlib-only (`harness` depends on `execx`; provider and activity have no
internal dependencies; protocol has no runtime dependencies). `ptyx` uses
go-pty behind its adapter files, `fsx` uses fsnotify behind `watch_native.go`
(polling is built in), `session` uses modernc's CGO-free SQLite driver, `api`
uses modernc SQLite plus `github.com/coder/websocket`, and `host` uses the
same websocket package plus `session`.

## Commands

Run from this directory (or use `make -C server ...`):

```sh
make build       # go build ./cmd/...
make test        # go test ./...
make test-race   # go test -race ./... (Linux/macOS)
make vet         # go vet ./...
make fmt-check   # fail if gofmt would rewrite a file
make check       # fmt-check + vet + test
```

## execx contract

`execx.Runner` runs one command and returns a `Result`:

- A non-zero exit status is a `Result`, not an error.
- Output over budget is `Truncated`, not an error; exceeding the stdout budget
  terminates the process tree.
- Invalid requests, start failures, timeouts, and cancellations are typed
  errors (`errors.Is` works against `ErrInvalidRequest`, `ErrStart`,
  `ErrTimeout`, `ErrCanceled`, `ErrInternal`).

Login environments (macOS Finder PATH, WSL, etc.) are computed by the caller
and passed in `Options.BaseEnv`; `execx` only merges `Request.Env` on top.
