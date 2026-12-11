# shared

Code shared by the two product compositions:

- `desktop/renderer` — local-first desktop UI.
- `web` — server/browser UI (auth, hosts, teams, remote).

## Boundaries

- `ui/` — design tokens, shared component CSS (`components.css`), primitives
  (Button, Input, Tree, Tabs, Menu, Dialog, Select, Badge…) and workbench
  pattern components that are genuinely product-neutral.
- `client/` — protocol types, HTTP/WebSocket client, provider presets, and the
  host-events controller. No React.
- `terminal/` — the xterm pane and ticket-only terminal controller used by both
  compositions. The pane takes an optional translator and socket origin.
- `markdown/` — the GitHub-style Markdown renderer (react-markdown pipeline,
  sanitize schema, link/image resolution, Mermaid). It takes content, labels and
  callbacks; it never fetches or opens files on its own.
- `pdf/` — the read-only PDF viewer (pdf.js full viewer + a custom range
  transport). It takes size, ETag, a `readRange` callback and labels; it never
  fetches on its own and is lazy-loaded by both apps.
- Nothing here may import `electron`, `web/src` or `desktop/renderer`.
- No auth, host-pairing, team or tenancy logic. Those belong to `web`.
- No desktop-only native calls. Those go through the preload bridge.

## Rules

- Shared components take data and callbacks; they never fetch on their own.
- Tokens are the only source of color, type, spacing, radius and elevation.
- If a component only exists in one composition, keep it there until a second
  real use appears. Do not pre-generalize.

## Status

- `ui/` — tokens plus all primitives moved from `web`. The web app imports
  through `@shared/ui` (with a compatibility shim at `web/src/components/ui`).
- `client/` — API client and protocol types moved from `web`. Imports use
  `@shared/client/api/...` and `@shared/client/types/...`.
- `client/events/` — host-events subscription shared by both apps; each
  composition decides how to apply snapshots to its own state.
- `terminal/` — extracted from `web` when the desktop renderer gained its first
  live session; both apps import the same controller and pane.
- `markdown/` — extracted when `.md` files gained Preview/Source; both apps
  lazy-load the same renderer. Bare package imports are aliased per app because
  `shared/` has no `node_modules` (see each app's Vite/tsconfig).
- `pdf/` — extracted with the read-only PDF viewer. The Vite plugin in
  `build/` serves and copies pdf.js CMaps, standard fonts, WASM and the worker
  under `/vendor/pdfjs/`; the viewer reads bytes through the host range API.
- `desktop/renderer` consumes all three layers and is the local-first
  composition.

See `design/README.md` for the frozen visual baseline.
