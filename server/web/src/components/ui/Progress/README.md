# Progress

Slim progress indicator for background operations.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `value` | `number \| null` | `null` | 0-100; null renders an indeterminate bar |
| `label` | `string` | `"Progress"` | Accessible name |
| `className` | `string` | `""` | Wrapper class |

Determinate bars expose `aria-valuenow`; indeterminate bars omit it. The
indeterminate pulse is disabled under `prefers-reduced-motion`.
