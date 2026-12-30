import { _electron as electron } from '../../desktop/renderer/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import https from 'node:https'
import { startFakeProvider } from '../chat-ui/fake-provider.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(HERE, '..', '..')
const CLAUDE_BIN = process.env.ICODE_CLAUDE_BIN
  || '/mnt/d/Development/nodejs/node_modules/@anthropic-ai/claude-code-linux-x64/claude'
const ELECTRON_BIN = join(REPO_ROOT, 'desktop/node_modules/electron/dist/electron')
const AGY_FIXTURE = join(REPO_ROOT, 'bridge/test/fixtures/antigravity-acp-child.mjs')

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

export function seedBotHarnessInHostDB(profileDir, botId, harnessId, providerId = undefined) {
  const db = join(profileDir, 'host.db')
  if (!existsSync(db)) throw new Error(`host.db not found at ${db}`)
  const script = providerId === undefined
    ? `import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("UPDATE bots SET harness = ? WHERE id = ?", (sys.argv[2], sys.argv[3]))
con.commit()
con.close()`
    : `import sqlite3, sys
provider = sys.argv[3] if sys.argv[3] != "" else None
con = sqlite3.connect(sys.argv[1])
con.execute("UPDATE bots SET harness = ?, provider_id = ? WHERE id = ?", (sys.argv[2], provider, sys.argv[4]))
con.commit()
con.close()`
  const args = providerId === undefined
    ? ['-c', script, db, harnessId, botId]
    : ['-c', script, db, harnessId, providerId, botId]
  execFileSync('python3', args)
  return db
}

export async function createHarness(options = {}) {
  const root = options.rootDir ?? mkdtempSync(join(tmpdir(), 'icode-bot-harness-'))
  const profileDir = join(root, 'profile')
  const claudeHome = join(root, 'claude-home')
  const fakeBin = join(root, 'bin')
  for (const directory of [profileDir, claudeHome, fakeBin]) {
    mkdirSync(directory, { recursive: true })
  }
  const logs = []
  const log = (line, detail) => {
    const entry = `${new Date().toISOString()} ${line}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`
    logs.push(entry)
    if (options.verbose !== false) console.log(`[harness] ${line}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 320)}`)
  }
  const provider = startFakeProvider({ log })
  const fakePort = await provider.listen()
  log('fake provider listening', { port: fakePort })

  if (!existsSync(CLAUDE_BIN)) {
    throw new Error(`Claude Code CLI not found at ${CLAUDE_BIN}; set ICODE_CLAUDE_BIN`)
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

  // The real Antigravity adapter talks ACP to `agy`. This machine's real agy
  // is not signed in, so use the repository's ACP fixture as the `agy`
  // executable through the real bridge adapter/host/session store.
  const agyWrapper = join(fakeBin, 'agy')
  writeFileSync(agyWrapper, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "1.6.4"
  exit 0
fi
exec "${process.execPath}" "${AGY_FIXTURE}" "$@"
`)
  chmodSync(agyWrapper, 0o755)

  const videoDir = options.recordVideo ? join(root, 'video') : null
  if (videoDir !== null) mkdirSync(videoDir, { recursive: true })
  let app = null
  let page = null
  let apiPort = 0
  let ca = null
  let adminToken = ''
  let hostId = ''

  async function launch() {
    const launchOptions = {
      executablePath: ELECTRON_BIN,
      args: [`${REPO_ROOT}/desktop`, '--no-sandbox'],
      cwd: `${REPO_ROOT}/desktop`,
      env: {
        ...process.env,
        PATH: `${fakeBin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
        ICODE_PROFILE_DIR: profileDir,
        ICODE_EMBEDDED: '1',
        ICODE_MOBILE_LISTEN: '127.0.0.1:0',
        ELECTRON_DISABLE_SANDBOX: '1',
        ICODE_THEME: 'light',
      },
      timeout: 120_000,
      ...(videoDir === null ? {} : {
        recordVideo: {
          dir: videoDir,
          size: { width: 1440, height: 1000 },
          fps: 20,
          showActions: { duration: 600, cursor: 'pointer', position: 'bottom-left', fontSize: 12 },
        },
      }),
    }
    app = await electron.launch(launchOptions)
    app.process().stdout?.on('data', (chunk) => {
      const text = String(chunk)
      if (options.verbose !== false && (text.includes('runtime') || text.includes('error') || text.includes('failed'))) {
        process.stdout.write(`[electron] ${text}`)
      }
    })
    page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (window) {
        window.setBounds({ x: 0, y: 0, width: 1440, height: 1000 })
        window.show()
        window.focus()
      }
    })
    const runtimeInfo = await page.evaluate(async () => {
      const shell = window.icodeShell
      if (!shell?.runtime) throw new Error('window.icodeShell.runtime is unavailable')
      return await shell.runtime.info()
    })
    adminToken = readFileSync(join(profileDir, 'admin.token'), 'utf8').trim()
    ca = readFileSync(join(profileDir, 'tls/ca.pem'))
    apiPort = Number(new URL(runtimeInfo.apiOrigin).port)
    const hostsResult = await api('GET', '/v1/hosts')
    const host = hostsResult.hosts?.[0]
    if (!host) throw new Error('embedded runtime reported no local host')
    hostId = host.id
    await waitUntil(async () => {
      const current = await api('GET', '/v1/hosts')
      return current.hosts?.some((entry) => entry.id === hostId && entry.online) ? true : null
    }, { timeoutMs: 60_000, label: 'host online' })
    return runtimeInfo
  }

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
          // Keep text for error callers.
        }
        if ((res.statusCode ?? 500) >= 400) {
          const error = new Error(`${methodUpper} ${path} -> ${String(res.statusCode)} ${text}`)
          error.status = res.statusCode
          error.body = parsed
          reject(error)
        } else {
          resolvePromise(parsed)
        }
      })
    })
    req.on('error', reject)
    if (payload !== '') req.write(payload)
    req.end()
  })

  const runtimeInfo = await launch()
  const harness = {
    root, profileDir, fakeBin, fakePort, logs, log, provider, runtimeInfo, api,
    get app() { return app },
    get page() { return page },
    get hostId() { return hostId },
    get apiPort() { return apiPort },
    async close() {
      try {
        await app?.close()
      } catch {
        // Best effort.
      }
      await provider.close().catch(() => undefined)
    },
    async closeApp() {
      try {
        await app?.close()
      } catch {
        // Best effort.
      }
      app = null
      page = null
    },
    async relaunch() {
      await harness.closeApp()
      await sleep(500)
      await launch()
      return runtimeInfo
    },
    async createProvider({ harness: harnessId, name, model = 'record-model' }) {
      const created = await api('POST', '/v1/providers', {
        harness: harnessId,
        name,
        baseUrl: `http://127.0.0.1:${fakePort}`,
        model,
        authStyle: harnessId === 'claude' ? 'auth_token' : '',
        apiKey: 'verification-key',
      })
      return created.provider.id
    },
    async createBot(input) {
      const result = await api('POST', `/v1/hosts/${hostId}/bots`, input)
      return result.bot
    },
    async getBot(botId) {
      const result = await api('GET', `/v1/hosts/${hostId}/bots/${botId}`)
      return result.bot
    },
    async listBotChats(botId) {
      const result = await api('GET', `/v1/hosts/${hostId}/bots/${botId}/chats`)
      return result.sessions ?? []
    },
    async getSession(sessionId) {
      const result = await api('GET', `/v1/hosts/${hostId}/sessions/${sessionId}`)
      return result.session
    },
    async getSessionHistory(sessionId) {
      return api('GET', `/v1/hosts/${hostId}/sessions/${sessionId}/chat/history`)
    },
    async ensureHomeChat(botId) {
      return api('POST', `/v1/hosts/${hostId}/bots/${botId}/chats/home`)
    },
    async waitSessionLive(sessionId) {
      return waitUntil(async () => {
        const snapshot = await harness.getSession(sessionId)
        if (snapshot?.state === 'failed') {
          throw new Error(`session ${sessionId} failed: ${JSON.stringify(snapshot.error)}`)
        }
        return snapshot?.state === 'live' ? snapshot : null
      }, { timeoutMs: 60_000, label: `session ${sessionId} live` })
    },
    async sendPrompt(sessionId, text) {
      return api('POST', `/v1/hosts/${hostId}/sessions/${sessionId}/prompt`, { text })
    },
    async waitTurnsIdle(sessionId, { timeoutMs = 60_000, quietMs = 400 } = {}) {
      let quietSince = null
      return waitUntil(async () => {
        const history = await harness.getSessionHistory(sessionId)
        const active = (history.turns ?? []).some((turn) => ['pending', 'streaming', 'waiting_input'].includes(turn.state))
        const pending = (history.requests ?? []).some((request) => request.state === 'pending')
        if (active || pending) {
          quietSince = null
          return null
        }
        if (quietSince === null) quietSince = Date.now()
        return Date.now() - quietSince >= quietMs ? history : null
      }, { timeoutMs, intervalMs: 200, label: `session ${sessionId} idle` })
    },
    async seedPrompt(sessionId, text) {
      const result = await harness.sendPrompt(sessionId, text)
      await waitUntil(async () => {
        const history = await harness.getSessionHistory(sessionId)
        const turn = (history.turns ?? []).find((entry) => entry.turnId === result.turnId)
        return turn !== undefined && !['pending', 'streaming', 'waiting_input'].includes(turn.state)
      }, { timeoutMs: 60_000, label: `seed prompt ${text.slice(0, 40)}` })
      return result
    },
  }
  return harness
}
