// Package fsx is the workspace filesystem block: file primitives plus the
// change subscription that keeps clients in sync with external writers.
//
// # Local only
//
// icodelet runs inside the target environment (Windows, macOS, Linux, a WSL
// distro, a container, or a remote host), so fsx always uses that host's local
// filesystem. There is no local/guest backend split; session-to-worktree and
// execution-target policy belong to the service layer.
//
// # Containment
//
// Every operation goes through os.Root, which resolves names relative to the
// workspace and rejects .., absolute paths, and symlinks that escape it. API
// paths are workspace-relative, slash-separated; "" means the root only where
// documented. List skips symlinks and irregular entries; Read/Stat follow
// contained symlinks. Writes to a symlink are refused.
//
// # Versions
//
// Read and Stat return an opaque ETag: sha256 of the content for files within
// the read budget, and a stat identity for large files and directories. Write
// can require the path to be absent or to still match an ETag; a mismatch is a
// *ConflictError. Writes stage beside the target and rename, so a failed write
// cannot truncate the original.
//
// # Ignore
//
// One matcher serves List filtering, Ignored, and watch pruning. `.git` is
// always hidden. User patterns and an opt-in .gitignore chain (with Git's
// parent-directory rule) hide paths; DefaultWatchSkipDirs (node_modules and
// friends) are skipped by the watcher at any depth but remain listable.
//
// # Watch
//
// A Subscription is one caller's visible-root set. fsx never watches a whole
// repository: callers pass the root plus expanded folders plus parents of open
// files. Physical watches are refcounted across subscriptions. Events are
// advisory wake-ups, coalesced into ChangeBatch; Rescan means reconcile
// broadly. There is no terminal emulator and no event journal.
//
// Auto mode uses inotify/ReadDirectoryChangesW where that is reliable, and
// polling on macOS (fsnotify is kqueue-based), network mounts, and WSL
// cross-filesystem paths. Native failure in Auto migrates the subscription to
// polling; an explicit native requirement surfaces the failure.
package fsx
