# desktop/renderer

Desktop UI composition.

- Entry: local projects → session → terminal/review. No login, hosts page,
  team, tenancy or admin setup.
- Uses `shared/ui` tokens and primitives, and `shared/client` for types and the
  local Go host API.
- Loaded by the thin Electron shell (`desktop/main.cjs`). Dev: Vite; packaged:
  bundled/embedded without a public server.
- Native capabilities (file dialogs, tray, updates, deep links) arrive through
  the preload bridge, never through direct Node access.

## Status

Default screen reads the real local Go API: host, repository, primary
worktree, sessions, and the Review pane's `git status` / `git diff`. It can
start a session (with inline provider setup) and attach the shared xterm
terminal, and host events keep sessions and activity current without a reload.
Projects can be registered from a native folder picker or a typed path;
repos/worktrees are selectable in the rail and managed worktrees can be created
from a repo. The Changes panel stages, discards and commits, and the session
header stops/restarts/resumes/removes sessions. The Files tab is a lazy tree
with a line-numbered editor, ETag conflicts and per-worktree dirty buffers;
Search and History are wired; repos and managed worktrees can be removed with
confirmation. The Changes branch bar pushes/publishes and merges managed
branches into the primary checkout. Providers can be managed from the title
bar. The shell can build unpacked, zip, and installer artifacts with
`desktop/scripts/package.cjs`. The host accepts only a primary checkout as a
repo. Embedded data and terminal WebSockets use loopback TLS with a locally
generated CA.

`?preview=1` keeps the mocked design screen (conversation, tool cards, diff)
for visual review.

## Run

```sh
pnpm install --ignore-workspace
pnpm dev        # http://127.0.0.1:5175
pnpm typecheck
pnpm build
```

## Real data (dev)

The default screen reads the real local Go API. Start `icode-api` with
`--insecure-dev`, enroll/run a local `icodelet`, then point Vite at the admin
token. The token stays in the Vite process; the proxy injects
`Authorization: Bearer …` for `/v1` requests. It is never exposed to the
renderer bundle.

```sh
ICODE_ADMIN_TOKEN=$(cat ~/.config/iCode/admin.token) pnpm dev
```

This is a development bridge only. In embedded mode (`pnpm exec electron
desktop` from the repo root), the shell starts its own API and host and proxies
`/v1` with an admin token held in the main process; the token never enters the
renderer. See `desktop/README.md`.

`?preview=1` opens the mocked design screen. The default (no query) is real
data; the rail shows the real host/repo/worktree and an empty state until a
session exists.
