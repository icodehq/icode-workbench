import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Dialog, Input } from './components/ui'
import { useT } from './i18n'

export interface CommandAction {
  id: string
  label: string
  hint?: string
  run: () => void
}

interface CommandPaletteProps {
  open: boolean
  commands: CommandAction[]
  onClose: () => void
}

export function CommandPalette({ open, commands, onClose }: CommandPaletteProps) {
  const t = useT()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle === '') return commands
    return commands.filter((command) => command.label.toLowerCase().includes(needle))
  }, [commands, query])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
  }, [open])

  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(0, filtered.length - 1)))
  }, [filtered.length])

  useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  function run(command: CommandAction | undefined): void {
    if (command === undefined) return
    onClose()
    command.run()
  }

  return (
    <Dialog open={open} title={t('Commands')} onClose={onClose}>
      <div className="space-y-2">
        <Input
          autoFocus
          value={query}
          placeholder={t('Search or run a command')}
          aria-label={t('Search commands')}
          aria-controls={listId}
          aria-activedescendant={filtered[active] === undefined ? undefined : `command-${filtered[active].id}`}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActive((current) => Math.min(current + 1, filtered.length - 1))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((current) => Math.max(current - 1, 0))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              run(filtered[active])
            }
          }}
        />
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t('Commands')}
          className="max-h-[320px] overflow-y-auto rounded-md border border-line bg-panel-raised p-1"
        >
          {filtered.length === 0 ? (
            <p className="px-2 py-3 text-[11.5px] text-muted">{t('No matching commands.')}</p>
          ) : (
            filtered.map((command, index) => (
              <button
                key={command.id}
                id={`command-${command.id}`}
                data-index={index}
                type="button"
                role="option"
                aria-selected={index === active}
                onPointerMove={() => setActive(index)}
                onClick={() => run(command)}
                className={`flex w-full items-center gap-3 rounded px-2 py-1.5 text-left text-[12px] transition-colors ${
                  index === active ? 'bg-[var(--ic-selected)] text-ink' : 'text-muted hover:bg-panel hover:text-ink'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{command.label}</span>
                {command.hint !== undefined ? (
                  <kbd className="shrink-0 text-[9.5px] text-faint">{command.hint}</kbd>
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </Dialog>
  )
}
