#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
const logPath = process.env.CODEX_FIXTURE_LOG
let turnCounter = 0
let pendingApproval = null
let pendingQuestion = null
let currentTurnId = null

function send(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`)
}

function record(value) {
  if (logPath !== undefined) appendFileSync(logPath, `${JSON.stringify(value)}\n`)
}

function completeTurn(text) {
  send({ method: 'item/agentMessage/delta', params: {
    threadId: 'thread-fixture',
    turnId: currentTurnId,
    itemId: 'message-1',
    delta: text,
  } })
  send({ method: 'item/completed', params: {
    threadId: 'thread-fixture',
    turnId: currentTurnId,
    item: { type: 'agentMessage', id: 'message-1', text },
    completedAtMs: Date.now(),
  } })
  send({ method: 'turn/completed', params: {
    threadId: 'thread-fixture',
    turn: { id: currentTurnId, status: 'completed', error: null },
  } })
  currentTurnId = null
}

function startTurn(text) {
  turnCounter += 1
  currentTurnId = `turn-fixture-${turnCounter}`
  send({ method: 'turn/started', params: {
    threadId: 'thread-fixture',
    turn: { id: currentTurnId, status: 'inProgress', error: null },
  } })
  record({ started: currentTurnId })
  if (text.toLowerCase().includes('permission')) {
    send({
      id: 900,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId: 'thread-fixture',
        turnId: currentTurnId,
        itemId: 'command-1',
        approvalId: 'approval-1',
        command: 'touch fixture.txt',
        reason: 'The fixture needs to write a file.',
        cwd: process.cwd(),
      },
    })
    return
  }
  if (text.toLowerCase().includes('hold')) {
    return
  }
  if (text.toLowerCase().includes('question')) {
    send({
      id: 901,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'thread-fixture',
        turnId: currentTurnId,
        itemId: 'question-1',
        questions: [{
          id: 'choice',
          header: 'Pick a fixture option',
          question: 'Which option?',
          isOther: false,
          isSecret: false,
          options: [
            { label: 'A', description: 'First option' },
            { label: 'B', description: 'Second option' },
          ],
        }],
        isBlocking: true,
      },
    })
    return
  }
  setTimeout(() => completeTurn('OK'), 5)
}

lines.on('line', (line) => {
  if (line.trim() === '') return
  const frame = JSON.parse(line)
  if (frame.method === 'initialize') {
    send({ id: frame.id, result: { userAgent: 'fixture' } })
    return
  }
  if (frame.method === 'initialized') return
  if (frame.method === 'thread/start') {
    record({ thread: 'start', params: frame.params })
    send({ id: frame.id, result: { thread: { id: 'thread-fixture' } } })
    return
  }
  if (frame.method === 'skills/list') {
    record({ skills: frame.params })
    send({ id: frame.id, result: { data: [{
      cwd: process.cwd(),
      errors: [],
      skills: [{
        name: 'fixture-skill',
        description: 'Fixture skill',
        enabled: true,
        path: '/fixture/SKILL.md',
        scope: 'repo',
      }],
    }] } })
    return
  }
  if (frame.method === 'thread/resume') {
    record({ thread: 'resume', params: frame.params })
    send({ id: frame.id, result: { thread: { id: frame.params?.threadId ?? 'thread-fixture' } } })
    return
  }
  if (frame.method === 'turn/start') {
    record({ turn: frame.params })
    const id = `turn-fixture-${turnCounter + 1}`
    send({ id: frame.id, result: { turn: { id, status: 'inProgress', error: null } } })
    const text = Array.isArray(frame.params?.input)
      ? frame.params.input.map((item) => item?.text ?? '').join('')
      : ''
    setTimeout(() => startTurn(text), 5)
    return
  }
  if (frame.method === 'turn/steer') {
    record({ steer: frame.params })
    send({ id: frame.id, result: {} })
    return
  }
  if (frame.method === 'turn/interrupt') {
    const interrupted = currentTurnId
    currentTurnId = null
    send({ id: frame.id, result: {} })
    if (interrupted !== null) {
      send({ method: 'turn/completed', params: {
        threadId: 'thread-fixture',
        turn: { id: interrupted, status: 'interrupted', error: null },
      } })
    }
    return
  }
  if (frame.id === 900) {
    pendingApproval = frame.result
    record({ approval: frame.result })
    setTimeout(() => completeTurn('APPROVED'), 5)
    return
  }
  if (frame.id === 901) {
    pendingQuestion = frame.result
    record({ question: frame.result })
    setTimeout(() => completeTurn('ANSWERED'), 5)
    return
  }
  if (frame.id !== undefined) {
    send({ id: frame.id, result: {} })
  }
})

void pendingApproval
void pendingQuestion
process.on('SIGTERM', () => process.exit(0))
process.stdin.on('end', () => process.exit(0))
