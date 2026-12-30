import { _electron as electron } from '../../desktop/renderer/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import https from 'node:https'
import { startFakeProvider } from './fake-provider.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(HERE, '..', '..')
const CLAUDE_BIN = process.env.ICODE_CLAUDE_BIN
  || '/mnt/d/Development/nodejs/node_modules/@anthropic-ai/claude-code-linux-x64/claude'
const ELECTRON_BIN = process.env.ICODE_ELECTRON_BIN
  || join(REPO_ROOT, 'desktop/node_modules/electron/dist/electron')

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

export async function waitUntil(predicate, { timeoutMs = 30_000, intervalMs = 150, label = 'condition' } = {}) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  const suffix = lastError === null ? '' : ` (last error: ${String(lastError.message ?? lastError)})`
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms${suffix}`)
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: 'pipe' }).toString('utf8')
}

function seedRepo(repoDir) {
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  writeFileSync(join(repoDir, 'README.md'), '# iCode Demo\n\nA small project used by the real Electron chat recording.\n')
  writeFileSync(join(repoDir, 'app.ts'), 'export const version = 1\n')
  writeFileSync(join(repoDir, 'src/active.ts'), 'export const active = 1\n')
  git(repoDir, ['init', '-q', '-b', 'main'])
  git(repoDir, ['config', 'user.email', 'recording@example.com'])
  git(repoDir, ['config', 'user.name', 'iCode Recording'])
  git(repoDir, ['add', '.'])
  git(repoDir, ['commit', '-q', '-m', 'seed'])
}

export async function createHarness(options = {}) {
  const root = options.rootDir ?? mkdtempSync(join(tmpdir(), 'icode-group-chat-'))
  const profileDir = join(root, 'profile')
  const repoDir = join(root, 'repo')
  const botWorkspace = join(root, 'bot-workspace')
  const claudeHome = join(root, 'claude-home')
  const fakeBin = join(root, 'bin')
  for (const directory of [profileDir, repoDir, botWorkspace, claudeHome, fakeBin]) {
    mkdirSync(directory, { recursive: true })
  }
  seedRepo(repoDir)

  const logs = []
  const log = (line, detail) => {
    const entry = `${new Date().toISOString()} ${line}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`
    logs.push(entry)
    if (options.verbose !== false) console.log(`[harness] ${line}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 320)}`)
  }

  const provider = startFakeProvider({
    log,
    ...(options.dumpDir === undefined ? {} : { dumpDir: options.dumpDir }),
  })
  const fakePort = await provider.listen()
  log('fake provider listening', { port: fakePort })

  if (!existsSync(CLAUDE_BIN)) {
    throw new Error(`Claude Code CLI not found at ${CLAUDE_BIN}; set ICODE_CLAUDE_BIN to a Claude Code CLI binary`)
  }
  const claudeWrapper = join(fakeBin, 'claude')
  writeFileSync(claudeWrapper, `#!/bin/sh
for key in $(env | sed -n 's/^\\(CLAUDE[^=]*\\)=.*/\\1/p'); do unset "$key"; done
unset ANTHROPIC_API_KEY
export HOME="${claudeHome}"
export CLAUDE_CONFIG_DIR="${claudeHome}/.claude"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
export CLAUDE_CODE_DISABLE_TELEMETRY=1
export CLAUDE_CODE_ENTRYPOINT=sdk-cli
exec "${CLAUDE_BIN}" "$@"
`)
  chmodSync(claudeWrapper, 0o755)
  const codexWrapper = join(fakeBin, 'codex')
  writeFileSync(codexWrapper, `#!/bin/sh
exec "${process.execPath}" "${join(HERE, 'fake-codex.mjs')}" "$@"
`)
  chmodSync(codexWrapper, 0o755)

  const videoDir = options.recordVideo ? join(root, 'video') : null
  if (videoDir !== null) mkdirSync(videoDir, { recursive: true })

  const launchOptions = {
    executablePath: ELECTRON_BIN,
    args: [`${REPO_ROOT}/desktop`, '--no-sandbox'],
    cwd: `${REPO_ROOT}/desktop`,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      ICODE_PROFILE_DIR: profileDir,
      ICODE_EMBEDDED: '1',
      ICODE_MOBILE_LISTEN: '127.0.0.1:0',
      ELECTRON_DISABLE_SANDBOX: '1',
      ICODE_THEME: 'light',
      ...(options.env ?? {}),
    },
    timeout: 120_000,
    ...(videoDir === null ? {} : {
      recordVideo: {
        dir: videoDir,
        size: { width: 1920, height: 1080 },
        fps: 25,
        showActions: {
          duration: 700,
          cursor: 'pointer',
          position: 'bottom-left',
          fontSize: 12,
        },
      },
    }),
  }
  const timing = {
    createStartWall: Date.now(),
    launchStartWall: Date.now(),
  }
  const app = await electron.launch(launchOptions)
  timing.launchedWall = Date.now()
  app.process().stdout?.on('data', (chunk) => {
    const text = String(chunk)
    if (options.verbose !== false && (text.includes('runtime') || text.includes('error') || text.includes('failed'))) {
      process.stdout.write(`[electron] ${text}`)
    }
  })
  const page = await app.firstWindow({ timeout: 120_000 })
  timing.firstWindowWall = Date.now()
  await page.waitForLoadState('domcontentloaded')

  if (options.hideUntilReady) {
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (window) window.hide()
    })
  } else {
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (window) {
        window.setBounds({ x: 0, y: 0, width: 1920, height: 1080 })
        window.show()
        window.focus()
      }
    })
  }

  const runtimeInfo = await page.evaluate(async () => {
    const shell = window.icodeShell
    if (!shell?.runtime) throw new Error('window.icodeShell.runtime is unavailable')
    return await shell.runtime.info()
  })
  const adminToken = readFileSync(join(profileDir, 'admin.token'), 'utf8').trim()
  const ca = readFileSync(join(profileDir, 'tls/ca.pem'))
  const apiPort = Number(new URL(runtimeInfo.apiOrigin).port)

  const api = (method, path, body) => new Promise((resolvePromise, reject) => {
    const methodUpper = method.toUpperCase()
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = https.request({
      hostname: '127.0.0.1',
      port: apiPort,
      path,
      method: methodUpper,
      ca,
      rejectUnauthorized: true,
      headers: {
        authorization: `Bearer ${adminToken}`,
        accept: 'application/json',
        ...(payload === '' ? {} : {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        }),
      },
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let parsed = text
        try {
          parsed = text === '' ? {} : JSON.parse(text)
        } catch {
          // Keep text for callers that inspect errors.
        }
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(`${methodUpper} ${path} -> ${String(res.statusCode)} ${text}`))
        } else {
          resolvePromise(parsed)
        }
      })
    })
    req.on('error', reject)
    if (payload !== '') req.write(payload)
    req.end()
  })

  const hostsResult = await api('GET', '/v1/hosts')
  const host = hostsResult.hosts?.[0]
  if (!host) throw new Error('embedded runtime reported no local host')
  const hostId = host.id

  const harness = {
    root,
    profileDir,
    repoDir,
    botWorkspace,
    fakeBin,
    fakePort,
    app,
    page,
    provider,
    runtimeInfo,
    apiPort,
    api,
    hostId,
    timing,
    log,
    logs,
    async close() {
      timing.closeStartWall = Date.now()
      try {
        await app.close()
      } catch {
        // Best effort.
      }
      timing.closedWall = Date.now()
      await provider.close().catch(() => undefined)
    },
    async showWindow() {
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        if (window) {
          window.setBounds({ x: 0, y: 0, width: 1920, height: 1080 })
          window.show()
          window.focus()
        }
      })
    },
    async hideWindow() {
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        if (window) window.hide()
      })
    },
    async seedRepository() {
      const created = await api('POST', `/v1/hosts/${hostId}/repos`, { path: repoDir, name: 'iCode Demo' })
      const repoId = created.repo.id
      const worktreesResult = await api('GET', `/v1/hosts/${hostId}/repos/${repoId}/worktrees`)
      const worktree = worktreesResult.worktrees[0]
      if (!worktree) throw new Error('repo has no primary worktree')
      provider.state.repoRef = `${hostId}/${repoId}`
      return { repoId, worktreeId: worktree.id }
    },
    async createProvider({ harness: harnessId, name, model = 'record-model' }) {
      const created = await api('POST', '/v1/providers', {
        harness: harnessId,
        name,
        baseUrl: `http://127.0.0.1:${fakePort}`,
        model,
        authStyle: harnessId === 'claude' ? 'auth_token' : '',
        apiKey: 'recording-key',
      })
      return created.provider.id
    },
    async createWorktreeSession({ worktreeId, harness: harnessId, providerId, title, permissionMode }) {
      const created = await api('POST', `/v1/hosts/${hostId}/worktrees/${worktreeId}/sessions`, {
        kind: 'chat',
        harness: harnessId,
        providerId,
        title,
        permissionMode,
      })
      return created.session
    },
    async waitSessionLive(sessionId) {
      return waitUntil(async () => {
        const snapshot = await api('GET', `/v1/hosts/${hostId}/sessions/${sessionId}`)
        if (snapshot.session?.state === 'failed') {
          throw new Error(`session ${sessionId} failed: ${JSON.stringify(snapshot.session.error)}`)
        }
        return snapshot.session?.state === 'live' ? snapshot.session : null
      }, { timeoutMs: 45_000, label: `session ${sessionId} live` })
    },
    async history(sessionId) {
      return api('GET', `/v1/hosts/${hostId}/sessions/${sessionId}/chat/history`)
    },
    async waitTurnsIdle(sessionId, { timeoutMs = 45_000, quietMs = 400 } = {}) {
      let quietSince = null
      return waitUntil(async () => {
        const history = await harness.history(sessionId)
        const active = history.turns.some((turn) => ['pending', 'streaming', 'waiting_input'].includes(turn.state))
        const pending = (history.requests ?? []).some((request) => request.state === 'pending')
        if (active || pending) {
          quietSince = null
          return null
        }
        if (quietSince === null) quietSince = Date.now()
        return Date.now() - quietSince >= quietMs ? history : null
      }, { timeoutMs, intervalMs: 200, label: `session ${sessionId} idle` })
    },
    async sendPrompt(sessionId, text) {
      return api('POST', `/v1/hosts/${hostId}/sessions/${sessionId}/prompt`, { text })
    },
    async respondPermission(sessionId, requestId, decision) {
      return api('POST', `/v1/hosts/${hostId}/sessions/${sessionId}/permissions`, { requestId, decision })
    },
    async seedPrompt(sessionId, text, { decision = 'allow', timeoutMs = 45_000 } = {}) {
      const pendingSeen = new Set()
      const result = await harness.sendPrompt(sessionId, text)
      await waitUntil(async () => {
        const history = await harness.history(sessionId)
        for (const request of history.requests ?? []) {
          if (request.state !== 'pending' || pendingSeen.has(request.requestId)) continue
          pendingSeen.add(request.requestId)
          await harness.respondPermission(sessionId, request.requestId, decision)
        }
        const turn = history.turns.find((entry) => entry.turnId === result.turnId)
        return turn !== undefined && !['pending', 'streaming', 'waiting_input'].includes(turn.state)
      }, { timeoutMs, label: `seed prompt ${text.slice(0, 40)}` })
      return result
    },
  }
  return harness
}

export function findFfmpeg() {
  const candidates = [
    process.env.FFMPEG_BIN,
    '/tmp/icode-tools/ffmpeg-7.0.2-amd64-static/ffmpeg',
    join(REPO_ROOT, 'verification/group-chat/tools/ffmpeg'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    'ffmpeg (with libx264 and libass/subtitles) not found. Set FFMPEG_BIN or download a static build '
    + '(https://johnvansickle.com/ffmpeg/). The recording script needs libx264 and the subtitles filter.',
  )
}

export function findFfprobe() {
  const candidates = [
    process.env.FFPROBE_BIN,
    '/tmp/icode-tools/ffmpeg-7.0.2-amd64-static/ffprobe',
    join(REPO_ROOT, 'verification/group-chat/tools/ffprobe'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const ffmpeg = findFfmpeg()
  const sibling = join(dirname(ffmpeg), 'ffprobe')
  if (existsSync(sibling)) return sibling
  throw new Error('ffprobe not found. Set FFPROBE_BIN.')
}

export const paths = {
  here: HERE,
  claudeBin: CLAUDE_BIN,
  electronBin: ELECTRON_BIN,
}
