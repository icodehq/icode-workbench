#!/usr/bin/env node
// Real packaged-Electron continuity verification. Drives the packaged iCode
// shell (thin Electron client), the runtime manager, icode-api, icodelet,
// icode-sessiond slots, and the real Node bridge with the deterministic Pi
// fixture while APIs/hosts/daemon slots are restarted and upgraded.
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  addRepoWorktree, apiRequest, chatHistory, createSession, findRepoRoot, historyText,
  isAlive, makeApiClient, makePayload, openTerminal, readEndpoint, readProcessRecords,
  readSlots, requestState, runtimeCLI, setupRepoAndWorktree, sleep, verifyHistoryOrder,
  waitChat, waitFor,
} from './lib/helpers.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

const repoRoot = findRepoRoot()
const packageVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8')).version
if (packageVersion !== '0.105.0') throw new Error(`unexpected desktop/package.json version ${packageVersion}; release-prep expects 0.105.0`)
const currentVersion = packageVersion
const nextVersion = '0.106.0'
const failingVersion = '0.107.0'
const artifacts = path.join(repoRoot, 'verification', 'upgrade-continuity')
const rawDir = path.join(artifacts, 'raw')
const shotsDir = path.join(artifacts, 'screenshots')
const videoDir = path.join(artifacts, 'video')
const framesDir = path.join(videoDir, 'frames')
for (const dir of [rawDir, shotsDir, videoDir, framesDir]) fs.mkdirSync(dir, { recursive: true })
const requireRenderer = createRequire(path.join(repoRoot, 'desktop', 'renderer', 'package.json'))
const { _electron: electron } = requireRenderer('@playwright/test')

const appExe = path.join(repoRoot, 'desktop', 'release', 'linux-unpacked', 'icode')
const payloadSource = path.join(repoRoot, 'desktop', 'release', 'linux-unpacked', 'resources', 'runtime', 'bin')
const nodeBin = path.join(path.dirname(process.execPath), 'node')
const fixtures = path.join(artifacts, 'fixtures')

const workBase = process.env.ICODE_VERIFY_TMPDIR || '/var/tmp'
fs.mkdirSync(workBase, { recursive: true })
const workRoot = fs.mkdtempSync(path.join(workBase, 'icode-electron-continuity-'))
const profileDir = path.join(workRoot, 'profile')
const runtimeRoot = path.join(workRoot, 'runtime')
const piLog = path.join(workRoot, 'fake-pi.log')
const repoDir = path.join(workRoot, 'repo')
const botWorkspace = path.join(workRoot, 'bot-workspace')
const botWorkspace2 = path.join(workRoot, 'bot-workspace-2')
for (const dir of [profileDir, runtimeRoot, botWorkspace, botWorkspace2]) fs.mkdirSync(dir, { recursive: true })

const report = { startedAt: new Date().toISOString(), workRoot, steps: [], screenshots: [], errors: [] }
let page = null
let electronApp = null
let recording = true
let frameIndex = 0
let recordingLoop = null
let client = null
let cdpSession = null

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`
  console.log(line)
  fs.appendFileSync(path.join(rawDir, 'electron-run.log'), line + '\n')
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

async function screenshot(name, clip = true) {
  if (!page) return null
  const file = path.join(shotsDir, `${name}.png`)
  let dimensions = null
  let size = 0
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (clip) {
      try {
        if (!cdpSession) cdpSession = await page.context().newCDPSession(page)
        await cdpSession.send('Emulation.setDeviceMetricsOverride', {
          width: 2560, height: 1440, deviceScaleFactor: 1, mobile: false,
        })
        await page.waitForTimeout(200 + attempt * 100)
        const inner = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
        if (inner.w !== 2560 || inner.h !== 1440) continue
      } catch (error) {
        log(`screenshot viewport override unavailable: ${error.message}`)
      }
    }
    await page.screenshot({ path: file, animations: 'disabled' })
    size = fs.statSync(file).size
    dimensions = pngDimensions(file)
    if (!clip || (dimensions.width === 2560 && dimensions.height === 1440)) break
  }
  if (!dimensions) {
    await page.screenshot({ path: file, animations: 'disabled' })
    size = fs.statSync(file).size
    dimensions = pngDimensions(file)
  }
  report.screenshots.push({ name, file: path.relative(repoRoot, file), bytes: size, dimensions })
  log(`screenshot ${name} ${dimensions.width}x${dimensions.height} (${size} bytes)`)
  return file
}

function pngDimensions(file) {
  const data = fs.readFileSync(file)
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
}

async function startFrameRecorder() {
  recordingLoop = (async () => {
    while (recording && page) {
      try {
        const file = path.join(framesDir, `frame-${String(frameIndex).padStart(5, '0')}.jpg`)
        await page.screenshot({ path: file, type: 'jpeg', quality: 70, animations: 'disabled' })
        frameIndex += 1
      } catch {
        // page may be navigating / closing
      }
      await sleep(900)
    }
  })()
}

async function stopFrameRecorder() {
  recording = false
  if (recordingLoop) await recordingLoop.catch(() => {})
}

async function reloadWorkbench() {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1800)
}

async function waitHostOnline() {
  await waitFor(async () => {
    const hosts = await apiRequest(client, 'GET', '/v1/hosts')
    return hosts.hosts?.some((host) => host.id === client.hostId && host.online)
  }, 30000, 'host online')
}

async function copyLogs() {
  const logTargets = [
    [path.join(profileDir, 'logs', 'main.log'), 'electron-main.log'],
    [path.join(profileDir, 'logs', 'manager.log'), 'manager.log'],
    [path.join(profileDir, 'logs', 'audit.jsonl'), 'audit.jsonl'],
    [piLog, 'fake-pi.log'],
  ]
  for (const [src, name] of logTargets) {
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(rawDir, name))
  }
  for (const dir of [path.join(profileDir, 'logs'), path.join(runtimeRoot, 'logs')]) {
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.log')) continue
      const src = path.join(dir, name)
      if (path.resolve(src) === path.resolve(path.join(profileDir, 'logs', 'main.log'))) continue
      if (path.resolve(src) === path.resolve(path.join(profileDir, 'logs', 'manager.log'))) continue
      const safe = path.basename(dir) === 'logs' && dir.includes(path.join(profileDir, 'logs')) ? name : `runtime-${name}`
      fs.copyFileSync(src, path.join(rawDir, safe))
    }
  }
}

async function cleanupRuntime() {
  try {
    if (fs.existsSync(path.join(runtimeRoot, 'bin', 'icode-runtime-launcher'))) {
      runtimeCLI(runtimeRoot, profileDir, ['stop-all'], 60000)
    }
  } catch (error) {
    log(`stop-all cleanup: ${error.message}`)
  }
  const pids = [...Object.values(readProcessRecords(runtimeRoot)), ...Object.values(readSlots(profileDir))]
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

async function main() {
  log(`starting packaged Electron ${appExe}`)
  log(`profile=${profileDir} runtimeRoot=${runtimeRoot}`)
  if (!fs.existsSync(appExe)) throw new Error('packaged Electron app missing; run desktop/scripts/package.cjs first')
  electronApp = await electron.launch({
    executablePath: appExe,
    args: ['--no-sandbox'],
    env: {
      ...process.env,
      ICODE_PROFILE_DIR: profileDir,
      ICODE_RUNTIME_DIR: runtimeRoot,
      ICODE_WINDOW_SIZE: '2564x1444',
      ICODE_MOBILE_LISTEN: '127.0.0.1:0',
      ICODE_TEST_NODE: nodeBin,
      FAKE_PI_LOG: piLog,
      PATH: `${fixtures}${path.delimiter}${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || ''}`,
    },
  })
  electronApp.on('console', (message) => {
    fs.appendFileSync(path.join(rawDir, 'electron-console.log'), `${message.text()}\n`)
  })
  page = await electronApp.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForLoadState('domcontentloaded')
  await waitFor(() => fs.existsSync(path.join(profileDir, 'runtime-endpoint.json')), 120000, 'runtime endpoint', 250)
  client = makeApiClient(profileDir)
  log(`endpoint ${client.apiUrl} host=${client.hostId}`)
  await startFrameRecorder()

  await step('electron startup and packaged runtime staging', async () => {
    const info = await page.evaluate(() => window.icodeShell?.runtime?.info?.())
    const status = await page.evaluate(() => window.icodeShell?.runtime?.status?.())
    if (!info?.embedded) throw new Error('renderer did not detect embedded runtime')
    if (status?.current?.supervisorVersion !== currentVersion) throw new Error(`unexpected current version ${JSON.stringify(status?.current)}`)
    await waitHostOnline()
    const endpoint = readEndpoint(profileDir)
    if (!fs.existsSync(path.join(profileDir, 'runtime-endpoint.json'))) throw new Error('missing endpoint')
    if (!fs.existsSync(path.join(runtimeRoot, 'versions', currentVersion, 'icode-sessiond'))) throw new Error('runtime payload not staged')
    return { apiUrl: endpoint.apiUrl, hostId: endpoint.hostId, runtimeRoot }
  })

  await reloadWorkbench()
  await screenshot('01-workbench-fresh')

  // Prepare worktree and shell terminal.
  let worktreeId
  let terminalSessionId
  await step('create repository, worktree, shell terminal and run command', async () => {
    setupRepoAndWorktree(client, workRoot)
    const wt = await addRepoWorktree(client, repoDir)
    worktreeId = wt.worktreeId
    const session = await createSession(client, worktreeId, 'terminal', 'shell', {})
    terminalSessionId = session.id
    await waitFor(() => Object.keys(readSlots(profileDir)).length > 0, 15000, 'daemon slot for terminal')
    const term = await openTerminal(client, terminalSessionId)
    term.sendInput('export ICODE_CONT=42; echo TERMINAL_FRESH_OK\n')
    await term.readUntil('TERMINAL_FRESH_OK', 10000)
    term.close()
    return { worktreeId, sessionId: terminalSessionId, slots: readSlots(profileDir), processes: readProcessRecords(runtimeRoot) }
  })

  await reloadWorkbench()
  await screenshot('02-workbench-terminal-session')
  await step('renderer terminal pane attaches and auto-reconnects across API restart', async () => {
    // Open the worktree/session area in the renderer so the TerminalPane owns
    // a real websocket to icode-api -> host -> daemon.
    const branchRow = page.getByText('feature/continuity', { exact: false }).first()
    if (await branchRow.count()) {
      await branchRow.click().catch(() => undefined)
      await page.waitForTimeout(1200)
    }
    const row = page.getByText('terminal-shell', { exact: false }).first()
    if (await row.count()) {
      await row.click().catch(() => undefined)
      await page.waitForTimeout(2000)
    }
    await screenshot('03-terminal-pane')
    const before = readProcessRecords(runtimeRoot)
    const slotsBefore = readSlots(profileDir)
    runtimeCLI(runtimeRoot, profileDir, ['restart-api'])
    const after = readProcessRecords(runtimeRoot)
    if (after.api === before.api) throw new Error('API PID did not change')
    if (after.host !== before.host) throw new Error('host restarted during API restart')
    if (readSlots(profileDir)[currentVersion] !== slotsBefore[currentVersion]) throw new Error('daemon slot changed during API restart')
    await waitHostOnline()
    await waitFor(async () => {
      const term = await openTerminal(client, terminalSessionId)
      try {
        term.sendInput('echo API_RESTART_VAR=$ICODE_CONT\n')
        await term.readUntil('API_RESTART_VAR=42', 12000)
        return true
      } finally {
        term.close()
      }
    }, 25000, 'terminal after API restart', 500)
    await page.waitForTimeout(2500)
    await screenshot('04-terminal-after-api-restart')
    const bodyText = await page.locator('body').innerText()
    if (bodyText.includes('The host is offline.')) throw new Error('renderer terminal remained in host-offline error state')
    return { apiBefore: before.api, apiAfter: after.api, host: after.host, slot: slotsBefore[currentVersion] }
  })

  await step('host handover keeps shell and variable state', async () => {
    const before = readProcessRecords(runtimeRoot)
    const slotsBefore = readSlots(profileDir)
    runtimeCLI(runtimeRoot, profileDir, ['handover-host'])
    const after = readProcessRecords(runtimeRoot)
    if (after.host === before.host) throw new Error('host PID did not change on handover')
    if (after.api !== before.api) throw new Error('API restarted during host handover')
    if (readSlots(profileDir)[currentVersion] !== slotsBefore[currentVersion]) throw new Error('daemon slot changed during host handover')
    await waitHostOnline()
    const term = await openTerminal(client, terminalSessionId)
    term.sendInput('echo HANDOVER_VAR=$ICODE_CONT\n')
    await term.readUntil('HANDOVER_VAR=42', 15000)
    term.close()
    await page.waitForTimeout(2000)
    await screenshot('05-terminal-after-host-handover')
    return { hostBefore: before.host, hostAfter: after.host, slot: slotsBefore[currentVersion] }
  })

  let newTerminalSessionId
  await step(`stage and apply ${nextVersion} runtime; old slot survives and new slot serves new sessions`, async () => {
    const payloadNext = path.join(workRoot, `payload-${nextVersion}`)
    makePayload(payloadSource, payloadNext, nextVersion)
    runtimeCLI(runtimeRoot, profileDir, ['stage', '--payload-dir', payloadNext])
    const before = readProcessRecords(runtimeRoot)
    const slotsBefore = readSlots(profileDir)
    runtimeCLI(runtimeRoot, profileDir, ['apply', '--target', nextVersion])
    const after = readProcessRecords(runtimeRoot)
    if (after.api === before.api || after.host === before.host) throw new Error('apply did not restart API/host')
    if (readSlots(profileDir)[currentVersion] !== slotsBefore[currentVersion]) throw new Error('old daemon slot stopped by apply')
    await waitHostOnline()
    const term = await openTerminal(client, terminalSessionId)
    term.sendInput('echo APPLY_VAR=$ICODE_CONT\n')
    await term.readUntil('APPLY_VAR=42', 15000)
    term.close()
    const second = await createSession(client, worktreeId, 'terminal', 'shell', { title: 'terminal-second' })
    newTerminalSessionId = second.id
    await waitFor(() => readSlots(profileDir)[nextVersion] > 0, 20000, `${nextVersion} daemon slot`)
    const term2 = await openTerminal(client, newTerminalSessionId)
    term2.sendInput('echo NEW_SLOT_OK\n')
    await term2.readUntil('NEW_SLOT_OK', 10000)
    term2.close()
    await reloadWorkbench()
    await screenshot('06-workbench-after-apply')
    return { slots: readSlots(profileDir), api: after.api, host: after.host }
  })

  await step('restricted security update blocks new sessions but keeps running sessions', async () => {
    const deadline = new Date(Date.now() - 1000).toISOString()
    runtimeCLI(runtimeRoot, profileDir, ['update-policy', '--target', nextVersion, '--mandatory', '--deadline', deadline, '--reason', 'security update required'])
    await reloadWorkbench()
    await waitFor(async () => (await page.locator('body').innerText()).includes('This update is required'), 10000, 'restricted update banner')
    await screenshot('07-restricted-update-banner')
    let blocked = null
    try {
      await createSession(client, worktreeId, 'terminal', 'shell', { title: 'blocked-session' })
    } catch (error) {
      blocked = error
    }
    if (!blocked || (blocked.status !== 409 && blocked.code !== 'update_required')) {
      throw new Error(`new session not blocked in restricted mode: ${blocked?.message}`)
    }
    const term = await openTerminal(client, terminalSessionId)
    term.sendInput('echo RESTRICTED_STILL_LIVE=$ICODE_CONT\n')
    await term.readUntil('RESTRICTED_STILL_LIVE=42', 10000)
    term.close()
    runtimeCLI(runtimeRoot, profileDir, ['update-policy', '--clear'])
    await reloadWorkbench()
    await waitFor(async () => !(await page.locator('body').innerText()).includes('This update is required'), 10000, 'restricted banner cleared')
    return { blockedStatus: blocked.status, blockedCode: blocked.code || blocked.body?.error?.code }
  })

  // Real Node bridge + real host/daemon chat flows using the deterministic Pi fixture.
  let botId
  let botChatId
  await step('Bot Chat with real bridge: pending question, queued message, host handover, API restart', async () => {
    const bot = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/bots`, {
      name: 'Nova', role: 'Coordinator', harness: 'pi', permissionMode: 'full-access', workspacePath: botWorkspace,
    })
    botId = bot.bot.id
    const fresh = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/bots/${botId}/chats/fresh`, {})
    botChatId = fresh.session.id
    await waitFor(async () => {
      const snap = await apiRequest(client, 'GET', `/v1/hosts/${client.hostId}/sessions/${botChatId}`)
      return snap.session.state === 'live'
    }, 20000, 'bot chat live')
    await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/sessions/${botChatId}/prompt`, { text: 'question please' })
    let history = await waitChat(client, botChatId, 'bot question pending', 20000, (h) => h.requests?.some((r) => r.kind === 'question' && r.state === 'pending'))
    const question = history.requests.find((r) => r.kind === 'question' && r.state === 'pending')
    if (!question) throw new Error('no pending question request')
    const openTurn = (turn) => turn && !['completed', 'failed', 'cancelled'].includes(turn.state)
    if (!history.turns?.some(openTurn)) throw new Error(`turn not waiting: ${JSON.stringify(history.turns)}`)
    const queued = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/sessions/${botChatId}/queue`, { text: 'queued after handover' })
    if (!queued.queueId) throw new Error('queue did not return queueId')
    const before = readProcessRecords(runtimeRoot)
    runtimeCLI(runtimeRoot, profileDir, ['handover-host'])
    const after = readProcessRecords(runtimeRoot)
    if (after.host === before.host) throw new Error('host did not hand over during pending question')
    await waitHostOnline()
    await waitChat(client, botChatId, 'pending question preserved', 15000, (h) =>
      requestState(h, question.requestId) === 'pending' && openTurn(h.turns?.[0]))
    const queueList = await apiRequest(client, 'GET', `/v1/hosts/${client.hostId}/sessions/${botChatId}/queue`)
    if (!queueList.queue?.some((item) => item.queueId === queued.queueId)) throw new Error(`queued message lost during handover: ${JSON.stringify(queueList)}`)
    await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/sessions/${botChatId}/questions`, {
      requestId: question.requestId, answers: ['A'],
    })
    history = await waitChat(client, botChatId, 'answered + queued turn', 25000, (h) =>
      historyText(h, 'ANSWERED:A') && historyText(h, 'OK:queued after handover') && (h.turns?.length ?? 0) >= 2)
    if (requestState(history, question.requestId) !== 'answered') throw new Error(`question state ${requestState(history, question.requestId)}`)
    verifyHistoryOrder(history)

    // In-flight slow turn across an API restart.
    await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/sessions/${botChatId}/prompt`, { text: 'slow work' })
    await waitFor(async () => {
      const h = await chatHistory(client, botChatId)
      return h.turns?.some((t) => t.prompt === 'slow work' && (t.state === 'streaming' || t.state === 'active'))
    }, 10000, 'slow turn started')
    runtimeCLI(runtimeRoot, profileDir, ['restart-api'])
    await waitHostOnline()
    history = await waitChat(client, botChatId, 'slow turn completed after API restart', 25000, (h) => historyText(h, 'SLOW:slow work'))
    verifyHistoryOrder(history)

    // Permission prompt after API restart exercises the real bridge's
    // permission path (Pi exposes no selectable modes, so full-access answers
    // immediately; the pending-approval handover path is covered by the Go
    // host/daemon integration test).
    await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/sessions/${botChatId}/prompt`, { text: 'permission please' })
    history = await waitChat(client, botChatId, 'permission auto-approved', 20000, (h) => historyText(h, 'APPROVED'))
    verifyHistoryOrder(history)
    const piLines = fs.readFileSync(piLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    if (!piLines.some((entry) => entry.type === 'dialog_response')) throw new Error('fixture never received a dialog response through the real bridge')
    if (!piLines.some((entry) => entry.type === 'slow_turn_finished')) throw new Error('slow turn never finished across API restart')
    await reloadWorkbench()
    const nova = page.getByText('Nova', { exact: true }).first()
    if (await nova.count()) {
      await nova.click().catch(() => undefined)
      await page.waitForTimeout(1500)
    }
    await screenshot('08-bot-chat-after-continuity')
    return {
      botId, botChatId, questionRequest: question.requestId,
      piEvents: piLines.length, turns: history.turns.length,
    }
  })

  await step('Group Chat seat coordination with real bridge survives handover', async () => {
    const second = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/bots`, {
      name: 'Patch', role: 'Maintainer', harness: 'pi', permissionMode: 'full-access', workspacePath: botWorkspace2,
    })
    const groupResp = await apiRequest(client, 'POST', `/v1/hosts/${client.hostId}/groups`, {
      name: 'Continuity Room',
      memberBotIds: [botId, second.bot.id],
    })
    const groupId = groupResp.group.id
    await waitFor(async () => {
      const group = await apiRequest(client, 'GET', `/v1/groups/${groupId}`)
      return group.group?.members?.every((member) => member.sessionId)
    }, 25000, 'group seat sessions')
    await apiRequest(client, 'POST', `/v1/groups/${groupId}/posts`, { text: '@Nova question please' })
    let group = null
    const pendingCard = await waitFor(async () => {
      const current = await apiRequest(client, 'GET', `/v1/groups/${groupId}`)
      group = current.group
      return current.group?.pendingRequests?.find((card) => card.request?.kind === 'question') || null
    }, 30000, 'group pending question', 300)
    if (!pendingCard?.request?.requestId) throw new Error(`group request missing: ${JSON.stringify(pendingCard)}`)
    const requestId = pendingCard.request.requestId
    const slotsBefore = readSlots(profileDir)
    runtimeCLI(runtimeRoot, profileDir, ['handover-host'])
    await waitHostOnline()
    await waitFor(async () => {
      const current = await apiRequest(client, 'GET', `/v1/groups/${groupId}`)
      return current.group?.pendingRequests?.some((card) => card.request?.requestId === requestId)
    }, 15000, 'group pending question after handover')
    await apiRequest(client, 'POST', `/v1/groups/${groupId}/requests/${encodeURIComponent(requestId)}/respond`, {
      answers: ['A'], kind: 'question',
    })
    group = await waitFor(async () => {
      const current = await apiRequest(client, 'GET', `/v1/groups/${groupId}`)
      const text = JSON.stringify(current.group?.posts ?? [])
      return text.includes('ANSWERED:A') && !current.group?.pendingRequests?.length ? current.group : null
    }, 30000, 'group question completion', 300)
    await waitFor(async () => {
      const slots = readSlots(profileDir)
      return Object.keys(slots).length >= 2 && slots[currentVersion] === slotsBefore[currentVersion]
    }, 10000, 'group daemon slot continuity')
    await reloadWorkbench()
    const room = page.getByText('Continuity Room', { exact: false }).first()
    if (await room.count()) {
      await room.click().catch(() => undefined)
      await page.waitForTimeout(1500)
    }
    await screenshot('09-group-chat-after-handover')
    return { groupId, requestId, members: group.members?.length, posts: group.posts?.length }
  })

  await step('apply failure rollback on Electron-launched runtime preserves sessions', async () => {
    const payloadBad = path.join(workRoot, `payload-${failingVersion}-bad`)
    makePayload(payloadSource, payloadBad, failingVersion, { failingComponent: 'icode-api' })
    runtimeCLI(runtimeRoot, profileDir, ['stage', '--payload-dir', payloadBad])
    const before = readProcessRecords(runtimeRoot)
    let failed = false
    try {
      runtimeCLI(runtimeRoot, profileDir, ['apply', '--target', failingVersion])
    } catch {
      failed = true
    }
    if (!failed) throw new Error('apply with failing candidate unexpectedly succeeded')
    await waitHostOnline()
    const status = runtimeCLI(runtimeRoot, profileDir, ['status'])
    if (status.current?.apiVersion !== nextVersion) throw new Error(`current not rolled back: ${JSON.stringify(status.current)}`)
    const term = await openTerminal(client, terminalSessionId)
    term.sendInput('echo ROLLBACK_ELECTRON=$ICODE_CONT\n')
    await term.readUntil('ROLLBACK_ELECTRON=42', 15000)
    term.close()
    return { apiBefore: before.api, current: status.current }
  })

  await stopFrameRecorder()
  await copyLogs()
  report.completedAt = new Date().toISOString()
  report.status = 'passed'
  fs.writeFileSync(path.join(rawDir, 'electron-run.json'), JSON.stringify(report, null, 2) + '\n')
  log('all Electron continuity steps passed')
}

async function shutdown() {
  await stopFrameRecorder()
  try {
    await copyLogs()
  } catch (error) {
    log(`copyLogs: ${error.message}`)
  }
  if (electronApp) {
    try {
      await Promise.race([
        electronApp.evaluate(({ app }) => { setTimeout(() => app.exit(0), 10); return true }),
        sleep(1500),
      ])
    } catch { /* ignore */ }
    try { electronApp.process().kill('SIGKILL') } catch { /* ignore */ }
    await Promise.race([electronApp.close().catch(() => {}), sleep(1500)])
  }
  await cleanupRuntime()
  if (process.env.ICODE_KEEP_WORKDIR !== '1') {
    try { fs.rmSync(workRoot, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  // Encode recorded JPEG frames through Playwright's bundled ffmpeg (image2pipe
  // -> VP9 WebM) when available.
  try {
    const frameFiles = fs.readdirSync(framesDir).filter((name) => name.endsWith('.jpg')).sort()
    if (frameFiles.length > 1) {
      const ffmpegCandidates = [
        path.join(os.homedir(), '.cache', 'ms-playwright', 'ffmpeg-1013', 'ffmpeg-linux'),
        path.join(os.homedir(), '.cache', 'ms-playwright', 'ffmpeg-1011', 'ffmpeg-linux'),
      ]
      const ffmpeg = ffmpegCandidates.find((candidate) => fs.existsSync(candidate))
      if (ffmpeg) {
        const out = path.join(videoDir, 'electron-continuity.webm')
        const input = Buffer.concat(frameFiles.map((name) => fs.readFileSync(path.join(framesDir, name))))
        const result = spawnSync(ffmpeg, [
          '-y', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', '1', '-i', 'pipe:0',
          '-vf', 'scale=1280:-2', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '38', '-pix_fmt', 'yuv420p',
          '-f', 'webm', out,
        ], { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        if (result.status === 0 && fs.existsSync(out)) {
          log(`video encoded ${out} frames=${frameFiles.length} bytes=${fs.statSync(out).size}`)
          fs.rmSync(framesDir, { recursive: true, force: true })
          report.video = path.relative(repoRoot, out)
        } else {
          log(`ffmpeg failed: ${(result.stderr || '').slice(-600)}`)
        }
      } else {
        log('ffmpeg unavailable; keeping raw frames')
      }
    }
  } catch (error) {
    log(`video encode error: ${error.message}`)
  }

  if (report.status !== 'passed') {
    report.completedAt = new Date().toISOString()
    report.status = 'failed'
    fs.writeFileSync(path.join(rawDir, 'electron-run.json'), JSON.stringify(report, null, 2) + '\n')
  }
}

main().then(async () => {
  await shutdown()
  process.exit(0)
}).catch(async (error) => {
  report.errors.push({ fatal: error?.stack || String(error) })
  log(`FATAL ${error?.stack || error}`)
  try { await screenshot('99-failure') } catch { /* ignore */ }
  await shutdown()
  process.exit(1)
})
