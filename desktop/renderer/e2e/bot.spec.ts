import { expect, test, type Page } from '@playwright/test'
import { openNewMenu, resetFixture } from './helpers'

async function gotoBotWorkbench(page: Page, novaStatus = 'Idle'): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: `Nova, ${novaStatus}` })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Forge, Stopped' })).toBeVisible()
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
})

test('opens a bot workspace and syncs Stop/Resume across the row, header, and composer', async ({ page }) => {
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await expect(workspace.getByText('Idle', { exact: true })).toBeVisible()
  await expect(workspace.getByRole('tablist')).toHaveCount(0)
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

  // Stop updates the header, row, banner, and composer together.
  await expect(page.getByRole('button', { name: 'Nova, Stopped' })).toBeVisible()
  await expect(workspace.getByText('Stopped', { exact: true })).toBeVisible()
  await expect(page.getByText('This chat is not running.')).toBeVisible()
  const homeComposer = page.locator('.chat-pane:visible textarea')
  await expect(homeComposer).toBeDisabled()
  await expect(homeComposer).toHaveAttribute('placeholder', 'Resume chat to continue')

  await page.getByRole('button', { name: 'Resume' }).click()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await expect(workspace.getByText('Idle', { exact: true })).toBeVisible()
  await expect(page.getByText('This chat is not running.')).toHaveCount(0)
  await expect(homeComposer).toBeEnabled()
})

test('starts a fresh conversation and archives the previous chat', async ({ page, request }) => {
  await resetFixture(request, {
    botHistories: {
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
    },
  })
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await expect(page.getByText('Old answer')).toBeVisible()

  await page.getByRole('button', { name: 'More actions' }).click()
  const menu = page.getByRole('menu')
  await menu.getByRole('menuitem', { name: 'Start fresh…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('A new conversation will start.')
  await expect(dialog).toContainText(
    'The current conversation will be archived. It is kept in storage but hidden from this bot.',
  )
  await dialog.getByRole('button', { name: 'Start fresh' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(page.getByText('Old answer')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()

  const state = await (await request.get('/v1/e2e/state')).json()
  const novaSessions = state.botSessions.filter((entry: { botId: string }) => entry.botId === 'bot_nova')
  expect(novaSessions.some((entry: { id: string; archived: boolean; state: string }) => (
    entry.id === 'ses_bot_nova_home' && entry.archived === true && entry.state === 'exited'
  ))).toBe(true)
  expect(novaSessions.some((entry: { id: string; archived: boolean; botHome: boolean }) => (
    entry.id !== 'ses_bot_nova_home' && entry.botHome === true && entry.archived === false
  ))).toBe(true)
})

test('edits Bot settings and creates and deletes a bot', async ({ page }) => {
  await gotoBotWorkbench(page)

  await page.getByRole('button', { name: 'Nova, Idle' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()

  const selects = page.locator('select')
  await expect(selects.nth(0).locator('option')).toHaveText(['Claude Code', 'Codex', 'Antigravity'])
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
  await expect(page.getByRole('heading', { name: 'What should Atlas work on?' })).toBeVisible()

  // New bot dialog uses real hosts and harnesses, and blocks unsupported instructions.
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New bot' }).click()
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
  // The waiting worker does not change the Bot row; the row follows the Bot Chat.
  const botRow = page.getByRole('button', { name: 'Nova, Idle' })
  await expect(botRow).toBeVisible()
  await botRow.click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')

  // The Activity panel starts closed and opens from the header button.
  const dock = page.locator('aside[aria-label="Bot sidebar"]')
  await expect(dock).toHaveCount(0)
  await page.getByRole('button', { name: 'Activity' }).click()
  await expect(dock).toBeVisible()
  await expect(dock.getByText('1 active · 1 waiting')).toBeVisible()
  await expect(dock.getByText('Review PR')).toBeVisible()
  await expect(dock.getByText(/Needs permission/)).toBeVisible()
  await expect(dock.getByText('Fix login')).toBeVisible()

  // The worker wake turn renders as a report card, not a user bubble.
  const card = page.locator('.chat-worker-report')
  await expect(card).toBeVisible()
  await expect(card.getByText('Worker report')).toBeVisible()
  await expect(card.getByText('Fix login')).toBeVisible()
  await expect(card.getByText('Changed the redirect and added a test.')).toBeVisible()
  await expect(page.locator('.chat-user', { hasText: '[Worker report]' })).toHaveCount(0)
  await expect(page.getByText('On it — the redirect is fixed.')).toBeVisible()

  // With a file tab open, the Home Chat badge stays the Bot Chat state while
  // the waiting worker remains visible in the Bot Chat worker dock.
  await workspace.getByRole('button', { name: 'Files', exact: true }).click()
  await dock.getByRole('button', { name: 'plan.md' }).click()
  const homeTab = workspace.getByRole('tab', { name: /Home Chat/ })
  await expect(homeTab).toBeVisible()
  const badge = homeTab.locator('[role="img"]')
  await expect(badge).toHaveAttribute('aria-label', 'Idle')
  await expect(badge).toHaveAttribute('title', 'Idle')
  await homeTab.click()
  await expect(page.getByRole('button', { name: 'Open worker Review PR · Needs permission' })).toBeVisible()
  await dock.getByRole('tab', { name: 'Activity', exact: true }).click()

  // Stopping the waiting worker updates its card; the Bot row stays its Bot Chat state.
  const waitingCard = dock.locator('[data-worker-id="wrk_wait"]')
  await waitingCard.hover()
  await waitingCard.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(waitingCard).toHaveAttribute('data-worker-status', 'stopped')
  await expect(waitingCard.getByText('Stopped')).toBeVisible()
  await expect(waitingCard.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()

  // Opening a finished worker switches to its worktree session tab.
  const doneCard = dock.locator('[data-worker-id="wrk_done"]')
  await doneCard.getByRole('button', { name: /Open worker Fix login/ }).click()
  await expect(page.getByRole('tab', { name: 'Fix login, Running' })).toBeVisible()
  await expect(page.locator('aside[aria-label="Bot sidebar"]')).toHaveCount(0)
})

test('pins worker requests, answers them in Bot chat, and returns to the origin chat', async ({ page, request }) => {
  const createdAt = '2026-12-24T10:00:00.000Z'
  const baseWorker = {
    botHostId: 'hst_e2e',
    botId: 'bot_nova',
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    repoId: 'repo_e2e',
    repoName: 'iCode',
    createdAt,
    updatedAt: createdAt,
  }
  const permissionWorker = {
    ...baseWorker,
    id: 'wrk_perm',
    botChatId: 'ses_bot_nova_home',
    title: 'Fix timeout',
    prompt: 'Fix the session timeout.',
    status: 'waiting',
    waitReason: 'permission',
    worktreeId: 'wt_perm',
    sessionId: 'ses_perm',
    pendingRequest: {
      requestId: 'req_perm',
      kind: 'permission',
      payload: {
        title: 'Run the session tests?',
        description: 'Runs in this worker worktree.',
        command: 'pnpm test --filter session',
        tool: 'Bash',
      },
    },
  }
  const questionWorker = {
    ...baseWorker,
    id: 'wrk_q',
    botChatId: 'ses_bot_nova_home',
    title: 'Refresh API docs for pagination',
    prompt: 'Refresh the audit log API docs.',
    status: 'waiting',
    waitReason: 'question',
    branch: 'icode/audit-docs',
    worktreeId: 'wt_docs',
    sessionId: 'ses_docs',
    pendingRequest: {
      requestId: 'req_docs',
      kind: 'question',
      payload: {
        question: 'Which endpoints should the docs cover?',
        options: [{ label: 'Audit logs only' }, { label: 'All list endpoints' }],
      },
    },
  }
  await resetFixture(request, {
    botWorkers: { bot_nova: [permissionWorker, questionWorker] },
    botHistories: {
      ses_bot_nova_home: {
        turns: [
          {
            turnId: 'trn_evt', state: 'completed',
            prompt: JSON.stringify({
              kind: 'question_answered', workerId: 'wrk_perm', workerTitle: 'Fix timeout',
              question: 'Cover rolling refresh?', answer: 'both paths', actor: 'bot', source: 'task',
            }),
            origin: 'worker_event', originRef: 'wrk_perm',
            startedAt: '2026-12-24T10:01:00.000Z', endedAt: '2026-12-24T10:01:00.000Z',
          },
          {
            turnId: 'trn_req', state: 'completed', prompt: '[Worker needs input] hidden coordinator wake',
            origin: 'worker_request', originRef: 'wrk_perm',
            startedAt: '2026-12-24T10:02:00.000Z', endedAt: '2026-12-24T10:02:00.000Z',
          },
        ],
        items: [{
          ordinal: 1, turnId: 'trn_req', kind: 'message.completed',
          payload: { messageId: 'm_hidden', text: 'Hidden coordinator reply' },
          createdAt: '2026-12-24T10:02:01.000Z', updatedAt: '2026-12-24T10:02:01.000Z',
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
        id: 'wt_docs', repoId: 'repo_e2e', kind: 'managed',
        path: '/home/e2e/worktrees/wt_docs', branch: 'icode/audit-docs',
        baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
        state: 'ready', locked: false, createdAt, updatedAt: createdAt,
      },
      session: {
        id: 'ses_docs', worktreeId: 'wt_docs', title: 'Refresh API docs for pagination', kind: 'chat',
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
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await expect(workspace.locator('[data-chat-session-header]')).toBeVisible()
  await expect(workspace.locator('[data-chat-session-activity]')).toContainText('Idle')

  // Completed question receipts render; coordinator request wakes stay private.
  await expect(page.getByText('Worker question · Fix timeout')).toBeVisible()
  await expect(page.getByText('Cover rolling refresh? Nova answered from your task: both paths')).toBeVisible()
  await expect(page.getByText('Hidden coordinator reply')).toHaveCount(0)
  await expect(page.getByText('[Worker needs input] hidden coordinator wake')).toHaveCount(0)

  // The single chat shows every waiting worker and pins both requests.
  await expect(page.getByRole('button', { name: 'Open worker Fix timeout · Needs permission' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open worker Refresh API docs for pagination · Needs answer' })).toBeVisible()
  const cards = page.locator('.chat-pane:visible .chat-card')
  const permissionCard = cards.filter({ hasText: 'Run the session tests?' })
  await expect(permissionCard).toContainText('Worker approval')
  await expect(permissionCard).toContainText('pnpm test --filter session')
  await expect(permissionCard).toContainText('Nova can deny with a reason, but only you can allow. Allow for session always requires you.')
  await expect(permissionCard.getByRole('button', { name: 'Allow for session' })).toBeVisible()
  const questionCard = cards.filter({ hasText: 'Which endpoints should the docs cover?' })
  await expect(questionCard).toContainText('Worker question')
  await permissionCard.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByText('Run the session tests?')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open worker Fix timeout · Working' })).toBeVisible()
  // Workers turning active or waiting never change the Bot row; it follows the Bot Chat.
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  // A file tab's Home Chat badge also stays the Bot Chat state; the running
  // worker and waiting question request remain in the Bot Chat dock.
  await workspace.getByRole('button', { name: 'Files', exact: true }).click()
  await workspace.locator('aside[aria-label="Bot sidebar"]').getByRole('button', { name: 'plan.md' }).click()
  const homeTab = workspace.getByRole('tab', { name: /Home Chat/ })
  await expect(homeTab).toBeVisible()
  const badge = homeTab.locator('[role="img"]')
  await expect(badge).toHaveAttribute('aria-label', 'Idle')
  await expect(badge).toHaveAttribute('title', 'Idle')
  await homeTab.click()
  await expect(questionCard).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open worker Fix timeout · Working' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open worker Refresh API docs for pagination · Needs answer' })).toBeVisible()
  const afterAllow = await (await request.get('/v1/e2e/state')).json()
  expect(afterAllow.lastWorkerRespond).toMatchObject({ workerId: 'wrk_perm', body: { requestId: 'req_perm', decision: 'allow' } })

  // Activity panel starts hidden and groups the updated worker.
  await page.getByRole('button', { name: 'Activity' }).click()
  const dock = page.locator('aside[aria-label="Bot sidebar"]')
  await expect(dock.locator('[data-worker-id="wrk_perm"]')).toHaveAttribute('data-worker-status', 'running')
  await expect(dock.locator('[data-worker-id="wrk_q"]')).toHaveAttribute('data-worker-status', 'waiting')
  await page.getByRole('button', { name: 'Close side panel' }).click()

  // The pinned question answers from the option list.
  await expect(questionCard.getByRole('radio', { name: /Audit logs only/ }).first()).toBeChecked()
  await questionCard.getByRole('button', { name: 'Submit' }).click()
  await expect(page.getByText('Which endpoints should the docs cover?')).toHaveCount(0)
  const afterAnswer = await (await request.get('/v1/e2e/state')).json()
  expect(afterAnswer.lastWorkerRespond).toMatchObject({
    workerId: 'wrk_q', body: { requestId: 'req_docs', answers: ['Audit logs only'] },
  })

  // Opening the worker is a normal session; the Bot row returns to its one chat.
  await page.getByRole('button', { name: 'Open worker Refresh API docs for pagination · Working' }).click()
  await expect(page.getByRole('tab', { name: /Refresh API docs for pagination/ })).toBeVisible()
  await page.getByRole('button', { name: /^Nova, / }).click()
  await expect(page.locator('.chat-pane:visible')).toBeVisible()
  await expect(page.getByText('Worker question · Refresh API docs for pagination')).toBeVisible()

  // Bot settings persists the coordinator approvals switch.
  await page.getByRole('button', { name: /^Nova, / }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  const approvals = page.getByRole('checkbox')
  await expect(approvals).not.toBeChecked()
  await approvals.check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  const settingsState = await (await request.get('/v1/e2e/state')).json()
  expect(settingsState.bots.find((bot: { id: string }) => bot.id === 'bot_nova').coordinatorApprovals).toBe(true)
})

test('cleans up a finished worker from the dock and the report card', async ({ page, request }) => {
  const createdAt = '2026-12-24T10:00:00.000Z'
  const doneWorker = {
    botHostId: 'hst_e2e',
    botId: 'bot_nova',
    botChatId: 'ses_bot_nova_home',
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    repoId: 'repo_e2e',
    repoName: 'iCode',
    id: 'wrk_done',
    title: 'Fix login',
    prompt: 'Fix the login redirect.',
    status: 'completed',
    worktreeId: 'wt_done',
    worktreePath: '/home/e2e/worktrees/wt_done',
    branch: 'icode/wt_done',
    sessionId: 'ses_done',
    report: 'Changed the redirect and added a test.',
    createdAt,
    updatedAt: '2026-12-24T10:08:32.000Z',
    endedAt: '2026-12-24T10:08:32.000Z',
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
    'Use `$ICODE_CLI_COMMAND worker read wrk_done` for details.',
  ].join('\n')
  await resetFixture(request, {
    botWorkers: { bot_nova: [doneWorker] },
    botHistories: {
      ses_bot_nova_home: {
        turns: [{
          turnId: 'trn_wake', state: 'completed', prompt: workerPrompt,
          origin: 'worker', originRef: 'wrk_done',
          startedAt: '2026-12-24T10:08:33.000Z', endedAt: '2026-12-24T10:08:35.000Z',
        }],
        items: [],
        requests: [],
      },
    },
    workerNav: {
      repo: {
        id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
        defaultBranch: 'main', available: true, createdAt, updatedAt: createdAt,
      },
      worktree: {
        id: 'wt_done', repoId: 'repo_e2e', kind: 'managed',
        path: '/home/e2e/worktrees/wt_done', branch: 'icode/wt_done',
        baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
        state: 'ready', locked: false, createdAt, updatedAt: createdAt,
      },
      session: {
        id: 'ses_done', worktreeId: 'wt_done', title: 'Fix login', kind: 'chat',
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
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const card = page.locator('.chat-worker-report')
  await expect(card.getByRole('button', { name: 'Clean up…' })).toBeVisible()

  await page.getByRole('button', { name: 'Activity' }).click()
  const dock = page.locator('aside[aria-label="Bot sidebar"]')
  const row = dock.locator('[data-worker-id="wrk_done"]')
  await row.hover()
  await row.getByRole('button', { name: 'Clean up…', exact: true }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Clean up worker' })).toBeVisible()
  await expect(dialog).toContainText('Fix login · iCode')
  await expect(dialog).toContainText('Sessions')
  const branchBox = dialog.getByRole('checkbox')
  await expect(branchBox).not.toBeChecked()
  await expect(dialog).toContainText('Delete the branch too')
  await branchBox.check()
  await dialog.getByRole('button', { name: 'Clean up', exact: true }).click()

  await expect(dialog).toHaveCount(0)
  await expect(row.getByText('Cleaned up')).toBeVisible()
  await expect(row.getByRole('button', { name: /Open worker Fix login/ })).toBeDisabled()
  await row.hover()
  await expect(row.getByRole('button', { name: 'Clean up…' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Clean up…' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Open worker' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Review changes' })).toHaveCount(0)

  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.lastWorkerCleanup).toMatchObject({
    workerId: 'wrk_done',
    body: { deleteBranch: true },
  })
  const cleaned = state.workers.bot_nova.find((entry: { id: string }) => entry.id === 'wrk_done')
  expect(cleaned.cleanedAt).toBeTruthy()
})

test('opens worker changes review from the worker report card', async ({ page, request }) => {
  const createdAt = '2026-12-24T10:00:00.000Z'
  const doneWorker = {
    botHostId: 'hst_e2e',
    botId: 'bot_nova',
    botChatId: 'ses_bot_nova_home',
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    repoId: 'repo_e2e',
    repoName: 'iCode',
    id: 'wrk_done',
    title: 'Fix login',
    prompt: 'Fix the login redirect.',
    status: 'completed',
    worktreeId: 'wt_done',
    worktreePath: '/home/e2e/worktrees/wt_done',
    branch: 'icode/wt_done',
    sessionId: 'ses_done',
    report: 'Changed the redirect and added a test.',
    filesChanged: 2,
    additions: 86,
    deletions: 12,
    createdAt,
    updatedAt: '2026-12-24T10:08:32.000Z',
    endedAt: '2026-12-24T10:08:32.000Z',
  }
  const workerPrompt = [
    '[Worker report]',
    'Worker: wrk_done — Fix login',
    'Repo: hst_e2e/iCode · branch icode/wt_done',
    'Worktree: /home/e2e/worktrees/wt_done',
    'Status: completed',
    'Duration: 8m 32s',
    'Changes: 2 files +86 -12',
    '',
    'Changed the redirect and added a test.',
    '',
    'Use `$ICODE_CLI_COMMAND worker read wrk_done` for details.',
  ].join('\n')
  await resetFixture(request, {
    botWorkers: { bot_nova: [doneWorker] },
    botHistories: {
      ses_bot_nova_home: {
        turns: [{
          turnId: 'trn_wake', state: 'completed', prompt: workerPrompt,
          origin: 'worker', originRef: 'wrk_done',
          startedAt: '2026-12-24T10:08:33.000Z', endedAt: '2026-12-24T10:08:35.000Z',
        }],
        items: [],
        requests: [],
      },
    },
    workerNav: {
      repo: {
        id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
        defaultBranch: 'main', available: true, createdAt, updatedAt: createdAt,
      },
      worktree: {
        id: 'wt_done', repoId: 'repo_e2e', kind: 'managed',
        path: '/home/e2e/worktrees/wt_done', branch: 'icode/wt_done',
        baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
        state: 'ready', locked: false, createdAt, updatedAt: createdAt,
      },
      session: {
        id: 'ses_done', worktreeId: 'wt_done', title: 'Fix login', kind: 'chat',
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
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const card = page.locator('.chat-worker-report')
  await expect(card).toBeVisible()
  await expect(card).toContainText('8m 32s')
  await expect(card).toContainText('2 files changed')
  await expect(card).toContainText('+86')
  await expect(card).toContainText('−12')
  await card.getByRole('button', { name: 'Review changes' }).click()
  await expect(page.getByRole('tab', { name: /Fix login/ })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'All changes' })).toBeVisible()
  await expect(page.getByRole('tabpanel', { name: 'All changes' })).toBeVisible()
  await expect(page.getByText('src/auth/session.ts').first()).toBeVisible()
})

test('browses Bot workspace files, opens file tabs and links chat paths', async ({ page, request }) => {
  await resetFixture(request, {
    botHistories: {
      ses_bot_nova_home: {
        turns: [{
          turnId: 'trn_files',
          state: 'completed',
          prompt: 'Write the rollout notes',
          startedAt: '2026-01-01T00:00:00.000Z',
          endedAt: '2026-01-01T00:00:02.000Z',
        }],
        items: [{
          ordinal: 1,
          turnId: 'trn_files',
          kind: 'message.completed',
          payload: {
            messageId: 'm_files',
            text: 'I wrote the notes to `notes/audit-pagination-rollout.md`. Do not open [secret](../../etc/passwd).',
          },
          createdAt: '2026-01-01T00:00:01.000Z',
          updatedAt: '2026-01-01T00:00:01.000Z',
        }],
        requests: [],
      },
    },
  })
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await expect(workspace.getByRole('tablist')).toHaveCount(0)

  // The header Files button opens the side dock on its Files tab.
  await workspace.getByRole('button', { name: 'Files', exact: true }).click()
  const dock = workspace.locator('aside[aria-label="Bot sidebar"]')
  await expect(dock).toBeVisible()
  await expect(dock.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(dock.getByText('notes', { exact: true })).toBeVisible()
  await expect(dock.getByText('plan.md', { exact: true })).toBeVisible()

  // Expanding a folder lists its files; clicking one opens a file tab and viewer.
  await dock.getByRole('button', { name: 'notes', exact: true }).click()
  await expect(dock.getByText('audit-pagination-rollout.md')).toBeVisible()
  await dock.getByRole('button', { name: 'audit-pagination-rollout.md' }).click()
  await expect(workspace.getByRole('tab', { name: 'Home Chat' })).toBeVisible()
  await expect(workspace.getByRole('tab', { name: 'audit-pagination-rollout.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('heading', { name: 'Rollout' })).toBeVisible()
  await expect(dock.getByRole('button', { name: 'audit-pagination-rollout.md' })).toHaveAttribute('aria-current', 'true')

  // Relative Markdown links open another workspace file tab.
  await workspace.getByRole('link', { name: 'checklist' }).click()
  await expect(workspace.getByRole('tab', { name: 'checklist.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('heading', { name: 'Checklist' })).toBeVisible()

  // Home Chat brings the chat back; its inline workspace path opens the file again.
  await workspace.getByRole('tab', { name: 'Home Chat' }).click()
  await expect(workspace.getByText('I wrote the notes to')).toBeVisible()
  const chatLink = workspace.locator('.chat-file-link')
  await expect(chatLink).toHaveText('notes/audit-pagination-rollout.md')
  await chatLink.click()
  await expect(workspace.getByRole('tab', { name: 'audit-pagination-rollout.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('heading', { name: 'Rollout' })).toBeVisible()

  // A relative link escaping the workspace is refused.
  await workspace.getByRole('tab', { name: 'Home Chat' }).click()
  await workspace.getByRole('link', { name: 'secret' }).click()
  await expect(workspace.getByText('../../etc/passwd isn’t in this bot’s workspace.')).toBeVisible()
  await expect(workspace.getByRole('tab', { name: 'audit-pagination-rollout.md' })).toHaveAttribute('aria-selected', 'false')

  // Closing the last file tab returns to chat and hides the tab strip.
  const rolloutTab = workspace.getByRole('tab', { name: 'audit-pagination-rollout.md' })
  await rolloutTab.hover()
  await rolloutTab.getByRole('button', { name: 'Close audit-pagination-rollout.md' }).click()
  await workspace.getByRole('tab', { name: 'checklist.md' }).hover()
  await workspace.getByRole('tab', { name: 'checklist.md' })
    .getByRole('button', { name: 'Close checklist.md' }).click()
  await expect(workspace.getByRole('tab', { name: 'Home Chat' })).toHaveCount(0)
  await expect(workspace.getByText('I wrote the notes to')).toBeVisible()

  // The Activity tab switches the same dock without losing the Files tree.
  await dock.getByRole('tab', { name: 'Activity', exact: true }).click()
  await expect(dock.getByText('No workers yet')).toBeVisible()
  await dock.getByRole('tab', { name: 'Files', exact: true }).click()
  await expect(dock.getByText('audit-pagination-rollout.md')).toBeVisible()
})

test('pastes an image into the Bot home chat and keeps it after reload', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await expect(workspace.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  const textarea = page.locator('.chat-pane:visible textarea')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const pasteIntoBotChat = async (name: string) => {
    await textarea.evaluate((target, { name, data }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], name, { type: 'image/png' }))
      target.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true, cancelable: true, clipboardData: transfer,
      }))
    }, { name, data: png.toString('base64') })
  }

  await pasteIntoBotChat('bot-shot.png')
  await expect(page.locator('.chat-composer .chat-attachment-image img[alt="bot-shot.png"]')).toHaveCount(1)
  await expect(page.locator('.chat-composer .chat-attachment-image img[alt="bot-shot.png"]').first()).toBeVisible()
  await textarea.fill('What is in this screenshot?')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.chat-composer .chat-attachment-image')).toHaveCount(0)
  const userRow = page.locator('.chat-user', { hasText: 'What is in this screenshot?' })
  await expect(userRow.locator('.chat-row-attachment-image img[alt="bot-shot.png"]')).toBeVisible()
  expect(await userRow.locator('img[alt="bot-shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)

  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const reloadedRow = page.locator('.chat-user', { hasText: 'What is in this screenshot?' })
  await expect(reloadedRow.locator('.chat-row-attachment-image img[alt="bot-shot.png"]')).toBeVisible()
  expect(await reloadedRow.locator('img[alt="bot-shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
})

test('pastes an image into a fresh Bot conversation', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menu').getByRole('menuitem', { name: 'Start fresh…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Start fresh' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const freshTextarea = page.locator('.chat-pane:visible textarea')
  await freshTextarea.evaluate((target, { data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'fresh-shot.png', { type: 'image/png' }))
    target.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }))
  }, { data: png.toString('base64') })
  await expect(page.locator('.chat-composer .chat-attachment-image img[alt="fresh-shot.png"]')).toHaveCount(1)
  await expect(page.locator('.chat-composer .chat-attachment-image img[alt="fresh-shot.png"]').first()).toBeVisible()
  await freshTextarea.fill('Check this screenshot')
  await page.getByRole('button', { name: 'Send' }).click()
  const userRow = page.locator('.chat-user', { hasText: 'Check this screenshot' })
  await expect(userRow.locator('.chat-row-attachment-image img[alt="fresh-shot.png"]')).toBeVisible()
  expect(await userRow.locator('img[alt="fresh-shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
})

test('keeps Bots visible while Projects scrolls and lets the split resize', async ({ page, request }) => {
  const bots = Array.from({ length: 12 }, (_, index) => ({
    id: `bot_lab_${index + 1}`,
    name: `Lab ${index + 1}`,
    role: 'Researcher',
    avatarShape: 'orb',
    avatarColor: 'ink',
    harness: 'claude',
    providerId: '',
    permissionMode: 'ask',
    model: '',
    instructions: '',
    workspacePath: `/home/e2e/.icode/bots/bot_lab_${index + 1}`,
    workspaceManaged: true,
    coordinatorApprovals: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  const repos = Array.from({ length: 24 }, (_, index) => ({
    id: `repo_lab_${index + 1}`,
    name: `project-${String(index + 1).padStart(2, '0')}`,
    path: `/home/e2e/projects/project-${index + 1}`,
    defaultBranch: 'main',
    available: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, { bots, repos })
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  const botsSection = page.locator('[data-sidebar-bots-section]')
  const botsScroll = page.locator('[data-sidebar-bots-scroll]')
  const projectsScroll = page.locator('[data-sidebar-projects-scroll]')
  await expect(botsSection).toBeVisible()
  await expect(page.getByRole('button', { name: 'Lab 1, Idle' })).toBeVisible()

  // The Bots list is capped and scrolls on its own when there are many rows.
  const sizes = await botsScroll.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
  }))
  expect(sizes.scrollHeight).toBeGreaterThan(sizes.clientHeight)
  const beforeTop = (await botsSection.boundingBox())?.y ?? 0

  // Scrolling Projects does not move the Bots section away.
  await projectsScroll.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(page.getByRole('button', { name: 'Lab 1, Idle' })).toBeVisible()
  expect((await botsSection.boundingBox())?.y ?? 0).toBeCloseTo(beforeTop, 0)
  expect(await projectsScroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)

  // Bots scroll internally to reveal later rows.
  await botsScroll.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(page.getByRole('button', { name: 'Lab 12, Idle' })).toBeVisible()
  await expect(botsSection.getByText('Bots', { exact: true })).toBeVisible()

  // Keyboard resizing grows the section; double-click returns to auto height.
  const handle = page.locator('[data-sidebar-bots-resize-handle]')
  const initialHeight = (await botsSection.boundingBox())?.height ?? 0
  await handle.focus()
  await page.keyboard.press('ArrowDown')
  const grownHeight = (await botsSection.boundingBox())?.height ?? 0
  expect(grownHeight).toBeGreaterThan(initialHeight)
  await handle.dblclick()
  const resetHeight = (await botsSection.boundingBox())?.height ?? 0
  expect(resetHeight).toBeLessThan(grownHeight)
})


test('renders prompt sprites, picks sprite + accent in the flat picker, and syncs rows, header and new bots', async ({ page }) => {
  await gotoBotWorkbench(page)

  // Seeded legacy bots (no avatarSprite/avatarAccent from the fixture host) map
  // deterministically by name: Nova → glob/plum, Forge → hash/terracotta.
  const novaRow = page.getByRole('button', { name: 'Nova, Idle' })
  const novaAvatar = novaRow.locator('.bot-avatar')
  await expect(novaAvatar).toHaveAttribute('data-sprite', 'glob')
  await expect(novaAvatar).toHaveAttribute('data-accent', 'plum')
  await expect(novaAvatar).toHaveAttribute('data-variant', 'compact')
  const forgeAvatar = page.getByRole('button', { name: 'Forge, Stopped' }).locator('.bot-avatar')
  await expect(forgeAvatar).toHaveAttribute('data-sprite', 'hash')
  // Stopped keeps the sprite fully readable: no state class, opacity 1, no printed status word.
  await expect(forgeAvatar).not.toHaveClass(/is-(stopped|working|needs|idle)/)
  expect(await forgeAvatar.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  const forgeRow = page.getByRole('button', { name: 'Forge, Stopped' })
  await expect(forgeRow).not.toContainText('Stopped')
  await expect(forgeRow.locator('.bot-avatar-status')).toHaveCount(0)
  await expect(forgeRow.locator('.bot-row-meta')).toContainText('Builder · E2E Desktop')

  // Bot settings: 112px full preview, 12 sprite radios + 6 accent radios, flat picker.
  await novaRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()
  const picker = page.locator('.bot-avatar-picker')
  const preview = picker.locator('.bot-avatar-picker-preview-art')
  await expect(preview).toHaveAttribute('data-variant', 'full')
  await expect(preview).toHaveAttribute('data-sprite', 'glob')
  expect(await preview.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(112)
  expect(await picker.getByRole('radio').count()).toBe(18)
  await expect(picker.locator('[role="dialog"], [role="listbox"]')).toHaveCount(0)

  await picker.getByRole('radio', { name: 'At sign' }).click()
  await expect(preview).toHaveAttribute('data-sprite', 'at')
  await picker.getByRole('radio', { name: 'Rosewood' }).click()
  await expect(preview).toHaveAttribute('data-accent', 'rosewood')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  const settingsHeaderAvatar = page.locator('section[aria-label="Bot settings"] header .bot-avatar')
  await expect(settingsHeaderAvatar).toHaveAttribute('data-sprite', 'at')
  await expect(settingsHeaderAvatar).toHaveAttribute('data-variant', 'full')

  await page.getByRole('button', { name: 'Back to chat' }).click()
  await expect(novaRow.locator('.bot-avatar')).toHaveAttribute('data-sprite', 'at')
  await expect(novaRow.locator('.bot-avatar')).toHaveAttribute('data-accent', 'rosewood')
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  const workspaceHeaderAvatar = workspace.locator('header').first().locator('.bot-avatar')
  await expect(workspaceHeaderAvatar).toHaveAttribute('data-sprite', 'at')
  await expect(workspaceHeaderAvatar).toHaveAttribute('data-variant', 'compact')

  // New bot: pick an explicit sprite/accent and verify the row syncs.
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New bot' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByPlaceholder('e.g. Nova').fill('Relay')
  const dialogPicker = dialog.locator('.bot-avatar-picker')
  await dialogPicker.getByRole('radio', { name: 'Percent' }).click()
  await dialogPicker.getByRole('radio', { name: 'Slate' }).click()
  await expect(dialogPicker.locator('.bot-avatar-picker-preview-art')).toHaveAttribute('data-sprite', 'percent')
  await expect(dialogPicker.locator('.bot-avatar-picker-preview-art')).toHaveAttribute('data-accent', 'slate')
  await dialog.getByRole('button', { name: 'Create bot' }).click()
  await expect(dialog).toHaveCount(0)
  const relayRow = page.getByRole('button', { name: 'Relay, Idle' })
  await expect(relayRow.locator('.bot-avatar')).toHaveAttribute('data-sprite', 'percent')
  await expect(relayRow.locator('.bot-avatar')).toHaveAttribute('data-accent', 'slate')
  await relayRow.click()
  await expect(workspace.locator('header').first().locator('.bot-avatar')).toHaveAttribute('data-sprite', 'percent')
})

test('restores Bot workspace file tabs, active file and side panel after leaving, reloading and closing all tabs', async ({ page }) => {
  await gotoBotWorkbench(page)
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await workspace.getByRole('button', { name: 'Files', exact: true }).click()
  const dock = workspace.locator('aside[aria-label="Bot sidebar"]')
  await expect(dock.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true')
  await dock.getByRole('button', { name: 'notes', exact: true }).click()
  await dock.getByRole('button', { name: 'audit-pagination-rollout.md' }).click()
  const tabs = workspace.getByRole('tablist', { name: 'Bot workspace tabs' })
  await expect(tabs.getByRole('tab')).toHaveText(['Home Chat', 'audit-pagination-rollout.md'])
  await expect(tabs.getByRole('tab', { name: 'audit-pagination-rollout.md' })).toHaveAttribute('aria-selected', 'true')
  await workspace.getByRole('link', { name: 'checklist' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Home Chat', 'audit-pagination-rollout.md', 'checklist.md'])
  await expect(tabs.getByRole('tab', { name: 'checklist.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('heading', { name: 'Checklist' })).toBeVisible()

  // Switch the dock to Activity, leave to another bot and return.
  await workspace.getByRole('button', { name: 'Activity', exact: true }).click()
  await expect(dock.getByRole('tab', { name: 'Activity', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Patch, Idle' }).click()
  await expect(page.locator('section[aria-label="Bot workspace"] header').first()).toContainText('Patch')
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const restored = page.locator('section[aria-label="Bot workspace"]')
  const restoredTabs = restored.getByRole('tablist', { name: 'Bot workspace tabs' })
  await expect(restoredTabs.getByRole('tab')).toHaveText(['Home Chat', 'audit-pagination-rollout.md', 'checklist.md'])
  await expect(restoredTabs.getByRole('tab', { name: 'checklist.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(restored.getByRole('heading', { name: 'Checklist' })).toBeVisible()
  const restoredDock = restored.locator('aside[aria-label="Bot sidebar"]')
  await expect(restoredDock.getByRole('tab', { name: 'Activity', exact: true })).toHaveAttribute('aria-selected', 'true')

  // Close an inactive tab, return to Home Chat, leave and return: both persist.
  await restoredTabs.getByRole('tab', { name: 'audit-pagination-rollout.md' }).hover()
  await restoredTabs.getByRole('button', { name: 'Close audit-pagination-rollout.md' }).click()
  await expect(restoredTabs.getByRole('tab')).toHaveText(['Home Chat', 'checklist.md'])
  await restoredTabs.getByRole('tab', { name: 'Home Chat' }).click()
  await expect(restoredTabs.getByRole('tab', { name: 'Home Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(restored.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await page.getByRole('button', { name: 'Patch, Idle' }).click()
  await expect(page.locator('section[aria-label="Bot workspace"] header').first()).toContainText('Patch')
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const afterChat = page.locator('section[aria-label="Bot workspace"]')
  const afterChatTabs = afterChat.getByRole('tablist', { name: 'Bot workspace tabs' })
  await expect(afterChatTabs.getByRole('tab')).toHaveText(['Home Chat', 'checklist.md'])
  await expect(afterChatTabs.getByRole('tab', { name: 'Home Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(afterChat.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(
    afterChat.locator('aside[aria-label="Bot sidebar"]').getByRole('tab', { name: 'Activity', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')

  // Reload the app; entering Nova restores the same state from localStorage.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const reloaded = page.locator('section[aria-label="Bot workspace"]')
  const reloadedTabs = reloaded.getByRole('tablist', { name: 'Bot workspace tabs' })
  await expect(reloadedTabs.getByRole('tab')).toHaveText(['Home Chat', 'checklist.md'])
  await expect(reloadedTabs.getByRole('tab', { name: 'Home Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(reloaded.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(
    reloaded.locator('aside[aria-label="Bot sidebar"]').getByRole('tab', { name: 'Activity', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')

  // Closing the last tab persists an empty tab list across another reload.
  await reloadedTabs.getByRole('tab', { name: 'checklist.md' }).hover()
  await reloadedTabs.getByRole('button', { name: 'Close checklist.md' }).click()
  await expect(reloaded.getByRole('tablist', { name: 'Bot workspace tabs' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  const afterCloseAll = page.locator('section[aria-label="Bot workspace"]')
  await expect(afterCloseAll.getByRole('tablist', { name: 'Bot workspace tabs' })).toHaveCount(0)
  await expect(afterCloseAll.getByRole('heading', { name: 'What should Nova work on?' })).toBeVisible()
  await expect(
    afterCloseAll.locator('aside[aria-label="Bot sidebar"]').getByRole('tab', { name: 'Activity', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
})
