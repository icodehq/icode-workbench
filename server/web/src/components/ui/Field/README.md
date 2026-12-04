# Field

Form-row wrapper shared by the sidebar dialogs. It renders a small label, an
optional required marker, the control, and one line of hint or error copy.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `label` | `ReactNode` | — | Visible field label |
| `hint` | `ReactNode` | — | Helper text when there is no error |
| `error` | `ReactNode` | — | Error text; takes precedence over `hint` |
| `required` | `boolean` | `false` | Adds a red asterisk |
| `children` | `ReactNode` | — | The control |
| `className` | `string` | `""` | Wrapper class |

`Field` is presentational: it does not generate ids or wire `aria-describedby`.
The control should own its accessible name (a native `aria-label`, or a form
library association) and its own error state. Use `Form`/`Form.Item` when
validation and ids are needed.

## Non-goals

No inline validation, layout variants, or automatic control registration.
