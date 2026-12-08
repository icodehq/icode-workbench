# Badge

Ant Design-style status badge. This is the status mode only: a semantic dot plus
optional text. Counts, ribbons, and overlays are intentionally not implemented.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `status` | `success \| processing \| warning \| error \| default` | `default` | Semantic status |
| `text` | `ReactNode` | — | Visible label beside the dot |
| `title` | `string` | — | Native hover text; accessible name when `text` is absent |
| `color` | `string` | — | Overrides the dot color |
| `className` | `string` | — | Wrapper class |

`processing` pulses; reduced motion disables the pulse. If `text` is absent and
`title` is present, the badge exposes `role="img"` with that name; otherwise the
dot is hidden from assistive technology and the surrounding row must carry the
state in text.
