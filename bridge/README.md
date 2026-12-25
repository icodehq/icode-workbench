# icode-bridge

`icode-bridge` is the optional Node sidecar for structured agent sessions. It
translates provider SDK/CLI protocols into one JSON-RPC protocol understood by a
future `icodelet` integration.

This package is bridge-only. It does not contain Go host integration, chat UI,
session persistence, or packaging.

## Protocol

JSON-RPC 2.0 over newline-delimited JSON on stdio.

- stdout: protocol frames only
- stderr: logs
- `initialize` must be the first request
- per-session `seq` numbers start at 1
- 8 MiB frame cap on host input
- IDs are strings or numbers; bridge-originated requests use `bridge:N`
- NDJSON is split only on LF; U+2028/U+2029 inside JSON strings are preserved

See `protocol/v1/bridge.schema.json`. Generated TypeScript types live in
`src/protocol/generated.ts`; run `pnpm protocol:generate` after editing the
schema, and use `pnpm protocol:check` in CI.

Core methods:

- `initialize`
- `session.create`
- `session.resume`
- `session.prompt`
- `session.setPermissionMode`
- `turn.cancel`
- `session.close`
- `models.list`
- `ping`

Capability-gated: `turn.steer`, `session.compact`.

Bridge → host requests: `permission.request`, `question.request`,
`auth.required`. Events are notifications with method `event`.

## Adapters

| Harness | Transport | Current capabilities |
|---|---|---|
| Claude | `@anthropic-ai/claude-agent-sdk` | prompt, cancel, permissions, resume, usage |
| Codex | `codex app-server` | prompt, cancel, permissions, questions, images, resume, usage |
| OpenCode | `opencode serve` + `@opencode-ai/sdk` | prompt, cancel, permissions, resume, compaction |
| Pi | `pi --mode rpc` | prompt, cancel, permissions, questions, resume, usage |
| Antigravity | `agy acp` (ACP stdio) | prompt, cancel, permissions, questions, models, resume, usage, instructions |

Capabilities are declared at handshake time. Unsupported actions are absent
rather than failing at call time. Adapter limitations are intentional until
follow-up work adds the missing bridge methods.

## Permission modes

`initialize` advertises each adapter's selectable modes and who applies a
change. This mirrors Orca's chat permission model:

| Mode | Adapter support | Meaning |
|---|---|---|
| `ask` | Claude, Codex, OpenCode, Antigravity | Ask the host before permission-requiring actions |
| `accept-edits` | Claude | Auto-accept edits; ask for the rest |
| `auto` | Claude, Codex | Runtime reviewer approves routine requests |
| `full-access` | Claude, Codex, OpenCode, Pi (locked), Antigravity | No prompts |

Claude maps these to Agent SDK permission modes and can switch live with
`Query.setPermissionMode`. Codex uses app-server approval policies and
`auto_review`; a change applies to the next turn. OpenCode's mode is enforced
by the host (full access answers its permission requests). Pi advertises no
selectable modes and runs provider-managed.

The bridge accepts `permissionMode` on `session.create`/`session.resume` and
`session.setPermissionMode` for adapter-controlled modes.

## Development

```sh
cd bridge
pnpm install --ignore-workspace --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

`pnpm build` writes a bundled `dist/icode-bridge.mjs` including the provider
SDK dependencies. It still spawns provider CLIs from the host's PATH/launch
spec; those CLIs are not embedded.

## Testing without iCode

`test/host-driver.ts` is a minimal host that speaks the bridge protocol. The
contract tests cover initialization, prompt streaming, permission denial,
questions, cancellation, close, and error responses.

Adapter contract tests script each provider's SDK/RPC surface:

- Claude: scripted Agent SDK messages, permission callback, live permission
  modes, interrupt, resume.
- Codex: scripted app-server thread/turn/approval traffic, permission modes,
  resume, and a Go supervisor integration fixture in the host package.
- OpenCode: serve startup, SSE text/tool/todo/file events, permission response,
  compact, abort, server exit.
- Pi: scripted JSONL child for text, tools, confirm/select dialogs, resume,
  cancel, provider errors, `agent_settled`, and the legacy `agent_end` fallback.

Protocol edge tests also cover terminal-event idempotency, out-of-turn event
suppression, Unicode line separators in JSON strings, and a 2 MiB prompt/event
round trip under the 8 MiB frame cap.

Run:

```sh
pnpm test
```

The fake adapter is a test fixture only and is not part of the production
adapter registry.

## Real harness smoke

The smoke script consumes real provider tokens. It creates a temporary git
repo, asks for a short reply, auto-answers permissions/questions, and waits for
`turn.completed`.

```sh
node scripts/smoke-harness.mjs claude
node scripts/smoke-harness.mjs codex
node scripts/smoke-harness.mjs opencode
node scripts/smoke-harness.mjs pi
```

`SMOKE_SCENARIO` selects a real interaction scenario:

| Scenario | What it verifies |
|---|---|
| `basic` (default) | create, prompt, stream, message completion, close |
| `cycles` | two prompts on one session; per-turn state reset |
| `resume` | prompt, close, resume with the provider handle, prompt again |
| `multi` | two concurrent sessions with no event or sequence leakage |
| `cancel` | cancel a streaming turn and end as `turn.cancelled` |
| `permission` | exercise a real tool call; skips if the provider auto-approves |

`SMOKE_PERMISSION_MODE` sets `ask`, `auto`, or `full-access` on the created
session. The `permission` scenario asks the model to write a file, which raises
a real approval in `ask` mode.

Example:

```sh
SMOKE_SCENARIO=resume node scripts/smoke-harness.mjs claude
SMOKE_PERMISSION_MODE=ask SMOKE_SCENARIO=permission node scripts/smoke-harness.mjs codex
```

A host that needs provider config can pass a JSON environment object through
`SMOKE_LAUNCH_ENV`. `SMOKE_PROGRAM`, `SMOKE_LAUNCH_ARGS`, and
`SMOKE_CODEX_AUTH` support non-PATH harnesses and provider auth. None of these
variables are used by production code. Provider secrets must be supplied
through inherited environment variables or host config, never through argv.

Verified locally on 2026-12-13:

| Harness | Version | basic | cycles | resume | multi | cancel | permission |
|---|---|---|---|---|---|---|---|
| Claude | installed CLI/SDK | OK | OK | OK | OK | OK | ask/full OK |
| Codex | app-server | OK | OK | OK | OK | OK | ask/auto/full OK |
| OpenCode | installed CLI/SDK | OK | OK | OK | OK | OK | ask covered by fixtures |
| Pi | 1.7.0 | OK | OK | OK | OK | OK | provider-managed |

Codex and Pi were pointed at a temporary DeepSeek endpoint using environment
credentials; the temporary agent/config homes were removed after verification.
A real Codex 401 and a real Pi 401 both end the turn as `turn.failed` with the
provider message. Real Claude and Codex permission requests were exercised in
`ask` mode; Codex Auto was exercised through `auto_review`.

Pi 1.7.0 requires `agent_settled` to know a run is fully done; the adapter waits
for it and falls back to `agent_end` after 200 ms for older Pi versions.

## Current limitations

- Codex chat requires `codex app-server` (currently experimental). Older Codex
  releases report Codex chat as unavailable; there is no SDK fallback.
- OpenCode currently starts its own `opencode serve` child per session; a
  shared server is a later optimization.
- Claude questions/images and model listing are not mapped yet.
- Claude's provider handle arrives with the first turn's init event; the
  `session.status` event carries it before the create result can.
- Pi dialogs use `extension_ui_response`; unsupported dialog types are not
  implemented. Pi 1.7.0 is tested; no minimum version gate is enforced yet.
- Antigravity requires `agy login` on the host; iCode does not manage its
  accounts or credentials. Images and form elicitation are not mapped, and
  model listing does not change the agy session model yet. Its ACP handshake
  requires agy 1.5.5+.
- Outgoing `message.completed` frames are not split. Streaming deltas are
  already chunked, but a single completed message larger than the host's frame
  limit would need bridge-side chunking.
- Host integration, journaling, packaging, and bundled Node live outside this
  package.
