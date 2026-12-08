import { useId, useState, type ReactNode } from 'react'

export interface TabItem {
  key: string
  label: ReactNode
  children?: ReactNode
  disabled?: boolean
}

export interface TabsProps {
  items: TabItem[]
  activeKey?: string
  defaultActiveKey?: string
  onChange?: (key: string) => void
  ariaLabel?: string
  className?: string
}

export function Tabs({ items, activeKey, defaultActiveKey, onChange, ariaLabel, className = '' }: TabsProps) {
  const id = useId()
  const [internal, setInternal] = useState(defaultActiveKey ?? items[0]?.key)
  const current = activeKey ?? internal
  const active = items.find((item) => item.key === current && !item.disabled) ?? items.find((item) => !item.disabled)

  function select(key: string) {
    if (activeKey === undefined) setInternal(key)
    onChange?.(key)
  }

  function moveFocus(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const enabled = items.map((item, itemIndex) => ({ item, itemIndex })).filter(({ item }) => !item.disabled)
    const position = enabled.findIndex(({ itemIndex }) => itemIndex === index)
    const next = enabled[
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? enabled.length - 1
          : (position + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length
    ]
    if (!next) return
    select(next.item.key)
    document.getElementById(`${id}-tab-${next.item.key}`)?.focus()
  }

  return (
    <div className={className}>
      <div role="tablist" aria-label={ariaLabel} className="flex items-stretch gap-1 border-b border-line">
        {items.map((item, index) => {
          const isActive = item.key === active?.key
          return (
            <button
              key={item.key}
              id={`${id}-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={`${id}-panel-${item.key}`}
              tabIndex={isActive ? 0 : -1}
              disabled={item.disabled}
              className={`inline-flex h-11 items-center border-b-2 px-3 text-[12px] transition-colors active:bg-panel-raised/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-55 sm:h-10 ${isActive ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}
              onClick={() => select(item.key)}
              onKeyDown={(event) => moveFocus(event, index)}
            >
              {item.label}
            </button>
          )
        })}
      </div>
      {active?.children !== undefined ? (
        <div
          id={`${id}-panel-${active.key}`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${active.key}`}
          className="min-h-0"
        >
          {active.children}
        </div>
      ) : null}
    </div>
  )
}
