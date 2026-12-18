# iCode UI primitives

Shared UI layer used by `desktop/renderer/` (and future mobile clients). Components stay
generic: no auth, workbench, API, or route knowledge. They consume the shared
iCode tokens in `tokens.css` and the Tailwind mapping in `theme.css`. Import
them from `@shared/ui`.

The visual language is the frozen Vercel baseline (Geist, hairlines, 6–8px
controls). Action primitives use `variant` + `tone` + `size`; form primitives
keep the Ant Design-style naming that existing dialogs use.

Current components:

- `Button` — `variant`, `tone`, size (including icon/round), native `type`,
  loading, icon, block, `asChild`
- `IconButton` — required label, tooltip, icon-only Button
- `Input` / `Textarea` — standalone fields; Textarea supports auto-size
- `Form` / `Form.Item` — values, required rules, validation, `useForm`
- `Alert` — type, message/description, icon, action, close
- `Badge` — status mode: success/processing/warning/error/default
- `Tree` — controlled treeData, expandedKeys, selectedKeys, loadData, keyboard
  navigation, per-row action menus
- `Tabs` — controlled/uncontrolled line tabs with keyboard navigation
- `Tooltip`, `Popover`, `DropdownMenu` — Radix-backed anchored overlays with
  keyboard, collision and focus-return behavior
- `Menu` — portaled single-level context menu; pointer anchor, viewport
  clamping/flip, arrow/Home/End navigation, Escape/outside close, focus restore
- `Dialog` — portaled modal with backdrop, focus trap, Escape/backdrop close,
  body scroll lock, and focus restore
- `Select` — native select styled like `Input`, with size and status states
- `Checkbox` — native input plus styled box; controlled or uncontrolled
- `Field` — label/hint/error/required wrapper shared by the sidebar forms
- `Progress` — determinate/indeterminate progress bar for background actions
- `ImagePreview` — checkerboard image surface with fit, 1:1, and zoom controls
- `cn` — `clsx` + `tailwind-merge` class composition

Rules:

- One styling path: Tailwind utilities + tokens. CSS files are for content
  surfaces (markdown, PDF, Office, terminal) and cross-component animation.
- Radix is an implementation detail; app code imports our wrappers, never
  `radix-ui` directly.
- Native semantics: buttons, labels, inputs, native validation boundaries.
- Errors connect through `aria-describedby` / `aria-invalid`.
- Every component owns a test file and an API note.
