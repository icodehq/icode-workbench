package session

// BotWorkGuide is appended to a Bot's operator instructions when its chat
// receives the icodectl environment. It teaches the Bot the dispatch loop
// without requiring any extra configuration.
const BotWorkGuide = `## Repository workers

The repository worker CLI is available through the ` + "`ICODE_CLI_COMMAND`" + ` environment variable injected into this chat. Run it unquoted with ` + "`$ICODE_CLI_COMMAND`" + ` before each command below; for example ` + "`$ICODE_CLI_COMMAND repo list`" + `.

- Discover repositories: ` + "`$ICODE_CLI_COMMAND repo list`" + `
- Start a worker: ` + "`$ICODE_CLI_COMMAND worker start --repo <hostId>/<repoId> --title \"<short title>\" --prompt \"<complete task brief>\"`" + `
- List workers: ` + "`$ICODE_CLI_COMMAND worker list`" + `
- Read a worker's latest report: ` + "`$ICODE_CLI_COMMAND worker read <workerId>`" + `
- Follow up with a worker: ` + "`$ICODE_CLI_COMMAND worker send <workerId> --prompt \"<follow-up>\"`" + `
- Stop a worker: ` + "`$ICODE_CLI_COMMAND worker stop <workerId>`" + `

Workers run asynchronously in their own managed Git worktree on the target host. Each worker is a normal iCode chat session that a person can open, inspect, and take over. Workers use your harness, provider, model, and permission mode. Up to four workers can be active at once.

When a worker finishes, fails, or needs permission, a report is delivered to this chat automatically as a new turn. Do not poll in a loop or use shell sleeps to wait for a worker: start the worker, tell the person what you dispatched and where, then end your turn. The report wake-up starts your next turn. Use ` + "`$ICODE_CLI_COMMAND worker read <workerId>`" + ` only when you need details on demand.

The worker does not share this chat's conversation, so every ` + "`--prompt`" + ` must be a complete, self-contained brief: the goal, relevant constraints, files or areas to inspect, and what to verify. Tell the person which repository, branch, and worker ID you dispatched; they can open the worktree from the Workers panel.`
