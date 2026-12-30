#!/usr/bin/env node
/**
 * Reproducible 2560x1440 light/dark key screenshots from the real Electron app
 * with the real embedded Go API/host/bridge and real Claude/Codex CLI adapters.
 *
 * Reproduce: node verification/group-chat/screenshots.mjs
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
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

async function expectVisible(locator, label, timeout = 30_000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label}: ${String(error.message ?? error)}`)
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
  const { page, api, hostId, root } = harness
  try {
    await harness.seedRepository()
    const claudeProviderId = await harness.createProvider({ harness: 'claude', name: 'Group Screenshot Claude' })
    const codexProviderId = await harness.createProvider({ harness: 'codex', name: 'Group Screenshot Codex' })

    async function createBot(spec) {
      const dir = join(root, 'bots', spec.name.toLowerCase())
      mkdirSync(dir, { recursive: true })
      return (await api('POST', `/v1/hosts/${hostId}/bots`, {
        name: spec.name, role: spec.role, avatarShape: spec.shape, avatarColor: spec.color,
        harness: spec.harness, providerId: spec.providerId, permissionMode: spec.permissionMode,
        workspacePath: dir,
        ...(spec.harness === 'claude' ? { instructions: 'Keep answers short and operational.' } : {}),
      })).bot
    }

    const nova = await createBot({ name: 'Nova', role: 'Chief of Staff', shape: 'orb', color: 'ink', harness: 'claude', providerId: claudeProviderId, permissionMode: 'full-access' })
    const forge = await createBot({ name: 'Forge', role: 'Builder', shape: 'squircle', color: 'amber', harness: 'claude', providerId: claudeProviderId, permissionMode: 'ask' })
    const patch = await createBot({ name: 'Patch', role: 'Maintainer', shape: 'hex', color: 'cobalt', harness: 'claude', providerId: claudeProviderId, permissionMode: 'ask' })
    const scout = await createBot({ name: 'Scout', role: 'Researcher', shape: 'bloom', color: 'teal', harness: 'codex', providerId: codexProviderId, permissionMode: 'full-access' })

    const created = await api('POST', `/v1/hosts/${hostId}/groups`, {
      name: 'Release room',
      members: [nova, forge, patch, scout].map((bot) => ({ hostId, botId: bot.id })),
    })
    const groupId = created.group.id
    const roomWorkspace = created.group.workspacePath
    mkdirSync(join(roomWorkspace, 'src'), { recursive: true })
    writeFileSync(join(roomWorkspace, 'README.md'), '# Release room\n\nShared workspace for the release.\n')
    writeFileSync(join(roomWorkspace, 'src', 'active.ts'), 'export const active = 1\n')

    async function groupSnapshot() {
      return (await api('GET', `/v1/groups/${groupId}`)).group
    }
    async function waitGroupSettled({ minPosts = 1, timeoutMs = 45_000 } = {}) {
      return waitUntil(async () => {
        const group = await groupSnapshot()
        const turns = group.posts.flatMap((post) => post.turns)
        if (turns.some((turn) => ['delivering', 'running', 'waiting', 'queued', 'waiting_host'].includes(turn.status))) return null
        if ((group.pendingRequests ?? []).length > 0) return null
        if (group.posts.length < minPosts) return null
        return group
      }, { timeoutMs, intervalMs: 200, label: 'group settled' })
    }
    await waitUntil(async () => {
      const group = await groupSnapshot()
      const members = group.members ?? []
      if (members.length !== 4 || members.some((member) => !member.sessionId)) return null
      for (const member of members) {
        try {
          const snapshot = await api('GET', `/v1/hosts/${hostId}/sessions/${member.sessionId}`)
          if (snapshot.session?.state !== 'live') return null
        } catch { return null }
      }
      return true
    }, { timeoutMs: 45_000, intervalMs: 300, label: 'group seats live' })

    async function postApi(text) {
      const before = await groupSnapshot()
      await api('POST', `/v1/groups/${groupId}/posts`, { text })
      return waitGroupSettled({ minPosts: before.posts.length + 1 })
    }
    await postApi('@Nova draft the release plan')
    await postApi('@Scout measure context usage')
    await sleep(300)

    await harness.showWindow()
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await sleep(1500)

    await page.getByRole('button', { name: /^Release room, / }).click()
    const workspace = page.locator('section[aria-label="Group workspace"]')
    await expectVisible(workspace, 'group workspace')
    const composer = workspace.locator('textarea')
    await expectVisible(composer, 'group composer')
    await sleep(700)

    let expectedPosts = (await groupSnapshot()).posts.length
    async function sendMessage(text) {
      await composer.click()
      await composer.fill(text)
      await composer.press('Enter')
      await sleep(160)
      if ((await composer.inputValue()).trim() !== '') await composer.press('Enter')
      expectedPosts += 1
    }
    function settle() {
      return waitGroupSettled({ minPosts: expectedPosts })
    }

    const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
    const approvals = workspace.locator('[aria-label="Member approvals"]')
    const queueDock = workspace.locator('[data-group-queue-count]')

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false,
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
      manifest.push({ file: name, width: size.width, height: size.height, ids, description })
      console.log(`[screenshots] ${name} ${size.width}x${size.height} ${ids.join(' ')}`)
    }

    async function setTheme(label) {
      const settingsButton = page.getByRole('button', { name: 'Settings' }).last()
      await settingsButton.click()
      await expectVisible(page.getByRole('heading', { name: 'Settings' }), 'settings page')
      await page.getByRole('button', { name: label, exact: true }).click()
      await sleep(400)
      await settingsButton.click()
      await sleep(550)
    }

    // 01 Overview light: Items panel, header status/Reply chip, timeline.
    await shot('01-group-overview-light.png', ['C01', 'C02', 'C03', 'C18', 'I17', 'I18'],
      '2560x1440 light Group room: header status/Replies chip, single timeline, Items/Members/Files sidebar.')

    // 02 Turn details light: fold + diff rollup expanded + Show more.
    const novaDone = workspace.locator('.group-reply').filter({ hasText: 'verified the diff in' }).first()
    const fold = novaDone.locator('.chat-turn-fold')
    await fold.locator('> .chat-disclosure-summary').click()
    const rollup = novaDone.locator('.chat-turn-diff')
    await expectVisible(rollup, 'diff rollup')
    await rollup.locator('.chat-turn-diff-row').first().click()
    await rollup.locator('.chat-turn-diff-more').click().catch(() => undefined)
    await sleep(300)
    await shot('02-group-turn-details-light.png', ['C01', 'C06', 'C08', 'C17', 'I01', 'I02', 'I03'],
      '2560x1440 light Group turn details: Worked for fold, 6-file diff rollup with expanded diff, shared seat rows.')
    await fold.locator('> .chat-disclosure-summary').click().catch(() => undefined)

    await setTheme('Dark')
    await shot('03-group-turn-details-dark.png', ['C06', 'C08', 'C18', 'I17'],
      '2560x1440 dark Group turn details: shared rows and diff rollup on the flat design baseline.')
    await setTheme('Light')

    // 04 Members light.
    await workspace.getByRole('button', { name: 'Members panel' }).click()
    await expectVisible(sidebar.locator('[data-group-member="Nova"] .group-member-seat'), 'Nova seat')
    await shot('04-group-members-light.png', ['C04', 'C18', 'I18'],
      '2560x1440 light Members panel: unique seat ids, roles, presence and default reply coordinator.')

    // 05 Files light.
    await workspace.getByRole('button', { name: 'Files panel' }).click()
    await expectVisible(sidebar.getByText('group-release-room', { exact: true }), 'files root')
    await sidebar.getByRole('button', { name: 'src' }).click().catch(() => undefined)
    await shot('05-group-files-light.png', ['C17', 'C18', 'I18'],
      '2560x1440 light Files panel: shared group workspace tree with member writer hints.')

    // 06 Approvals light: two real waiting members.
    await workspace.getByRole('button', { name: 'Items panel' }).click().catch(() => undefined)
    await sendMessage('@Forge build the release')
    await expectVisible(approvals, 'Forge approval', 30_000)
    await sendMessage('@Patch try a denied command')
    await waitUntil(async () => (await approvals.locator('[data-request-member]').count()) >= 2, { label: 'two waiters', timeoutMs: 30_000 })
    await approvals.locator('[data-request-member]').filter({ hasText: 'Patch' }).click()
    await sleep(350)
    await shot('06-group-approvals-light.png', ['C07', 'C12', 'I07', 'I17'],
      '2560x1440 light Waiting: header Waiting + note, multi-member Approval switcher with shared request cards.')

    await approvals.locator('[data-request-member]').filter({ hasText: 'Forge' }).click()
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Allow once' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Forge approval' }), 'Forge receipt', 15_000)
    await sleep(300)
    await shot('07-group-approval-receipt-light.png', ['C12', 'I08'],
      '2560x1440 light Approval receipt: Allow once writes a durable dock receipt; remaining member card stays mounted.')
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Deny' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Patch approval' }), 'Patch Deny receipt', 15_000)
    await settle()
    await shot('18-group-approval-deny-light.png', ['C12', 'I10'],
      '2560x1440 light Deny receipt: Patch approval Deny is kept in the dock beside Forge Allow once; Patch turn replies without running the denied command.')
    await sendMessage('@Forge session command')
    await expectVisible(approvals.locator('.chat-card:visible'), 'Forge session approval', 30_000)
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Allow for session' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Allow for session' }), 'Allow for session receipt', 15_000)
    await settle()
    await shot('19-group-approval-session-light.png', ['C12', 'I09'],
      '2560x1440 light Allow for session receipt: three durable dock receipts (Allow once, Deny, Allow for session) with Forge turn continuing after the host allow-for-session decision.')

    await setTheme('Dark')
    await workspace.getByRole('button', { name: 'Items panel' }).click().catch(() => undefined)
    await shot('08-group-items-dark.png', ['C18', 'I18', 'C20'],
      '2560x1440 dark Items panel: Needs you / Workers / Background / Recent aggregation; no prototype tools or threads.')
    await setTheme('Light')

    // 09 Queue busy light, 10 paused queue dark.
    await sendMessage('@Nova long task for live status')
    await expectVisible(workspace.locator('.chat-turn-status .chat-live-line'), 'slow turn')
    await sendMessage('@Nova send after stop')
    await expectVisible(queueDock, 'busy queue')
    await waitUntil(async () => (await queueDock.locator('.chat-queue-item').count()) === 1, { label: 'queued item', timeoutMs: 10_000 })
    await shot('09-group-queue-busy-light.png', ['C07', 'C11', 'C13', 'I11', 'I12', 'I13'],
      '2560x1440 light busy Queue: per-seat target → Nova, Steer enabled, Send now disabled with explanation.')
    await workspace.locator('.chat-turn-status button[aria-label="Stop"]').click()
    await waitUntil(async () => (await workspace.locator('.chat-turn-status').count()) === 0, { label: 'stopped', timeoutMs: 10_000 })
    await expectVisible(queueDock.getByRole('button', { name: 'Resume' }), 'resume')
    await shot('10-group-queue-paused-light.png', ['C11', 'C13', 'I12', 'I16'],
      '2560x1440 light stopped turn: active turn cancelled, queued turn retained paused with Resume and enabled Send now.')
    await setTheme('Dark')
    await shot('11-group-queue-paused-dark.png', ['C11', 'C13', 'C18', 'I12'],
      '2560x1440 dark paused Queue: Paused after stop retained on the flat design baseline.')
    await setTheme('Light')
    await queueDock.getByRole('button', { name: 'Send now' }).click()
    await settle()

    // 12 Compact light.
    await composer.fill('@Nova /compact')
    await sleep(250)
    await composer.press('Enter')
    expectedPosts += 1
    const compactRule = workspace.locator('.chat-compaction-row')
    await expectVisible(compactRule, 'compaction row', 45_000)
    await settle()
    await shot('12-group-compact-light.png', ['C15', 'I21'],
      '2560x1440 light Compact: real Claude CLI compaction row inside the group turn; command audience /compact → Nova.')

    // 13 Worker strip light.
    await sendMessage('@Nova dispatch a worker')
    const strip = workspace.locator('[data-group-worker-strip]')
    await expectVisible(strip, 'worker strip', 45_000)
    await sleep(1200)
    await shot('13-group-worker-light.png', ['C19', 'I19'],
      '2560x1440 light Worker strip: independent Worker Session dispatch above shared background dock.')
    await strip.getByRole('button', { name: 'Stop', exact: true }).click()
    await waitUntil(async () => (await strip.getByRole('button', { name: 'Stop', exact: true }).count()) === 0, { label: 'worker stopped', timeoutMs: 15_000 })
    await settle()

    // 14 Frozen history after member removal (light + dark).
    await workspace.getByRole('button', { name: 'Members panel' }).click()
    const forgeRow = sidebar.locator('[data-group-member="Forge"]')
    await forgeRow.click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name: 'Remove Forge from room…' }).click()
    await page.getByRole('dialog', { name: 'Remove Forge from Release room?' }).getByRole('button', { name: 'Remove', exact: true }).click()
    const frozenNote = workspace.locator('.group-turn-note').filter({ hasText: 'Frozen snapshot' }).first()
    await expectVisible(frozenNote, 'frozen snapshot', 15_000)
    await frozenNote.scrollIntoViewIfNeeded().catch(() => undefined)
    await sleep(300)
    await shot('14-group-frozen-members-light.png', ['C04', 'C06', 'C18'],
      '2560x1440 light member removal: former seat keeps old turns as a visibly marked Frozen snapshot; new seat on re-add.')
    await setTheme('Dark')
    await workspace.locator('.group-turn-note').filter({ hasText: 'Frozen snapshot' }).first().scrollIntoViewIfNeeded().catch(() => undefined)
    await sleep(250)
    await shot('15-group-frozen-members-dark.png', ['C04', 'C06', 'C13', 'C18', 'I17'],
      '2560x1440 dark frozen history: former seat turns stay readable as partial/frozen content, never faked as live.')

    // 16/17 Composer context ring light+dark (real Codex usage persisted on the seat).
    await setTheme('Light')
    await workspace.getByRole('button', { name: 'Items panel' }).click().catch(() => undefined)
    await composer.fill('@Scout')
    await expectVisible(workspace.locator('[data-chat-context-usage]'), 'context ring', 10_000)
    await sleep(300)
    await shot('16-group-composer-context-light.png', ['C10', 'C14', 'C21', 'I14'],
      '2560x1440 light composer: @Scout mention shows Sends to Scout audience, Codex recipient meta and real 8% context usage ring.')
    await setTheme('Dark')
    await shot('17-group-composer-context-dark.png', ['C10', 'C14', 'C21', 'C18', 'I14'],
      '2560x1440 dark composer: audience preview, Codex recipient meta and real context usage ring on the flat design baseline.')

    writeFileSync(join(SHOT_DIR, 'manifest.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      width: WIDTH,
      height: HEIGHT,
      screenshots: manifest,
    }, null, 2))
    console.log(`[screenshots] wrote ${manifest.length} screenshots`)
  } finally {
    await harness.close().catch(() => undefined)
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  process.exit(1)
})
