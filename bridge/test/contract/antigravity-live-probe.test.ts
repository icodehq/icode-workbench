import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { closeChild } from '../../src/process/child'
import { spawnCommand } from '../../src/process/command'
import { onLines } from '../../src/process/lines'
import {
  ANTIGRAVITY_AGENT_NAME,
  ANTIGRAVITY_INITIALIZE_PARAMS,
  parseAntigravityInitialize,
} from '../../src/adapters/antigravity/handshake'

const agyAvailable = (() => {
  try {
    const result = spawnSync('agy', ['--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
    })
    return result.status === 0 && result.error === undefined
  } catch {
    return false
  }
})()

const liveIt = agyAvailable ? it : it.skip

describe('antigravity live probe', () => {
  liveIt('passes the real agy ACP initialize handshake', async () => {
    const child = spawnCommand('agy', ['acp'], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        let settled = false
        const finish = (value: unknown, error?: Error): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (error === undefined) resolve(value)
          else reject(error)
        }
        const timer = setTimeout(
          () => finish(undefined, new Error('agy acp initialize timed out')),
          15_000,
        )
        timer.unref()
        onLines(child.stdout!, (line) => {
          if (line.trim() === '') return
          let frame: any
          try {
            frame = JSON.parse(line)
          } catch {
            return
          }
          if (frame?.id !== 1 || frame?.method !== undefined) return
          if (frame.error !== undefined) {
            finish(undefined, new Error(String(frame.error?.message ?? 'initialize failed')))
          } else {
            finish(frame.result)
          }
        })
        child.on('error', (error) => finish(undefined, error))
        child.on('exit', (code) => {
          finish(undefined, new Error(`agy acp exited with code ${code ?? 'unknown'}`))
        })
        child.stdin?.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: ANTIGRAVITY_INITIALIZE_PARAMS,
        })}\n`)
      })
      const handshake = parseAntigravityInitialize(result)
      expect(handshake.agentName).toBe(ANTIGRAVITY_AGENT_NAME)
      expect(handshake.agentVersion).toMatch(/^\d+\.\d+\.\d+/)
      expect(handshake.loadSession).toBe(true)
      expect(handshake.resume).toBe(true)
      expect(handshake.systemPromptAppend).toBe(true)
      expect(handshake.authMethods).toContain('oauth-personal')
    } finally {
      await closeChild(child).catch(() => undefined)
    }
  })
})
