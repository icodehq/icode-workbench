# IconButton

An icon-only Button with a required accessible name and a tooltip.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `label` | `string` | — | Required; used for `aria-label` and the tooltip |
| `icon` | `ReactNode` | — | The visible mark |
| `size` | `icon \| icon-sm \| icon-xs \| round \| round-sm` | `icon-sm` | Touch sizes grow on coarse pointers |
| `variant` | `primary \| secondary \| ghost \| link` | `ghost` | Same as Button |
| `tone` | `neutral \| danger` | `neutral` | Same as Button |
| `tooltip` | `boolean` | `true` | Turn off where a surrounding surface already explains it |

Everything else passes through to Button.
