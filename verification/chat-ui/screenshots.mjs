#!/usr/bin/env node
/**
 * Reproducible 2560x1440 light/dark key screenshots from the real Electron app.
 *
 * Uses the same real embedded runtime (Go API/host + bridge + Session store)
 * and real Claude/Codex CLI adapters as record.mjs. The Electron window is
 * resized through CDP device-metrics emulation to 2560x1440, so the app's
 * >=2000px layout breakpoint and real UI render at 2K. Screenshots are taken
 * with Playwright's real page.screenshot (decoded PNG dimensions asserted).
 *
 * Reproduce: node verification/chat-ui/screenshots.mjs
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHarness, sleep, waitUntil } from './harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOT_DIR = join(HERE, 'screenshots')
rmSync(SHOT_DIR, { recursive: true, force: true })
mkdirSync(SHOT_DIR, { recursive: true })

const WIDTH = 2560
const HEIGHT = 1440
const manifest = []

async function expectVisible(locator, label, timeout = 20_000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label}: ${String(error.message ?? error)}`)
  }
}

async function sendMessage(page, text, { composer = null } = {}) {
  const box = composer ?? page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
  await expectVisible(box, 'composer', 15_000)
  await box.click()
  await box.fill(text)
  await box.press('Enter')
  await sleep(140)
  const value = await box.inputValue()
  if (value.trim() !== '') {
    await box.press('Enter')
  }
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('Screenshot is not a PNG')
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

async function main() {
  const harness = await createHarness({ recordVideo: false, hideUntilReady: true, verbose: true })
  const { page, api, hostId, app } = harness
  try {
    // ---------------------------------------------------------------------
    // Off-camera real-runtime seed.
    // ---------------------------------------------------------------------
    const { worktreeId } = await harness.seedRepository()
    const providerId = await harness.createProvider({ harness: 'claude', name: 'Screenshot Provider' })
    const worktreeSession = await harness.createWorktreeSession({
      worktreeId,
      harness: 'claude',
      providerId,
      title: 'Polish the chat surface',
      permissionMode: 'accept-edits',
    })
    await harness.waitSessionLive(worktreeSession.id)
    await harness.seedPrompt(worktreeSession.id, 'Update the chat surface files [[scenario:done-turn]]')
    await harness.seedPrompt(worktreeSession.id, 'Delegate an audit of the dock [[scenario:subagent]]')
    await harness.waitTurnsIdle(worktreeSession.id, { quietMs: 700 })
    await api('PATCH', `/v1/hosts/${hostId}/sessions/${worktreeSession.id}`, { permissionMode: 'ask' })
    await sleep(250)

    const codexProviderId = await harness.createProvider({ harness: 'codex', name: 'Screenshot Codex Provider' })
    const codexSession = await harness.createWorktreeSession({
      worktreeId,
      harness: 'codex',
      providerId: codexProviderId,
      title: 'Context ring (Codex)',
      permissionMode: 'ask',
    })
    await harness.waitSessionLive(codexSession.id)

    const botResult = await api('POST', `/v1/hosts/${hostId}/bots`, {
      name: 'Nova',
      role: 'Chief of Staff',
      avatarShape: 'orb',
      avatarColor: 'ink',
      harness: 'claude',
      providerId,
      permissionMode: 'full-access',
      workspacePath: harness.botWorkspace,
      instructions: 'Keep answers short and operational.',
    })
    const botId = botResult.bot.id
    const homeResult = await api('POST', `/v1/hosts/${hostId}/bots/${botId}/chats/home`)
    const homeSessionId = homeResult.session.id
    await harness.waitSessionLive(homeSessionId)
    await harness.seedPrompt(homeSessionId, 'Welcome the operator home [[scenario:bot-home]]')
    await harness.waitTurnsIdle(homeSessionId, { quietMs: 400 })

    await harness.showWindow()
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await sleep(1600)

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH,
      height: HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await sleep(500)
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    if (viewport.width !== WIDTH || viewport.height !== HEIGHT) {
      throw new Error(`Expected ${WIDTH}x${HEIGHT} viewport, got ${viewport.width}x${viewport.height}`)
    }
    console.log(`[screenshots] viewport ${viewport.width}x${viewport.height}`)

    async function shot(name, ids, description) {
      await sleep(450)
      const file = join(SHOT_DIR, name)
      const buffer = await page.screenshot({ path: file })
      const size = pngSize(buffer)
      if (size.width !== WIDTH || size.height !== HEIGHT) {
        throw new Error(`${name} is ${size.width}x${size.height}, expected ${WIDTH}x${HEIGHT}`)
      }
      manifest.push({
        file: name,
        width: size.width,
        height: size.height,
        ids,
        description,
      })
      console.log(`[screenshots] ${name} ${size.width}x${size.height} ${ids.join(' ')}`)
    }

    async function setTheme(label) {
      const settingsButton = page.getByRole('button', { name: 'Settings' }).last()
      await settingsButton.click()
      await expectVisible(page.getByRole('heading', { name: 'Settings' }), 'settings page')
      await page.getByRole('button', { name: label, exact: true }).click()
      await sleep(450)
      await settingsButton.click()
      await sleep(650)
    }

    // ---------------------------------------------------------------------
    // A. Worktree Done (light), expanded diff + subagent, and dark pair.
    // ---------------------------------------------------------------------
    const treeSession = page.getByRole('treeitem').filter({ hasText: 'Polish the chat surface' })
    await expectVisible(treeSession, 'worktree session tree row')
    await treeSession.click()
    const pane = page.locator('.chat-pane:visible')
    await expectVisible(pane.locator('[data-chat-session-header]'), 'shared session header')
    await sleep(700)
    await shot('01-worktree-done-light.png', ['C01', 'C02', 'C03', 'C12', 'C16'],
      '2560x1440 light Worktree Chat Done: shared header Idle, Worktree tabs, Inspector, transcript.')

    const rollup = pane.locator('.chat-turn-diff').first()
    await expectVisible(rollup, 'turn diff rollup')
    await rollup.locator('.chat-turn-diff-row').first().click()
    await expectVisible(rollup.locator('.chat-diff-line.add').first(), 'expanded diff')
    const subagentRow = pane.locator('.chat-subagent-row').first()
    await subagentRow.locator('.chat-subagent-toggle').click()
    await expectVisible(subagentRow.locator('[data-chat-subagent-detail]'), 'subagent detail')
    await rollup.locator('.chat-turn-diff-more').click()
    await sleep(350)
    await shot('02-worktree-diff-expanded-light.png', ['C06', 'C07', 'C08', 'I02', 'I03', 'I04'],
      '2560x1440 light Worktree Chat: 6-file turn diff rollup with expanded diff and inline subagent detail.')

    await setTheme('Dark')
    await shot('03-worktree-diff-expanded-dark.png', ['C06', 'C07', 'C08', 'C18', 'I17'],
      '2560x1440 dark Worktree Chat: same done turn, diff rollup/expanded diff and subagent detail.')
    await setTheme('Light')
    await subagentRow.locator('.chat-subagent-toggle').click()
    await rollup.locator('.chat-turn-diff-more').click()
    await rollup.locator('.chat-turn-diff-row').first().click()
    await sleep(250)

    // ---------------------------------------------------------------------
    // B. Waiting (request dock) and active Working diff card.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Edit src/active.ts and keep the diff visible [[scenario:slow-after-edit]]')
    const requestCard = pane.locator('.chat-request-dock .chat-card')
    await expectVisible(requestCard, 'permission request card')
    await sleep(650)
    await shot('04-worktree-waiting-light.png', ['C11', 'C12', 'I16'],
      '2560x1440 light Worktree Chat Waiting for approval: Session header Waiting + request card Allow once/Allow for session/Deny.')
    await requestCard.getByRole('button', { name: 'Allow once' }).click()
    const fileCard = pane.locator('.chat-file').last()
    await expectVisible(fileCard, 'active edit diff card')
    await fileCard.locator('.chat-file-head').click()
    await expectVisible(fileCard.locator('.chat-diff-line.add').first(), 'active diff lines')
    await expectVisible(pane.locator('.chat-request-dock .chat-receipt'), 'allow once receipt')
    await sleep(350)
    await shot('05-worktree-working-diff-light.png', ['C03', 'C06', 'C11', 'I02', 'I07'],
      '2560x1440 light Worktree Chat Working: active turn status row + Stop, receipt in dock, expanded edit diff card.')
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })

    // ---------------------------------------------------------------------
    // C. Queue busy + paused after Stop.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Stop before output [[scenario:stop-turn]]')
    await expectVisible(pane.locator('.chat-turn-status .chat-live-line'), 'stop-turn status')
    await sendMessage(page, 'Send after stop [[scenario:paused-send]]')
    const queue = pane.locator('.chat-queue')
    await expectVisible(queue, 'busy queue')
    await sleep(200)
    await shot('06-worktree-queue-busy-light.png', ['C10', 'I13'],
      '2560x1440 light Worktree Chat busy composer: Queue card with Steer enabled, Send now disabled + explanation.')
    const stopButton = pane.locator('.chat-turn-status button[aria-label="Stop"]')
    await stopButton.click()
    await waitUntil(async () => (await pane.locator('.chat-turn-status').count()) === 0, { label: 'turn stopped', timeoutMs: 8000 })
    const pausedQueue = pane.locator('.chat-queue')
    await expectVisible(pausedQueue, 'paused queue')
    await waitUntil(async () => {
      const text = await pane.locator('[data-chat-session-activity]').textContent().catch(() => '')
      return (text ?? '') === 'Idle'
    }, { label: 'idle pill after stop', timeoutMs: 5000 })
    await sleep(300)
    await shot('07-worktree-queue-paused-light.png', ['C10', 'I11'],
      '2560x1440 light Worktree Chat paused queue after Stop: retained queue with Send now enabled and Session pill Idle.')
    await pausedQueue.getByRole('button', { name: 'Send now' }).click()
    await waitUntil(async () => (await pane.locator('.chat-queue').count()) === 0, { label: 'paused queue sent', timeoutMs: 8000 })
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })

    // ---------------------------------------------------------------------
    // D. Background tasks + compaction.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Start background watchers [[scenario:background]]')
    const dock = pane.locator('.chat-task-dock')
    await expectVisible(dock, 'background task dock')
    await waitUntil(async () => (await pane.locator('.chat-task-row').count()) >= 2, { label: 'two task rows', timeoutMs: 15_000 })
    await dock.locator('.chat-task-dock-toggle').click()
    await sleep(700)
    await shot('08-worktree-background-light.png', ['C09', 'C12'],
      '2560x1440 light Worktree Chat monitoring: two running background task rows and expanded dock with Stop/Stop all.')
    await dock.locator('.chat-task-dock-stop-all').click()
    await waitUntil(async () => (await dock.textContent())?.includes('2 done') ?? false, { label: 'stop all done', timeoutMs: 10_000 })
    await dock.locator('.chat-task-dock-toggle').click().catch(() => {})
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })

    await sendMessage(page, '/compact')
    await waitUntil(async () => {
      const text = await pane.locator('.chat-live-line').first().textContent().catch(() => '')
      return (text ?? '').includes('Compacting')
    }, { label: 'live compacting', timeoutMs: 12_000 })
    await shot('09-worktree-compacting-light.png', ['C13', 'I18'],
      '2560x1440 light Worktree Chat live Compacting status from real Claude CLI /compact.')
    const compaction = pane.locator('.chat-compaction-row')
    await expectVisible(compaction, 'compaction row', 20_000)
    await sleep(500)
    await shot('10-worktree-compacted-light.png', ['C13', 'I18'],
      '2560x1440 light Worktree Chat compacted divider row with real pre->post token counts.')
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 500 })

    // ---------------------------------------------------------------------
    // E. Codex context usage ring.
    // ---------------------------------------------------------------------
    const codexRow = page.getByRole('treeitem').filter({ hasText: 'Context ring (Codex)' })
    await codexRow.click()
    const codexPane = page.locator('.chat-pane:visible')
    await expectVisible(codexPane.locator('[data-chat-session-header]'), 'codex chat pane')
    await sendMessage(page, 'Show context usage ring', { composer: codexPane.getByRole('textbox', { name: 'Message' }) })
    const ring = codexPane.locator('.chat-context-usage')
    await expectVisible(ring, 'context usage ring', 15_000)
    await sleep(450)
    await shot('11-codex-context-ring-light.png', ['C14'],
      '2560x1440 light Codex Session: real usage 16k/200k tokens renders composer Context usage ring 8%.')

    // ---------------------------------------------------------------------
    // F. Bot container with independent Worker strip + Activity sidebar (light).
    // ---------------------------------------------------------------------
    const botRow = page.getByRole('button', { name: /^Nova,/ }).first()
    await botRow.click()
    const botWorkspace = page.locator('section[aria-label="Bot workspace"]')
    await expectVisible(botWorkspace, 'bot workspace')
    await expectVisible(page.locator('.chat-pane:visible [data-chat-session-header]'), 'bot home chat')
    await page.getByRole('button', { name: 'Activity' }).click()
    const botComposer = page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
    await sendMessage(page, 'Dispatch a worker to fix login [[scenario:bot-worker]]', { composer: botComposer })
    const workerRow = page.locator('.chat-dock:visible').filter({ hasText: 'Fix login' })
    await expectVisible(workerRow, 'bot worker strip', 30_000)
    await waitUntil(async () => {
      const text = await workerRow.first().textContent().catch(() => '')
      return (text ?? '').includes('Working')
    }, { label: 'worker strip Working', timeoutMs: 25_000 })
    await waitUntil(async () => {
      const result = await api('GET', `/v1/hosts/${hostId}/bots/${botId}/workers`)
      return (result.workers ?? []).some((worker) => worker.title === 'Fix login' && worker.sessionId)
    }, { label: 'worker session created', timeoutMs: 20_000 })
    await sleep(550)
    await shot('12-bot-container-light.png', ['C02', 'C15', 'I14', 'I15'],
      '2560x1440 light Bot Chat: Bot container header + shared Session header + Worker strip Working + Activity sidebar showing worker 1 active.')

    // ---------------------------------------------------------------------
    // G. Dark Bot with running worker, then dark Worktree waiting + Codex ring.
    // ---------------------------------------------------------------------
    await setTheme('Dark')
    if (await page.locator('section[aria-label="Bot workspace"]').count() === 0) {
      await page.getByRole('button', { name: /^Nova,/ }).first().click()
      await expectVisible(page.locator('section[aria-label="Bot workspace"]'), 'bot workspace dark')
    }
    const darkActivity = page.locator('section[aria-label="Bot workspace"]').getByRole('button', { name: 'Activity' })
    if ((await darkActivity.getAttribute('aria-pressed')) !== 'true') {
      await darkActivity.click().catch(() => {})
    }
    await sleep(500)
    await shot('13-bot-container-dark.png', ['C02', 'C15', 'C18', 'I14', 'I15', 'I17'],
      '2560x1440 dark Bot Chat: same Bot container/Worker strip/Activity separation under dark theme.')

    const strip = page.locator('.chat-dock:visible').filter({ hasText: 'Fix login' })
    if (await strip.count() > 0 && (await strip.first().textContent() ?? '').includes('Working')) {
      const activeCard = strip.locator('.group').filter({ hasText: 'Fix login' })
      await activeCard.hover()
      await activeCard.getByRole('button', { name: 'Stop', exact: true }).click()
    }
    await waitUntil(async () => (await strip.count()) === 0, { label: 'worker stopped', timeoutMs: 12_000 })

    const darkTreeSession = page.getByRole('treeitem').filter({ hasText: 'Polish the chat surface' })
    await darkTreeSession.click()
    const darkPane = page.locator('.chat-pane:visible')
    await expectVisible(darkPane.locator('[data-chat-session-header]'), 'worktree pane dark')
    await sendMessage(page, 'Try a denied command [[scenario:permission-deny]]', { composer: darkPane.getByRole('textbox', { name: 'Message' }) })
    const darkCard = darkPane.locator('.chat-request-dock .chat-card')
    await expectVisible(darkCard, 'dark permission card')
    await sleep(650)
    await shot('14-worktree-waiting-dark.png', ['C11', 'C18', 'I16', 'I17'],
      '2560x1440 dark Worktree Chat Waiting for approval with request card and Session Waiting pill.')
    await darkCard.getByRole('button', { name: 'Deny' }).click()
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })

    const darkCodexRow = page.getByRole('treeitem').filter({ hasText: 'Context ring (Codex)' })
    await darkCodexRow.click()
    const darkCodexPane = page.locator('.chat-pane:visible')
    await expectVisible(darkCodexPane.locator('[data-chat-session-header]'), 'codex pane dark')
    await sendMessage(page, 'Show context usage ring', { composer: darkCodexPane.getByRole('textbox', { name: 'Message' }) })
    await expectVisible(darkCodexPane.locator('.chat-context-usage'), 'dark context usage ring', 15_000)
    await sleep(450)
    await shot('15-codex-context-ring-dark.png', ['C14', 'C18', 'I17'],
      '2560x1440 dark Codex Session: context usage ring 8% with real usage data.')

    writeFileSync(join(SHOT_DIR, 'manifest.json'), `${JSON.stringify({
      generatedAt: new Date().toISOString(),
      viewport: { width: WIDTH, height: HEIGHT },
      mode: 'real Electron app; CDP Emulation.setDeviceMetricsOverride 2560x1440',
      screenshots: manifest,
    }, null, 2)}\n`)
    console.log(`[screenshots] wrote ${manifest.length} screenshots + manifest.json`)
  } catch (error) {
    try {
      await page.screenshot({ path: join(SHOT_DIR, 'failure.png') }).catch(() => {})
    } catch {
      // ignore
    }
    throw error
  } finally {
    await harness.close().catch(() => {})
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  process.exit(1)
})
