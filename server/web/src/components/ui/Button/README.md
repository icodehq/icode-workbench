# Button

Triggers an action. One primary action per section; pair it with secondary or
ghost actions for less important commands.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `variant` | `primary \| secondary \| danger \| ghost` | `primary` | Visual hierarchy |
| `size` | `sm \| md \| lg` | `md` | 32 / 38 / 44px control height |
| `block` | `boolean` | `false` | Fills the parent width |
| `loading` | `boolean` | `false` | Disables the button and shows a spinner |
| `icon` | `ReactNode` | — | Decorative leading/trailing icon |
| `iconPlacement` | `start \| end` | `start` | Icon position |
| `disabled` | `boolean` | `false` | Native disabled state |
| `type` | native button type | `button` | Prevents accidental form submits |

All native button attributes and `className` pass through.

## States and accessibility

Default, hover, focus-visible (`accent` ring), active, disabled, and loading.
Loading sets `disabled` and `aria-busy`; the spinner is hidden from assistive
technology. The button keeps native keyboard behavior.

## Non-goals

No dropdown, split-button, or link-button behavior. Use an explicit link or a
menu component when that behavior is needed.
