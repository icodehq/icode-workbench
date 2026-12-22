import { describe, expect, it } from 'vitest'
import { parsePairingPayload } from '../protocol/pairing'
import { base64Decode } from '../protocol/base64'
import { deviceIdentityFromPrivateKey, verifyPairProof } from '../protocol/device-key'
import { claimDevice, ClaimError } from './claim'
import { HostUnreachableError } from './errors'
import type { HttpRequest, HttpResponse, Transport } from './types'

const now = Date.now()
const payload = {
  v: 1,
  id: 'ins_1',
  s: ['https://192.168.1.2:6768', 'https://10.0.0.2:6768'],
  t: 'pair_ticket',
  exp: now + 60_000,
  fp: `sha256:${'b'.repeat(64)}`,
  api: 2,
}
const identity = deviceIdentityFromPrivateKey(Uint8Array.from({ length: 32 }, (_, i) => i + 3))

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

describe('claimDevice', () => {
  it('fails over across endpoints and signs the pairing proof', async () => {
    const { transport, requests } = fakeTransport((request) => {
      if (request.url.startsWith('https://192.168.1.2')) throw new Error('connection refused')
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          deviceId: 'dev_1',
          deviceToken: 'mdt_token',
          instanceId: 'ins_1',
          apiVersion: 2,
          name: 'LAPTOP-1',
        }),
      }
    })
    const result = await claimDevice(
      parsePairingPayload(JSON.stringify(payload), now),
      identity,
      { deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0' },
      transport,
    )
    expect(result).toMatchObject({
      endpoint: 'https://10.0.0.2:6768',
      deviceId: 'dev_1',
      deviceToken: 'mdt_token',
      instanceId: 'ins_1',
      name: 'LAPTOP-1',
    })
    expect(requests).toHaveLength(2)
    const sent = requests[1]
    expect(sent?.fingerprint).toBe(payload.fp)
    const body = JSON.parse(sent?.body ?? '{}') as Record<string, string>
    expect(body.ticket).toBe('pair_ticket')
    expect(body.deviceName).toBe('iPhone')
    expect(verifyPairProof(
      base64Decode(body.publicKey ?? ''),
      'pair_ticket',
      base64Decode(body.proof ?? ''),
    )).toBe(true)
  })

  it('stops on a rejected pairing code', async () => {
    const { transport } = fakeTransport(() => ({
      status: 401,
      headers: {},
      body: JSON.stringify({ error: { code: 'invalid_pairing', message: 'pairing code is invalid or expired' } }),
    }))
    await expect(claimDevice(
      parsePairingPayload(JSON.stringify(payload), now),
      identity,
      { deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0' },
      transport,
    )).rejects.toMatchObject({ code: 'invalid_pairing' })
  })

  it('rejects a response from the wrong desktop instance', async () => {
    const { transport } = fakeTransport(() => ({
      status: 200,
      headers: {},
      body: JSON.stringify({
        deviceId: 'dev_1', deviceToken: 'mdt_token', instanceId: 'ins_other', apiVersion: 2,
      }),
    }))
    await expect(claimDevice(
      parsePairingPayload(JSON.stringify(payload), now),
      identity,
      { deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0' },
      transport,
    )).rejects.toBeInstanceOf(ClaimError)
  })

  it('reports unreachable when every endpoint fails', async () => {
    const { transport } = fakeTransport(() => {
      throw new Error('network down')
    })
    await expect(claimDevice(
      parsePairingPayload(JSON.stringify(payload), now),
      identity,
      { deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0' },
      transport,
    )).rejects.toBeInstanceOf(HostUnreachableError)
  })

  it('explains a certificate fingerprint mismatch without leaking native details', async () => {
    const { transport } = fakeTransport(() => {
      throw new Error('javax.net.ssl.SSLPeerUnverifiedException: certificate fingerprint mismatch')
    })
    await expect(claimDevice(
      parsePairingPayload(JSON.stringify(payload), now),
      identity,
      { deviceName: 'iPhone', platform: 'ios', appVersion: '0.1.0' },
      transport,
    )).rejects.toThrow('The desktop security key does not match this pairing code.')
  })
})
