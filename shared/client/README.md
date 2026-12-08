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

Desktop note: load the renderer from the local Go host over HTTP (for example
`http://127.0.0.1:<port>`) so same-origin cookies and CSRF keep working. Do not
switch the desktop window to `file://` unless the auth model is changed with it.

Auth, host-pairing, team and tenancy **flows** stay in `web`. This package only
contains the protocol calls those flows use.
