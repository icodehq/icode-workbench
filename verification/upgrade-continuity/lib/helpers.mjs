import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function findRepoRoot() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..')
}

export function apiRequest(client, method, pathname, body, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined || body === null ? null : Buffer.from(JSON.stringify(body))
    const url = new URL(pathname, client.apiUrl)
    const req = https.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      ca: client.caPem,
      headers: {
        authorization: `Bearer ${client.adminToken}`,
        ...(data ? { 'content-type': 'application/json', 'content-length': String(data.length) } : {}),
      },
      timeout,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const raw = Buffer.concat(chunks)
        let json = null
        if (raw.length > 0) {
          try { json = JSON.parse(raw.toString('utf8')) } catch { json = raw.toString('utf8') }
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(json)
        } else {
          const error = new Error(`${method} ${pathname}: HTTP ${res.statusCode} ${raw.toString('utf8')}`)
          error.status = res.statusCode
          error.body = json
          error.code = json?.error?.code
          reject(error)
        }
      })
    })
    req.on('timeout', () => { req.destroy(new Error(`${method} ${pathname}: timeout`)) })
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

export function readEndpoint(profileDir) {
  return JSON.parse(fs.readFileSync(path.join(profileDir, 'runtime-endpoint.json'), 'utf8'))
}

export function makeApiClient(profileDir) {
  const endpoint = readEndpoint(profileDir)
  return {
    apiUrl: endpoint.apiUrl,
    caPath: endpoint.caPath,
    caPem: fs.readFileSync(endpoint.caPath),
    adminToken: fs.readFileSync(path.join(profileDir, 'admin.token'), 'utf8').trim(),
    hostId: endpoint.hostId,
  }
}

export async function waitFor(fn, timeoutMs, label, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

export function runtimeCLI(runtimeRoot, profileDir, args, timeout = 120000) {
  const launcher = path.join(runtimeRoot, 'bin', 'icode-runtime-launcher')
  const result = spawnSync(launcher, [...args, '--profile-dir', profileDir, '--runtime-root', runtimeRoot], {
    encoding: 'utf8', timeout, env: process.env,
  })
  if (result.error) throw new Error(`runtime ${args.join(' ')}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`runtime ${args.join(' ')} failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`)
  }
  const out = (result.stdout || '').trim()
  try { return JSON.parse(out) } catch { return out }
}

export function readProcessRecords(runtimeRoot) {
  const dir = path.join(runtimeRoot, 'state', 'processes')
  const out = {}
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      if (rec.role && rec.pid) out[rec.role] = rec.pid
    } catch { /* ignore */ }
  }
  return out
}

export function readSlots(profileDir) {
  const dir = path.join(profileDir, 'sessiond', 'slots')
  const out = {}
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      const reg = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      if (reg.version && reg.pid) out[reg.version] = reg.pid
    } catch { /* ignore */ }
  }
  return out
}

export function isAlive(pid) {
  if (!pid || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function makePayload(sourceDir, destDir, version, { failingComponent = '' } = {}) {
  fs.mkdirSync(destDir, { recursive: true })
  const files = {
    'icode-api': 'icode-api',
    icodelet: 'icodelet',
    'icode-sessiond': 'icode-sessiond',
    'icode-runtime': 'icode-runtime',
    icodectl: 'icodectl',
    node: 'node',
    'icode-bridge.mjs': 'icode-bridge.mjs',
  }
  const components = {}
  for (const [component, file] of Object.entries(files)) {
    let data = fs.readFileSync(path.join(sourceDir, file))
    let mode = 0o755
    if (component === failingComponent) {
      data = Buffer.from('not an executable\n')
      mode = 0o644
    }
    fs.writeFileSync(path.join(destDir, file), data, { mode })
    if (data.length && component !== 'icode-bridge.mjs') fs.chmodSync(path.join(destDir, file), mode)
    else fs.chmodSync(path.join(destDir, file), 0o644)
    components[component] = { path: file, sha256: crypto.createHash('sha256').update(data).digest('hex') }
  }
  const manifest = {
    version, apiVersion: version, hostVersion: version, daemonVersion: version,
    apiProtocol: { min: 2, max: 3 }, hostProtocol: { min: 2, max: 3 },
    daemonProtocol: { min: 1, max: 1 }, components, createdAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(destDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
}

export function git(dir, args) {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
}

export function setupRepoAndWorktree(client, root, name = 'repo') {
  const repoDir = path.join(root, name)
  fs.mkdirSync(repoDir, { recursive: true })
  git(repoDir, ['init', '-b', 'main'])
  git(repoDir, ['config', 'user.email', 'continuity@example.test'])
  git(repoDir, ['config', 'user.name', 'Continuity Test'])
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# continuity\n', { mode: 0o600 })
  git(repoDir, ['add', 'README.md'])
  git(repoDir, ['commit', '-m', 'init'])
  return { repoDir }
}

export async function addRepoWorktree(client, repoDir, branch = 'feature/continuity') {
  const repoResp = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/repos`, { path: repoDir })
  const repoId = repoResp.repo.id
  const wtResp = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/repos/${repoId}/worktrees`, { branch })
  return { repoId, worktreeId: wtResp.worktree.id, worktree: wtResp.worktree }
}

export async function createSession(client, worktreeId, kind, harness, extra = {}) {
  const body = { kind, harness, title: `${kind}-${harness}`, ...extra }
  if (kind === 'terminal') Object.assign(body, { cols: 100, rows: 30 })
  const result = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/worktrees/${worktreeId}/sessions`, body)
  return result.session
}

export class TerminalStream {
  constructor(client, hostId, sessionId) {
    this.client = client
    this.hostId = hostId
    this.sessionId = sessionId
    this.ws = null
    this.buffer = ''
    this.messages = []
  }

  async open() {
    const ticket = await apiRequest(this.client, 'POST', '/v1/ws-tickets', {
      purpose: 'terminal', hostId: this.hostId, sessionId: this.sessionId,
    })
    const base = this.client.apiUrl.replace(/^https:/, 'wss:')
    const url = `${base}/v1/hosts/${encodeURIComponent(this.hostId)}/sessions/${encodeURIComponent(this.sessionId)}/terminal?ticket=${encodeURIComponent(ticket.ticket)}&cols=100&rows=30`
    this.ws = new WebSocket(url)
    this.ws.addEventListener('message', (event) => {
      let msg
      try { msg = JSON.parse(String(event.data)) } catch { return }
      this.messages.push(msg)
      if (msg.type === 'data' || msg.type === 'snapshot') {
        this.buffer += Buffer.from(msg.dataB64, 'base64').toString('utf8')
      }
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('terminal ws open timeout')), 15000)
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      this.ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error('terminal ws error: ' + (e.message || 'connect failed'))) }, { once: true })
    })
    await waitFor(() => this.messages.some((m) => m.type === 'attached'), 10000, 'terminal attached')
    this.ws.send(JSON.stringify({ type: 'lease', action: 'takeover' }))
    await waitFor(() => this.messages.some((m) => m.type === 'lease' && m.acquired === true), 5000, 'terminal lease')
  }

  sendInput(text) {
    this.ws.send(JSON.stringify({ type: 'input', dataB64: Buffer.from(text, 'utf8').toString('base64') }))
  }

  async readUntil(needle, timeoutMs = 10000, from = 0) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const index = this.buffer.indexOf(needle, from)
      if (index >= 0) return this.buffer
      await sleep(80)
    }
    throw new Error(`terminal did not output ${JSON.stringify(needle)}; tail=${JSON.stringify(this.buffer.slice(-600))}`)
  }

  close() {
    try { this.ws?.close() } catch { /* ignore */ }
  }
}

export async function openTerminal(client, sessionId) {
  const stream = new TerminalStream(client, client.hostId, sessionId)
  await stream.open()
  return stream
}

export async function chatHistory(client, sessionId) {
  return apiRequest(client, 'GET', `/v1/hosts/${client.hostId}/sessions/${sessionId}/chat/history?limit=300`)
}

export async function waitChat(client, sessionId, label, timeoutMs, predicate) {
  let last = null
  let lastErr = null
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      last = await chatHistory(client, sessionId)
      if (predicate(last)) return last
    } catch (error) { lastErr = error }
    await sleep(200)
  }
  throw new Error(`timed out waiting for chat ${label}; last=${JSON.stringify(last)?.slice(0, 1200)} err=${lastErr?.message ?? ''}`)
}

export function historyText(history, needle) {
  return history.items?.some((item) => JSON.stringify(item.payload).includes(needle))
}

export function requestState(history, requestId) {
  return history.requests?.find((r) => r.requestId === requestId)?.state ?? ''
}

export function verifyHistoryOrder(history) {
  const ordinals = new Set()
  let last = -1
  for (const item of history.items ?? []) {
    if (ordinals.has(item.ordinal)) throw new Error(`duplicate history ordinal ${item.ordinal}`)
    if (item.ordinal < last) throw new Error(`history ordinal out of order ${item.ordinal} < ${last}`)
    ordinals.add(item.ordinal)
    last = item.ordinal
  }
}
