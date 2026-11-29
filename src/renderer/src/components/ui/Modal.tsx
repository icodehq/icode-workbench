import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X, type LucideIcon } from 'lucide-react'
import { useT } from '../../i18n/use-i18n'
import { cn } from '../../lib/class-names'
import { Button } from './Button'

/** The tab stops a dialog may hold; disabled and non-rendered controls drop out. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Dialogs open on top of each other (a confirmation over a settings dialog).
 * Only the newest one answers Escape; the one below keeps its own listener but
 * yields, so one key press closes one layer.
 */
const openDialogs: number[] = []
let nextDialogId = 0

/**
 * Dialogs render outside the application root so their stacking order never
 * depends on where the trigger sits, and so the root itself can be made inert
 * while one is open. The shell supplies `#overlay-root`; tests and reloads
 * without it get one on demand.
 */
function overlayRoot(): HTMLElement {
  const existing = document.getElementById('overlay-root')
  if (existing !== null) return existing
  const root = document.createElement('div')
  root.id = 'overlay-root'
  document.body.appendChild(root)
  return root
}

/**
 * Page lock shared by every open dialog. The first one in hides the document
 * scrollbar (compensating its width so the workspace does not jump) and makes
 * the application root inert; the last one out restores both.
 */
let pageLocks = 0
let savedBody: { overflow: string; paddingRight: string } | null = null
let inertRoot: HTMLElement | null = null

function lockPage(): void {
  pageLocks += 1
  if (pageLocks > 1) return
  const body = document.body
  savedBody = { overflow: body.style.overflow, paddingRight: body.style.paddingRight }
  const gutter = window.innerWidth - document.documentElement.clientWidth
  body.style.overflow = 'hidden'
  if (gutter > 0) body.style.paddingRight = `${gutter}px`
  const root = document.getElementById('root')
  if (root !== null) {
    root.inert = true
    inertRoot = root
  }
}

function unlockPage(): void {
  pageLocks -= 1
  if (pageLocks > 0) return
  if (savedBody !== null) {
    document.body.style.overflow = savedBody.overflow
    document.body.style.paddingRight = savedBody.paddingRight
    savedBody = null
  }
  if (inertRoot !== null) {
    inertRoot.inert = false
    inertRoot = null
  }
}

/** Panel widths shared by the dialogs; a dialog that needs another width owns it. */
const SIZE = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl'
} as const

/** The default Cancel/OK row, or the same buttons placed individually. */
type FooterRender = (
  originNode: React.ReactNode,
  extra: { OkBtn: React.ReactNode; CancelBtn: React.ReactNode }
) => React.ReactNode

type ModalBaseProps = {
  testId?: string
  size?: keyof typeof SIZE
  /**
   * Overlay stacking class. Dialogs live at z-40; one raised above the rest
   * (an update prompt over a settings sheet) passes its own layer.
   */
  layerClassName?: string
  /**
   * Panel classes for layouts the default `p-6` panel does not fit: a dialog
   * that scrolls as a whole, or a form that owns its header and footer.
   */
  panelClassName?: string
  /** Classes for the band around the header row, such as its border and padding. */
  headerClassName?: string
  /** Classes merged into the footer row, for bands or spacing. */
  footerClassName?: string
  onClose?: () => void
  /**
   * Escape cancels. Parents without onClose (busy destructive work) keep the
   * dialog pinned, and callers can disable it explicitly.
   */
  closeOnEscape?: boolean
  /**
   * Pressing the dimmed backdrop closes. Off by default: a confirmation is
   * dismissed by answering it, not by a stray click.
   */
  closeOnBackdrop?: boolean
  /** Diagnostics on the overlay, such as `data-blocker`. */
  overlayData?: Record<string, string | undefined>
  /**
   * ARIA role. A dialog that must be answered before the app continues is an
   * `alertdialog`; a form or picker stays a plain `dialog`.
   */
  role?: 'dialog' | 'alertdialog'
  /** Id of the element that carries the dialog's message. */
  describedBy?: string
  /**
   * Header slot. With a title the primitive renders the shared header row;
   * a layout that needs more than this still composes `ModalHeader` itself.
   */
  eyebrow?: React.ReactNode
  subtitle?: React.ReactNode
  icon?: LucideIcon
  iconClassName?: string
  /** Whether the header offers the close button; defaults to true. */
  closable?: boolean
  /** Replaces the close glyph. */
  closeIcon?: React.ReactNode
  /**
   * Footer slot: a node, or a function over the default Cancel/OK row. The
   * default row renders when `onOk` is set; `null` removes the footer.
   */
  footer?: React.ReactNode | FooterRender
  okText?: React.ReactNode
  cancelText?: React.ReactNode
  onOk?: () => void
  onCancel?: () => void
  /** Shows a spinner on the default OK button. */
  confirmLoading?: boolean
  okButtonProps?: Omit<React.ComponentProps<typeof Button>, 'children'>
  cancelButtonProps?: Omit<React.ComponentProps<typeof Button>, 'children'>
  children: React.ReactNode
}

type ModalProps = ModalBaseProps &
  (
    /**
     * A title names the dialog through `aria-labelledby`; an explicit label
     * still wins when a caller needs a different accessible name.
     */
    | { title: React.ReactNode; label?: string }
    | { title?: undefined; label: string }
  )

/**
 * The dialog frame shared by removal, cleanup and settings prompts.
 *
 * It owns only what every dialog repeats: the dimmed overlay, panel geometry,
 * the dialog role, Escape and optional backdrop dismissal. A `title` and
 * `footer` render the shared header and action rows; content stays with the
 * caller, so a confirmation keeps its own copy and a form keeps its own
 * layout. A richer header composes `ModalHeader` as a child instead.
 */
export default function Modal({
  label,
  title,
  testId,
  size = 'md',
  layerClassName = 'z-40',
  panelClassName = 'p-6',
  headerClassName,
  footerClassName,
  onClose,
  closeOnEscape = true,
  closeOnBackdrop = false,
  overlayData,
  role = 'dialog',
  describedBy,
  eyebrow,
  subtitle,
  icon,
  iconClassName,
  closable = true,
  closeIcon,
  footer,
  okText,
  cancelText,
  onOk,
  onCancel,
  confirmLoading,
  okButtonProps,
  cancelButtonProps,
  children
}: ModalProps): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const restoreTimer = useRef<number | null>(null)
  // autoFocus runs during commit, before layout effects, so the trigger has to
  // be captured during the first render to be focused again when we close.
  const returnFocus = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  const dialogId = useRef(0)
  if (dialogId.current === 0) dialogId.current = ++nextDialogId

  useEffect(() => {
    const id = dialogId.current
    openDialogs.push(id)
    return () => {
      const index = openDialogs.lastIndexOf(id)
      if (index !== -1) openDialogs.splice(index, 1)
    }
  }, [])

  useLayoutEffect(() => {
    lockPage()
    return unlockPage
  }, [])

  useEffect(() => {
    if (!closeOnEscape || onClose === undefined) return
    const id = dialogId.current
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // A dialog opened above this one owns the key.
      if (openDialogs.at(-1) !== id) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [closeOnEscape, onClose])

  useLayoutEffect(() => {
    // StrictMode re-runs this effect; a pending restore must not fire then.
    if (restoreTimer.current !== null) {
      window.clearTimeout(restoreTimer.current)
      restoreTimer.current = null
    }
    const node = panel.current
    // A dialog that names its own initial control (autoFocus) keeps it.
    if (node !== null && !node.contains(document.activeElement)) {
      node.focus({ preventScroll: true })
    }
    return () => {
      const target = returnFocus.current
      if (target === null || !target.isConnected) return
      /*
       * Restore after the commit: React runs layout cleanups before it removes
       * the dialog's nodes, and a dialog opened in its place takes focus in the
       * same commit. Waiting a turn lets the successor keep it.
       */
      restoreTimer.current = window.setTimeout(() => {
        restoreTimer.current = null
        const active = document.activeElement
        if (active instanceof Element && active.closest('[role="dialog"]') !== null) return
        if (target.isConnected) target.focus({ preventScroll: true })
      }, 0)
    }
  }, [])

  /**
   * Keep Tab inside the dialog. Without this, focus walks into the workspace
   * behind the scrim while the dialog still owns the interaction.
   */
  const trapTab = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const node = panel.current
    if (node === null) return
    const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (item) => item.getClientRects().length > 0
    )
    if (items.length === 0) {
      event.preventDefault()
      node.focus({ preventScroll: true })
      return
    }
    const first = items.at(0)
    const last = items.at(-1)
    if (first === undefined || last === undefined) return
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === node || !node.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !node.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }

  const cancelAction = onCancel ?? onClose
  const cancelButton = (
    <Button
      variant="outline"
      {...cancelButtonProps}
      onClick={cancelAction}
      disabled={cancelButtonProps?.disabled ?? cancelAction === undefined}
    >
      {cancelText ?? t('common.cancel')}
    </Button>
  )
  const okButton = (
    <Button
      {...okButtonProps}
      busy={confirmLoading}
      onClick={onOk}
      disabled={okButtonProps?.disabled ?? onOk === undefined}
    >
      {okText ?? t('common.ok')}
    </Button>
  )
  const defaultFooter = (
    <>
      {cancelButton}
      {okButton}
    </>
  )
  const footerNode =
    footer === undefined ? (
      onOk === undefined ? null : (
        <ModalFooter className={footerClassName}>{defaultFooter}</ModalFooter>
      )
    ) : footer === null || footer === false ? null : (
      <ModalFooter className={footerClassName}>
        {typeof footer === 'function'
          ? footer(defaultFooter, { OkBtn: okButton, CancelBtn: cancelButton })
          : footer}
      </ModalFooter>
    )
  const headerRow =
    title === undefined ? null : (
      <ModalHeader
        title={title}
        titleId={titleId}
        eyebrow={eyebrow}
        subtitle={subtitle}
        icon={icon}
        iconClassName={iconClassName}
        onClose={closable && onClose !== undefined ? onClose : undefined}
        closeIcon={closeIcon}
      />
    )
  const headerNode =
    headerRow === null || headerClassName === undefined ? (
      headerRow
    ) : (
      <div className={headerClassName}>{headerRow}</div>
    )

  return createPortal(
    <div
      {...(overlayData as React.HTMLAttributes<HTMLDivElement> | undefined)}
      className={cn(
        'fixed inset-0 flex items-center justify-center bg-black/60 p-6',
        layerClassName
      )}
      role={role}
      aria-modal="true"
      aria-label={label}
      aria-labelledby={title !== undefined && label === undefined ? titleId : undefined}
      aria-describedby={describedBy}
      data-testid={testId}
      onMouseDown={
        closeOnBackdrop && onClose !== undefined
          ? (event) => {
              if (event.target === event.currentTarget) onClose()
            }
          : undefined
      }
    >
      <div
        ref={panel}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={cn(
          'icode-modal w-full rounded-lg border border-border bg-card shadow-2xl outline-none',
          SIZE[size],
          panelClassName
        )}
      >
        {headerNode}
        {children}
        {footerNode}
      </div>
    </div>,
    overlayRoot()
  )
}

type ModalHeaderProps = {
  title: React.ReactNode
  /** Id for the title heading, so a dialog can be named by it. */
  titleId?: string
  /** Small line above the title, for dialogs that name their scope there. */
  eyebrow?: React.ReactNode
  subtitle?: React.ReactNode
  icon?: LucideIcon
  iconClassName?: string
  /** Shows the close affordance; omit when the dialog must be answered. */
  onClose?: () => void
  /** Replaces the default close glyph. */
  closeIcon?: React.ReactNode
}

/** The header row Modal renders for its `title` slot. */
function ModalHeader({
  title,
  titleId,
  eyebrow,
  subtitle,
  icon: Icon,
  iconClassName = '',
  onClose,
  closeIcon
}: ModalHeaderProps): React.JSX.Element {
  const t = useT()
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        {eyebrow !== undefined ? (
          <p className="text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
            {eyebrow}
          </p>
        ) : null}
        <div className={cn('flex items-center gap-2', eyebrow !== undefined && 'mt-1')}>
          {Icon !== undefined ? (
            <Icon size={15} className={cn('shrink-0', iconClassName)} />
          ) : null}
          <h2 id={titleId} className="text-[16px] font-semibold">{title}</h2>
        </div>
        {subtitle !== undefined ? (
          <p className="mt-1 text-[11px] text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      {onClose !== undefined ? (
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          {closeIcon === undefined ? <X size={14} /> : closeIcon}
        </Button>
      ) : null}
    </div>
  )
}

/** The action row Modal renders for its `footer` slot. */
function ModalFooter({
  children,
  className
}: {
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return <div className={cn('mt-4 flex justify-end gap-2', className)}>{children}</div>
}
