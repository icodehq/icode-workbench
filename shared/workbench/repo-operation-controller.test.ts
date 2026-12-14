import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '@shared/client/types/repo'
import {
  RepoOperationController,
  type RepoOperationStatus,
  type SocketLike,
} from '@shared/workbench/repo-operation-controller'

const repo: Repo = {
  id: 'repo_1',
  path: '/home/u/project',
  name: 'project',
  defaultBranch: 'main',
  available: true,
  preparation: {
    state: 'preparing',
    phase: 'queued',
    detail: '',
    attempts: 1,
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []
  closed = false

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
  }

  open(): void {
    this.onopen?.()
  }

  frame(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) })
  }

  serverClose(): void {
    this.onclose?.()
  }
}

async function setup() {
  const socket = new FakeSocket()
  const statuses: RepoOperationStatus[] = []
  const requestTicket = vi.fn(async () => ({ ticket: 'ws_ticket', expiresAt: '2026-01-01' }))
  const createSocket = vi.fn(() => socket)
  const controller = new RepoOperationController({
    hostId: 'host/one',
    onStatus: (status) => statuses.push(status),
    requestTicket,
    createSocket,
    socketOrigin: 'https://icode.example/',
  })
  return { controller, socket, statuses, requestTicket, createSocket }
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}

describe('RepoOperationController', () => {
  it('requests a ticket, opens the socket, and sends the start frame', async () => {
    const { controller, socket, requestTicket, createSocket } = await setup()
    controller.start({
      operation: 'init',
      path: '/home/u/project',
      identity: { name: 'A', email: 'a@example.com' },
    })
    await flush()

    expect(requestTicket).toHaveBeenCalledTimes(1)
    expect(createSocket).toHaveBeenCalledWith(
      'wss://icode.example/v1/hosts/host%2Fone/repo-operations/ws?ticket=ws_ticket',
    )
    socket.open()
    expect(JSON.parse(socket.sent[0] ?? '{}')).toEqual({
      type: 'start',
      operation: 'init',
      path: '/home/u/project',
      identity: { name: 'A', email: 'a@example.com' },
    })
  })

  it('tracks started, progress, and done frames', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'retry', repoId: 'repo_1' })
    await flush()
    socket.open()
    socket.frame({ type: 'ready' })
    socket.frame({ type: 'started', repository: repo })
    socket.frame({ type: 'progress', phase: 'staging', detail: 'Staging files' })
    socket.frame({ type: 'done', repository: { ...repo, preparation: { ...repo.preparation!, state: 'ready' } } })

    expect(statuses.some((status) => status.phase === 'running' && status.repository?.id === 'repo_1')).toBe(true)
    expect(statuses.some((status) => status.progress?.phase === 'staging')).toBe(true)
    const last = statuses[statuses.length - 1]
    expect(last?.phase).toBe('done')
    expect(last?.repository?.preparation?.state).toBe('ready')
    expect(socket.closed).toBe(true)
  })

  it('exposes the operation ID and credential outcome on done', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'clone', url: 'https://example.com/repo.git', parent: '/tmp', name: 'repo' })
    await flush()
    socket.open()
    socket.frame({ type: 'started', streamId: 'str_1' })
    socket.frame({
      type: 'done',
      streamId: 'str_1',
      repository: repo,
      destination: '/tmp/repo',
      credential: { used: true, persistence: 'save-available' },
    })

    const last = statuses[statuses.length - 1]
    expect(last?.operationId).toBe('str_1')
    expect(last?.credential).toEqual({ used: true, persistence: 'save-available' })
    expect(JSON.parse(socket.sent[0] ?? '{}')).toMatchObject({
      type: 'start', operation: 'clone', url: 'https://example.com/repo.git', parent: '/tmp', name: 'repo',
    })
  })

  it('carries a failed operation error code and message', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'init', path: '/home/u/project' })
    await flush()
    socket.open()
    socket.frame({ type: 'started', repository: repo })
    socket.frame({
      type: 'failed',
      repository: repo,
      error: { code: 'git_identity_missing', message: 'Set an author identity.' },
    })

    const last = statuses[statuses.length - 1]
    expect(last).toMatchObject({
      phase: 'failed',
      code: 'git_identity_missing',
      message: 'Set an author identity.',
    })
  })

  it('reports a socket close after start as background work, not an error', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'init', path: '/home/u/project' })
    await flush()
    socket.open()
    socket.frame({ type: 'started', repository: repo })
    socket.serverClose()

    const last = statuses[statuses.length - 1]
    expect(last?.phase).toBe('closed')
    expect(last?.background).toBe(true)
    expect(last?.message).toContain('background')
  })

  it('fails when the socket closes before the operation starts', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'init', path: '/home/u/project' })
    await flush()
    socket.open()
    socket.serverClose()
    expect(statuses[statuses.length - 1]?.phase).toBe('error')
  })

  it('sends a cancel frame and ignores late tickets after dispose', async () => {
    const { controller, socket, statuses } = await setup()
    controller.start({ operation: 'init', path: '/home/u/project' })
    await flush()
    socket.open()
    controller.cancel()
    expect(JSON.parse(socket.sent[1] ?? '{}')).toEqual({ type: 'cancel' })

    const before = statuses.length
    controller.dispose()
    socket.frame({ type: 'started', repository: repo })
    expect(statuses.length).toBe(before)
  })
})
