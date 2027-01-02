import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { emit, resetFixture } from './helpers'

const STAMP = '2026-01-01T00:00:00.000Z'
const STAMP_END = '2026-01-01T00:00:12.000Z'
const GROUP_ID = 'grp_release'

interface SeatSpec {
  id: string
  botId: string
  name: string
  role: string
  shape: string
  color: string
  sessionId: string
  hostId?: string
  hostName?: string
  hostOnline?: boolean
  presence?: string
  extra?: Record<string, unknown>
}

const NOVA: SeatSpec = {
  id: 'gmem_nova', botId: 'bot_nova', name: 'Nova', role: 'Chief of Staff',
  shape: 'orb', color: 'ink', sessionId: 'ses_group_nova',
}
const PATCH: SeatSpec = {
  id: 'gmem_patch', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
  shape: 'hex', color: 'cobalt', sessionId: 'ses_group_patch',
}
const FORGE: SeatSpec = {
  id: 'gmem_forge', botId: 'bot_forge', name: 'Forge', role: 'Builder',
  shape: 'squircle', color: 'amber', sessionId: 'ses_group_forge',
}

function member(spec: SeatSpec) {
  return {
    id: spec.id,
    botHostId: spec.hostId ?? 'hst_e2e',
    botId: spec.botId,
    name: spec.name,
    role: spec.role,
    avatarShape: spec.shape,
    avatarColor: spec.color,
    hostName: spec.hostName ?? 'E2E Desktop',
    hostOnline: spec.hostOnline ?? true,
    presence: spec.presence ?? 'idle',
    sessionId: spec.sessionId,
    joinedAt: STAMP,
    ...(spec.extra ?? {}),
  }
}

function turn(id: string, postId: string, seat: SeatSpec, extra: Record<string, unknown> = {}) {
  return {
    id,
    postId,
    groupId: GROUP_ID,
    memberId: seat.id,
    memberName: seat.name,
    memberRole: seat.role,
    avatarShape: seat.shape,
    avatarColor: seat.color,
    depth: 0,
    attempt: 1,
    status: 'completed',
    triggerKind: 'mention',
    createdAt: STAMP,
    startedAt: STAMP,
    endedAt: STAMP_END,
    updatedAt: STAMP_END,
    ...extra,
  }
}

function post(
  id: string,
  seq: number,
  text: string,
  turns: unknown[],
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    groupId: GROUP_ID,
    seq,
    text,
    unasked: false,
    attachments: [],
    createdAt: STAMP,
    turns,
    receipts: [],
    ...extra,
  }
}

function baseGroup(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP_ID,
    name: 'Release room',
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    folder: 'group-release-room',
    workspacePath: '/home/e2e/.icode/host/hst_e2e/bots/group-release-room',
    stopped: false,
    replyMode: { kind: 'bot', botId: 'bot_nova' },
    localMemberCount: 2,
    revision: 1,
    createdAt: STAMP,
    updatedAt: STAMP,
    members: [member(NOVA), member(PATCH)],
    posts: [],
    pendingRequests: [],
    files: [],
    ...overrides,
  }
}

function emptyHistory() {
  return { turns: [], items: [], requests: [] }
}

async function openReleaseRoom(page: Page): Promise<Locator> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  const row = page.getByRole('button', { name: /^Release room, / })
  await expect(row).toBeVisible()
  await row.click()
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace).toBeVisible()
  await expect(workspace.locator('textarea')).toBeEnabled()
  return workspace
}

async function groupState(request: APIRequestContext) {
  return (await (await request.get('/v1/e2e/state')).json()) as {
    groups: Array<Record<string, any>>
    botStoppedTaskIds: string[]
    workers: Record<string, Array<Record<string, any>>>
  }
}

async function expectMatchedDockGeometry(
  workspace: Locator,
  label: string,
  widthFor: (paneWidth: number) => number,
): Promise<void> {
  const stripRow = workspace.locator('[data-group-worker-strip-row]').first()
  const dock = workspace.locator('[data-chat-task-dock]')
  await expect(stripRow).toBeVisible()
  await expect(dock).toBeVisible()
  await expect.poll(async () => {
    const [rowBox, dockBox, paneBox] = await Promise.all([
      stripRow.boundingBox(),
      dock.boundingBox(),
      workspace.locator('.chat-pane').boundingBox(),
    ])
    if (rowBox === null || dockBox === null || paneBox === null) return `${label}: missing box`
    const expected = widthFor(paneBox.width)
    const diffs = [
      ['left', Math.abs(rowBox.x - dockBox.x)],
      ['width', Math.abs(rowBox.width - dockBox.width)],
      ['right', Math.abs((rowBox.x + rowBox.width) - (dockBox.x + dockBox.width))],
      ['center', Math.abs((rowBox.x + rowBox.width / 2) - (paneBox.x + paneBox.width / 2))],
      ['dockWidth', Math.abs(dockBox.width - expected)],
      ['stripWidth', Math.abs(rowBox.width - expected)],
    ] as const
    const worst = Math.max(...diffs.map(([, diff]) => diff))
    return worst <= 1
      ? null
      : `${label}: ${diffs.map(([name, diff]) => `${name}=${diff.toFixed(2)}`).join(' ')} (pane=${paneBox.width.toFixed(1)} expected=${expected.toFixed(1)})`
  }, { timeout: 5_000 }).toBeNull()
}

test('[C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links', async ({ page, request }) => {
  const novaItems = [
    {
      ordinal: 1, turnId: 'trn_nova_1', kind: 'reasoning.completed',
      payload: { reasoningId: 'r1', text: 'Checked the release notes', durationMs: 1200 },
      createdAt: STAMP, updatedAt: STAMP,
    },
    {
      ordinal: 2, turnId: 'trn_nova_1', kind: 'tool.completed',
      payload: { toolCallId: 't1', name: 'Read', path: 'notes/plan.md', output: 'plan' },
      createdAt: STAMP, updatedAt: STAMP,
    },
    ...Array.from({ length: 6 }, (_, index) => ({
      ordinal: 3 + index,
      turnId: 'trn_nova_1',
      kind: 'file.changed',
      payload: {
        toolCallId: `file_${index}`,
        path: `src/file-${index}.ts`,
        changeKind: index === 0 ? 'added' : index === 1 ? 'deleted' : 'edited',
        diff: `-old${index}\n+new${index}`,
        additions: 1,
        deletions: 1,
      },
      createdAt: STAMP,
      updatedAt: STAMP,
    })),
    {
      ordinal: 9, turnId: 'trn_nova_1', kind: 'message.completed',
      payload: { messageId: 'm_nova_1', text: 'Plan ready. Review `notes/plan.md` before shipping.' },
      createdAt: STAMP, updatedAt: STAMP,
    },
  ]
  const group = baseGroup({
    members: [member(NOVA), member(PATCH)],
    posts: [
      post('gpost_1', 1, '@Nova draft the release plan', [
        turn('gturn_1', 'gpost_1', NOVA, {
          operationId: 'trn_nova_1', hostTurnId: 'trn_nova_1', sessionId: NOVA.sessionId,
          replyText: 'Plan ready. Review notes/plan.md before shipping.',
        }),
      ]),
      post('gpost_2', 2, '@Nova summarize the frozen run', [
        turn('gturn_frozen', 'gpost_2', NOVA, {
          operationId: 'trn_frozen', hostTurnId: 'trn_frozen', sessionId: '',
          replyText: 'Frozen answer text.',
          frozen: {
            turn: {
              turnId: 'trn_frozen', state: 'completed', prompt: '',
              startedAt: STAMP, endedAt: STAMP_END,
            },
            items: [{
              ordinal: 1, turnId: 'trn_frozen', kind: 'message.completed',
              payload: { messageId: 'm_frozen', text: 'Frozen answer text.' },
              createdAt: STAMP, updatedAt: STAMP,
            }],
            truncated: true,
          },
        }),
      ]),
    ],
    files: [
      {
        groupId: GROUP_ID, memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group',
        hostId: 'hst_e2e', botId: 'bot_nova', path: 'notes/plan.md', change: 'created',
        updatedAt: STAMP,
      },
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: {
        turns: [{
          turnId: 'trn_nova_1', state: 'completed', prompt: 'room wake',
          startedAt: STAMP, endedAt: STAMP_END,
          usage: { last: { totalTokens: 24000 }, modelContextWindow: 200000 },
        }],
        items: novaItems,
        requests: [],
      },
      [PATCH.sessionId]: emptyHistory(),
    },
  })
  const workspace = await openReleaseRoom(page)
  const live = workspace.locator('article[data-turn-id="gturn_1"]')
  await expect(live.locator('.group-turn-rows')).toContainText('Plan ready. Review')
  await expect(live).not.toContainText('Seat session unavailable')

  // I01: completed turn work folds behind Worked for and toggles with a real click.
  const fold = live.locator('.chat-turn-fold')
  const foldToggle = fold.locator('> .chat-disclosure-summary')
  await expect(foldToggle).toContainText('Worked for 12s')
  await expect(foldToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(live.locator('.chat-work')).toHaveCount(0)
  await foldToggle.click()
  await expect(foldToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(live.locator('.chat-work')).toHaveCount(1)
  await live.locator('.chat-work > .chat-disclosure-summary').click()
  await live.locator('.chat-reasoning .chat-disclosure-summary').click()
  await expect(live.locator('.chat-reasoning')).toContainText('Checked the release notes')
  await expect(live.locator('.chat-tool')).toContainText('notes/plan.md')
  await foldToggle.click()
  await expect(foldToggle).toHaveAttribute('aria-expanded', 'false')

  // I03: settled file diffs roll up with per-file disclosure and Show more.
  const rollup = live.locator('.chat-turn-diff')
  await expect(rollup.locator('.chat-turn-diff-count')).toHaveText('6 changed files')
  await expect(rollup.locator('.chat-turn-diff-file')).toHaveCount(5)
  const firstFile = rollup.locator('.chat-turn-diff-file').nth(0)
  const fileToggle = firstFile.locator('.chat-turn-diff-row')
  await fileToggle.click()
  await expect(fileToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(firstFile.locator('.chat-diff-line.add')).toContainText('new0')
  await expect(firstFile.locator('.chat-diff-line.del')).toContainText('old0')
  await rollup.locator('.chat-turn-diff-more').click()
  await expect(rollup.locator('.chat-turn-diff-file')).toHaveCount(6)
  await expect(rollup.locator('.chat-turn-diff-more')).toHaveText('Show less')

  // C17: file links open inside the writer/group workspace as a room tab.
  const link = live.locator('button.chat-file-link')
  await expect(link).toHaveText('notes/plan.md')
  await link.click()
  const tabs = workspace.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(tabs.getByRole('tab', { name: 'plan.md' })).toBeVisible()
  await expect(workspace.getByText('group-release-room / notes / plan.md')).toBeVisible()
  await tabs.getByRole('button', { name: 'Close plan.md' }).click()

  // C06: frozen snapshots are visibly marked partial instead of pretending to be live.
  const frozen = workspace.locator('article[data-turn-id="gturn_frozen"]')
  await expect(frozen.locator('[data-group-turn-frozen="true"]')).toContainText('Frozen snapshot (partial)')
  await expect(frozen.locator('.group-turn-rows')).toContainText('Frozen answer text.')
  await expect(frozen).toHaveAttribute('data-group-turn-state', 'completed')

  // Reload keeps both live (history reload) and frozen turn details readable.
  await page.reload()
  await page.getByRole('button', { name: /^Release room, / }).click()
  const reloaded = page.locator('section[aria-label="Group workspace"]')
  await expect(reloaded.locator('article[data-turn-id="gturn_1"] .group-turn-rows')).toContainText('Plan ready.')
  await expect(reloaded.locator('article[data-turn-id="gturn_frozen"]')).toContainText('Frozen snapshot (partial)')
})

test('[C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops', async ({ page, request }) => {
  const liveStart = new Date().toISOString()
  const taskStarted = Date.now() - 3000
  const group = baseGroup({
    members: [member(NOVA), member(PATCH)],
    posts: [
      post('gpost_1', 1, '@Nova run the checks', [
        turn('gturn_nova_live', 'gpost_1', NOVA, {
          status: 'running', operationId: 'trn_nova_live', hostTurnId: 'trn_nova_live',
          sessionId: NOVA.sessionId, startedAt: liveStart, endedAt: undefined,
          replyText: '',
        }),
      ]),
      post('gpost_2', 2, '@Patch watch the logs', [
        turn('gturn_patch_live', 'gpost_2', PATCH, {
          status: 'running', operationId: 'trn_patch_live', hostTurnId: 'trn_patch_live',
          sessionId: PATCH.sessionId, startedAt: liveStart, endedAt: undefined,
          replyText: '',
        }),
      ]),
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: {
        turns: [{ turnId: 'trn_nova_live', state: 'streaming', prompt: '', startedAt: liveStart }],
        items: [
          {
            ordinal: 1, turnId: 'trn_nova_live', kind: 'file.changed',
            payload: {
              toolCallId: 'file_live', path: 'src/a.ts', changeKind: 'edited',
              diff: '-old line\n+new line', additions: 1, deletions: 1,
            },
            createdAt: STAMP, updatedAt: STAMP,
          },
          {
            ordinal: 2, turnId: 'trn_nova_live', kind: 'subagent.updated',
            payload: {
              id: 'agent_sub', groupId: 'trn_nova_live', label: 'Audit', state: 'completed',
              prompt: 'Find the dock order', lastMessage: 'Dock order found',
              operation: { toolName: 'Read', input: 'src/dock.ts' },
              startedAt: Date.now() - 2000, totalTokens: 18000, taskId: 'task_sub',
            },
            createdAt: STAMP, updatedAt: STAMP,
          },
          {
            ordinal: 3, turnId: 'trn_nova_live', kind: 'background_task.updated',
            payload: {
              id: 'bg_nova', taskId: 'bg_nova', kind: 'shell', label: 'Run release checks',
              description: 'pnpm test', state: 'working', startedAt: taskStarted, backgrounded: true,
            },
            createdAt: STAMP, updatedAt: STAMP,
          },
        ],
        requests: [],
      },
      [PATCH.sessionId]: {
        turns: [{ turnId: 'trn_patch_live', state: 'streaming', prompt: '', startedAt: liveStart }],
        items: [{
          ordinal: 1, turnId: 'trn_patch_live', kind: 'background_task.updated',
          payload: {
            id: 'bg_patch', taskId: 'bg_patch', kind: 'shell', label: 'Watch logs',
            description: 'tail -f', state: 'working', startedAt: taskStarted + 500, backgrounded: true,
          },
          createdAt: STAMP, updatedAt: STAMP,
        }],
        requests: [],
      },
    },
    botSubagentHistories: {
      [NOVA.sessionId]: {
        agent_sub: [{
          ordinal: 10, turnId: 'trn_nova_live', kind: 'message.completed', agentId: 'agent_sub',
          payload: { messageId: 'sub_m', text: 'Full subagent transcript line' },
          createdAt: STAMP, updatedAt: STAMP,
        }],
      },
    },
  })
  const workspace = await openReleaseRoom(page)

  // I02: active turn edit card is collapsed by default and opens its diff.
  const live = workspace.locator('article[data-turn-id="gturn_nova_live"]')
  const card = live.locator('.chat-file')
  const head = card.locator('.chat-file-head')
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await expect(card.locator('.chat-diff')).toHaveCount(0)
  await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect(card.locator('.chat-diff-line.add')).toContainText('new line')
  await expect(card.locator('.chat-diff-line.del')).toContainText('old line')

  // I04 / C16: inline subagent details plus Open full history within the group.
  const subagent = live.locator('.chat-subagent-row[data-chat-subagent-id="agent_sub"]')
  const toggle = subagent.locator('.chat-subagent-toggle')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(subagent.locator('[data-chat-subagent-detail="agent_sub"]')).toBeVisible()
  await subagent.locator('.chat-subagent-open').click()
  const subView = workspace.locator('[data-chat-subagent-view="agent_sub"]')
  await expect(subView).toContainText('Full subagent transcript line')
  await expect(workspace.locator('[data-chat-subagent-bar="agent_sub"]')).toBeVisible()
  await workspace.locator('[data-chat-subagent-bar="agent_sub"] .chat-subagent-back').click()
  await expect(subView).toHaveCount(0)
  await expect(workspace.locator('.group-transcript')).toBeVisible()

  // I05 / I06: background dock aggregates seat tasks with owners and stops single/all.
  const dock = workspace.locator('[data-chat-task-dock]')
  await expect(dock).toBeVisible()
  await dock.locator('.chat-task-dock-toggle').click()
  const novaTask = dock.locator('[data-chat-task-id="gmem_nova::bg_nova"]')
  const patchTask = dock.locator('[data-chat-task-id="gmem_patch::bg_patch"]')
  await expect(novaTask).toContainText('Run release checks')
  await expect(novaTask.locator('.chat-task-dock-row-owner')).toHaveText('Nova')
  await expect(patchTask.locator('.chat-task-dock-row-owner')).toHaveText('Patch')
  await novaTask.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(novaTask).toHaveAttribute('data-chat-task-state', 'done')
  let state = await groupState(request)
  expect(state.botStoppedTaskIds).toContain('bg_nova')
  await expect(patchTask).toHaveAttribute('data-chat-task-state', 'working')
  await dock.locator('.chat-task-dock-stop-all').click()
  await expect.poll(async () => (await groupState(request)).botStoppedTaskIds).toContain('')
  await expect(dock).toContainText('2 done')
  await expect(dock.locator('.chat-task-dock-stop-all')).toHaveCount(0)
})

test('[C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write receipts into replies', async ({ page, request }) => {
  const group = baseGroup({
    members: [member(NOVA), member(PATCH), member(FORGE)],
    posts: [
      post('gpost_1', 1, '@Forge run the release build', [
        turn('gturn_forge_wait', 'gpost_1', FORGE, {
          status: 'waiting', operationId: 'trn_forge_1', hostTurnId: 'trn_forge_1',
          sessionId: FORGE.sessionId, endedAt: undefined, replyText: '',
          pendingRequest: {
            requestId: 'req_perm_1', turnId: 'trn_forge_1', kind: 'permission',
            payload: {
              tool: 'Bash', title: 'Run the release build?',
              description: 'Forge wants to run the release build in Release room.',
              command: 'pnpm build:release', allowAlways: true,
            },
          },
        }),
      ]),
      post('gpost_2', 2, '@Patch which tag should we ship', [
        turn('gturn_patch_wait', 'gpost_2', PATCH, {
          status: 'waiting', operationId: 'trn_patch_1', hostTurnId: 'trn_patch_1',
          sessionId: PATCH.sessionId, endedAt: undefined, replyText: '',
          pendingRequest: {
            requestId: 'req_q_1', turnId: 'trn_patch_1', kind: 'question',
            payload: {
              question: 'Which release tag should I use?',
              options: [{ label: 'v0.94.1' }, { label: 'v0.94.2' }],
            },
          },
        }),
      ]),
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: emptyHistory(),
      [PATCH.sessionId]: emptyHistory(),
      [FORGE.sessionId]: emptyHistory(),
    },
  })
  const workspace = await openReleaseRoom(page)
  const dock = workspace.locator('[aria-label="Member approvals"]')
  await expect(dock).toBeVisible()
  const chips = dock.locator('[data-request-member]')
  await expect(chips).toHaveCount(2)
  await expect(dock.locator('[data-request-member="gmem_forge"]')).toHaveAttribute('aria-selected', 'true')
  await expect(dock.getByText('Member approval · Bash · Forge')).toBeVisible()
  await expect(dock.getByText('Run the release build?')).toBeVisible()

  // I07: switch to Patch, edit the Other answer, switch away and back: state stays mounted.
  await dock.locator('[data-request-member="gmem_patch"]').click()
  const patchCard = dock.locator('[data-group-request-card="gmem_patch"]')
  await expect(patchCard).toBeVisible()
  await expect(dock.locator('[data-group-request-card="gmem_forge"]')).toBeHidden()
  await patchCard.getByPlaceholder('Other answer…').fill('v9-custom')
  await dock.locator('[data-request-member="gmem_forge"]').click()
  await expect(dock.locator('[data-group-request-card="gmem_forge"]')).toBeVisible()
  await dock.locator('[data-request-member="gmem_patch"]').click()
  await expect(patchCard.getByPlaceholder('Other answer…')).toHaveValue('v9-custom')

  // I08: Allow once answers Forge directly and leaves a receipt in Forge's reply; the question card survives.
  await dock.locator('[data-request-member="gmem_forge"]').click()
  await dock.getByRole('button', { name: 'Allow once' }).click()
  await expect(dock.locator('[data-group-request-card="gmem_forge"]')).toHaveCount(0)
  const forgeReceipt = workspace.getByRole('article', { name: 'Reply from Forge' }).last().locator('.chat-receipt')
  await expect(forgeReceipt).toContainText('Approval')
  await expect(forgeReceipt).toContainText('pnpm build:release')
  await expect(forgeReceipt).toContainText('Allow once')
  await expect(forgeReceipt).toContainText('You')
  await expect(workspace.locator('[data-group-request-card="gmem_patch"]')).toBeVisible()
  await expect(workspace.locator('[data-group-request-card="gmem_patch"]').getByPlaceholder('Other answer…'))
    .toHaveValue('v9-custom')
  await workspace.locator('[data-group-request-card="gmem_patch"]').getByRole('button', { name: 'Submit' }).click()
  await expect(dock).toHaveCount(0)
  const patchReceipt = workspace.getByRole('article', { name: 'Reply from Patch' }).last().locator('.chat-receipt')
  await expect(patchReceipt).toContainText('Answer')
  await expect(patchReceipt).toContainText('Which release tag should I use?')
  await expect(patchReceipt).toContainText('v9-custom')
  await expect(patchReceipt).toContainText('You')
  // User C4 decision: answers go directly to the host with a durable receipt
  // in the reply and intentionally do not add a room owner post.
  await expect(workspace.locator('.group-transcript .chat-row.chat-user')).toHaveCount(2)

  // I09 / I10: runtime requests for Allow for session and Deny through the real API.
  const textarea = workspace.locator('textarea')
  await textarea.fill('@Forge build again')
  await textarea.press('Enter')
  await expect(dock).toBeVisible()
  await dock.getByRole('button', { name: 'Allow for session' }).click()
  await expect(dock).toHaveCount(0)
  const sessionReply = workspace.getByRole('article', { name: 'Reply from Forge' }).last()
  await expect(sessionReply.locator('.chat-receipt')).toContainText('Allow for session')
  await expect(sessionReply).toContainText('Allowed for this session')

  await textarea.fill('@Forge build one more')
  await textarea.press('Enter')
  await expect(dock).toBeVisible()
  await dock.getByRole('button', { name: 'Deny' }).click()
  await expect(dock).toHaveCount(0)
  const deniedReply = workspace.getByRole('article', { name: 'Reply from Forge' }).last()
  const deniedReceipt = deniedReply.locator('.chat-receipt')
  await expect(deniedReceipt).toContainText('Deny')
  await expect(deniedReceipt).toHaveAttribute('data-tone', 'error')
  await expect(deniedReply).toContainText('Denied.')
})

test('[C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape', async ({ page, request }) => {
  const liveStart = new Date().toISOString()
  const group = baseGroup({
    members: [member(NOVA), member(PATCH)],
    posts: [
      post('gpost_1', 1, 'Start the release', [
        turn('gturn_nr', 'gpost_1', NOVA, {
          status: 'running', operationId: 'trn_nova_run', hostTurnId: 'trn_nova_run',
          sessionId: NOVA.sessionId, startedAt: liveStart, endedAt: undefined, replyText: '',
        }),
      ]),
      post('gpost_2', 2, 'Second for Nova', [
        turn('gturn_q1', 'gpost_2', NOVA, { status: 'queued', sessionId: NOVA.sessionId, startedAt: undefined, endedAt: undefined }),
      ]),
      post('gpost_3', 3, 'Third for Nova', [
        turn('gturn_q2', 'gpost_3', NOVA, { status: 'queued', sessionId: NOVA.sessionId, startedAt: undefined, endedAt: undefined }),
      ]),
      post('gpost_4', 4, 'Fourth for Nova', [
        turn('gturn_q3', 'gpost_4', NOVA, { status: 'queued', sessionId: NOVA.sessionId, startedAt: undefined, endedAt: undefined }),
      ]),
      post('gpost_5', 5, 'Patch work', [
        turn('gturn_pr', 'gpost_5', PATCH, {
          status: 'running', operationId: 'trn_patch_run', hostTurnId: 'trn_patch_run',
          sessionId: PATCH.sessionId, startedAt: liveStart, endedAt: undefined, replyText: '',
        }),
      ]),
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: {
        turns: [{ turnId: 'trn_nova_run', state: 'streaming', prompt: '', startedAt: liveStart }],
        items: [], requests: [],
      },
      [PATCH.sessionId]: {
        turns: [{ turnId: 'trn_patch_run', state: 'streaming', prompt: '', startedAt: liveStart }],
        items: [], requests: [],
      },
    },
  })
  const workspace = await openReleaseRoom(page)
  const queueDock = workspace.locator('[data-group-queue-count]')
  await expect(queueDock).toHaveAttribute('data-group-queue-count', '3')
  await expect(queueDock.locator('.chat-queue-target')).toHaveText(['→ Nova', '→ Nova', '→ Nova'])
  const queueItems = queueDock.locator('.chat-queue-item')
  await expect(queueItems).toHaveCount(3)

  // Busy seat: Steer is available (real harness capability), Send now is disabled with a reason.
  await expect(queueItems.first().getByRole('button', { name: 'Steer' })).toBeVisible()
  const sendDisabled = queueItems.first().getByRole('button', { name: 'Send now' })
  await expect(sendDisabled).toBeDisabled()
  await expect(sendDisabled).toHaveAttribute('title', 'Stop or wait for the current turn to send this now')

  // I13: Edit changes the queue text only; the owner post text stays intact.
  await queueItems.first().getByRole('button', { name: 'Edit' }).click()
  await queueDock.locator('.chat-queue-item input').fill('Edited second')
  await queueDock.getByRole('button', { name: 'Save' }).click()
  await expect(queueDock.locator('.chat-queue-item').first()).toContainText('Edited second')
  await expect(workspace.locator('.group-transcript')).toContainText('Second for Nova')
  await expect(workspace.locator('.group-transcript')).not.toContainText('Edited second')

  // I13: Delete removes a queued turn without deleting its owner post.
  const fourth = queueDock.locator('.chat-queue-item', { hasText: 'Fourth for Nova' })
  await fourth.getByRole('button', { name: 'Delete' }).click()
  await expect(queueDock).toHaveAttribute('data-group-queue-count', '2')
  await expect(workspace.locator('article[data-turn-id="gturn_q3"]')).toContainText('Removed from queue')
  await expect(workspace.locator('.group-transcript .chat-user', { hasText: 'Fourth for Nova' })).toBeVisible()

  // I11: Steer injects into the running seat turn over the real steer endpoint.
  const edited = queueDock.locator('.chat-queue-item', { hasText: 'Edited second' })
  await edited.getByRole('button', { name: 'Steer' }).click()
  await expect(queueDock).toHaveAttribute('data-group-queue-count', '1')
  const steered = workspace.locator('article[data-turn-id="gturn_q1"]')
  await expect(steered).toHaveAttribute('data-group-turn-state', 'steered')
  await expect(steered).toContainText('Steered into Nova’s running turn')
  await expect(workspace.locator('article[data-turn-id="gturn_nr"]')).toHaveAttribute('data-group-turn-state', 'working')
  await expect(queueDock.getByRole('button', { name: 'Send now' })).toBeDisabled()

  // I16: stop Nova alone; its queued turn is retained paused while Patch keeps running.
  await workspace.locator('article[data-turn-id="gturn_nr"] button[aria-label="Stop"]').click()
  await expect(page.getByText('Stopped Nova')).toBeVisible()
  await expect(workspace.locator('article[data-turn-id="gturn_nr"]')).toHaveAttribute('data-group-turn-state', 'stopped')
  await expect(queueDock).toContainText('Paused after stop')
  await expect(queueDock.getByRole('button', { name: 'Resume' })).toBeVisible()
  const pausedSend = queueDock.getByRole('button', { name: 'Send now' })
  await expect(pausedSend).toBeEnabled()
  await expect(workspace.locator('article[data-turn-id="gturn_pr"]')).toHaveAttribute('data-group-turn-state', 'working')

  // Stop Patch from the Members panel menu (per-member stop).
  await workspace.getByRole('complementary', { name: 'Group sidebar' })
    .getByRole('tab', { name: 'Members' }).click()
  const patchRow = workspace.locator('[data-group-member="Patch"]')
  await patchRow.click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Stop member' }).click()
  await expect(page.getByText('Stopped Patch')).toBeVisible()
  await expect(workspace.locator('article[data-turn-id="gturn_pr"]')).toHaveAttribute('data-group-turn-state', 'stopped')

  // I12: paused Send now dispatches the retained queued turn.
  await queueDock.getByRole('button', { name: 'Send now' }).click()
  await expect(workspace.locator('[data-group-queue-count]')).toHaveCount(0)
  await expect(workspace.locator('article[data-turn-id="gturn_q2"]')).toHaveAttribute('data-group-turn-state', 'working')

  // Queue another post while Nova is busy, then stop the room with Escape.
  const textarea = workspace.locator('textarea')
  await textarea.fill('@Nova queued before escape')
  await textarea.press('Enter')
  await expect(workspace.locator('[data-group-queue-count]')).toHaveAttribute('data-group-queue-count', '1')
  await textarea.focus()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Stopped Release room')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Release room, Stopped' })).toBeVisible()
  await expect(workspace.locator('[data-group-queue-count]')).toContainText('Paused after stop')

  // Resume clears the cutoff and dispatches; a new post continues after Stop.
  await workspace.locator('[data-group-queue-count]').getByRole('button', { name: 'Resume' }).click()
  await expect(workspace.locator('[data-group-queue-count]')).toHaveCount(0)
  await textarea.fill('@Patch after stop')
  await textarea.press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' }).last()).toContainText('Reviewed')
  await expect(page.getByRole('button', { name: /^Release room, (1 working|Idle)$/ })).toBeVisible()
})

test('[C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats', async ({ page, request }) => {
  const group = baseGroup({
    members: [member(NOVA), member(PATCH), member(FORGE)],
    posts: [
      post('gpost_1', 1, '@Nova plan the release', [
        turn('gturn_1', 'gpost_1', NOVA, {
          operationId: 'trn_nova_done', hostTurnId: 'trn_nova_done', sessionId: NOVA.sessionId,
          replyText: 'Plan ready. Review notes/plan.md.',
        }),
        turn('gturn_2', 'gpost_1', PATCH, {
          operationId: 'trn_patch_done', hostTurnId: 'trn_patch_done', sessionId: PATCH.sessionId,
          parentTurnId: 'gturn_1', parentMemberName: 'Nova', handoff: true, depth: 1,
          triggerKind: 'handoff', replyText: 'See notes/patch-notes.md.',
        }),
      ]),
      post('gpost_2', 2, '@Forge old work', [
        turn('gturn_forge_old', 'gpost_2', FORGE, {
          operationId: 'trn_forge_old', hostTurnId: 'trn_forge_old', sessionId: '',
          replyText: 'Forge old frozen reply.',
          frozen: {
            turn: { turnId: 'trn_forge_old', state: 'completed', prompt: '', startedAt: STAMP, endedAt: STAMP_END },
            items: [{
              ordinal: 1, turnId: 'trn_forge_old', kind: 'message.completed',
              payload: { messageId: 'm_forge_old', text: 'Forge old frozen reply.' },
              createdAt: STAMP, updatedAt: STAMP,
            }],
          },
        }),
      ]),
    ],
    files: [
      {
        groupId: GROUP_ID, memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group',
        hostId: 'hst_e2e', botId: 'bot_nova', path: 'notes/plan.md', change: 'created', updatedAt: STAMP,
      },
      {
        groupId: GROUP_ID, memberId: 'gmem_patch', memberName: 'Patch', workspaceKind: 'bot',
        hostId: 'hst_e2e', botId: 'bot_patch', path: 'notes/patch-notes.md', change: 'created', updatedAt: STAMP,
      },
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: {
        turns: [{
          turnId: 'trn_nova_done', state: 'completed', prompt: 'room wake',
          startedAt: STAMP, endedAt: STAMP_END,
          usage: { last: { totalTokens: 24000 }, modelContextWindow: 200000 },
        }],
        items: [{
          ordinal: 1, turnId: 'trn_nova_done', kind: 'message.completed',
          payload: { messageId: 'm_nova_done', text: 'Plan ready. Review `notes/plan.md`.' },
          createdAt: STAMP, updatedAt: STAMP,
        }],
        requests: [],
      },
      [PATCH.sessionId]: {
        turns: [{
          turnId: 'trn_patch_done', state: 'completed', prompt: 'room wake',
          startedAt: STAMP, endedAt: STAMP_END,
        }],
        items: [{
          ordinal: 1, turnId: 'trn_patch_done', kind: 'message.completed',
          payload: { messageId: 'm_patch_done', text: 'See `notes/patch-notes.md`.' },
          createdAt: STAMP, updatedAt: STAMP,
        }],
        requests: [],
      },
      [FORGE.sessionId]: emptyHistory(),
    },
    groupMemberFiles: {
      [GROUP_ID]: {
        gmem_patch: {
          '': [{ name: 'notes', path: 'notes', kind: 'directory' }],
          notes: [{ name: 'patch-notes.md', path: 'notes/patch-notes.md', kind: 'file', size: 18 }],
        },
      },
    },
    groupMemberFileContents: {
      [GROUP_ID]: {
        gmem_patch: {
          'notes/patch-notes.md': { content: 'Patch writer notes', etag: 'etag-patch-notes' },
        },
      },
    },
  })
  const workspace = await openReleaseRoom(page)

  // C02: one group timeline, no threads/rooms/chats menu.
  await expect(workspace.locator('.group-transcript')).toHaveCount(1)
  await expect(workspace.getByRole('button', { name: /New thread|Chats|New chat/i })).toHaveCount(0)
  await expect(workspace.locator('[data-group-thread], [data-room-thread]')).toHaveCount(0)

  // C03/I17: header reply chip, derived status pill + note; default side panel is Items.
  await expect(workspace.locator('.group-header-replies')).toContainText('Replies:')
  await expect(workspace.locator('.group-header-replies')).toContainText('Nova')
  const sideToggle = workspace.getByRole('button', {
    name: 'Side panel: Items, Members, Files', exact: true,
  })
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(sideToggle).toHaveAttribute('title', 'Side panel: Items, Members, Files')
  await expect(workspace.getByRole('button', { name: 'Items panel' })).toHaveCount(0)
  await expect(workspace.getByRole('button', { name: 'Members panel' })).toHaveCount(0)
  await expect(workspace.getByRole('button', { name: 'Files panel' })).toHaveCount(0)
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await expect(workspace.getByRole('tablist')).toHaveCount(1)
  await expect(sidebar.getByRole('tab', { name: /Items/ })).toHaveAttribute('aria-selected', 'true')

  // C09/I15: handoff line + target attribution.
  await expect(workspace.locator('.group-handoff-line')).toContainText('Nova asked Patch via @Patch')
  await expect(workspace.locator('article[data-turn-id="gturn_2"]')).toContainText('Hand-off from Nova')

  // C17: writer file links open in the member workspace tab with real content.
  const patchLink = workspace.locator('article[data-turn-id="gturn_2"] button.chat-file-link')
  await expect(patchLink).toHaveText('notes/patch-notes.md')
  await patchLink.click()
  const tabs = workspace.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(tabs.getByRole('tab', { name: 'Patch · patch-notes.md' })).toBeVisible()
  await expect(workspace.getByText('Patch writer notes')).toBeVisible()
  await tabs.getByRole('button', { name: 'Close Patch · patch-notes.md' }).click()

  // I18: Items filters, member seat rows, and re-add gets a new seat while old history stays frozen.
  const itemsPanel = sidebar.locator('[aria-label="Group items"]')
  await expect(itemsPanel.locator('[data-group-items-section="recent"]')).toContainText('plan the release')
  await itemsPanel.locator('[data-group-items-filter="gmem_nova"]').click()
  await expect(itemsPanel.locator('[data-group-items-filter="gmem_nova"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(itemsPanel.locator('[data-group-item-recent]')).toHaveCount(1)
  await itemsPanel.locator('[data-group-items-filter="all"]').click()
  await expect(itemsPanel.locator('[data-group-items-section="recent"] [data-group-item-recent]')).toHaveCount(3)

  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await expect(sidebar.locator('[data-group-member="Nova"] .group-member-seat')).toHaveText('seat · ses_group_nova')
  await expect(sidebar.locator('[data-group-member="Nova"]')).toContainText('Coordinator')
  const forgeRow = sidebar.locator('[data-group-member="Forge"]')
  await forgeRow.click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Remove Forge from room…' }).click()
  const confirm = page.getByRole('dialog', { name: 'Remove Forge from Release room?' })
  await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(sidebar.locator('[data-group-member="Forge"]')).toHaveCount(0)
  await expect(workspace.locator('article[data-turn-id="gturn_forge_old"]')).toContainText('Frozen snapshot')
  await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
  const manage = page.getByRole('dialog', { name: 'Manage members' })
  await manage.getByRole('checkbox', { name: /Forge/ }).check()
  await manage.getByRole('button', { name: 'Apply changes' }).click()
  await expect(manage).toHaveCount(0)
  const readded = sidebar.locator('[data-group-member="Forge"] .group-member-seat')
  await expect(readded).toBeVisible()
  await expect(readded).not.toHaveText('seat · ses_group_forge')
  await expect(workspace.locator('article[data-turn-id="gturn_forge_old"]')).toContainText('Forge old frozen reply.')

  // C21/I14: Reply prefill, live audience preview, context ring, recipient meta and quote.
  await sidebar.getByRole('tab', { name: /Items/ }).click()
  await workspace.locator('article[data-turn-id="gturn_1"]').getByRole('button', { name: 'Reply to Nova' }).click()
  const textarea = workspace.locator('textarea')
  await expect(textarea).toHaveValue('@Nova ')
  const audience = workspace.locator('[data-group-audience]')
  await expect(audience).toHaveAttribute('data-group-audience', 'member')
  await expect(audience).toContainText('Sends to Nova')
  await expect(workspace.locator('[data-chat-context-usage]')).toBeVisible()
  await expect(workspace.locator('[data-chat-context-usage]')).toHaveAttribute('title', /Context 12% used/)
  await expect(workspace.locator('.group-recipient-meta')).toContainText('Claude Code')
  await expect(workspace.locator('.group-recipient-meta')).toContainText('Ask every time')

  await textarea.fill('@Patch')
  await expect(audience).toContainText('Sends to Patch')
  const paragraph = workspace.locator('article[data-turn-id="gturn_1"] .chat-assistant p').first()
  const box = await paragraph.boundingBox()
  expect(box).not.toBeNull()
  if (box !== null) {
    await page.mouse.move(box.x + 4, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + Math.min(box.width - 2, 260), box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
  }
  const quoteButton = workspace.locator('[data-chat-selection-quote]')
  await expect(quoteButton).toBeVisible()
  await quoteButton.click()
  await expect(textarea).toHaveValue(/^@Nova\s[\s\S]*> Plan ready\./)
  await expect(workspace.locator('[data-group-audience]')).toContainText('Sends to Nova')

  // Drafts persist per room across reload.
  await textarea.fill('draft survives reload')
  await page.reload()
  await page.getByRole('button', { name: /^Release room, / }).click()
  const reloaded = page.locator('section[aria-label="Group workspace"]')
  await expect(reloaded.locator('textarea')).toHaveValue('draft survives reload')
})

test('[C15][C21][I21] compact command audience, live compacting/compacted/failed events and empty-audience rejection', async ({ page, request }) => {
  const group = baseGroup({
    members: [member(NOVA), member(PATCH)],
    replyMode: { kind: 'bot', botId: 'bot_nova' },
    posts: [],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: {
      [NOVA.sessionId]: emptyHistory(),
      [PATCH.sessionId]: emptyHistory(),
    },
  })
  const workspace = await openReleaseRoom(page)
  const textarea = workspace.locator('textarea')
  await textarea.fill('@Nova /compact keep decisions')
  await expect(workspace.locator('[data-group-audience]')).toHaveAttribute('data-group-audience', 'member')
  await expect(workspace.locator('[data-group-audience]')).toContainText('/compact → Nova')
  await textarea.press('Enter')
  await expect(workspace.locator('.group-command-chip').first()).toContainText('/compact keep decisions')

  let state = await groupState(request)
  let groupValue = state.groups.find((entry) => entry.id === GROUP_ID)!
  let compactPost = groupValue.posts.at(-1)
  let compactTurn = compactPost.turns.at(-1)
  let operationId = compactTurn.operationId as string
  await emit(request, 'context.compacting', { active: true }, { sessionId: NOVA.sessionId, turnId: operationId })
  const compactArticle = workspace.locator(`article[data-turn-id="${compactTurn.id}"]`)
  await expect(compactArticle).toContainText('Compacting…')
  await emit(request, 'context.compacted', {
    trigger: 'manual', preTokens: 140000, postTokens: 30000,
  }, { sessionId: NOVA.sessionId, turnId: operationId, ordinal: true })
  await expect(compactArticle).toContainText('Context compacted')
  await expect(compactArticle).toContainText('140k → 30k tokens')

  await textarea.fill('@Patch /compact')
  await expect(workspace.locator('[data-group-audience]')).toContainText('/compact → Patch')
  await textarea.press('Enter')
  state = await groupState(request)
  groupValue = state.groups.find((entry) => entry.id === GROUP_ID)!
  compactPost = groupValue.posts.at(-1)
  compactTurn = compactPost.turns.at(-1)
  operationId = compactTurn.operationId as string
  await emit(request, 'context.compacting', { active: true }, { sessionId: PATCH.sessionId, turnId: operationId })
  const failArticle = workspace.locator(`article[data-turn-id="${compactTurn.id}"]`)
  await expect(failArticle).toContainText('Compacting…')
  await emit(request, 'context.compact_failed', { error: 'Compaction failed for test' }, {
    sessionId: PATCH.sessionId, turnId: operationId, ordinal: true,
  })
  await expect(failArticle).toContainText('Context compaction failed')
  await expect(failArticle).toContainText('Compaction failed for test')

  // C08: replies set to mentions-only rejects /compact without an audience, keeping the draft.
  await workspace.locator('button[data-group-replies]').click()
  await page.getByRole('menuitemradio', { name: 'Only when mentioned' }).click()
  await expect(workspace.locator('button[data-group-replies]')).toHaveAttribute('aria-label', 'Replies: Only when mentioned')
  await textarea.fill('/compact')
  await textarea.press('Enter')
  await expect(workspace.locator('[role="alert"]').filter({ hasText: 'Mention a bot to compact, or change Replies.' })).toBeVisible()
  await expect(textarea).toHaveValue('/compact')
  state = await groupState(request)
  expect(state.groups.find((entry) => entry.id === GROUP_ID)!.posts).toHaveLength(2)
})

test('[C05][I20] optimistic post failure retry/discard and 2560 wide layout', async ({ page, request }) => {
  const group = baseGroup({
    members: [member(NOVA), member(PATCH)],
    posts: [],
  })
  await resetFixture(request, {
    groups: [group],
    botHistories: { [NOVA.sessionId]: emptyHistory(), [PATCH.sessionId]: emptyHistory() },
  })
  await page.setViewportSize({ width: 2560, height: 1440 })
  const workspace = await openReleaseRoom(page)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  const width = await workspace.locator('.chat-transcript').evaluate((element) => element.getBoundingClientRect().width)
  expect(width).toBeGreaterThan(1000)
  expect(width).toBeLessThanOrEqual(1121)

  const textarea = workspace.locator('textarea')
  let failures = 2
  await page.route('**/v1/groups/grp_release/posts', async (route) => {
    if (route.request().method() === 'POST' && failures > 0) {
      failures -= 1
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'internal', message: 'Network down' } }),
      })
      return
    }
    await route.continue()
  })
  await textarea.fill('@Nova retry me')
  await textarea.press('Enter')
  const failed = workspace.locator('[data-group-post-state="failed"]')
  await expect(failed).toContainText('retry me')
  await expect(failed).toContainText('Network down')
  await expect(textarea).toHaveValue('')
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(failed).toContainText('Network down')
  await failed.getByRole('button', { name: 'Discard' }).click()
  await expect(workspace.locator('[data-group-post-state="failed"]')).toHaveCount(0)
  await page.unroute('**/v1/groups/grp_release/posts')

  await textarea.fill('@Nova send after failures')
  await textarea.press('Enter')
  await expect(workspace.locator('.group-transcript .chat-user', { hasText: 'send after failures' })).toBeVisible()
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' }).last()).toContainText('Plan updated')
})

test('[C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks', async ({ page, request }) => {
  const liveStart = new Date().toISOString()
  const worker = {
    id: 'wrk_1', title: 'Ship release worker', status: 'running', branch: 'icode/ship-release',
    hostId: 'hst_e2e', repoId: 'repo_e2e', worktreeId: 'wt_worker', sessionId: 'ses_worker',
    botHostId: 'hst_e2e', botId: 'bot_nova', botChatId: 'ses_bot_nova_home',
    hostName: 'E2E Desktop', hostOnline: true, repoName: 'iCode',
    worktreePath: '/home/e2e/worktrees/wt_worker', createdAt: STAMP, updatedAt: STAMP,
  }
  const novaMember = member(NOVA)
  const group = baseGroup({
    members: [{ ...novaMember, activeWorkers: [worker] }, member(PATCH)],
    posts: [
      post('gpost_1', 1, '@Nova start the worker', [
        turn('gturn_1', 'gpost_1', NOVA, {
          status: 'running', operationId: 'trn_nova_live', hostTurnId: 'trn_nova_live',
          sessionId: NOVA.sessionId, startedAt: liveStart, endedAt: undefined, replyText: '',
          workers: [worker],
        }),
      ]),
    ],
  })
  await resetFixture(request, {
    groups: [group],
    botWorkers: { bot_nova: [worker] },
    botHistories: {
      [NOVA.sessionId]: {
        turns: [{ turnId: 'trn_nova_live', state: 'streaming', prompt: '', startedAt: liveStart }],
        items: [{
          ordinal: 1, turnId: 'trn_nova_live', kind: 'background_task.updated',
          payload: {
            id: 'bg_nova', taskId: 'bg_nova', kind: 'shell', label: 'Seat background check',
            state: 'working', startedAt: Date.now() - 1000, backgrounded: true,
          },
          createdAt: STAMP, updatedAt: STAMP,
        }],
        requests: [],
      },
      [PATCH.sessionId]: emptyHistory(),
      ses_bot_nova_home: emptyHistory(),
    },
  })
  const workspace = await openReleaseRoom(page)
  const strip = workspace.locator('[data-group-worker-strip]')
  await expect(strip).toContainText('Ship release worker')
  await expect(strip).toContainText('Worker dispatch')
  const dock = workspace.locator('[data-chat-task-dock]')
  await dock.locator('.chat-task-dock-toggle').click()
  await expect(dock).toContainText('Seat background check')
  await expect(dock).not.toContainText('Ship release worker')
  await expect(strip).not.toContainText('Seat background check')

  // Left Bot row follows the Bot Chat; group activity stays on the room row.
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Release room, 1 working' })).toBeVisible()

  // Worker strip matches the Background tasks dock geometry at every breakpoint.
  await expectMatchedDockGeometry(workspace, '1440x1000', (pane) => Math.min(800, pane - 40))
  await page.setViewportSize({ width: 2560, height: 1440 })
  await expectMatchedDockGeometry(workspace, '2560x1440', (pane) => Math.min(1120, pane - 64))
  await page.setViewportSize({ width: 900, height: 900 })
  await expectMatchedDockGeometry(workspace, '900x900', (pane) => pane - 28)
  await page.setViewportSize({ width: 800, height: 900 })
  await expectMatchedDockGeometry(workspace, '800x900', (pane) => pane - 28)
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Stopping the worker calls the real worker endpoint and never touches the seat task.
  await strip.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(async () => {
    const state = await groupState(request)
    return state.workers.bot_nova?.[0]?.status
  }).toBe('stopped')
  await expect(dock.locator('[data-chat-task-id="gmem_nova::bg_nova"]')).toHaveAttribute('data-chat-task-state', 'working')

  // Open remains wired for a dispatchable worker (separate Session navigation).
  await expect(strip.getByRole('button', { name: 'Open' })).toBeEnabled()
  // C20/C22: no prototype review tooling or container state leaked into the room surface.
  await expect(workspace.locator('[data-prototype], [data-concept-annotation]')).toHaveCount(0)
  await expect(workspace.getByText(/概念标注|Session 对照|场景 tabs/)).toHaveCount(0)
  await expect(workspace.getByRole('button', {
    name: 'Side panel: Items, Members, Files', exact: true,
  })).toBeVisible()
})

test('[C03][I17] one side panel toggle remembers the last tab and resets on room switch', async ({ page, request }) => {
  const first = baseGroup({
    members: [member(NOVA), member(PATCH), member(FORGE)],
    posts: [],
    pendingRequests: [],
    files: [],
  })
  const second = baseGroup({
    id: 'grp_second',
    name: 'Second room',
    folder: 'group-second-room',
    workspacePath: '/home/e2e/.icode/host/hst_e2e/bots/group-second-room',
    members: [member(NOVA), member(PATCH)],
    posts: [],
    pendingRequests: [],
    files: [],
  })
  await resetFixture(request, {
    groups: [first, second],
    botHistories: {
      [NOVA.sessionId]: emptyHistory(),
      [PATCH.sessionId]: emptyHistory(),
      [FORGE.sessionId]: emptyHistory(),
    },
  })
  const workspace = await openReleaseRoom(page)
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  const sideToggle = workspace.getByRole('button', {
    name: 'Side panel: Items, Members, Files', exact: true,
  })

  // Default: open on Items, one toggle, sidebar tablist is the only switcher.
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(sideToggle).toHaveAttribute('title', 'Side panel: Items, Members, Files')
  await expect(workspace.locator('header').getByRole('button')).toHaveCount(2)
  await expect(workspace.getByRole('tablist')).toHaveCount(1)
  await expect(sidebar.getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true')
  await expect(sidebar.getByRole('tab', { name: 'Members' }).locator('.font-mono')).toHaveText('3')

  // Sidebar × closes; the toggle reopens on Items.
  await sidebar.getByRole('button', { name: 'Close side panel' }).click()
  await expect(workspace.getByRole('complementary', { name: 'Group sidebar' })).toHaveCount(0)
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'false')
  await expect(workspace.getByRole('tablist')).toHaveCount(0)
  await sideToggle.click()
  await expect(sidebar.getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true')

  // Sidebar tabs swap panel content.
  await sidebar.getByRole('tab', { name: 'Items' }).click()
  await expect(sidebar.locator('[aria-label="Group items"]')).toBeVisible()
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await expect(sidebar.locator('[data-group-member="Nova"]')).toBeVisible()
  await expect(sidebar.getByText('3 bots · mention with @Name')).toBeVisible()
  await sidebar.getByRole('tab', { name: 'Files' }).click()
  await expect(sidebar.getByText('group-release-room', { exact: true })).toBeVisible()

  // Last-tab memory: Members -> close -> reopen stays on Members.
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await expect(sidebar.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')
  await sideToggle.click()
  await expect(workspace.getByRole('complementary', { name: 'Group sidebar' })).toHaveCount(0)
  await sideToggle.click()
  await expect(sidebar.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')
  await expect(sidebar.locator('[data-group-member="Nova"]')).toBeVisible()

  // Last-tab memory: Files -> close -> reopen stays on Files.
  await sidebar.getByRole('tab', { name: 'Files' }).click()
  await expect(sidebar.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
  await sideToggle.click()
  await expect(workspace.getByRole('complementary', { name: 'Group sidebar' })).toHaveCount(0)
  await sideToggle.click()
  await expect(sidebar.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
  await expect(sidebar.getByText('group-release-room', { exact: true })).toBeVisible()

  // Room switch resets to Items open.
  await page.getByRole('button', { name: /^Second room, / }).click()
  await expect(workspace.getByText('Second room', { exact: true })).toBeVisible()
  await expect(sideToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(sidebar.getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true')
})
