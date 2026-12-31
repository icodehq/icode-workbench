#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const logPath = process.env.ANTIGRAVITY_FIXTURE_LOG ?? ''
const stateDir = process.env.ANTIGRAVITY_FIXTURE_STATE_DIR ?? ''

let startIndex = 1
if (stateDir !== '') {
  mkdirSync(stateDir, { recursive: true })
  const startsFile = `${stateDir}/starts`
  const previous = existsSync(startsFile)
    ? Number.parseInt(readFileSync(startsFile, 'utf8').trim(), 10) || 0
    : 0
  startIndex = previous + 1
  writeFileSync(startsFile, String(startIndex))
}

function record(entry) {
  if (logPath === '') return
  appendFileSync(logPath, `${JSON.stringify({ start: startIndex, ...entry })}\n`)
}

function writeStderr(line) {
  if (line === undefined || line === '') return
  process.stderr.write(`${line}\n`)
}

function exitAfterFlush(code) {
  setTimeout(() => process.exit(code), 5)
}

record({
  launch: {
    argv: process.argv.slice(2),
    autoUpdateDisabled: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
    pid: process.pid,
  },
})

const failStarts = (process.env.ANTIGRAVITY_FIXTURE_FAIL_STARTS ?? '')
  .split(',')
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isFinite(value))
const failStart = failStarts.includes(startIndex)
if (failStart) {
  const message = process.env.ANTIGRAVITY_FIXTURE_FAIL_STDERR ?? 'ACP-FAIL-0: invalid session state'
  record({ event: 'fail-start', message })
  writeStderr(message)
  exitAfterFlush(Number.parseInt(process.env.ANTIGRAVITY_FIXTURE_FAIL_CODE ?? '1', 10))
}

const idleExitStarts = (process.env.ANTIGRAVITY_FIXTURE_IDLE_EXIT_STARTS ?? '')
  .split(',')
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isFinite(value))

let currentSessionId = process.env.ANTIGRAVITY_FIXTURE_SESSION_ID ?? 'agy-session-1'
let idleExitScheduled = false
let shuttingDown = false
let messageCounter = 0

function send(frame, done) {
  record({ out: frame })
  const line = `${JSON.stringify(frame)}\n`
  if (done === undefined) {
    process.stdout.write(line)
    return
  }
  process.stdout.write(line, done)
}

function sendUpdate(update, done) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: currentSessionId, update },
  }, done)
}

function exitMidTurn(stderr, partialText) {
  shuttingDown = true
  sendUpdate(
    {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: partialText },
      messageId: `msg-${startIndex}-mid`,
    },
    () => {
      record({ event: 'mid-turn-exit', code: 1, ...(stderr === '' ? { stderr: '' } : {}) })
      writeStderr(stderr)
      setTimeout(() => process.exit(1), 10)
    },
  )
}

function scheduleIdleExit() {
  if (idleExitScheduled || !idleExitStarts.includes(startIndex)) return
  idleExitScheduled = true
  shuttingDown = true
  const delay = Number.parseInt(process.env.ANTIGRAVITY_FIXTURE_IDLE_EXIT_DELAY_MS ?? '20', 10)
  const code = Number.parseInt(process.env.ANTIGRAVITY_FIXTURE_IDLE_EXIT_CODE ?? '1', 10)
  setTimeout(() => {
    const stderr = process.env.ANTIGRAVITY_FIXTURE_IDLE_STDERR
    record({ event: 'idle-exit', code })
    writeStderr(stderr)
    exitAfterFlush(code)
  }, delay)
}

function startPrompt(frame) {
  const parts = Array.isArray(frame.params?.prompt) ? frame.params.prompt : []
  const text = parts
    .filter((part) => part?.type === 'text')
    .map((part) => String(part.text))
    .join('')

  if (text.includes('exit-mid-turn')) {
    const stderr = process.env.ANTIGRAVITY_FIXTURE_MID_TURN_STDERR ?? 'mid-turn stderr: ACP-BOOM-42'
    exitMidTurn(stderr, 'partial-before-exit')
    return
  }
  if (text.includes('exit-no-stderr')) {
    exitMidTurn('', 'partial-before-exit')
    return
  }

  const prefix = process.env.ANTIGRAVITY_FIXTURE_REPLY_PREFIX ?? 'reply:'
  messageCounter += 1
  sendUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `${prefix}${text}` },
    messageId: `msg-${messageCounter}`,
  })
  send({
    jsonrpc: '2.0',
    id: frame.id,
    result: { stopReason: 'end_turn', usage: { totalTokens: 9, inputTokens: 5, outputTokens: 4 } },
  })
  scheduleIdleExit()
}

if (!failStart) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  lines.on('line', (line) => {
    if (shuttingDown || line.trim() === '') return
    let frame
    try {
      frame = JSON.parse(line)
    } catch {
      return
    }
    record({ in: frame })
    if (frame.method === undefined && frame.id !== undefined) return
    if (frame.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: frame.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: true, embeddedContext: true },
            sessionCapabilities: { resume: {}, close: {}, load: {} },
            _meta: {
              antigravity: {
                tier: true,
                systemPrompt: { append: true },
                autoReview: true,
                turnUsage: true,
              },
            },
          },
          authMethods: [{ id: 'oauth-personal', name: 'Continue with Google' }],
        },
      })
      return
    }
    if (frame.method === 'session/new') {
      currentSessionId = process.env.ANTIGRAVITY_FIXTURE_SESSION_ID ?? 'agy-session-1'
      send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: currentSessionId } })
      return
    }
    if (frame.method === 'session/load' || frame.method === 'session/resume') {
      if (typeof frame.params?.sessionId === 'string' && frame.params.sessionId !== '') {
        currentSessionId = frame.params.sessionId
      }
      send({ jsonrpc: '2.0', id: frame.id, result: {} })
      return
    }
    if (frame.method === 'session/prompt') {
      startPrompt(frame)
      return
    }
    if (frame.method === 'session/cancel') {
      return
    }
    if (frame.method === 'session/close') {
      send({ jsonrpc: '2.0', id: frame.id, result: {} })
      shuttingDown = true
      setTimeout(() => process.exit(0), 20)
      return
    }
    if (frame.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32601, message: `Method not found: ${frame.method}` },
      })
    }
  })

  process.on('SIGTERM', () => process.exit(0))
  process.stdin.on('end', () => process.exit(0))
}
