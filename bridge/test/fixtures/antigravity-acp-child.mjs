#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const logPath = process.env.ANTIGRAVITY_FIXTURE_LOG

function record(entry) {
  if (logPath === undefined || logPath === '') return
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`)
}

if (argv.includes('models')) {
  if (process.env.ANTIGRAVITY_FIXTURE_MODELS_SIGN_IN === '1') {
    process.stderr.write('Fetching available models...\nError: Please sign in to view available models.\n')
    process.exit(1)
  }
  process.stdout.write([
    'gemini-3-pro\tGemini 3 Pro',
    'gemini-3-flash\tGemini 3 Flash',
    'gemini-3-pro\tDuplicate Entry',
    'not-a-model',
    'gemini-2.5-pro\tGemini 2.5 Pro\textra',
    '',
  ].join('\n'))
  process.exit(0)
}

const modes = [
  'old-version',
  'missing-load',
  'missing-resume',
  'missing-system-prompt',
  'auth-required',
  'resume-unavailable',
  'name-mismatch',
  'bad-protocol',
]
const mode = argv.find((arg) => modes.includes(arg)) ?? 'normal'

record({
  launch: {
    argv,
    autoUpdateDisabled: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
  },
})

function send(frame) {
  record({ out: frame })
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

function initializeResult() {
  return {
    protocolVersion: mode === 'bad-protocol' ? 2 : 1,
    agentInfo: {
      name: mode === 'name-mismatch' ? 'Other ACP Server' : 'Antigravity ACP Server',
      version: mode === 'old-version' ? '1.5.4' : '1.6.4',
    },
    agentCapabilities: {
      loadSession: mode !== 'missing-load',
      promptCapabilities: { image: true, audio: true, embeddedContext: true },
      sessionCapabilities: {
        ...(mode === 'missing-resume' ? {} : { resume: {} }),
        close: {},
        load: {},
        list: {},
        additionalDirectories: {},
        fork: {},
      },
      mcpCapabilities: { http: true },
      _meta: {
        antigravity: {
          tier: true,
          systemPrompt: { append: mode !== 'missing-system-prompt' },
          autoReview: true,
          turnUsage: true,
        },
      },
    },
    authMethods: [
      { id: 'oauth-personal', name: 'Continue with Google' },
      { id: 'gemini-api-key', name: 'Gemini API key' },
      { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform' },
    ],
  }
}

let currentSessionId = 'agy-session-1'
let pendingPrompt = null

function sendUpdate(update) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: currentSessionId, update },
  })
}

function completePrompt(result) {
  const prompt = pendingPrompt
  pendingPrompt = null
  if (prompt === null) return
  send({ jsonrpc: '2.0', id: prompt.id, result })
}

function interactionOptions(text) {
  const allowOnce = { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }
  const reject = { optionId: 'reject', name: 'Reject', kind: 'reject_once' }
  const allowAlways = {
    optionId: 'allow-always',
    name: 'Allow always',
    kind: 'allow_always',
    _meta: { 'agy.security.warning': { message: 'Broad access' } },
  }
  return text.includes('no-always') ? [allowOnce, reject] : [allowOnce, allowAlways, reject]
}

function startPrompt(frame) {
  const prompt = Array.isArray(frame.params?.prompt) ? frame.params.prompt : []
  const text = prompt
    .filter((part) => part?.type === 'text')
    .map((part) => String(part.text))
    .join('')
  const lower = text.toLowerCase()

  if (lower.includes('cancel-wait')) {
    pendingPrompt = { id: frame.id, kind: 'cancel' }
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'working' },
      messageId: 'msg-cancel',
    })
    return
  }

  if (lower.includes('error')) {
    send({
      jsonrpc: '2.0',
      id: frame.id,
      error: { code: -32002, message: 'fixture prompt failed', data: 'simulated failure' },
    })
    return
  }

  if (lower.includes('question')) {
    pendingPrompt = { id: frame.id, kind: 'question' }
    send({
      jsonrpc: '2.0',
      id: 901,
      method: 'session/request_permission',
      params: {
        sessionId: currentSessionId,
        toolCall: {
          toolCallId: 'interaction_1',
          title: 'Pick a fixture option',
          status: 'pending',
        },
        options: [
          { optionId: 'opt-a', name: 'A', kind: 'allow_once' },
          { optionId: 'opt-b', name: 'B', kind: 'allow_once' },
        ],
      },
    })
    return
  }

  if (lower.includes('permission')) {
    pendingPrompt = { id: frame.id, kind: 'permission' }
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'checking' },
      messageId: 'msg-perm',
    })
    send({
      jsonrpc: '2.0',
      id: 900,
      method: 'session/request_permission',
      params: {
        sessionId: currentSessionId,
        toolCall: {
          toolCallId: 'tool-perm',
          name: 'run_command',
          title: 'Run command?',
          kind: 'execute',
          status: 'pending',
          rawInput: { CommandLine: 'rm -rf build', Cwd: '/tmp/permission' },
          locations: [{ path: '/tmp/permission' }],
        },
        options: interactionOptions(lower),
      },
    })
    return
  }

  if (lower.includes('unknown-request')) {
    pendingPrompt = { id: frame.id, kind: 'unknown-request' }
    send({
      jsonrpc: '2.0',
      id: 902,
      method: 'fs/read_text_file',
      params: { sessionId: currentSessionId, path: '/tmp/example' },
    })
    return
  }

  pendingPrompt = { id: frame.id, kind: 'default' }
  sendUpdate({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'pondering' },
    messageId: 'msg-1',
  })
  sendUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'O' },
    messageId: 'msg-1',
  })
  sendUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'K' },
    messageId: 'msg-1',
  })
  sendUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool-1',
    name: 'run_command',
    title: 'Echo',
    kind: 'execute',
    status: 'pending',
    rawInput: { CommandLine: 'echo hi', Cwd: '/tmp/work' },
  })
  sendUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool-1',
    status: 'in_progress',
  })
  sendUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tool-1',
    status: 'completed',
    rawInput: { CommandLine: 'echo hi', Cwd: '/tmp/work' },
    rawOutput: { CombinedOutput: 'hi\n', ExitCode: 0 },
  })
  sendUpdate({
    sessionUpdate: 'plan',
    entries: [
      { content: 'Step one', priority: 'high', status: 'completed' },
      { content: 'Step two', priority: 'medium', status: 'in_progress' },
    ],
  })
  sendUpdate({ sessionUpdate: 'future_update', ignored: true })
  completePrompt({
    stopReason: 'end_turn',
    usage: { totalTokens: 12, inputTokens: 8, outputTokens: 4, thoughtTokens: 2 },
  })
}

function handleInteractionResponse(frame) {
  if (pendingPrompt === null) return
  if (pendingPrompt.kind === 'question' || pendingPrompt.kind === 'permission') {
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ' done' },
      messageId: 'msg-finish',
    })
  } else if (pendingPrompt.kind === 'unknown-request') {
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'survived' },
      messageId: 'msg-finish',
    })
  }
  completePrompt({ stopReason: 'end_turn' })
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', (line) => {
  if (line.trim() === '') return
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  record({ in: frame })

  if (frame.method === undefined && frame.id !== undefined) {
    handleInteractionResponse(frame)
    return
  }
  if (frame.method === 'initialize') {
    send({ jsonrpc: '2.0', id: frame.id, result: initializeResult() })
    return
  }
  if (frame.method === 'session/new') {
    if (mode === 'auth-required') {
      send({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32000, message: 'Authentication required' },
      })
      return
    }
    currentSessionId = 'agy-session-1'
    send({ jsonrpc: '2.0', id: frame.id, result: { sessionId: currentSessionId } })
    return
  }
  if (frame.method === 'session/resume') {
    if (mode === 'resume-unavailable') {
      send({
        jsonrpc: '2.0',
        id: frame.id,
        error: { code: -32601, message: 'Method not found' },
      })
      return
    }
    currentSessionId = String(frame.params?.sessionId ?? currentSessionId)
    send({ jsonrpc: '2.0', id: frame.id, result: {} })
    return
  }
  if (frame.method === 'session/load') {
    currentSessionId = String(frame.params?.sessionId ?? currentSessionId)
    send({ jsonrpc: '2.0', id: frame.id, result: {} })
    return
  }
  if (frame.method === 'session/prompt') {
    startPrompt(frame)
    return
  }
  if (frame.method === 'session/cancel') {
    if (pendingPrompt?.kind === 'cancel') {
      completePrompt({ stopReason: 'cancelled' })
    }
    return
  }
  if (frame.method === 'session/close') {
    send({ jsonrpc: '2.0', id: frame.id, result: {} })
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
