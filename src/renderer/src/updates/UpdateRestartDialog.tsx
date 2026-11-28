import { useT, useTp } from '../i18n/use-i18n'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import {
  cancelUpdateInstall,
  confirmUpdateInstall,
  useUpdateRestartPrompt
} from './updates-store'

export default function UpdateRestartDialog(): React.JSX.Element | null {
  const t = useT()
  const tp = useTp()
  const prompt = useUpdateRestartPrompt()

  if (prompt === null) return null

  const title = t('updates.restart.title', { version: prompt.version })
  return (
    <ConfirmDialog
      label={title}
      testId="update-restart-dialog"
      title={title}
      layerClassName="z-[70]"
      buttonSize="sm"
      cancel={{
        label: t('common.cancel'),
        onClick: cancelUpdateInstall,
        testId: 'update-restart-cancel'
      }}
      confirm={{
        label: t('updates.restart.confirm'),
        onClick: () => void confirmUpdateInstall(),
        testId: 'update-restart-confirm'
      }}
    >
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {t('updates.restart.body')}
      </p>
      <p className="mt-2 text-[12px] font-medium text-signal">
        {tp('updates.restart.sessions', prompt.liveSessions.length)}
      </p>
      <ul className="mt-2 max-h-40 overflow-y-auto rounded border border-border bg-background/40 p-2 text-[11.5px]">
        {prompt.liveSessions.map((session) => (
          <li key={session.id} className="truncate py-0.5" title={session.title}>
            {session.title}
          </li>
        ))}
      </ul>
    </ConfirmDialog>
  )
}
