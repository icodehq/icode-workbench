/**
 * Clipboard helpers shared by chat actions. The desktop shell exposes its own
 * clipboard bridge; browsers fall back to the async Clipboard API.
 */

export const CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH = 256 * 1024

function shellPlatform(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const platform = (window as unknown as {
    icodeShell?: { platform?: string }
  }).icodeShell?.platform
  return typeof platform === 'string' ? platform : undefined
}

export function isWindowsPlatform(): boolean {
  const platform = shellPlatform()
  if (platform !== undefined) return platform === 'win32' || platform === 'windows'
  if (typeof navigator === 'undefined') return false
  const navigatorPlatform = (navigator as Navigator & { platform?: string }).platform ?? ''
  if (/win/iu.test(navigatorPlatform)) return true
  return /windows/iu.test(navigator.userAgent ?? '')
}

export function isMacPlatform(): boolean {
  const platform = shellPlatform()
  if (platform !== undefined) return platform === 'darwin' || platform === 'mac'
  if (typeof navigator === 'undefined') return false
  const navigatorPlatform = (navigator as Navigator & { platform?: string }).platform ?? ''
  return /mac|iphone|ipad|ipod/iu.test(navigatorPlatform)
    || /mac os|macintosh/iu.test(navigator.userAgent ?? '')
}

/** Code pasted into Windows shells is safer with CRLF line endings. */
export function toCodeClipboardText(
  text: string,
  isWindows = isWindowsPlatform(),
): string {
  return isWindows && text.length <= CODE_CLIPBOARD_LINE_ENDING_MAX_LENGTH
    ? text.replace(/\r?\n/gu, '\r\n')
    : text
}

export function copyShortcutLabel(): string {
  return isMacPlatform() ? '⌘C' : 'Ctrl+C'
}

interface ShellClipboard {
  writeText?: (text: string) => Promise<boolean>
}

function shellClipboard(): ShellClipboard | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as {
    icodeShell?: { clipboard?: ShellClipboard }
  }).icodeShell?.clipboard
}

export interface WriteClipboardOptions {
  /** Normalize line endings for shell/terminal pasting. */
  code?: boolean
}

/** Writes text through the desktop shell when present, otherwise the Clipboard API. */
export async function writeClipboardText(
  text: string,
  options: WriteClipboardOptions = {},
): Promise<void> {
  const value = options.code === true ? toCodeClipboardText(text) : text
  const shell = shellClipboard()
  if (shell?.writeText !== undefined) {
    const ok = await shell.writeText(value)
    if (ok === false) throw new Error('The clipboard rejected the write.')
    return
  }
  if (
    typeof navigator === 'undefined'
    || navigator.clipboard === undefined
    || typeof navigator.clipboard.writeText !== 'function'
  ) {
    throw new Error('The clipboard is unavailable.')
  }
  await navigator.clipboard.writeText(value)
}
