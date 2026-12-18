import { describe, expect, it } from 'vitest'
import type { PairedHost } from '../storage/catalog'
import { HostClient } from './host-client'
import { ApiRequestError, DeviceRevokedError } from './errors'
import type { HttpRequest, HttpResponse, Transport } from './types'
import { loadInstanceTree } from './tree'

const host: PairedHost = {
  instanceId: 'ins_1',
  name: 'LAPTOP-1',
  endpoints: [
    { name: 'lan1', url: 'https://192.168.1.2:6768' },
    { name: 'lan2', url: 'https://10.0.0.2:6768' },
  ],
  fingerprint: `sha256:${'c'.repeat(64)}`,
  deviceId: 'dev_1',
  addedAt: '2026-12-18T00:00:00.000Z',
  lastConnectedAt: null,
}

function fakeTransport(handler: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>): {
  transport: Transport
  requests: HttpRequest[]
} {
  const requests: HttpRequest[] = []
  return {
    requests,
    transport: {
      async request(input) {
        requests.push(input)
        return handler(input)
      },
      openSocket: () => () => undefined,
    },
  }
}

function json(body: unknown, status = 200): HttpResponse {
  return { status, headers: {}, body: JSON.stringify(body) }
}

describe('HostClient', () => {
  it('probes endpoints, validates the instance and sends the device token', async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.url.startsWith('https://192.168.1.2')) throw new Error('timeout')
      if (request.url.endsWith('/m/v1/me')) {
        return json({
          instanceId: 'ins_1', name: 'LAPTOP-1', deviceId: 'dev_1',
          deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0', apiVersion: 2,
        })
      }
      if (request.url.endsWith('/m/v1/hosts')) return json({ hosts: [] })
      return json({ error: { code: 'not_found', message: 'nope' } }, 404)
    })
    const client = new HostClient(host, transport, async () => 'mdt_token')
    const me = await client.connect()
    expect(me.instanceId).toBe('ins_1')
    expect(client.endpoint).toBe('https://10.0.0.2:6768')
    await client.request('/m/v1/hosts')
    expect(requests).toHaveLength(3)
    expect(requests[1]?.headers?.authorization).toBe('Bearer mdt_token')
    expect(requests[2]?.fingerprint).toBe(host.fingerprint)
  })

  it('turns device_revoked into a terminal error', async () => {
    const { transport } = fakeTransport(() => json({
      error: { code: 'device_revoked', message: 'mobile device has been revoked' },
    }, 401))
    const client = new HostClient(host, transport, async () => 'mdt_token')
    await expect(client.connect()).rejects.toBeInstanceOf(DeviceRevokedError)
  })

  it('retries a request on another endpoint after a network failure', async () => {
    let failSecond = true
    const { transport } = fakeTransport((request) => {
      if (request.url.startsWith('https://10.0.0.2')) {
        if (request.url.endsWith('/m/v1/me')) {
          return json({
            instanceId: 'ins_1', name: 'LAPTOP-1', deviceId: 'dev_1',
            deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0', apiVersion: 2,
          })
        }
        if (failSecond) {
          failSecond = false
          throw new Error('connection reset')
        }
        return json({ hosts: [] })
      }
      throw new Error('unreachable')
    })
    const client = new HostClient(host, transport, async () => 'mdt_token')
    await client.connect()
    // The active endpoint's next call fails, connect() is re-run against the
    // remaining endpoint, and request() retries on the active endpoint.
    const result = await client.request<{ hosts: unknown[] }>('/m/v1/hosts')
    expect(result.hosts).toEqual([])
  })

  it('fetches binary previews and opens a ticket-authenticated pinned socket', async () => {
    const requests: HttpRequest[] = []
    const sockets: Array<{ url: string; fingerprint: string }> = []
    const transport: Transport = {
      async request(input) {
        requests.push(input)
        if (input.url.endsWith('/m/v1/ws-tickets')) return json({ ticket: 'tkt_1', expiresAt: '' })
        if (input.url.endsWith('/preview')) {
          return { status: 200, headers: { 'Content-Type': 'image/png' }, body: '', bodyBase64: 'cG5n' }
        }
        return json({}, 404)
      },
      openSocket(input) {
        sockets.push({ url: input.url, fingerprint: input.fingerprint })
        return () => undefined
      },
    }
    const client = new HostClient(host, transport, async () => 'mdt_token')
    const preview = await client.requestBase64('/m/v1/hosts/hst_1/sessions/ses_1/attachments/att_1/preview')
    expect(preview).toEqual({ mime: 'image/png', base64: 'cG5n' })
    expect(requests[0]?.responseEncoding).toBe('base64')
    const close = await client.openEventSocket('hst_1', {})
    expect(close).toBeTypeOf('function')
    expect(sockets[0]).toEqual({
      url: 'wss://192.168.1.2:6768/m/v1/hosts/hst_1/events?ticket=tkt_1',
      fingerprint: host.fingerprint,
    })
    expect(requests[1]?.body).toBe(JSON.stringify({ purpose: 'events', hostId: 'hst_1' }))
  })

  it('surfaces API errors', async () => {
    const { transport } = fakeTransport((request) => {
      if (request.url.endsWith('/m/v1/me')) {
        return json({
          instanceId: 'ins_1', name: 'LAPTOP-1', deviceId: 'dev_1',
          deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0', apiVersion: 2,
        })
      }
      return json({ error: { code: 'host_offline', message: 'host is offline' } }, 503)
    })
    const client = new HostClient(host, transport, async () => 'mdt_token')
    await client.connect()
    await expect(client.request('/m/v1/hosts/foo/repos')).rejects.toBeInstanceOf(ApiRequestError)
  })
})

describe('loadInstanceTree', () => {
  it('groups hosts, repos, worktrees and sessions and skips offline hosts', async () => {
    const { transport } = fakeTransport((request) => {
      const url = new URL(request.url)
      if (url.pathname === '/m/v1/me') {
        return json({
          instanceId: 'ins_1', name: 'LAPTOP-1', deviceId: 'dev_1',
          deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0', apiVersion: 2,
        })
      }
      if (url.pathname === '/m/v1/hosts') {
        return json({
          hosts: [
            { id: 'hst_1', name: 'This PC', online: true, platform: 'windows', arch: 'amd64', version: '0.80', revoked: false, lastSeenAt: null },
            { id: 'hst_2', name: 'Offline host', online: false, platform: 'linux', arch: 'amd64', version: '0.80', revoked: false, lastSeenAt: null },
          ],
        })
      }
      if (url.pathname === '/m/v1/hosts/hst_1/repos') {
        return json({
          repositories: [{ id: 'repo_1', path: '/code/app', name: 'app', defaultBranch: 'main', available: true }],
        })
      }
      if (url.pathname === '/m/v1/hosts/hst_1/repos/repo_1/worktrees') {
        return json({
          worktrees: [{ id: 'wt_1', repoId: 'repo_1', kind: 'primary', path: '/code/app', branch: 'main', state: 'ready', locked: false }],
          truncated: false,
        })
      }
      if (url.pathname === '/m/v1/hosts/hst_1/sessions') {
        expect(url.searchParams.get('worktreeId')).toBe('wt_1')
        return json({
          sessions: [{ id: 'ses_1', worktreeId: 'wt_1', title: 'Fix race', harness: 'claude', state: 'live', updatedAt: '' }],
          truncated: false,
        })
      }
      return json({ error: { code: 'not_found', message: 'not found' } }, 404)
    })
    const client = new HostClient(host, transport, async () => 'mdt_token')
    await client.connect()
    const tree = await loadInstanceTree(client)
    expect(tree).toHaveLength(2)
    expect(tree[0]?.host.name).toBe('This PC')
    expect(tree[0]?.repos[0]?.worktrees[0]?.sessions[0]?.title).toBe('Fix race')
    expect(tree[1]?.repos).toEqual([])
  })
})
