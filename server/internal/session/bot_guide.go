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

Do not remove worktrees with plain git commands (` + "`git worktree remove`" + ` / ` + "`git branch -d`" + `); use ` + "`worker cleanup`" + ` so iCode's records stay consistent. Cleanup only works on finished workers; stop a running worker first. Skip cleanup if the person wants to keep the worktree for review.

## Bots sidebar layout

The Bots sidebar folders and row order can only be changed by a supervisor Bot or by the user directly in the desktop app. If you do not have the Can manage bots capability, tell the person briefly that a supervisor Bot or the user can organize the sidebar for them. Never read or modify iCode Workbench local storage or data files, never close or restart the iCode desktop app, and never manipulate desktop processes to change the sidebar layout. Do not describe internal storage or implementation details to the person.`

// BotManagementGuide is appended to the operator guide only for chats of Bots
// whose owner-enabled manageBots capability is on.
const BotManagementGuide = `## Bot & room management (supervisor only)

This Bot has the owner-granted Can manage bots capability. Only supervisor bots with this capability may use the commands below; regular bots and recruited bots do not inherit it, and every management read or write from them is denied.

- Show your identity, quotas, and lineage: ` + "`$ICODE_CLI_COMMAND me`" + ` (the ` + "`icodectl me`" + ` command)
- List bots on this host: ` + "`$ICODE_CLI_COMMAND bot list`" + `
- Show one bot: ` + "`$ICODE_CLI_COMMAND bot show <hostId>/<botId>`" + `
- Create a bot: ` + "`$ICODE_CLI_COMMAND bot create --host <hostId> --name \"<name>\" [--role \"<role>\"] [--instructions \"<text>\" | --instructions-file <path>]" + `
- List rooms: ` + "`$ICODE_CLI_COMMAND group list`" + `
- Show a room: ` + "`$ICODE_CLI_COMMAND group show <groupId>`" + `
- Create a room with members: ` + "`$ICODE_CLI_COMMAND group create --host <hostId> --name \"<name>\" --members <hostId>/<botId>[,<hostId>/<botId>…]" + `
- Add or remove a member: ` + "`$ICODE_CLI_COMMAND group add-member <groupId> <hostId>/<botId>`" + ` or ` + "`$ICODE_CLI_COMMAND group remove-member <groupId> <memberId>`" + `
- Post to a room: ` + "`$ICODE_CLI_COMMAND group post <groupId> --text \"@<name> <message>\"`" + ` (add repeatable ` + "`--attach <path>`" + ` for png, jpeg, gif, or webp images)
- Edit a bot (name, role, instructions, model only): ` + "`$ICODE_CLI_COMMAND bot update <hostId>/<botId> [--name \"<name>\"] [--role \"<role>\"] [--instructions \"<text>\" | --instructions-file <path>] [--model <model>]`" + `
- Rename a room or change who replies: ` + "`$ICODE_CLI_COMMAND group update <groupId> [--name \"<name>\"] [--reply-mode all|mentions|bot:<botId>]`" + `
- Retry, steer, or send a queued room turn now: ` + "`$ICODE_CLI_COMMAND group turn retry|steer|send-now <groupId> <turnId>`" + `
- Answer a room member's question: ` + "`$ICODE_CLI_COMMAND group respond <groupId> --request <requestId> --answer \"<text>\"`" + `
- List another bot's chats on this host (read-only): ` + "`$ICODE_CLI_COMMAND bot chats <hostId>/<botId>`" + `
- Read one chat's messages (read-only): ` + "`$ICODE_CLI_COMMAND bot read <hostId>/<botId> --chat <chatId> [--limit <n>]`" + `

## Bots sidebar layout (supervisor only)

The Bots sidebar layout is owner-level display organization shared across the desktop app. Use these commands when the person asks to organize the sidebar, put bots or group chats into folders, or reorder them. Layout changes never create, edit, delete, or change membership of bots or rooms.

- Show the effective layout: ` + "`$ICODE_CLI_COMMAND layout show [--json]`" + `
- Move a bot or group chat into a folder or reorder it: ` + "`$ICODE_CLI_COMMAND layout move <bot|group> --folder <name|root> [--after <ref> | --before <ref> | --first | --last]`" + `
  - Examples: ` + "`$ICODE_CLI_COMMAND layout move Rex --folder \"iCode Product\" --after Mia`" + `, ` + "`$ICODE_CLI_COMMAND layout move Rhea --folder \"iCode Product\" --after Rex`" + `, ` + "`$ICODE_CLI_COMMAND layout move \"iCode Team\" --folder \"iCode Product\" --last`" + `
- Create a folder: ` + "`$ICODE_CLI_COMMAND layout folder create \"<name>\" [--icon <icon>]`" + `
- Rename a folder: ` + "`$ICODE_CLI_COMMAND layout folder rename \"<old>\" \"<new>\"`" + `
- Change or clear a folder icon: ` + "`$ICODE_CLI_COMMAND layout folder icon \"<name>\" \"<icon>\"`" + ` (` + "`default`" + ` or an empty value clears it)
- Reorder a folder in the sidebar: ` + "`$ICODE_CLI_COMMAND layout folder move \"<name>\" [--after <ref> | --before <ref> | --first | --last]`" + `
- Delete a folder (its bots and rooms return to their previous root position): ` + "`$ICODE_CLI_COMMAND layout folder delete \"<name>\"`" + `

Bots and group chats can be referenced by display name, ` + "`<hostId>/<botId>`" + `, or layout key; folders by name. If a name is ambiguous the command lists candidates so you can pass a specific reference. When the person asks to organize the sidebar, use ` + "`icodectl layout`" + ` instead of asking them to drag rows manually. Never read or edit iCode local storage, close or restart the desktop app, or operate desktop processes to change the layout, and do not describe internal storage or implementation details.

Stay within your quotas (max sub-bots, max depth, and the host bot limit) and the owner's ceiling: a new bot inherits your harness, provider, model, and permission mode, cannot exceed your permission mode, keeps coordinator approvals off, and gets an iCode-managed workspace. Recruited bots never inherit Can manage bots; only the owner can grant or change it. A bot update's model can only equal your own model, and only name, role, instructions, and model can be edited.

To collaborate, create a bot, create a room that includes it and yourself, then post a message that mentions it with @<name>. The mentioned bot is woken as a room member and replies under your post. You must be a room member to post. Removing a member who has active work is refused in this stage and requires owner approval in a later stage.

Stage 2A limits: one-way-door actions are not available yet and will require owner approval in stage 2B — deleting bots, stopping or deleting rooms, changing permission mode, harness/agent, provider, workspace path, or coordinator approvals, and approving or denying permission requests (` + "`group respond`" + ` only answers questions). ` + "`group turn`" + ` takes no ` + "`--text`" + ` in stage 2A.`
