#!/usr/bin/env node
/**
 * Minimal Codex app-server used for the real-Electron context-usage check.
 * It speaks the Codex JSON-RPC protocol consumed by icode-bridge's real Codex
 * adapter, including the real `thread/tokenUsage/updated` notification shape
 * that carries `last.totalTokens` and `modelContextWindow`.
 */
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli 0.170.0\n')
  process.exit(0)
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
let turnCounter = 0
let currentTurnId = null
let currentThreadId = 'thread-recording'

function send(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`)
}

function sendTurnUsage(turnId) {
  send({
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: currentThreadId,
      turnId,
      tokenUsage: {
        last: { totalTokens: 16000 },
        total: { totalTokens: 24000 },
        modelContextWindow: 200000,
      },
    },
  })
}

function completeTurn(turnId, text) {
  send({
    method: 'item/agentMessage/delta',
    params: { threadId: currentThreadId, turnId, itemId: 'message-usage', delta: text },
  })
  send({
    method: 'item/completed',
    params: {
      threadId: currentThreadId,
      turnId,
      item: { type: 'agentMessage', id: 'message-usage', text },
      completedAtMs: Date.now(),
    },
  })
  send({
    method: 'turn/completed',
    params: {
      threadId: currentThreadId,
      turn: { id: turnId, status: 'completed', error: null },
    },
  })
  currentTurnId = null
}

function startTurn(turnId, text) {
  currentTurnId = turnId
  send({
    method: 'turn/started',
    params: { threadId: currentThreadId, turn: { id: turnId, status: 'inProgress', error: null } },
  })
  sendTurnUsage(turnId)
  const reply = /context|usage|ring/i.test(text)
    ? 'Context window usage is 8% (16k / 200k tokens).'
    : 'Codex turn complete.'
  setTimeout(() => completeTurn(turnId, reply), 120)
}

lines.on('line', (line) => {
  if (line.trim() === '') return
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (frame.method === 'initialize') {
    send({ id: frame.id, result: { userAgent: 'codex-recording-fixture' } })
    return
  }
  if (frame.method === 'initialized') return
  if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
    currentThreadId = frame.params?.threadId ?? 'thread-recording'
    send({ id: frame.id, result: { thread: { id: currentThreadId } } })
    return
  }
  if (frame.method === 'skills/list') {
    send({ id: frame.id, result: { data: [{ cwd: process.cwd(), errors: [], skills: [] }] } })
    return
  }
  if (frame.method === 'turn/start') {
    turnCounter += 1
    const turnId = `turn-recording-${turnCounter}`
    send({ id: frame.id, result: { turn: { id: turnId, status: 'inProgress', error: null } } })
    const text = Array.isArray(frame.params?.input)
      ? frame.params.input.map((item) => item?.text ?? '').join('')
      : ''
    setTimeout(() => startTurn(turnId, text), 10)
    return
  }
  if (frame.method === 'turn/steer') {
    send({ id: frame.id, result: {} })
    return
  }
  if (frame.method === 'turn/interrupt') {
    const interrupted = currentTurnId
    currentTurnId = null
    send({ id: frame.id, result: {} })
    if (interrupted !== null) {
      send({
        method: 'turn/completed',
        params: { threadId: currentThreadId, turn: { id: interrupted, status: 'interrupted', error: null } },
      })
    }
    return
  }
  if (frame.id !== undefined) {
    send({ id: frame.id, result: {} })
  }
})

process.on('SIGTERM', () => process.exit(0))
process.stdin.on('end', () => process.exit(0))
