import { expect, test, type Page } from '@playwright/test'
import { resetFixture } from './helpers'

const HOST_ID = 'hst_e2e'
const T0 = '2026-12-30T10:00:00.000Z'

function botFixture(
  id: string,
  name: string,
  role: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id, name, role, avatarShape: 'orb', avatarColor: 'ink', harness: 'claude',
    providerId: '', permissionMode: 'ask', model: '', instructions: '',
    workspacePath: `/home/e2e/.icode/bots/${id}`, workspaceManaged: true,
    coordinatorApprovals: false, createdAt: T0, updatedAt: T0,
    ...extra,
  }
}

function groupMember(
  id: string,
  botId: string,
  name: string,
  role: string,
): Record<string, unknown> {
  return {
    id, botHostId: HOST_ID, botId, name, role,
    avatarShape: 'orb', avatarColor: 'ink', hostName: 'E2E Desktop',
    hostOnline: true, presence: 'idle', joinedAt: T0,
  }
}

async function gotoWorkbench(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: /^Yancy, / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Nova, / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Scout 8Q2K, / })).toBeVisible()
}

async function openBotSettings(page: Page, botName: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${botName}, `) }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  await expect(page.getByRole('heading', { name: 'Bot settings' })).toBeVisible()
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request, {
    turns: [], items: [], requests: [],
    bots: [
      botFixture('bot_yancy', 'Yancy', 'Coordinator', {
        permissionMode: 'accept-edits',
        manageBots: { enabled: false, maxSubBots: 5, maxDepth: 1 },
      }),
      botFixture('bot_nova', 'Nova', 'Chief of Staff', {
        manageBots: { enabled: false, maxSubBots: 5, maxDepth: 1 },
      }),
      botFixture('bot_scout', 'Scout 8Q2K', 'Researcher', {
        createdBy: { hostId: HOST_ID, botId: 'bot_yancy' },
        manageBots: { enabled: false, maxSubBots: 5, maxDepth: 1 },
      }),
    ],
    botAudit: [
      {
        id: 'baud_create', actorHostId: HOST_ID, actorBotId: 'bot_yancy', actorChatId: 'ses_yancy',
        action: 'bot.create', targetHostId: HOST_ID, targetBotId: 'bot_scout', targetGroupId: '',
        detail: { name: 'Scout 8Q2K' }, createdAt: '2026-12-30T10:01:00.000Z',
      },
      {
        id: 'baud_group_create', actorHostId: HOST_ID, actorBotId: 'bot_yancy', actorChatId: 'ses_yancy',
        action: 'group.create', targetHostId: HOST_ID, targetBotId: '', targetGroupId: 'grp_team',
        detail: { name: 'Team 8Q2K' }, createdAt: '2026-12-30T10:02:00.000Z',
      },
      {
        id: 'baud_group_post', actorHostId: HOST_ID, actorBotId: 'bot_yancy', actorChatId: 'ses_yancy',
        action: 'group.post', targetHostId: HOST_ID, targetBotId: '', targetGroupId: 'grp_team',
        detail: { postId: 'gpost_bot' }, createdAt: '2026-12-30T10:03:00.000Z',
      },
    ],
  })
})

test('persists supervisor capability, quotas, lineage, and recent operations', async ({ page, request }) => {
  await gotoWorkbench(page)

  await openBotSettings(page, 'Yancy')
  const manageSwitch = page.getByRole('switch', { name: /Can manage bots/ })
  await expect(manageSwitch).not.toBeChecked()
  await expect(page.getByText('Only supervisor bots with this permission can manage bots and rooms.')).toBeVisible()
  const maxSubBots = page.getByRole('spinbutton', { name: 'Max sub-bots' })
  const maxDepth = page.getByRole('spinbutton', { name: 'Max depth' })
  await expect(maxSubBots).toHaveValue('5')
  await expect(maxDepth).toHaveValue('1')

  await manageSwitch.check()
  await maxSubBots.fill('3')
  await maxDepth.fill('0')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  const saved = await (await request.get('/v1/e2e/state')).json()
  expect(saved.bots.find((bot: { id: string }) => bot.id === 'bot_yancy').manageBots).toEqual({
    enabled: true, maxSubBots: 3, maxDepth: 0,
  })

  await page.reload()
  await expect(page.getByRole('button', { name: /^Yancy, / })).toBeVisible()
  await openBotSettings(page, 'Yancy')
  await expect(page.getByRole('switch', { name: /Can manage bots/ })).toBeChecked()
  await expect(page.getByRole('spinbutton', { name: 'Max sub-bots' })).toHaveValue('3')
  await expect(page.getByRole('spinbutton', { name: 'Max depth' })).toHaveValue('0')

  // Recent operations shows the supervisor's audit entries, newest first.
  const rows = page.locator('[data-bot-audit-entry]')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toHaveAttribute('data-bot-audit-entry', 'group.post')
  await expect(rows.nth(0)).toContainText('Yancy')
  await expect(rows.nth(1)).toHaveAttribute('data-bot-audit-entry', 'group.create')
  await expect(rows.nth(2)).toHaveAttribute('data-bot-audit-entry', 'bot.create')
  await expect(rows.nth(2)).toContainText('Scout 8Q2K')

  // Recruited bot settings show lineage and its own target audit entry.
  await openBotSettings(page, 'Scout 8Q2K')
  await expect(page.locator('[data-bot-lineage="bot_yancy"]')).toContainText('Created by Yancy')
  await expect(page.locator('[data-bot-audit-entry]')).toHaveCount(1)
  await expect(page.locator('[data-bot-audit-entry="bot.create"]')).toContainText('Yancy')

  // Regular bots keep the capability off and see an empty operations list.
  await openBotSettings(page, 'Nova')
  await expect(page.getByRole('switch', { name: /Can manage bots/ })).not.toBeChecked()
  await expect(page.getByRole('spinbutton', { name: 'Max sub-bots' })).toHaveValue('5')
  await expect(page.getByRole('spinbutton', { name: 'Max depth' })).toHaveValue('1')
  await expect(page.locator('[data-bot-lineage]')).toHaveCount(0)
  await expect(page.locator('[data-bot-audit-empty]')).toHaveText('No operations yet')
})

test('renders a bot-authored room post with its author and the mentioned bot reply', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [], items: [], requests: [],
    bots: [
      botFixture('bot_yancy', 'Yancy', 'Coordinator', {
        permissionMode: 'accept-edits',
        manageBots: { enabled: true, maxSubBots: 5, maxDepth: 1 },
      }),
      botFixture('bot_scout', 'Scout 8Q2K', 'Researcher', {
        createdBy: { hostId: HOST_ID, botId: 'bot_yancy' },
        manageBots: { enabled: false, maxSubBots: 5, maxDepth: 1 },
      }),
    ],
    groups: [{
      id: 'grp_team', name: 'Team 8Q2K', hostId: HOST_ID, hostName: 'E2E Desktop',
      hostOnline: true, folder: 'group-team-8q2k',
      workspacePath: `/home/e2e/.icode/host/${HOST_ID}/bots/group-team-8q2k`,
      stopped: false, replyMode: { kind: 'mentions' }, localMemberCount: 2,
      createdAt: T0, updatedAt: '2026-12-30T10:04:00.000Z',
      members: [
        groupMember('gmem_yancy', 'bot_yancy', 'Yancy', 'Coordinator'),
        groupMember('gmem_scout', 'bot_scout', 'Scout 8Q2K', 'Researcher'),
      ],
      posts: [
        {
          id: 'gpost_bot', groupId: 'grp_team', seq: 1,
          text: '@Scout 8Q2K inspect the room and report back.',
          handoffLimitReached: false, unasked: false,
          author: { kind: 'bot', hostId: HOST_ID, botId: 'bot_yancy', name: 'Yancy' },
          attachments: [], createdAt: '2026-12-30T10:03:00.000Z',
          turns: [{
            id: 'gturn_scout', postId: 'gpost_bot', groupId: 'grp_team',
            memberId: 'gmem_scout', memberName: 'Scout 8Q2K', memberRole: 'Researcher',
            avatarShape: 'orb', avatarColor: 'ink', depth: 0, attempt: 1,
            status: 'completed', triggerKind: 'mention',
            replyText: 'Scout 8Q2K reply under the supervisor post.',
            createdAt: '2026-12-30T10:03:01.000Z',
            startedAt: '2026-12-30T10:03:01.000Z',
            endedAt: '2026-12-30T10:03:05.000Z',
            updatedAt: '2026-12-30T10:03:05.000Z',
          }],
          receipts: [],
        },
        {
          id: 'gpost_owner', groupId: 'grp_team', seq: 2,
          text: 'Owner note in the room.',
          handoffLimitReached: false, unasked: true,
          attachments: [], createdAt: '2026-12-30T10:04:00.000Z',
          turns: [], receipts: [],
        },
      ],
      pendingRequests: [], files: [],
    }],
  })
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await page.getByRole('button', { name: /^Team 8Q2K, / }).click()
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace).toBeVisible()
  const transcript = workspace.locator('.group-transcript')

  const botPost = transcript.getByRole('article', { name: 'Post from Yancy' })
  await expect(botPost).toBeVisible()
  await expect(botPost).toHaveAttribute('data-group-post-author', 'bot_yancy')
  await expect(botPost.locator('.bot-avatar')).toHaveCount(1)
  await expect(botPost.locator('.group-reply-name')).toHaveText('Yancy')
  await expect(botPost.locator('[data-group-post-bot-marker]')).toHaveText('Bot')
  await expect(botPost.locator('.group-mention')).toHaveText('@Scout 8Q2K')
  await expect(botPost).toContainText('inspect the room and report back.')
  await expect(botPost.locator('.chat-user')).toHaveCount(0)

  const scoutReply = transcript.getByRole('article', { name: 'Reply from Scout 8Q2K' })
  await expect(scoutReply).toContainText('Scout 8Q2K reply under the supervisor post.')

  // Owner posts keep the existing owner bubble without an author marker.
  await expect(transcript.locator('.chat-user .chat-user-text')).toContainText('Owner note in the room.')
  await expect(transcript.locator('[data-group-post-author]')).toHaveCount(1)
})
