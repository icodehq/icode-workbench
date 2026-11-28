import { Moon } from 'lucide-react'
import type { SessionSummary } from '../../../shared/schemas/ipc'
import { wakeDescription } from '../../../shared/domain/session-sleep'
import { useLocale, useT } from '../i18n/use-i18n'
import { ConfirmDialog } from './ui/ConfirmDialog'

type Props = {
  session: SessionSummary
  onClose: () => void
  onConfirm: () => void
}

/**
 * Sleep stops the process for real; it is not a suspended process. The copy
 * names what survives and what Wake will do for this harness, so a Shell user
 * is never promised a restored environment.
 */
export default function SleepSessionDialog({
  session,
  onClose,
  onConfirm
}: Props): React.JSX.Element {
  const t = useT()
  const locale = useLocale()
  const working = session.activity?.state === 'working'
  return (
    <ConfirmDialog
      label={t('session.sleep.confirm')}
      testId="sleep-session-dialog"
      title={t('session.sleep.title')}
      icon={Moon}
      iconClassName="text-info"
      onClose={onClose}
      cancel={{ testId: 'sleep-session-cancel' }}
      confirm={{
        label: t('session.sleep.confirm'),
        variant: 'info',
        onClick: onConfirm,
        testId: 'sleep-session-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('session.sleep.body', { title: session.title })}
      </p>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
        {wakeDescription(session.harness, locale)} {t('session.sleep.scrollback')}
      </p>
      {working ? (
        <p className="mt-2 rounded border border-signal-line bg-signal-weak px-2 py-1.5 text-[11px] leading-relaxed text-signal">
          {t('session.sleep.working')}
        </p>
      ) : null}
    </ConfirmDialog>
  )
}
