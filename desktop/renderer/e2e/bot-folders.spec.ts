import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { openNewMenu } from './helpers'

interface StoredFolder {
  id: string
  name: string
  icon?: string
  folded: boolean
  keys: string[]
}

interface StoredLayout {
  version: 1
  folders: StoredFolder[]
  root: string[]
}

const STORAGE_KEY = 'icode.web.botFolders.v1'
const BOT_NOVA = 'hst_e2e:bot_nova'
const BOT_PATCH = 'hst_e2e:bot_patch'
const BOT_FORGE = 'hst_e2e:bot_forge'
const ROOM_RELEASE = 'group:hst_e2e:grp_release'
const ROOM_BUILD = 'group:hst_e2e:grp_build'

async function resetFixture(
  request: APIRequestContext,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const response = await request.post('/v1/e2e/reset', { data: overrides })
  if (!response.ok()) {
    throw new Error(`fixture reset failed: ${response.status()} ${await response.text()}`)
  }
}

async function gotoBotWorkbench(
  page: Page,
  expected: { nova?: string; patch?: string; forge?: string } = {},
): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('icode.desktop.locale', 'en')
    localStorage.setItem('icode.desktop.theme', 'light')
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: `Nova, ${expected.nova ?? 'Idle'}` })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Forge, Stopped' })).toBeVisible()
  if (expected.patch !== undefined) {
    await expect(page.getByRole('button', { name: `Patch, ${expected.patch}` })).toBeVisible()
  }
}

function rowByKey(page: Page, key: string): Locator {
  return page.locator(`[data-row-key="${key}"]`)
}

function folderRow(page: Page, folderId: string): Locator {
  return page.locator(`[data-folder-row="${folderId}"]`)
}

function folderToggle(page: Page, folderId: string): Locator {
  return page.locator(`[data-folder-row="${folderId}"] button[aria-expanded]`)
}

function folderMembers(page: Page, folderId: string): Locator {
  return page.locator(`[data-folder-members="${folderId}"]`)
}

async function readLayout(page: Page): Promise<StoredLayout> {
  const layout = await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  }, STORAGE_KEY) as StoredLayout | null
  if (layout === null) throw new Error('folder layout missing from localStorage')
  return layout
}

async function folderId(page: Page, name: string): Promise<string> {
  const layout = await readLayout(page)
  const folder = layout.folders.find((entry) => entry.name === name)
  if (folder === undefined) throw new Error(`folder missing: ${name}`)
  return folder.id
}

async function rootRowKeys(page: Page): Promise<string[]> {
  return await page.evaluate(() => (
    Array.from(document.querySelectorAll<HTMLElement>('section[aria-label="Bots"] [data-row-key]'))
      .filter((element) => element.closest('[data-folder-members]') === null)
      .map((element) => element.getAttribute('data-row-key') ?? '')
  ))
}

type DropBand = 'folder-before' | 'folder-middle' | 'folder-after' | 'row-before' | 'row-after'

async function dragRow(source: Locator, target: Locator, band: DropBand): Promise<void> {
  const box = await target.boundingBox()
  if (box === null) throw new Error('drag target is not visible')
  const ratio = band === 'folder-before'
    ? 0.1
    : band === 'folder-middle'
      ? 0.5
      : band === 'folder-after'
        ? 0.9
        : band === 'row-before'
          ? 0.25
          : 0.75
  await source.dragTo(target, {
    targetPosition: { x: Math.round(box.width / 2), y: Math.round(box.height * ratio) },
  })
}

async function createFolder(page: Page, name: string, options: { icon?: string; keys?: string[] } = {}): Promise<void> {
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'New folder' })).toBeVisible()
  await dialog.getByLabel('Folder name').fill(name)
  if (options.icon !== undefined) {
    await dialog.getByRole('button', { name: `Icon: ${options.icon}` }).click()
  }
  for (const key of options.keys ?? []) {
    await dialog.locator(`input[data-item-key="${key}"]`).click()
  }
  await dialog.getByRole('button', { name: 'Create folder' }).click()
  await expect(dialog).toHaveCount(0)
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
})

test('creates folders, drags bots and rooms, interleaves root order, deletes, and persists across reload', async ({ page }) => {
  await gotoBotWorkbench(page)
  const newMenu = page.getByRole('button', { name: 'New bot, group chat or folder' })
  await expect(newMenu).toBeVisible()
  await openNewMenu(page)
  await expect(page.getByRole('menuitem', { name: 'New bot' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'New group chat' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'New folder' })).toBeVisible()

  // Header New folder dialog: validation, name, icon.
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create folder' }).click()
  await expect(dialog.getByText('Enter a folder name.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await createFolder(page, 'Alpha', { icon: '🚀' })
  // Duplicate names are rejected with normalized comparison.
  await openNewMenu(page)
  await page.getByRole('menuitem', { name: 'New folder' }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Folder name').fill(' alpha ')
  await dialog.getByRole('button', { name: 'Create folder' }).click()
  await expect(dialog.getByText('A folder named “alpha” already exists.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await createFolder(page, 'Beta')

  const alphaId = await folderId(page, 'Alpha')
  const betaId = await folderId(page, 'Beta')
  const initial = await readLayout(page)
  expect(initial.root).toEqual([
    BOT_NOVA, BOT_PATCH, BOT_FORGE, ROOM_RELEASE, `folder:${alphaId}`, `folder:${betaId}`,
  ])
  expect(initial.folders.find((entry) => entry.id === alphaId)?.icon).toBe('🚀')

  // Drag a bot and a room into the folder (folder header middle band).
  await dragRow(rowByKey(page, BOT_PATCH), folderRow(page, alphaId), 'folder-middle')
  await expect(folderMembers(page, alphaId).locator(`[data-row-key="${BOT_PATCH}"]`)).toBeVisible()
  expect((await readLayout(page)).folders.find((entry) => entry.id === alphaId)?.keys).toEqual([BOT_PATCH])

  await dragRow(rowByKey(page, ROOM_RELEASE), folderRow(page, alphaId), 'folder-middle')
  await expect(folderMembers(page, alphaId).locator(`[data-row-key="${ROOM_RELEASE}"]`)).toBeVisible()
  expect((await readLayout(page)).folders.find((entry) => entry.id === alphaId)?.keys).toEqual([BOT_PATCH, ROOM_RELEASE])

  // Reorder within the folder: room before bot.
  await dragRow(rowByKey(page, ROOM_RELEASE), rowByKey(page, BOT_PATCH), 'row-before')
  expect((await readLayout(page)).folders.find((entry) => entry.id === alphaId)?.keys).toEqual([ROOM_RELEASE, BOT_PATCH])
  await expect(folderMembers(page, alphaId).locator('[data-row-key]').first()).toHaveAttribute('data-row-key', ROOM_RELEASE)

  // Drag the member out to the root after Nova.
  await dragRow(rowByKey(page, BOT_PATCH), rowByKey(page, BOT_NOVA), 'row-after')
  await expect(page.locator(`[data-folder-members="${alphaId}"] [data-row-key="${BOT_PATCH}"]`)).toHaveCount(0)
  expect((await readLayout(page)).folders.find((entry) => entry.id === alphaId)?.keys).toEqual([ROOM_RELEASE])
  expect((await readLayout(page)).root).toEqual([
    BOT_NOVA, BOT_PATCH, BOT_FORGE, `folder:${alphaId}`, `folder:${betaId}`,
  ])

  // Root interleaving: folder before a bot, folder between root rows.
  await dragRow(folderRow(page, alphaId), rowByKey(page, BOT_NOVA), 'row-before')
  await dragRow(folderRow(page, betaId), rowByKey(page, BOT_PATCH), 'row-after')
  expect((await readLayout(page)).root).toEqual([
    `folder:${alphaId}`, BOT_NOVA, BOT_PATCH, `folder:${betaId}`, BOT_FORGE,
  ])
  expect(await rootRowKeys(page)).toEqual([
    `folder:${alphaId}`, BOT_NOVA, BOT_PATCH, `folder:${betaId}`, BOT_FORGE,
  ])

  // Dropping a folder onto another folder's middle is inert (no nesting).
  const beforeNested = await readLayout(page)
  await dragRow(folderRow(page, betaId), folderRow(page, alphaId), 'folder-middle')
  expect(await readLayout(page)).toEqual(beforeNested)
  expect(beforeNested.folders.find((entry) => entry.id === alphaId)?.keys).not.toContain(`folder:${betaId}`)

  // Menu equivalents: folder Move down, bot Move down, folder Move up.
  await page.getByRole('button', { name: 'Alpha folder actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move up' })).toBeDisabled()
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  expect((await readLayout(page)).root).toEqual([
    BOT_NOVA, `folder:${alphaId}`, BOT_PATCH, `folder:${betaId}`, BOT_FORGE,
  ])

  await rowByKey(page, BOT_PATCH).click({ button: 'right' })
  const patchMenu = page.getByRole('menu')
  for (const label of ['Open chat', 'Stop', 'Bot settings', 'Copy workspace path', 'Move up', 'Move down', 'Move to folder…', 'Delete bot…']) {
    await expect(patchMenu.getByRole('menuitem', { name: label })).toBeVisible()
  }
  await patchMenu.getByRole('menuitem', { name: 'Move down' }).click()
  expect((await readLayout(page)).root).toEqual([
    BOT_NOVA, `folder:${alphaId}`, `folder:${betaId}`, BOT_PATCH, BOT_FORGE,
  ])

  await page.getByRole('button', { name: 'Alpha folder actions' }).click()
  await page.getByRole('menuitem', { name: 'Move up' }).click()
  expect((await readLayout(page)).root).toEqual([
    `folder:${alphaId}`, BOT_NOVA, `folder:${betaId}`, BOT_PATCH, BOT_FORGE,
  ])

  // Move to folder… picker moves a row in and back out with No folder.
  await rowByKey(page, BOT_NOVA).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radio', { name: 'No folder' })).toHaveAttribute('aria-checked', 'true')
  await dialog.locator(`button[data-move-target="${betaId}"]`).click()
  await expect(dialog).toHaveCount(0)
  expect((await readLayout(page)).folders.find((entry) => entry.id === betaId)?.keys).toEqual([BOT_NOVA])
  expect((await readLayout(page)).root).toEqual([
    `folder:${alphaId}`, `folder:${betaId}`, BOT_PATCH, BOT_FORGE,
  ])

  await rowByKey(page, BOT_NOVA).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog.locator(`button[data-move-target="${betaId}"]`)).toHaveAttribute('aria-checked', 'true')
  await dialog.locator('button[data-move-target="none"]').click()
  expect((await readLayout(page)).folders.find((entry) => entry.id === betaId)?.keys).toEqual([])
  expect((await readLayout(page)).root).toEqual([
    `folder:${alphaId}`, `folder:${betaId}`, BOT_PATCH, BOT_FORGE, BOT_NOVA,
  ])

  // Put Patch and Nova into Beta, then delete the folder: members return at its root position.
  await rowByKey(page, BOT_PATCH).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  await page.getByRole('dialog').locator(`button[data-move-target="${betaId}"]`).click()
  await rowByKey(page, BOT_NOVA).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  await page.getByRole('dialog').locator(`button[data-move-target="${betaId}"]`).click()
  expect((await readLayout(page)).folders.find((entry) => entry.id === betaId)?.keys).toEqual([BOT_PATCH, BOT_NOVA])
  expect((await readLayout(page)).root).toEqual([`folder:${alphaId}`, `folder:${betaId}`, BOT_FORGE])

  await page.getByRole('button', { name: 'Beta folder actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete folder…' }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog).toContainText("Only the folder is removed. Its bots and group chats stay and return to the root at this folder's position.")
  await dialog.getByRole('button', { name: 'Delete folder' }).click()
  await expect(dialog).toHaveCount(0)
  const afterDelete = await readLayout(page)
  expect(afterDelete.folders.map((entry) => entry.name)).toEqual(['Alpha'])
  expect(afterDelete.root).toEqual([`folder:${alphaId}`, BOT_PATCH, BOT_NOVA, BOT_FORGE])
  expect(await rootRowKeys(page)).toEqual([`folder:${alphaId}`, BOT_PATCH, BOT_NOVA, BOT_FORGE])
  await expect(page.locator('[data-folder-members] [data-row-key]')).toHaveCount(1)
  await expect(folderMembers(page, alphaId).locator(`[data-row-key="${ROOM_RELEASE}"]`)).toBeVisible()

  // Reload keeps the layout and folder membership.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Nova, Idle' })).toBeVisible()
  expect(await readLayout(page)).toEqual(afterDelete)
  expect(await rootRowKeys(page)).toEqual([`folder:${alphaId}`, BOT_PATCH, BOT_NOVA, BOT_FORGE])
  await expect(folderMembers(page, alphaId).locator(`[data-row-key="${ROOM_RELEASE}"]`)).toBeVisible()
})

test('folds folders with aggregate dots from fixture statuses, persists folded state, and auto-expands on selection', async ({ page, request }) => {
  const state = await (await request.get('/v1/e2e/state')).json()
  const sessions = state.botSessions as Array<Record<string, unknown>>
  const novaHome = sessions.find((entry) => entry.botId === 'bot_nova' && entry.botHome === true)
  const patchHome = sessions.find((entry) => entry.botId === 'bot_patch' && entry.botHome === true)
  const forgeHome = sessions.find((entry) => entry.botId === 'bot_forge' && entry.botHome === true)
  if (novaHome === undefined || patchHome === undefined || forgeHome === undefined) {
    throw new Error('fixture bot home sessions missing')
  }
  const waitingNova = {
    ...novaHome,
    activity: { ...(novaHome.activity as Record<string, unknown>), state: 'waiting', attentionKind: 'permission' },
  }
  const workingPatch = {
    ...patchHome,
    activity: { ...(patchHome.activity as Record<string, unknown>), state: 'working' },
  }
  const baseGroup = state.groups[0]
  const basePost = baseGroup.posts[0]
  const baseTurn = basePost.turns[0]
  const buildRoom = {
    ...baseGroup,
    id: 'grp_build',
    name: 'Build room',
    folder: 'group-build-room',
    workspacePath: '/home/e2e/.icode/host/hst_e2e/bots/group-build-room',
    posts: [{
      ...basePost,
      id: 'gpost_build',
      groupId: 'grp_build',
      turns: [{
        ...baseTurn,
        id: 'gturn_build',
        postId: 'gpost_build',
        groupId: 'grp_build',
        status: 'running',
        replyText: '',
        streamingText: 'Building…',
        endedAt: undefined,
        updatedAt: '2026-01-01T00:00:30.000Z',
      }],
    }],
  }
  await resetFixture(request, {
    turns: [],
    items: [],
    requests: [],
    botChats: { bot_nova: [waitingNova], bot_patch: [workingPatch], bot_forge: [forgeHome] },
    groups: [baseGroup, buildRoom],
  })

  await gotoBotWorkbench(page, { nova: 'Needs you', patch: 'Working' })
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Build room, 1 working' })).toBeVisible()

  await createFolder(page, 'Mixed', { keys: [BOT_NOVA, BOT_PATCH] })
  await createFolder(page, 'Work', { keys: [ROOM_BUILD] })
  const mixedId = await folderId(page, 'Mixed')
  const workId = await folderId(page, 'Work')

  // Fold both folders: needs wins over working; working-only shows the info dot.
  await folderToggle(page, mixedId).click()
  await expect(folderToggle(page, mixedId)).toHaveAttribute('aria-expanded', 'false')
  const mixedAggregate = folderRow(page, mixedId).locator('[data-folder-aggregate]')
  await expect(mixedAggregate).toHaveAttribute('data-folder-aggregate', 'warning')
  await expect(mixedAggregate).toContainText('1')
  await expect(mixedAggregate.locator('.bot-dot')).toHaveAttribute('data-tone', 'warning')
  await expect(folderToggle(page, mixedId)).toHaveAttribute('aria-label', 'Mixed, folder, 1 needs you')

  await folderToggle(page, workId).click()
  const workAggregate = folderRow(page, workId).locator('[data-folder-aggregate]')
  await expect(workAggregate).toHaveAttribute('data-folder-aggregate', 'info')
  await expect(workAggregate).toContainText('1')
  await expect(workAggregate.locator('.bot-dot')).toHaveAttribute('data-tone', 'info')
  await expect(folderToggle(page, workId)).toHaveAttribute('aria-label', 'Work, folder, 1 working')

  // Reload keeps the folded state and aggregate dots.
  await page.reload()
  await expect(page.getByRole('button', { name: 'Forge, Stopped' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Release room, Idle' })).toBeVisible()
  await expect(folderToggle(page, mixedId)).toHaveAttribute('aria-expanded', 'false')
  await expect(folderRow(page, mixedId).locator('[data-folder-aggregate]')).toHaveAttribute('data-folder-aggregate', 'warning')
  await expect(folderRow(page, workId).locator('[data-folder-aggregate]')).toHaveAttribute('data-folder-aggregate', 'info')

  // Opening Nova from the room's Members panel selects a bot inside the folded
  // folder, which auto-expands that folder.
  await page.getByRole('button', { name: 'Release room, Idle' }).click()
  const sidebar = page.getByRole('complementary', { name: 'Group sidebar' })
  await expect(sidebar).toBeVisible()
  await sidebar.getByRole('tab', { name: 'Members' }).click()
  await page.locator('[data-group-member="Nova"]').click()
  await page.getByRole('menuitem', { name: 'Open Nova’s chat' }).click()
  await expect(page.locator('section[aria-label="Bot workspace"]')).toBeVisible()
  await expect(folderToggle(page, mixedId)).toHaveAttribute('aria-expanded', 'true')
  await expect(folderMembers(page, mixedId).locator(`[data-row-key="${BOT_NOVA}"]`)).toBeVisible()
  expect((await readLayout(page)).folders.find((entry) => entry.id === mixedId)?.folded).toBe(false)

  // Unfolding the working folder shows its member and persists the state.
  await folderToggle(page, workId).click()
  await expect(folderToggle(page, workId)).toHaveAttribute('aria-expanded', 'true')
  await expect(folderMembers(page, workId).locator(`[data-row-key="${ROOM_BUILD}"]`)).toBeVisible()
  expect((await readLayout(page)).folders.find((entry) => entry.id === workId)?.folded).toBe(false)
})
