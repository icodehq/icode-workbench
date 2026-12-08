# Checkbox

Native checkbox with a styled 16px box. It supports both controlled
(`checked` + `onChange`) and uncontrolled (`defaultChecked`) use.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `checked` | `boolean` | — | Controlled value |
| `defaultChecked` | `boolean` | `false` | Uncontrolled initial value |
| `onChange` | native handler | — | Receives the native change event |
| `children` | `ReactNode` | — | Label content |
| `disabled` | `boolean` | `false` | Native disabled state |

The label wraps the input, so clicking the text toggles the box. Focus is
visible on the styled box through `peer-focus-visible`; the press scale is
removed under `prefers-reduced-motion`. Use `Field` or a native label for the
group label.

## Non-goals

No indeterminate mode, checkbox group, or custom check animation yet.
