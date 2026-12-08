# desktop/renderer

Target desktop UI composition.

- Entry: local projects → session → terminal/review. No login, hosts page,
  team, tenancy or admin setup.
- Uses `shared/ui` tokens and primitives, and `shared/client` for the local Go
  host API.
- Loaded by the thin Electron shell (`desktop/main.cjs`). Dev: Vite; packaged:
  bundled/embedded without a public server.
- Native capabilities (file dialogs, tray, updates, deep links) arrive through
  the preload bridge, never through direct Node access.

## Status

Placeholder. Not implemented yet. Current shell spike loads `web/` only to
validate the window and host supervision; that is temporary.
