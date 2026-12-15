export interface ShellCopiedClipboardFile {
  name: string
  mime: string
  size: number
  dataBase64?: string
  error?: 'too-large' | 'unreadable'
}

type ShellCopiedFilesReader = () => Promise<ShellCopiedClipboardFile[]>

/** Native clipboard file reader exposed by the Electron preload, absent in browsers. */
export function shellCopiedFilesReader(): ShellCopiedFilesReader | null {
  if (typeof window === 'undefined') return null
  const clipboard = (window as unknown as {
    icodeShell?: {
      clipboard?: {
        readCopiedFiles?: () => Promise<ShellCopiedClipboardFile[]>
      }
    }
  }).icodeShell?.clipboard
  const read = clipboard?.readCopiedFiles
  if (typeof read !== 'function') return null
  return () => read.call(clipboard)
}

export function copiedClipboardFileToFile(entry: ShellCopiedClipboardFile): File | null {
  if (typeof entry.dataBase64 !== 'string') return null
  try {
    const binary = atob(entry.dataBase64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return new File([bytes], entry.name || 'file', {
      type: entry.mime || 'application/octet-stream',
    })
  } catch {
    return null
  }
}

export function copiedClipboardFileError(entry: ShellCopiedClipboardFile): string {
  const name = entry.name || 'The file'
  if (entry.error === 'too-large') return `${name} is too large to attach (max 8 MB).`
  return `${name} could not be read.`
}

function lastPathSegment(value: string): string {
  return value.split(/[\\/]/u).pop() ?? value
}

function labelledFileName(line: string): string {
  let value = line.trim()
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      value = value.slice(1, -1).trim()
    }
  }
  if (value.startsWith('file://')) {
    try {
      return lastPathSegment(decodeURIComponent(value.replace(/^file:\/\/[^/]*/u, '')))
    } catch {
      return value
    }
  }
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(value) ? lastPathSegment(value) : value
}

function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** Treat one filename/path/file URL per copied file as attachment labels, not prompt text. */
export function textOnlyLabelsCopiedFiles(text: string, fileNames: readonly string[]): boolean {
  if (fileNames.length === 0) return false
  const names = fileNames.map((name) => lastPathSegment(name)).sort()
  const labels = text
    .trim()
    .split(/\r\n|\r|\n/u)
    .map((line) => labelledFileName(line))
    .sort()
  if (labels.length !== names.length) return false
  if (labels.every((label, index) => label === names[index])) return true
  // Explorer can copy the display name when the extension is hidden.
  const stems = names.map((name) => withoutExtension(name)).sort()
  return labels.every((label, index) => label === stems[index])
}

export function copiedFilesLabelOnly(text: string, fileNames: readonly string[]): boolean {
  return text.trim() === '' || textOnlyLabelsCopiedFiles(text, fileNames)
}
