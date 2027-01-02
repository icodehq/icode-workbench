import { expect, test } from '@playwright/test'

import { gotoChat, resetFixture } from './helpers'

test('uses the centered column and a windowed transcript at 2K', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const items = Array.from({ length: 500 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_wide',
    kind: 'message.completed',
    payload: { messageId: `w${index}`, text: `Wide message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_wide', state: 'completed', prompt: 'A very long conversation',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  await expect(page.locator('.chat-row')).toHaveCount(120)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)

  const viewport = page.viewportSize()
  expect(viewport).toMatchObject({ width: 2560, height: 1440 })
  const paneWidth = (await page.locator('.chat-pane').boundingBox())?.width ?? 0
  const scrollWidth = await page.locator('.chat-scroll').evaluate((element) => element.clientWidth)
  const transcript = await page.locator('.chat-transcript').boundingBox()
  const composer = await page.locator('.chat-composer-card').boundingBox()
  expect(transcript?.width ?? 0).toBeGreaterThanOrEqual(scrollWidth - 66)
  expect(transcript?.width ?? 0).toBeLessThanOrEqual(scrollWidth - 62)
  expect(composer?.width ?? 0).toBeGreaterThanOrEqual(paneWidth - 66)
  expect(composer?.width ?? 0).toBeLessThanOrEqual(paneWidth - 62)
  const transcriptCenter = (transcript?.x ?? 0) + (transcript?.width ?? 0) / 2
  const scrollCenter = await page.locator('.chat-scroll').evaluate((element) => (
    element.getBoundingClientRect().left + element.clientWidth / 2
  ))
  expect(Math.abs(transcriptCenter - scrollCenter)).toBeLessThanOrEqual(2)

  await page.locator('.chat-scroll').evaluate((element) => { element.scrollTop = 0 })
  await expect(page.locator('.chat-row')).toHaveCount(240)
  expect(errors).toEqual([])
  await expect(page.locator('.chat-pane')).toHaveScreenshot('chat-wide.png')
})


test('keeps background tasks and subagent rows inside the 2K column', async ({ page, request }) => {
  const stamp = '2026-01-01T00:00:00.000Z'
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_work', state: 'completed', prompt: 'Delegate',
      startedAt: stamp, endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_work', kind: 'subagent.updated',
        payload: {
          id: 'agent_1', groupId: 'trn_work', label: 'Audit', state: 'working',
          prompt: 'Inspect auth', startedAt: Date.now() - 2_000, taskId: 'task_agent',
        },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 2, turnId: 'trn_work', kind: 'background_task.updated',
        payload: {
          id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt: Date.now() - 2_000, backgrounded: true,
          summary: 'Listening on 3000',
        },
        createdAt: stamp, updatedAt: stamp,
      },
    ],
    requests: [],
    subagentTranscripts: {
      agent_1: [{
        ordinal: 3, turnId: 'trn_work', kind: 'message.completed', agentId: 'agent_1',
        payload: { messageId: 'cm1', text: 'Found the auth bug' },
        createdAt: stamp, updatedAt: stamp,
      }],
    },
  })
  await gotoChat(page)
  expect(page.viewportSize()).toMatchObject({ width: 2560, height: 1440 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)

  const paneWidth = (await page.locator('.chat-pane').boundingBox())?.width ?? 0
  const dock = await page.locator('.chat-task-dock').boundingBox()
  expect(dock?.width ?? 0).toBeGreaterThanOrEqual(paneWidth - 66)
  expect(dock?.width ?? 0).toBeLessThanOrEqual(paneWidth - 62)
  const composerBox = await page.locator('.chat-composer').boundingBox()
  const composerCenter = (composerBox?.x ?? 0) + (composerBox?.width ?? 0) / 2
  expect(Math.abs((dock?.x ?? 0) + (dock?.width ?? 0) / 2 - composerCenter)).toBeLessThanOrEqual(2)

  await page.locator('.chat-subagent-open').click()
  await expect(page.locator('.chat-subagent-view')).toContainText('Found the auth bug')
  const bar = await page.locator('.chat-subagent-bar-status').boundingBox()
  expect(bar?.width ?? 0).toBeGreaterThanOrEqual(paneWidth - 66)
  expect(bar?.width ?? 0).toBeLessThanOrEqual(paneWidth - 62)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
})
