import { useT } from '../../../i18n'
import {
  TerminalPane as SharedTerminalPane,
  type TerminalPaneProps,
} from '@shared/terminal/TerminalPane'

export type { TerminalInputHandle } from '@shared/terminal/TerminalPane'

/** Web composition: injects the active locale into the shared pane. */
export function TerminalPane(props: Omit<TerminalPaneProps, 'translate'>) {
  const t = useT()
  return <SharedTerminalPane {...props} translate={t} />
}
