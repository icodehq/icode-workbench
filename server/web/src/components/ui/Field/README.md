# Field

A labelled text input with optional hint and error text. It is a form control,
not a form state manager.

## API

| Prop | Type | Notes |
| --- | --- | --- |
| `label` | `ReactNode` | Visible label and accessible name |
| `hint` | `ReactNode` | Helper text; replaced by an error |
| `error` | `ReactNode` | Sets `aria-invalid` and error styling |
| `required` | `boolean` | Shows the required mark and sets native `required` |
| `className` | `string` | Wrapper class |
| `inputClassName` | `string` | Input class |

All native input attributes pass through. `id` defaults to `name`, then a
generated `useId` value.

## Accessibility

The input has one `id`; hint and error get stable ids and are connected with
`aria-describedby`. An error also sets `aria-invalid`. The label is a native
`<label htmlFor>`, so clicking it focuses the control.

## Non-goals

No validation engine, form store, or layout system. Those belong in a future
`Form` layer when a real multi-field form needs them.
