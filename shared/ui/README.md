# iCode UI primitives

Shared UI layer used by `web/` and `desktop/renderer/`. The API and
implementation patterns follow Ant Design, but the components are implemented
here without an `antd` dependency.

Components stay generic: no auth, workbench, API, or route knowledge. They
consume the shared iCode tokens in `tokens.css`. Import them from `@shared/ui`
(the web app keeps a compatibility shim at `web/src/components/ui`).

Current components:

- `Button` — visual `type`, `htmlType`, size, loading, icon, block, danger
- `Input` — `Input` and `Input.Password`, size, status, prefix/suffix, allowClear
- `Form` / `Form.Item` — values, required rules, validation, `useForm`
- `Alert` — type, message/description, icon, action, close
- `Badge` — Ant Design status mode: success/processing/warning/error/default
- `Tree` — controlled treeData, expandedKeys, selectedKeys, loadData, keyboard
  navigation, per-row action menus
- `Tabs` — controlled/uncontrolled line tabs with keyboard navigation
- `Menu` — portaled single-level context menu; pointer anchor, viewport
  clamping/flip, arrow/Home/End navigation, Escape/outside close, focus restore
- `Dialog` — portaled modal with backdrop, focus trap, Escape/backdrop close,
  body scroll lock, and focus restore
- `Select` — native select styled like `Input`, with size and status states
- `Checkbox` — native input plus styled box; controlled or uncontrolled
- `Field` — label/hint/error/required wrapper shared by the sidebar forms
- `Progress` — determinate/indeterminate progress bar for background actions
- `ImagePreview` — checkerboard image surface with fit, 1:1, and zoom controls

Rules:

- Follow Ant Design naming and semantics first; do not invent a parallel API.
- Native semantics: buttons, labels, inputs, native validation boundaries.
- Errors connect through `aria-describedby` / `aria-invalid`.
- Every component owns a test file and an API note.
