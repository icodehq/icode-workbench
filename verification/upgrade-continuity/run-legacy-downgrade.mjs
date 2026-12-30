#!/usr/bin/env node
// Second Electron verification phase: synthesize a legacy v0.102-style profile,
// launch the packaged Electron shell for the first continuity upgrade, verify
// the one-time summary/backup, then verify Stop & Quit + downgrade-prepare and
// rejection of a silent cross-architecture downgrade.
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
const artifacts = path.join(repoRoot, 'verification', 'upgrade-continuity')
const rawDir = path.join(artifacts, 'raw')
const shotsDir = path.join(artifacts, 'screenshots')
const videoDir = path.join(artifacts, 'video')
const framesDir = path.join(videoDir, 'legacy-frames')
for (const dir of [rawDir, shotsDir, videoDir, framesDir]) fs.mkdirSync(dir, { recursive: true })
const requireRenderer = createRequire(path.join(repoRoot, 'desktop', 'renderer', 'package.json'))
const { _electron: electron } = requireRenderer('@playwright/test')
const appExe = path.join(repoRoot, 'desktop', 'release', 'linux-unpacked', 'icode')
const payloadSource = path.join(repoRoot, 'desktop', 'release', 'linux-unpacked', 'resources', 'runtime', 'bin')
const nodeBin = path.join(path.dirname(process.execPath), 'node')
const fixtures = path.join(artifacts, 'fixtures')

const workBase = process.env.ICODE_VERIFY_TMPDIR || '/var/tmp'
fs.mkdirSync(workBase, { recursive: true })
const workRoot = fs.mkdtempSync(path.join(workBase, 'icode-legacy-continuity-'))
const seedProfile = path.join(workRoot, 'seed-profile')
const seedRuntime = path.join(workRoot, 'seed-runtime')
const legacyProfile = path.join(workRoot, 'legacy-profile')
const legacyRuntime = path.join(workRoot, 'legacy-runtime')
for (const dir of [seedProfile, seedRuntime]) fs.mkdirSync(dir, { recursive: true })

const report = { startedAt: new Date().toISOString(), workRoot, steps: [], screenshots: [], errors: [] }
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
  fs.appendFileSync(path.join(rawDir, 'legacy-run.log'), line + '\n')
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
  return {
    ...process.env,
    ICODE_PROFILE_DIR: profileDir,
    ICODE_RUNTIME_DIR: runtimeRoot,
    ICODE_WINDOW_SIZE: '2564x1444',
    ICODE_MOBILE_LISTEN: '127.0.0.1:0',
    ICODE_FROM_VERSION: '0.102.0',
    ICODE_TEST_NODE: nodeBin,
    PATH: `${fixtures}${path.delimiter}${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || ''}`,
    ...extra,
  }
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

function synthesizeLegacyDatabase(dbPath) {
  const script = `
import sqlite3, sys, time
db = sqlite3.connect(sys.argv[1])
now = int(time.time() * 1000)
db.execute("PRAGMA foreign_keys=OFF")
try:
    db.execute("DROP TABLE IF EXISTS session_owner_runtime")
except Exception:
    pass
bot_cols = {row[1] for row in db.execute("PRAGMA table_info(bots)")}
if "avatar_sprite" in bot_cols:
    db.execute("ALTER TABLE bots DROP COLUMN avatar_sprite")
if "avatar_accent" in bot_cols:
    db.execute("ALTER TABLE bots DROP COLUMN avatar_accent")
cols = {row[1] for row in db.execute("PRAGMA table_info(sessions)")}
rows = [
  ("ses_legacy_chat", "wt_legacy", "Legacy bot chat", "chat", "pi", "exited", "inc_legacy_chat", 1, "host_restarted", "legacy session stopped by the first continuity upgrade"),
  ("ses_legacy_term", "wt_legacy", "Legacy terminal", "terminal", "shell", "exited", "inc_legacy_term", 1, "host_restarted", "legacy terminal stopped by the first continuity upgrade"),
]
for row in rows:
    values = {
      "id": row[0], "worktree_id": row[1], "bot_id": None, "group_id": "", "bot_home": 0,
      "archived": 0, "title": row[2], "kind": row[3], "harness": row[4], "provider_id": None,
      "approval_mode": "default", "cwd": "", "state": row[5], "incarnation_id": row[6],
      "exit_code": None, "exit_requested": row[7], "error_code": row[8], "error_message": row[9],
      "resume_token": None, "attention_acked_at": None, "created_at": now - 60000,
      "updated_at": now, "started_at": now - 60000, "exited_at": now,
    }
    names = [c for c in values if c in cols]
    placeholders = ",".join("?" for _ in names)
    db.execute(f"INSERT OR REPLACE INTO sessions ({','.join(names)}) VALUES ({placeholders})", [values[c] for c in names])
db.execute("INSERT OR REPLACE INTO chat_sessions (session_id, provider_handle, permission_mode) VALUES (?,?,?)",
           ("ses_legacy_chat", "legacy-provider-handle", "full-access"))
db.execute("PRAGMA user_version=15")
db.commit()
db.close()
print("synthesized")
`
  const result = spawnSync('python3', ['-I', '-c', script, dbPath], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`synthesize legacy DB failed: ${result.stderr}`)
}

function synthesizeLegacyApiDatabase(dbPath) {
  const script = `
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA foreign_keys=OFF")
drops = {
  "hosts": ["protocol"],
  "bot_groups": ["revision"],
  "bot_group_members": ["stopped_through_seq", "avatar_sprite", "avatar_accent"],
  "bot_group_posts": ["command_json"],
  "bot_group_turns": ["session_id", "outcome", "duration_ms", "frozen_json", "queue_text", "steered_into_turn_id", "queue_removed", "handed_off_json"],
  "bot_group_cleanups": ["keep_history"],
}
for table, columns in drops.items():
    existing = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
    for column in columns:
        if column in existing:
            db.execute(f"ALTER TABLE {table} DROP COLUMN {column}")
db.execute("PRAGMA user_version=11")
db.commit()
db.close()
print("api synthesized")
`
  const result = spawnSync('python3', ['-I', '-c', script, dbPath], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`synthesize legacy API DB failed: ${result.stderr}`)
}

function inspectApiDatabase(dbPath) {
  const script = `
import sqlite3, sys, json
db = sqlite3.connect(sys.argv[1])
version = db.execute("PRAGMA user_version").fetchone()[0]
host_cols = [row[1] for row in db.execute("PRAGMA table_info(hosts)")]
member_cols = [row[1] for row in db.execute("PRAGMA table_info(bot_group_members)")]
print(json.dumps({"version": version, "hostColumns": host_cols, "memberColumns": member_cols}))
`
  const result = spawnSync('python3', ['-I', '-c', script, dbPath], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`inspect API DB failed: ${result.stderr}`)
  return JSON.parse(result.stdout.trim())
}

function inspectHostDatabase(dbPath) {
  const script = `
import sqlite3, sys, json
db = sqlite3.connect(sys.argv[1])
version = db.execute("PRAGMA user_version").fetchone()[0]
bot_cols = [row[1] for row in db.execute("PRAGMA table_info(bots)")]
owner = db.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='session_owner_runtime'").fetchone()[0]
print(json.dumps({"version": version, "botColumns": bot_cols, "ownerTable": owner}))
`
  const result = spawnSync('python3', ['-I', '-c', script, dbPath], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`inspect host DB failed: ${result.stderr}`)
  return JSON.parse(result.stdout.trim())
}

async function cleanup() {
  await closeElectron()
  await stopRuntime(seedProfile, seedRuntime)
  await stopRuntime(legacyProfile, legacyRuntime)
  for (const [src, name] of [
    [path.join(legacyProfile, 'logs', 'main.log'), 'legacy-electron-main.log'],
    [path.join(legacyProfile, 'logs', 'audit.jsonl'), 'legacy-audit.jsonl'],
    [path.join(seedProfile, 'logs', 'main.log'), 'seed-electron-main.log'],
  ]) {
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(rawDir, name))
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
      const out = path.join(videoDir, 'legacy-downgrade.webm')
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
        log(`legacy ffmpeg failed: ${(result.stderr || '').slice(-500)}`)
      }
    }
  }
  if (report.status !== 'passed') {
    report.completedAt = new Date().toISOString()
    report.status = 'failed'
  }
  fs.writeFileSync(path.join(rawDir, 'legacy-run.json'), JSON.stringify(report, null, 2) + '\n')
}

async function main() {
  // 1. Seed a real enrolled local profile (api.db + host.json + real host.db).
  log('seeding fresh profile for legacy synthesis')
  await launchElectron(seedProfile, seedRuntime)
  client = makeApiClient(seedProfile)
  await waitFor(async () => (await apiRequest(client, 'GET', '/v1/hosts')).hosts?.some((h) => h.id === client.hostId && h.online), 30000, 'seed host online')
  await closeElectron()
  await stopRuntime(seedProfile, seedRuntime)
  fs.cpSync(seedProfile, legacyProfile, { recursive: true })
  for (const stale of ['runtime-endpoint.json', 'host-location.json', 'host-location.json.pending']) {
    try { fs.rmSync(path.join(legacyProfile, stale), { force: true }) } catch { /* ignore */ }
  }
  fs.mkdirSync(legacyRuntime, { recursive: true })
  synthesizeLegacyDatabase(path.join(legacyProfile, 'host.db'))
  synthesizeLegacyApiDatabase(path.join(legacyProfile, 'api.db'))
  log('legacy profile synthesized (host schema v15, api schema v11, host_restarted session rows, no continuity marker)')

  // 2. Launch packaged Electron over the legacy profile: first continuity boot.
  await launchElectron(legacyProfile, legacyRuntime, {}, true)
  client = makeApiClient(legacyProfile)
  await waitFor(async () => (await apiRequest(client, 'GET', '/v1/hosts')).hosts?.some((h) => h.id === client.hostId && h.online), 30000, 'legacy host online')
  const summary = await step('first continuity upgrade writes marker, backup and impacted summary', async () => {
    const continuity = await apiRequest(client, 'GET', '/v1/continuity')
    if (!continuity.needsSummary || !continuity.continuity) throw new Error('first-boot summary not required')
    const c = continuity.continuity
    if (c.fromVersion !== '0.102.0' || c.toVersion !== currentVersion) throw new Error(`versions ${c.fromVersion}->${c.toVersion}`)
    if (c.impacted.total < 2 || c.impacted.chats < 1 || c.impacted.terminals < 1 || c.impacted.resumableChats < 1) {
      throw new Error(`impacted summary unexpected: ${JSON.stringify(c.impacted)}`)
    }
    const backupDir = path.resolve(legacyProfile, c.preContinuityBackup)
    if (!fs.existsSync(path.join(backupDir, 'host.db')) || !fs.existsSync(path.join(backupDir, 'backup.json'))) {
      throw new Error(`pre-continuity backup missing: ${backupDir}`)
    }
    if (!fs.existsSync(path.join(legacyRuntime, 'state', 'continuity.json'))) throw new Error('continuity marker file missing')
    const schema = inspectHostDatabase(path.join(legacyProfile, 'host.db'))
    if (schema.version !== 17 || !schema.botColumns.includes('avatar_sprite') || !schema.botColumns.includes('avatar_accent') || schema.ownerTable !== 1) {
      throw new Error(`merged v15->v17 migration incomplete: ${JSON.stringify(schema)}`)
    }
    const migrationBackupDir = path.join(legacyProfile, 'backups')
    const preMigration = fs.existsSync(migrationBackupDir) ? fs.readdirSync(migrationBackupDir).filter((name) => /^host\.db\.pre-v17\..*\.db$/u.test(name)) : []
    if (preMigration.length === 0) throw new Error('pre-migration host.db backup missing')
    const migrationInfo = JSON.parse(fs.readFileSync(path.join(migrationBackupDir, 'migration.json'), 'utf8'))
    if (migrationInfo.fromVersion !== 15 || migrationInfo.toVersion !== 17) {
      throw new Error(`migration.json unexpected: ${JSON.stringify(migrationInfo)}`)
    }
    const apiSchema = inspectApiDatabase(path.join(legacyProfile, 'api.db'))
    if (apiSchema.version !== 14 || !apiSchema.hostColumns.includes('protocol') ||
        !apiSchema.memberColumns.includes('avatar_sprite') || !apiSchema.memberColumns.includes('avatar_accent') ||
        !apiSchema.memberColumns.includes('stopped_through_seq')) {
      throw new Error(`merged v11->v14 API migration incomplete: ${JSON.stringify(apiSchema)}`)
    }
    return { impacted: c.impacted, backup: c.preContinuityBackup, schema, apiSchema, preMigration }
  })
  await step('first-boot summary dialog is shown in Electron and acknowledged', async () => {
    await waitFor(async () => (await page.locator('body').innerText()).includes('iCode was upgraded to the continuous runtime'), 15000, 'first-boot dialog')
    await screenshot('10-first-boot-summary')
    const button = page.getByRole('button', { name: 'Got it' })
    await button.click()
    await waitFor(async () => {
      const continuity = await apiRequest(client, 'GET', '/v1/continuity')
      return continuity.needsSummary === false && continuity.continuity?.acknowledgedAt
    }, 10000, 'continuity acknowledged')
    await waitFor(async () => !(await page.locator('body').innerText()).includes('iCode was upgraded to the continuous runtime'), 5000, 'dialog dismissed')
    const continuity = await apiRequest(client, 'GET', '/v1/continuity')
    return { summaryShownAt: continuity.continuity.summaryShownAt, acknowledgedAt: continuity.continuity.acknowledgedAt }
  })

  // 3. Live session blocks downgrade; silent cross-architecture apply is rejected.
  let liveSessionId
  let worktreeId
  await step('live session blocks downgrade and silent cross-architecture apply is rejected', async () => {
    setupRepoAndWorktree(client, workRoot, 'legacy-repo')
    const wt = await addRepoWorktree(client, path.join(workRoot, 'legacy-repo'), 'feature/legacy')
    worktreeId = wt.worktreeId
    const session = await createSession(client, worktreeId, 'terminal', 'shell', { title: 'legacy-live' })
    liveSessionId = session.id
    const term = await openTerminal(client, liveSessionId)
    term.sendInput('echo LEGACY_LIVE_READY\n')
    await term.readUntil('LEGACY_LIVE_READY', 10000)
    term.close()
    const check = runtimeCLI(legacyRuntime, legacyProfile, ['downgrade-check', '--target', '0.102.0'])
    if (check.allowed !== false || !check.liveSessions?.some((s) => s.id === liveSessionId)) {
      throw new Error(`downgrade-check did not block live session: ${JSON.stringify(check)}`)
    }
    let prepareFailed = false
    try {
      runtimeCLI(legacyRuntime, legacyProfile, ['downgrade-prepare', '--target', '0.102.0'])
    } catch { prepareFailed = true }
    if (!prepareFailed) throw new Error('downgrade-prepare succeeded while a live session existed')
    // Stage a 0.102.0 payload and verify apply refuses a silent cross-architecture switch.
    const payloadOld = path.join(workRoot, 'payload-0.102.0')
    const { makePayload } = await import('./lib/helpers.mjs')
    makePayload(payloadSource, payloadOld, '0.102.0')
    runtimeCLI(legacyRuntime, legacyProfile, ['stage', '--payload-dir', payloadOld])
    let applyFailed = false
    let applyError = ''
    try {
      runtimeCLI(legacyRuntime, legacyProfile, ['apply', '--target', '0.102.0'])
    } catch (error) {
      applyFailed = true
      applyError = String(error.message || error)
    }
    if (!applyFailed || !/architecture floor|downgrade-prepare/i.test(applyError)) {
      throw new Error(`silent cross-architecture apply was not rejected: ${applyError}`)
    }
    const status = runtimeCLI(legacyRuntime, legacyProfile, ['status'])
    if (status.current?.apiVersion !== currentVersion) throw new Error(`current changed by rejected downgrade: ${JSON.stringify(status.current)}`)
    return { check, applyError: applyError.slice(0, 200) }
  })

  await step('Stop & Quit enables downgrade-check and downgrade-prepare restores pre-continuity state', async () => {
    runtimeCLI(legacyRuntime, legacyProfile, ['stop-all'])
    await waitFor(() => {
      const recs = readProcessRecords(legacyRuntime)
      return Object.values(recs).every((pid) => !isAlive(pid)) && Object.values(readSlots(legacyProfile)).every((pid) => !isAlive(pid))
    }, 20000, 'runtime stopped after Stop & Quit')
    const check = runtimeCLI(legacyRuntime, legacyProfile, ['downgrade-check', '--target', '0.102.0'])
    if (check.allowed !== true || !check.requires?.includes('downgrade-prepare')) {
      throw new Error(`downgrade-check after Stop & Quit = ${JSON.stringify(check)}`)
    }
    const state = runtimeCLI(legacyRuntime, legacyProfile, ['downgrade-prepare', '--target', '0.102.0', '--from', currentVersion])
    if (state.to !== '0.102.0' || !state.manifestSha256) throw new Error(`downgrade-prepare state = ${JSON.stringify(state)}`)
    if (fs.existsSync(path.join(legacyRuntime, 'state', 'continuity.json'))) throw new Error('continuity marker not cleared by downgrade-prepare')
    if (!fs.existsSync(path.join(legacyProfile, 'downgrade.json'))) throw new Error('downgrade.json missing')
    if (!fs.existsSync(path.join(state.backupDir, 'continuity.json'))) throw new Error('backup did not preserve continuity marker')
    // Restored host.db is the legacy schema again (user_version 15).
    const restored = inspectHostDatabase(path.join(legacyProfile, 'host.db'))
    if (restored.version !== 15) throw new Error(`restored host.db user_version=${restored.version} want 15`)
    if (restored.botColumns.includes('avatar_sprite') || restored.botColumns.includes('avatar_accent') || restored.ownerTable !== 0) {
      throw new Error(`restored host.db is not pre-continuity v15: ${JSON.stringify(restored)}`)
    }
    const restoredApi = inspectApiDatabase(path.join(legacyProfile, 'api.db'))
    if (restoredApi.version !== 11 || restoredApi.hostColumns.includes('protocol') ||
        restoredApi.memberColumns.includes('avatar_sprite') || restoredApi.memberColumns.includes('avatar_accent')) {
      throw new Error(`restored api.db is not pre-continuity v11: ${JSON.stringify(restoredApi)}`)
    }
    return { state, restored, restoredApi }
  })

  report.completedAt = new Date().toISOString()
  report.status = 'passed'
  log('all legacy/downgrade steps passed')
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
