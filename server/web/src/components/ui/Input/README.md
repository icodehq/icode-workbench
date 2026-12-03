# Input

Ant Design-style text input with an optional password variant.

## API

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `size` | `large \| middle \| small` | `middle` | Control height and text size |
| `status` | `error \| warning` | — | Error/warning border treatment |
| `prefix` | `ReactNode` | — | Leading decoration |
| `suffix` | `ReactNode` | — | Trailing decoration |
| `allowClear` | `boolean` | `false` | Shows a clear control when there is a value |

All native input attributes pass through. On mobile, controls use a 16px input
font so iOS does not zoom the page.

`Input.Password` renders a toggle button with `Show password` /
`Hide password` labels.

## Accessibility

The input remains a native `<input>`, so labels, autofill, and keyboard behavior
are native. Form.Item supplies the label association and error description.

## Non-goals

No textarea, search, number, or masked-input variants yet.
