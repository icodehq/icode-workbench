# Alert

Inline feedback for errors, warnings, success, and neutral information.

## API

| Prop | Type | Notes |
| --- | --- | --- |
| `tone` | `error \| warning \| success \| info` | Semantic color and icon |
| `title` | `ReactNode` | Optional heading |
| `description` | `ReactNode` | Optional detail |
| `children` | `ReactNode` | Used when title/description are absent |
| `showIcon` | `boolean` | Defaults to `true` |
| `closable` | `boolean` | Shows a dismiss button |
| `closeLabel` | `string` | Accessible close label |
| `onClose` | `() => void` | Called when dismissed |
| `className` | `string` | Wrapper class |

## Accessibility

`error` and `warning` use `role="alert"`; `success` and `info` use
`role="status"`. The close control is a native button with an accessible name.
The component disappears only when the user closes it.

## Non-goals

No toast queue, portal, or animation orchestration. Those belong in a separate
notification layer.
