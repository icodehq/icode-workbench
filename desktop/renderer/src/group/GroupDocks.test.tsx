import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatBackgroundTask } from '@shared/client/types/chat'
import type { BotGroup, BotGroupMember, BotGroupTurn } from '@shared/client/types/group'
import type { Harness } from '@shared/client/types/harness'
import type { GroupSeatView } from '@shared/group/group-view-model'
import { GroupBackgroundDock } from './GroupBackgroundDock'
import { GroupQueueDock } from './GroupQueueDock'
import { GroupWorkerStrip } from './GroupWorkerStrip'

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function member(overrides: Partial<BotGroupMember> = {}): BotGroupMember {
  return {
    id: 'gmem_nova', botHostId: 'hst_local', botId: 'bot_nova', name: 'Nova', role: 'Coordinator',
    avatarShape: 'orb', avatarColor: 'ink', hostName: 'Local', hostOnline: true, presence: 'working',
    joinedAt: '2026-12-01T10:00:00.000Z', ...overrides,
  }
}

function turn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    id: 'gturn_1', postId: 'gpost_1', groupId: 'grp_1', memberId: 'gmem_nova',
    memberName: 'Nova', memberRole: 'Coordinator', avatarShape: 'orb', avatarColor: 'ink',
    depth: 0, attempt: 1, status: 'completed', triggerKind: 'mention',
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...overrides,
  }
}

function group(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'grp_1', name: 'Room', hostId: 'hst_local', hostName: 'Local', hostOnline: true,
    folder: 'group-room', workspacePath: '/ws', stopped: false, replyMode: { kind: 'mentions' },
    localMemberCount: 1, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    members: [member()], posts: [], pendingRequests: [], files: [], ...overrides,
  }
}

function postWithTurns(id: string, seq: number, text: string, turns: BotGroupTurn[]) {
  return {
    id, groupId: 'grp_1', seq, text, attachments: [],
    createdAt: '2026-12-01T10:00:00.000Z', turns, receipts: [],
  }
}

async function render(element: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root?.render(element) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
  return container
}

describe('GroupQueueDock', () => {
  it('is hidden for an empty queue and renders per-seat busy/paused queue actions', async () => {
    const empty = await render(createElement(GroupQueueDock, {
      group: group(), seats: undefined,
      onSteer: vi.fn(), onSendNow: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onResume: vi.fn(),
    }))
    expect(empty.querySelector('[data-group-queue-count]')).toBeNull()
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()

    const queued = turn({ id: 'gturn_q', postId: 'gpost_2', status: 'queued', paused: true })
    const busy = turn({ id: 'gturn_live', status: 'running', operationId: 'trn_live' })
    const value = group({
      members: [member(), member({ id: 'gmem_patch', botId: 'bot_patch', name: 'Patch' })],
      posts: [
        postWithTurns('gpost_1', 1, '@Nova live', [busy]),
        postWithTurns('gpost_2', 2, 'follow up', [queued]),
      ],
    })
    const harness = { id: 'claude', capabilities: { chatSteer: true } } as Harness
    const seat: GroupSeatView = {
      memberId: 'gmem_nova', state: null, viewModel: null, session: null, harness,
    }
    const onEdit = vi.fn().mockResolvedValue(undefined)
    const onDelete = vi.fn().mockResolvedValue(undefined)
    const onSteer = vi.fn().mockResolvedValue(undefined)
    const onSendNow = vi.fn().mockResolvedValue(undefined)
    const onResume = vi.fn().mockResolvedValue(undefined)
    const host = await render(createElement(GroupQueueDock, {
      group: value,
      seats: new Map([['gmem_nova', seat]]),
      onEdit, onDelete, onSteer, onSendNow, onResume,
    }))
    expect(host.querySelector('[data-group-queue-count]')?.getAttribute('data-group-queue-count')).toBe('1')
    expect(host.querySelector('.chat-queue-target')?.textContent).toBe('→ Nova')
    expect(host.textContent).toContain('Paused after stop')
    expect(host.textContent).toContain('follow up')
    expect(host.querySelector<HTMLButtonElement>('button[title="Send now, while the agent keeps working"]')?.disabled).toBe(false)
    expect(host.querySelector<HTMLButtonElement>('button[title="Stop or wait for the current turn to send this now"]')?.disabled).toBe(true)

    const button = (text: string) => Array.from(host.querySelectorAll('button'))
      .find((entry) => entry.textContent?.trim() === text)
    await act(async () => { button('Steer')?.click() })
    expect(onSteer).toHaveBeenCalledWith('gturn_q')
    await act(async () => { button('Resume')?.click() })
    expect(onResume).toHaveBeenCalledWith('gmem_nova')
    await act(async () => { button('Edit')?.click() })
    const input = host.querySelector<HTMLInputElement>('.chat-queue-item input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, 'edited')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { button('Save')?.click() })
    expect(onEdit).toHaveBeenCalledWith('gturn_q', 'edited')
    await act(async () => { button('Delete')?.click() })
    expect(onDelete).toHaveBeenCalledWith('gturn_q')
    await act(async () => { button('Send now')?.click() })
    expect(onSendNow).not.toHaveBeenCalled()
  })
})

describe('GroupBackgroundDock', () => {
  function task(id: string, label: string): ChatBackgroundTask {
    return {
      id, taskId: id, kind: 'command', label, state: 'working',
      startedAt: Date.now() - 1000,
    }
  }
  function seat(
    memberId: string,
    tasks: ChatBackgroundTask[],
    calls: { stopTask: string[]; stopAll: string[] },
  ) {
    return {
      memberId,
      state: { supportsTaskStop: true },
      viewModel: { work: { dockTasks: tasks } },
      session: null,
      harness: null,
      controller: {
        taskStop: {
          stoppingKeys: new Set<string>(), stoppingAll: false, error: null,
          dismissError: () => undefined,
        },
        stopTask: (key: string) => { calls.stopTask.push(key) },
        stopAllTasks: () => { calls.stopAll.push(memberId) },
      },
    } as unknown as GroupSeatView
  }

  it('hides when empty, aggregates owners, and routes stop keys back to the owning seat', async () => {
    const empty = await render(createElement(GroupBackgroundDock, {
      group: group(), seats: new Map(),
    }))
    expect(empty.querySelector('[data-chat-task-dock]')).toBeNull()
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()

    const calls = { stopTask: [] as string[], stopAll: [] as string[] }
    const value = group({
      members: [member(), member({ id: 'gmem_patch', name: 'Patch' })],
    })
    const seats = new Map<string, GroupSeatView>([
      ['gmem_nova', seat('gmem_nova', [task('bg_a', 'Nova task')], calls)],
      ['gmem_patch', seat('gmem_patch', [task('bg_b', 'Patch task')], calls)],
    ])
    const host = await render(createElement(GroupBackgroundDock, { group: value, seats }))
    const dock = host.querySelector<HTMLElement>('[data-chat-task-dock]')!
    await act(async () => { dock.querySelector<HTMLButtonElement>('.chat-task-dock-toggle')?.click() })
    const rows = Array.from(host.querySelectorAll<HTMLElement>('.chat-task-dock-row'))
    expect(rows.map((row) => row.getAttribute('data-chat-task-id')))
      .toEqual(['gmem_nova::bg_a', 'gmem_patch::bg_b'])
    expect(rows.map((row) => row.querySelector('.chat-task-dock-row-owner')?.textContent))
      .toEqual(['Nova', 'Patch'])
    await act(async () => {
      rows[0]?.querySelector<HTMLButtonElement>('.chat-task-dock-action')?.click()
    })
    expect(calls.stopTask).toEqual(['bg_a'])
    await act(async () => { dock.querySelector<HTMLButtonElement>('.chat-task-dock-stop-all')?.click() })
    expect(calls.stopAll.sort()).toEqual(['gmem_nova', 'gmem_patch'])
  })
})

describe('GroupWorkerStrip', () => {
  it('shows active workers over finished ones and wires open/stop', async () => {
    const onOpenWorker = vi.fn()
    const onStopWorker = vi.fn()
    const worker = {
      id: 'wrk_1', title: 'Ship it', status: 'running', branch: 'icode/wrk',
      branchLabel: 'icode/wrk', hostId: 'hst_1', repoId: 'repo_1',
      worktreeId: 'wt_1', sessionId: 'ses_1', botHostId: 'hst_local', botId: 'bot_nova',
      createdAt: '2026-12-01T10:00:00.000Z',
    }
    const value = group({
      members: [member({ activeWorkers: [worker as never] })],
    })
    const host = await render(createElement(GroupWorkerStrip, {
      group: value, stoppingWorkerId: null, onOpenWorker, onStopWorker,
    }))
    const strip = host.querySelector<HTMLElement>('[data-group-worker-strip]')
    expect(strip?.classList.contains('chat-worker-strip')).toBe(true)
    expect(strip?.textContent).toContain('Ship it')
    expect(host.textContent).toContain('Worker dispatch')
    expect(host.querySelectorAll('[data-group-worker-strip-row]')).toHaveLength(1)
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Open')
    await act(async () => { open?.click() })
    expect(onOpenWorker).toHaveBeenCalledWith(expect.objectContaining({ id: 'wrk_1' }))
    const stop = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Stop')
    await act(async () => { stop?.click() })
    expect(onStopWorker).toHaveBeenCalledWith(expect.objectContaining({ id: 'wrk_1' }))
  })

  it('lists active workers else the most recent finished one', async () => {
    const worker = (id: string, status: string, updatedAt: string) => ({
      id, title: id, status, branch: `icode/${id}`, branchLabel: `icode/${id}`,
      botHostId: 'hst_local', botId: 'bot_nova', createdAt: '2026-12-01T10:00:00.000Z', updatedAt,
    })
    const finished = group({
      members: [member({
        activeWorkers: [
          worker('wrk_old', 'completed', '2026-12-01T10:00:00.000Z') as never,
          worker('wrk_new', 'completed', '2026-12-01T11:00:00.000Z') as never,
        ],
      })],
    })
    const finishedHost = await render(createElement(GroupWorkerStrip, {
      group: finished, stoppingWorkerId: null, onStopWorker: vi.fn(),
    }))
    expect(Array.from(finishedHost.querySelectorAll('[data-group-worker-strip-row]'))
      .map((row) => row.getAttribute('data-group-worker-strip-row'))).toEqual(['wrk_new'])
    const finishedRow = finishedHost.querySelector('[data-group-worker-strip-row="wrk_new"]')
    expect(finishedRow?.getAttribute('data-group-worker-strip-state')).toBe('recent')
    expect(finishedHost.textContent).toContain('Recently finished')
    expect(finishedHost.textContent).toContain('Completed')
    expect(finishedHost.textContent).not.toContain('Worker dispatch')
    expect(Array.from(finishedHost.querySelectorAll('button'))
      .some((button) => button.textContent?.trim() === 'Stop')).toBe(false)
    await act(async () => { root?.unmount() })
    root = null
    container?.remove()

    const active = group({
      members: [member({
        activeWorkers: [
          worker('wrk_done', 'completed', '2026-12-01T11:00:00.000Z') as never,
          worker('wrk_run', 'running', '2026-12-01T10:00:00.000Z') as never,
        ],
      })],
    })
    const activeHost = await render(createElement(GroupWorkerStrip, {
      group: active, stoppingWorkerId: null, onStopWorker: vi.fn(),
    }))
    expect(Array.from(activeHost.querySelectorAll('[data-group-worker-strip-row]'))
      .map((row) => row.getAttribute('data-group-worker-strip-row'))).toEqual(['wrk_run'])
    expect(activeHost.querySelector('[data-group-worker-strip-row="wrk_run"]')
      ?.getAttribute('data-group-worker-strip-state')).toBe('active')
    expect(activeHost.textContent).toContain('Worker dispatch')
  })
})
