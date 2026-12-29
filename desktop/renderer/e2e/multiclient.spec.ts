import { expect, test } from '@playwright/test'

import { gotoChat, resetFixture, send } from './helpers'

test('live prompts and queue changes synchronize between two clients', async ({ browser, request }) => {
  await resetFixture(request, { holdTurns: true, turns: [], items: [], requests: [] })
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const first = await firstContext.newPage()
  const second = await secondContext.newPage()
  try {
    await Promise.all([gotoChat(first), gotoChat(second)])

    await send(first, 'hello from client one')
    await expect(second.getByText('Echo: hello from client one')).toBeVisible()

    await expect(second.getByRole('button', { name: 'Stop' })).toBeVisible()
    await second.getByRole('textbox', { name: 'Message' }).fill('queued from client two')
    await second.getByRole('textbox', { name: 'Message' }).press('Enter')
    await expect(first.locator('.chat-queue-text')).toContainText('queued from client two')
    await expect(second.locator('.chat-queue-text')).toContainText('queued from client two')

    await first.getByRole('button', { name: 'Edit' }).click()
    await first.getByRole('textbox', { name: 'Queued message' }).fill('edited on client one')
    await first.getByRole('button', { name: 'Save' }).click()
    await expect(second.locator('.chat-queue-text')).toContainText('edited on client one')

    await second.getByRole('button', { name: 'Delete' }).click()
    await expect(first.locator('.chat-queue-item')).toHaveCount(0)
    await expect(second.locator('.chat-queue-item')).toHaveCount(0)
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('a request answered on one client resolves on every client', async ({ browser, request }) => {
  await resetFixture(request, {
    turns: [], items: [],
    requests: [{
      requestId: 'perm_sync', kind: 'permission', state: 'pending',
      payload: { title: 'Sync this permission?', command: 'echo sync' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const first = await firstContext.newPage()
  const second = await secondContext.newPage()
  try {
    await Promise.all([gotoChat(first), gotoChat(second)])
    await expect(first.getByText('Sync this permission?')).toBeVisible()
    await expect(second.getByText('Sync this permission?')).toBeVisible()

    await second.getByRole('button', { name: 'Allow for session' }).click()
    await expect(first.getByRole('button', { name: 'Allow for session' })).toHaveCount(0)
    await expect(second.getByRole('button', { name: 'Allow for session' })).toHaveCount(0)
    await expect(first.locator('.chat-receipt')).toContainText('Sync this permission?')
    await expect(second.locator('.chat-receipt')).toContainText('Sync this permission?')
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})

test('simultaneous queue additions from two clients both survive', async ({ browser, request }) => {
  await resetFixture(request, { holdTurns: true, turns: [], items: [], requests: [] })
  const firstContext = await browser.newContext()
  const secondContext = await browser.newContext()
  const first = await firstContext.newPage()
  const second = await secondContext.newPage()
  try {
    await Promise.all([gotoChat(first), gotoChat(second)])
    const firstBox = first.getByRole('textbox', { name: 'Message' })
    const secondBox = second.getByRole('textbox', { name: 'Message' })
    await firstBox.fill('anchor turn')
    await firstBox.press('Enter')
    await expect(second.getByRole('button', { name: 'Stop' })).toBeVisible()

    await firstBox.fill('queued by first')
    await secondBox.fill('queued by second')
    await Promise.all([firstBox.press('Enter'), secondBox.press('Enter')])

    for (const page of [first, second]) {
      await expect(page.locator('.chat-queue-item')).toHaveCount(2)
      const texts = await page.locator('.chat-queue-text').allTextContents()
      expect(new Set(texts)).toEqual(new Set(['queued by first', 'queued by second']))
    }
  } finally {
    await firstContext.close()
    await secondContext.close()
  }
})
