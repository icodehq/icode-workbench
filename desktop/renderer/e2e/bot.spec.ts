import { expect, test, type Page } from '@playwright/test'
import { resetFixture } from './helpers'

async function gotoBotWorkbench(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Forge, Stopped' })).toBeVisible()
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
})

test('opens a bot workspace and syncs Stop/Resume across the row, tabs, and composer', async ({ page }) => {
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await expect(page.getByRole('tab', { name: 'Chat, Running' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Release checklist, Running' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeEnabled()

  // Bot row menu: only the locked v1 verbs, and no fake controls.
  await page.getByRole('button', { name: 'Nova, Idle' }).click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  for (const label of ['Open chat', 'Stop', 'Bot settings', 'Copy workspace path', 'Delete bot…']) {
    await expect(menu.getByRole('menuitem', { name: label })).toBeVisible()
  }
  await expect(menu.getByRole('menuitem', { name: /Restart|Pause|Run now|Schedule/ })).toHaveCount(0)
  await menu.getByRole('menuitem', { name: 'Stop' }).click()

  // Stop updates the Home tab, row, banner, and composer together.
  await expect(page.getByRole('button', { name: 'Nova, Stopped' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Chat, Stopped' })).toBeVisible()
  await expect(page.getByText('This chat is not running.')).toBeVisible()
  const homeComposer = page.locator('.chat-pane:visible textarea')
  await expect(homeComposer).toBeDisabled()
  await expect(homeComposer).toHaveAttribute('placeholder', 'Resume chat to continue')

  await page.getByRole('button', { name: 'Resume' }).click()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Chat, Running' })).toBeVisible()
  await expect(page.getByText('This chat is not running.')).toHaveCount(0)
  await expect(homeComposer).toBeEnabled()

  // Chat tabs expose Stop / Resume only for the selected chat.
  const sideTab = page.getByRole('tab', { name: 'Release checklist, Running' })
  await sideTab.click({ button: 'right' })
  await expect(menu.getByRole('menuitem')).toHaveCount(1)
  await expect(menu.getByRole('menuitem', { name: 'Stop' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Stop' }).click()
  const stoppedSideTab = page.getByRole('tab', { name: 'Release checklist, Stopped' })
  await expect(stoppedSideTab).toBeVisible()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await stoppedSideTab.click()
  await expect(page.getByText('This chat is not running.')).toBeVisible()
  await expect(page.locator('.chat-pane:visible textarea')).toHaveAttribute('placeholder', 'Resume chat to continue')

  await page.getByRole('tab', { name: 'Release checklist, Stopped' }).click({ button: 'right' })
  await expect(menu.getByRole('menuitem')).toHaveCount(1)
  await expect(menu.getByRole('menuitem', { name: 'Resume' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Resume' }).click()
  await expect(page.getByRole('tab', { name: 'Release checklist, Running' })).toBeVisible()
  await expect(page.getByText('This chat is not running.')).toHaveCount(0)

  // New side chat, then close its tab locally.
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.getByRole('tab', { name: 'New chat, Running' })).toBeVisible()
  await page.getByRole('button', { name: 'Close New chat' }).click()
  await expect(page.getByRole('tab', { name: 'New chat, Running' })).toHaveCount(0)
})

test('edits Bot settings and creates and deletes a bot', async ({ page }) => {
  await gotoBotWorkbench(page)

  await page.getByRole('button', { name: 'Nova, Idle' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()

  const selects = page.locator('select')
  await expect(selects.nth(0).locator('option')).toHaveText(['Claude Code', 'Codex'])
  await expect(selects.nth(1).locator('option')).toHaveText([
    'Ask every time', 'Accept edits', 'Auto', 'Full access',
  ])
  await expect(selects.nth(2).locator('option')).toHaveText(['Harness default', 'claude-sonnet-4-5'])
  await expect(page.getByText('E2E Desktop').last()).toBeVisible()
  const workspaceInput = page.locator('input[value="/home/e2e/.icode/bots/bot_nova"]')
  await expect(workspaceInput).toBeDisabled()
  await expect(page.getByText('The workspace path is fixed once this bot has chats.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Browse…' })).toHaveCount(0)

  await page.locator('input').nth(0).fill('Atlas')
  await page.getByRole('radio', { name: 'Cobalt' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Atlas, Idle' })).toBeVisible()

  await page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(page.getByRole('tab', { name: 'Chat, Running' })).toBeVisible()

  // New bot dialog uses real hosts and harnesses, and blocks unsupported instructions.
  await page.getByRole('button', { name: 'New bot' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('radio')).toHaveCount(18)
  await expect(dialog.locator('select').nth(1).locator('option')).toHaveText(['E2E Desktop'])
  await dialog.getByPlaceholder('e.g. Nova').fill('Relay')
  await expect(dialog.locator('input').nth(2)).toHaveValue('/home/e2e/.icode/bots/bot_relay')
  await dialog.getByRole('button', { name: 'Browse…' }).click()
  await dialog.getByRole('button', { name: 'work' }).click()
  await expect(dialog.getByText('/home/e2e/work').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Use this folder' }).click()
  await expect(dialog.locator('input').nth(2)).toHaveValue('/home/e2e/work')
  await dialog.locator('select').nth(0).selectOption('codex')
  await dialog.getByPlaceholder('What should this bot do? Keep it short.').fill('Keep release notes tidy.')
  await expect(dialog.getByText('Choose an agent that supports instructions or clear the instructions field.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Create bot' })).toBeDisabled()
  await dialog.locator('select').nth(0).selectOption('claude')
  await expect(dialog.getByRole('button', { name: 'Create bot' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Create bot' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Relay, Idle' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What should Relay work on?' })).toBeVisible()

  await page.getByRole('button', { name: 'Relay, Idle' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete bot…' }).click()
  const deleteDialog = page.getByRole('dialog')
  await expect(deleteDialog).toContainText('This removes Relay from E2E Desktop.')
  await expect(deleteDialog).toContainText('/home/e2e/work')
  await expect(deleteDialog).toContainText('Its folder at /home/e2e/work is kept because you chose it.')
  await expect(deleteDialog).toContainText('project worktrees and sessions are not touched')
  await deleteDialog.getByRole('button', { name: 'Delete bot' }).click()
  await expect(deleteDialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Relay/ })).toHaveCount(0)
})

test('shows Bot worker status, report card, and stops a waiting worker', async ({ page, request }) => {
  const createdAt = '2026-12-24T10:00:00.000Z'
  const baseWorker = {
    botHostId: 'hst_e2e',
    botId: 'bot_nova',
    botChatId: 'ses_bot_nova_home',
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    repoId: 'repo_e2e',
    repoName: 'iCode',
    worktreeId: 'wt_worker',
    worktreePath: '/home/e2e/worktrees/wt_worker',
    branch: 'icode/wt_worker',
    sessionId: 'ses_worker',
    turnId: 'trn_worker',
    harness: 'claude',
    createdAt,
    updatedAt: createdAt,
  }
  const waitingWorker = {
    ...baseWorker,
    id: 'wrk_wait',
    title: 'Review PR',
    prompt: 'Review the open pull request.',
    status: 'waiting',
    waitReason: 'permission',
    updatedAt: '2026-12-24T10:02:00.000Z',
  }
  const doneWorker = {
    ...baseWorker,
    id: 'wrk_done',
    title: 'Fix login',
    prompt: 'Fix the login redirect.',
    status: 'completed',
    report: 'Changed the redirect and added a test.',
    updatedAt: '2026-12-24T10:03:00.000Z',
  }
  const workerPrompt = [
    '[Worker report]',
    'Worker: wrk_done — Fix login',
    'Repo: hst_e2e/iCode · branch icode/wt_done',
    'Worktree: /home/e2e/worktrees/wt_done',
    'Status: completed',
    '',
    'Changed the redirect and added a test.',
    '',
    'Use `$ICODE_CLI_COMMAND worker read wrk_done` for details, `$ICODE_CLI_COMMAND worker send wrk_done --prompt "..."` to follow up, or `$ICODE_CLI_COMMAND worker stop wrk_done` to stop it.',
  ].join('\n')
  await resetFixture(request, {
    botWorkers: { bot_nova: [waitingWorker, doneWorker] },
    botHistories: {
      ses_bot_nova_home: {
        turns: [
          {
            turnId: 'trn_wake', state: 'completed', prompt: workerPrompt,
            origin: 'worker', originRef: 'wrk_done',
            startedAt: '2026-12-24T10:03:01.000Z', endedAt: '2026-12-24T10:03:05.000Z',
          },
        ],
        items: [{
          ordinal: 1, turnId: 'trn_wake', kind: 'message.completed',
          payload: { messageId: 'm_worker', text: 'On it — the redirect is fixed.' },
          createdAt: '2026-12-24T10:03:02.000Z', updatedAt: '2026-12-24T10:03:02.000Z',
        }],
        requests: [],
      },
    },
    workerNav: {
      repo: {
        id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
        defaultBranch: 'main', available: true, createdAt, updatedAt: createdAt,
      },
      worktree: {
        id: 'wt_worker', repoId: 'repo_e2e', kind: 'managed',
        path: '/home/e2e/worktrees/wt_worker', branch: 'icode/wt_worker',
        baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
        state: 'ready', locked: false, createdAt, updatedAt: createdAt,
      },
      session: {
        id: 'ses_worker', worktreeId: 'wt_worker', title: 'Fix login', kind: 'chat',
        harness: 'claude', providerId: '', permissionMode: 'ask', state: 'live',
        exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
        createdAt, updatedAt: createdAt,
        activity: {
          state: 'idle', toolName: null, unread: false, outcome: null,
          since: 1766560000000, source: 'chat', prompt: null, message: null,
          attentionKind: null, subagents: [],
        },
      },
    },
  })

  await gotoBotWorkbench(page)
  // A waiting worker makes the idle Bot row say Needs you.
  const botRow = page.getByRole('button', { name: 'Nova, Needs you' })
  await expect(botRow).toBeVisible()
  await botRow.click()

  const dock = page.locator('aside[aria-label="Workers"]')
  await expect(dock).toBeVisible()
  await expect(dock.getByText('1 active · 1 waiting')).toBeVisible()
  await expect(dock.getByText('Review PR')).toBeVisible()
  await expect(dock.getByText('Needs permission')).toBeVisible()
  await expect(dock.getByText('Fix login')).toBeVisible()

  // The worker wake turn renders as a report card, not a user bubble.
  const card = page.locator('.chat-worker-report')
  await expect(card).toBeVisible()
  await expect(card.getByText('Worker report')).toBeVisible()
  await expect(card.getByText('Fix login')).toBeVisible()
  await expect(card.getByText('Changed the redirect and added a test.')).toBeVisible()
  await expect(page.locator('.chat-user', { hasText: '[Worker report]' })).toHaveCount(0)
  await expect(page.getByText('On it — the redirect is fixed.')).toBeVisible()

  // Stopping the waiting worker updates its card and clears Needs you.
  const waitingCard = dock.locator('[data-worker-id="wrk_wait"]')
  await waitingCard.getByRole('button', { name: 'Stop' }).click()
  await expect(waitingCard).toHaveAttribute('data-worker-status', 'stopped')
  await expect(waitingCard.getByText('Stopped')).toBeVisible()
  await expect(waitingCard.getByRole('button', { name: 'Stop' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()

  // Opening a finished worker switches to its worktree session tab.
  const doneCard = dock.locator('[data-worker-id="wrk_done"]')
  await doneCard.getByRole('button', { name: 'Open session' }).click()
  await expect(page.getByRole('tab', { name: 'Fix login, Running' })).toBeVisible()
  await expect(page.locator('aside[aria-label="Workers"]')).toHaveCount(0)
})
