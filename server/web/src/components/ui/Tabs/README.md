# Tabs

Ant Design-style line tabs with controlled/uncontrolled active keys.

## API

| Prop | Type | Notes |
| --- | --- | --- |
| `items` | `TabItem[]` | `{ key, label, children?, disabled? }` |
| `activeKey` | `string` | Controlled selection |
| `defaultActiveKey` | `string` | Initial uncontrolled selection |
| `onChange` | `(key) => void` | Called when the active tab changes |
| `ariaLabel` | `string` | Accessible name for the tab list |
| `className` | `string` | Wrapper class |

## Accessibility

The tab list uses `role="tablist"`, tabs use `role="tab"` and
`aria-selected`; the active panel uses `role="tabpanel"`. Arrow keys, Home, and
End move selection; only the active tab is in the tab order.
