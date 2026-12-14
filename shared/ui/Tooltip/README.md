# Tooltip

A Radix-backed tooltip. Each instance owns its provider, so it works without
an app-level `TooltipProvider`.

## API

| Part | Notes |
| --- | --- |
| `Tooltip` | `open`, `defaultOpen`, `onOpenChange`, `delayDuration` (300ms default) |
| `TooltipTrigger` | `asChild` to attach to a Button or other focusable element |
| `TooltipContent` | Portaled content; `side`, `sideOffset`, `collisionPadding` |

Content uses the panel surface, hairline border and label type. A disabled
button ignores pointer events, so wrap it in a span when its tooltip must
still open.
