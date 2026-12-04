# Dialog

Single-layer modal used by the sidebar forms and confirmations. It is built on
the native portal and a plain focus trap; there is no transition library.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `open` | `boolean` | — | Renders only while true |
| `title` | `ReactNode` | — | Dialog heading; provides the accessible name |
| `description` | `ReactNode` | — | Optional supporting copy |
| `children` | `ReactNode` | — | Scrollable body |
| `footer` | `ReactNode` | — | Right-aligned actions; omit for none |
| `onClose` | `() => void` | — | Escape, backdrop press, or close button |
| `closeLabel` | `string` | `"Close"` | Accessible label for the close button |
| `className` | `string` | `""` | Extra panel classes |

## Behavior

The dialog portals to `document.body`, locks body scrolling while open, and
focuses the first field (`input`/`select`/`textarea`), falling back to the first
focusable control. Tab and Shift+Tab cycle inside the panel. Escape and a press
on the backdrop close it; a press inside the panel does not. On close it
restores focus to the element that was focused before opening.

The panel is `role="dialog"` with `aria-modal`, and the title/description are
wired through `aria-labelledby` / `aria-describedby`. Motion is a short
opacity/transform entrance, disabled under `prefers-reduced-motion`.

## Non-goals

No nested dialogs, drawers, sheets, size variants, or imperative
`Dialog.confirm` helpers. Compose confirmations from `Dialog` instead.
