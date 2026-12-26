import { expect, test, type Page } from '@playwright/test'
import { resetFixture } from './helpers'

async function gotoGroupWorkbench(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
}

async function openReleaseRoom(page: Page) {
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace).toBeVisible()
  await expect(workspace.getByText('Release room', { exact: true })).toBeVisible()
  await expect(workspace.locator('textarea')).toBeEnabled()
  return workspace
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
})

test('opens a room, groups replies under mentions, and browses shared and member files', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)

  // Seeded owner post renders mention chips, grouped replies, and hand-off attribution.
  const transcript = workspace.locator('.group-transcript')
  await expect(transcript.locator('.chat-user-text .group-mention')).toHaveText(['@Nova'])
  await expect(transcript.getByRole('article', { name: 'Reply from Nova' })).toContainText('I drafted notes/plan.md')
  await expect(transcript.getByRole('article', { name: 'Reply from Patch' })).toContainText('Hand-off from Nova')
  await expect(workspace.locator('textarea')).toHaveAttribute(
    'placeholder', 'Message Release room — @ to mention a bot, @everyone for all',
  )

  // Members dock: count, rows, host labels, and the management affordance.
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await expect(sidebar.getByText('4 bots · mention with @Name')).toBeVisible()
  await expect(sidebar.locator('[data-group-member="Nova"]')).toContainText('Chief of Staff · E2E Desktop')
  await expect(sidebar.locator('[data-group-member="Scribe"]')).toContainText('Writer · Studio Mac')
  await expect(sidebar.getByRole('button', { name: 'Add or remove members' })).toBeVisible()

  // Files dock: live tree, folder header, tilde path, writer hint, reveal button.
  await workspace.getByRole('button', { name: 'Files panel' }).click()
  await expect(sidebar.getByText('group-release-room', { exact: true })).toBeVisible()
  await expect(sidebar.getByText('~/.icode/host/hst_e2e/bots/group-release-room', { exact: true })).toBeVisible()
  const notesRow = sidebar.getByRole('button', { name: 'notes' })
  await expect(notesRow).toBeVisible()
  await notesRow.click()
  const planRow = sidebar.locator('button[title^="notes/plan.md"]')
  await expect(planRow).toContainText('Nova')
  await planRow.click()

  // Center viewer: tab strip, breadcrumbs, markdown preview.
  const tabs = workspace.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md'])
  await expect(workspace.getByText('group-release-room / notes / plan.md')).toBeVisible()
  await expect(workspace.getByRole('link', { name: 'checklist' })).toBeVisible()
  await expect(workspace.getByRole('link', { name: 'outline' })).toBeVisible()

  // Cross-file link opens a second group tab; relative link into a member workspace opens that member's tab.
  await workspace.getByRole('link', { name: 'checklist' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md'])
  await expect(workspace.getByText('group-release-room / notes / checklist.md')).toBeVisible()
  await workspace.getByRole('tab', { name: 'plan.md' }).click()
  await workspace.getByRole('link', { name: 'outline' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md', 'Scribe · outline.md'])
  await expect(workspace.getByText('Draft copy for the release notes.')).toBeVisible()

  // Closing the active tab returns to Room Chat and keeps the other tabs open.
  await tabs.getByRole('button', { name: 'Close Scribe · outline.md' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md'])
  await expect(tabs.getByRole('tab', { name: 'Room Chat' })).toHaveAttribute('aria-selected', 'true')
  await tabs.getByRole('button', { name: 'Close checklist.md' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md'])
  await expect(workspace.locator('textarea')).toBeVisible()

  // The remote member section is grouped below the shared tree and opens its own tab.
  await expect(sidebar.getByText('Studio Mac · Scribe')).toBeVisible()
  await sidebar.locator('.group-remote-file-row').click()
  await expect(tabs.getByRole('tab', { name: 'Scribe · outline.md' })).toBeVisible()
  await workspace.getByRole('link', { name: 'outline' }).count()
})

test('posts with mention chips, answers approvals, retries failures, and stops a room', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)
  const textarea = workspace.locator('textarea')

  // Mention hint chips append @Name to the draft.
  await workspace.getByRole('button', { name: '@Nova' }).click()
  await expect(textarea).toHaveValue('@Nova ')
  await textarea.pressSequentially('plan the release')
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('')
  const latestPost = workspace.locator('.group-transcript .chat-row.chat-user').last()
  await expect(latestPost.locator('.group-mention')).toHaveText(['@Nova'])
  await expect(latestPost).toContainText('plan the release')
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' }).last()).toContainText('Plan updated')
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' }).last()).toContainText('Hand-off from Nova')

  // A build request from Forge waits in the approval dock; the first answer adds a receipt.
  await textarea.fill('@Forge run the release build')
  await textarea.press('Enter')
  const dock = workspace.locator('[aria-label="Member approvals"]')
  await expect(dock).toBeVisible()
  await expect(dock.getByText('Member approval · Bash · Forge')).toBeVisible()
  await expect(dock.getByText('Run the release build?')).toBeVisible()
  await expect(dock.getByText('pnpm build:release')).toBeVisible()
  await expect(dock.getByText('Every member in the room sees this request; the first answer wins.')).toBeVisible()
  await dock.getByRole('button', { name: 'Allow once' }).click()
  await expect(dock).toHaveCount(0)
  const receipt = workspace.locator('.chat-receipt', { hasText: 'Forge approval' })
  await expect(receipt).toContainText('pnpm build:release')
  await expect(receipt).toContainText('Allow once')
  await expect(receipt).toContainText('You')
  await expect(workspace.getByRole('article', { name: 'Reply from Forge' }).last()).toContainText('Approved')

  // A failed turn can be retried in place.
  await textarea.fill('@Forge fail this')
  await textarea.press('Enter')
  const failed = workspace.locator('article[data-turn-status="failed"]')
  await expect(failed).toContainText('The provider stopped unexpectedly.')
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(workspace.getByRole('article', { name: 'Reply from Forge' }).last()).toContainText('Attempt 2')

  // Stopping cancels a pending turn, and a new post resumes the room.
  await textarea.fill('@Forge build again')
  await textarea.press('Enter')
  await expect(dock).toBeVisible()
  const sidebarRow = page.getByRole('button', { name: /^Release room, / })
  await sidebarRow.click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Stop room' }).click()
  await expect(page.getByRole('button', { name: 'Release room, Stopped' })).toBeVisible()
  await expect(dock).toHaveCount(0)
  await expect(workspace.locator('article[data-turn-status="cancelled"]').last()).toContainText('Stopped')
  await expect(page.getByText('Stopped Release room')).toBeVisible()

  await textarea.fill('@Nova status update')
  await textarea.press('Enter')
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' }).last()).toContainText('Plan updated')
})

test('manages members, mentions from the member menu, opens chats, and guards the last local bot', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)

  // Member context menu mentions into Room Chat.
  const patchRow = workspace.locator('[data-group-member="Patch"]')
  await patchRow.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Open Patch’s chat' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Mention @Patch' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Mention @Patch' }).click()
  await expect(workspace.locator('textarea')).toHaveValue('@Patch ')
  await expect(workspace.locator('textarea')).toBeFocused()

  // Open a member's own Bot chat, then return to the room.
  await patchRow.click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Open Patch’s chat' }).click()
  await expect(page.locator('section[aria-label="Bot workspace"]').getByRole('heading', { name: 'What should Patch work on?' })).toBeVisible()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  await expect(page.locator('section[aria-label="Group workspace"]')).toBeVisible()

  // Add/remove dialog enforces the local member rule and applies removals.
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add or remove members' })
  await expect(dialog).toBeVisible()
  for (const name of ['Nova', 'Patch', 'Forge']) {
    await dialog.getByRole('checkbox', { name: new RegExp(name) }).uncheck()
  }
  await expect(dialog.getByText('A group needs at least one bot on this computer.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Apply changes' })).toBeDisabled()
  for (const name of ['Nova', 'Patch', 'Forge']) {
    await dialog.getByRole('checkbox', { name: new RegExp(name) }).check()
  }
  await dialog.getByRole('checkbox', { name: /Scribe/ }).uncheck()
  await dialog.getByRole('button', { name: 'Apply changes' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(sidebar.getByText('3 bots · mention with @Name')).toBeVisible()
  await expect(sidebar.locator('[data-group-member="Scribe"]')).toHaveCount(0)

  // Remove members until one local bot remains; the last local bot cannot be removed.
  for (const name of ['Patch', 'Forge']) {
    await workspace.locator(`[data-group-member="${name}"]`).click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name: `Remove ${name} from room…` }).click()
    const confirm = page.getByRole('dialog', { name: `Remove ${name} from Release room?` })
    await expect(confirm).toContainText('The bot keeps its own chat, workspace files and settings.')
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page.getByText(`Removed ${name} from Release room`)).toBeVisible()
  }
  const novaRow = workspace.locator('[data-group-member="Nova"]')
  await novaRow.click({ button: 'right' })
  const removeNova = page.getByRole('menu').getByRole('menuitem', { name: 'Remove Nova from room…' })
  await expect(removeNova).toBeDisabled()
  await expect(removeNova).toHaveAttribute('title', 'A group needs at least one bot on this computer')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})

test('creates, renames, and deletes group rooms from the sidebar', async ({ page, request }) => {
  await gotoGroupWorkbench(page)

  // Create a room from the Bots section.
  await page.getByRole('button', { name: 'New group chat' }).click()
  const createDialog = page.getByRole('dialog', { name: 'New group chat' })
  await expect(createDialog).toBeVisible()
  await createDialog.locator('input[placeholder="e.g. Release room"]').fill('Launch room')
  await expect(createDialog.getByRole('button', { name: 'Create group' })).toBeDisabled()
  await createDialog.getByRole('checkbox', { name: /Nova/ }).check()
  await createDialog.getByRole('checkbox', { name: /Patch/ }).check()
  await createDialog.getByRole('button', { name: 'Create group' }).click()
  await expect(createDialog).toHaveCount(0)
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace.getByText('Launch room', { exact: true })).toBeVisible()
  await expect(workspace.getByText('Start the conversation in Launch room')).toBeVisible()
  await expect(workspace.locator('textarea')).toHaveAttribute(
    'placeholder', 'Message Launch room — @ to mention a bot, @everyone for all',
  )
  await expect(workspace.getByText('2 bots · mention with @Name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Launch room, Idle' })).toBeVisible()

  // Posting in the new room creates replies under the post.
  await workspace.getByRole('button', { name: '@everyone' }).click()
  await expect(workspace.locator('textarea')).toHaveValue('@everyone ')
  await workspace.locator('textarea').pressSequentially('kickoff')
  await workspace.locator('textarea').press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' })).toBeVisible()
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' })).toBeVisible()
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.groups.some((group: { name: string; members: unknown[] }) =>
    group.name === 'Launch room' && group.members.length === 2)).toBe(true)

  // Rename from the sidebar context menu updates the sidebar, header, and composer.
  const launchRow = page.getByRole('button', { name: 'Launch room, Idle' })
  await launchRow.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Rename…' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Manage members…' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Stop room' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Delete group…' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Rename…' }).click()
  const renameDialog = page.getByRole('dialog', { name: 'Rename group' })
  await renameDialog.getByRole('textbox').fill('Launch room II')
  await renameDialog.getByRole('button', { name: 'Rename' }).click()
  await expect(renameDialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Launch room II, Idle' })).toBeVisible()
  await expect(workspace.getByText('Launch room II', { exact: true })).toBeVisible()
  await expect(workspace.locator('textarea')).toHaveAttribute(
    'placeholder', 'Message Launch room II — @ to mention a bot, @everyone for all',
  )

  // Delete from the sidebar confirmation, including the workspace folder copy.
  await page.getByRole('button', { name: 'Launch room II, Idle' }).click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete group…' }).click()
  const deleteDialog = page.getByRole('dialog', { name: 'Delete group?' })
  await expect(deleteDialog).toContainText('group-launch-room')
  await expect(deleteDialog).toContainText('Member bots keep their own chats, files, and settings.')
  await deleteDialog.getByRole('button', { name: 'Delete group' }).click()
  await expect(deleteDialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Launch room II, Idle' })).toHaveCount(0)
  await expect(page.locator('section[aria-label="Group workspace"]')).toHaveCount(0)
})
