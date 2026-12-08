# iCode desktop shell (spike)

Thin Electron shell for the rewrite. It owns the window, menu, Go-host
supervision, navigation policy and logging. It does **not** own product UI or
business logic; the workbench is the web client in `server/web`, and the
backend is the Go host in `server/`.

The spike uses the app name `iCode Next` so it can run beside the installed
iCode 0.46 build during the transition.

## Run (development)

Start the Go API and the web client first, then the shell:

```sh
# 1. Go API (default 127.0.0.1:8787)
cd server && go run ./cmd/icode-api run

# 2. Web client (default 127.0.0.1:5174, proxies /v1 to 8787)
cd server/web && pnpm --ignore-workspace dev

# 3. Shell (from the repo root)
pnpm exec electron desktop
```

On WSL2, Electron uses WSLg; keep `DISPLAY` / `WAYLAND_DISPLAY` set. If Chromium's
setuid sandbox is unavailable, launch with `--no-sandbox` for the spike only.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `ICODE_WEB_URL` | `http://127.0.0.1:5174` | URL the shell loads. Use `http://127.0.0.1:8787` for a Go build with embedded web assets. |
| `ICODE_HOST_BIN` | unset | Optional host binary the shell spawns (e.g. `icode-api` or `icodelet`). |
| `ICODE_HOST_ARGS` | `[]` | JSON array of host arguments. |
| `ICODE_DEVTOOLS` | unset | `1` opens DevTools detached. |
| `ICODE_SMOKE` | unset | `1` captures the window and quits after load. |
| `ICODE_SCREENSHOT` | `$TMPDIR/icode-shell.png` | Smoke screenshot path. |

Logs go to `app.getPath('logs')/main.log` (Linux: `~/.config/iCode Next/logs/main.log`).
Renderer console messages, `did-fail-load`, `render-process-gone` and
`unresponsive` are all written there. A load failure replaces the window with a
real error page instead of leaving it white.

## Deliberately out of scope

- Business logic, IPC surface, updater, tray, deep links, packaging.
- Auto-restarting the Go host. The spike logs host exit and stays alive.
- TypeScript/build step. This shell is plain CommonJS on purpose; it is small
  enough to keep that way until packaging requires otherwise.
