import { useId } from 'react'
import type { LucideIcon } from 'lucide-react'
import { useT } from '../../i18n/use-i18n'
import Dialog, { DialogFooter, DialogHeader } from './Dialog'
import { Button } from './Button'

type CancelAction = {
  /** Defaults to the shared "Cancel" label. */
  label?: React.ReactNode
  /** Defaults to onClose, which is also what the header X calls. */
  onClick?: () => void
  testId?: string
  disabled?: boolean
  autoFocus?: boolean
}

type ConfirmAction = {
  label: React.ReactNode
  /** A leading glyph, such as the Save icon on a file alert. */
  icon?: LucideIcon
  onClick: () => void
  variant?: React.ComponentProps<typeof Button>['variant']
  testId?: string
  busy?: boolean
  disabled?: boolean
  autoFocus?: boolean
}

type ConfirmDialogProps = {
  /** Accessible name; usually the visible title. */
  label: string
  testId?: string
  title: React.ReactNode
  icon?: LucideIcon
  iconClassName?: string
  /** The primary action; omit for a dialog that only offers one way out. */
  confirm?: ConfirmAction
  cancel?: CancelAction
  /**
   * Extra actions between Cancel and the primary one, for the three-action
   * alerts (Save / Discard / Cancel, Overwrite / Reload / Cancel).
   */
  middle?: React.ReactNode
  onClose?: () => void
  closeOnEscape?: boolean
  layerClassName?: string
  overlayData?: Record<string, string | undefined>
  buttonSize?: 'default' | 'sm'
  children: React.ReactNode
}

/**
 * A dialog that must be answered: a confirmation, or an alert with a direction
 * to choose. It is an ARIA `alertdialog` — unlike the general Dialog — and the
 * message it describes is the whole body, so warnings and impact lines are
 * announced with the question.
 *
 * Alerts have no header close affordance: the footer's actions are the exits,
 * and a second dismiss control beside Cancel is redundant. Escape still
 * cancels while onClose is present.
 *
 * The footer keeps one order everywhere: Cancel, optional middle actions, then
 * the primary. Tone stays explicit per caller; there is no hidden mapping from
 * an icon colour to a button colour. A destructive primary moves the initial
 * focus to Cancel, the least destructive answer, unless a caller names another
 * target (a dialog whose whole point is the text field it asks you to type).
 */
export function ConfirmDialog({
  label,
  testId,
  title,
  icon,
  iconClassName,
  confirm,
  cancel,
  middle,
  onClose,
  closeOnEscape,
  layerClassName,
  overlayData,
  buttonSize = 'default',
  children
}: ConfirmDialogProps): React.JSX.Element {
  const t = useT()
  const bodyId = useId()
  const ConfirmIcon = confirm?.icon
  const hasFooter = cancel !== undefined || middle !== undefined || confirm !== undefined
  const hasBody = children !== undefined && children !== null && children !== false
  // Caution and destruction both put the safe answer first.
  const focusCancel =
    confirm?.variant === 'destructive' ||
    confirm?.variant === 'destructive-soft' ||
    confirm?.variant === 'warning'

  return (
    <Dialog
      label={label}
      testId={testId}
      onClose={onClose}
      closeOnEscape={closeOnEscape}
      layerClassName={layerClassName}
      overlayData={overlayData}
      role="alertdialog"
      describedBy={hasBody ? bodyId : undefined}
    >
      <DialogHeader title={title} icon={icon} iconClassName={iconClassName} />
      {hasBody ? <div id={bodyId}>{children}</div> : null}
      {hasFooter ? (
        <DialogFooter>
          {cancel !== undefined ? (
            <Button
              variant="outline"
              size={buttonSize}
              onClick={cancel.onClick ?? onClose}
              disabled={cancel.disabled}
              autoFocus={cancel.autoFocus ?? focusCancel}
              data-testid={cancel.testId}
            >
              {cancel.label ?? t('common.cancel')}
            </Button>
          ) : null}
          {middle}
          {confirm !== undefined ? (
            <Button
              variant={confirm.variant ?? 'default'}
              size={buttonSize}
              busy={confirm.busy}
              disabled={confirm.disabled}
              autoFocus={confirm.autoFocus}
              onClick={confirm.onClick}
              data-testid={confirm.testId}
            >
              {ConfirmIcon !== undefined ? <ConfirmIcon size={12} /> : null}
              {confirm.label}
            </Button>
          ) : null}
        </DialogFooter>
      ) : null}
    </Dialog>
  )
}
