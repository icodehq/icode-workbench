# Button

Ant Design-compatible naming: `type` is the visual style, `htmlType` is the
native form behavior.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `type` | `primary \| default \| dashed \| text \| link` | `default` | Visual type |
| `htmlType` | `button \| submit \| reset` | `button` | Native form type |
| `size` | `large \| middle \| small` | `middle` | 44 / 38 / 32px; touch sizes on mobile |
| `block` | `boolean` | `false` | Fills the parent width |
| `loading` | `boolean` | `false` | Disables the button and shows a spinner |
| `danger` | `boolean` | `false` | Danger color treatment |
| `ghost` | `boolean` | `false` | Transparent primary treatment |
| `icon` | `ReactNode` | — | Decorative icon |
| `iconPlacement` | `start \| end` | `start` | Icon position |

Native button attributes pass through. The native `type` attribute is not used;
use `htmlType`.

## States and accessibility

Default, hover, focus-visible (`accent` ring), active, disabled, and loading.
Loading sets `disabled` and `aria-busy`; the spinner is hidden from assistive
technology. Press feedback runs on pointer-down; reduced motion removes the
scale transition.

## Non-goals

No `href` link button, split button, or dropdown. Use a link or menu separately.
