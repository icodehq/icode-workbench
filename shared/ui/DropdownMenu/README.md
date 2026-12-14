# DropdownMenu

A Radix-backed menu for actions and radio/checkbox choices. Portaled,
keyboard-navigable, and focus-returning.

## API

| Part | Notes |
| --- | --- |
| `DropdownMenu` | `open`, `defaultOpen`, `onOpenChange` |
| `DropdownMenuTrigger` | `asChild` to attach to a Button |
| `DropdownMenuContent` | `side`, `align`, `sideOffset`, `collisionPadding` |
| `DropdownMenuItem` | `label`, `description`, `icon`, `shortcut`, `danger` or children |
| `DropdownMenuRadioGroup` / `DropdownMenuRadioItem` | Radio selection with a check indicator; item accepts `label`, `description`, `icon` |
| `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuGroup` | Structure |

Items render a title and an optional one-line description. Radix handles
`data-highlighted`, disabled state, typeahead, Escape and focus return.
