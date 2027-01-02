import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'
import type { BranchInfo } from '@shared/client/api/branches'
import { useT } from '@shared/i18n'
import { Input } from '@shared/ui'
import { Check, ChevronDown } from '@shared/ui/icons'
import {
  branchRefValue,
  groupBranchRefs,
  isDefaultBranchRef,
  MAX_VISIBLE_BRANCHES,
} from '../branch-refs'

export interface BranchRefPickerProps {
  branches: readonly BranchInfo[]
  value: BranchInfo | null
  defaultBranch: string
  loading: boolean
  disabled?: boolean
  /** Accessible label for the picker trigger and list (defaults to "Base ref"). */
  ariaLabel?: string
  onChange: (branch: BranchInfo) => void
}

export function BranchRefPicker({
  branches,
  value,
  defaultBranch,
  loading,
  disabled = false,
  ariaLabel,
  onChange,
}: BranchRefPickerProps) {
  const t = useT()
  const label = ariaLabel ?? t('Base ref')
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)

  const result = useMemo(
    () => groupBranchRefs(branches, defaultBranch, query),
    [branches, defaultBranch, query],
  )
  const options = useMemo(
    () => result.groups.flatMap((group) => group.branches),
    [result],
  )

  useEffect(() => {
    if (!open) return
    searchRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const element = listRef.current?.querySelector<HTMLElement>(
      `[data-branch-index="${String(active)}"]`,
    )
    element?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  useEffect(() => {
    if (disabled || loading || branches.length === 0) setOpen(false)
  }, [branches.length, disabled, loading])

  const selectedValue = value === null ? '' : branchRefValue(value)
  const buttonDisabled = disabled || loading || branches.length === 0

  function openPicker(): void {
    if (buttonDisabled) return
    const all = groupBranchRefs(branches, defaultBranch, '').groups
      .flatMap((group) => group.branches)
    const index = value === null
      ? 0
      : all.findIndex((branch) => branchRefValue(branch) === selectedValue)
    setQuery('')
    setActive(index < 0 ? 0 : index)
    setOpen(true)
  }

  function closePicker(refocus = true): void {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }

  function choose(branch: BranchInfo): void {
    onChange(branch)
    closePicker()
  }

  function move(delta: number): void {
    if (options.length === 0) return
    setActive((current) => Math.max(0, Math.min(options.length - 1, current + delta)))
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      move(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      move(-1)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      setActive(0)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      setActive(Math.max(0, options.length - 1))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const branch = options[active]
      if (branch !== undefined) choose(branch)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePicker()
    }
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>): void {
    if (!open) return
    const next = event.relatedTarget as Node | null
    if (next === null || !event.currentTarget.contains(next)) setOpen(false)
  }

  return (
    <div ref={rootRef} onBlur={handleBlur}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listId : undefined}
        aria-label={label}
        disabled={buttonDisabled}
        className={`flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-canvas px-2.5 text-left text-[12px] text-ink outline-none transition-[border-color,box-shadow] duration-150 focus:border-accent focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-55 ${
          open ? 'border-accent ring-2 ring-accent/25' : 'border-line'
        }`}
        onClick={() => {
          if (open) closePicker(false)
          else openPicker()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            closePicker()
            return
          }
          if (!open && (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            openPicker()
          }
        }}
      >
        <span className="flex min-w-0 items-center gap-2">
          {value !== null ? (
            <>
              <span className="truncate font-mono text-[11.5px]">{value.name}</span>
              {isDefaultBranchRef(value, defaultBranch) ? (
                <span className="shrink-0 rounded bg-panel-raised px-1 py-0.5 text-[9.5px] font-medium uppercase tracking-wide text-muted">
                  {t('Default')}
                </span>
              ) : null}
            </>
          ) : (
            <span className="truncate text-muted">
              {loading ? t('Loading branches…') : t('Choose a branch')}
            </span>
          )}
        </span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open ? (
        <div className="mt-1.5 rounded-md border border-line bg-panel p-1.5 shadow-panel">
          <Input
            ref={searchRef}
            size="small"
            value={query}
            placeholder={t('Search branches')}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-label={t('Search branches')}
            aria-controls={listId}
            aria-activedescendant={
              options[active] === undefined ? undefined : `${listId}-${String(active)}`
            }
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            className="mt-1.5 max-h-[240px] overflow-y-auto"
          >
            {options.length === 0 ? (
              <p className="px-2 py-3 text-[11px] text-muted">{t('No matching branches.')}</p>
            ) : (
              result.groups.map((group) => (
                <div
                  key={group.kind}
                  role="group"
                  aria-label={group.kind === 'local' ? t('Local') : t('Remote')}
                >
                  <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
                    {group.kind === 'local' ? t('Local') : t('Remote')}
                  </div>
                  {group.branches.map((branch) => {
                    const index = options.indexOf(branch)
                    const selected = branchRefValue(branch) === selectedValue
                    return (
                      <button
                        key={branch.fullName}
                        id={`${listId}-${String(index)}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={-1}
                        data-branch-index={index}
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] ${
                          index === active
                            ? 'bg-accent/15 text-ink'
                            : 'text-muted hover:bg-panel-raised hover:text-ink'
                        }`}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActive(index)}
                        onClick={() => choose(branch)}
                      >
                        <span className="flex h-3 w-3 shrink-0 items-center justify-center text-accent">
                          {selected ? <Check className="h-3 w-3" /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                          {branch.name}
                        </span>
                        {isDefaultBranchRef(branch, defaultBranch) ? (
                          <span className="shrink-0 rounded bg-panel-raised px-1 py-0.5 text-[9.5px] font-medium uppercase tracking-wide text-muted">
                            {t('Default')}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
          {result.limited ? (
            <p className="px-2 pb-1 pt-2 text-[10px] leading-snug text-muted">
              {t('Showing first {count} branches. Keep typing to narrow the list.', {
                count: MAX_VISIBLE_BRANCHES,
              })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
