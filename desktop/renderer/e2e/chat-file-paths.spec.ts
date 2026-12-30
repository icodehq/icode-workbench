import { expect, test, type APIRequestContext } from '@playwright/test'

import { baseSession, gotoChat, resetFixture } from './helpers'

const STAMP = '2026-01-01T00:00:00.000Z'
const STAMP_END = '2026-01-01T00:00:03.000Z'
const ROOT = '/home/e2e/worktrees/wt_e2e'
const LONG_DIR = 'packages/workbench/client/src/features/chat/transcript/components/rows/editors/very-long-directory-name/another-long-directory-name'
const LONG_RAW = `${ROOT}/${LONG_DIR}/ChatFileRow.tsx`
const OLD_RAW = `${ROOT}/src/legacy/old-name.ts`
const NEW_RAW = `${ROOT}/src/current/new-name.ts`
const OUTSIDE_RAW = '/home/e2e/Desktop/notes/plan.md'
const TOOL_RAW = `${ROOT}/src/active.ts`

async function resetPathFixture(request: APIRequestContext): Promise<void> {
  await resetFixture(request, {
    repos: [{
      id: 'repo_e2e', name: 'iCode', path: '/home/e2e/projects/icode',
      defaultBranch: 'main', available: true, createdAt: STAMP, updatedAt: STAMP,
    }],
    worktrees: [{
      id: 'wt_e2e', repoId: 'repo_e2e', kind: 'primary',
      path: ROOT, branch: 'feature/file-paths',
      baseRef: 'main', baseOid: '0123456789abcdef0123456789abcdef01234567',
      state: 'ready', locked: false, createdAt: STAMP, updatedAt: STAMP,
    }],
    session: { ...baseSession, worktreeId: 'wt_e2e', title: 'File path display' },
    turns: [{
      turnId: 'trn_paths', state: 'completed', prompt: 'Show readable file paths',
      startedAt: STAMP, endedAt: STAMP_END,
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_paths', kind: 'file.changed',
        payload: {
          toolCallId: 'file_long', path: LONG_RAW, changeKind: 'edited',
          diff: '-old\n+new', additions: 1, deletions: 1,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 2, turnId: 'trn_paths', kind: 'file.changed',
        payload: {
          toolCallId: 'file_rename', path: NEW_RAW, oldPath: OLD_RAW,
          changeKind: 'renamed', diff: '-legacy\n+current', additions: 1, deletions: 1,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 3, turnId: 'trn_paths', kind: 'file.changed',
        payload: {
          toolCallId: 'file_outside', path: OUTSIDE_RAW, changeKind: 'edited',
          diff: '-a\n+b', additions: 1, deletions: 1,
        },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 4, turnId: 'trn_paths', kind: 'tool.started',
        payload: { toolCallId: 'read_paths', name: 'Read', input: { file_path: TOOL_RAW } },
        createdAt: STAMP, updatedAt: STAMP,
      },
      {
        ordinal: 5, turnId: 'trn_paths', kind: 'message.completed',
        payload: { messageId: 'm_paths', text: 'Paths updated.' },
        createdAt: STAMP, updatedAt: STAMP,
      },
    ],
    requests: [],
  })
}

test('shows readable relative paths, directory/file hierarchy, and full-path tooltips', async ({ page, request }) => {
  await resetPathFixture(request)
  await gotoChat(page, 'light', ROOT)

  const rollup = page.locator('.chat-turn-diff').first()
  await expect(rollup).toBeVisible()
  const rows = rollup.locator('.chat-turn-diff-file')
  await expect(rows).toHaveCount(3)

  // 1. Long absolute worktree path: relative display, muted directory,
  //    middle-shortened directory, file name fully visible, tooltip raw path.
  const longRow = rows.nth(0)
  await expect(longRow).toHaveAttribute('data-turn-diff-path', LONG_RAW)
  const longPath = longRow.locator('.file-path')
  const longDir = longPath.locator('.chat-path-dir')
  const longName = longPath.locator('.chat-path-name')
  await expect(longName).toHaveText('ChatFileRow.tsx')
  await expect(longName).toBeVisible()
  await expect.poll(async () => await longDir.textContent()).toContain('…')
  await expect(longPath).toHaveAttribute('data-raw-path', LONG_RAW)
  await expect(longPath).toHaveAttribute('data-full-path', LONG_RAW)
  await expect(longPath).toHaveAttribute('title', `${LONG_DIR}/ChatFileRow.tsx\n${LONG_RAW}`)
  const colors = await longPath.evaluate((element) => {
    const dir = element.querySelector('.chat-path-dir')
    const name = element.querySelector('.chat-path-name')
    if (dir === null || name === null) throw new Error('path parts missing')
    return {
      dir: getComputedStyle(dir).color,
      name: getComputedStyle(name).color,
    }
  })
  expect(colors.dir).not.toBe(colors.name)
  const toggle = longRow.locator('.chat-turn-diff-row')
  const ariaLabel = await toggle.getAttribute('aria-label')
  expect(ariaLabel).toContain(`${LONG_DIR}/ChatFileRow.tsx`)
  expect(ariaLabel).toContain(LONG_RAW)

  const boxes = await Promise.all([
    toggle.boundingBox(),
    longName.boundingBox(),
    longRow.locator('.chat-diff-stats').boundingBox(),
    longRow.locator('.chat-disclosure-chevron').boundingBox(),
  ])
  const [rowBox, nameBox, statsBox, chevronBox] = boxes
  expect(rowBox).not.toBeNull()
  expect(nameBox).not.toBeNull()
  expect(statsBox).not.toBeNull()
  expect(chevronBox).not.toBeNull()
  expect(nameBox!.width).toBeGreaterThan(20)
  expect(nameBox!.x).toBeGreaterThanOrEqual(rowBox!.x - 1)
  expect(nameBox!.x + nameBox!.width).toBeLessThanOrEqual(statsBox!.x + 1)
  expect(statsBox!.x + statsBox!.width).toBeLessThanOrEqual(chevronBox!.x + 1)
  expect(chevronBox!.x + chevronBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1)

  // Expand/collapse still works from the row.
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(longRow.locator('.chat-diff-line.add')).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  // 2. Rename formats both sides with the same directory/file rules.
  const renameRow = rows.nth(1)
  const oldPath = renameRow.locator('.chat-file-old')
  await expect(oldPath).toHaveAttribute('data-raw-path', OLD_RAW)
  await expect(oldPath.locator('.chat-path-dir')).toHaveText('src/legacy/')
  await expect(oldPath.locator('.chat-path-name')).toHaveText('old-name.ts')
  await expect(oldPath).toHaveAttribute('title', `src/legacy/old-name.ts\n${OLD_RAW}`)
  const newPath = renameRow.locator('.file-path')
  await expect(newPath).toHaveAttribute('data-raw-path', NEW_RAW)
  await expect(newPath.locator('.chat-path-dir')).toHaveText('src/current/')
  await expect(newPath.locator('.chat-path-name')).toHaveText('new-name.ts')
  await expect(renameRow.locator('.chat-file-arrow')).toHaveText('→')

  // 3. Outside-workspace path uses ~/ fallback plus a visible marker.
  const outsideRow = rows.nth(2)
  const outsidePath = outsideRow.locator('.file-path')
  await expect(outsidePath).toHaveAttribute('data-outside-workspace', 'true')
  await expect(outsidePath.locator('.chat-path-dir')).toHaveText('~/Desktop/notes/')
  await expect(outsidePath.locator('.chat-path-name')).toHaveText('plan.md')
  await expect(outsidePath.locator('.chat-path-outside')).toHaveText('outside')
  await expect(outsidePath).toHaveAttribute('title', `~/Desktop/notes/plan.md\n${OUTSIDE_RAW}`)
  await expect(outsidePath.locator('.chat-path-name')).toBeVisible()

  // 4. Path-like tool target in the folded work run.
  await page.locator('.chat-turn-fold > .chat-disclosure-summary').click()
  await page.locator('.chat-turn-fold-rows .chat-tools-summary').click()
  const toolTarget = page.locator('.chat-tool-target.chat-path')
  await expect(toolTarget.locator('.chat-path-dir')).toHaveText('src/')
  await expect(toolTarget.locator('.chat-path-name')).toHaveText('active.ts')
  await expect(toolTarget).toHaveAttribute('data-raw-path', TOOL_RAW)
  await expect(toolTarget).toHaveAttribute('title', `src/active.ts\n${TOOL_RAW}`)
})

test('keeps the file name visible at a narrow width and without a workspace root', async ({ page, request }) => {
  await resetPathFixture(request)
  await gotoChat(page, 'light', ROOT)
  await page.setViewportSize({ width: 520, height: 900 })
  const longRow = page.locator('.chat-turn-diff-file').first()
  const longPath = longRow.locator('.file-path')
  const longDir = longPath.locator('.chat-path-dir')
  const longName = longPath.locator('.chat-path-name')
  await expect.poll(async () => await longDir.textContent()).toContain('…')
  await expect(longName).toHaveText('ChatFileRow.tsx')
  await expect(longName).toBeVisible()
  const boxes = await Promise.all([
    longRow.locator('.chat-turn-diff-row').boundingBox(),
    longName.boundingBox(),
    longRow.locator('.chat-diff-stats').boundingBox(),
    longRow.locator('.chat-disclosure-chevron').boundingBox(),
  ])
  const [rowBox, nameBox, statsBox, chevronBox] = boxes
  expect(nameBox!.width).toBeGreaterThan(20)
  expect(nameBox!.x + nameBox!.width).toBeLessThanOrEqual(statsBox!.x + 1)
  expect(statsBox!.x + statsBox!.width).toBeLessThanOrEqual(chevronBox!.x + 1)
  expect(chevronBox!.x + chevronBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 1)

  await resetPathFixture(request)
  await gotoChat(page, 'light')
  const fallbackRow = page.locator('.chat-turn-diff-file').first()
  const fallbackPath = fallbackRow.locator('.file-path')
  await expect(fallbackPath.locator('.chat-path-name')).toHaveText('ChatFileRow.tsx')
  await expect(fallbackPath.locator('.chat-path-dir')).toContainText('…')
  await expect(fallbackPath).not.toHaveAttribute('data-outside-workspace', 'true')
  expect(await fallbackPath.getAttribute('title')).toContain(LONG_RAW)
})
