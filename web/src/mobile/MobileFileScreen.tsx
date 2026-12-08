import { useEffect, useState } from 'react'
import { ApiError } from '@shared/client/api/client'
import { readFile } from '@shared/client/api/files'
import { Alert } from '../components/ui'
import { ChevronLeftIcon } from '../components/workbench/icons'
import { useT } from '../i18n'
import type { GitStatusArea } from '@shared/client/types/git'
import { pathParts, scopeForArea, scopeLabel } from './review-model'

interface MobileFileScreenProps {
  hostId: string
  worktreeId: string
  path: string
  oldPath?: string
  /** Absent for a clean file browsed outside the Changes review. */
  scope?: GitStatusArea
  onBack: () => void
  onOpenDiff?: () => void
}

export function MobileFileScreen({
  hostId,
  worktreeId,
  path,
  oldPath,
  scope,
  onBack,
  onOpenDiff,
}: MobileFileScreenProps) {
  const t = useT()
  const [data, setData] = useState<string | null>(null)
  const [binary, setBinary] = useState(false)
  const [tooLarge, setTooLarge] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const parts = pathParts(path)
  const scopeText = scope === undefined ? null : scopeLabel(scopeForArea(scope))

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setData(null)
    setBinary(false)
    setTooLarge(false)
    void readFile(hostId, worktreeId, path, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setBinary(result.binary)
        setTooLarge(result.tooLarge)
        setData(result.data ?? '')
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(cause instanceof ApiError ? cause.message : t('Unable to read this file.'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [hostId, nonce, path, t, worktreeId])

  const text = (data ?? '').replace(/\r\n/g, '\n')
  const withoutFinalNewline = text.endsWith('\n') ? text.slice(0, -1) : text
  const lineCount = withoutFinalNewline === '' ? 1 : withoutFinalNewline.split('\n').length
  let numbers = ''
  for (let index = 1; index <= lineCount; index += 1) {
    numbers += (index === 1 ? '' : '\n') + String(index)
  }

  return (
    <div className="mobile-push-enter absolute inset-0 z-50 flex min-h-0 flex-col bg-canvas text-ink">
      <header className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-2">
        <button
          type="button"
          aria-label={t('Back')}
          onClick={onBack}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink active:bg-panel-raised"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1 pr-1">
          <div className="flex items-center gap-2">
            <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em]">{parts.name}</span>
            {scopeText !== null ? (
              <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] text-muted">
                {scopeText}
              </span>
            ) : null}
          </div>
          <div className="truncate font-mono text-[10px] text-muted">
            {oldPath !== undefined && oldPath !== path ? `${oldPath} → ${path}` : path}
          </div>
        </div>
      </header>

      {error !== null ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <Alert type="error" showIcon message={error} />
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="mt-3 h-11 w-full rounded-xl border border-line bg-panel text-[13px] font-medium text-ink active:bg-panel-raised"
          >
            {t('Retry')}
          </button>
        </div>
      ) : loading ? (
        <div className="min-h-0 flex-1 space-y-2 p-4" aria-label={t('Loading…')}>
          {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
            <div key={row} className="h-4 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none" style={{ width: `${45 + (row % 4) * 12}%` }} />
          ))}
        </div>
      ) : binary || tooLarge ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="text-[13px] font-medium text-ink">
            {binary ? t('This file is binary.') : t('This file is too large to display.')}
          </p>
          <p className="text-[11.5px] leading-relaxed text-muted">
            {t('Open the changes view to review it instead.')}
          </p>
        </div>
      ) : (
        <div className={`min-h-0 flex-1 overflow-auto bg-canvas ${onOpenDiff === undefined ? 'pb-[env(safe-area-inset-bottom)]' : ''}`}>
          <div className="flex min-w-max py-3">
            <pre className="sticky left-0 z-10 shrink-0 select-none border-r border-line bg-canvas px-2 text-right font-mono text-[11px] leading-5 text-muted/70">
              {numbers}
            </pre>
            <pre className="whitespace-pre px-3 font-mono text-[12.5px] leading-5 text-ink">
              {text === '' ? ' ' : text}
            </pre>
          </div>
        </div>
      )}

      {onOpenDiff !== undefined ? (
        <div className="shrink-0 border-t border-line bg-panel px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          <button
            type="button"
            onClick={onOpenDiff}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-accent text-[15px] font-semibold text-accent-ink transition-transform active:scale-[0.99]"
          >
            {t('View changes')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
