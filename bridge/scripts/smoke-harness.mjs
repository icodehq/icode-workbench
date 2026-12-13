#!/usr/bin/env node
/**
 * Real-harness bridge smoke test.
 *
 * Usage: node scripts/smoke-harness.mjs <claude|codex|opencode|pi> [prompt]
 *
 * Creates a temporary git repo, starts the built bridge over stdio, creates a
 * structured session, sends one tiny prompt, auto-answers permissions, and
 * waits for turn completion. This consumes real provider tokens.
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const harness = process.argv[2]
const prompt = process.argv[3] ?? 'Reply with exactly OK. Do not use tools.'
if (!['claude', 'codex', 'opencode', 'pi'].includes(harness)) {
  console.error('usage: node scripts/smoke-harness.mjs <claude|codex|opencode|pi> [prompt]')
  process.exit(2)
}

const root = resolve(import.meta.dirname, '..')
const runDir = mkdtempSync(join(process.env.HOME ?? tmpdir(), '.cache/icode-tmp/smoke-'))
const repo = join(runDir, 'repo')
const events = []
let bridge = null
let pending = new Map()
let nextId = 0
let allowAll = true
let done = false

function log(message, fields) {
  console.log(fields === undefined ? message : `${message} ${JSON.stringify(fields)}`)
}

function write(message) {
  bridge.stdin.write(`${JSON.stringify(message)}\n`)
}

function call(method, params, timeoutMs = 90_000) {
  const id = `smoke:${++nextId}`
  return new Promise((resolveCall, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`timeout waiting for ${method}`))
    }, timeoutMs)
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolveCall(value) },
      reject: (error) => { clearTimeout(timer); reject(error) },
    })
    write({ jsonrpc: '2.0', id, method, params })
  })
}

function waitForEvent(predicate, timeoutMs = 90_000) {
  const existing = events.find(predicate)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolveEvent, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      const found = events.find(predicate)
      if (found) {
        clearInterval(timer)
        resolveEvent(found)
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error('timeout waiting for event'))
      }
    }, 50)
  })
}

function handleLine(line) {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'event') {
    events.push(message.params)
    if (message.params.type !== 'message.delta' && message.params.type !== 'reasoning.delta') {
      log('event', { type: message.params.type, seq: message.params.seq })
    }
    return
  }
  if (message.method !== undefined) {
    void handleBridgeRequest(message)
    return
  }
  const entry = pending.get(String(message.id))
  if (!entry) return
  pending.delete(String(message.id))
  if (message.error) entry.reject(new Error(message.error.message))
  else entry.resolve(message.result)
}

async function handleBridgeRequest(message) {
  const method = message.method
  if (method === 'permission.request') {
    log('bridge request', { method, title: message.params?.title })
    write({ jsonrpc: '2.0', id: message.id, result: { decision: allowAll ? 'allow' : 'deny' } })
    return
  }
  if (method === 'question.request') {
    const first = message.params?.options?.[0]?.label ?? ''
    log('bridge request', { method, question: message.params?.question, answer: first })
    write({ jsonrpc: '2.0', id: message.id, result: { answers: first ? [first] : [] } })
    return
  }
  if (method === 'auth.required') {
    log('bridge request', { method, message: message.params?.message })
    write({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unsupported' } })
}

function sanitizedEnv() {
  const env = { ...process.env }
  // Do not let the smoke run think it is this Claude Code session; keep the
  // provider credentials the harness is already configured with.
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key === 'CLAUDE_PID' || key.startsWith('CLAUDE_CODE_')) {
      delete env[key]
    }
  }
  env.CLAUDE_CODE_TMPDIR = join(runDir, 'claude-tmp')
  return env
}

async function main() {
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'pipe' })
  writeFileSync(join(repo, 'README.md'), '# bridge smoke\n')
  execFileSync('git', ['-C', repo, 'add', '-A'], { stdio: 'pipe' })
  execFileSync('git', ['-C', repo, '-c', 'user.email=bridge@smoke.test', '-c', 'user.name=Bridge Smoke', 'commit', '-q', '-m', 'baseline'], { stdio: 'pipe' })

  bridge = spawn(process.execPath, [join(root, 'dist/icode-bridge.mjs')], {
    cwd: root,
    env: sanitizedEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const decoder = new StringDecoder('utf8')
  let buffered = ''
  bridge.stdout.on('data', (chunk) => {
    buffered += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let index = buffered.indexOf('\n')
    while (index !== -1) {
      const line = buffered.slice(0, index)
      handleLine(line.endsWith('\r') ? line.slice(0, -1) : line)
      buffered = buffered.slice(index + 1)
      index = buffered.indexOf('\n')
    }
  })
  bridge.stderr.on('data', (chunk) => process.stderr.write(chunk))
  bridge.on('exit', (code) => {
    if (!done) {
      log('bridge exited', { code })
      process.exit(1)
    }
  })

  await call('initialize', { protocol: 1, hostVersion: 'smoke' })
  log('initialized')

  let program = process.env.SMOKE_PROGRAM
  if (program === undefined) {
    try {
      program = execFileSync('which', [harness], { encoding: 'utf8' }).trim()
    } catch {
      throw new Error(`${harness} is not installed on PATH`)
    }
  }
  const launchArgs = process.env.SMOKE_LAUNCH_ARGS === undefined
    ? []
    : JSON.parse(process.env.SMOKE_LAUNCH_ARGS)
  const launchEnv = process.env.SMOKE_LAUNCH_ENV === undefined
    ? {}
    : JSON.parse(process.env.SMOKE_LAUNCH_ENV)
  if (harness === 'codex' && process.env.SMOKE_CODEX_AUTH !== undefined) {
    const auth = JSON.parse(readFileSync(process.env.SMOKE_CODEX_AUTH, 'utf8'))
    if (typeof auth.OPENAI_API_KEY === 'string') {
      launchEnv.OPENAI_API_KEY = auth.OPENAI_API_KEY
    }
  }
  const launch = { cwd: repo, program, args: launchArgs, env: launchEnv }
  const permissionMode = process.env.SMOKE_PERMISSION_MODE
  const scenario = process.env.SMOKE_SCENARIO ?? 'basic'
  const baseId = `smoke_${harness}_${Date.now()}`

  const createSession = async (sessionId) => {
    const created = await call('session.create', {
      sessionId,
      harness,
      title: 'Bridge smoke',
      launch,
      ...(permissionMode === undefined ? {} : { permissionMode }),
    })
    log('session created', { sessionId, providerHandle: created.providerHandle })
    return created
  }

  const runTurn = async (sessionId, text, timeoutMs = 120_000) => {
    const startedAt = events.length
    const attachment = process.env.SMOKE_ATTACHMENT
    const input = attachment === undefined || attachment === ''
      ? { text }
      : { text, attachments: [attachment] }
    const accepted = await call('session.prompt', { sessionId, input })
    log('prompt accepted', { sessionId, ...accepted })
    const terminal = await waitForEvent((event) =>
      event.sessionId === sessionId
      && events.indexOf(event) >= startedAt
      && ['turn.completed', 'turn.failed', 'turn.cancelled'].includes(event.type),
      timeoutMs)
    log('terminal event', { sessionId, type: terminal.type, data: terminal.data })
    const messages = events
      .slice(startedAt)
      .filter((event) => event.sessionId === sessionId && event.type === 'message.completed')
      .map((event) => event.data?.text ?? '')
    log('message.completed', {
      sessionId,
      count: messages.length,
      text: messages.join('').slice(0, 200),
    })
    if (terminal.type !== 'turn.completed') {
      throw new Error(`${sessionId} ended as ${terminal.type}: ${JSON.stringify(terminal.data)}`)
    }
    if (messages.length === 0) {
      throw new Error(`${sessionId} completed without a message.completed event`)
    }
    return terminal
  }

  const providerHandleFor = (sessionId, created) => {
    if (typeof created.providerHandle === 'string') return created.providerHandle
    const status = [...events].reverse().find(
      (event) => event.sessionId === sessionId
        && event.type === 'session.status'
        && typeof event.data?.providerHandle === 'string',
    )
    if (status !== undefined) return status.data.providerHandle
    throw new Error(`${sessionId} did not report a provider handle`)
  }

  const closeSession = async (sessionId) => {
    await call('session.close', { sessionId })
  }

  if (scenario === 'basic') {
    await createSession(baseId)
    await runTurn(baseId, prompt)
    await closeSession(baseId)
  } else if (scenario === 'cycles') {
    await createSession(baseId)
    await runTurn(baseId, 'Reply with exactly OK. Do not use tools.')
    await runTurn(baseId, 'Reply with exactly OK again. Do not use tools.')
    await closeSession(baseId)
  } else if (scenario === 'resume') {
    const created = await createSession(baseId)
    await runTurn(baseId, 'Reply with exactly OK. Do not use tools.')
    const providerHandle = providerHandleFor(baseId, created)
    log('resuming', { sessionId: baseId, providerHandle })
    await closeSession(baseId)
    await call('session.resume', {
      sessionId: baseId,
      harness,
      providerHandle,
      launch,
      ...(permissionMode === undefined ? {} : { permissionMode }),
    })
    await runTurn(baseId, 'Reply with exactly OK after resume. Do not use tools.')
    await closeSession(baseId)
  } else if (scenario === 'multi') {
    const secondId = `${baseId}_b`
    await createSession(baseId)
    await createSession(secondId)
    await Promise.all([
      runTurn(baseId, 'Reply with exactly A. Do not use tools.'),
      runTurn(secondId, 'Reply with exactly B. Do not use tools.'),
    ])
    await closeSession(baseId)
    await closeSession(secondId)
  } else if (scenario === 'permission') {
    await createSession(baseId)
    const before = events.length
    await runTurn(
      baseId,
      'Create a file named bridge-smoke.txt containing bridge-ok using the shell, then reply with exactly DONE.',
    )
    const requested = events
      .slice(before)
      .filter((event) => event.sessionId === baseId && event.type === 'permission.requested')
    log('permission.requested', { count: requested.length })
    if (requested.length === 0) {
      log('SMOKE SKIP permission: provider auto-approved every tool call')
    }
    await closeSession(baseId)
  } else if (scenario === 'cancel') {
    await createSession(baseId)
    const startedAt = events.length
    const accepted = await call('session.prompt', {
      sessionId: baseId,
      input: {
        text: 'Write at least 1500 words about distributed systems. Do not use tools.',
      },
    })
    log('prompt accepted', { sessionId: baseId, ...accepted })
    await waitForEvent((event) =>
      event.sessionId === baseId
      && event.type === 'turn.started'
      && events.indexOf(event) >= startedAt,
    )
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000))
    await call('turn.cancel', { sessionId: baseId, turnId: accepted.turnId })
    const terminal = await waitForEvent((event) =>
      event.sessionId === baseId
      && events.indexOf(event) >= startedAt
      && ['turn.completed', 'turn.failed', 'turn.cancelled'].includes(event.type),
    )
    log('terminal event', { type: terminal.type, data: terminal.data })
    if (terminal.type !== 'turn.cancelled') {
      throw new Error(`cancelled turn ended as ${terminal.type}`)
    }
    await closeSession(baseId)
  } else {
    throw new Error(`unknown SMOKE_SCENARIO: ${scenario}`)
  }

  done = true
  bridge.stdin.end()
  await new Promise((resolveExit) => bridge.once('exit', resolveExit))
  log('SMOKE OK', { harness, scenario, events: events.length })
  process.exitCode = 0
}

main().catch(async (error) => {
  done = true
  console.error(`SMOKE FAILED: ${error instanceof Error ? error.message : String(error)}`)
  if (bridge) {
    try { bridge.kill('SIGTERM') } catch {}
  }
  console.error(`run directory: ${runDir}`)
  process.exitCode = 1
}).finally(() => {
  if (process.exitCode === 0) {
    try { rmSync(runDir, { recursive: true, force: true }) } catch {}
  }
})
