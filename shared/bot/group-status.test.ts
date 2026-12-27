import { describe, expect, it } from 'vitest'
import type { BotGroup, BotGroupSummary } from '@shared/client/types/group'
import {
  deriveGroupCounts,
  deriveGroupRoomStatus,
  groupSnapshotRoomStatus,
  memberPresenceTone,
} from './group-status'

function summary(overrides: Partial<BotGroupSummary> = {}): BotGroupSummary {
  return {
    id: 'grp_1', name: 'Release room', hostId: 'hst_1', hostName: 'Dev', hostOnline: true,
    folder: 'group-release-room', workspacePath: '/data/bots/group-release-room',
    stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 1, members: [], workingCount: 0, needsYouCount: 0,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

describe('group room status', () => {
  it('prioritizes offline host, needs-you, working, stopped and idle', () => {
    expect(deriveGroupRoomStatus(summary({ hostOnline: false, needsYouCount: 1 }))).toMatchObject({
      activity: 'offline', labelKey: 'Offline', dotTone: null,
    })
    expect(deriveGroupRoomStatus(summary({ needsYouCount: 1, workingCount: 2 }))).toMatchObject({
      activity: 'needs', labelKey: 'Needs you', dotTone: 'warning',
    })
    expect(deriveGroupRoomStatus(summary({ workingCount: 2 }))).toMatchObject({
      activity: 'working', labelKey: '{count} working', labelParams: { count: 2 }, dotTone: 'info',
    })
    expect(deriveGroupRoomStatus(summary({ stopped: true }))).toMatchObject({
      activity: 'stopped', labelKey: 'Stopped',
    })
    expect(deriveGroupRoomStatus(summary())).toMatchObject({ activity: 'idle', labelKey: 'Idle', dotTone: 'success' })
  })

  it('derives snapshot counts and member presence tones', () => {
    const group = {
      members: [
        { presence: 'working' }, { presence: 'needs' }, { presence: 'idle' },
      ],
      pendingRequests: [],
      hostOnline: true,
      stopped: false,
      localMemberCount: 2,
    } as unknown as BotGroup
    expect(deriveGroupCounts(group)).toEqual({ workingCount: 1, needsYouCount: 1, localMemberCount: 2 })
    expect(groupSnapshotRoomStatus(group).activity).toBe('needs')
    expect(memberPresenceTone('working')).toBe('info')
    expect(memberPresenceTone('needs')).toBe('warning')
    expect(memberPresenceTone('offline')).toBeNull()
  })
})
