import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { AlertTriangle, type LucideIcon } from 'lucide-react'
import { useT } from '../../../i18n/use-i18n'
import { ConfirmDialog } from '../ConfirmDialog'

export type ConfirmTone = 'default' | 'warning' | 'danger'

export type ConfirmOptions = {
  /** The question; also the accessible name and the visible title. */
  title: string
  /** Optional consequence line under the question. */
  body?: React.ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: ConfirmTone
  icon?: LucideIcon
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<ConfirmFn | null>(null)

type Pending = {
  options: ConfirmOptions
  resolve: (confirmed: boolean) => void
}

/**
 * One confirmation host for the whole window, so a handler can ask a question
 * without owning dialog state or falling back to `window.confirm`.
 *
 * The host renders above every other layer (`z-[80]`) and its ConfirmDialog is
 * pushed onto the Modal escape stack, so a confirmation opened from inside a
 * settings dialog closes only itself.
 */
export function ConfirmProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const t = useT()
  const [pending, setPending] = useState<Pending | null>(null)
  const pendingRef = useRef<Pending | null>(null)

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        // A second request (a shortcut racing the modal) must not leave the
        // first promise pending forever.
        pendingRef.current?.resolve(false)
        const next = { options, resolve }
        pendingRef.current = next
        setPending(next)
      }),
    []
  )

  const settle = (confirmed: boolean): void => {
    const current = pendingRef.current
    if (current === null) return
    pendingRef.current = null
    current.resolve(confirmed)
    setPending(null)
  }

  const options = pending?.options ?? null
  const tone = options?.tone ?? 'warning'
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options !== null ? (
        <ConfirmDialog
          label={options.title}
          testId="confirm-dialog"
          title={options.title}
          icon={options.icon ?? AlertTriangle}
          iconClassName={tone === 'danger' ? 'text-destructive' : 'text-signal'}
          layerClassName="z-[80]"
          onClose={() => settle(false)}
          cancel={{
            label: options.cancelLabel ?? t('common.cancel'),
            onClick: () => settle(false),
            testId: 'confirm-dialog-cancel'
          }}
          confirm={{
            label: options.confirmLabel,
            testId: 'confirm-dialog-confirm',
            variant: tone === 'danger' ? 'destructive' : tone === 'warning' ? 'warning' : 'default',
            onClick: () => settle(true)
          }}
        >
          {options.body !== undefined ? (
            <div className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
              {options.body}
            </div>
          ) : undefined}
        </ConfirmDialog>
      ) : null}
    </ConfirmContext.Provider>
  )
}

/** Ask before a consequential action; resolves true only when confirmed. */
export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext)
  if (confirm === null) {
    throw new Error('useConfirm must be used inside ConfirmProvider')
  }
  return confirm
}
