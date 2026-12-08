# shared

Code shared by the two product compositions:

- `desktop/renderer` — local-first desktop UI.
- `web` — server/browser UI (auth, hosts, teams, remote).

## Boundaries

- `ui/` — design tokens, primitives (Button, Input, Tree, Tabs, Menu, Dialog,
  Select, Badge…), and workbench pattern components that are genuinely
  product-neutral.
- `client/` — protocol types, HTTP/WebSocket client, domain hooks. No React.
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
- `desktop/renderer` is still a placeholder; it will consume both layers.

See `design/README.md` for the frozen visual baseline.
