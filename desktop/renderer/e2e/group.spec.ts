import { expect, test, type Page } from '@playwright/test'
import { openNewMenu, resetFixture } from './helpers'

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

  // Sidebar group mark: 3 overlapping member faces + +N circle, no braces.
  const releaseRow = page.getByRole('button', { name: 'Release room, Idle' })
  const groupMark = releaseRow.locator('.group-faces')
  await expect(groupMark).toHaveAttribute('role', 'img')
  await expect(groupMark).toHaveAttribute('aria-label', /Nova/)
  await expect(groupMark.locator('.group-faces-brace')).toHaveCount(0)
  await expect(groupMark.locator('.group-faces-avatar')).toHaveCount(3)
  await expect(groupMark.locator('.group-faces-more')).toHaveText('+1')
  await expect(groupMark.locator('.group-faces-avatar').first()).toHaveAttribute('data-variant', 'compact')

  const workspace = await openReleaseRoom(page)
  const header = workspace.locator('header')
  await expect(header.getByRole('button', { name: 'Items panel' })).toHaveCount(0)
  await expect(header.getByRole('button', { name: 'Members panel' })).toHaveCount(0)
  await expect(header.getByRole('button', { name: 'Files panel' })).toHaveCount(0)
  const sidePanelToggle = header.getByRole('button', {
    name: 'Side panel: Items, Members, Files', exact: true,
  })
  await expect(sidePanelToggle).toBeVisible()
  await expect(sidePanelToggle).toHaveAttribute('title', 'Side panel: Items, Members, Files')
  await expect(sidePanelToggle).toHaveAttribute('aria-expanded', 'true')
  await expect(header.getByRole('button')).toHaveCount(2)
  await expect(header).not.toContainText('Members')
  const headerMark = workspace.locator('.group-faces-lg').first()
  await expect(headerMark.locator('.group-faces-brace')).toHaveCount(0)
  await expect(headerMark.locator('.group-faces-avatar')).toHaveCount(3)
  await expect(headerMark.locator('.group-faces-avatar').first()).toHaveAttribute('data-variant', 'compact')

  // Seeded owner post renders mention chips, grouped replies, and hand-off attribution.
  const transcript = workspace.locator('.group-transcript')
  await expect(transcript.locator('.chat-user-text .group-mention')).toHaveText(['@Nova'])
  // Reply head sprite is the 18px compact art, at full opacity.
  const replyAvatar = transcript.getByRole('article', { name: 'Reply from Nova' }).locator('.group-reply-head .bot-avatar')
  await expect(replyAvatar).toHaveAttribute('data-variant', 'compact')
  expect(await replyAvatar.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(18)
  expect(await replyAvatar.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
  await expect(transcript.getByRole('article', { name: 'Reply from Nova' })).toContainText('I drafted notes/plan.md')
  await expect(transcript.getByRole('article', { name: 'Reply from Patch' })).toContainText('Hand-off from Nova')
  await expect(workspace.locator('textarea')).toHaveAttribute(
    'placeholder', 'Message Release room — @ to mention a bot, @everyone for all',
  )

  // Members dock: count, rows, host labels, and the management affordance.
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await expect(workspace.getByRole('tablist')).toHaveCount(1)
  await expect(sidebar.getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true')
  await expect(sidebar.getByRole('tab', { name: 'Members' }).locator('.font-mono')).toHaveText('4')
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await expect(sidebar.getByText('4 bots · mention with @Name')).toBeVisible()
  await expect(sidebar.locator('[data-group-member="Nova"]')).toContainText('Chief of Staff · E2E Desktop')
  await expect(sidebar.locator('[data-group-member="Scribe"]')).toContainText('Writer · Studio Mac')
  await expect(sidebar.getByRole('button', { name: 'Add or remove members' })).toBeVisible()

  // Files dock: live tree, folder header, tilde path, writer hint, reveal button.
  await sidebar.getByRole('tab', { name: 'Files' }).click()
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

  // Typing @ opens the member menu; Enter inserts the highlighted member.
  await textarea.fill('@No')
  const picker = page.locator('.chat-mention-inline')
  await expect(picker.getByRole('option', { name: '@Nova' })).toBeVisible()
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('@Nova ')
  await textarea.pressSequentially('plan the release')
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('')
  const latestPost = workspace.locator('.group-transcript .chat-row.chat-user').last()
  await expect(latestPost.locator('.group-mention')).toHaveText(['@Nova'])
  await expect(latestPost).toContainText('plan the release')
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' }).last()).toContainText('Plan updated')
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' }).last()).toContainText('Hand-off from Nova')

  // A build request from Forge waits in the approval dock; the answer moves the
  // receipt into Forge's reply card instead of stacking it above the composer.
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
  const forgeReply = workspace.getByRole('article', { name: 'Reply from Forge' }).last()
  const receipt = forgeReply.locator('.chat-receipt')
  await expect(receipt).toContainText('Approval')
  await expect(receipt).toContainText('pnpm build:release')
  await expect(receipt).toContainText('Allow once')
  await expect(receipt).toContainText('You')
  await expect(forgeReply).toContainText('Approved')
  await expect(workspace.locator('.group-request-receipts')).toHaveCount(0)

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
  await workspace.getByRole('complementary', { name: 'Group sidebar' })
    .getByRole('tab', { name: 'Members' }).click()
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
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
  const dialog = page.getByRole('dialog', { name: 'Manage members' })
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
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  const createDialog = page.getByRole('dialog', { name: 'New group' })
  await expect(createDialog).toBeVisible()
  await createDialog.locator('input[placeholder="Name your group"]').fill('Launch room')
  await expect(createDialog.getByRole('button', { name: 'Create group' })).toBeDisabled()
  await createDialog.getByRole('checkbox', { name: /Nova/ }).check()
  await expect(createDialog.getByText('Pick 2 or more bots')).toBeVisible()
  await expect(createDialog.getByRole('button', { name: 'Create group' })).toBeDisabled()
  await createDialog.getByRole('checkbox', { name: /Patch/ }).check()
  await expect(createDialog.getByText('2 members · Replies: Nova')).toBeVisible()
  await expect(createDialog.getByText('Shared workspace on E2E Desktop')).toBeVisible()
  await createDialog.getByRole('button', { name: 'Create group' }).click()
  await expect(createDialog).toHaveCount(0)
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace.getByText('Launch room', { exact: true })).toBeVisible()
  await expect(workspace.getByText('Start the conversation in Launch room')).toBeVisible()
  await expect(workspace.locator('textarea')).toHaveAttribute(
    'placeholder', 'Message Launch room — @ to mention a bot, @everyone for all',
  )
  await workspace.getByRole('complementary', { name: 'Group sidebar' })
    .getByRole('tab', { name: 'Members' }).click()
  await expect(workspace.getByText('2 bots · mention with @Name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Launch room, Idle' })).toBeVisible()

  // Posting in the new room creates replies under the post.
  await workspace.getByRole('button', { name: 'Mention a member' }).click()
  await page.locator('.chat-mention-inline').getByRole('option', { name: '@everyone' }).click()
  await expect(workspace.locator('textarea')).toHaveValue('@everyone ')
  await workspace.locator('textarea').pressSequentially('kickoff')
  await workspace.locator('textarea').press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' })).toBeVisible()
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' })).toBeVisible()
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.groups.some((group: { name: string; members: unknown[]; replyMode: unknown }) =>
    group.name === 'Launch room' && group.members.length === 2 &&
    JSON.stringify(group.replyMode) === JSON.stringify({ kind: 'bot', botId: 'bot_nova' }))).toBe(true)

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

test('pastes images into a room post, removes and re-pastes, and keeps them after reload', async ({ page, request }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)
  const textarea = workspace.locator('textarea')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const pasteFile = async (name: string, mime: string) => {
    await page.evaluate(({ name, mime, data }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], name, { type: mime }))
      const target = document.querySelector('section[aria-label="Group workspace"] textarea')
      target?.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true, cancelable: true, clipboardData: transfer,
      }))
    }, { name, mime, data: png.toString('base64') })
  }

  // Paste shows a preview; removing it clears the attachment and disables Send.
  await pasteFile('shot.png', 'image/png')
  await expect(workspace.locator('.chat-attachment-image img[alt="shot.png"]')).toHaveCount(1)
  await expect(workspace.locator('.chat-attachment-image img[alt="shot.png"]').first()).toBeVisible()
  await workspace.getByRole('button', { name: 'Remove image' }).click()
  await expect(workspace.locator('.chat-attachment-image')).toHaveCount(0)
  await expect(workspace.getByRole('button', { name: 'Send' })).toBeDisabled()

  // Unsupported clipboard files show a clear inline error and insert no text.
  await pasteFile('notes.txt', 'text/plain')
  await expect(workspace.getByText('Only PNG, JPEG, WebP, or GIF images can be attached.')).toBeVisible()
  await expect(textarea).toHaveValue('')

  // Paste again with optional text and send; the post shows the image.
  await pasteFile('shot.png', 'image/png')
  await expect(workspace.locator('.chat-attachment-image img[alt="shot.png"]')).toHaveCount(1)
  await expect(workspace.locator('.chat-attachment-image img[alt="shot.png"]').first()).toBeVisible()
  await textarea.fill('@Nova read the screenshot')
  await workspace.getByRole('button', { name: 'Send' }).click()
  await expect(textarea).toHaveValue('')
  const postedRow = workspace.locator('.group-transcript .chat-row.chat-user').last()
  await expect(postedRow.locator('.chat-row-attachment-image img[alt="shot.png"]')).toBeVisible()
  expect(await postedRow.locator('img[alt="shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' }).last()).toContainText('Plan updated')

  // Reloading the room keeps the image in the post.
  await gotoGroupWorkbench(page)
  const reopened = await openReleaseRoom(page)
  const persistedRow = reopened.locator('.group-transcript .chat-row.chat-user').last()
  await expect(persistedRow.locator('.chat-row-attachment-image img[alt="shot.png"]')).toBeVisible()
  expect(await persistedRow.locator('img[alt="shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
  const state = await (await request.get('/v1/e2e/state')).json()
  const room = state.groups.find((entry: { id: string }) => entry.id === 'grp_release')
  const latestPost = room.posts.at(-1)
  expect(latestPost.attachments).toHaveLength(1)
  expect(latestPost.attachments[0].name).toBe('shot.png')
  expect(latestPost.attachments[0].path).toMatch(/^\.icode\/attachments\/gatt_[0-9a-f]+-shot\.png$/)

  // Image-only posts send without text.
  await pasteFile('only.png', 'image/png')
  await reopened.getByRole('button', { name: 'Send' }).click()
  const onlyRow = reopened.locator('.group-transcript .chat-row.chat-user').last()
  await expect(onlyRow.locator('.chat-row-attachment-image img[alt="only.png"]')).toBeVisible()
  await expect(onlyRow.locator('.chat-user-text')).toHaveCount(0)
})

test('mentions members from the @ picker with keyboard, mouse, multi-word names and @ button', async ({ page, request }) => {
  const state = await (await request.get('/v1/e2e/state')).json()
  const base = state.groups.find((group: { id: string }) => group.id === 'grp_release')
  expect(base).toBeTruthy()
  await resetFixture(request, {
    turns: [],
    items: [],
    requests: [],
    groups: [{
      ...base,
      members: [
        ...base.members,
        {
          id: 'gmem_verity', botHostId: 'hst_remote', botId: 'bot_verity', name: 'Verity', role: 'Verifier',
          avatarShape: 'bloom', avatarColor: 'rose', hostName: 'Studio Mac', hostOnline: true, presence: 'idle',
          joinedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'gmem_novabot', botHostId: 'hst_e2e', botId: 'bot_novabot', name: 'Nova Bot', role: 'Assistant',
          avatarShape: 'orb', avatarColor: 'teal', hostName: 'E2E Desktop', hostOnline: true, presence: 'idle',
          joinedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'gmem_offline', botHostId: 'hst_offline', botId: 'bot_offline', name: 'Offline Bot', role: 'Helper',
          avatarShape: 'cloud', avatarColor: 'slate', hostName: 'Studio Mac', hostOnline: false, presence: 'offline',
          joinedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    }],
  })
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)
  const textarea = workspace.locator('textarea')
  const menu = page.locator('.chat-mention-inline')

  // Typing @Ve filters to Verity; Enter inserts @Verity, then sending wakes it.
  await textarea.fill('@Ve')
  await expect(menu).toBeVisible()
  const verityOption = menu.getByRole('option', { name: /@Verity/ })
  await expect(verityOption).toBeVisible()
  await expect(verityOption).toHaveAttribute('aria-selected', 'true')
  const editor = workspace.locator('[data-composer-editor]')
  await expect(editor).toHaveAttribute('aria-expanded', 'true')
  const listbox = menu.getByRole('listbox')
  const listboxId = await listbox.getAttribute('id')
  expect(listboxId).toBeTruthy()
  await expect(editor).toHaveAttribute('aria-controls', listboxId ?? '')
  await expect(editor).toHaveAttribute('aria-activedescendant', await verityOption.getAttribute('id') ?? '')
  await expect(textarea).toHaveAttribute('aria-controls', listboxId ?? '')
  await expect(textarea).toHaveAttribute('aria-activedescendant', await verityOption.getAttribute('id') ?? '')
  await textarea.press('Enter')
  await expect(menu).toHaveCount(0)
  await expect(textarea).toHaveValue('@Verity ')
  await textarea.pressSequentially('please verify the release')
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('')
  const latestPost = workspace.locator('.group-transcript .chat-row.chat-user').last()
  await expect(latestPost.locator('.group-mention')).toHaveText(['@Verity'])
  await expect(latestPost).toContainText('please verify the release')
  await expect(workspace.getByRole('article', { name: 'Reply from Verity' }).last()).toContainText('Done:')
  const posted = await (await request.get('/v1/e2e/state')).json()
  const verityPost = posted.groups.find((group: { id: string }) => group.id === 'grp_release').posts.at(-1)
  expect(verityPost.turns[0]?.memberName).toBe('Verity')

  // Arrow keys wrap; Tab inserts the highlighted member.
  await textarea.fill('@')
  await expect(menu).toBeVisible()
  await expect(menu.locator('[role="option"][aria-selected="true"]')).toContainText('@Nova')
  await textarea.press('ArrowUp')
  await expect(menu.locator('[role="option"][aria-selected="true"]')).toContainText('@everyone')
  await textarea.press('ArrowDown')
  await expect(menu.locator('[role="option"][aria-selected="true"]')).toContainText('@Nova')
  await textarea.press('ArrowDown')
  await expect(menu.locator('[role="option"][aria-selected="true"]')).toContainText('@Patch')
  await textarea.press('Tab')
  await expect(textarea).toHaveValue('@Patch ')

  // Mouse hover highlights and click inserts.
  await textarea.fill('@Ve')
  const mouseVerity = menu.getByRole('option', { name: /@Verity/ })
  await mouseVerity.hover()
  await expect(mouseVerity).toHaveAttribute('aria-selected', 'true')
  await mouseVerity.click()
  await expect(textarea).toHaveValue('@Verity ')

  // Multi-word name: @Nova B only matches Nova Bot.
  await textarea.fill('@Nova B')
  await expect(menu.getByRole('option')).toHaveCount(1)
  await expect(menu.getByRole('option', { name: /@Nova Bot/ })).toBeVisible()
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('@Nova Bot ')

  // Offline members stay selectable and show the host reason.
  await textarea.fill('@Off')
  const offlineOption = menu.getByRole('option', { name: /@Offline Bot/ })
  await expect(offlineOption).toContainText('Studio Mac · offline')
  await expect(offlineOption).toHaveClass(/is-offline/)
  await offlineOption.click()
  await expect(textarea).toHaveValue('@Offline Bot ')

  // Esc closes and dismisses the trigger until it changes; a new token opens again.
  await textarea.fill('@Ve')
  await expect(menu).toBeVisible()
  await textarea.press('Escape')
  await expect(menu).toHaveCount(0)
  await textarea.pressSequentially('r')
  await expect(textarea).toHaveValue('@Ver')
  await expect(menu).toHaveCount(0)
  await textarea.fill('hi @Pa')
  await expect(menu).toBeVisible()

  // No match shows the empty state and Enter never sends while the menu is open.
  await textarea.fill('@zz')
  await expect(menu.getByText('No matching member')).toBeVisible()
  const postCount = await workspace.locator('.group-transcript .chat-row.chat-user').count()
  await textarea.press('Enter')
  await expect(menu.getByText('No matching member')).toBeVisible()
  await expect(textarea).toHaveValue('@zz')
  await expect(workspace.locator('.group-transcript .chat-row.chat-user')).toHaveCount(postCount)
  await textarea.press('Escape')
  await expect(menu).toHaveCount(0)

  // The @ button opens the unfiltered menu, inserts at the caret, and closes on Esc/click-away.
  await textarea.fill('hello')
  await workspace.getByRole('button', { name: 'Mention a member' }).click()
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('option')).toHaveCount(8)
  await menu.getByRole('option', { name: '@everyone' }).click()
  await expect(textarea).toHaveValue('hello @everyone ')
  await workspace.getByRole('button', { name: 'Mention a member' }).click()
  await expect(menu).toBeVisible()
  await textarea.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(textarea).toHaveValue('hello @everyone ')
  await workspace.getByRole('button', { name: 'Mention a member' }).click()
  await expect(menu).toBeVisible()
  await workspace.locator('.group-transcript').click({ position: { x: 5, y: 5 } })
  await expect(menu).toHaveCount(0)
  await expect(textarea).toHaveValue('hello @everyone ')
})

function remoteBot(id: string, name: string, role: string, shape: string, color: string) {
  return {
    id, name, role, avatarShape: shape, avatarColor: color, harness: 'claude', providerId: '',
    permissionMode: 'ask', model: '', instructions: '',
    workspacePath: `/home/e2e/.icode/bots/${id}`, workspaceManaged: true,
    coordinatorApprovals: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

test('creates a room on another computer when the local computer has no bots', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [],
    items: [],
    requests: [],
    bots: [],
    extraHosts: [{
      id: 'hst_remote',
      name: 'Studio Mac',
      online: true,
      bots: [
        remoteBot('bot_scribe', 'Scribe', 'Writer', 'drop', 'teal'),
        remoteBot('bot_quill', 'Quill', 'Editor', 'orb', 'plum'),
      ],
    }],
  })
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  const dialog = page.getByRole('dialog', { name: 'New group' })
  await expect(dialog).toBeVisible()
  await dialog.locator('input[placeholder="Name your group"]').fill('Studio room')
  await dialog.getByRole('checkbox', { name: /Scribe/ }).check()
  await dialog.getByRole('checkbox', { name: /Quill/ }).check()
  await expect(dialog.getByText('Shared workspace on Studio Mac')).toBeVisible()
  await expect(dialog.getByText('2 members · Replies: Scribe')).toBeVisible()
  // No local-computer requirement when every selected bot lives elsewhere.
  await expect(dialog.getByText(/at least one bot/i)).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Create group' }).click()
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace.getByText('Studio room', { exact: true })).toBeVisible()
  const state = await (await request.get('/v1/e2e/state')).json()
  const created = state.groups.find((group: { name: string }) => group.name === 'Studio room')
  expect(created.hostId).toBe('hst_remote')
  expect(created.members.map((member: { botHostId: string }) => member.botHostId))
    .toEqual(['hst_remote', 'hst_remote'])
  expect(created.replyMode).toEqual({ kind: 'bot', botId: 'bot_scribe' })

  // An unaddressed post wakes the coordinator on the remote room host.
  await workspace.locator('textarea').fill('status check')
  await workspace.locator('textarea').press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Scribe' })).toContainText(
    'Outlined the notes',
  )
})

test('chooses a coordinator, switches Replies, shows unasked posts, and falls back on removal', async ({ page }) => {
  await gotoGroupWorkbench(page)
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New group chat' }).click()
  const createDialog = page.getByRole('dialog', { name: 'New group' })
  await createDialog.locator('input[placeholder="Name your group"]').fill('Desk room')
  await createDialog.getByRole('checkbox', { name: /Nova/ }).check()
  await createDialog.getByRole('checkbox', { name: /Patch/ }).check()
  // Pick Patch as the room's coordinator (default replier).
  await createDialog.locator('button[data-coordinator-bot="bot_patch"]').click()
  await expect(createDialog.getByText('2 members · Replies: Patch')).toBeVisible()
  await createDialog.getByRole('button', { name: 'Create group' }).click()
  const workspace = page.locator('section[aria-label="Group workspace"]')
  await expect(workspace.getByText('Desk room', { exact: true })).toBeVisible()
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await expect(sidebar.locator('[data-group-member="Patch"]')).toHaveAttribute('data-group-coordinator', '')
  await expect(sidebar.locator('[data-group-member="Patch"]')).toContainText('Coordinator')

  // Replies picker shows the coordinator; unaddressed posts wake it.
  const replies = workspace.locator('button[data-group-replies]')
  await expect(replies).toHaveAttribute('aria-label', 'Replies: Patch')
  const textarea = workspace.locator('textarea')
  await textarea.fill('status update')
  await textarea.press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' })).toContainText(
    'Reviewed the change',
  )
  await expect(workspace.locator('[data-group-unasked]')).toHaveCount(0)

  // Switch to All bots: unaddressed posts reach every member.
  await replies.click()
  await page.getByRole('menuitemradio', { name: 'All bots' }).click()
  await expect(replies).toHaveAttribute('aria-label', 'Replies: All bots')
  await textarea.fill('broadcast update')
  await textarea.press('Enter')
  await expect(workspace.getByRole('article', { name: 'Reply from Nova' })).toBeVisible()
  await expect(workspace.getByRole('article', { name: 'Reply from Patch' }).last()).toBeVisible()

  // Switch to Only when mentioned: unaddressed posts ask nobody and show the notice.
  await replies.click()
  await page.getByRole('menuitemradio', { name: 'Only when mentioned' }).click()
  await expect(replies).toHaveAttribute('aria-label', 'Replies: Only when mentioned')
  await textarea.fill('quiet update')
  await textarea.press('Enter')
  const lastPost = workspace.locator('.group-transcript .chat-row.chat-user').last()
  await expect(lastPost).toContainText('quiet update')
  await expect(workspace.locator('[data-group-unasked]').last()).toHaveText(
    'No bot was asked. Mention one with @Name or change Replies.',
  )

  // Put Patch back as coordinator, then remove it from Manage members: the dialog
  // explains the fallback and the room ends in Only when mentioned.
  await replies.click()
  await page.getByRole('menuitemradio', { name: 'Patch' }).click()
  await expect(replies).toHaveAttribute('aria-label', 'Replies: Patch')
  await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
  const manage = page.getByRole('dialog', { name: 'Manage members' })
  await expect(manage).toBeVisible()
  await manage.getByRole('checkbox', { name: /Patch/ }).uncheck()
  await expect(manage.getByText('Removing Patch changes Replies to Only when mentioned.')).toBeVisible()
  await manage.getByRole('button', { name: 'Apply changes' }).click()
  await expect(manage).toHaveCount(0)
  await expect(replies).toHaveAttribute('aria-label', 'Replies: Only when mentioned')
  await expect(sidebar.locator('[data-group-member="Patch"]')).toHaveCount(0)

  // Make coordinator from the member menu sets Nova as the default replier.
  await sidebar.locator('[data-group-member="Nova"]').click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: 'Make coordinator' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Make coordinator' }).click()
  await expect(replies).toHaveAttribute('aria-label', 'Replies: Nova')
  await expect(sidebar.locator('[data-group-member="Nova"]')).toHaveAttribute('data-group-coordinator', '')
})


test('edits a bot sprite in settings and syncs the sidebar row, group mark and reply head', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const releaseRow = page.getByRole('button', { name: 'Release room, Idle' })
  await expect(releaseRow.locator('.group-faces-avatar').first()).toHaveAttribute('data-sprite', 'glob')

  await page.getByRole('button', { name: 'Nova, Idle' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Bot settings' }).click()
  const picker = page.locator('.bot-avatar-picker')
  await picker.getByRole('radio', { name: 'At sign' }).click()
  await picker.getByRole('radio', { name: 'Rosewood' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Back to chat' }).click()

  const workspace = await openReleaseRoom(page)
  const novaRowAvatar = page.getByRole('button', { name: 'Nova, Idle' }).locator('.bot-avatar')
  await expect(novaRowAvatar).toHaveAttribute('data-sprite', 'at')
  await expect(novaRowAvatar).toHaveAttribute('data-accent', 'rosewood')
  // The group mark (overlapping member faces) and the 18px reply-head sprite follow.
  await expect(releaseRow.locator('.group-faces-avatar').first()).toHaveAttribute('data-sprite', 'at')
  const replyAvatar = workspace.locator('.group-transcript')
    .getByRole('article', { name: 'Reply from Nova' })
    .locator('.group-reply-head .bot-avatar')
  await expect(replyAvatar).toHaveAttribute('data-sprite', 'at')
  await expect(replyAvatar).toHaveAttribute('data-accent', 'rosewood')
})

test('restores group file tabs, active file and Files panel after view switches, settings and reload', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await sidebar.getByRole('tab', { name: 'Files' }).click()
  await sidebar.getByRole('button', { name: 'notes', exact: true }).click()
  await sidebar.locator('button[title^="notes/plan.md"]').click()
  const tabs = workspace.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md'])
  await workspace.getByRole('link', { name: 'checklist' }).click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md'])
  await sidebar.locator('.group-remote-file-row').click()
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md', 'Scribe · outline.md'])
  await expect(workspace.getByText('Draft copy for the release notes.')).toBeVisible()
  await tabs.getByRole('tab', { name: 'plan.md' }).click()
  await expect(workspace.getByRole('heading', { name: 'Release plan' })).toBeVisible()

  // Leave to another view (a Bot chat) and come back.
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await expect(page.locator('section[aria-label="Bot workspace"]')).toBeVisible()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const restored = page.locator('section[aria-label="Group workspace"]')
  const restoredTabs = restored.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(restoredTabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'checklist.md', 'Scribe · outline.md'])
  await expect(restoredTabs.getByRole('tab', { name: 'plan.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(restored.getByRole('heading', { name: 'Release plan' })).toBeVisible()
  await expect(restored.getByText('group-release-room / notes / plan.md')).toBeVisible()
  const restoredSidebar = restored.getByRole('complementary', { name: 'Group sidebar' })
  await expect(restoredSidebar.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')

  // Settings unmounts the room too; returning keeps the same state.
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(restoredTabs.getByRole('tab', { name: 'plan.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(restored.getByRole('heading', { name: 'Release plan' })).toBeVisible()

  // Close an inactive tab; it stays closed after leaving and returning.
  await restoredTabs.getByRole('tab', { name: 'checklist.md' }).hover()
  await restoredTabs.getByRole('button', { name: 'Close checklist.md' }).click()
  await expect(restoredTabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'Scribe · outline.md'])
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const afterClose = page.locator('section[aria-label="Group workspace"]')
  const afterCloseTabs = afterClose.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(afterCloseTabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'Scribe · outline.md'])
  await expect(afterCloseTabs.getByRole('tab', { name: 'plan.md' })).toHaveAttribute('aria-selected', 'true')

  // Home Chat returns to Room Chat; leaving and returning keeps Room Chat active.
  await afterCloseTabs.getByRole('tab', { name: 'Room Chat' }).click()
  await expect(afterCloseTabs.getByRole('tab', { name: 'Room Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(afterClose.locator('textarea')).toBeVisible()
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const afterChat = page.locator('section[aria-label="Group workspace"]')
  const afterChatTabs = afterChat.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(afterChatTabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'Scribe · outline.md'])
  await expect(afterChatTabs.getByRole('tab', { name: 'Room Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(afterChat.locator('textarea')).toBeVisible()
  await expect(
    afterChat.getByRole('complementary', { name: 'Group sidebar' }).getByRole('tab', { name: 'Files' }),
  ).toHaveAttribute('aria-selected', 'true')

  // Reload the app; entering the room restores the same state from localStorage.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const reloaded = page.locator('section[aria-label="Group workspace"]')
  const reloadedTabs = reloaded.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(reloadedTabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'Scribe · outline.md'])
  await expect(reloadedTabs.getByRole('tab', { name: 'Room Chat' })).toHaveAttribute('aria-selected', 'true')
  await expect(reloaded.locator('textarea')).toBeVisible()
  await expect(
    reloaded.getByRole('complementary', { name: 'Group sidebar' }).getByRole('tab', { name: 'Files' }),
  ).toHaveAttribute('aria-selected', 'true')
})

test('drops a removed member file tab and persists the cleanup', async ({ page }) => {
  await gotoGroupWorkbench(page)
  const workspace = await openReleaseRoom(page)
  const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
  await sidebar.getByRole('tab', { name: 'Files' }).click()
  await sidebar.getByRole('button', { name: 'notes', exact: true }).click()
  await sidebar.locator('button[title^="notes/plan.md"]').click()
  await sidebar.locator('.group-remote-file-row').click()
  const tabs = workspace.getByRole('tablist', { name: 'Group workspace tabs' })
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md', 'Scribe · outline.md'])
  await expect(tabs.getByRole('tab', { name: 'Scribe · outline.md' })).toHaveAttribute('aria-selected', 'true')

  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
  const dialog = page.getByRole('dialog', { name: 'Manage members' })
  await dialog.getByRole('checkbox', { name: /Scribe/ }).uncheck()
  await dialog.getByRole('button', { name: 'Apply changes' }).click()
  await expect(dialog).toHaveCount(0)

  // The removed member's tab disappears; the previous surviving tab becomes active.
  await expect(tabs.getByRole('tab')).toHaveText(['Room Chat', 'plan.md'])
  await expect(tabs.getByRole('tab', { name: 'plan.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(workspace.getByRole('heading', { name: 'Release plan' })).toBeVisible()

  // The cleanup is persisted across leaving and returning.
  await page.getByRole('button', { name: 'Nova, Idle' }).click()
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const restored = page.locator('section[aria-label="Group workspace"]')
  await expect(
    restored.getByRole('tablist', { name: 'Group workspace tabs' }).getByRole('tab'),
  ).toHaveText(['Room Chat', 'plan.md'])
})
