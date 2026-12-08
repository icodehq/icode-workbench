# Form

Ant Design-style form state and validation without an `antd` dependency.

## API

`Form` props:

| Prop | Type | Notes |
| --- | --- | --- |
| `form` | `FormInstance` | Optional external form instance |
| `initialValues` | `Partial<Values>` | Initial values for the internal store |
| `layout` | `vertical \| horizontal` | Label placement |
| `requiredMark` | `boolean` | Shows the required mark |
| `disabled` | `boolean` | Disables bound controls |
| `onFinish` | `(values) => void` | Called after successful validation |
| `onFinishFailed` | `(info) => void` | Called with values and errors |
| `className` | `string` | Form class |

`Form.Item` props:

| Prop | Type | Notes |
| --- | --- | --- |
| `name` | `string` | Field key |
| `label` | `ReactNode` | Label |
| `rules` | `FormRule[]` | `required`, `min`, `max`, `pattern`, `validator` |
| `required` | `boolean` | Adds a required rule and mark |
| `help` | `ReactNode` | Help or error override |
| `validateStatus` | `success \| warning \| error \| validating` | Status override |
| `extra` | `ReactNode` | Supplemental help below the control |
| `children` | `ReactElement` | A single control; value/onChange are injected |

`Form.useForm<Values>()` returns `[FormInstance]`, matching Ant Design's hook
shape. The instance exposes `getFieldsValue`, `setFieldsValue`, `validateFields`,
and `resetFields`.

## Behavior

The Form owns a small store. `Form.Item` registers its rules, injects `value`,
`onChange`, `id`, `name`, `aria-invalid`, and `aria-describedby` into its child.
Validation runs on submit; the first rule error is shown under the control. The
current implementation validates required/min/max/pattern/validator rules and
does not implement async field-level debouncing or nested paths.

## Accessibility

Labels use native `<label htmlFor>`. Error/hint text is connected with
`aria-describedby`; invalid fields get `aria-invalid`. Required state is exposed
with `aria-required`.
