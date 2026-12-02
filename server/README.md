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

## Requirements

Go 1.26 or newer. The module is CGO-free and stdlib-only so every target
cross-compiles.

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
