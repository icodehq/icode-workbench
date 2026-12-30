import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { resetFixture } from './helpers'

const OLD_HISTORY = {
  ses_bot_nova_home: {
    turns: [{
      turnId: 'trn_old', state: 'completed', prompt: 'Old conversation',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:02.000Z',
    }],
    items: [{
      ordinal: 1, turnId: 'trn_old', kind: 'message.completed',
      payload: { messageId: 'm_old', text: 'Old answer' },
      createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
    }],
    requests: [],
  },
}

function makeBot(
  id: string,
  name: string,
  role: string,
  shape: string,
  color: string,
  permissionMode: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id, name, role, avatarShape: shape, avatarColor: color, harness: 'claude', providerId: '',
    permissionMode, model: '', instructions: '',
    workspacePath: `/home/e2e/.icode/bots/${id}`, workspaceManaged: true,
    coordinatorApprovals: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  }
}

function botsWith(overrides: Record<string, Record<string, unknown>> = {}) {
  return [
    makeBot('bot_nova', 'Nova', 'Chief of Staff', 'orb', 'ink', 'ask', overrides.bot_nova),
    makeBot('bot_patch', 'Patch', 'Maintainer', 'hex', 'cobalt', 'accept-edits', overrides.bot_patch),
    makeBot('bot_forge', 'Forge', 'Builder', 'squircle', 'amber', 'full-access', overrides.bot_forge),
  ]
}

function makeHome(id: string, botId: string, harnessId: string, state = 'live') {
  return {
    id, worktreeId: '', botId, botHome: true, archived: false,
    title: botId === 'bot_nova' ? 'Nova' : botId,
    kind: 'chat', harness: harnessId, providerId: '', permissionMode: 'ask', state,
    exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    activity: {
      state: state === 'live' ? 'idle' : 'unknown', toolName: null, unread: false,
      outcome: null, since: 1767225600000, source: 'hook', prompt: null, message: null,
      attentionKind: null, subagents: [],
    },
  }
}

async function gotoWorkbench(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  // Wait for the sidebar row itself: the bot's status label may be Idle
  // (chats still loading) or Working (the fixture's starting home chat), and
  // asserting the transient label made this helper race the two-phase load.
  await expect(page.getByRole('button', { name: /^Nova,/ })).toBeVisible()
}

async function e2eState(request: APIRequestContext) {
  return (await request.get('/v1/e2e/state')).json() as Promise<{
    bots: { id: string; harness: string; providerId: string }[]
    botSessions: { id: string; botId: string; harness: string; botHome: boolean; archived: boolean; state: string }[]
    botHistories: Record<string, unknown>
  }>
}

async function openNovaSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Nova, / }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request)
})

test('confirms a harness switch in settings, archives the old chat, and starts a new harness chat', async ({ page, request }) => {
  await resetFixture(request, { botHistories: OLD_HISTORY })
  await gotoWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await expect(page.getByText('Old answer')).toBeVisible()
  await expect(page.getByLabel('Current chat agent: Claude Code')).toBeVisible()

  await openNovaSettings(page)
  await expect(page.getByText('Current chat agent: Claude Code')).toBeVisible()
  const harnessSelect = page.locator('select').nth(0)
  await harnessSelect.selectOption('antigravity')
  await expect(page.getByText(
    'The current chat uses Claude Code. Saving will stop and archive it and start a new chat with Antigravity. Existing group chat seats keep their current agent.',
  )).toBeVisible()

  await page.getByRole('button', { name: 'Save changes' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Switch agent to Antigravity?')
  await expect(dialog).toContainText('does not inherit the old conversation context')
  await expect(dialog).toContainText('Existing group chat seats keep their current agent.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  let state = await e2eState(request)
  expect(state.bots.find((entry) => entry.id === 'bot_nova')?.harness).toBe('claude')
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')).toMatchObject({
    archived: false, state: 'live', harness: 'claude',
  })

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Switch and start new chat' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Saved. A new chat was started with Antigravity.')).toBeVisible()

  state = await e2eState(request)
  expect(state.bots.find((entry) => entry.id === 'bot_nova')?.harness).toBe('antigravity')
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')).toMatchObject({
    archived: true, state: 'exited', harness: 'claude',
  })
  const newHome = state.botSessions.find((entry) => (
    entry.botId === 'bot_nova' && entry.botHome && !entry.archived
  ))
  expect(newHome).toMatchObject({ harness: 'antigravity', state: 'live', archived: false })
  expect(state.botHistories.ses_bot_nova_home).toBeDefined()

  await page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(page.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(page.getByText('Old answer')).toHaveCount(0)
  await expect(page.getByLabel('Current chat agent: Antigravity')).toBeVisible()
})

test('repairs a legacy harness mismatch from Bot chat and from settings', async ({ page, request }) => {
  const seed = () => resetFixture(request, {
    bots: botsWith({ bot_nova: { harness: 'antigravity' } }),
    botHistories: OLD_HISTORY,
  })

  await seed()
  await gotoWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await expect(page.getByLabel('Current chat agent: Claude Code')).toBeVisible()
  await expect(page.getByText(
    'This chat is still using Claude Code, but the Bot agent is set to Antigravity.',
  )).toBeVisible()
  await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Start a new chat with Antigravity?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  let state = await e2eState(request)
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')?.archived).toBe(false)
  await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
  await dialog.getByRole('button', { name: 'Start new chat' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Old answer')).toHaveCount(0)
  await expect(page.getByLabel('Current chat agent: Antigravity')).toBeVisible()
  await expect(page.getByText('still using Claude Code')).toHaveCount(0)
  state = await e2eState(request)
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')).toMatchObject({
    archived: true, state: 'exited', harness: 'claude',
  })
  expect(state.botHistories.ses_bot_nova_home).toBeDefined()

  // The same mismatch notice appears in Settings and repairs there too.
  await seed()
  await gotoWorkbench(page)
  await openNovaSettings(page)
  await expect(page.getByText('This chat is still using Claude Code, but the Bot agent is set to Antigravity.')).toBeVisible()
  await expect(page.getByText('Current chat agent: Claude Code')).toBeVisible()
  await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start new chat' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('still using Claude Code')).toHaveCount(0)
  await expect(page.getByText('Current chat agent: Antigravity')).toBeVisible()
})

test('guides a stale-provider repair failure to Bot settings and recovers after fixing the provider', async ({ page, request }) => {
  await resetFixture(request, {
    bots: botsWith({ bot_nova: { harness: 'antigravity', providerId: 'prov_e2e' } }),
    botHistories: OLD_HISTORY,
  })
  await gotoWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Start new chat' }).click()
  await expect(dialog).toContainText('does not match agent')
  await expect(dialog).toContainText('Bot settings')
  await dialog.getByRole('button', { name: 'Open Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()

  const providerSelect = page.locator('select').nth(3)
  await expect(providerSelect).toHaveValue('prov_e2e')
  await expect(page.getByText(
    'The current provider does not match Antigravity. Choose Machine default or a matching provider.',
  )).toBeVisible()
  await providerSelect.selectOption('')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  let state = await e2eState(request)
  expect(state.bots.find((entry) => entry.id === 'bot_nova')).toMatchObject({
    harness: 'antigravity', providerId: '',
  })

  await page.getByRole('button', { name: 'Start a new chat with Antigravity' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Start new chat' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Current chat agent: Antigravity')).toBeVisible()
  state = await e2eState(request)
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')?.archived).toBe(true)
})

test('reports a starting chat clearly and keeps the bot unchanged', async ({ page, request }) => {
  await resetFixture(request, {
    bots: botsWith(),
    botChats: {
      bot_nova: [makeHome('ses_bot_nova_home', 'bot_nova', 'claude', 'starting')],
      bot_patch: [makeHome('ses_bot_patch_home', 'bot_patch', 'claude')],
      bot_forge: [makeHome('ses_bot_forge_home', 'bot_forge', 'claude', 'exited')],
    },
  })
  await gotoWorkbench(page)
  await openNovaSettings(page)
  await page.locator('select').nth(0).selectOption('antigravity')
  await page.getByRole('button', { name: 'Save changes' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Switch and start new chat' }).click()
  await expect(dialog).toContainText('a chat is still starting')
  expect(await page.evaluate(() => document.body.textContent)).toContain('a chat is still starting')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const state = await e2eState(request)
  expect(state.bots.find((entry) => entry.id === 'bot_nova')?.harness).toBe('claude')
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')).toMatchObject({
    archived: false, state: 'starting',
  })
})

test('does not archive or modify group seat sessions when switching harness', async ({ page, request }) => {
  const seat = {
    ...makeHome('ses_bot_nova_seat', 'bot_nova', 'claude'),
    botHome: false, groupId: 'grp_release', title: 'Release room — Nova',
  }
  await resetFixture(request, {
    bots: botsWith(),
    botChats: {
      bot_nova: [makeHome('ses_bot_nova_home', 'bot_nova', 'claude'), seat],
      bot_patch: [makeHome('ses_bot_patch_home', 'bot_patch', 'claude')],
      bot_forge: [makeHome('ses_bot_forge_home', 'bot_forge', 'claude', 'exited')],
    },
  })
  await gotoWorkbench(page)
  await openNovaSettings(page)
  await page.locator('select').nth(0).selectOption('antigravity')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Switch and start new chat' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await e2eState(request)
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_seat')).toMatchObject({
    archived: false, state: 'live', harness: 'claude',
  })
  expect(state.botSessions.find((entry) => entry.id === 'ses_bot_nova_home')).toMatchObject({
    archived: true, state: 'exited',
  })
  const newHome = state.botSessions.find((entry) => (
    entry.botId === 'bot_nova' && entry.botHome && !entry.archived && entry.id !== 'ses_bot_nova_home'
  ))
  expect(newHome?.harness).toBe('antigravity')
})
