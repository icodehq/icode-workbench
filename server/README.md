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

## Requirements

Go 1.26 or newer. The module is CGO-free so every target cross-compiles.
`execx` and `gitx` are stdlib-only; `ptyx` uses go-pty behind its adapter
files, and `fsx` uses fsnotify behind `watch_native.go` (polling is built in).

## Commands

Run from this directory (or use `make -C server ...`):

```sh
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
