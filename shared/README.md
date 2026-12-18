# shared

Code shared by the desktop renderer and future native mobile clients:

- `desktop/renderer` — the desktop workbench UI.
- Future native mobile clients reuse the typed client API and shared logic.

## Boundaries

- `ui/` — design tokens, shared component CSS (`components.css`), primitives
  (Button, Input, Tree, Tabs, Menu, Dialog, Select, Badge…) and workbench
  pattern components that are genuinely product-neutral.
- `client/` — protocol types, HTTP/WebSocket client, provider presets, and the
  host-events controller. No React.
- `terminal/` — the xterm pane and ticket-only terminal controller. The pane
  takes an optional translator and socket origin.
- `markdown/` — the GitHub-style Markdown renderer (react-markdown pipeline,
  sanitize schema, link/image resolution, Mermaid). It takes content, labels and
  callbacks; it never fetches or opens files on its own.
- `pdf/` — the read-only PDF viewer (pdf.js full viewer + a custom range
  transport). It takes size, ETag, a `readRange` callback and labels; it never
  fetches on its own and is lazy-loaded by the renderer.
- Nothing here may import `electron` or `desktop/renderer`.
- No auth, host-pairing, team or tenancy logic.
- No desktop-only native calls. Those go through the preload bridge.

## Rules

- Shared components take data and callbacks; they never fetch on their own.
- Tokens are the only source of color, type, spacing, radius and elevation.
- If a component only exists in one composition, keep it there until a second
  real use appears. Do not pre-generalize.

## Status

- `ui/` — tokens, component CSS and primitives. The renderer imports through
  `@shared/ui`.
- `client/` — API client and protocol types. Imports use
  `@shared/client/api/...` and `@shared/client/types/...`.
- `client/events/` — host-events subscription; the renderer applies snapshots
  to its own state.
- `terminal/` — the xterm controller and pane used by the renderer.
- `markdown/` — the Markdown renderer lazy-loaded for `.md` Preview/Source.
  Bare package imports are aliased because `shared/` has no `node_modules`
  (see `desktop/renderer/vite.config.ts` and `vitest.config.ts`).
- `pdf/` — the read-only PDF viewer. The Vite plugin in `build/` serves and
  copies pdf.js CMaps, standard fonts, WASM and the worker under
  `/vendor/pdfjs/`; the viewer reads bytes through the host range API.
- `desktop/renderer` consumes all layers and is the local-first composition.

See `design/README.md` for the frozen visual baseline.
