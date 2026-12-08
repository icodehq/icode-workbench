# Alert

Ant Design-style inline feedback.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `type` | `success \| info \| warning \| error` | `info` | Semantic color and icon |
| `message` | `ReactNode` | — | Main message |
| `description` | `ReactNode` | — | Optional detail |
| `children` | `ReactNode` | — | Used when message/description are absent |
| `showIcon` | `boolean` | `true` | Shows the type icon |
| `closable` | `boolean` | `false` | Shows a close control |
| `closeLabel` | `string` | `Dismiss` | Accessible close label |
| `action` | `ReactNode` | — | Trailing action |
| `onClose` | `() => void` | — | Called on dismiss |

## Accessibility

`error` and `warning` use `role="alert"`; `success` and `info` use
`role="status"`. The close control is a native button with an accessible name.
