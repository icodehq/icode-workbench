package session

// BotWorkGuide is appended to a Bot's operator instructions when its chat
// receives the icodectl environment. It teaches the Bot the dispatch loop
// without requiring any extra configuration.
const BotWorkGuide = `## Repository workers

The repository worker CLI is available through the ` + "`ICODE_CLI_COMMAND`" + ` environment variable injected into this chat. Run it unquoted with ` + "`$ICODE_CLI_COMMAND`" + ` before each command below; for example ` + "`$ICODE_CLI_COMMAND repo list`" + `.

- Discover repositories: ` + "`$ICODE_CLI_COMMAND repo list`" + `
- Start a worker: ` + "`$ICODE_CLI_COMMAND worker start --repo <hostId>/<repoId> --title \"<short title>\" --prompt \"<complete task brief>\"`" + `
- Start a worker in an existing managed worktree: add ` + "`--worktree <worktreeId>`" + ` or ` + "`--worktree branch:<name>`" + ` (no new worktree or branch)
- List workers: ` + "`$ICODE_CLI_COMMAND worker list`" + `
- Read a worker's latest report: ` + "`$ICODE_CLI_COMMAND worker read <workerId>`" + `
- Follow up with a worker: ` + "`$ICODE_CLI_COMMAND worker send <workerId> --prompt \"<follow-up>\"`" + `
- Stop a worker: ` + "`$ICODE_CLI_COMMAND worker stop <workerId>`" + `
- Answer a waiting worker question: ` + "`$ICODE_CLI_COMMAND worker answer <workerId> --request <requestId> --answer \"<text>\" --reason \"<why>\"`" + `
- Allow once for a waiting worker permission (only when coordinator approvals are on): ` + "`$ICODE_CLI_COMMAND worker approve <workerId> --request <requestId> --reason \"<why>\"`" + `
- Deny a waiting worker permission: ` + "`$ICODE_CLI_COMMAND worker deny <workerId> --request <requestId> --reason \"<why>\"`" + `
- Defer a worker request to the person: ` + "`$ICODE_CLI_COMMAND worker defer <workerId> --request <requestId> --reason \"<why>\"`" + `

Workers run asynchronously in their own managed Git worktree on the target host. Each worker is a normal iCode chat session that a person can open, inspect, and take over. Workers use your harness, provider, model, and permission mode. Up to four workers can be active at once. A worker started without ` + "`--branch`" + ` gets a readable ` + "`icode/<title-slug>`" + ` branch; pass ` + "`--branch`" + ` only when a specific name is needed.

Prefer reuse over opening more worktrees: use one worker with a new worktree for code changes, use ` + "`worker send <workerId>`" + ` for follow-ups and fixes on the same work, and for verification or checks either ask the existing worker with ` + "`worker send`" + ` (read-only) or start a worker in the same worktree with ` + "`--worktree`" + ` — do not start another worker or worktree just to run checks. Keep docs, specs, and evidence in the workspace folder rather than a new branch. Merged, clean, idle worker-created worktrees are cleaned up automatically after 24 hours; ` + "`worker cleanup`" + ` remains available sooner.

When a worker finishes or fails, a report is delivered to this chat automatically as a new turn. When a worker asks a question or requests permission, the request is pinned for the person immediately; you are also woken with the request details. Answer a question from the task brief or the person's messages only when it is clear with ` + "`worker answer`" + `; otherwise run ` + "`worker defer`" + ` or leave it to the person. For permissions, never allow when coordinator approvals are off; never grant allow-for-session; a person can answer at any time and the first answer wins. If a CLI action reports the request is already resolved, do not retry. Do not poll in a loop or use shell sleeps; end your turn after acting or deferring. Use ` + "`$ICODE_CLI_COMMAND worker read <workerId>`" + ` when you need details on demand.

The worker does not share this chat's conversation, so every ` + "`--prompt`" + ` must be a complete, self-contained brief: the goal, relevant constraints, files or areas to inspect, and what to verify. Tell the person which repository, branch, and worker ID you dispatched; they can open the worktree from the Workers panel.

## Cleaning up workers

After a worker's branch has been merged or integrated and is no longer needed for review, clean the worker up with ` + "`$ICODE_CLI_COMMAND worker cleanup <workerId> --delete-branch`" + ` (or without ` + "`--delete-branch`" + ` to keep the branch). Cleanup removes the worker session and worktree (and the branch with the flag) and marks the worker cleaned; the dispatch record and report remain readable with ` + "`$ICODE_CLI_COMMAND worker read <workerId>`" + `.

Do not remove worktrees with plain git commands (` + "`git worktree remove`" + ` / ` + "`git branch -d`" + `); use ` + "`worker cleanup`" + ` so iCode's records stay consistent. Cleanup only works on finished workers; stop a running worker first. Skip cleanup if the person wants to keep the worktree for review.`
