import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { menuPosition } from '../../context-menu-position'
import { useT } from '../../../i18n/use-i18n'
import { cn } from '../../../lib/class-names'
import { holdOverlay } from '../../../lib/overlay-layer'
import { CONTROL_BASE, CONTROL_SIZE, type ControlSize } from '../control'
import { overlayRoot } from '../overlay-root'
import {
  filterSelectEntries,
  firstEnabledIndex,
  flattenRenderEntries,
  flattenSelectEntries,
  lastEnabledIndex,
  nextEnabledIndex,
  parseSelectChildren,
  toRenderEntries,
  type SelectOptionData
} from './select-data'

type SelectProps = {
  value?: string
  onChange?: (value: string) => void
  /** `<option>` and `<optgroup>` children, as a native select takes them. */
  children?: ReactNode
  placeholder?: string
  disabled?: boolean
  size?: ControlSize
  /**
   * Type to filter while the list is open. Off by default, like Ant's single
   * select; turn it on for lists long enough that scanning is a chore.
   */
  showSearch?: boolean
  /** Shown when search matches nothing. */
  emptyText?: ReactNode
  className?: string
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  'aria-invalid'?: boolean
  'data-testid'?: string
}

/**
 * A single-select combobox in the Ant/rc-select shape.
 *
 * The visible input is the ARIA combobox: it owns focus, the keyboard and the
 * current search text. Options are normalized from `<option>`/`<optgroup>`
 * children, filtered by substring, and drawn in a portaled listbox above the
 * window — so the opened list is ours, not the OS menu a native select shows,
 * and it can carry search, group headings, disabled rows and data attributes.
 *
 * Supports the single-select interactions the app needs: arrows/Home/End/Enter,
 * Escape, Tab-to-close, prefix type-ahead when search is off, and search when
 * it is on. Multi-select, tags and virtualization are intentionally out of
 * scope for this pass.
 */
export function Select({
  value = '',
  onChange,
  children,
  placeholder,
  disabled = false,
  size = 'sm',
  showSearch = false,
  emptyText,
  className,
  id,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  'data-testid': testId
}: SelectProps): React.JSX.Element {
  const t = useT()
  const baseId = useId()
  const listId = `${baseId}-listbox`
  const inputRef = useRef<HTMLInputElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLDivElement>(null)
  const releaseOverlay = useRef<(() => void) | null>(null)
  const openRef = useRef(false)
  const composing = useRef(false)
  const typeahead = useRef({ text: '', at: 0 })
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0 })

  const entries = useMemo(() => parseSelectChildren(children), [children])
  const filtered = useMemo(() => filterSelectEntries(entries, search), [entries, search])
  const renderEntries = useMemo(() => toRenderEntries(filtered), [filtered])
  const flatOptions = useMemo(() => flattenRenderEntries(renderEntries), [renderEntries])
  const selected = useMemo(
    () => flattenSelectEntries(entries).find((option) => option.value === value) ?? null,
    [entries, value]
  )

  const searching = open && showSearch
  const inputValue = searching ? search : (selected?.text ?? '')
  // While searching, keep the selection visible as the placeholder until the
  // first keystroke; an empty search then reads as "the current value".
  const inputPlaceholder =
    searching && selected !== null ? selected.text : placeholder

  const optionId = (index: number): string => `${baseId}-option-${index}`

  const defaultActive = (): number => {
    const selectedIndex = flatOptions.findIndex(
      (option) => option.value === value && !option.disabled
    )
    return selectedIndex >= 0 ? selectedIndex : firstEnabledIndex(flatOptions)
  }

  const openList = (initial?: number): void => {
    if (disabled || openRef.current) return
    openRef.current = true
    const input = inputRef.current
    if (input !== null) {
      const rect = input.getBoundingClientRect()
      setPosition({ left: rect.left, top: rect.bottom + 4, width: rect.width })
    }
    setOpen(true)
    setActiveIndex(initial ?? defaultActive())
    releaseOverlay.current = holdOverlay()
  }

  const closeList = (): void => {
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    setSearch('')
    setActiveIndex(-1)
    releaseOverlay.current?.()
    releaseOverlay.current = null
  }

  const choose = (option: SelectOptionData): void => {
    if (option.disabled) return
    onChange?.(option.value)
    closeList()
    inputRef.current?.focus({ preventScroll: true })
  }

  const applySearch = (next: string): void => {
    setSearch(next)
    const options = flattenRenderEntries(toRenderEntries(filterSelectEntries(entries, next)))
    setActiveIndex(firstEnabledIndex(options))
  }

  /** Prefix type-ahead: accumulate keystrokes, cycle through matches. */
  const typeaheadMatch = (key: string): void => {
    const now = Date.now()
    const state = typeahead.current
    state.text = now - state.at <= 500 ? state.text + key : key
    state.at = now
    const query = state.text.toLocaleLowerCase()
    const start = activeIndex >= 0 ? activeIndex + 1 : 0
    let match = -1
    for (let step = 0; step < flatOptions.length; step += 1) {
      const index = (start + step) % flatOptions.length
      const option = flatOptions[index]
      if (
        option !== undefined &&
        !option.disabled &&
        option.text.toLocaleLowerCase().startsWith(query)
      ) {
        match = index
        break
      }
    }
    if (match >= 0) {
      if (!openRef.current) openList(match)
      else setActiveIndex(match)
    } else if (!openRef.current) {
      openList()
    }
  }

  const moveActive = (offset: 1 | -1): void => {
    setActiveIndex((current) => {
      if (current < 0) {
        return offset === 1 ? firstEnabledIndex(flatOptions) : lastEnabledIndex(flatOptions)
      }
      return nextEnabledIndex(flatOptions, current, offset)
    })
  }

  useEffect(() => {
    return () => {
      releaseOverlay.current?.()
      releaseOverlay.current = null
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (triggerRef.current?.contains(event.target) === true) return
      if (popupRef.current?.contains(event.target) === true) return
      closeList()
    }
    const onScroll = (event: Event): void => {
      if (event.target instanceof Node && popupRef.current?.contains(event.target) === true) {
        return
      }
      closeList()
    }
    const onResize = (): void => closeList()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const input = inputRef.current
    const popup = popupRef.current
    if (input === null || popup === null) return
    const rect = input.getBoundingClientRect()
    const next = menuPosition({
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: popup.offsetHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      anchor: rect,
      align: 'start',
      margin: 8,
      gap: 4
    })
    setPosition((previous) =>
      previous.left === next.left &&
      previous.top === next.top &&
      previous.width === rect.width
        ? previous
        : { left: next.left, top: next.top, width: rect.width }
    )
  }, [open, search, flatOptions.length])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    popupRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (disabled || composing.current) return
    const key = event.key

    if (key === 'Escape') {
      if (!openRef.current) return
      event.preventDefault()
      // The dialog below must not answer the same Escape.
      event.stopPropagation()
      closeList()
      return
    }
    if (key === 'Tab') {
      if (openRef.current) closeList()
      return
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      if (!openRef.current) openList()
      else moveActive(key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (openRef.current && key === 'Home') {
      event.preventDefault()
      setActiveIndex(firstEnabledIndex(flatOptions))
      return
    }
    if (openRef.current && key === 'End') {
      event.preventDefault()
      setActiveIndex(lastEnabledIndex(flatOptions))
      return
    }
    if (key === 'Enter') {
      // A select never submits the form; Enter opens or answers the list.
      event.preventDefault()
      if (!openRef.current) {
        openList()
        return
      }
      const active = flatOptions[activeIndex]
      if (active !== undefined && !active.disabled) choose(active)
      return
    }
    const printable = key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey

    if (key === ' ') {
      if (showSearch) {
        if (!openRef.current) {
          event.preventDefault()
          openList()
        }
        return
      }
      event.preventDefault()
      if (!openRef.current) {
        openList()
        return
      }
      const active = flatOptions[activeIndex]
      if (active !== undefined && !active.disabled) choose(active)
      return
    }

    if (!printable) return
    if (showSearch) {
      if (openRef.current) return
      // Typing on a closed searchable select opens it with that first letter.
      event.preventDefault()
      openList()
      applySearch(key)
      return
    }
    event.preventDefault()
    typeaheadMatch(key)
  }

  const renderOption = (option: SelectOptionData, index: number): React.JSX.Element => {
    const isSelected = option.value === value
    const isActive = index === activeIndex
    return (
      <div
        key={option.value.length > 0 ? option.value : `option-${index}`}
        id={optionId(index)}
        role="option"
        aria-selected={isSelected}
        aria-disabled={option.disabled || undefined}
        data-index={index}
        {...option.data}
        data-value={option.value}
        className={cn(
          'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-[12px]',
          option.disabled
            ? 'cursor-not-allowed opacity-45'
            : isActive
              ? 'bg-muted text-foreground'
              : 'text-foreground hover:bg-muted'
        )}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => {
          if (!option.disabled) setActiveIndex(index)
        }}
        onClick={() => choose(option)}
      >
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
        {isSelected ? <Check size={12} className="shrink-0 text-accent" /> : null}
      </div>
    )
  }

  return (
    <div ref={triggerRef} className="relative w-full">
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        value={inputValue}
        readOnly={!showSearch || !open}
        disabled={disabled}
        placeholder={inputPlaceholder}
        autoComplete="off"
        spellCheck={false}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-autocomplete={showSearch ? 'list' : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        data-testid={testId}
        data-value={value}
        className={cn(
          CONTROL_BASE,
          CONTROL_SIZE[size],
          'pr-8 text-ellipsis',
          className
        )}
        onChange={(event) => applySearch(event.target.value)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onMouseDown={(event) => {
          if (disabled) return
          if (!openRef.current) {
            event.preventDefault()
            inputRef.current?.focus({ preventScroll: true })
            openList()
          } else if (!showSearch) {
            event.preventDefault()
          }
        }}
        onClick={() => {
          if (disabled) return
          inputRef.current?.focus({ preventScroll: true })
          if (!openRef.current) openList()
        }}
      />
      <ChevronDown
        size={13}
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none',
          open && 'rotate-180',
          disabled && 'opacity-60'
        )}
      />
      {open
        ? createPortal(
            <div
              ref={popupRef}
              id={listId}
              role="listbox"
              data-testid={testId === undefined ? undefined : `${testId}-popup`}
              className="icode-floating-surface fixed z-[130] overflow-y-auto overscroll-contain p-1 text-foreground"
              style={{
                left: position.left,
                top: position.top,
                width: position.width,
                maxWidth: 'calc(100vw - 16px)',
                maxHeight: 'min(320px, calc(100vh - 16px))'
              }}
            >
              {flatOptions.length === 0 ? (
                <div className="px-2 py-3 text-[12px] text-muted-foreground">
                  {emptyText ?? t('common.noResults')}
                </div>
              ) : null}
              {renderEntries.map((entry, entryIndex) =>
                entry.kind === 'group' ? (
                  <div key={`group-${entryIndex}`} role="group" aria-label={entry.text}>
                    <div className="px-2 pb-1 pt-2 text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                      {entry.label}
                    </div>
                    {entry.options.map(({ option, index }) => renderOption(option, index))}
                  </div>
                ) : (
                  renderOption(entry.option, entry.index)
                )
              )}
            </div>,
            overlayRoot()
          )
        : null}
    </div>
  )
}
