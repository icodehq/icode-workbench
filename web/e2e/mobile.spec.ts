import { expect, test } from '@playwright/test'

import { composer, gotoChat, resetFixture } from './helpers'

test.beforeEach(async ({ request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
})

test('fits a phone viewport and keeps touch targets usable', async ({ page }) => {
  await gotoChat(page)
  const overflow = await page.evaluate(() => (
    document.documentElement.scrollWidth - window.innerWidth
  ))
  expect(overflow).toBeLessThanOrEqual(1)

  const box = await composer(page)
  await expect(box).toHaveCSS('font-size', '16px')
  for (const name of ['Mention a file', 'Attach an image', 'Commands and skills', 'Send']) {
    const button = page.getByRole('button', { name })
    const bounds = await button.boundingBox()
    expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(32)
  }

  await page.getByRole('button', { name: 'Mention a file' }).tap()
  await expect(page.getByRole('dialog', { name: 'Mention a file' })).toBeVisible()
  await page.locator('.chat-mention-list button').filter({ hasText: 'README.md' }).tap()
  await expect(box).toHaveValue('@README.md ')

  await page.getByRole('button', { name: 'History' }).tap()
  const history = page.getByRole('dialog', { name: 'Conversation history' })
  await expect(history).toBeVisible()
  const historyBounds = await history.boundingBox()
  expect(historyBounds?.width ?? 0).toBeLessThanOrEqual(390 - 20)
  await history.getByRole('button', { name: 'Close' }).tap()

  await expect(page.locator('.chat-pane')).toHaveScreenshot('chat-mobile.png')
})

test('pastes and sends an image with touch interactions', async ({ page, request }) => {
  await gotoChat(page)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  await page.evaluate(async ({ data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'phone-paste.png', { type: 'image/png' }))
    document.querySelector('textarea')?.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }))
  }, { data: png.toString('base64') })
  await expect(page.getByText('phone-paste.png')).toBeVisible()

  const box = await composer(page)
  await box.fill('phone image')
  await page.getByRole('button', { name: 'Send' }).tap()
  await expect(page.getByText('Echo: phone image')).toBeVisible()
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.attachments).toHaveLength(0)
})
