# shared/terminal

The terminal is used by the desktop renderer:

- `terminal-controller.ts` — ticket request, WebSocket frames, snapshot/lease
  state, input and resize encoding. No React, no DOM beyond `window` defaults.
- `TerminalPane.tsx` — xterm mounting, fit/resize, theme switching, notices,
  the lease takeover UI, and link action popovers.
- `links/` — HTTP(S) URL, OSC 8, and worktree file-link detection, hit testing,
  pointer gestures, link providers, and security routing.
- `theme.ts` — light/dark xterm palettes matching the app tokens.

Composition hooks:

- `translate` — optional i18n adapter; defaults to the English source strings.
  The desktop workbench passes its app translator.
- `socketOrigin` — origin for the ticket-only terminal URL. Browser clients
  default to the page; the desktop shell passes the loopback API origin because
  the page itself runs on `icode://app`.

Authentication stays out of the renderer: `/v1/ws-tickets` is called through the
desktop proxy, and the returned ticket is single-use and scoped to the host and
session.

Controller tests live next to the implementation in
`shared/terminal/terminal-controller.test.ts`.
