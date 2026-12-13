import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

import { composer, gotoChat, resetFixture } from './helpers'

test('has no serious or critical accessibility violations', async ({ page, request }) => {
  await resetFixture(request, {
    requests: [{
      requestId: 'perm_a11y', turnId: 'trn_default', kind: 'permission', state: 'pending',
      payload: { title: 'Allow the accessibility check?', command: 'npm test' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
    queue: [{
      queueId: 'que_a11y', position: 1, text: 'A queued follow-up',
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  await gotoChat(page)
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const blocking = results.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  )
  expect(blocking.map((violation) => ({
    id: violation.id, impact: violation.impact, help: violation.help,
    targets: violation.nodes.map((node) => node.target.join(' ')),
  }))).toEqual([])
})

test('supports keyboard-only operation and visible focus', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoChat(page)

  const box = await composer(page)
  await box.focus()
  await expect(box).toBeFocused()
  const focusedOutline = await box.evaluate((element) => {
    const style = getComputedStyle(element)
    return { borderColor: style.borderColor, outlineStyle: style.outlineStyle }
  })
  expect(focusedOutline.outlineStyle !== 'none' || focusedOutline.borderColor.includes('0, 0, 0')).toBe(true)

  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Mention a file' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Mention a file' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Mention a file' })).toHaveCount(0)

  await expect(page.locator('.chat-transcript')).toHaveAttribute('aria-live', 'polite')
  await expect(page.getByRole('region', { name: 'E2E chat' })).toBeVisible()
})
