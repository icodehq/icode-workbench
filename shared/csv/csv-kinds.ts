/** CSV/TSV viewer kinds shared by the desktop renderer and previews. */

export type CsvDelimiterChoice = 'auto' | 'comma' | 'semicolon' | 'tab'

function extensionOf(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const base = path.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** True for the delimited-text formats the table viewer opens. */
export function isCsvPath(path: string): boolean {
  const extension = extensionOf(path)
  return extension === 'csv' || extension === 'tsv'
}

/** The fixed delimiter for a selected choice; `auto` uses the detected one. */
export function delimiterForChoice(choice: CsvDelimiterChoice, detected: string): string {
  switch (choice) {
    case 'comma':
      return ','
    case 'semicolon':
      return ';'
    case 'tab':
      return '\t'
    default:
      return detected
  }
}
