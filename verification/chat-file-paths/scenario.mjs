import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createHarness, sleep, waitUntil } from '../chat-ui/harness.mjs'
import { FILE_PATHS_LONG_DIR } from '../chat-ui/fake-provider.mjs'

export const TITLE = 'File path display'

export function makeRootDir(prefix = 'icode-chat-file-paths-') {
  const base = existsSync('/home/olive') ? '/home/olive/.cache' : undefined
  return base === undefined
    ? mkdtempSync(join('/tmp', prefix))
    : mkdtempSync(join(base, prefix))
}

export function seedRenameAndOutside(dbPath, { sessionId, incarnationId, turnId, repoDir, outsideRaw }) {
  const payloads = [
    {
      toolCallId: 'seed_rename',
      path: `${repoDir}/src/current/new-name.ts`,
      oldPath: `${repoDir}/src/legacy/old-name.ts`,
      changeKind: 'renamed',
      diff: '-export const legacy = 1\n+export const current = 2',
      additions: 1,
      deletions: 1,
    },
    {
      toolCallId: 'seed_outside',
      path: outsideRaw,
      changeKind: 'edited',
      diff: '-draft\n+ready',
      additions: 1,
      deletions: 1,
    },
  ]
  const now = Date.now()
  const script = `import json, sqlite3, sys
db, session_id, incarnation_id, turn_id, payloads, now = sys.argv[1:]
con = sqlite3.connect(db)
for index, payload in enumerate(json.loads(payloads)):
    tool_call_id = payload["toolCallId"]
    con.execute(
        "INSERT INTO chat_items (session_id, incarnation_id, turn_id, bridge_seq, item_key, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'file.changed', ?, ?, ?)",
        (session_id, incarnation_id, turn_id, 900 + index, "file:" + tool_call_id, json.dumps(payload), int(now), int(now)),
    )
con.commit()
con.close()`
  execFileSync('python3', ['-c', script, dbPath, sessionId, incarnationId, turnId, JSON.stringify(payloads), String(now)])
}

export async function createPathSession({ rootDir, recordVideo = false, hideUntilReady = true } = {}) {
  const root = rootDir ?? makeRootDir()
  const harness = await createHarness({
    rootDir: root,
    recordVideo,
    hideUntilReady,
    verbose: true,
  })
  const { repoId, worktreeId } = await harness.seedRepository()
  harness.provider.state.repoDir = harness.repoDir
  mkdirSync(join(harness.repoDir, FILE_PATHS_LONG_DIR), { recursive: true })
  const outsideRaw = join(harness.root, 'outside', 'notes', 'plan.md')
  mkdirSync(join(harness.root, 'outside', 'notes'), { recursive: true })
  writeFileSync(outsideRaw, 'ready\n')
  mkdirSync(join(harness.repoDir, 'src', 'legacy'), { recursive: true })
  mkdirSync(join(harness.repoDir, 'src', 'current'), { recursive: true })
  writeFileSync(join(harness.repoDir, 'src', 'legacy', 'old-name.ts'), 'export const legacy = 1\n')
  writeFileSync(join(harness.repoDir, 'src', 'current', 'new-name.ts'), 'export const current = 2\n')

  const providerId = await harness.createProvider({ harness: 'claude', name: 'Path Display Provider' })
  const session = await harness.createWorktreeSession({
    worktreeId,
    harness: 'claude',
    providerId,
    title: TITLE,
    permissionMode: 'full-access',
  })
  await harness.waitSessionLive(session.id)
  await harness.seedPrompt(session.id, 'Edit files using absolute paths [[scenario:file-paths]]', {
    timeoutMs: 60_000,
  })
  await harness.waitTurnsIdle(session.id, { timeoutMs: 30_000, quietMs: 500 })

  const history = await harness.history(session.id)
  const turn = history.turns[0]
  if (turn === undefined) throw new Error('file-paths scenario produced no turn')
  const snapshot = await harness.api('GET', `/v1/hosts/${harness.hostId}/sessions/${session.id}`)
  const incarnationId = snapshot.session?.incarnationId
  if (!incarnationId) throw new Error('session snapshot has no incarnationId')
  const dbPath = join(harness.profileDir, 'host.db')
  seedRenameAndOutside(dbPath, {
    sessionId: session.id,
    incarnationId,
    turnId: turn.turnId,
    repoDir: harness.repoDir,
    outsideRaw,
  })
  return {
    harness,
    root,
    sessionId: session.id,
    turnId: turn.turnId,
    repoDir: harness.repoDir,
    longRaw: `${harness.repoDir}/${FILE_PATHS_LONG_DIR}/ChatFileRow.tsx`,
    oldRaw: `${harness.repoDir}/src/legacy/old-name.ts`,
    newRaw: `${harness.repoDir}/src/current/new-name.ts`,
    outsideRaw,
  }
}

export async function openPathSession(harness) {
  const { page } = harness
  await harness.showWindow()
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await sleep(1500)
  const treeSession = page.getByRole('treeitem').filter({ hasText: TITLE })
  await treeSession.waitFor({ state: 'visible', timeout: 30_000 })
  await treeSession.click()
  const pane = page.locator('.chat-pane:visible')
  await pane.locator('[data-chat-session-header]').waitFor({ state: 'visible', timeout: 20_000 })
  await pane.locator('.chat-turn-diff').first().waitFor({ state: 'visible', timeout: 20_000 })
  await sleep(500)
  return pane
}

export async function sendLivePrompt(harness, text) {
  const { page } = harness
  const box = page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
  await box.waitFor({ state: 'visible', timeout: 15_000 })
  await box.click()
  await box.fill(text)
  await box.press('Enter')
  await sleep(150)
  if ((await box.inputValue()).trim() !== '') await box.press('Enter')
}

export async function waitLiveToolRow(harness, sessionId) {
  const { page } = harness
  await harness.waitTurnsIdle(sessionId, { timeoutMs: 30_000, quietMs: 400 })
  await sleep(600)
  const folds = page.locator('.chat-pane:visible .chat-turn-fold')
  const fold = folds.last()
  await fold.locator('.chat-disclosure-summary').first().click()
  await sleep(250)
  const workSummary = fold.locator('.chat-turn-fold-rows .chat-tools-summary').last()
  await workSummary.click()
  await sleep(300)
  return page.locator('.chat-pane:visible .chat-tool-target.chat-path').last()
}

export async function readPathRow(page, rawPath) {
  const row = page.locator(`.chat-turn-diff-file[data-turn-diff-path="${rawPath}"]`).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  return row.evaluate((element) => {
    const path = element.querySelector('.file-path')
    const dir = path?.querySelector('.chat-path-dir')
    const name = path?.querySelector('.chat-path-name')
    const toggle = element.querySelector('.chat-turn-diff-row')
    const stats = element.querySelector('.chat-diff-stats')
    const chevron = element.querySelector('.chat-disclosure-chevron')
    const rect = (node) => {
      if (node === null) return null
      const box = node.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right }
    }
    return {
      rawPath: path?.getAttribute('data-raw-path') ?? null,
      fullPath: path?.getAttribute('data-full-path') ?? null,
      displayPath: path?.getAttribute('data-display-path') ?? null,
      title: path?.getAttribute('title') ?? null,
      ariaLabel: toggle?.getAttribute('aria-label') ?? null,
      dirText: dir?.textContent ?? null,
      dirColor: dir === null || dir === undefined ? null : getComputedStyle(dir).color,
      nameText: name?.textContent ?? null,
      nameColor: name === null || name === undefined ? null : getComputedStyle(name).color,
      outside: path?.getAttribute('data-outside-workspace') === 'true',
      outsideBadge: path?.querySelector('.chat-path-outside')?.textContent ?? null,
      row: rect(toggle),
      dir: rect(dir),
      name: rect(name),
      stats: rect(stats),
      chevron: rect(chevron),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }
  })
}
