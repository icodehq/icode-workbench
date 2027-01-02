import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { HOST_ID, SESSION_ID, baseSession, composer, emit, gotoChat, resetFixture, send } from './helpers'

const STAMP = '2026-01-01T00:00:00.000Z'
const STAMP_END = '2026-01-01T00:00:03.000Z'

async function gotoBotWorkbench(page: Page, novaStatus = 'Idle'): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: `Nova, ${novaStatus}` })).toBeVisible()
}

async function openBotWorkspace(page: Page, novaStatus = 'Idle'): Promise<Locator> {
  await gotoBotWorkbench(page, novaStatus)
  await page.getByRole('button', { name: `Nova, ${novaStatus}` }).click()
  const workspace = page.locator('section[aria-label="Bot workspace"]')
  await expect(workspace).toBeVisible()
  await expect(page.locator('.chat-pane')).toBeVisible()
  return workspace
}

async function resetWorktreeFixture(
  request: APIRequestContext,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await resetFixture(request, {
    repos: [{
      id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
      defaultBranch: 'main', available: true, createdAt: STAMP, updatedAt: STAMP,
    }],
    worktrees: [{
      id: 'wt_e2e', repoId: 'repo_e2e', kind: 'primary',
      path: '/home/e2e/worktrees/wt_e2e', branch: 'feature/chat-ui',
      baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
      state: 'ready', locked: false, createdAt: STAMP, updatedAt: STAMP,
    }],
    session: { ...baseSession, worktreeId: 'wt_e2e', title: 'Polish chat' },
    turns: [{
      turnId: 'trn_ui', state: 'completed', prompt: 'Update session header',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_ui', kind: 'message.completed',
        payload: { messageId: 'm_ui', text: 'Updated the chat surface.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_ui', kind: 'file.changed',
        payload: {
          toolCallId: 'file_ui', path: 'src/chat.ts', diff: '-old\n+new',
          additions: 1, deletions: 1,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
    ...overrides,
  })
}

async function openWorktreeChat(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  const sessionRow = page.getByRole('treeitem').filter({ hasText: 'Polish chat' })
  await expect(sessionRow).toBeVisible()
  await sessionRow.click()
  await expect(page.locator('.chat-pane')).toBeVisible()
  await expect(page.locator('.chat-pane')).not.toContainText('Loading chat…')
}

async function botHistoriesWithTurn(): Promise<Record<string, unknown>> {
  return {
    ses_bot_nova_home: {
      turns: [{
        turnId: 'trn_bot', state: 'completed', prompt: 'Summarize status',
        startedAt: STAMP, endedAt: STAMP_END,
      }],
      items: [
        {
          ordinal: 1, turnId: 'trn_bot', kind: 'message.completed',
          payload: { messageId: 'm_bot', text: 'Everything is on track.' },
          createdAt: STAMP, updatedAt: STAMP,
        },
        {
          ordinal: 2, turnId: 'trn_bot', kind: 'file.changed',
          payload: { toolCallId: 'f_bot', path: 'notes/plan.md', diff: '-a\n+b', additions: 1, deletions: 1 },
          createdAt: STAMP, updatedAt: STAMP,
        },
      ],
      requests: [],
    },
  }
}

function fileChangedItems(count: number, turnId: string) {
  return Array.from({ length: count }, (_, index) => ({
    ordinal: index + 1,
    turnId,
    kind: 'file.changed',
    payload: {
      toolCallId: `file_${String(index)}`,
      path: `src/file-${String(index)}.ts`,
      changeKind: index === 0 ? 'added' : index === 1 ? 'deleted' : 'edited',
      diff: `-old${String(index)}\n+new${String(index)}`,
      additions: 1,
      deletions: 1,
    },
    createdAt: STAMP,
    updatedAt: STAMP,
  }))
}

const WORKER_BASE = {
  botHostId: HOST_ID,
  botId: 'bot_nova',
  botChatId: 'ses_bot_nova_home',
  hostId: HOST_ID,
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
  createdAt: STAMP,
  updatedAt: STAMP,
}

const WORKER_NAV = {
  repo: {
    id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
    defaultBranch: 'main', available: true, createdAt: STAMP, updatedAt: STAMP,
  },
  worktree: {
    id: 'wt_worker', repoId: 'repo_e2e', kind: 'managed',
    path: '/home/e2e/worktrees/wt_worker', branch: 'icode/wt_worker',
    baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
    state: 'ready', locked: false, createdAt: STAMP, updatedAt: STAMP,
  },
  session: {
    id: 'ses_worker', worktreeId: 'wt_worker', title: 'Fix login', kind: 'chat',
    harness: 'claude', providerId: '', permissionMode: 'ask', state: 'live',
    exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: STAMP, updatedAt: STAMP,
    activity: {
      state: 'idle', toolName: null, unread: false, outcome: null,
      since: 1766560000000, source: 'chat', prompt: null, message: null,
      attentionKind: null, subagents: [],
    },
  },
}

test('[C01] Worktree Chat and Bot Chat share one Session chat surface', async ({ page, request }) => {
  await resetFixture(request, {
    items: [
      {
        ordinal: 1, turnId: 'trn_default', kind: 'reasoning.completed',
        payload: { reasoningId: 'r_c01', text: 'Checked the shared surface' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_default', kind: 'message.completed',
        payload: { messageId: 'm_default', text: 'All tests pass.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
  })
  await gotoChat(page)
  const worktreeContracts = await page.locator('.chat-pane').evaluate((pane) => ({
    header: pane.querySelectorAll('[data-chat-session-header]').length,
    transcript: pane.querySelectorAll('.chat-transcript').length,
    dock: pane.querySelectorAll('.chat-dock, .chat-task-dock, .chat-request-dock').length,
    composer: pane.querySelectorAll('.chat-composer-card').length,
    fold: pane.querySelectorAll('.chat-turn-fold').length,
  }))
  expect(worktreeContracts).toMatchObject({ header: 1, transcript: 1, composer: 1, fold: 1 })

  await resetFixture(request, { botHistories: await botHistoriesWithTurn() })
  await openBotWorkspace(page)
  const botContracts = await page.locator('.chat-pane').evaluate((pane) => ({
    header: pane.querySelectorAll('[data-chat-session-header]').length,
    transcript: pane.querySelectorAll('.chat-transcript').length,
    composer: pane.querySelectorAll('.chat-composer-card').length,
    turnDiff: pane.querySelectorAll('.chat-turn-diff').length,
  }))
  expect(botContracts).toMatchObject({ header: 1, transcript: 1, composer: 1, turnDiff: 1 })
  await expect(page.locator('.chat-pane .chat-turn-diff')).toContainText('notes/plan.md')
})

test('[C02] Session header stays inside Chat while Bot container identity stays outside', async ({ page, request }) => {
  await resetFixture(request, { botHistories: await botHistoriesWithTurn() })
  const workspace = await openBotWorkspace(page)
  const botHeader = workspace.locator(':scope > section > header').first()
  await expect(botHeader).toContainText('Nova')
  await expect(botHeader.getByRole('button', { name: 'Files' })).toBeVisible()
  await expect(botHeader.getByRole('button', { name: 'Activity' })).toBeVisible()
  await expect(botHeader.locator('[data-chat-session-header], [data-chat-session-activity]')).toHaveCount(0)

  const sessionHeader = page.locator('.chat-pane [data-chat-session-header]')
  await expect(sessionHeader).toBeVisible()
  await expect(sessionHeader.locator('.chat-session-title')).toHaveText('Home Chat')
  await expect(sessionHeader.locator('[data-chat-session-activity]')).toBeVisible()
  await expect(page.locator('.chat-pane')).toContainText('Everything is on track.')
})

test('[C03] Turn shows prompt, Working status, elapsed time and a single Stop control', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('run the checks')
  await box.press('Enter')

  const user = page.locator('.chat-user').filter({ hasText: 'run the checks' })
  await expect(user).toBeVisible()
  const status = page.locator('.chat-turn-status')
  await expect(status).toBeVisible()
  await expect(status.locator('.chat-live-line')).toContainText('Working')
  await expect(status.locator('.chat-live-line-time')).toHaveText(/\d+s/)
  await expect(status.locator('button[aria-label="Stop"]')).toHaveCount(1)
  await expect(page.locator('.chat-composer-card button[aria-label="Stop"]')).toHaveCount(0)

  await status.locator('button[aria-label="Stop"]').click()
  await expect(page.getByText('Turn stopped')).toBeVisible()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.turns.find((turn: { prompt: string }) => turn.prompt === 'run the checks')?.state
  }).toBe('cancelled')
})

test('[C04] [I01] Completed turn folds work behind Worked for and toggles open', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_fold', state: 'completed', prompt: 'Investigate',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_fold', kind: 'reasoning.completed',
        payload: { reasoningId: 'r1', text: 'Checked the call sites', durationMs: 1_200 },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_fold', kind: 'tool.completed',
        payload: { toolCallId: 't1', name: 'Read', path: 'src/app.ts', output: 'export {}' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 3, turnId: 'trn_fold', kind: 'message.completed',
        payload: { messageId: 'm_fold', text: 'Found the cause.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const fold = page.locator('.chat-turn-fold')
  const toggle = fold.locator('> .chat-disclosure-summary')
  await expect(toggle).toContainText('Worked for 3s')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.chat-work')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(fold).toHaveClass(/is-open/)
  await expect(fold.locator('> .chat-disclosure-summary .chat-disclosure-chevron')).toBeVisible()
  await expect(page.locator('.chat-work')).toHaveCount(1)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.chat-work')).toHaveCount(0)
})

test('[C05] Items render assistant, reasoning, tool call and result in order with states', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [
      {
        turnId: 'trn_items_done', state: 'completed', prompt: 'Inspect files',
        startedAt: STAMP, endedAt: STAMP_END,
      },
      {
        turnId: 'trn_items_live', state: 'streaming', prompt: 'Run the suite',
        startedAt: new Date().toISOString(),
      },
    ],
    items: [
      {
        ordinal: 1, turnId: 'trn_items_done', kind: 'reasoning.completed',
        payload: { reasoningId: 'r_items', text: 'Read the config first' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_items_done', kind: 'tool.completed',
        payload: { toolCallId: 't_read', name: 'Read', path: 'README.md', output: 'fixture' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 3, turnId: 'trn_items_done', kind: 'message.completed',
        payload: { messageId: 'm_items', text: 'The config is valid.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 4, turnId: 'trn_items_live', kind: 'tool.started',
        payload: { toolCallId: 't_live', name: 'Bash', command: 'pnpm test' },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const userRows = page.locator('.chat-user')
  await expect(userRows.nth(0)).toContainText('Inspect files')
  await expect(userRows.nth(1)).toContainText('Run the suite')

  // Completed turn work is folded, newest answer stays visible.
  const fold = page.locator('.chat-turn-fold').first()
  await fold.locator('> .chat-disclosure-summary').click()
  await expect(fold.locator('.chat-work > .chat-disclosure-summary')).toContainText('Read 1 file · 1 thought')
  await fold.locator('.chat-work > .chat-disclosure-summary').click()
  const reasoning = fold.locator('.chat-reasoning')
  await expect(reasoning).toBeVisible()
  await reasoning.locator('.chat-disclosure-summary').click()
  await expect(reasoning).toContainText('Read the config first')
  const tool = fold.locator('.chat-tool')
  await expect(tool).toContainText('README.md')
  await tool.locator('.chat-disclosure-summary').click()
  await expect(tool).toContainText('fixture')
  await expect(page.getByText('The config is valid.')).toBeVisible()

  // Running tool in the active turn is visible as a running tool group.
  const liveTools = page.locator('.chat-tools')
  await expect(liveTools).toBeVisible()
  await expect(liveTools).toContainText('Running 1 command')
  await liveTools.locator('.chat-disclosure-summary').click()
  await expect(liveTools).toContainText('pnpm test')
})

test('[C06] [I02] Active edit diff card is collapsed by default and toggles diff lines', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_edit_live', state: 'streaming', prompt: 'Edit a file',
      startedAt: new Date().toISOString(),
    }],
    items: [{
      ordinal: 1, turnId: 'trn_edit_live', kind: 'file.changed',
      payload: {
        toolCallId: 'file_live', path: 'src/a.ts', changeKind: 'edited',
        diff: '-old line\n+new line', additions: 1, deletions: 1,
      },
      createdAt: STAMP, updatedAt: STAMP,
    }],
    requests: [],
  })
  await gotoChat(page)
  const card = page.locator('.chat-file')
  const toggle = card.locator('.chat-file-head')
  await expect(card).toContainText('Edited')
  await expect(card).toContainText('src/a.ts')
  await expect(card).toContainText('+1')
  await expect(card).toContainText('−1')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(card.locator('.chat-diff')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(card).toHaveClass(/is-open/)
  await expect(card.locator('.chat-diff-line.add')).toContainText('new line')
  await expect(card.locator('.chat-diff-line.del')).toContainText('old line')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(card.locator('.chat-diff')).toHaveCount(0)
})

test('[C07] [I03] Completed turns roll up file diffs with per-file expand and Show more', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_files', state: 'completed', prompt: 'Edit six files',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: fileChangedItems(6, 'trn_files'),
    requests: [],
  })
  await gotoChat(page)
  const rollup = page.locator('.chat-turn-diff')
  await expect(rollup.locator('.chat-turn-diff-count')).toHaveText('6 changed files')
  await expect(rollup.locator('.chat-turn-diff-head .chat-diff-stats')).toContainText('+6')
  await expect(rollup.locator('.chat-turn-diff-head .chat-diff-stats')).toContainText('−6')
  await expect(rollup.locator('.chat-turn-diff-file')).toHaveCount(5)

  const first = rollup.locator('.chat-turn-diff-file').nth(0)
  await expect(rollup.locator('.chat-turn-diff-file').nth(0)).toContainText('Added')
  await expect(rollup.locator('.chat-turn-diff-file').nth(1)).toContainText('Deleted')
  await expect(rollup.locator('.chat-turn-diff-file').nth(2)).toContainText('Edited')
  const firstToggle = first.locator('.chat-turn-diff-row')
  await expect(firstToggle).toHaveAttribute('aria-expanded', 'false')
  await firstToggle.click()
  await expect(firstToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(first.locator('.chat-diff-line.add')).toContainText('new0')
  await expect(first.locator('.chat-diff-line.del')).toContainText('old0')
  await expect(rollup.locator('.chat-turn-diff-file').nth(1).locator('.chat-diff')).toHaveCount(0)

  await rollup.locator('.chat-turn-diff-more').click()
  await expect(rollup.locator('.chat-turn-diff-file')).toHaveCount(6)
  await expect(rollup.locator('.chat-turn-diff-more')).toHaveText('Show less')
  await rollup.locator('.chat-turn-diff-more').click()
  await expect(rollup.locator('.chat-turn-diff-file')).toHaveCount(5)
})

test('[C08] [I04] Subagent card expands inline details and keeps Open full history', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_sub', state: 'completed', prompt: 'Delegate audit',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: [{
      ordinal: 1, turnId: 'trn_sub', kind: 'subagent.updated',
      payload: {
        id: 'agent_sub', groupId: 'trn_sub', label: 'Audit', state: 'working',
        prompt: 'Find the dock order', lastMessage: 'Dock order found',
        operation: { toolName: 'Read', input: 'src/dock.ts' },
        startedAt: Date.now() - 2_000, totalTokens: 18_000, taskId: 'task_sub',
      },
      createdAt: STAMP, updatedAt: STAMP,
    }],
    requests: [],
    subagentTranscripts: {
      agent_sub: [{
        ordinal: 10, turnId: 'trn_sub', kind: 'message.completed', agentId: 'agent_sub',
        payload: { messageId: 'sub_m', text: 'Full subagent transcript line' },
        createdAt: STAMP, updatedAt: STAMP,
      }],
    },
  })
  await gotoChat(page)
  const row = page.locator('.chat-subagent-row[data-chat-subagent-id="agent_sub"]')
  const toggle = row.locator('.chat-subagent-toggle')
  const inline = row.locator('[data-chat-subagent-detail="agent_sub"]')
  await expect(row).toContainText('Audit')
  await expect(row).toContainText('18k tokens')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(inline).toBeHidden()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(inline).toBeVisible()
  await expect(inline).toContainText('Find the dock order')
  await expect(inline).toContainText('Read · src/dock.ts')
  await expect(inline).toContainText('Dock order found')

  await row.locator('.chat-subagent-open').click()
  await expect(page.locator('.chat-subagent-view')).toContainText('Full subagent transcript line')
  await expect(page.locator('.chat-subagent-bar')).toContainText('Audit')
  await page.locator('.chat-subagent-bar').getByRole('button', { name: 'Main agent' }).click()
  await expect(page.locator('.chat-main-pane')).toBeVisible()
})

test('[C09] Background tasks render in transcript and dock with active/done counts', async ({ page, request }) => {
  const startedAt = Date.now() - 5_000
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_tasks', state: 'completed', prompt: 'Start workers',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_tasks', kind: 'message.completed',
        payload: { messageId: 'm_tasks', text: 'Started background tasks.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_tasks', kind: 'background_task.updated',
        payload: {
          id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt, backgrounded: true, summary: 'Listening on 3000',
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 3, turnId: 'trn_tasks', kind: 'background_task.updated',
        payload: {
          id: 'task_watch', taskId: 'task_watch', kind: 'monitor', label: 'watch build',
          state: 'monitoring', startedAt, backgrounded: true, summary: 'Watching dist',
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const shellRow = page.locator('.chat-task-row[data-chat-task-id="task_shell"]')
  const watchRow = page.locator('.chat-task-row[data-chat-task-id="task_watch"]')
  await expect(shellRow).toContainText('pnpm dev')
  await expect(shellRow).toContainText('Working')
  await expect(watchRow).toContainText('watch build')
  await expect(watchRow).toContainText('Monitoring')

  const dock = page.locator('.chat-task-dock')
  await expect(dock).toContainText('Background tasks')
  await expect(dock).toContainText('2 running')
  await expect(dock.locator('.chat-task-dock-list')).toHaveCount(0)
  await dock.locator('.chat-task-dock-toggle').click()
  await expect(dock.locator('.chat-task-dock-row[data-chat-task-id="task_shell"]')).toContainText('Listening on 3000')
  await expect(dock.locator('.chat-task-dock-row[data-chat-task-id="task_watch"]')).toBeVisible()
  await expect(dock.locator('.chat-task-dock-stop-all')).toBeVisible()
})

test('[I05] Stop single background task syncs transcript row and dock', async ({ page, request }) => {
  const startedAt = Date.now() - 5_000
  await resetFixture(request, {
    turns: [{ turnId: 'trn_stop_one', state: 'completed', prompt: 'Watch', startedAt: STAMP, endedAt: STAMP_END }],
    items: [
      {
        ordinal: 1, turnId: 'trn_stop_one', kind: 'background_task.updated',
        payload: {
          id: 'task_stop', taskId: 'task_stop', kind: 'monitor', label: 'watch release',
          state: 'working', startedAt, backgrounded: true,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_stop_one', kind: 'background_task.updated',
        payload: {
          id: 'task_keep', taskId: 'task_keep', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt, backgrounded: true,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const row = page.locator('.chat-task-row[data-chat-task-id="task_stop"]')
  await expect(row.locator('.chat-task-row-stop')).toBeVisible()
  await row.locator('.chat-task-row-stop').click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.stoppedTaskIds
  }).toEqual(['task_stop'])

  await emit(request, 'background_task.updated', {
    id: 'task_stop', taskId: 'task_stop', kind: 'monitor', label: 'watch release',
    state: 'done', startedAt, settledAt: Date.now(),
  }, { turnId: 'trn_stop_one', ordinal: true })
  await expect(row).toHaveAttribute('data-chat-task-state', 'done')
  await expect(row.locator('.chat-task-row-stop')).toHaveCount(0)
  const dock = page.locator('.chat-task-dock')
  await expect(dock).toContainText('1 running · 1 done')
  await dock.locator('.chat-task-dock-toggle').click()
  await expect(dock.locator('.chat-task-dock-row[data-chat-task-id="task_stop"]')).toContainText('Done')
})

test('[I06] Stop all background tasks clears active controls and updates summary', async ({ page, request }) => {
  const startedAt = Date.now() - 5_000
  await resetFixture(request, {
    turns: [{ turnId: 'trn_stop_all', state: 'completed', prompt: 'Watch all', startedAt: STAMP, endedAt: STAMP_END }],
    items: [
      {
        ordinal: 1, turnId: 'trn_stop_all', kind: 'background_task.updated',
        payload: {
          id: 'task_a', taskId: 'task_a', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt, backgrounded: true,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_stop_all', kind: 'background_task.updated',
        payload: {
          id: 'task_b', taskId: 'task_b', kind: 'monitor', label: 'watch files',
          state: 'working', startedAt, backgrounded: true,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const dock = page.locator('.chat-task-dock')
  await expect(dock).toContainText('2 running')
  await dock.locator('.chat-task-dock-stop-all').click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.stoppedTaskIds
  }).toEqual([''])

  for (const id of ['task_a', 'task_b']) {
    await emit(request, 'background_task.updated', {
      id, taskId: id, kind: id === 'task_a' ? 'command' : 'monitor',
      label: id === 'task_a' ? 'pnpm dev' : 'watch files',
      state: 'done', startedAt, settledAt: Date.now(),
    }, { turnId: 'trn_stop_all', ordinal: true })
  }
  await expect(dock).toContainText('2 done')
  await expect(dock.locator('.chat-task-dock-stop-all')).toHaveCount(0)
  await expect(page.locator('.chat-task-row-stop')).toHaveCount(0)
  await expect(page.locator('.chat-task-row[data-chat-task-id="task_a"]')).toContainText('Done')
})

test('[C10] Queue cards show count, busy Steer, disabled Send now and hide when empty', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_busy_q', state: 'streaming', prompt: 'Busy', startedAt: STAMP }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  await send(page, 'queued first')
  const queue = page.locator('.chat-queue')
  await expect(queue).toContainText('Queue')
  await expect(queue.locator('.chat-queue-count')).toHaveText('1')
  await expect(queue.locator('.chat-queue-meta')).toContainText('Session is busy')
  await expect(queue.locator('.chat-queue-text')).toContainText('queued first')
  const steer = queue.getByRole('button', { name: 'Steer' })
  const sendNow = queue.getByRole('button', { name: 'Send now' })
  await expect(steer).toBeEnabled()
  await expect(sendNow).toBeDisabled()
  await expect(sendNow).toHaveAttribute('title', /Stop or wait for the current turn/)
  await expect(queue.getByRole('button', { name: 'Delete' })).toBeVisible()

  await queue.getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.chat-queue')).toHaveCount(0)
  await expect(page.locator('.chat-queue-item')).toHaveCount(0)
})

test('[C11] Requests put Session in Waiting and move a receipt to the dock after decision', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_perm', state: 'waiting_input', prompt: 'Run tests', startedAt: STAMP }],
    items: [],
    requests: [{
      requestId: 'perm_c11', turnId: 'trn_perm', kind: 'permission', state: 'pending',
      payload: { title: 'Run the command?', command: 'pnpm test' },
      createdAt: STAMP,
    }],
  })
  await gotoChat(page)
  await expect(page.locator('[data-chat-session-activity]')).toContainText('Waiting for approval')
  const status = page.locator('.chat-turn-status')
  await expect(status).toContainText('Waiting for approval')
  const card = page.locator('.chat-request-dock .chat-card')
  await expect(card).toContainText('Request · Permission')
  await expect(card).toContainText('Run the command?')
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Allow for session' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Deny' })).toBeVisible()

  await card.getByRole('button', { name: 'Allow for session' }).click()
  await expect(card).toHaveCount(0)
  const receipt = page.locator('.chat-request-dock .chat-receipt')
  await expect(receipt).toContainText('Run the command?')
  await expect(receipt).toContainText('Allowed for this session — you')
  await expect(receipt).toHaveAttribute('data-tone', 'success')
})

test('[I07] Request Allow once resumes the turn and shows the receipt', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_allow', state: 'waiting_input', prompt: 'Run once', startedAt: STAMP }],
    items: [],
    requests: [{
      requestId: 'perm_allow', turnId: 'trn_allow', kind: 'permission', state: 'pending',
      payload: { title: 'Allow once?', command: 'echo ok' },
      createdAt: STAMP,
    }],
  })
  await gotoChat(page)
  await page.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.locator('.chat-request-dock .chat-card')).toHaveCount(0)
  await expect(page.locator('.chat-request-dock .chat-receipt')).toContainText('Allowed once — you')
  await expect(page.locator('.chat-turn-status')).toHaveAttribute('data-state', 'working')
  await expect(page.locator('[data-chat-session-activity]')).toContainText('Working')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests[0]).toMatchObject({ state: 'answered', response: { decision: 'allow' } })
})

test('[I08] Request Allow for session records the session decision and receipt', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_always', state: 'waiting_input', prompt: 'Allow session', startedAt: STAMP }],
    items: [],
    requests: [{
      requestId: 'perm_always', turnId: 'trn_always', kind: 'permission', state: 'pending',
      payload: { title: 'Allow this session?', command: 'pnpm build' },
      createdAt: STAMP,
    }],
  })
  await gotoChat(page)
  await page.getByRole('button', { name: 'Allow for session' }).click()
  await expect(page.locator('.chat-request-dock .chat-card')).toHaveCount(0)
  await expect(page.locator('.chat-request-dock .chat-receipt')).toContainText('Allowed for this session — you')
  await expect(page.locator('.chat-turn-status')).toHaveAttribute('data-state', 'working')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests[0]).toMatchObject({ state: 'answered', response: { decision: 'always' } })
})

test('[I09] Request Deny fails the turn and shows the denied receipt', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_deny', state: 'waiting_input', prompt: 'Deny command', startedAt: STAMP }],
    items: [],
    requests: [{
      requestId: 'perm_deny', turnId: 'trn_deny', kind: 'permission', state: 'pending',
      payload: { title: 'Deny this?', command: 'rm -rf tmp' },
      createdAt: STAMP,
    }],
  })
  await gotoChat(page)
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(page.locator('.chat-request-dock .chat-card')).toHaveCount(0)
  const receipt = page.locator('.chat-request-dock .chat-receipt')
  await expect(receipt).toContainText('Denied — the turn will stop with a receipt')
  await expect(receipt).toHaveAttribute('data-tone', 'error')
  await emit(request, 'turn.failed', { reason: 'Permission denied' }, { turnId: 'trn_deny' })
  await expect(page.locator('.chat-notice')).toContainText('Turn failed')
  await expect(page.locator('.chat-notice')).toContainText('Permission denied')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests[0]).toMatchObject({ state: 'answered', response: { decision: 'deny' } })
})

test('[I10] Queue Steer removes the item and steers the active turn', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_steer', state: 'streaming', prompt: 'Steerable', startedAt: STAMP }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  await send(page, 'steer this')
  const queue = page.locator('.chat-queue')
  await expect(queue.locator('.chat-queue-text')).toContainText('steer this')
  await queue.getByRole('button', { name: 'Steer' }).click()
  await expect(page.getByText('Steered: steer this')).toBeVisible()
  await expect(queue).toHaveCount(0)
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.queue).toHaveLength(0)
})

test('[I11] Queue Send now dispatches immediately at idle or paused state', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [],
    items: [],
    requests: [],
    queue: [{
      queueId: 'que_paused', position: 1, text: 'send paused message',
      createdAt: STAMP,
    }],
    queuePause: { reason: 'stopped', at: STAMP },
  })
  await gotoChat(page)
  const queue = page.locator('.chat-queue')
  await expect(queue.locator('.chat-queue-head')).toContainText('Queue')
  await expect(queue.locator('.chat-queue-count')).toHaveText('1')
  await expect(queue.locator('.chat-queue-meta')).toContainText('Paused after stop')
  await expect(queue.getByRole('button', { name: 'Steer' })).toHaveCount(0)
  const sendNow = queue.getByRole('button', { name: 'Send now' })
  await expect(sendNow).toBeEnabled()
  await sendNow.click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return {
      queue: state.queue.length,
      paused: state.queuePause,
      turn: state.turns.some((turn: { prompt: string; state: string }) => (
        turn.prompt === 'send paused message' && turn.state === 'completed'
      )),
    }
  }).toEqual({ queue: 0, paused: null, turn: true })
  await expect(page.locator('.chat-user').last()).toContainText('send paused message')
  await expect(page.locator('.chat-queue')).toHaveCount(0)
})

test('[I12] Queue Delete removes the item, updates count and hides empty queue', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_del_q', state: 'streaming', prompt: 'Busy', startedAt: STAMP }],
    items: [],
    requests: [],
    queue: [
      { queueId: 'que_one', position: 1, text: 'first queued', createdAt: STAMP },
      { queueId: 'que_two', position: 2, text: 'second queued', createdAt: STAMP },
    ],
  })
  await gotoChat(page)
  const queue = page.locator('.chat-queue')
  await expect(queue.locator('.chat-queue-count')).toHaveText('2')
  const first = queue.locator('.chat-queue-item').filter({ hasText: 'first queued' })
  await first.getByRole('button', { name: 'Delete' }).click()
  await expect(queue.locator('.chat-queue-count')).toHaveText('1')
  await expect(queue).not.toContainText('first queued')
  await expect(queue.locator('.chat-queue-item')).toHaveCount(1)
  await queue.locator('.chat-queue-item').getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.chat-queue')).toHaveCount(0)
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.queue).toHaveLength(0)
})

test('[I13] Composer enqueues while busy and starts a new turn while idle', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('idle message')
  await box.press('Enter')
  await expect(page.locator('.chat-user').filter({ hasText: 'idle message' })).toBeVisible()
  await expect(page.locator('.chat-queue')).toHaveCount(0)

  await box.fill('busy follow-up')
  await box.press('Enter')
  const queue = page.locator('.chat-queue')
  await expect(queue.locator('.chat-queue-text')).toContainText('busy follow-up')
  await expect(queue.locator('.chat-queue-count')).toHaveText('1')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.turns.some((turn: { prompt: string }) => turn.prompt === 'idle message')).toBe(true)
  expect(state.queue[0].text).toBe('busy follow-up')
})

test('[C12] Session activity pill shows Working/Waiting/Idle and monitoring note', async ({ page, request }) => {
  await resetFixture(request, {
    session: {
      ...baseSession,
      activity: {
        state: 'working', workingMode: 'monitoring', toolName: null, unread: false,
        outcome: null, since: Date.now() - 2_000, source: 'hook', prompt: null,
        message: null, attentionKind: null, subagents: [],
      },
    },
    turns: [],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  const header = page.locator('[data-chat-session-header]')
  const pill = header.locator('[data-chat-session-activity]')
  await expect(pill).toHaveText('Working')
  await expect(pill).not.toContainText('Session ·')
  await expect(header.locator('[data-chat-activity-note]')).toContainText('Monitoring background tasks')
  await expect(page.locator('.chat-pane')).not.toContainText('Needs you')

  await resetFixture(request, {
    turns: [],
    items: [],
    requests: [{
      requestId: 'q_c12', kind: 'question', state: 'pending',
      payload: { question: 'Which branch?', options: [{ label: 'main' }, { label: 'dev' }] },
      createdAt: STAMP,
    }],
  })
  await gotoChat(page)
  await expect(page.locator('[data-chat-session-activity]')).toHaveText('Waiting for an answer')
})

test('[C13] Context compaction renders separator rows and failure notice', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoChat(page)
  await send(page, '/compact')
  await emit(request, 'context.compacted', {
    trigger: 'manual', preTokens: 180_000, postTokens: 24_000,
  }, { turnId: 'trn_live_1', ordinal: true })
  const manual = page.locator('.chat-compaction-row[data-compaction-trigger="manual"]')
  await expect(manual).toBeVisible()
  await expect(manual).toContainText('Context compacted')
  await expect(manual).toContainText('180k → 24k tokens')
  await expect(manual).toHaveAttribute('role', 'separator')

  await emit(request, 'context.compacted', {
    trigger: 'auto', preTokens: 120_000, postTokens: 16_000,
  }, { turnId: 'trn_live_1', ordinal: true })
  const auto = page.locator('.chat-compaction-row[data-compaction-trigger="auto"]')
  await expect(auto).toContainText('Context compacted automatically')
  await expect(auto).toContainText('120k → 16k tokens')

  await emit(request, 'context.compact_failed', {
    error: 'The provider rejected compaction.',
  }, { turnId: 'trn_live_1', ordinal: true })
  const warning = page.locator('.chat-notice')
  await expect(warning).toContainText('Context compaction failed')
  await expect(warning).toContainText('The provider rejected compaction.')
})

test('[C14] Context usage ring renders only from real used and window tokens', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_usage', state: 'completed', prompt: 'Check context',
      startedAt: STAMP, endedAt: STAMP_END,
      usage: { last: { totalTokens: 16_000 }, modelContextWindow: 200_000 },
    }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  const ring = page.locator('.chat-context-usage')
  await expect(ring).toBeVisible()
  await expect(ring).toHaveAttribute('data-chat-context-usage', '8.0')
  await expect(ring).toHaveAttribute('aria-label', 'Context 8% used · 16k / 200k tokens')
  await expect(ring).toContainText('8%')
  const box = await ring.boundingBox()
  const composerBox = await page.locator('.chat-composer-card').boundingBox()
  expect(box).not.toBeNull()
  expect(composerBox).not.toBeNull()
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
    (composerBox?.x ?? 0) + (composerBox?.width ?? 0) + 1,
  )

  await resetFixture(request, {
    turns: [{
      turnId: 'trn_usage_none', state: 'completed', prompt: 'No window',
      startedAt: STAMP, endedAt: STAMP_END,
      usage: { input_tokens: 10, output_tokens: 2 },
    }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  await expect(page.locator('.chat-context-usage')).toHaveCount(0)
  await expect(page.locator('.chat-composer-card')).toBeVisible()
})

test('[C15] Bot container keeps identity, Files and workers in the container layer', async ({ page, request }) => {
  const waitingWorker = {
    ...WORKER_BASE,
    id: 'wrk_wait',
    title: 'Review PR',
    prompt: 'Review the open pull request.',
    status: 'waiting',
    waitReason: 'permission',
    updatedAt: '2026-01-01T00:02:00.000Z',
  }
  await resetFixture(request, {
    botWorkers: { bot_nova: [waitingWorker] },
    botHistories: await botHistoriesWithTurn(),
    workerNav: WORKER_NAV,
  })
  // The waiting worker stays in the Activity strip; the Bot row follows the Bot Chat.
  const workspace = await openBotWorkspace(page)
  const botHeader = workspace.locator(':scope > section > header').first()
  await expect(botHeader).toContainText('Nova')
  await expect(botHeader.getByRole('button', { name: 'Files' })).toBeVisible()
  await expect(botHeader.getByRole('button', { name: 'Activity' })).toBeVisible()
  await expect(botHeader.getByRole('button', { name: 'More actions' })).toBeVisible()
  // The container header no longer duplicates the Session status badge.
  await expect(botHeader.locator('[data-chat-session-activity]')).toHaveCount(0)
  await expect(botHeader).not.toContainText('Idle')
  await expect(botHeader).not.toContainText('Working')
  await expect(botHeader).not.toContainText('Needs you')

  // Worker strip is container dock content; Session header pill lives in Chat.
  await expect(page.locator('.chat-pane [data-chat-session-header]')).toBeVisible()
  const workerStrip = page.locator('.chat-pane .chat-dock').filter({ hasText: 'Review PR' })
  await expect(workerStrip).toBeVisible()
  await expect(workerStrip.getByRole('button', { name: /Open worker Review PR/ })).toBeVisible()
  await expect(page.locator('.chat-task-dock')).toHaveCount(0)

  // Bot sidebar Activity only lists Worker activity.
  await page.getByRole('button', { name: 'Activity' }).click()
  const sidebar = page.locator('aside[aria-label="Bot sidebar"]')
  await expect(sidebar).toContainText('1 active · 1 waiting')
  await expect(sidebar).toContainText('Review PR')
  await expect(sidebar).toContainText(/Needs permission/)
  await expect(sidebar.locator('[data-chat-session-header]')).toHaveCount(0)
})

test('[C16] Worktree container keeps sidebar, tabs and Inspector separate from turn diff', async ({ page, request }) => {
  await resetWorktreeFixture(request)
  await openWorktreeChat(page)

  // Sidebar session row and Worktree tab are container chrome.
  await expect(page.getByRole('treeitem').filter({ hasText: 'Polish chat' })).toBeVisible()
  await expect(page.getByRole('tab', { name: /Polish chat/ })).toBeVisible()

  // Inspector owns Changes/Files/History and is separate from the transcript diff.
  const inspector = page.locator('aside[aria-label="Inspector"]')
  await expect(inspector).toBeVisible()
  const inspectorTabs = inspector.locator('[data-inspector-tab]')
  await expect(inspectorTabs).toHaveCount(3)
  expect(await inspectorTabs.evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim())))
    .toEqual(['Changes', 'Files', 'History'])
  await inspector.locator('[data-inspector-tab="files"]').click()
  await expect(inspector.locator('[data-inspector-tab="files"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.chat-pane')).toBeVisible()

  const chatPane = page.locator('.chat-pane')
  await expect(chatPane.locator('[data-chat-session-header]')).toBeVisible()
  await expect(chatPane.locator('.chat-turn-diff')).toContainText('1 changed file')
  await expect(chatPane.locator('.chat-turn-diff')).toContainText('src/chat.ts')
  await expect(inspector.locator('.chat-turn-diff')).toHaveCount(0)
  await expect(chatPane.locator('[data-inspector-tab]')).toHaveCount(0)
  await expect(chatPane.getByText('Changes', { exact: true })).toHaveCount(0)
  await expect(chatPane.getByText('History', { exact: true })).toHaveCount(0)
})

test('[C17] Composer is pure input and preserves mentions, commands and attachments', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoChat(page)
  await expect(page.locator('.chat-composer-card button[aria-label="Stop"]')).toHaveCount(0)
  await expect(page.locator('.chat-composer-card textarea')).toBeVisible()
  await expect(page.locator('input[type="file"]')).toHaveCount(1)

  const box = await composer(page)
  await box.fill('@')
  await expect(page.locator('.chat-mention-list').getByText('README.md').first()).toBeVisible()
  await page.getByRole('option', { name: /README\.md/ }).click()
  await expect(box).toHaveValue('@README.md ')
  await box.press('/')
  await expect(page.getByText('Review the current diff')).toBeVisible()
  await page.getByRole('option', { name: /review/ }).click()
  await expect(box).toHaveValue('@README.md /review ')
  await box.fill('')
  await box.fill('send from composer')
  await box.press('Enter')
  await expect(page.getByText('Echo: send from composer')).toBeVisible()
  expect(await box.inputValue()).toBe('')
})

test('[C18] Prototype review controls stay out of product and motion/theme baseline holds', async ({ page, request }) => {
  await resetFixture(request, { holdTurns: true })
  await page.addInitScript(() => localStorage.setItem('icode.motion', 'reduced'))
  await gotoChat(page, 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced')
  for (const label of ['概念标注', 'Session 对照', '概念抽屉', '原型']) {
    await expect(page.locator('.chat-pane').getByText(label, { exact: true })).toHaveCount(0)
  }
  for (const label of ['Working', 'Needs you', 'Done']) {
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(0)
  }
  await expect(page.locator('[data-concept-annotation]')).toHaveCount(0)

  // In-app reduced motion replaces the spinning status ring with the still mark.
  const box = await composer(page)
  await box.fill('check motion')
  await box.press('Enter')
  await expect(page.locator('.chat-turn-status .chat-spinner-still')).toBeVisible()
  await expect(page.locator('.chat-turn-status .chat-spinner-ring')).toBeHidden()
})

test('[I14] Same Session concepts render in Worktree and Bot containers', async ({ page, request }) => {
  await resetWorktreeFixture(request)
  await openWorktreeChat(page)
  await expect(page.locator('.chat-pane [data-chat-session-header]')).toBeVisible()
  await expect(page.locator('.chat-pane .chat-turn-diff')).toBeVisible()
  await expect(page.locator('.chat-pane .chat-composer-card')).toBeVisible()
  const worktreeShell = await page.locator('.chat-pane').evaluate((pane) => ({
    header: pane.querySelectorAll('[data-chat-session-header]').length,
    diff: pane.querySelectorAll('.chat-turn-diff').length,
  }))

  await resetFixture(request, { botHistories: await botHistoriesWithTurn() })
  await openBotWorkspace(page)
  await expect(page.locator('.chat-pane [data-chat-session-header]')).toBeVisible()
  await expect(page.locator('.chat-pane .chat-turn-diff')).toBeVisible()
  await expect(page.locator('.chat-pane .chat-composer-card')).toBeVisible()
  const botShell = await page.locator('.chat-pane').evaluate((pane) => ({
    header: pane.querySelectorAll('[data-chat-session-header]').length,
    diff: pane.querySelectorAll('.chat-turn-diff').length,
  }))
  expect(botShell).toEqual(worktreeShell)
  await expect(page.locator('section[aria-label="Bot workspace"] > section > header')).toContainText('Nova')
})

test('[I15] Bot Worker strip opens and stops independent Worker sessions', async ({ page, request }) => {
  const activeWorker = {
    ...WORKER_BASE,
    id: 'wrk_active',
    title: 'Build docs',
    prompt: 'Write the docs.',
    status: 'running',
    updatedAt: '2026-01-01T00:02:00.000Z',
  }
  const doneWorker = {
    ...WORKER_BASE,
    id: 'wrk_done',
    title: 'Fix login',
    prompt: 'Fix the login redirect.',
    status: 'completed',
    report: 'Changed the redirect and added a test.',
    updatedAt: '2026-01-01T00:03:00.000Z',
  }
  await resetFixture(request, {
    botWorkers: { bot_nova: [activeWorker, doneWorker] },
    botHistories: await botHistoriesWithTurn(),
    workerNav: WORKER_NAV,
  })
  // The running worker stays in the worker strip; the Bot row follows the Bot Chat.
  await openBotWorkspace(page)
  const strip = page.locator('.chat-pane .chat-dock').filter({ hasText: 'Build docs' })
  await expect(strip).toBeVisible()
  const activeCard = strip.locator('.group').filter({ hasText: 'Build docs' })
  await activeCard.hover()
  await activeCard.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.workers.bot_nova.find((worker: { id: string }) => worker.id === 'wrk_active')?.status
  }).toBe('stopped')
  // Stopping a Worker must not touch Session background tasks.
  await expect(page.locator('.chat-task-dock')).toHaveCount(0)
  await expect(page.locator('.chat-turn-diff')).toBeVisible()

  // Opening a Worker opens its own Session tab, not a Session background task.
  await page.getByRole('button', { name: 'Activity' }).click()
  const sidebar = page.locator('aside[aria-label="Bot sidebar"]')
  const doneCard = sidebar.locator('[data-worker-id="wrk_done"]')
  await doneCard.getByRole('button', { name: /Open worker Fix login/ }).click()
  await expect(page.getByRole('tab', { name: /Fix login/ })).toBeVisible()
  await expect(page.locator('.chat-pane')).toBeVisible()
  await expect(page.locator('.chat-task-dock')).toHaveCount(0)
})

test('[I16] Activity transitions Working, Waiting, Working and Idle', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{ turnId: 'trn_activity', state: 'streaming', prompt: 'Run activity', startedAt: new Date().toISOString() }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  const pill = page.locator('[data-chat-session-activity]')
  await expect(pill).toHaveText('Working')
  await expect(pill).toHaveAttribute('data-tone', 'working')

  await emit(request, 'permission.requested', {
    requestId: 'perm_activity', title: 'Run activity command?', command: 'pnpm test',
  }, { turnId: 'trn_activity' })
  await expect(pill).toHaveText('Waiting for approval')
  await expect(pill).toHaveAttribute('data-tone', 'waiting')
  await expect(pill).toHaveAttribute('data-attention', 'permission')

  await page.getByRole('button', { name: 'Allow once' }).click()
  await expect(pill).toHaveText('Working')
  await expect(pill).toHaveAttribute('data-tone', 'working')

  await emit(request, 'turn.completed', { stopReason: 'end_turn' }, { turnId: 'trn_activity' })
  await expect(pill).toHaveText('Idle')
  await expect(pill).toHaveAttribute('data-tone', 'idle')
  await expect(page.locator('[data-chat-activity-note]')).toContainText('last turn completed')
})

test('[I16] Stop makes the Activity pill Idle immediately even when the host snapshot is stale working', async ({ page, request }) => {
  await resetFixture(request, {
    session: {
      ...baseSession,
      activity: {
        state: 'working',
        toolName: null,
        unread: false,
        outcome: null,
        since: 1766560000000,
        source: 'chat',
        prompt: null,
        message: null,
        attentionKind: null,
        subagents: [],
      },
    },
    turns: [{ turnId: 'trn_activity_stop', state: 'streaming', prompt: 'Stop activity', startedAt: new Date().toISOString() }],
    items: [],
    requests: [],
  })
  await gotoChat(page)
  const pill = page.locator('[data-chat-session-activity]')
  await expect(pill).toHaveText('Working')
  await page.locator('.chat-turn-status button[aria-label="Stop"]').click()
  await expect(pill).toHaveText('Idle')
  await expect(pill).toHaveAttribute('data-tone', 'idle')
})

test('[I17] 2560x1440 and narrow layouts stay within bounds in light and dark themes', async ({ page, request }) => {
  await resetFixture(request)
  await page.setViewportSize({ width: 2560, height: 1440 })
  await gotoChat(page, 'light')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)
  // At 2K the session chat fills the pane minus the 32px gutters instead of
  // capping at a fixed 1120px column.
  const paneWidth = (await page.locator('.chat-pane').boundingBox())?.width ?? 0
  const scrollWidth = await page.locator('.chat-scroll').evaluate((element) => element.clientWidth)
  const transcript = await page.locator('.chat-transcript').boundingBox()
  const composerBox = await page.locator('.chat-composer-card').boundingBox()
  expect(transcript?.width ?? 0).toBeGreaterThanOrEqual(scrollWidth - 66)
  expect(transcript?.width ?? 0).toBeLessThanOrEqual(scrollWidth - 62)
  expect(composerBox?.width ?? 0).toBeGreaterThanOrEqual(paneWidth - 66)
  expect(composerBox?.width ?? 0).toBeLessThanOrEqual(paneWidth - 62)
  expect(Math.abs((transcript?.x ?? 0) - (composerBox?.x ?? 0))).toBeLessThanOrEqual(2)

  await gotoChat(page, 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)
  const darkBackground = await page.locator('.chat-pane').evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  )
  const lightBackground = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'chat-pane'
    document.body.appendChild(probe)
    document.documentElement.dataset.theme = 'light'
    const value = getComputedStyle(probe).backgroundColor
    probe.remove()
    document.documentElement.dataset.theme = 'dark'
    return value
  })
  expect(darkBackground).not.toBe(lightBackground)

  await page.setViewportSize({ width: 1440, height: 900 })
  await gotoChat(page, 'light')
  const laptopTranscript = await page.locator('.chat-transcript').boundingBox()
  expect(laptopTranscript?.width ?? 0).toBeGreaterThanOrEqual(798)
  expect(laptopTranscript?.width ?? 0).toBeLessThanOrEqual(802)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 390, height: 844 })
  await gotoChat(page, 'light')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)
  await expect(page.locator('.chat-composer-card')).toBeVisible()
  await expect(page.locator('.chat-session-header')).toBeVisible()
  const narrowTranscript = await page.locator('.chat-transcript').boundingBox()
  expect(narrowTranscript?.width ?? 0).toBeLessThanOrEqual(390)
})

test('[I18] /compact enters Compacting state and finishes with a compacted row', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  await send(page, '/compact')

  await emit(request, 'context.compacting', { active: true }, { turnId: 'trn_live_1' })
  const status = page.locator('.chat-turn-status')
  await expect(status.locator('.chat-live-line')).toContainText('Compacting…')
  await expect(status.locator('.chat-spinner-ring')).toBeVisible()

  await emit(request, 'context.compacting', { active: false }, { turnId: 'trn_live_1' })
  await emit(request, 'context.compacted', {
    trigger: 'manual', preTokens: 180_000, postTokens: 24_000,
  }, { turnId: 'trn_live_1', ordinal: true })
  await expect(status.locator('.chat-live-line')).not.toContainText('Compacting…')
  const row = page.locator('.chat-compaction-row')
  await expect(row).toContainText('Context compacted')
  await expect(row).toContainText('180k → 24k tokens')

  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.turns.some((turn: { prompt: string }) => turn.prompt === '/compact')).toBe(true)
  expect(state.session.id).toBe(SESSION_ID)
})
