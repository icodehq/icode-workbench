import { Children, isValidElement, type ReactNode } from 'react'

/**
 * The option model behind the Select.
 *
 * Callers keep writing plain `<option>` / `<optgroup>` children, the shape the
 * rest of the form code already uses; this module normalizes them once, filters
 * them for search, and flattens them for keyboard navigation. It is also what
 * makes the behaviour testable without a DOM.
 */
export type SelectOptionData = {
  value: string
  label: ReactNode
  /** Plain text for filtering and for the closed trigger. */
  text: string
  disabled: boolean
  /** `data-*` attributes from the option, forwarded to the popup row. */
  data: Record<string, string>
}

export type SelectGroupData = {
  label: ReactNode
  text: string
  options: SelectOptionData[]
}

export type SelectEntry = SelectOptionData | SelectGroupData

export type IndexedOption = { option: SelectOptionData; index: number }

export type RenderEntry =
  | ({ kind: 'option' } & IndexedOption)
  | {
      kind: 'group'
      label: ReactNode
      text: string
      options: IndexedOption[]
    }

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return ''
}

function toOption(props: Record<string, unknown> & { children?: ReactNode }): SelectOptionData {
  const raw = props.value
  const value = raw === undefined || raw === null ? '' : String(raw)
  const label = props.children
  const text = textOf(label) || value
  const data: Record<string, string> = {}
  for (const [key, entry] of Object.entries(props)) {
    if (key.startsWith('data-') && typeof entry === 'string') data[key] = entry
  }
  return { value, label, text, disabled: props.disabled === true, data }
}

function optionsFromChildren(children: ReactNode): SelectOptionData[] {
  const options: SelectOptionData[] = []
  Children.forEach(children, (child) => {
    if (!isValidElement(child) || child.type !== 'option') return
    options.push(toOption(child.props as Record<string, unknown> & { children?: ReactNode }))
  })
  return options
}

/** Read `<option>` and `<optgroup>` children into the option model. */
export function parseSelectChildren(children: ReactNode): SelectEntry[] {
  const entries: SelectEntry[] = []
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return
    const props = child.props as Record<string, unknown> & { children?: ReactNode }
    if (child.type === 'optgroup') {
      const label = props.label as ReactNode
      entries.push({
        label,
        text: textOf(label),
        options: optionsFromChildren(props.children)
      })
      return
    }
    if (child.type === 'option') entries.push(toOption(props))
  })
  return entries
}

/**
 * Substring search over the option text and value, case-insensitive. A group's
 * own label matching keeps all of its options; empty groups disappear.
 */
export function filterSelectEntries(entries: SelectEntry[], query: string): SelectEntry[] {
  const search = query.trim().toLocaleLowerCase()
  if (search.length === 0) return entries
  const matches = (option: SelectOptionData): boolean =>
    option.text.toLocaleLowerCase().includes(search) ||
    option.value.toLocaleLowerCase().includes(search)

  const filtered: SelectEntry[] = []
  for (const entry of entries) {
    if ('options' in entry) {
      const groupMatches = entry.text.toLocaleLowerCase().includes(search)
      const options = groupMatches ? entry.options : entry.options.filter(matches)
      if (options.length > 0) filtered.push({ ...entry, options })
      continue
    }
    if (matches(entry)) filtered.push(entry)
  }
  return filtered
}

/** Assign each visible option its index in the flattened keyboard order. */
export function toRenderEntries(entries: SelectEntry[]): RenderEntry[] {
  const rendered: RenderEntry[] = []
  let index = 0
  for (const entry of entries) {
    if ('options' in entry) {
      rendered.push({
        kind: 'group',
        label: entry.label,
        text: entry.text,
        options: entry.options.map((option) => ({ option, index: index++ }))
      })
      continue
    }
    rendered.push({ kind: 'option', option: entry, index: index++ })
  }
  return rendered
}

/** The option order the keyboard walks, ignoring group headings. */
export function flattenRenderEntries(entries: RenderEntry[]): SelectOptionData[] {
  const options: SelectOptionData[] = []
  for (const entry of entries) {
    if (entry.kind === 'group') {
      for (const item of entry.options) options.push(item.option)
    } else {
      options.push(entry.option)
    }
  }
  return options
}

/** Every option, groups flattened, regardless of the current search. */
export function flattenSelectEntries(entries: SelectEntry[]): SelectOptionData[] {
  const options: SelectOptionData[] = []
  for (const entry of entries) {
    if ('options' in entry) options.push(...entry.options)
    else options.push(entry)
  }
  return options
}

export function firstEnabledIndex(options: SelectOptionData[]): number {
  return options.findIndex((option) => !option.disabled)
}

export function lastEnabledIndex(options: SelectOptionData[]): number {
  for (let index = options.length - 1; index >= 0; index -= 1) {
    const option = options[index]
    if (option !== undefined && !option.disabled) return index
  }
  return -1
}

/** The next enabled neighbour; disabled options are skipped, ends clamp. */
export function nextEnabledIndex(
  options: SelectOptionData[],
  current: number,
  offset: 1 | -1
): number {
  if (options.length === 0) return -1
  let index = current
  for (let step = 0; step < options.length; step += 1) {
    index += offset
    if (index < 0 || index >= options.length) return current
    const option = options[index]
    if (option !== undefined && !option.disabled) return index
  }
  return current
}
