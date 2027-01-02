import { useMemo } from 'react'

import { createGroupFileSource } from '@shared/client/api/groups'
import type { BotGroup, BotGroupFileEntry, BotGroupMember } from '@shared/client/types/group'
import { FileTypeIcon } from '@shared/workbench/files/FileTypeIcon'
import { useT } from '../i18n'
import { BotFilesPanel } from '../bot/BotFilesPanel'
import {
  displayGroupWorkspacePath,
  groupFileTabLabel,
  groupLocalFileHints,
  groupRemoteFiles,
} from './format'

export interface BotGroupFilesPanelProps {
  group: BotGroup
  /** Lazily loaded room file attribution index (not part of the room shell). */
  files: readonly BotGroupFileEntry[]
  indexError?: string | null
  active: boolean
  activeFileKey: string | null
  localHostId: string | null
  refreshKey: number
  onOpenGroupFile: (path: string) => void
  onOpenMemberFile: (member: BotGroupMember, path: string) => void
  onRevealPath?: (absolutePath: string) => void
}

export function BotGroupFilesPanel({
  group,
  files,
  indexError = null,
  active,
  activeFileKey,
  localHostId,
  refreshKey,
  onOpenGroupFile,
  onOpenMemberFile,
  onRevealPath,
}: BotGroupFilesPanelProps) {
  const t = useT()
  const source = useMemo(() => createGroupFileSource(group.id), [group.id])
  const hints = useMemo(() => groupLocalFileHints({ files }), [files])
  const remote = useMemo(() => groupRemoteFiles({ files, members: group.members }), [files, group.members])
  const memberById = useMemo(
    () => new Map(group.members.map((member) => [member.id, member])),
    [group.members],
  )
  const activeGroupPath = activeFileKey !== null && activeFileKey.startsWith('group:')
    ? activeFileKey.slice('group:'.length)
    : null
  const note = t(
    'Shared workspace for this room ({folder} on {host}). Every member runs in this folder, so files any member writes show up here with who wrote them. Click a file to open it in a tab — room chat links stay inside this folder.',
    { folder: group.folder, host: group.hostName },
  )
  const sections = remote.length === 0 && indexError === null ? undefined : (
    <div aria-label={t('Files from members on other computers')}>
      {indexError !== null ? (
        <div className="group-remote-head text-danger" role="alert">{indexError}</div>
      ) : null}
      {remote.map((bucket) => {
        const member = memberById.get(bucket.memberId)
        if (member === undefined) return null
        return (
          <div key={bucket.memberId} className="group-remote-section">
            <div className="group-remote-head">{bucket.hostName} · {bucket.memberName}</div>
            {bucket.files.map((entry) => {
              const key = `member:${bucket.memberId}:${entry.path}`
              const selected = activeFileKey === key
              const name = groupFileTabLabel(entry.path)
              const directory = entry.path.includes('/')
                ? entry.path.slice(0, entry.path.lastIndexOf('/'))
                : entry.change
              return (
                <button
                  key={entry.path}
                  type="button"
                  className={`group-remote-file-row${selected ? ' bg-panel-raised' : ''}`}
                  aria-current={selected ? 'true' : undefined}
                  title={`${entry.path} · Written by ${bucket.memberName}`}
                  onClick={() => onOpenMemberFile(member, entry.path)}
                >
                  <FileTypeIcon path={entry.path} kind="file" className="h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{name}</span>
                  {directory !== '' ? (
                    <span className="bot-tree-hint max-w-[110px] truncate" title={entry.path}>{directory}</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        )
      })}
    </div>
  )

  return (
    <BotFilesPanel
      hostId={group.hostId}
      botId=""
      botName={group.name}
      workspacePath={group.workspacePath}
      active={active}
      activePath={activeGroupPath}
      localHostId={localHostId}
      onOpenFile={onOpenGroupFile}
      onRevealPath={onRevealPath}
      source={source}
      headerLabel={group.folder}
      pathLabel={displayGroupWorkspacePath(group.workspacePath)}
      fileHint={(path) => hints.get(path)}
      note={note}
      emptyTitle={t('No files yet')}
      emptyBody={t('Files members write in this room’s shared workspace will appear here.')}
      sections={sections}
      refreshKey={refreshKey}
    />
  )
}
