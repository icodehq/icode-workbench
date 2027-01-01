import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { closeChild } from './child'

class FakeChild extends EventEmitter {
  readonly pid: number
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  killCalls = 0
  onKill: (() => void) | undefined

  constructor(pid: number) {
    super()
    this.pid = pid
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true
    this.killCalls += 1
    this.onKill?.()
    return true
  }

  emitExit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function spawnUnixChild(script: string): ChildProcess {
  return spawn(process.execPath, ['-e', script], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function waitReady(child: ChildProcess): Promise<void> {
  await once(child.stdout!, 'data')
}

function forceKill(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    // Already gone.
  }
}

describe('closeChild on Windows', () => {
  it('awaits taskkill and the child exit instead of returning immediately', async () => {
    const child = new FakeChild(4242)
    let taskkillPid: number | null = null
    const started = Date.now()
    let settled = false
    const closing = closeChild(child as unknown as ChildProcess, 20, {
      platform: 'win32',
      killTimeoutMs: 1_000,
      taskkill: (pid) => {
        taskkillPid = pid
        setTimeout(() => child.emitExit(0), 90)
      },
    }).then(() => {
      settled = true
    })
    await sleep(40)
    expect(settled).toBe(false)
    expect(taskkillPid).toBe(4242)
    await closing
    expect(settled).toBe(true)
    expect(child.exitCode).toBe(0)
    expect(child.killCalls).toBe(0)
    expect(Date.now() - started).toBeGreaterThanOrEqual(80)
  })

  it('falls back to child.kill() when taskkill fails', async () => {
    const child = new FakeChild(555)
    child.onKill = () => {
      setTimeout(() => child.emitExit(null, 'SIGKILL'), 20)
    }
    await closeChild(child as unknown as ChildProcess, 20, {
      platform: 'win32',
      killTimeoutMs: 500,
      taskkill: () => Promise.reject(new Error('taskkill denied')),
    })
    expect(child.killCalls).toBe(1)
    expect(child.signalCode).toBe('SIGKILL')
  })

  it('bounds a hung taskkill and falls back to child.kill()', async () => {
    const child = new FakeChild(777)
    child.onKill = () => {
      setTimeout(() => child.emitExit(null, 'SIGKILL'), 5)
    }
    const started = Date.now()
    await closeChild(child as unknown as ChildProcess, 20, {
      platform: 'win32',
      killTimeoutMs: 120,
      taskkill: () => new Promise<void>(() => {}),
    })
    const elapsed = Date.now() - started
    expect(child.killCalls).toBe(1)
    expect(child.signalCode).toBe('SIGKILL')
    expect(elapsed).toBeGreaterThanOrEqual(100)
    expect(elapsed).toBeLessThan(2_000)
  })

  it('returns immediately when the child already exited', async () => {
    const child = new FakeChild(9)
    child.exitCode = 0
    let taskkillCalls = 0
    await closeChild(child as unknown as ChildProcess, 20, {
      platform: 'win32',
      taskkill: () => {
        taskkillCalls += 1
      },
    })
    expect(taskkillCalls).toBe(0)
    expect(child.killCalls).toBe(0)
  })
})

describe.skipIf(process.platform === 'win32')('closeChild on Unix', () => {
  it('waits until the child exits after SIGTERM', async () => {
    const child = spawnUnixChild(
      "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 90)); process.stdout.write('ready\\n'); setInterval(() => {}, 1_000)",
    )
    try {
      await waitReady(child)
      const started = Date.now()
      await closeChild(child, 2_000)
      expect(child.exitCode).toBe(0)
      expect(Date.now() - started).toBeGreaterThanOrEqual(70)
    } finally {
      forceKill(child)
    }
  })

  it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
    const child = spawnUnixChild(
      "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1_000)",
    )
    try {
      await waitReady(child)
      const started = Date.now()
      await closeChild(child, 150)
      const elapsed = Date.now() - started
      expect(elapsed).toBeGreaterThanOrEqual(140)
      expect(child.signalCode).toBe('SIGKILL')
    } finally {
      forceKill(child)
    }
  })
})
