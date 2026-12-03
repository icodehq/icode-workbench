# iCode UI primitives

`components/ui` is the internal component library. It contains only generic
primitives: no auth, workbench, API, or route knowledge.

Rules:

- Components consume design tokens; no hard-coded colors or spacing.
- Native semantics first: buttons are `<button>`, labels wrap inputs, errors use
  `aria-describedby` / `aria-invalid`.
- `className` extends, never replaces, the component contract.
- Every component owns a test file and documents its API, states, and non-goals.
- A component is added only when a real screen needs it.
