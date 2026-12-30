#!/usr/bin/env node
// Deterministic Pi RPC harness fixture for real icode-bridge continuity tests.
// It implements just enough of the Pi JSONL RPC protocol used by the bridge
// pi adapter: get_state, prompt, abort, permission confirm, and select/input
// questions. Prompts containing "permission" or "question" pause until the
// matching extension_ui_response arrives, so host/API/bridge restarts can be
// verified while a turn is genuinely in flight.
import fs from 'node:fs'

const logPath = process.env.FAKE_PI_LOG || ''
const sessionId = 'pi-session-' + process.pid
let pendingDialog = null
let currentTurnText = ''
let promptSeq = 0

function log(entry) {
  if (!logPath) return
  try {
    fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, sessionId, ...entry }) + '\n')
  } catch {
    // best effort
  }
}

function send(value) {
  process.stdout.write(JSON.stringify(value) + '\n')
}

function completeTurn(text) {
  send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
  send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } })
  send({ type: 'agent_settled' })
}

function handleLine(line) {
  if (!line.trim()) return
  let record
  try {
    record = JSON.parse(line)
  } catch {
    return
  }
  if (record.type === 'extension_ui_response') {
    const dialog = pendingDialog
    if (!dialog || dialog.id !== record.id) return
    pendingDialog = null
    log({ type: 'dialog_response', id: record.id, confirmed: record.confirmed, value: record.value })
    if (dialog.kind === 'confirm') {
      completeTurn(record.confirmed === false ? 'DENIED' : 'APPROVED')
    } else {
      completeTurn('ANSWERED:' + String(record.value ?? ''))
    }
    return
  }
  switch (record.type) {
    case 'get_state':
      send({
        type: 'response', command: 'get_state', success: true,
        data: { sessionId, sessionFile: '/tmp/' + sessionId + '.jsonl' },
      })
      return
    case 'prompt': {
      const text = String(record.message ?? '')
      promptSeq += 1
      log({ type: 'prompt', seq: promptSeq, text })
      send({ type: 'response', command: 'prompt', success: true })
      currentTurnText = text
      const lower = text.toLowerCase()
      if (lower.includes('permission')) {
        pendingDialog = { id: 'ui-' + promptSeq, kind: 'confirm' }
        send({
          type: 'extension_ui_request', id: pendingDialog.id, method: 'confirm',
          title: 'Allow the test tool?', messageText: 'Run a deterministic test tool',
        })
        return
      }
      if (lower.includes('question')) {
        pendingDialog = { id: 'q-' + promptSeq, kind: 'select' }
        send({
          type: 'extension_ui_request', id: pendingDialog.id, method: 'select',
          title: 'Choose a test option', messageText: 'Pick one', options: ['A', 'B'],
        })
        return
      }
      if (lower.includes('slow')) {
        log({ type: 'slow_turn_started', seq: promptSeq, text })
        setTimeout(() => {
          completeTurn('SLOW:' + text)
          log({ type: 'slow_turn_finished', seq: promptSeq })
        }, 2500)
        return
      }
      completeTurn('OK:' + text)
      return
    }
    case 'abort':
      send({ type: 'response', command: 'abort', success: true })
      if (pendingDialog) {
        pendingDialog = null
        send({ type: 'agent_settled', aborted: true })
      }
      return
    default:
      if (typeof record.type === 'string') {
        send({ type: 'response', command: record.type, success: true })
      }
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    handleLine(line)
  }
})
process.stdin.on('end', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))
log({ type: 'started', argv: process.argv.slice(2), turn: currentTurnText })
