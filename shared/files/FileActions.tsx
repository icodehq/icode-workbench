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
import type { FileActionLabels } from './types'

interface FileActionsProps {
  hostId: string
  worktreeId: string
  path: string
  labels: FileActionLabels
}

type PendingAction = 'open' | 'save'

/** Open externally / download buttons for binaries and preview fallbacks. */
export function FileActions({ hostId, worktreeId, path, labels }: FileActionsProps) {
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
      <Button size="sm" variant="ghost" onClick={() => triggerFileDownload(request)}>
        {labels.download}
      </Button>
    )
  }

  return (
    <>
      {canOpenExternally(path) ? (
        <Button size="sm" onClick={() => ask('open')}>
          {labels.openExternally}
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => ask('save')}>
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
            <Button size="sm" variant="ghost" onClick={() => setPending(null)}>
              {labels.cancel}
            </Button>
            <Button size="sm" variant="primary" onClick={() => pending !== null && run(pending)}>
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
