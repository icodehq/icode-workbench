import { expect, test } from '@playwright/test'

import { gotoChat, resetFixture } from './helpers'

test('matches the reviewed chat appearance in light mode', async ({ page, request }) => {
  await resetFixture(request, {
    requests: [{
      requestId: 'perm_visual', turnId: 'trn_default', kind: 'permission', state: 'pending',
      payload: { title: 'Run the visual check?', command: 'npm test' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
    queue: [{
      queueId: 'que_visual', position: 1, text: 'A queued follow-up',
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  await gotoChat(page, 'light')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('.chat-pane')).toHaveScreenshot('chat-light.png', { animations: 'disabled' })
})

test('matches the reviewed chat appearance in dark mode', async ({ page, request }) => {
  await resetFixture(request, {
    requests: [{
      requestId: 'perm_visual_dark', turnId: 'trn_default', kind: 'permission', state: 'pending',
      payload: { title: 'Run the visual check?', command: 'npm test' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  await gotoChat(page, 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('.chat-pane')).toHaveScreenshot('chat-dark.png', { animations: 'disabled' })
})
