# Select

Native `<select>` styled to match `Input`. Keeping the native element gives
mobile pickers, keyboard behavior, and form semantics for free.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `size` | `small \| middle` | `middle` | Control height and text size |
| `status` | `error \| warning` | — | Border and focus treatment |

All native select attributes and `option` children pass through. The control is
wrapped in a full-width span that draws the chevron, so `className` applies to
the native select itself.

## Non-goals

No searchable, multiple, tag, or virtualized select yet.
