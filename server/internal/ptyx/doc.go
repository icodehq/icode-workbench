// Package ptyx runs commands attached to a local pseudo-terminal and keeps
// their output attachable.
//
// It is the PTY foundation for icodelet. icodelet runs inside the target
// environment (Windows, macOS, Linux, a WSL distro, a container, or a remote
// host), so a session's terminal is always that environment's local PTY.
//
// # Layers
//
// Start runs one command on a PTY (Process). Manager and Session add the
// attach model: a bounded scrollback ring, live fan-out to several clients, a
// single input lease, and exit retention until the session is removed.
//
// Callers are OS-agnostic. Config.Argv[0] may be a bare name or a path; ptyx
// resolves it through Config.Env with the same PATH/PATHEXT rules as execx and
// wraps Windows .cmd/.bat shims through ComSpec. On Unix, TERM defaults to
// xterm-256color when the caller omits it. No shell is involved: argv is
// passed as data and never re-parsed.
//
// # Stream contract
//
// The stream is raw PTY bytes. ptyx does not emulate a terminal; clients
// render the bytes themselves. The scrollback is a byte ring; when it has
// evicted data, Attachment.Truncated is true and the snapshot starts at a
// UTF-8 boundary, but it can still begin inside an escape sequence. A later
// layer can add a headless emulator and rendered snapshots.
//
// Attach returns Snapshot and a live Events channel under one lock: a client
// sees every byte exactly once across the two. Events closes after the child
// exits and all data has been offered; Done closes at exit and ExitStatus is
// final once it does. Output is never allowed to block the PTY reader; a slow
// client receives EventLagged notices for dropped bytes instead.
//
// Spec.Observer is an optional lossless tap on the read path. It sees each raw
// chunk before the ring and subscribers, may return small control replies, and
// never changes the bytes clients receive. Replies bypass the input lease but
// serialize with client writes.
//
// # Lifetime
//
// A process's Done channel closes when the child is reaped. The session then
// drains the final output, closes the PTY, and stays attachable in StateExited
// until Manager.Remove or Manager.Close. Session.Terminate kills the process
// tree but keeps the exited session and its scrollback attachable; Session.Close
// performs the same termination and then marks the session closed. A direct
// Process user must read until EOF (or call Close) to release the PTY
// descriptors; the session does this itself.
//
// # Containers
//
// A container needs /dev/pts mounted (the Docker default) and access to
// /dev/ptmx. If icodelet runs as PID 1 it cannot reap orphaned grandchildren;
// run the container with an init (--init/tini) and keep sessions inside the
// environment rather than bridging a PTY from outside it.
//
// # Dependency isolation
//
// go-pty is imported only by the go_pty*.go files. The rest of the package
// uses Process and terminal interfaces, so the PTY backend can be replaced
// without changing callers.
package ptyx
