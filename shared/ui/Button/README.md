# Button

The workbench's action primitive. Visual style is `variant` + `tone`; `type`
is the native form behavior, matching React's button attributes.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `variant` | `primary \| secondary \| ghost \| link` | `secondary` | Visual structure |
| `tone` | `neutral \| danger` | `neutral` | Orthogonal danger color |
| `size` | `xs \| sm \| md \| icon \| icon-sm \| icon-xs \| round \| round-sm` | `md` | Icon and round sizes are icon-only |
| `type` | `button \| submit \| reset` | `button` | Native form type |
| `block` | `boolean` | `false` | Fills the parent width |
| `loading` | `boolean` | `false` | Disables the button and shows a spinner |
| `icon` | `ReactNode` | — | Decorative icon |
| `iconPlacement` | `start \| end` | `start` | Icon position |
| `asChild` | `boolean` | `false` | Merges classes/props into the single child (Radix Slot) |

`variant="primary" tone="danger"` is the filled destructive action;
`variant="secondary" tone="danger"` is the outlined one; `variant="ghost"
tone="danger"` is the quiet text one.

## States and accessibility

Default, hover, focus-visible (`accent` ring), active, disabled, and loading.
Loading sets `disabled` and `aria-busy`; the spinner is hidden from assistive
technology. Press feedback runs on pointer-down; reduced motion removes the
scale transition.

Non-goals: `href` link buttons, split buttons, dropdowns. Use a link or menu
separately.
