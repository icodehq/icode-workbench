import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { emit, resetFixture } from './helpers'

const STAMP = '2026-01-01T00:00:00.000Z'
const STAMP_END = '2026-01-01T00:00:12.000Z'
const ROOM_ID = 'grp_scroll'
const OTHER_ROOM_ID = 'grp_scroll_other'
const NOVA_SESSION = 'ses_group_scroll_nova'
const PATCH_SESSION = 'ses_group_scroll_patch'
const LIVE_TURN_ID = 'gturn_scroll_live'
const LIVE_OP_ID = 'trn_scroll_live'

interface SeatSpec {
  id: string
  botId: string
  name: string
  role: string
  shape: string
  color: string
  sessionId: string
}

const NOVA: SeatSpec = {
  id: 'gmem_nova', botId: 'bot_nova', name: 'Nova', role: 'Chief of Staff',
  shape: 'orb', color: 'ink', sessionId: NOVA_SESSION,
}
const PATCH: SeatSpec = {
  id: 'gmem_patch', botId: 'bot_patch', name: 'Patch', role: 'Maintainer',
  shape: 'hex', color: 'cobalt', sessionId: PATCH_SESSION,
}

function member(spec: SeatSpec) {
  return {
    id: spec.id,
    botHostId: 'hst_e2e',
    botId: spec.botId,
    name: spec.name,
    role: spec.role,
    avatarShape: spec.shape,
    avatarColor: spec.color,
    hostName: 'E2E Desktop',
    hostOnline: true,
    presence: 'idle',
    sessionId: spec.sessionId,
    joinedAt: STAMP,
  }
}

function turnBase(id: string, postId: string, groupId: string, seat: SeatSpec) {
  return {
    id,
    postId,
    groupId,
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
  }
}

function historyPosts(groupId: string, prefix: string, count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => {
    const seq = index + 1
    return {
      id: `gpost_${prefix}_${seq}`,
      groupId,
      seq,
      text: `@Nova ${prefix} history item ${seq} — checking transcript scroll parity.`,
      unasked: false,
      attachments: [],
      createdAt: STAMP,
      turns: [{
        ...turnBase(`gturn_${prefix}_${seq}`, `gpost_${prefix}_${seq}`, groupId, NOVA),
        replyText: `Reply ${seq}: scroll parity reply line one.\nline two for transcript height.`,
      }],
      receipts: [],
    }
  })
}

function baseGroup(
  id: string,
  name: string,
  posts: Array<Record<string, unknown>>,
  replyBot = 'bot_nova',
) {
  return {
    id,
    name,
    hostId: 'hst_e2e',
    hostName: 'E2E Desktop',
    hostOnline: true,
    folder: `group-${id}`,
    workspacePath: `/home/e2e/.icode/host/hst_e2e/bots/group-${id}`,
    stopped: false,
    replyMode: { kind: 'bot', botId: replyBot },
    localMemberCount: 2,
    revision: 1,
    createdAt: STAMP,
    updatedAt: STAMP,
    members: [member(NOVA), member(PATCH)],
    posts,
    pendingRequests: [],
    files: [],
  }
}

async function resetScrollFixture(
  request: APIRequestContext,
  options: { liveTurn?: boolean; otherRoom?: boolean; replyBot?: string } = {},
): Promise<void> {
  const novaHistory: { turns: unknown[]; items: unknown[]; requests: unknown[] } = {
    turns: [], items: [], requests: [],
  }
  const posts = historyPosts(ROOM_ID, 'room', 16)
  if (options.liveTurn === true) {
    const startedAt = new Date().toISOString()
    posts.push({
      id: 'gpost_room_live',
      groupId: ROOM_ID,
      seq: posts.length + 1,
      text: '@Nova live streaming probe',
      unasked: false,
      attachments: [],
      createdAt: STAMP,
      receipts: [],
      turns: [{
        ...turnBase(LIVE_TURN_ID, 'gpost_room_live', ROOM_ID, NOVA),
        status: 'running',
        operationId: LIVE_OP_ID,
        hostTurnId: LIVE_OP_ID,
        sessionId: NOVA_SESSION,
        replyText: '',
        startedAt,
        endedAt: undefined,
      }],
    })
    novaHistory.turns.push({ turnId: LIVE_OP_ID, state: 'streaming', prompt: '', startedAt: STAMP })
  }
  const groups = [baseGroup(ROOM_ID, 'Scroll room', posts, options.replyBot ?? 'bot_nova')]
  if (options.otherRoom === true) {
    groups.push(baseGroup(OTHER_ROOM_ID, 'Scroll room two', historyPosts(OTHER_ROOM_ID, 'other', 14)))
  }
  await resetFixture(request, {
    groups,
    botHistories: {
      [NOVA_SESSION]: novaHistory,
      [PATCH_SESSION]: { turns: [], items: [], requests: [] },
    },
  })
}

async function gotoWorkbench(page: Page, locale = 'en'): Promise<void> {
  await page.addInitScript((value) => {
    localStorage.setItem('icode.desktop.locale', value)
    localStorage.setItem('icode.desktop.theme', 'light')
  }, locale)
  await page.goto('/')
  await expect(page.getByRole('button', { name: /^Scroll room[,，]\s*/ })).toBeVisible()
}

async function openRoom(page: Page, name: string): Promise<Locator> {
  await page.getByRole('button', { name: new RegExp(`^${name}[,，]\\s*`) }).click()
  const workspace = page.locator('section:has(> header)')
  await expect(workspace).toBeVisible()
  await expect(workspace.locator('header')).toContainText(name)
  await expect(workspace.locator('textarea')).toBeEnabled()
  return workspace
}

function scrollDistance(scroll: Locator): Promise<number> {
  return scroll.evaluate((element) => (
    element.scrollHeight - element.scrollTop - element.clientHeight
  ))
}

async function expectAtBottom(scroll: Locator): Promise<void> {
  await expect.poll(() => scrollDistance(scroll)).toBeLessThanOrEqual(2)
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
  }))
}

async function expectHiddenJump(jump: Locator): Promise<void> {
  await expect(jump).toHaveAttribute('data-shown', 'false')
  await expect(jump).toHaveAttribute('aria-hidden', 'true')
  expect(await jump.evaluate((element) => element.hasAttribute('inert'))).toBe(true)
  expect(await jump.evaluate((element) => element.tabIndex)).toBe(-1)
}

async function expectShownJump(jump: Locator): Promise<void> {
  await expect(jump).toHaveAttribute('data-shown', 'true')
  expect(await jump.getAttribute('aria-hidden')).toBeNull()
  expect(await jump.evaluate((element) => element.hasAttribute('inert'))).toBe(false)
  expect(await jump.evaluate((element) => element.tabIndex)).toBe(0)
}

test('opens at the bottom with Jump to latest hidden and follows new content', async ({ page, request }) => {
  await resetScrollFixture(request, { liveTurn: true })
  await gotoWorkbench(page)
  const workspace = await openRoom(page, 'Scroll room')
  const scroll = workspace.locator('.chat-scroll')
  const jump = workspace.locator('.chat-viewport > .chat-jump')

  await expect(workspace.locator('.group-transcript')).toContainText('room history item 16')
  await expectAtBottom(scroll)
  await expect(jump).toHaveAttribute('aria-label', 'Jump to latest')
  expect(await jump.evaluate((element) => (
    element.parentElement?.classList.contains('chat-viewport') === true
  ))).toBe(true)
  await expectHiddenJump(jump)

  // A new post lands while the reader is at the bottom → the view follows.
  const beforeHeight = await scroll.evaluate((element) => element.scrollHeight)
  const response = await request.post(`/v1/groups/${ROOM_ID}/posts`, {
    data: { text: '@Nova pinned new post' },
  })
  expect(response.ok()).toBe(true)
  await expect(workspace.locator('.group-transcript')).toContainText('pinned new post')
  await expect.poll(async () => {
    const metrics = await scroll.evaluate((element) => ({
      height: element.scrollHeight,
      distance: element.scrollHeight - element.scrollTop - element.clientHeight,
    }))
    return metrics.height > beforeHeight && metrics.distance <= 2
  }).toBe(true)
  await expectHiddenJump(jump)

  // A streaming reply grows while the reader is at the bottom → still follows.
  const beforeStream = await scroll.evaluate((element) => element.scrollHeight)
  await emit(request, 'message.delta', {
    text: Array.from({ length: 8 }, (_, index) => `Streaming scroll parity line ${index + 1}.`).join('\n'),
  }, { sessionId: NOVA_SESSION, turnId: LIVE_OP_ID })
  await expect(workspace.locator('.group-transcript')).toContainText('Streaming scroll parity line 8.')
  await expect.poll(async () => {
    const metrics = await scroll.evaluate((element) => ({
      height: element.scrollHeight,
      distance: element.scrollHeight - element.scrollTop - element.clientHeight,
    }))
    return metrics.height > beforeStream && metrics.distance <= 2
  }).toBe(true)
  await expectHiddenJump(jump)
})

test('uses the 90px at-bottom threshold and floats Jump to latest above the composer', async ({ page, request }) => {
  await resetScrollFixture(request)
  await gotoWorkbench(page)
  const workspace = await openRoom(page, 'Scroll room')
  const scroll = workspace.locator('.chat-scroll')
  const jump = workspace.locator('.chat-viewport > .chat-jump')
  await expectAtBottom(scroll)

  // A tiny scroll (<90px) stays pinned: no button, and new content still follows.
  await scroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight - 50
  })
  await expectHiddenJump(jump)
  const beforeHeight = await scroll.evaluate((element) => element.scrollHeight)
  const response = await request.post(`/v1/groups/${ROOM_ID}/posts`, {
    data: { text: '@Nova tiny scroll post' },
  })
  expect(response.ok()).toBe(true)
  await expect(workspace.locator('.group-transcript')).toContainText('tiny scroll post')
  await expect.poll(async () => {
    const metrics = await scroll.evaluate((element) => ({
      height: element.scrollHeight,
      distance: element.scrollHeight - element.scrollTop - element.clientHeight,
    }))
    return metrics.height > beforeHeight && metrics.distance <= 2
  }).toBe(true)
  await expectHiddenJump(jump)

  // Beyond 90px the button shows at the bottom centre of the conversation
  // viewport, above the composer.
  await scroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight - element.clientHeight - 120
  })
  await expectShownJump(jump)
  await expect(jump).toHaveCSS('opacity', '1')
  await expect(jump).toHaveCSS('pointer-events', 'auto')
  const jumpBox = await jump.boundingBox()
  const viewportBox = await workspace.locator('.chat-viewport').boundingBox()
  const composerBox = await workspace.locator('.chat-composer').boundingBox()
  expect(jumpBox).not.toBeNull()
  expect(viewportBox).not.toBeNull()
  expect(composerBox).not.toBeNull()
  if (jumpBox !== null && viewportBox !== null && composerBox !== null) {
    const jumpCenter = jumpBox.x + jumpBox.width / 2
    const viewportCenter = viewportBox.x + viewportBox.width / 2
    expect(Math.abs(jumpCenter - viewportCenter)).toBeLessThanOrEqual(1.5)
    const bottomGap = viewportBox.y + viewportBox.height - (jumpBox.y + jumpBox.height)
    expect(bottomGap).toBeGreaterThanOrEqual(8)
    expect(bottomGap).toBeLessThanOrEqual(16)
    expect(jumpBox.y + jumpBox.height).toBeLessThanOrEqual(composerBox.y)
  }

  // Back at the bottom the button hides again.
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expectHiddenJump(jump)
})

test('does not yank a scrolled-up reader and resumes following from Jump to latest', async ({ page, request }) => {
  await resetScrollFixture(request, { liveTurn: true, replyBot: 'bot_patch' })
  await gotoWorkbench(page)
  const workspace = await openRoom(page, 'Scroll room')
  const scroll = workspace.locator('.chat-scroll')
  const jump = workspace.locator('.chat-viewport > .chat-jump')
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)

  await scroll.hover()
  await page.mouse.wheel(0, -700)
  await expectShownJump(jump)
  const before = await scroll.evaluate((element) => element.scrollTop)
  expect(await scrollDistance(scroll)).toBeGreaterThan(90)

  // New post + reply while reading history: position stays put. Rows below
  // the virtual window stay unmounted until the reader returns to them.
  const posted = await request.post(`/v1/groups/${ROOM_ID}/posts`, {
    data: { text: 'scrolled up post' },
  })
  expect(posted.ok()).toBe(true)
  await settle(page)
  expect(Math.abs(await scroll.evaluate((element) => element.scrollTop) - before)).toBeLessThanOrEqual(1)
  await expectShownJump(jump)

  // Optimistic post while reading history: appears without moving the view.
  let releasePost: () => void = () => {}
  let postIntercepted = false
  const heldPost = new Promise<void>((resolve) => { releasePost = resolve })
  await page.route(`**/v1/groups/${ROOM_ID}/posts`, async (route) => {
    postIntercepted = true
    await heldPost
    await route.continue()
  })
  const textarea = workspace.locator('textarea')
  const postResponse = page.waitForResponse((response) => (
    response.url().includes(`/v1/groups/${ROOM_ID}/posts`) && response.request().method() === 'POST'
  ))
  await textarea.fill('optimistic while scrolled up')
  await textarea.press('Enter')
  await expect.poll(() => postIntercepted).toBe(true)
  await settle(page)
  expect(Math.abs(await scroll.evaluate((element) => element.scrollTop) - before)).toBeLessThanOrEqual(1)
  await expectShownJump(jump)
  releasePost()
  await postResponse
  await settle(page)
  await page.unroute(`**/v1/groups/${ROOM_ID}/posts`)
  expect(Math.abs(await scroll.evaluate((element) => element.scrollTop) - before)).toBeLessThanOrEqual(1)
  await expectShownJump(jump)

  // Streaming reply growth while reading history: no yank, button stays.
  await emit(request, 'message.delta', {
    text: Array.from({ length: 8 }, (_, index) => `Scrolled-up stream line ${index + 1}.`).join('\n'),
  }, { sessionId: NOVA_SESSION, turnId: LIVE_OP_ID })
  await settle(page)
  expect(Math.abs(await scroll.evaluate((element) => element.scrollTop) - before)).toBeLessThanOrEqual(1)
  await expectShownJump(jump)

  // Clicking Jump to latest returns to the bottom, reveals the rows that
  // arrived while scrolled up, hides the button and resumes following.
  await jump.click()
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)
  await expect(workspace.locator('.chat-pending')).toHaveCount(0)
  await expect(workspace.locator('.group-transcript .chat-row.chat-user').last())
    .toContainText('optimistic while scrolled up')
  const transcript = workspace.locator('.group-transcript')
  await expect(transcript).toContainText('scrolled up post')
  await expect(transcript).toContainText('Reviewed the change — looks good to me.')
  await expect(transcript).toContainText('Scrolled-up stream line 8.')

  const beforeFollow = await scroll.evaluate((element) => element.scrollHeight)
  await textarea.fill('after jump follow')
  await textarea.press('Enter')
  await expect(workspace.locator('.group-transcript .chat-row.chat-user').last())
    .toContainText('after jump follow')
  await expect.poll(async () => {
    const metrics = await scroll.evaluate((element) => ({
      height: element.scrollHeight,
      distance: element.scrollHeight - element.scrollTop - element.clientHeight,
    }))
    return metrics.height > beforeFollow && metrics.distance <= 2
  }).toBe(true)
  await expectHiddenJump(jump)
})

test('switching rooms starts at the bottom with Jump to latest hidden', async ({ page, request }) => {
  await resetScrollFixture(request, { otherRoom: true })
  await gotoWorkbench(page)
  const workspace = await openRoom(page, 'Scroll room')
  const jump = workspace.locator('.chat-viewport > .chat-jump')
  let scroll = workspace.locator('.chat-scroll')
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)

  await scroll.evaluate((element) => { element.scrollTop = 200 })
  await expectShownJump(jump)

  await page.getByRole('button', { name: /^Scroll room two[,，]\s*/ }).click()
  await expect(workspace.locator('header')).toContainText('Scroll room two')
  await expect(workspace.locator('.group-transcript')).toContainText('other history item 14')
  scroll = workspace.locator('.chat-scroll')
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)

  await scroll.evaluate((element) => { element.scrollTop = 150 })
  await expectShownJump(jump)

  await page.getByRole('button', { name: /^Scroll room[,，]\s*/ }).click()
  await expect(workspace.locator('header')).toContainText('Scroll room')
  await expect(workspace.locator('.group-transcript')).toContainText('room history item 16')
  scroll = workspace.locator('.chat-scroll')
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)
})

test('shows 跳到最新 for the jump button in zh-CN', async ({ page, request }) => {
  await resetScrollFixture(request)
  await gotoWorkbench(page, 'zh-CN')
  const workspace = await openRoom(page, 'Scroll room')
  const scroll = workspace.locator('.chat-scroll')
  const jump = workspace.locator('.chat-viewport > .chat-jump')
  await expectAtBottom(scroll)
  await expectHiddenJump(jump)
  await expect(jump).toHaveAttribute('aria-label', '跳到最新')

  await scroll.evaluate((element) => { element.scrollTop = 200 })
  await expectShownJump(jump)
  await expect(jump).toHaveAttribute('aria-label', '跳到最新')
  await expect(page.getByRole('button', { name: '跳到最新' })).toHaveCount(1)
  await jump.hover()
  await expect(page.getByRole('tooltip')).toHaveText('跳到最新')
})
