import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Key,
  type ReactNode,
} from 'react'
import { useT } from '@shared/i18n'
import type { MenuAnchor } from '../Menu/Menu'

export interface TreeNode {
  key: Key
  title: ReactNode
  children?: TreeNode[]
  isLeaf?: boolean
  disabled?: boolean
  selectable?: boolean
  icon?: ReactNode
  /** Show the row action menu trigger. Placeholder rows should leave this off. */
  menu?: boolean
  /** Accessible label for the trigger, e.g. the session title. */
  menuLabel?: string
  /** Presentation kind for sidebar rows (repo / worktree / session …). */
  kind?: string
  /** Two-line rows use the taller sidebar row rhythm. */
  multiline?: boolean
  /** Optional accessible name for the treeitem (keeps quiet statuses available). */
  ariaLabel?: string
}

export interface TreeProps {
  treeData: TreeNode[]
  expandedKeys?: Key[]
  selectedKeys?: Key[]
  defaultExpandedKeys?: Key[]
  defaultSelectedKeys?: Key[]
  onExpand?: (expandedKeys: Key[], info: { expanded: boolean; node: TreeNode }) => void
  onSelect?: (selectedKeys: Key[], info: { selected: boolean; node: TreeNode }) => void
  loadData?: (node: TreeNode) => Promise<void>
  titleRender?: (node: TreeNode) => ReactNode
  /** Open the row menu at the pointer, the trigger, or the keyboard anchor. */
  onNodeMenu?: (node: TreeNode, anchor: MenuAnchor) => void
  /** The key whose menu is currently open, for the trigger's aria-expanded. */
  activeMenuKey?: Key | null
  switcherIcon?: (props: { expanded: boolean; isLeaf: boolean; loading: boolean }) => ReactNode
  /** Toggle a branch by clicking its row body, not only the switcher. */
  toggleOnRowClick?: boolean
  /** Drag rows to reorder them; canDrop decides which pairs share a scope. */
  reorder?: TreeReorder
  blockNode?: boolean
  showIcon?: boolean
  multiple?: boolean
  disabled?: boolean
  className?: string
  ariaLabel?: string
}

export interface TreeReorder {
  canDrag: (node: TreeNode) => boolean
  canDrop: (source: TreeNode, target: TreeNode) => boolean
  /** `after` is true when the pointer was in the target's lower half. */
  onDrop: (source: TreeNode, target: TreeNode, after: boolean) => void
}

interface FlatNode {
  node: TreeNode
  level: number
  parentKey?: Key
  isLeaf: boolean
}

function flattenNodes(nodes: TreeNode[], expanded: Set<Key>, level = 0, parentKey?: Key): FlatNode[] {
  const out: FlatNode[] = []
  for (const node of nodes) {
    const isLeaf = node.isLeaf ?? !(node.children && node.children.length > 0)
    out.push({ node, level, parentKey, isLeaf })
    if (!isLeaf && expanded.has(node.key) && node.children) {
      out.push(...flattenNodes(node.children, expanded, level + 1, node.key))
    }
  }
  return out
}

function DefaultSwitcher({ expanded, isLeaf, loading }: { expanded: boolean; isLeaf: boolean; loading: boolean }) {
  if (isLeaf) return <span className="h-4 w-4 shrink-0" aria-hidden="true" />
  if (loading) {
    return (
      <svg className="h-3 w-3 shrink-0 animate-spin text-muted motion-reduce:animate-none" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg
      className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function Tree({
  treeData,
  expandedKeys,
  selectedKeys,
  defaultExpandedKeys = [],
  defaultSelectedKeys = [],
  onExpand,
  onSelect,
  loadData,
  titleRender,
  onNodeMenu,
  activeMenuKey = null,
  switcherIcon,
  toggleOnRowClick = false,
  reorder,
  blockNode = false,
  showIcon = false,
  multiple = false,
  disabled = false,
  className = '',
  ariaLabel,
}: TreeProps) {
  const t = useT()
  const [internalExpanded, setInternalExpanded] = useState<Key[]>(defaultExpandedKeys)
  const [internalSelected, setInternalSelected] = useState<Key[]>(defaultSelectedKeys)
  const [focusedKey, setFocusedKey] = useState<Key | undefined>(undefined)
  const [loadingKeys, setLoadingKeys] = useState<Set<Key>>(() => new Set())
  const [loadedKeys, setLoadedKeys] = useState<Set<Key>>(() => new Set())
  const [dragKey, setDragKey] = useState<Key | null>(null)
  const [dropHint, setDropHint] = useState<{ key: Key; after: boolean } | null>(null)
  const refs = useRef(new Map<Key, HTMLDivElement>())
  const longPress = useRef<{
    timer: number
    startX: number
    startY: number
    pointerId: number
  } | null>(null)
  const suppressClick = useRef(false)
  const longPressOpened = useRef(false)

  function clearLongPress(): void {
    if (longPress.current === null) return
    window.clearTimeout(longPress.current.timer)
    longPress.current = null
  }

  function startLongPress(event: React.PointerEvent<HTMLDivElement>, node: TreeNode): void {
    if (!node.menu || !onNodeMenu || event.pointerType === 'mouse' || event.button !== 0) return
    // The trigger owns its own press; a row long-press would open a second menu.
    if (event.target instanceof Element && event.target.closest('.tree-row-menu')) return
    clearLongPress()
    const element = event.currentTarget
    const x = event.clientX
    const y = event.clientY
    longPress.current = {
      timer: window.setTimeout(() => {
        longPress.current = null
        suppressClick.current = true
        longPressOpened.current = true
        // Keep the gesture from eating a later, unrelated click if the browser
        // does not emit a click after the long press.
        window.setTimeout(() => {
          suppressClick.current = false
        }, 800)
        window.setTimeout(() => {
          longPressOpened.current = false
        }, 800)
        onNodeMenu(node, { x, y, element })
      }, 500),
      startX: x,
      startY: y,
      pointerId: event.pointerId,
    }
  }

  function moveLongPress(event: React.PointerEvent<HTMLDivElement>): void {
    const current = longPress.current
    if (current === null || current.pointerId !== event.pointerId) return
    if (Math.abs(event.clientX - current.startX) > 10 || Math.abs(event.clientY - current.startY) > 10) {
      clearLongPress()
    }
  }

  const expanded = expandedKeys ?? internalExpanded
  const selected = selectedKeys ?? internalSelected
  const expandedSet = useMemo(() => new Set(expanded), [expanded])
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const visible = useMemo(() => flattenNodes(treeData, expandedSet), [treeData, expandedSet])
  const nodeMap = useMemo(() => {
    const map = new Map<Key, TreeNode>()
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        map.set(node.key, node)
        if (node.children !== undefined) walk(node.children)
      }
    }
    walk(treeData)
    return map
  }, [treeData])
  const selectedKey = selected.length === 1 ? selected[0] : undefined

  useEffect(() => {
    if (selectedKey === undefined) return
    const element = refs.current.get(selectedKey)
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedKey])

  useEffect(() => {
    const cancel = (): void => clearLongPress()
    window.addEventListener('scroll', cancel, true)
    return () => {
      window.removeEventListener('scroll', cancel, true)
      clearLongPress()
    }
    // The ref-backed timer is stable; this only needs to bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const activeKey = visible.some(({ node }) => node.key === focusedKey)
    ? focusedKey
    : visible.find(({ node }) => selectedSet.has(node.key))?.node.key ?? visible[0]?.node.key

  function focusNode(key: Key | undefined) {
    if (key === undefined) return
    setFocusedKey(key)
    refs.current.get(key)?.focus()
  }

  function toggleExpand(node: TreeNode, isLeaf: boolean) {
    if (isLeaf || disabled || node.disabled) return
    const nextExpanded = !expandedSet.has(node.key)
    const nextKeys = nextExpanded ? [...expanded, node.key] : expanded.filter((key) => key !== node.key)
    if (expandedKeys === undefined) setInternalExpanded(nextKeys)
    onExpand?.(nextKeys, { expanded: nextExpanded, node })

    if (
      nextExpanded &&
      loadData &&
      !node.children?.length &&
      !loadedKeys.has(node.key) &&
      !loadingKeys.has(node.key)
    ) {
      setLoadingKeys((current) => new Set(current).add(node.key))
      void loadData(node)
        .then(() => {
          setLoadedKeys((current) => new Set(current).add(node.key))
        })
        .catch(() => {
          // The parent owns the error state. Leaving the key unloaded lets the
          // next expand retry the request.
        })
        .finally(() => {
          setLoadingKeys((current) => {
            const next = new Set(current)
            next.delete(node.key)
            return next
          })
        })
    }
  }

  function selectNode(node: TreeNode) {
    if (disabled || node.disabled || node.selectable === false) return
    const isSelected = selectedSet.has(node.key)
    const nextSelected = multiple
      ? isSelected
        ? selected.filter((key) => key !== node.key)
        : [...selected, node.key]
      : isSelected
        ? []
        : [node.key]
    if (selectedKeys === undefined) setInternalSelected(nextSelected)
    onSelect?.(nextSelected, { selected: !isSelected, node })
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>, flat: FlatNode, index: number) {
    if (
      flat.node.menu &&
      onNodeMenu &&
      (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
    ) {
      event.preventDefault()
      const element = refs.current.get(flat.node.key)
      const rect = element?.getBoundingClientRect()
      onNodeMenu(flat.node, {
        x: rect?.left ?? 0,
        y: rect?.bottom ?? 0,
        element: element ?? null,
      })
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const target = event.key === 'Home'
        ? visible[0]
        : event.key === 'End'
          ? visible[visible.length - 1]
          : visible[index + (event.key === 'ArrowDown' ? 1 : -1)]
      focusNode(target?.node.key)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (!flat.isLeaf && !expandedSet.has(flat.node.key)) {
        toggleExpand(flat.node, flat.isLeaf)
      } else {
        const child = visible.slice(index + 1).find((entry) => entry.parentKey === flat.node.key)
        focusNode(child?.node.key)
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (!flat.isLeaf && expandedSet.has(flat.node.key)) {
        toggleExpand(flat.node, flat.isLeaf)
      } else {
        focusNode(flat.parentKey)
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectNode(flat.node)
    }
  }

  function dragStart(event: React.DragEvent<HTMLDivElement>, node: TreeNode): void {
    if (!reorder || !reorder.canDrag(node)) return
    // The menu trigger and expander own their press; dragging them would
    // hijack a click.
    if (
      event.target instanceof Element
      && event.target.closest('button, a, input, [role="button"]') !== null
    ) return
    clearLongPress()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-icode-tree', String(node.key))
    setDragKey(node.key)
    setDropHint(null)
  }

  function dragOver(event: React.DragEvent<HTMLDivElement>, node: TreeNode): void {
    if (!reorder || dragKey === null || dragKey === node.key) return
    const source = nodeMap.get(dragKey)
    if (source === undefined || !reorder.canDrop(source, node)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const after = event.clientY > rect.top + rect.height / 2
    setDropHint((current) => (
      current?.key === node.key && current.after === after ? current : { key: node.key, after }
    ))
  }

  function dragLeave(_event: React.DragEvent<HTMLDivElement>, node: TreeNode): void {
    setDropHint((current) => (current?.key === node.key ? null : current))
  }

  function drop(event: React.DragEvent<HTMLDivElement>, node: TreeNode): void {
    if (reorder === undefined) return
    event.preventDefault()
    const source = dragKey === null ? undefined : nodeMap.get(dragKey)
    if (source !== undefined && source.key !== node.key && reorder.canDrop(source, node)) {
      const rect = event.currentTarget.getBoundingClientRect()
      reorder.onDrop(source, node, event.clientY > rect.top + rect.height / 2)
    }
    setDragKey(null)
    setDropHint(null)
  }

  function dragEnd(): void {
    setDragKey(null)
    setDropHint(null)
  }

  return (
    <div role="tree" aria-label={ariaLabel} className={className}>
      {visible.map((flat, index) => {
        const { node, level, isLeaf } = flat
        const isExpanded = expandedSet.has(node.key)
        const isSelected = selectedSet.has(node.key)
        const isDisabled = disabled || node.disabled
        const loading = loadingKeys.has(node.key)
        return (
          <div
            key={node.key}
            ref={(element) => {
              if (element) refs.current.set(node.key, element)
              else refs.current.delete(node.key)
            }}
            role="treeitem"
            aria-level={level + 1}
            aria-expanded={isLeaf ? undefined : isExpanded}
            aria-label={node.ariaLabel}
            aria-selected={node.selectable === false ? undefined : isSelected}
            aria-disabled={isDisabled || undefined}
            data-selected={isSelected ? 'true' : undefined}
            data-node-kind={node.kind}
            data-multiline={node.multiline === true ? 'true' : undefined}
            tabIndex={activeKey === node.key ? 0 : -1}
            className={`tree-row flex items-center gap-1 rounded-[3px] pr-1.5 text-[12px] outline-none transition-colors active:bg-panel-raised focus-visible:ring-1 focus-visible:ring-accent ${isDisabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'} ${isSelected ? 'bg-panel-raised text-ink' : 'text-ink hover:bg-panel-raised/70'} ${dragKey === node.key ? 'opacity-50' : ''} ${blockNode ? 'w-full' : ''}`}
            style={{
              paddingLeft: `calc(var(--sidebar-tree-base, 8px) + ${level} * var(--sidebar-tree-indent, 12px))`,
              ...(dropHint?.key === node.key
                ? { boxShadow: `inset 0 ${dropHint.after ? '-2px' : '2px'} 0 var(--ic-accent)` }
                : {}),
            }}
            draggable={reorder?.canDrag(node) === true}
            onDragStart={(event) => dragStart(event, node)}
            onDragEnd={dragEnd}
            onDragOver={(event) => dragOver(event, node)}
            onDragLeave={(event) => dragLeave(event, node)}
            onDrop={(event) => drop(event, node)}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false
                return
              }
              selectNode(node)
              if (toggleOnRowClick && !isLeaf) toggleExpand(node, isLeaf)
            }}
            onFocus={() => setFocusedKey(node.key)}
            onKeyDown={(event) => handleKeyDown(event, flat, index)}
            onContextMenu={(event) => {
              if (!node.menu || !onNodeMenu) return
              event.preventDefault()
              if (longPressOpened.current) {
                longPressOpened.current = false
                return
              }
              clearLongPress()
              onNodeMenu(node, {
                x: event.clientX,
                y: event.clientY,
                element: event.currentTarget,
              })
            }}
            onPointerDown={(event) => startLongPress(event, node)}
            onPointerMove={moveLongPress}
            onPointerUp={clearLongPress}
            onPointerCancel={clearLongPress}
            onPointerLeave={clearLongPress}
          >
            {level > 0
              ? Array.from({ length: level }, (_, index) => (
                  <span
                    key={`guide-${String(index)}`}
                    aria-hidden="true"
                    className="tree-row-guide"
                    style={{
                      left: `calc(var(--sidebar-tree-base, 8px) + ${index} * var(--sidebar-tree-indent, 12px) + 8px)`,
                    }}
                  />
                ))
              : null}
            <span
              role="button"
              aria-hidden="true"
              className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center after:absolute after:-inset-2 after:content-[''] sm:after:-inset-1"
              onClick={(event) => {
                event.stopPropagation()
                toggleExpand(node, isLeaf)
              }}
            >
              {switcherIcon
                ? switcherIcon({ expanded: isExpanded, isLeaf, loading })
                : <DefaultSwitcher expanded={isExpanded} isLeaf={isLeaf} loading={loading} />}
            </span>
            {showIcon && node.icon ? (
              <span className={`tree-node-icon inline-flex shrink-0 items-center transition-colors ${isSelected ? 'text-accent' : 'text-muted'}`}>
                {node.icon}
              </span>
            ) : null}
            <span className="min-w-0 flex-1">
              {titleRender ? titleRender(node) : node.title}
            </span>
            {node.menu && onNodeMenu ? (
              <button
                type="button"
                tabIndex={isSelected ? 0 : -1}
                aria-label={t('Actions for {label}', { label: node.menuLabel ?? 'item' })}
                aria-haspopup="menu"
                aria-expanded={activeMenuKey === node.key || undefined}
                className="tree-row-menu inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={(event) => {
                  event.stopPropagation()
                  const element = event.currentTarget
                  const rect = element.getBoundingClientRect()
                  onNodeMenu(node, {
                    x: rect.left,
                    y: rect.bottom + 4,
                    element,
                  })
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
                }}
              >
                <TreeMenuIcon />
              </button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

function TreeMenuIcon() {
  return (
    <svg
      className="h-3 w-3"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </svg>
  )
}
