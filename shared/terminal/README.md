# shared/terminal

The terminal is shared by both compositions:

- `terminal-controller.ts` — ticket request, WebSocket frames, snapshot/lease
  state, input and resize encoding. No React, no DOM beyond `window` defaults.
- `TerminalPane.tsx` — xterm mounting, fit/resize, theme switching, notices and
  the lease takeover UI.
- `theme.ts` — light/dark xterm palettes matching the app tokens.

Composition hooks:

- `translate` — optional i18n adapter; defaults to the English source strings.
  `web` passes its `useT()`; `desktop/renderer` uses the default.
- `socketOrigin` — origin for the ticket-only terminal URL. Browser clients
  default to the page; the desktop shell passes the loopback API origin because
  the page itself runs on `icode://app`.

Authentication stays out of the renderer: `/v1/ws-tickets` is called through the
desktop proxy, and the returned ticket is single-use and scoped to the host and
session.

Controller tests live in `web/src/components/workbench/terminal` and run
against the shared implementation through the compatibility re-export.
