#!/usr/bin/env node
// Official v0.104.0 profile upgrade/downgrade verification.
//
// Builds a real packaged-0.105 profile, then rewrites the copied databases to
// the exact official v0.104.0 schema (host.db v16 with Bot Identity columns,
// API DB v13 with Bot Identity member columns and without hosts.protocol),
// inserts Bot Identity rows, and launches the packaged 0.105 Electron WITHOUT
// ICODE_FROM_VERSION. It verifies the default 0.104.0 -> 0.105.0 continuity
// migration, first-boot summary, downgrade guard at the 0.105.0 floor, and
// downgrade-prepare restoring the v0.104.0-compatible schema (v16/v13).
// The official v0.104.0 app binary is not available/run in this environment;
// only the v0.104.0 schema/profile shape is synthesized and restored.
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  addRepoWorktree, apiRequest, createSession, findRepoRoot, isAlive, makeApiClient,
  openTerminal, readProcessRecords, readSlots, runtimeCLI, setupRepoAndWorktree, sleep,
  waitFor,
} from './lib/helpers.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const repoRoot = findRepoRoot()
const currentVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8')).version
if (currentVersion !== '0.105.0') throw new Error(`unexpected desktop/package.json version ${currentVersion}; release-prep expects 0.105.0`)
const officialVersion = '0.104.0'
const artifacts = path.join(repoRoot, 'verification', 'upgrade-continuity')
const rawDir = path.join(artifacts, 'raw')
const shotsDir = path.join(artifacts, 'screenshots')
const videoDir = path.join(artifacts, 'video')
const framesDir = path.join(videoDir, 'official-v104-frames')
for (const dir of [rawDir, shotsDir, videoDir, framesDir]) fs.mkdirSync(dir, { recursive: true })
const requireRenderer = createRequire(path.join(repoRoot, 'desktop', 'renderer', 'package.json'))
const { _electron: electron } = requireRenderer('@playwright/test')
const appExe = path.join(repoRoot, 'desktop', 'release', 'linux-unpacked', 'icode')
const nodeBin = path.join(path.dirname(process.execPath), 'node')
const fixtures = path.join(artifacts, 'fixtures')

const workBase = process.env.ICODE_VERIFY_TMPDIR || '/var/tmp'
fs.mkdirSync(workBase, { recursive: true })
const workRoot = fs.mkdtempSync(path.join(workBase, 'icode-official-v104-continuity-'))
const seedProfile = path.join(workRoot, 'seed-profile')
const seedRuntime = path.join(workRoot, 'seed-runtime')
const v104Profile = path.join(workRoot, 'official-v104-profile')
const v104Runtime = path.join(workRoot, 'official-v104-runtime')
const botWorkspace = path.join(workRoot, 'v104-bot-workspace')
for (const dir of [seedProfile, seedRuntime, botWorkspace]) fs.mkdirSync(dir, { recursive: true })

const botId = 'bot_v104_legacy'
const groupId = 'grp_v104_legacy'
const memberId = 'gmem_v104_legacy'
const botSprite = 'brace'
const botAccent = 'slate'
const memberSprite = 'glob'
const memberAccent = 'plum'

const report = {
  startedAt: new Date().toISOString(), workRoot, officialVersion, currentVersion,
  note: 'official v0.104.0 profile shape synthesized and restored; official v0.104.0 packaged app binary not run',
  steps: [], screenshots: [], errors: [],
}
let electronApp = null
let page = null
let cdpSession = null
let recording = true
let frameIndex = 0
let recordingLoop = null
let client = null

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`
  console.log(line)
  fs.appendFileSync(path.join(rawDir, 'official-v104-run.log'), line + '\n')
}

async function step(name, fn) {
  const started = Date.now()
  log(`STEP ${name}`)
  try {
    const detail = await fn()
    report.steps.push({ name, status: 'passed', ms: Date.now() - started, detail: detail ?? null })
    log(`PASS ${name} (${Date.now() - started}ms)`)
    return detail
  } catch (error) {
    report.steps.push({ name, status: 'failed', ms: Date.now() - started, error: error?.stack || String(error) })
    report.errors.push({ name, error: error?.stack || String(error) })
    log(`FAIL ${name}: ${error?.stack || error}`)
    throw error
  }
}

function electronEnv(profileDir, runtimeRoot, extra = {}) {
  const env = {
    ...process.env,
    ICODE_PROFILE_DIR: profileDir,
    ICODE_RUNTIME_DIR: runtimeRoot,
    ICODE_WINDOW_SIZE: '2564x1444',
    ICODE_MOBILE_LISTEN: '127.0.0.1:0',
    ICODE_TEST_NODE: nodeBin,
    PATH: `${fixtures}${path.delimiter}${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || ''}`,
    ...extra,
  }
  // Official v0.104.0 profile startup must use the packaged defaults.
  delete env.ICODE_FROM_VERSION
  return env
}

async function launchElectron(profileDir, runtimeRoot, extraEnv = {}, record = false) {
  electronApp = await electron.launch({
    executablePath: appExe,
    args: ['--no-sandbox'],
    env: electronEnv(profileDir, runtimeRoot, extraEnv),
  })
  page = await electronApp.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForLoadState('domcontentloaded')
  if (record) startRecording()
  await waitFor(() => fs.existsSync(path.join(profileDir, 'runtime-endpoint.json')), 120000, 'runtime endpoint', 250)
}

async function closeElectron() {
  recording = false
  if (recordingLoop) await recordingLoop.catch(() => {})
  if (electronApp) {
    try {
      await Promise.race([
        electronApp.evaluate(({ app }) => { setTimeout(() => app.exit(0), 10); return true }),
        sleep(1500),
      ])
    } catch { /* ignore */ }
    try { electronApp.process().kill('SIGKILL') } catch { /* ignore */ }
    await Promise.race([electronApp.close().catch(() => {}), sleep(1500)])
    electronApp = null
    page = null
  }
}

async function screenshot(name) {
  if (!page) return null
  const file = path.join(shotsDir, `${name}.png`)
  let data = null
  let dimensions = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      if (!cdpSession) cdpSession = await page.context().newCDPSession(page)
      await cdpSession.send('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1440, deviceScaleFactor: 1, mobile: false })
      await page.waitForTimeout(200 + attempt * 100)
      const inner = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
      if (inner.w !== 2560 || inner.h !== 1440) continue
    } catch { /* ignore */ }
    await page.screenshot({ path: file, animations: 'disabled' })
    data = fs.readFileSync(file)
    dimensions = { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
    if (dimensions.width === 2560 && dimensions.height === 1440) break
  }
  if (!dimensions) {
    await page.screenshot({ path: file, animations: 'disabled' })
    data = fs.readFileSync(file)
    dimensions = { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  }
  report.screenshots.push({ name, file: path.relative(repoRoot, file), bytes: data.length, dimensions })
  log(`screenshot ${name} ${dimensions.width}x${dimensions.height}`)
}

function startRecording() {
  recording = true
  frameIndex = 0
  recordingLoop = (async () => {
    while (recording && page) {
      try {
        await page.screenshot({ path: path.join(framesDir, `frame-${String(frameIndex).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 70, animations: 'disabled' })
        frameIndex += 1
      } catch { /* navigating */ }
      await sleep(250)
    }
  })()
}

async function stopRuntime(profileDir, runtimeRoot) {
  try { runtimeCLI(runtimeRoot, profileDir, ['stop-all'], 60000) } catch (error) { log(`stop-all: ${error.message}`) }
  const records = readProcessRecords(runtimeRoot)
  const slotPids = Object.values(readSlots(profileDir))
  const pids = [...Object.values(records), ...slotPids]
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (!pids.some(isAlive)) break
    await sleep(200)
  }
  for (const pid of pids) {
    if (isAlive(pid)) {
      try { process.kill(pid, 'SIGKILL') } catch { /* ignore */ }
    }
  }
}

function inspectHostDatabase(dbPath) {
  const script = `
import sqlite3, sys, json
cfg = json.loads(sys.argv[1])
db = sqlite3.connect(cfg['path'])
version = db.execute("PRAGMA user_version").fetchone()[0]
bot_cols = [row[1] for row in db.execute("PRAGMA table_info(bots)")]
owner = db.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='session_owner_runtime'").fetchone()[0]
bot = db.execute("SELECT avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bots WHERE id=?", (cfg['botId'],)).fetchone()
print(json.dumps({
  "version": version,
  "botColumns": bot_cols,
  "ownerTable": owner,
  "bot": None if bot is None else {"shape": bot[0], "color": bot[1], "sprite": bot[2], "accent": bot[3]},
}))
`
  const result = spawnSync('python3', ['-I', '-c', script, JSON.stringify({ path: dbPath, botId })], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`inspect host DB failed: ${result.stderr}`)
  return JSON.parse(result.stdout.trim())
}

function inspectApiDatabase(dbPath) {
  const script = `
import sqlite3, sys, json
cfg = json.loads(sys.argv[1])
db = sqlite3.connect(cfg['path'])
version = db.execute("PRAGMA user_version").fetchone()[0]
host_info = list(db.execute("PRAGMA table_info(hosts)"))
host_cols = [row[1] for row in host_info]
protocol_default = None
for row in host_info:
    if row[1] == 'protocol':
        protocol_default = row[4]
member_cols = [row[1] for row in db.execute("PRAGMA table_info(bot_group_members)")]
member = db.execute("SELECT avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bot_group_members WHERE id=?", (cfg['memberId'],)).fetchone()
group = db.execute("SELECT id FROM bot_groups WHERE id=?", (cfg['groupId'],)).fetchone()
print(json.dumps({
  "version": version,
  "hostColumns": host_cols,
  "hostProtocolDefault": protocol_default,
  "memberColumns": member_cols,
  "member": None if member is None else {"shape": member[0], "color": member[1], "sprite": member[2], "accent": member[3]},
  "groupPresent": group is not None,
}))
`
  const result = spawnSync('python3', ['-I', '-c', script, JSON.stringify({ path: dbPath, memberId, groupId })], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`inspect API DB failed: ${result.stderr}`)
  return JSON.parse(result.stdout.trim())
}

function synthesizeOfficialV104Profile(profileDir, hostId) {
  const hostScript = `
import sqlite3, sys, json, time
cfg = json.loads(sys.argv[1])
db = sqlite3.connect(cfg['hostDb'])
db.execute("PRAGMA foreign_keys=OFF")
db.execute("DROP TABLE IF EXISTS session_owner_runtime")
bot_cols = {row[1] for row in db.execute("PRAGMA table_info(bots)")}
assert "avatar_sprite" in bot_cols and "avatar_accent" in bot_cols, "official v0.104 host schema must have Bot Identity columns"
now = int(time.time() * 1000)
db.execute("INSERT OR REPLACE INTO bots (id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, harness, provider_id, permission_mode, model, instructions, workspace_path, workspace_path_key, workspace_managed, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
  cfg['botId'], 'Legacy 104 Bot', 'Coordinator', 'hex', 'cobalt', cfg['botSprite'], cfg['botAccent'],
  'pi', None, 'full-access', '', '', cfg['workspacePath'], cfg['workspacePath'], 1, now, now,
))
db.execute("PRAGMA user_version=16")
db.commit()
db.close()
print("host v16 synthesized")
`
  const hostResult = spawnSync('python3', ['-I', '-c', hostScript, JSON.stringify({
    hostDb: path.join(profileDir, 'host.db'), botId, botSprite, botAccent, workspacePath: botWorkspace,
  })], { encoding: 'utf8' })
  if (hostResult.status !== 0) throw new Error(`synthesize official host v16 failed: ${hostResult.stderr}`)

  const apiScript = `
import sqlite3, sys, json, time
cfg = json.loads(sys.argv[1])
db = sqlite3.connect(cfg['apiDb'])
db.execute("PRAGMA foreign_keys=OFF")
host_cols = {row[1] for row in db.execute("PRAGMA table_info(hosts)")}
if "protocol" in host_cols:
    db.execute("ALTER TABLE hosts DROP COLUMN protocol")
member_cols = {row[1] for row in db.execute("PRAGMA table_info(bot_group_members)")}
assert "avatar_sprite" in member_cols and "avatar_accent" in member_cols, "official v0.104 API schema must have Bot Identity member columns"
now = int(time.time() * 1000)
db.execute("INSERT OR REPLACE INTO bot_groups (id, host_id, name, folder, workspace_path, stopped, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)", (
  cfg['groupId'], cfg['hostId'], 'Legacy 104 Room', 'v104-legacy-room', cfg['workspacePath'], 0, now, now,
))
db.execute("INSERT OR REPLACE INTO bot_group_members (id, group_id, bot_host_id, bot_id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent, session_id, joined_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (
  cfg['memberId'], cfg['groupId'], cfg['hostId'], cfg['botId'], 'Legacy 104 Bot', 'Coordinator',
  'hex', 'cobalt', cfg['memberSprite'], cfg['memberAccent'], '', now,
))
db.execute("PRAGMA user_version=13")
db.commit()
db.close()
print("api v13 synthesized")
`
  const apiResult = spawnSync('python3', ['-I', '-c', apiScript, JSON.stringify({
    apiDb: path.join(profileDir, 'api.db'), hostId, botId, groupId, memberId,
    memberSprite, memberAccent, workspacePath: botWorkspace,
  })], { encoding: 'utf8' })
  if (apiResult.status !== 0) throw new Error(`synthesize official API v13 failed: ${apiResult.stderr}`)
}

async function cleanup() {
  await closeElectron()
  await stopRuntime(seedProfile, seedRuntime)
  await stopRuntime(v104Profile, v104Runtime)
  for (const [src, name] of [
    [path.join(v104Profile, 'logs', 'main.log'), 'official-v104-electron-main.log'],
    [path.join(v104Profile, 'logs', 'audit.jsonl'), 'official-v104-audit.jsonl'],
    [path.join(seedProfile, 'logs', 'main.log'), 'seed-official-v104-electron-main.log'],
  ]) {
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(rawDir, name))
  }
  if (fs.existsSync(path.join(v104Runtime, 'logs'))) {
    for (const name of fs.readdirSync(path.join(v104Runtime, 'logs'))) {
      if (!name.endsWith('.log')) continue
      try { fs.copyFileSync(path.join(v104Runtime, 'logs', name), path.join(rawDir, `official-v104-runtime-${name}`)) } catch { /* ignore */ }
    }
  }
  if (process.env.ICODE_KEEP_WORKDIR !== '1') {
    try { fs.rmSync(workRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  const frameFiles = fs.readdirSync(framesDir).filter((name) => name.endsWith('.jpg')).sort()
  if (frameFiles.length > 1) {
    const ffmpeg = [
      path.join(os.homedir(), '.cache', 'ms-playwright', 'ffmpeg-1013', 'ffmpeg-linux'),
      path.join(os.homedir(), '.cache', 'ms-playwright', 'ffmpeg-1011', 'ffmpeg-linux'),
    ].find((candidate) => fs.existsSync(candidate))
    if (ffmpeg) {
      const out = path.join(videoDir, 'official-v104-upgrade.webm')
      const input = Buffer.concat(frameFiles.map((name) => fs.readFileSync(path.join(framesDir, name))))
      const result = spawnSync(ffmpeg, [
        '-y', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', '1', '-i', 'pipe:0',
        '-vf', 'scale=1280:-2', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '38', '-pix_fmt', 'yuv420p',
        '-f', 'webm', out,
      ], { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      if (result.status === 0 && fs.existsSync(out)) {
        log(`video encoded ${out} frames=${frameFiles.length} bytes=${fs.statSync(out).size}`)
        report.video = path.relative(repoRoot, out)
        fs.rmSync(framesDir, { recursive: true, force: true })
      } else {
        log(`official v0.104 ffmpeg failed: ${(result.stderr || '').slice(-500)}`)
      }
    }
  }
  if (report.status !== 'passed') {
    report.completedAt = new Date().toISOString()
    report.status = 'failed'
  }
  fs.writeFileSync(path.join(rawDir, 'official-v104-run.json'), JSON.stringify(report, null, 2) + '\n')
}

async function main() {
  // 1. Seed a real current profile, then synthesize the official v0.104.0
  // profile schema (host v16 / API v13) with existing Bot Identity rows.
  log('seeding real profile before official v0.104.0 schema synthesis')
  await launchElectron(seedProfile, seedRuntime)
  client = makeApiClient(seedProfile)
  await waitFor(async () => (await apiRequest(client, 'GET', '/v1/hosts')).hosts?.some((h) => h.id === client.hostId && h.online), 30000, 'seed host online')
  const hostId = client.hostId
  await closeElectron()
  await stopRuntime(seedProfile, seedRuntime)
  fs.cpSync(seedProfile, v104Profile, { recursive: true })
  for (const stale of ['runtime-endpoint.json', 'host-location.json', 'host-location.json.pending']) {
    try { fs.rmSync(path.join(v104Profile, stale), { force: true }) } catch { /* ignore */ }
  }
  try { fs.rmSync(path.join(v104Profile, 'backups'), { recursive: true, force: true }) } catch { /* ignore */ }
  fs.mkdirSync(v104Runtime, { recursive: true })
  synthesizeOfficialV104Profile(v104Profile, hostId)
  const oldHost = inspectHostDatabase(path.join(v104Profile, 'host.db'))
  const oldApi = inspectApiDatabase(path.join(v104Profile, 'api.db'))
  if (oldHost.version !== 16 || oldHost.ownerTable !== 0 || oldHost.bot?.sprite !== botSprite || oldHost.bot?.accent !== botAccent) {
    throw new Error(`synthesized host v16 mismatch: ${JSON.stringify(oldHost)}`)
  }
  if (oldApi.version !== 13 || oldApi.hostColumns.includes('protocol') || oldApi.member?.sprite !== memberSprite || oldApi.member?.accent !== memberAccent) {
    throw new Error(`synthesized API v13 mismatch: ${JSON.stringify(oldApi)}`)
  }
  log(`official v0.104.0 profile synthesized (host v16, api v13, bot/member sprites present; official v0.104 app not run)`)

  // 2. Launch packaged 0.105.0 Electron with no ICODE_FROM_VERSION.
  await launchElectron(v104Profile, v104Runtime, {}, true)
  client = makeApiClient(v104Profile)
  await waitFor(async () => (await apiRequest(client, 'GET', '/v1/hosts')).hosts?.some((h) => h.id === client.hostId && h.online), 30000, 'v104 profile host online')

  await step('official v0.104 profile first boot: default continuity state, schemas and backups', async () => {
    const continuity = await apiRequest(client, 'GET', '/v1/continuity')
    if (!continuity.needsSummary || !continuity.continuity) throw new Error('first-boot summary not required')
    const c = continuity.continuity
    if (c.fromVersion !== officialVersion || c.toVersion !== currentVersion) {
      throw new Error(`continuity versions ${c.fromVersion}->${c.toVersion}, want ${officialVersion}->${currentVersion}`)
    }
    if (c.architecture !== 'continuity-v1') throw new Error(`architecture ${c.architecture}`)
    const backupDir = path.resolve(v104Profile, c.preContinuityBackup)
    if (!fs.existsSync(path.join(backupDir, 'host.db')) || !fs.existsSync(path.join(backupDir, 'api.db')) || !fs.existsSync(path.join(backupDir, 'backup.json'))) {
      throw new Error(`pre-continuity backup missing: ${backupDir}`)
    }
    const backupHost = inspectHostDatabase(path.join(backupDir, 'host.db'))
    const backupApi = inspectApiDatabase(path.join(backupDir, 'api.db'))
    if (backupHost.version !== 16 || backupHost.ownerTable !== 0 || backupHost.bot?.sprite !== botSprite || backupHost.bot?.accent !== botAccent) {
      throw new Error(`pre-continuity host backup mismatch: ${JSON.stringify(backupHost)}`)
    }
    if (backupApi.version !== 13 || backupApi.hostColumns.includes('protocol') || backupApi.member?.sprite !== memberSprite || backupApi.member?.accent !== memberAccent) {
      throw new Error(`pre-continuity API backup mismatch: ${JSON.stringify(backupApi)}`)
    }
    const host = inspectHostDatabase(path.join(v104Profile, 'host.db'))
    if (host.version !== 17 || host.ownerTable !== 1 || !host.botColumns.includes('avatar_sprite') || !host.botColumns.includes('avatar_accent') ||
        host.bot?.sprite !== botSprite || host.bot?.accent !== botAccent) {
      throw new Error(`host v16->v17 migration mismatch: ${JSON.stringify(host)}`)
    }
    const api = inspectApiDatabase(path.join(v104Profile, 'api.db'))
    if (api.version !== 14 || !api.hostColumns.includes('protocol') || String(api.hostProtocolDefault) !== '2' ||
        !api.memberColumns.includes('avatar_sprite') || !api.memberColumns.includes('avatar_accent') ||
        api.member?.sprite !== memberSprite || api.member?.accent !== memberAccent || !api.groupPresent) {
      throw new Error(`API v13->v14 migration mismatch: ${JSON.stringify(api)}`)
    }
    const backupsDir = path.join(v104Profile, 'backups')
    const preMigration = fs.readdirSync(backupsDir).filter((name) => /^host\.db\.pre-v17\..*\.db$/u.test(name))
    if (preMigration.length === 0) throw new Error('host.db.pre-v17 migration backup missing')
    const migrationInfo = JSON.parse(fs.readFileSync(path.join(backupsDir, 'migration.json'), 'utf8'))
    if (migrationInfo.fromVersion !== 16 || migrationInfo.toVersion !== 17) {
      throw new Error(`migration.json unexpected: ${JSON.stringify(migrationInfo)}`)
    }
    const bots = await apiRequest(client, 'GET', `/v1/hosts/${client.hostId}/bots`)
    const bot = bots.bots?.find((entry) => entry.id === botId)
    if (!bot || bot.avatarSprite !== botSprite || bot.avatarAccent !== botAccent) {
      throw new Error(`bot identity lost through API: ${JSON.stringify(bots)}`)
    }
    const groupResp = await apiRequest(client, 'GET', `/v1/groups/${groupId}`)
    const member = groupResp.group?.members?.find((entry) => entry.id === memberId)
    if (!member || member.avatarSprite !== memberSprite || member.avatarAccent !== memberAccent) {
      throw new Error(`group member identity lost through API: ${JSON.stringify(groupResp)}`)
    }
    if (!fs.existsSync(path.join(v104Runtime, 'state', 'continuity.json'))) throw new Error('continuity marker file missing')
    return { continuity: { fromVersion: c.fromVersion, toVersion: c.toVersion, backup: c.preContinuityBackup }, host, api, backupHost, backupApi, preMigration, migrationInfo }
  })

  await step('first-boot summary dialog is shown for official v0.104 profile and acknowledged', async () => {
    await waitFor(async () => (await page.locator('body').innerText()).includes('iCode was upgraded to the continuous runtime'), 15000, 'first-boot dialog')
    const body = await page.locator('body').innerText()
    if (!body.includes(officialVersion) || !body.includes(currentVersion)) {
      throw new Error(`dialog does not show ${officialVersion} -> ${currentVersion}`)
    }
    await screenshot('11-official-v104-first-boot-summary')
    await page.getByRole('button', { name: 'Got it' }).click()
    await waitFor(async () => {
      const continuity = await apiRequest(client, 'GET', '/v1/continuity')
      return continuity.needsSummary === false && continuity.continuity?.acknowledgedAt
    }, 10000, 'continuity acknowledged')
    await waitFor(async () => !(await page.locator('body').innerText()).includes('iCode was upgraded to the continuous runtime'), 5000, 'dialog dismissed')
    return { acknowledged: true }
  })

  // 3. Live session blocks downgrade to official v0.104.0; floor 0.105.0.
  let liveSessionId
  await step('downgrade-check(target=0.104.0) is blocked and requires Stop & Quit + downgrade-prepare', async () => {
    setupRepoAndWorktree(client, workRoot, 'v104-repo')
    const wt = await addRepoWorktree(client, path.join(workRoot, 'v104-repo'), 'feature/v104')
    const session = await createSession(client, wt.worktreeId, 'terminal', 'shell', { title: 'v104-live' })
    liveSessionId = session.id
    const term = await openTerminal(client, liveSessionId)
    term.sendInput('echo OFFICIAL_V104_LIVE\n')
    await term.readUntil('OFFICIAL_V104_LIVE', 10000)
    term.close()
    const check = runtimeCLI(v104Runtime, v104Profile, ['downgrade-check', '--target', officialVersion])
    if (check.allowed !== false || check.architectureMinVersion !== currentVersion) {
      throw new Error(`downgrade-check floor mismatch: ${JSON.stringify(check)}`)
    }
    if (!check.liveSessions?.some((entry) => entry.id === liveSessionId)) {
      throw new Error(`downgrade-check did not list live session: ${JSON.stringify(check)}`)
    }
    const requires = check.requires || []
    if (!requires.includes('stop-and-quit') || !requires.includes('downgrade-prepare')) {
      throw new Error(`downgrade-check requires missing: ${JSON.stringify(check)}`)
    }
    return { check }
  })

  await step('Stop & Quit + downgrade-prepare restores official v0.104.0 host v16/API v13 schema', async () => {
    runtimeCLI(v104Runtime, v104Profile, ['stop-all'])
    await waitFor(() => {
      const recs = readProcessRecords(v104Runtime)
      return Object.values(recs).every((pid) => !isAlive(pid)) && Object.values(readSlots(v104Profile)).every((pid) => !isAlive(pid))
    }, 20000, 'runtime stopped after Stop & Quit')
    const stoppedCheck = runtimeCLI(v104Runtime, v104Profile, ['downgrade-check', '--target', officialVersion])
    if (stoppedCheck.allowed !== true || !stoppedCheck.requires?.includes('stop-and-quit') || !stoppedCheck.requires?.includes('downgrade-prepare')) {
      throw new Error(`downgrade-check after Stop & Quit = ${JSON.stringify(stoppedCheck)}`)
    }
    const state = runtimeCLI(v104Runtime, v104Profile, ['downgrade-prepare', '--target', officialVersion, '--from', currentVersion])
    if (state.to !== officialVersion || !state.manifestSha256) throw new Error(`downgrade-prepare state = ${JSON.stringify(state)}`)
    if (!fs.existsSync(path.join(v104Profile, 'downgrade.json'))) throw new Error('downgrade.json missing')
    if (!fs.existsSync(path.join(state.backupDir, 'host.db')) || !fs.existsSync(path.join(state.backupDir, 'api.db'))) {
      throw new Error(`pre-downgrade backup incomplete: ${state.backupDir}`)
    }
    if (!fs.existsSync(path.join(state.backupDir, 'downgrade-manifest.json'))) {
      throw new Error('downgrade-manifest.json missing in pre-downgrade backup')
    }
    if (!fs.existsSync(path.join(state.backupDir, 'continuity.json'))) {
      throw new Error('pre-downgrade backup did not preserve continuity marker')
    }
    if (fs.existsSync(path.join(v104Runtime, 'state', 'continuity.json'))) throw new Error('continuity marker not cleared by downgrade-prepare')
    const backupHost = inspectHostDatabase(path.join(state.backupDir, 'host.db'))
    const backupApi = inspectApiDatabase(path.join(state.backupDir, 'api.db'))
    if (backupHost.version !== 17 || backupApi.version !== 14) {
      throw new Error(`pre-downgrade backup schema unexpected: host=${backupHost.version} api=${backupApi.version}`)
    }
    const restoredHost = inspectHostDatabase(path.join(v104Profile, 'host.db'))
    const restoredApi = inspectApiDatabase(path.join(v104Profile, 'api.db'))
    if (restoredHost.version !== 16 || restoredHost.ownerTable !== 0 ||
        !restoredHost.botColumns.includes('avatar_sprite') || !restoredHost.botColumns.includes('avatar_accent') ||
        restoredHost.bot?.sprite !== botSprite || restoredHost.bot?.accent !== botAccent) {
      throw new Error(`restored host schema is not official v0.104.0 v16: ${JSON.stringify(restoredHost)}`)
    }
    if (restoredApi.version !== 13 || restoredApi.hostColumns.includes('protocol') ||
        !restoredApi.memberColumns.includes('avatar_sprite') || !restoredApi.memberColumns.includes('avatar_accent') ||
        restoredApi.member?.sprite !== memberSprite || restoredApi.member?.accent !== memberAccent) {
      throw new Error(`restored API schema is not official v0.104.0 v13: ${JSON.stringify(restoredApi)}`)
    }
    return { state, restoredHost, restoredApi, backupHost, backupApi }
  })

  report.completedAt = new Date().toISOString()
  report.status = 'passed'
  log('all official v0.104.0 profile upgrade/downgrade steps passed')
}

main().then(async () => {
  await cleanup()
  process.exit(0)
}).catch(async (error) => {
  report.errors.push({ fatal: error?.stack || String(error) })
  log(`FATAL ${error?.stack || error}`)
  await cleanup()
  process.exit(1)
})
