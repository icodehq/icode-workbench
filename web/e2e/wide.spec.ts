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
  const transcript = await page.locator('.chat-transcript').boundingBox()
  const composer = await page.locator('.chat-composer textarea').boundingBox()
  expect(transcript?.width ?? 0).toBeGreaterThanOrEqual(798)
  expect(transcript?.width ?? 0).toBeLessThanOrEqual(802)
  expect(composer?.width ?? 0).toBeGreaterThanOrEqual(798)
  expect(composer?.width ?? 0).toBeLessThanOrEqual(802)
  const transcriptCenter = (transcript?.x ?? 0) + (transcript?.width ?? 0) / 2
  const scrollCenter = await page.locator('.chat-scroll').evaluate((element) => (
    element.getBoundingClientRect().left + element.clientWidth / 2
  ))
  expect(Math.abs(transcriptCenter - scrollCenter)).toBeLessThanOrEqual(2)

  await page.locator('.chat-scroll').evaluate((element) => { element.scrollTop = 0 })
  await page.getByRole('button', { name: 'Show earlier messages' }).click()
  await expect(page.locator('.chat-row')).toHaveCount(240)
  expect(errors).toEqual([])
  await expect(page.locator('.chat-pane')).toHaveScreenshot('chat-wide.png')
})
