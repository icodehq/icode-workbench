import { useState } from 'react'

import {
  canOpenExternally,
  desktopFileActionsAvailable,
  openFileExternally,
  saveFileCopy,
  triggerFileDownload,
} from '../client/file-actions'
import { isMacroOfficePath } from '../client/office-kinds'
import { Button, Dialog } from '../ui'
import type { OfficeLabels } from './types'

interface OfficeFileActionsProps {
  hostId: string
  worktreeId: string
  path: string
  labels: OfficeLabels
}

type PendingAction = 'open' | 'save'

/** Open externally / download buttons for binaries and preview fallbacks. */
export function OfficeFileActions({ hostId, worktreeId, path, labels }: OfficeFileActionsProps) {
  const [pending, setPending] = useState<PendingAction | null>(null)
  const desktop = desktopFileActionsAvailable()
  const macro = isMacroOfficePath(path)
  const request = { hostId, worktreeId, path }

  const run = (action: PendingAction): void => {
    setPending(null)
    const call = action === 'open' ? openFileExternally : saveFileCopy
    void call(request)
  }

  const ask = (action: PendingAction): void => {
    if (macro) setPending(action)
    else run(action)
  }

  if (!desktop) {
    return (
      <Button size="small" type="text" onClick={() => triggerFileDownload(request)}>
        {labels.download}
      </Button>
    )
  }

  return (
    <>
      {canOpenExternally(path) ? (
        <Button size="small" onClick={() => ask('open')}>
          {labels.openExternally}
        </Button>
      ) : null}
      <Button size="small" type="text" onClick={() => ask('save')}>
        {labels.saveCopy}
      </Button>
      <Dialog
        open={pending !== null}
        title={labels.macroWarningTitle}
        description={path}
        onClose={() => setPending(null)}
        closeLabel={labels.cancel}
        footer={(
          <>
            <Button size="small" type="text" onClick={() => setPending(null)}>
              {labels.cancel}
            </Button>
            <Button size="small" type="primary" onClick={() => pending !== null && run(pending)}>
              {labels.continueAction}
            </Button>
          </>
        )}
      >
        <p>{labels.macroWarningBody}</p>
      </Dialog>
    </>
  )
}
