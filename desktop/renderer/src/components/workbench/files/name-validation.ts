/**
 * Client-side name checks for inline create/rename. The host remains
 * authoritative; these are the rules every supported host agrees on.
 */
import { translate as tr } from '../../../i18n'

export type NameCheck = {
  error: string | null
  warning: string | null
}

export function checkEntryName(
  value: string,
  options: { siblings: readonly string[]; previousName?: string } = { siblings: [] },
): NameCheck {
  if (value.length === 0) return { error: tr('A name is required.'), warning: null }
  if (value.trim().length === 0) {
    return { error: tr('A name cannot be only whitespace.'), warning: null }
  }
  if (value.includes('/') || value.includes('\\')) {
    return { error: tr('Use a name without / or \\ characters.'), warning: null }
  }
  if (value === '.' || value === '..') {
    return { error: tr('That name is not valid.'), warning: null }
  }
  if (value.includes('\u0000')) return { error: tr('That name is not valid.'), warning: null }

  if (options.siblings.some((sibling) => sibling === value && sibling !== options.previousName)) {
    return { error: tr('"{value}" already exists.', { value }), warning: null }
  }

  if (/^\s|\s$/u.test(value)) {
    return { error: null, warning: tr('Leading or trailing spaces may be confusing.') }
  }
  return { error: null, warning: null }
}

/** File renames select the basename and leave the extension untouched. */
export function nameSelectionRange(name: string, isDirectory: boolean): [number, number] {
  if (isDirectory) return [0, name.length]
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return [0, name.length]
  return [0, dot]
}
