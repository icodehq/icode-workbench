import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Key,
  type ReactNode,
} from 'react'

export interface TreeNode {
  key: Key
  title: ReactNode
  children?: TreeNode[]
  isLeaf?: boolean
  disabled?: boolean
  selectable?: boolean
  icon?: ReactNode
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
  switcherIcon?: (props: { expanded: boolean; isLeaf: boolean; loading: boolean }) => ReactNode
  blockNode?: boolean
  showIcon?: boolean
  multiple?: boolean
  disabled?: boolean
  className?: string
  ariaLabel?: string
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
  switcherIcon,
  blockNode = false,
  showIcon = false,
  multiple = false,
  disabled = false,
  className = '',
  ariaLabel,
}: TreeProps) {
  const [internalExpanded, setInternalExpanded] = useState<Key[]>(defaultExpandedKeys)
  const [internalSelected, setInternalSelected] = useState<Key[]>(defaultSelectedKeys)
  const [focusedKey, setFocusedKey] = useState<Key | undefined>(undefined)
  const [loadingKeys, setLoadingKeys] = useState<Set<Key>>(() => new Set())
  const [loadedKeys, setLoadedKeys] = useState<Set<Key>>(() => new Set())
  const refs = useRef(new Map<Key, HTMLDivElement>())

  const expanded = expandedKeys ?? internalExpanded
  const selected = selectedKeys ?? internalSelected
  const expandedSet = useMemo(() => new Set(expanded), [expanded])
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const visible = useMemo(() => flattenNodes(treeData, expandedSet), [treeData, expandedSet])
  const selectedKey = selected.length === 1 ? selected[0] : undefined

  useEffect(() => {
    if (selectedKey === undefined) return
    const element = refs.current.get(selectedKey)
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedKey])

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
            aria-selected={node.selectable === false ? undefined : isSelected}
            aria-disabled={isDisabled || undefined}
            tabIndex={activeKey === node.key ? 0 : -1}
            className={`flex min-h-11 items-center gap-1 rounded-[3px] pr-1.5 text-[12px] outline-none transition-colors active:bg-panel-raised focus-visible:ring-1 focus-visible:ring-accent sm:min-h-9 ${isDisabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'} ${isSelected ? 'bg-panel-raised text-ink' : 'text-ink hover:bg-panel-raised/70'} ${blockNode ? 'w-full' : ''}`}
            style={{ paddingLeft: 8 + level * 14 }}
            onClick={() => selectNode(node)}
            onFocus={() => setFocusedKey(node.key)}
            onKeyDown={(event) => handleKeyDown(event, flat, index)}
          >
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
              <span className={`inline-flex shrink-0 items-center transition-colors ${isSelected ? 'text-accent' : 'text-muted'}`}>
                {node.icon}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 truncate">
              {titleRender ? titleRender(node) : node.title}
            </span>
          </div>
        )
      })}
    </div>
  )
}
