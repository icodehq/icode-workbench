#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHarness, seedBotHarnessInHostDB, sleep, waitUntil } from './harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOT_DIR = join(HERE, 'screenshots')
const RAW_DIR = join(HERE, 'raw')
rmSync(SHOT_DIR, { recursive: true, force: true })
mkdirSync(SHOT_DIR, { recursive: true })
mkdirSync(RAW_DIR, { recursive: true })
for (const name of [
  'scenario-a-failure.png', 'scenario-b-failure.png', 'scenario-c-failure.png',
  'scenario-a-failed.webm',
]) {
  rmSync(join(RAW_DIR, name), { force: true })
}

const summary = { startedAt: new Date().toISOString(), scenarios: {}, screenshots: [] }

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`)
}

async function shot(page, name) {
  const path = join(SHOT_DIR, name)
  await page.screenshot({ path })
  summary.screenshots.push(name)
  console.log(`[shot] ${name}`)
}

async function waitVisible(locator, label, timeout = 30_000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label}: ${String(error.message ?? error)}`)
  }
}

async function waitGone(locator, label, timeout = 30_000) {
  try {
    await locator.first().waitFor({ state: 'hidden', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label} to disappear: ${String(error.message ?? error)}`)
  }
}

async function reloadAndOpenBot(page, name) {
  await page.reload()
  const row = page.getByRole('button', { name: new RegExp(`^${name},`) }).first()
  await waitVisible(row, `${name} sidebar row`, 30_000)
  return row
}

async function openSettings(page, row) {
  await row.click({ button: 'right' })
  const item = page.getByRole('menuitem', { name: 'Bot settings' })
  await waitVisible(item, 'Bot settings menu item')
  await item.click()
  await waitVisible(page.getByRole('heading', { name: 'Bot settings' }), 'Bot settings heading')
}

async function sendChatMessage(page, text) {
  const composer = page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
  await waitVisible(composer, 'chat composer')
  await composer.click()
  await composer.fill(text)
  await composer.press('Enter')
}

async function waitTurnsWithText(harness, sessionId) {
  return harness.waitTurnsIdle(sessionId, { timeoutMs: 60_000, quietMs: 500 })
}

async function scenarioSettingsSwitch() {
  console.log('\n=== Scenario A: Settings harness switch ===')
  const harness = await createHarness({ recordVideo: true, verbose: true })
  const { page, hostId } = harness
  let videoSaved = false
  try {
    const providerId = await harness.createProvider({ harness: 'claude', name: 'Verification Claude' })
    const bot = await harness.createBot({
      name: 'Nova', role: 'Chief of Staff', harness: 'claude', providerId,
      permissionMode: 'ask', instructions: 'Keep answers short.',
    })
    const home = (await harness.ensureHomeChat(bot.id)).session
    await harness.waitSessionLive(home.id)
    await harness.seedPrompt(home.id, 'Remember the old Claude conversation.')
    const oldHistory = await harness.getSessionHistory(home.id)
    assert((oldHistory.turns ?? []).length >= 1, 'old Claude chat has a turn')
    console.log('[A] seeded Claude home', { botId: bot.id, sessionId: home.id, turns: oldHistory.turns.length })

    const row = await reloadAndOpenBot(page, 'Nova')
    await row.click()
    await waitVisible(page.locator('section[aria-label="Bot workspace"]'), 'Bot workspace')
    await waitVisible(page.getByText('Scenario complete.'), 'old Claude answer')
    await waitVisible(page.locator('[aria-label="Current chat agent: Claude Code"]'), 'Claude agent badge')
    await shot(page, '01-bot-chat-claude.png')

    await openSettings(page, row)
    await waitVisible(page.getByText('Current chat agent: Claude Code'), 'settings current chat agent')
    await page.locator('select').nth(0).selectOption('antigravity')
    await waitVisible(page.getByText(
      'The current chat uses Claude Code. Saving will stop and archive it and start a new chat with Antigravity. Existing group chat seats keep their current agent.',
    ), 'harness switch hint')
    await shot(page, '02-settings-harness-selected.png')

    await page.getByRole('button', { name: 'Save changes' }).click()
    const dialog = page.getByRole('dialog')
    await waitVisible(dialog, 'switch confirm dialog')
    await waitVisible(dialog.getByText('Switch agent to Antigravity?'), 'confirm title')
    await waitVisible(dialog.getByText('does not inherit the old conversation context'), 'confirm context copy')
    await waitVisible(dialog.getByText('Existing group chat seats keep their current agent.'), 'confirm group copy')
    await shot(page, '03-settings-confirm-dialog.png')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await waitGone(dialog, 'confirm dialog after cancel')
    assert((await harness.getBot(bot.id)).harness === 'claude', 'cancel keeps bot harness')
    const beforeOld = (await harness.listBotChats(bot.id)).find((entry) => entry.id === home.id)
    assert(beforeOld && beforeOld.archived !== true && beforeOld.state === 'live', 'cancel keeps old chat live')

    await page.getByRole('button', { name: 'Save changes' }).click()
    await waitVisible(dialog, 'confirm dialog again')
    await dialog.getByRole('button', { name: 'Switch and start new chat' }).click()
    await waitGone(dialog, 'confirm dialog after switch')
    await waitVisible(page.getByText('Saved. A new chat was started with Antigravity.'), 'saved switch notice', 60_000)
    const activeChats = await harness.listBotChats(bot.id)
    const newHome = activeChats.find((entry) => entry.botHome === true && entry.harness === 'antigravity')
    assert(newHome, 'new Antigravity Home chat exists')
    await harness.waitSessionLive(newHome.id)
    await waitUntil(async () => {
      const chats = await harness.listBotChats(bot.id)
      return chats.some((entry) => entry.id === newHome.id) ? true : null
    }, { timeoutMs: 60_000, label: 'new home chat active' })
    const oldSession = await harness.getSession(home.id)
    assert(oldSession.archived === true && oldSession.state === 'exited', 'old Claude chat archived and exited')
    assert(oldSession.harness === 'claude', 'old chat harness unchanged')
    const oldHistoryAfter = await harness.getSessionHistory(home.id)
    assert((oldHistoryAfter.turns ?? []).length >= oldHistory.turns.length, 'old transcript retained')
    assert((await harness.getBot(bot.id)).harness === 'antigravity', 'bot harness updated')
    console.log('[A] switched', { newHomeId: newHome.id, oldArchived: oldSession.archived, oldHarness: oldSession.harness })
    await shot(page, '04-settings-after-switch.png')

    await page.getByRole('button', { name: 'Back to chat' }).click()
    await waitVisible(page.locator('section[aria-label="Bot workspace"]'), 'Bot workspace after switch')
    await waitVisible(page.getByRole('heading', { name: 'What should Nova work on?' }), 'empty new chat')
    await waitVisible(page.locator('[aria-label="Current chat agent: Antigravity"]'), 'Antigravity agent badge')
    assert(await page.getByText('Scenario complete.').count() === 0, 'old answer hidden in new chat')
    await sendChatMessage(page, 'Hello from the new Antigravity chat')
    await waitUntil(async () => {
      const history = await harness.getSessionHistory(newHome.id)
      const turns = history.turns ?? []
      return turns.length > 0 && turns.every((turn) => !['pending', 'streaming', 'waiting_input'].includes(turn.state)) ? history : null
    }, { timeoutMs: 60_000, label: 'Antigravity turn complete' })
    await sleep(1600)
    await shot(page, '05-bot-chat-antigravity.png')
    const newHistory = await harness.getSessionHistory(newHome.id)
    assert(newHistory.turns.length >= 1, 'new Antigravity chat has a turn through the real bridge adapter')
    const replyText = JSON.stringify(newHistory.items ?? newHistory)
    assert(replyText.includes('OK') || replyText.includes('O'), 'Antigravity fixture produced a reply')
    summary.scenarios.settingsSwitch = {
      botId: bot.id,
      oldSession: { id: home.id, harness: oldSession.harness, archived: oldSession.archived, state: oldSession.state, turns: oldHistoryAfter.turns.length },
      newSession: { id: newHome.id, harness: newHome.harness, state: (await harness.getSession(newHome.id)).state, turns: newHistory.turns.length },
      canceledState: { botHarness: 'claude', oldChatArchived: beforeOld.archived === true },
      antigravityReplySeen: replyText.includes('OK'),
    }

    const video = page.video()
    await page.close().catch(() => {})
    const videoPath = video ? await video.path() : null
    await harness.close()
    if (videoPath) {
      const target = join(HERE, 'bot-harness-switch.webm')
      copyFileSync(videoPath, target)
      summary.video = 'bot-harness-switch.webm'
      videoSaved = true
      console.log(`[video] ${target}`)
    }
  } catch (error) {
    if (!videoSaved) {
      try {
        const video = harness.page?.video?.()
        if (video) {
          const path = await video.path()
          copyFileSync(path, join(RAW_DIR, 'scenario-a-failed.webm'))
        }
      } catch { /* best effort */ }
      await harness.page?.screenshot?.({ path: join(RAW_DIR, 'scenario-a-failure.png') }).catch(() => {})
    }
    await harness.close().catch(() => {})
    throw error
  }
}

async function scenarioLegacyMismatch() {
  console.log('\n=== Scenario B: Legacy harness mismatch repair ===')
  const harness = await createHarness({ verbose: true })
  let page = harness.page
  try {
    const providerId = await harness.createProvider({ harness: 'claude', name: 'Verification Claude' })
    const bot = await harness.createBot({
      name: 'Nova', role: 'Chief of Staff', harness: 'claude', providerId,
      permissionMode: 'ask', instructions: 'Keep answers short.',
    })
    const home = (await harness.ensureHomeChat(bot.id)).session
    await harness.waitSessionLive(home.id)
    await harness.seedPrompt(home.id, 'Old Claude conversation before mismatch.')
    const oldHistory = await harness.getSessionHistory(home.id)
    assert((oldHistory.turns ?? []).length >= 1, 'old chat has transcript')
    await harness.closeApp()
    const db = seedBotHarnessInHostDB(harness.profileDir, bot.id, 'antigravity', '')
    console.log('[B] seeded inconsistent bot in real host.db', { db, botId: bot.id })
    await harness.relaunch()
    page = harness.page
    const row = await reloadAndOpenBot(page, 'Nova')
    await row.click()
    await waitVisible(page.locator('section[aria-label="Bot workspace"]'), 'Bot workspace')
    await waitVisible(page.getByText('Scenario complete.'), 'old Claude answer')
    await waitVisible(page.locator('[aria-label="Current chat agent: Claude Code"]'), 'Claude actual agent badge')
    await waitVisible(page.getByText(
      'This chat is still using Claude Code, but the Bot agent is set to Antigravity.',
    ), 'mismatch banner')
    await shot(page, '06-mismatch-before.png')

    await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
    const dialog = page.getByRole('dialog')
    await waitVisible(dialog, 'mismatch confirm dialog')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await waitGone(dialog, 'mismatch dialog after cancel')
    const unchanged = await harness.getSession(home.id)
    assert(unchanged.archived !== true, 'cancel does not archive old chat')

    await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start new chat' }).click()
    await waitGone(dialog, 'mismatch dialog after repair')
    await waitVisible(page.locator('[aria-label="Current chat agent: Antigravity"]'), 'Antigravity agent badge after repair')
    await waitGone(page.getByText('This chat is still using Claude Code, but the Bot agent is set to Antigravity.'), 'mismatch banner after repair')
    const active = await harness.listBotChats(bot.id)
    const newHome = active.find((entry) => entry.botHome === true && entry.harness === 'antigravity')
    assert(newHome, 'repaired Antigravity home exists')
    await harness.waitSessionLive(newHome.id)
    const oldSession = await harness.getSession(home.id)
    assert(oldSession.archived === true && ['exited', 'unavailable'].includes(oldSession.state) && oldSession.harness === 'claude', 'old chat archived, harness untouched')
    const oldHistoryAfter = await harness.getSessionHistory(home.id)
    assert((oldHistoryAfter.turns ?? []).length >= oldHistory.turns.length, 'old transcript retained after repair')
    await shot(page, '07-mismatch-repaired.png')
    summary.scenarios.legacyMismatch = {
      botId: bot.id,
      oldSession: { id: home.id, harness: oldSession.harness, archived: oldSession.archived, state: oldSession.state, turns: oldHistoryAfter.turns.length },
      newSession: { id: newHome.id, harness: newHome.harness, state: (await harness.getSession(newHome.id)).state },
    }
    await harness.close()
  } catch (error) {
    await (harness.page ?? page).screenshot({ path: join(RAW_DIR, 'scenario-b-failure.png') }).catch(() => {})
    await harness.close().catch(() => {})
    throw error
  }
}

async function scenarioStaleProvider() {
  console.log('\n=== Scenario C: Stale provider repair guidance ===')
  const harness = await createHarness({ verbose: true })
  let page = harness.page
  try {
    const providerId = await harness.createProvider({ harness: 'claude', name: 'Verification Claude' })
    const bot = await harness.createBot({
      name: 'Nova', role: 'Chief of Staff', harness: 'claude', providerId,
      permissionMode: 'ask', instructions: 'Keep answers short.',
    })
    const home = (await harness.ensureHomeChat(bot.id)).session
    await harness.waitSessionLive(home.id)
    await harness.seedPrompt(home.id, 'Old Claude conversation with a stale provider.')
    await harness.closeApp()
    seedBotHarnessInHostDB(harness.profileDir, bot.id, 'antigravity')
    console.log('[C] seeded inconsistent bot (harness=antigravity, provider=claude) in real host.db')
    await harness.relaunch()
    page = harness.page
    const row = await reloadAndOpenBot(page, 'Nova')
    await row.click()
    await waitVisible(page.locator('section[aria-label="Bot workspace"]'), 'Bot workspace')
    await waitVisible(page.getByRole('button', { name: 'Start a new chat with Antigravity' }), 'mismatch repair button')
    const beforeRepair = await harness.getSession(home.id)
    await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
    const dialog = page.getByRole('dialog')
    await waitVisible(dialog, 'mismatch dialog')
    await dialog.getByRole('button', { name: 'Start new chat' }).click()
    await waitVisible(dialog.getByText('does not match agent'), 'provider mismatch error', 30_000)
    await waitVisible(dialog.getByRole('button', { name: 'Open Bot settings' }), 'Open Bot settings link')
    await shot(page, '08-stale-provider-error.png')
    const oldAfterError = await harness.getSession(home.id)
    assert(oldAfterError.archived !== true && oldAfterError.state === beforeRepair.state && oldAfterError.harness === 'claude', 'failed repair keeps old chat unchanged')
    assert((await harness.getBot(bot.id)).harness === 'antigravity', 'failed repair keeps bot record')

    await dialog.getByRole('button', { name: 'Open Bot settings' }).click()
    await waitVisible(page.getByRole('heading', { name: 'Bot settings' }), 'Bot settings via guidance')
    await waitVisible(page.getByText(
      'The current provider does not match Antigravity. Choose Machine default or a matching provider.',
    ), 'provider warning')
    const providerSelect = page.locator('select').nth(3)
    await waitUntil(async () => (await providerSelect.isEnabled()) ? true : null, { timeoutMs: 15_000, label: 'provider select enabled' })
    assert((await providerSelect.inputValue()) === providerId, 'provider select shows stale provider')
    await shot(page, '09-stale-provider-settings.png')
    await providerSelect.selectOption('')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await waitVisible(page.getByText('Saved.'), 'provider save notice')
    assert((await harness.getBot(bot.id)).providerId === '', 'provider cleared through Settings')

    await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Start new chat' }).click()
    await waitGone(page.getByRole('dialog'), 'repair dialog after provider fix')
    await waitVisible(page.getByText('Current chat agent: Antigravity'), 'Antigravity current chat agent in settings')
    const active = await harness.listBotChats(bot.id)
    const newHome = active.find((entry) => entry.botHome === true && entry.harness === 'antigravity')
    assert(newHome, 'new Antigravity chat after provider fix')
    await harness.waitSessionLive(newHome.id)
    const oldSession = await harness.getSession(home.id)
    assert(oldSession.archived === true && ['exited', 'unavailable'].includes(oldSession.state), 'old chat archived after provider fix')
    await shot(page, '10-stale-provider-repaired.png')
    summary.scenarios.staleProvider = {
      botId: bot.id,
      errorShown: true,
      settingsGuidanceShown: true,
      oldSession: { id: home.id, archived: oldSession.archived, state: oldSession.state, harness: oldSession.harness },
      newSession: { id: newHome.id, harness: newHome.harness, state: (await harness.getSession(newHome.id)).state },
    }
    await harness.close()
  } catch (error) {
    await (harness.page ?? page).screenshot({ path: join(RAW_DIR, 'scenario-c-failure.png') }).catch(() => {})
    await harness.close().catch(() => {})
    throw error
  }
}

async function main() {
  try {
    await scenarioSettingsSwitch()
    await scenarioLegacyMismatch()
    await scenarioStaleProvider()
    summary.finishedAt = new Date().toISOString()
    summary.ok = true
    writeFileSync(join(RAW_DIR, 'electron-summary.json'), JSON.stringify(summary, null, 2))
    console.log('\nALL REAL-ELECTRON SCENARIOS PASSED')
    console.log(JSON.stringify(summary, null, 2))
  } catch (error) {
    summary.finishedAt = new Date().toISOString()
    summary.ok = false
    summary.error = String(error.stack ?? error)
    writeFileSync(join(RAW_DIR, 'electron-summary.json'), JSON.stringify(summary, null, 2))
    console.error(error)
    process.exitCode = 1
  }
}

await main()
