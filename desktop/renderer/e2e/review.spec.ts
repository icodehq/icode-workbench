import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { resetFixture } from './helpers'

const SESSION_TITLE = 'Fix token refresh'
const NOTE_BODY = 'Keep one pending refresh per token'

async function gotoReview(page: Page): Promise<void> {
  await page.goto('/e2e/review-fixture.html')
  await expect(page.locator('[data-review-harness]')).toBeVisible()
  await expect(page.locator('[data-inspector-tab]')).toHaveCount(3)
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible()
}

async function addNoteThroughDiff(page: Page, body: string): Promise<void> {
  const add = page.locator('button[aria-label^="Add a review comment on line 2"]')
  await expect(add).toHaveCount(1)
  await add.locator('xpath=..').hover()
  await add.click()
  const composer = page.locator('[data-review-composer] textarea')
  await expect(composer).toBeVisible()
  await composer.fill(body)
  await page.getByRole('button', { name: 'Add comment', exact: true }).click()
  await expect(page.locator('[data-review-shelf]')).toContainText(body)
}

async function fixtureState(request: APIRequestContext): Promise<{ turns: Array<{ prompt: string }> }> {
  const response = await request.get('/v1/e2e/state')
  expect(response.ok()).toBeTruthy()
  return await response.json() as { turns: Array<{ prompt: string }> }
}

test('remove Review tab, keep Notes shelf in Changes and run the review loop', async ({ page, request }) => {
  await resetFixture(request, { session: { title: SESSION_TITLE } })
  await gotoReview(page)

  const tabs = await page.locator('[data-inspector-tab]').evaluateAll((nodes) =>
    nodes.map((node) => node.textContent?.trim()))
  expect(tabs).toEqual(['Changes', 'Files', 'History'])
  expect(await page.locator('[data-review-shelf]').count()).toBe(0)
  expect(await page.locator('[data-review-thread-badge]').count()).toBe(0)

  // Opening All changes with no notes shows the empty hint, not a fake ReviewBar.
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(page.locator('[data-review-empty-hint]')).toContainText('No review notes yet')
  expect(await page.locator('[data-review-bar]').count()).toBe(0)
  await page.getByRole('button', { name: 'Close All changes', exact: true }).click()

  await addNoteThroughDiff(page, NOTE_BODY)

  // Shelf, badge and ReviewBar all react to the new pending thread.
  const shelf = page.locator('[data-review-shelf]')
  await expect(shelf).toContainText('Notes')
  await expect(shelf).toContainText('1 pending')
  await expect(shelf.getByRole('button', { name: 'Finish review', exact: true })).toBeVisible()
  await expect(page.locator('[data-review-thread-badge="src/auth/session.ts"]')).toContainText('1')
  await expect(page.locator('[data-review-bar]')).toContainText('Review in progress · 1 comment')

  // Notes index popover opens from the ReviewBar and lists the thread.
  await page.getByRole('button', { name: 'Review notes index' }).click()
  await expect(page.getByRole('dialog')).toContainText(NOTE_BODY)
  await page.keyboard.press('Escape')

  // Finish review sends one prompt to the live chat session and keeps the thread as Sent.
  await shelf.getByRole('button', { name: 'Finish review', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Finish review')
  await expect(dialog).toContainText(SESSION_TITLE)
  await dialog.getByRole('button', { name: 'Request changes', exact: true }).click()
  await expect(shelf).toContainText('1 sent')
  await expect(shelf).toContainText('Sent')
  await expect(page.locator('[data-review-bar]')).toContainText('Changes requested')

  const state = await fixtureState(request)
  const prompt = state.turns.at(-1)?.prompt ?? ''
  expect(prompt).toContain('File: src/auth/session.ts')
  expect(prompt).toContain(NOTE_BODY)

  // Resolve moves the thread into Resolved; Reopen brings it back as Sent.
  await shelf.locator('[data-review-shelf-thread]').getByRole('button', { name: 'Resolve', exact: true }).click()
  await expect(shelf).toContainText('1 resolved')
  await shelf.getByRole('button', { name: /^Resolved/ }).click()
  await shelf.getByRole('button', { name: 'Reopen', exact: true }).click()
  await expect(shelf).toContainText('1 sent')

  // All changes renders the inline thread + Viewed, and closing it keeps the shelf.
  await page.getByRole('button', { name: 'Review', exact: true }).click()
  await expect(page.locator('[data-review-file-section]')).toHaveCount(1)
  await expect(page.locator('[data-all-changes]')).toContainText(NOTE_BODY)
  const viewed = page.locator('[data-all-changes] input[type="checkbox"]')
  await expect(viewed).not.toBeChecked()
  await viewed.click()
  await expect(viewed).toBeChecked()
  await page.getByRole('button', { name: 'Close All changes', exact: true }).click()
  await expect(shelf).toContainText(NOTE_BODY)
  await expect(shelf).toContainText('1 sent')
})

test('blocks Finish review while an inline edit has unsaved text', async ({ page, request }) => {
  const thread = {
    id: 'rvt_draft',
    worktreeId: 'wt_e2e',
    filePath: 'src/auth/session.ts',
    side: 'new',
    line: 2,
    excerpt: '  const pending = refreshInFlight.get(session.refreshToken)',
    scope: 'unstaged',
    comments: [{ id: 'rvc_draft', body: 'Draft note', createdAt: 1, updatedAt: 1 }],
    createdAt: 1,
    updatedAt: 1,
  }
  await resetFixture(request, { reviewThreads: [thread], session: { title: SESSION_TITLE } })
  await gotoReview(page)
  const shelf = page.locator('[data-review-shelf]')
  await expect(shelf).toContainText('Draft note')

  const card = page.locator('[data-review-thread="rvt_draft"]')
  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  const textarea = card.locator('textarea')
  await textarea.fill('Unsaved edit')
  await expect(shelf.getByRole('button', { name: 'Finish review', exact: true })).toBeDisabled()
  await expect(page.locator('[data-review-bar]').getByRole('button', { name: 'Finish review', exact: true })).toBeDisabled()
  await card.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(shelf.getByRole('button', { name: 'Finish review', exact: true })).toBeEnabled()
})

test('classifies missing anchors into the Outdated shelf section', async ({ page, request }) => {
  const outdated = {
    id: 'rvt_old',
    worktreeId: 'wt_e2e',
    filePath: 'src/auth/session.ts',
    side: 'new',
    line: 9,
    excerpt: 'a line that no longer exists',
    scope: 'unstaged',
    comments: [{
      id: 'rvc_old',
      body: 'Old note',
      createdAt: 1,
      updatedAt: 1,
      sentAt: 2,
      sentToLabel: 'Claude Code',
    }],
    createdAt: 1,
    updatedAt: 2,
  }
  await resetFixture(request, { reviewThreads: [outdated], session: { title: SESSION_TITLE } })
  await gotoReview(page)
  const shelf = page.locator('[data-review-shelf]')
  await expect(shelf).toContainText('1 outdated')
  await expect(shelf.getByRole('button', { name: 'Finish review', exact: true })).toHaveCount(0)
  await shelf.getByRole('button', { name: /^Outdated/ }).click()
  await expect(shelf.locator('[data-review-shelf-outdated="rvt_old"]')).toContainText('Old note')
  await shelf.locator('[data-review-shelf-outdated="rvt_old"]').getByRole('button', { name: 'Resolve', exact: true }).click()
  await expect(shelf).toContainText('1 resolved')
})
