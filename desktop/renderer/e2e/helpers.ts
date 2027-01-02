import { expect, type Page, type APIRequestContext } from '@playwright/test'

export const HOST_ID = 'hst_e2e'
export const SESSION_ID = 'ses_e2e'

export const baseSession = {
  id: SESSION_ID,
  worktreeId: 'wt_e2e',
  title: 'E2E chat',
  kind: 'chat',
  harness: 'codex',
  providerId: '',
  permissionMode: 'full-access',
  state: 'live',
  exitCode: null,
  exitRequested: false,
  error: null,
  resumeAvailable: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

export async function resetFixture(
  request: APIRequestContext,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const response = await request.post('/v1/e2e/reset', { data: overrides })
  if (!response.ok()) {
    throw new Error(`fixture reset failed: ${response.status()} ${await response.text()}`)
  }
}

export async function gotoChat(
  page: Page,
  theme: 'light' | 'dark' = 'light',
  workspaceRoot?: string,
): Promise<void> {
  const root = workspaceRoot === undefined ? '' : `&workspaceRoot=${encodeURIComponent(workspaceRoot)}`
  await page.goto(`/e2e/chat-fixture.html?hostId=${HOST_ID}&sessionId=${SESSION_ID}&theme=${theme}${root}`)
  await expect(page.locator('.chat-pane')).toBeVisible()
  await expect(page.locator('.chat-pane')).not.toContainText('Loading chat…')
}

/** Open the Bots section's single `+` menu (new bot / group chat / folder). */
export async function openNewMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New bot, group chat or folder' }).click()
  await expect(page.getByRole('menu')).toBeVisible()
}

export async function emit(
  request: APIRequestContext,
  type: string,
  data: Record<string, unknown> = {},
  options: { turnId?: string; sessionId?: string; ordinal?: boolean } = {},
): Promise<void> {
  const response = await request.post('/v1/e2e/emit', {
    data: {
      sessionId: options.sessionId ?? SESSION_ID,
      type,
      data,
      turnId: options.turnId ?? '',
      ordinal: options.ordinal === true,
    },
  })
  expect(response.ok()).toBeTruthy()
}

export async function composer(page: Page) {
  return page.getByRole('textbox', { name: 'Message' })
}

export async function send(page: Page, text: string): Promise<void> {
  const box = await composer(page)
  await box.fill(text)
  await box.press('Enter')
}
