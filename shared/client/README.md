# shared/client

Protocol types and the HTTP/WebSocket client for `icode-api`.

- `api/` — endpoint wrappers (`auth`, `hosts`, `repos`, `worktrees`, `sessions`,
  `files`, `git`, `scm`, `providers`, `ws-tickets`, …). No React.
- `types/` — wire types shared by the client and the renderers.

Import via `@shared/client/api/...` and `@shared/client/types/...`.

## Browser assumptions

The client uses `document.baseURI`, `document.cookie` for the `icode_csrf`
token, and `WebSocket`. Both `web` and `desktop/renderer` run in a browser
context, so this is fine.

Desktop note: the embedded shell serves the renderer from `icode://app/` and
proxies `/v1` with an admin bearer token held in the main process. Ticket-only
WebSockets (terminal, events, files) connect directly to the loopback API with
a short-lived, single-use ticket; the API accepts the `icode://app` origin for
those endpoints. The renderer never receives the admin token or a cookie.

Auth, host-pairing, team and tenancy **flows** stay in `web`. This package only
contains the protocol calls those flows use.
