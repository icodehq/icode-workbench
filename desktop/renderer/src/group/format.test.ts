import { describe, expect, it } from 'vitest'
import { ApiError } from '@shared/client/api/client'
import type { BotGroup, BotGroupTurn } from '@shared/client/types/group'
import { describeGroupError } from './form'
import {
  displayGroupWorkspacePath,
  formatGroupDuration,
  groupLocalFileHints,
  groupRemoteFiles,
  groupSummaryFromSnapshot,
  groupTurnTimeLabel,
} from './format'

const t = (key: string, params?: Record<string, string | number>) =>
  params === undefined ? key : key.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))

describe('group formatting helpers', () => {
  it('formats durations and turn time labels', () => {
    expect(formatGroupDuration(12_000)).toBe('12s')
    expect(formatGroupDuration(125_000)).toBe('2m 05s')
    expect(formatGroupDuration(3_900_000)).toBe('1h 5m')
    const turn = {
      status: 'completed', createdAt: '2026-12-01T10:00:00Z',
      startedAt: '2026-12-01T10:00:01Z', endedAt: '2026-12-01T10:00:13Z',
      updatedAt: '2026-12-01T10:00:13Z',
    } as BotGroupTurn
    expect(groupTurnTimeLabel(turn, 0, t)).toBe('Replied · 12s')
    expect(groupTurnTimeLabel({ ...turn, status: 'waiting' }, 0, t)).toBe('Waiting for you')
    expect(groupTurnTimeLabel({ ...turn, status: 'waiting_host' }, 0, t)).toBe('Waiting for host')
  })

  it('shortens home paths and attributes files by latest writer', () => {
    expect(displayGroupWorkspacePath('/home/olive/.icode/host/HST/bots/group-room'))
      .toBe('~/.icode/host/HST/bots/group-room')
    expect(displayGroupWorkspacePath('/data/bots/group-room')).toBe('/data/bots/group-room')
    const group = {
      members: [
        { id: 'gmem_nova', name: 'Nova', hostName: 'Dev' },
        { id: 'gmem_scribe', name: 'Scribe', hostName: 'Studio Mac' },
      ],
      files: [
        { groupId: 'grp_1', memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group', hostId: 'hst_1', botId: 'bot_nova', path: 'notes/a.md', change: 'created', updatedAt: '2026-12-01T10:00:00Z' },
        { groupId: 'grp_1', memberId: 'gmem_scribe', memberName: 'Scribe', workspaceKind: 'group', hostId: 'hst_1', botId: 'bot_scribe', path: 'notes/a.md', change: 'modified', updatedAt: '2026-12-01T10:05:00Z' },
        { groupId: 'grp_1', memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'bot', hostId: 'hst_2', botId: 'bot_nova', path: 'draft.md', change: 'created', updatedAt: '2026-12-01T10:01:00Z' },
        { groupId: 'grp_1', memberId: 'gmem_removed', memberName: 'Old', workspaceKind: 'bot', hostId: 'hst_2', botId: 'bot_old', path: 'gone.md', change: 'created', updatedAt: '2026-12-01T10:01:00Z' },
      ],
    }
    expect(groupLocalFileHints({ files: group.files }).get('notes/a.md')).toBe('Scribe')
    const remote = groupRemoteFiles({ files: group.files, members: group.members as unknown as BotGroup['members'] })
    expect(remote).toHaveLength(1)
    expect(remote[0]).toMatchObject({ memberId: 'gmem_nova', memberName: 'Nova', hostName: 'Dev' })
    expect(remote[0]?.files.map((file) => file.path)).toEqual(['draft.md'])
  })

  it('builds sidebar summaries from snapshots', () => {
    const summary = groupSummaryFromSnapshot({
      id: 'grp_1', name: 'Room', hostId: 'hst_1', hostName: 'Dev', hostOnline: true,
      folder: 'group-room', workspacePath: '/data/bots/group-room', stopped: false,
      localMemberCount: 2, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:01:00Z',
      members: [
        { presence: 'working' }, { presence: 'needs' }, { presence: 'idle' },
      ],
      posts: [], pendingRequests: [],
    } as unknown as BotGroup)
    expect(summary).toMatchObject({ id: 'grp_1', workingCount: 1, needsYouCount: 1, localMemberCount: 2 })
  })

  it('maps new group error codes to readable messages', () => {
    expect(describeGroupError(new ApiError(409, 'group_last_local_member', ''), 'fallback', t))
      .toBe('A group needs at least one bot on this computer.')
    expect(describeGroupError(new ApiError(409, 'chat_request_resolved', ''), 'fallback', t))
      .toBe('This request was already answered.')
    expect(describeGroupError(new ApiError(503, 'host_offline', ''), 'fallback', t))
      .toBe('The host is offline or unavailable.')
    expect(describeGroupError(new ApiError(404, 'group_not_found', ''), 'fallback', t))
      .toBe('This group no longer exists.')
    expect(describeGroupError(new ApiError(400, 'invalid_request', 'name is required'), 'fallback', t))
      .toBe('name is required')
    expect(describeGroupError(new Error('boom'), 'fallback', t)).toBe('boom')
    expect(describeGroupError('unknown', 'fallback', t)).toBe('fallback')
  })

  it('shows the host failure reason and request id verbatim', () => {
    const busy = new ApiError(
      409,
      'path_busy',
      'group workspace folder could not be removed: the folder or a file in it is in use (group-room/sub/file.txt)',
      'req_busy_1',
    )
    expect(describeGroupError(busy, 'fallback', t)).toBe(
      'group workspace folder could not be removed: the folder or a file in it is in use (group-room/sub/file.txt) (request ID: req_busy_1)',
    )
    const forbidden = new ApiError(403, 'forbidden', 'group workspace folder could not be removed: permission denied (group-room/locked/note.txt)', 'req_deny_2')
    expect(describeGroupError(forbidden, 'fallback', t)).toBe(
      'group workspace folder could not be removed: permission denied (group-room/locked/note.txt) (request ID: req_deny_2)',
    )
    expect(describeGroupError(new ApiError(500, 'internal', 'unexpected host error: boom', 'req_int_3'), 'fallback', t))
      .toBe('unexpected host error: boom (request ID: req_int_3)')
    expect(describeGroupError(new ApiError(409, 'path_busy', ''), 'fallback', t))
      .toBe('The folder or a file in it is in use.')
    expect(describeGroupError(new ApiError(403, 'forbidden', ''), 'fallback', t))
      .toBe('Permission denied.')
    expect(describeGroupError(new ApiError(507, 'storage_no_space', ''), 'fallback', t))
      .toBe('Not enough disk space.')
  })
})
