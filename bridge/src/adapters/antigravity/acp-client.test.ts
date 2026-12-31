import { describe, expect, it } from 'vitest'
import { AcpClient, type AcpExitInfo } from './acp-client'

interface ExitResult {
  reason: string
  info: AcpExitInfo
}

function startNode(script: string): Promise<ExitResult> {
  return new Promise((resolve, reject) => {
    const client = new AcpClient({
      program: process.execPath,
      args: ['-e', script],
      cwd: process.cwd(),
      env: process.env,
      onNotification: () => undefined,
      onRequest: async () => ({}),
      onExit: (reason, info) => resolve({ reason, info }),
    })
    setTimeout(() => {
      void client.close()
      reject(new Error('timed out waiting for node child to exit'))
    }, 5_000).unref()
  })
}

describe('AcpClient exit reporting', () => {
  it('keeps the legacy message when stderr is empty', async () => {
    const exit = await startNode('process.exit(1)')
    expect(exit.reason).toBe('Antigravity exited with code 1')
    expect(exit.info).toEqual({ code: 1, signal: null })
  })

  it('appends the sanitized stderr tail to the exit reason', async () => {
    const exit = await startNode(
      'process.stderr.write("\\u001b[31mfirst error\\u001b[0m\\nsecond line\\nACP-TAIL-OK: invalid state\\n"); process.exit(3)',
    )
    expect(exit.reason).toBe(
      'Antigravity exited with code 3: first error\nsecond line\nACP-TAIL-OK: invalid state',
    )
    expect(exit.info).toEqual({ code: 3, signal: null })
  })

  it('reports the signal name', async () => {
    if (process.platform === 'win32') return
    const exit = await startNode('process.kill(process.pid, "SIGTERM")')
    expect(exit.reason).toBe('Antigravity exited with signal SIGTERM')
    expect(exit.info).toEqual({ code: null, signal: 'SIGTERM' })
  })

  it('bounds captured stderr and caps the failure reason', async () => {
    const script = [
      'for (let i = 0; i < 60; i++) process.stderr.write(`line-${i}\\n`);',
      'process.stderr.write(`\\u001b[32m${"x".repeat(300)}CTRL\\u0007-${"y".repeat(600)}\\u001b[0m\\n`);',
      'process.stderr.write("LAST-LINE\\n");',
      'process.exit(2);',
    ].join('\n')
    const exit = await startNode(script)
    expect(exit.reason.startsWith('Antigravity exited with code 2: ')).toBe(true)
    expect(exit.reason.length).toBeLessThanOrEqual(1_800)
    expect(exit.reason).toContain('line-22')
    expect(exit.reason).not.toContain('line-21')
    expect(exit.reason).toContain('CTRL -')
    expect(exit.reason).not.toContain('y'.repeat(100))
    expect(exit.reason).toContain('LAST-LINE')
    expect(exit.reason).not.toMatch(/[\u001B\u0007]/)
  })

  it('falls back to non-JSON stdout lines when stderr is empty', async () => {
    const exit = await startNode('process.stdout.write("plain-stdout-error\\n"); process.exit(1)')
    expect(exit.reason).toBe('Antigravity exited with code 1: plain-stdout-error')
  })
})
