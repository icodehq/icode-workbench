# Tree

Ant Design-style controlled tree: `treeData`, `expandedKeys`, `selectedKeys`,
`onExpand`, `onSelect`, `loadData`, `titleRender`, `switcherIcon`, and
`blockNode`. The consumer owns the data and keys; the tree owns focus and
keyboard navigation.

## API

| Prop | Type | Notes |
| --- | --- | --- |
| `treeData` | `TreeNode[]` | `{ key, title, children?, isLeaf?, disabled?, selectable?, icon?, menu?, menuLabel? }` |
| `expandedKeys` | `Key[]` | Controlled expansion |
| `selectedKeys` | `Key[]` | Controlled selection |
| `defaultExpandedKeys` / `defaultSelectedKeys` | `Key[]` | Uncontrolled initial state |
| `onExpand` | `(keys, { expanded, node })` | Proposed expansion state |
| `onSelect` | `(keys, { selected, node })` | Proposed selection state |
| `loadData` | `(node) => Promise<void>` | Lazy children |
| `titleRender` | `(node) => ReactNode` | Custom row title |
| `switcherIcon` | render prop | Custom expand icon |
| `blockNode` | `boolean` | Row fills the width |
| `showIcon` | `boolean` | Show `node.icon` |
| `multiple` | `boolean` | Multi-select |
| `disabled` | `boolean` | Disable the whole tree |
| `onNodeMenu` | `(node, { x, y, element? }) => void` | Open a row's action menu |
| `activeMenuKey` | `Key \| null` | The row whose menu is open, for `aria-expanded` |

## Behavior

Rows use `role="treeitem"`, `aria-level`, `aria-expanded`, `aria-selected`, and
`aria-disabled`. The tree is a single tab stop with roving focus. Arrow keys
move, Left/Right collapse/expand or move to parent/child, Home/End jump, and
Enter/Space select. Clicking the switcher expands without selecting; clicking
the row selects.

To add children asynchronously, update the `treeData` passed by the parent;
`loadData` returns `Promise<void>`. It runs once per node after a successful
load, including when the node resolves to no children. A rejected load leaves
the node retryable, without an unhandled rejection. The tree shows a spinner
while the promise is pending.

## Row menus

Set `menu: true` (and optionally `menuLabel`) on a node and pass `onNodeMenu`
to opt that row into an action menu. The trigger is a `⋯` button that is
visible on row hover, focus, or selection; on unselected rows it keeps
`tabIndex={-1}`, but it is still a real button for pointer users. The menu can
also open from right-click, a 500 ms touch long-press (cancelled by movement,
scroll, pointerup, or pointerleave), and `Shift+F10`/ContextMenu on the row.
The gesture opens at the pointer, the trigger, or the row rectangle
respectively, and never selects the row. Placeholder, empty, and truncated
rows should leave `menu` off. Pass the open row's key as `activeMenuKey` so
the trigger reports `aria-expanded`.

## Non-goals

No drag-and-drop, checkboxes, virtual scrolling, or inline editing. Those can be
added as separate capabilities when a real screen needs them.
