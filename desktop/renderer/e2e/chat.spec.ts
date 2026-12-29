import { expect, test } from '@playwright/test'

import {
  HOST_ID, SESSION_ID, baseSession, composer, emit, gotoChat, resetFixture, send,
} from './helpers'

test.beforeEach(async ({ request }) => {
  await resetFixture(request)
})

test('renders the transcript and streams an answer for a real prompt', async ({ page, request }) => {
  await gotoChat(page)
  await expect(page.getByText('All tests pass.')).toBeVisible()
  await expect(page.getByText('Fix the rule')).toBeVisible()

  await send(page, 'hello E2E')
  await expect(page.getByText('Echo: hello E2E')).toBeVisible()

  const state = await (await request.get('/v1/e2e/state')).json()
  const turn = state.turns.find((entry: { prompt: string }) => entry.prompt === 'hello E2E')
  expect(turn?.state).toBe('completed')
})

test('keeps iCode animations when the OS asks for reduced motion', async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('hello motion')
  await box.press('Enter')
  const ring = page.locator('.chat-turn-status .chat-spinner-ring')
  await expect(ring).toBeVisible()
  const first = await ring.evaluate((element) => {
    const style = getComputedStyle(element)
    return { animationName: style.animationName, display: style.display, transform: style.transform }
  })
  expect(first.animationName).toBe('chat-spin')
  expect(first.display).toBe('block')
  await page.waitForTimeout(200)
  const second = await ring.evaluate((element) => getComputedStyle(element).transform)
  expect(second).not.toBe(first.transform)
})

test('honors the in-app Reduce motion setting', async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem('icode.motion', 'reduced'))
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('hello reduced')
  await box.press('Enter')
  await expect(page.locator('.chat-turn-status .chat-spinner-ring')).toBeHidden()
  await expect(page.locator('.chat-turn-status .chat-spinner-still')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced')
})

test('shows a live activity line while a turn is running', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [], holdTurns: true })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('hello live')
  await box.press('Enter')
  const line = page.locator('.chat-live-line')
  await expect(line).toBeVisible()
  await expect(line).toContainText('Working')
  await expect(line.locator('.chat-spinner-ring')).toBeVisible()
})

test('opens reasoning and tool disclosures', async ({ page, request }) => {
  const stamp = '2026-01-01T00:00:00.000Z'
  await resetFixture(request, {
    items: [
      {
        ordinal: 1, turnId: 'trn_default', kind: 'reasoning.completed',
        payload: { reasoningId: 'r1', text: 'Considered **options**' },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 2, turnId: 'trn_default', kind: 'tool.completed',
        payload: { toolCallId: 't1', name: 'Read', path: 'README.md', output: 'ok' },
        createdAt: stamp, updatedAt: stamp,
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const fold = page.locator('.chat-turn-fold.chat-disclosure')
  await expect(page.locator('.chat-turn-fold > .chat-disclosure-summary')).toContainText('Worked for 3s')
  await expect(fold).not.toHaveClass(/is-open/)
  await expect(page.locator('.chat-work')).toHaveCount(0)
  await page.locator('.chat-turn-fold > .chat-disclosure-summary').click()
  await expect(fold).toHaveClass(/is-open/)

  const work = page.locator('.chat-work.chat-disclosure')
  await expect(page.locator('.chat-work > .chat-disclosure-summary')).toContainText('Read 1 file · 1 thought')
  await expect(work).not.toHaveClass(/is-open/)
  await page.locator('.chat-work > .chat-disclosure-summary').click()
  await expect(work).toHaveClass(/is-open/)

  const reasoning = page.locator('.chat-work .chat-reasoning .chat-disclosure')
  await expect(reasoning).not.toHaveClass(/is-open/)
  await page.locator('.chat-work .chat-reasoning .chat-disclosure-summary').click()
  await expect(reasoning).toHaveClass(/is-open/)
  await expect(page.locator('.chat-reasoning-body')).toContainText('Considered')
  await expect(page.locator('.chat-reasoning-body strong')).toHaveText('options')

  const tools = page.locator('.chat-work .chat-tool.chat-disclosure')
  await page.locator('.chat-work .chat-tool .chat-disclosure-summary').click()
  await expect(tools).toHaveClass(/is-open/)
  await expect(page.locator('.chat-work .chat-tool')).toContainText('README.md')
})

test('collapses consecutive thoughts into one work run', async ({ page, request }) => {
  const stamp = '2026-01-01T00:00:00.000Z'
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_default', state: 'completed', prompt: 'Long thinking',
      startedAt: stamp, endedAt: stamp,
    }],
    items: [1, 2, 3].map((ordinal) => ({
      ordinal, turnId: 'trn_default', kind: 'reasoning.completed',
      payload: { reasoningId: `r${String(ordinal)}`, text: `Thought ${String(ordinal)}`, durationMs: 2500 },
      createdAt: stamp, updatedAt: stamp,
    })),
    requests: [],
  })
  await gotoChat(page)
  await expect(page.locator('.chat-turn-fold > .chat-disclosure-summary')).toContainText('Worked for 1s')
  await expect(page.locator('.chat-work')).toHaveCount(0)
  await page.locator('.chat-turn-fold > .chat-disclosure-summary').click()
  const work = page.locator('.chat-work')
  await expect(work).toHaveCount(1)
  await expect(page.locator('.chat-work > .chat-disclosure-summary')).toContainText('3 thoughts')
  await expect(page.locator('.chat-reasoning')).toHaveCount(0)
  await page.locator('.chat-work > .chat-disclosure-summary').click()
  await expect(work.locator('.chat-reasoning')).toHaveCount(3)
  await expect(work.locator('.chat-reasoning-title').first()).toHaveText('Thought for 2s')
  const third = work.locator('.chat-reasoning').nth(2)
  await third.locator('.chat-disclosure-summary').click()
  await expect(third).toContainText('Thought 3')
})

test('opens the command picker from a typed slash and dispatches with Enter', async ({ page, request }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('/rev')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('Review the current diff')).toBeVisible()
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.turns.some((entry: { prompt: string }) => entry.prompt === '/review')
  }).toBe(true)
})

test('opens Codex skills from a typed dollar and completes with Enter', async ({ page }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('$fixt')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('A fixture skill')).toBeVisible()
  await expect(menu.getByText('Review the current diff')).toHaveCount(0)
  await box.press('Enter')
  await expect(box).toHaveValue('$fixture-skill ')
})

test('opens the file mention picker from a typed @ and completes with Enter', async ({ page }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('@REA')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('README.md').first()).toBeVisible()
  await box.press('Enter')
  await expect(box).toHaveValue('@README.md ')
})

test('puts recently opened files first in the @ picker', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('icode.quick-open-history.v1', JSON.stringify([
      ['hst_e2e\u0000wt_e2e', ['src/claude.ts']],
    ]))
  })
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('@')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.locator('.chat-picker-name').first()).toHaveText('claude.ts')
  await box.press('Enter')
  await expect(box).toHaveValue('@src/claude.ts ')
})

test('finds nested files from a typed mention', async ({ page }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('@claude')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('claude.ts').first()).toBeVisible()
  await box.press('Enter')
  await expect(box).toHaveValue('@src/claude.ts ')
})

test('quotes a mention path that contains spaces', async ({ page }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('@notes')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('release notes.md').first()).toBeVisible()
  await box.press('Enter')
  await expect(box).toHaveValue('@"src/release notes.md" ')
})

test('stages a non-image attachment and inserts a worktree reference', async ({ page }) => {
  await gotoChat(page)
  const input = page.locator('input[type="file"]')
  await input.setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('note'),
  })
  await expect(await composer(page)).toHaveValue('@.icode/drops/notes.txt ')
})

test('moves the command picker highlight with arrow keys', async ({ page }) => {
  await gotoChat(page)
  const box = await composer(page)
  await box.fill('/')
  const menu = page.locator('.chat-mention-inline')
  await expect(menu).toBeVisible()
  await expect(menu.getByText('Review the current diff')).toBeVisible()
  await box.press('ArrowDown')
  await expect(menu.locator('[aria-selected="true"]')).toContainText('fixture-skill')
  await box.press('ArrowUp')
  await expect(menu.locator('[aria-selected="true"]')).toContainText('review')
  await box.press('Tab')
  await expect(box).toHaveValue('/review ')
})

test('answers and resolves a permission request from the dock', async ({ page, request }) => {
  await resetFixture(request, {
    requests: [{
      requestId: 'perm_e2e', turnId: 'trn_default', kind: 'permission', state: 'pending',
      payload: { title: 'Run the E2E command?', command: 'npm test' },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  await gotoChat(page)
  await expect(page.getByText('Run the E2E command?')).toBeVisible()
  await page.getByRole('button', { name: 'Allow once' }).click()
  await expect(page.getByRole('button', { name: 'Allow once' })).toHaveCount(0)
  await expect(page.locator('.chat-receipt')).toContainText('Run the E2E command?')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests[0]).toMatchObject({ state: 'answered', response: { decision: 'allow' } })
})

test('answers a question with options and free text', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [], items: [],
    requests: [{
      requestId: 'q_e2e', kind: 'question', state: 'pending',
      payload: {
        question: 'Which approach should we take?',
        multiple: false,
        options: [
          { label: 'Refactor', description: 'Change the existing code' },
          { label: 'Rewrite', description: 'Start over' },
        ],
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    }],
  })
  await gotoChat(page)
  await expect(page.getByText('Which approach should we take?')).toBeVisible()
  await page.getByLabel('Rewrite').check()
  await page.getByPlaceholder('Other answer…').fill('with tests')
  await page.getByRole('button', { name: 'Submit' }).click()
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests[0].response).toEqual({ answers: ['Rewrite', 'with tests'] })
  await expect(page.locator('.chat-receipt')).toContainText('Rewrite, with tests')
})

test('shows every pending request and denies a permission', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [], items: [],
    requests: [
      {
        requestId: 'perm_many_1', kind: 'permission', state: 'pending',
        payload: { title: 'First permission?', command: 'echo one' },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        requestId: 'perm_many_2', kind: 'permission', state: 'pending',
        payload: { title: 'Second permission?', command: 'echo two' },
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    ],
  })
  await gotoChat(page)
  await expect(page.getByText('First permission?')).toBeVisible()
  await expect(page.getByText('1 more request(s)')).toBeVisible()
  await page.getByRole('button', { name: 'Deny' }).click()
  await expect(page.locator('.chat-card')).toHaveCount(1)
  await expect(page.locator('.chat-card')).toContainText('Second permission?')
  await expect(page.locator('.chat-receipt')).toContainText('First permission?')
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.requests.find((entry: { requestId: string }) => entry.requestId === 'perm_many_1')?.response)
    .toEqual({ decision: 'deny' })
})

test('reloads the transcript after an error', async ({ page, request }) => {
  await resetFixture(request, { failHistory: 1 })
  await page.goto('/e2e/chat-fixture.html?hostId=hst_e2e&sessionId=ses_e2e&theme=light')
  await expect(page.getByText('The transcript could not be loaded.')).toBeVisible()
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('All tests pass.')).toBeVisible()
})

test('shows the stopped state with resume actions', async ({ page, request }) => {
  await resetFixture(request, {
    session: { ...baseSession, state: 'exited', resumeAvailable: true },
    turns: [], items: [], requests: [],
  })
  await gotoChat(page)
  await expect(page.getByText('This chat is not running.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Restart' })).toBeVisible()
})

test('queues, edits, steers and deletes work while a turn is live', async ({ page, request }) => {
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_live', state: 'streaming', prompt: 'Working',
      startedAt: '2026-01-01T00:00:00.000Z',
    }],
    items: [],
  })
  await gotoChat(page)

  await send(page, 'queued message')
  await expect(page.locator('.chat-queue-text')).toContainText('queued message')
  await page.getByRole('button', { name: 'Edit' }).click()
  const queued = page.getByRole('textbox', { name: 'Queued message' })
  await queued.fill('edited message')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.chat-queue-text')).toContainText('edited message')

  const box = await composer(page)
  await box.fill('steer me')
  await box.press('Control+Enter')
  await expect(page.getByText('Steered: steer me')).toBeVisible()

  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.chat-queue-item')).toHaveCount(0)

  await box.press('Escape')
  await expect(page.getByText('Turn stopped')).toBeVisible()
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.turns.find((entry: { turnId: string }) => entry.turnId === 'trn_live')?.state)
    .toBe('cancelled')
})

test('uploads, pastes and sends images through the real file input', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoChat(page)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )

  const input = page.locator('input[type="file"]')
  await input.setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png })
  await expect(page.locator('.chat-attachment-image img[alt="shot.png"]')).toBeVisible()

  await page.evaluate(async ({ data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    const target = document.querySelector('.chat-composer')
    target?.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target?.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, { data: png.toString('base64') })
  await expect(page.locator('.chat-attachment-image img[alt="dropped.png"]')).toBeVisible()

  await page.evaluate(async ({ data }) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
    const target = document.querySelector('textarea')
    target?.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }))
  }, { data: png.toString('base64') })
  const thumbnails = page.locator('.chat-attachment-image img')
  await expect(thumbnails).toHaveCount(3)
  await expect(thumbnails.nth(0)).toHaveAttribute('alt', 'shot.png')
  await expect(thumbnails.nth(1)).toHaveAttribute('alt', 'dropped.png')
  await expect(thumbnails.nth(2)).toHaveAttribute('alt', 'pasted.png')

  const box = await composer(page)
  await box.fill('look at this')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Echo: look at this')).toBeVisible()
  await expect(page.locator('.chat-attachment')).toHaveCount(0)
  await expect(page.locator('.chat-user .chat-row-attachment-image img')).toHaveCount(3)
  await expect(page.locator('.chat-user img[alt="shot.png"]')).toBeVisible()
  expect(await page.locator('.chat-user img[alt="shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
  const state = await (await request.get('/v1/e2e/state')).json()
  expect(state.attachments).toHaveLength(0)

  // History reload keeps the same image refs and preview bytes after the prompt lands.
  await gotoChat(page)
  await expect(page.locator('.chat-user img[alt="shot.png"]')).toBeVisible()
  expect(await page.locator('.chat-user img[alt="shot.png"]').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0)
})

test('restores an image when its queued prompt is deleted', async ({ page, request }) => {
  await resetFixture(request, { holdTurns: true, turns: [], items: [], requests: [] })
  await gotoChat(page)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const input = page.locator('input[type="file"]')

  await input.setInputFiles({ name: 'anchor.png', mimeType: 'image/png', buffer: png })
  await (await composer(page)).fill('anchor turn')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Echo: anchor turn')).toBeVisible()

  await input.setInputFiles({ name: 'queued.png', mimeType: 'image/png', buffer: png })
  await (await composer(page)).fill('queued with image')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.chat-queue-text')).toContainText('queued with image')
  await expect(page.locator('.chat-attachment')).toHaveCount(0)

  await page.getByRole('button', { name: 'Delete' }).click()
  await expect(page.locator('.chat-queue-item')).toHaveCount(0)
  await expect(page.locator('.chat-attachment-image img[alt="queued.png"]')).toBeVisible()
})

test('inserts mentions and commands from the real pickers', async ({ page, request }) => {
  await resetFixture(request, { turns: [], items: [], requests: [] })
  await gotoChat(page)

  const box = await composer(page)
  await box.fill('@')
  await expect(page.locator('.chat-mention-list').getByText('README.md').first()).toBeVisible()
  await page.getByRole('option', { name: /README\.md/ }).click()
  await expect(box).toHaveValue('@README.md ')

  await box.press('/')
  await expect(page.getByText('Review the current diff')).toBeVisible()
  await page.getByRole('option', { name: /review/ }).click()
  await expect(page).toHaveURL(/chat-fixture/)
  await expect(box).toHaveValue('@README.md /review ')
})

test('tails a transcript that loaded while its pane was hidden', async ({ page, request }) => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_hidden',
    kind: 'message.completed',
    payload: { messageId: `h${index}`, text: `Hidden message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_hidden', state: 'completed', prompt: 'Hidden',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await page.goto(
    `/e2e/chat-fixture.html?hostId=${HOST_ID}&sessionId=${SESSION_ID}&theme=light&visible=0&controls=1`,
  )
  await expect(page.locator('.chat-row')).toHaveCount(81)
  await page.getByRole('button', { name: 'Show pane' }).click()

  const scroll = page.locator('.chat-scroll')
  await expect.poll(() => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))).toBe(true)
})

test('keeps a pinned transcript at the bottom when the pane shrinks', async ({ page, request }) => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_shrink',
    kind: 'message.completed',
    payload: { messageId: `s${index}`, text: `Shrink message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_shrink', state: 'completed', prompt: 'Shrink',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  const scroll = page.locator('.chat-scroll')
  const atBottom = (): Promise<boolean> => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))
  await expect.poll(atBottom).toBe(true)

  await page.setViewportSize({ width: 1440, height: 520 })
  await expect.poll(atBottom).toBe(true)
})

test('keeps a pinned transcript at the bottom when the terminal banner appears', async ({ page, request }) => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_banner',
    kind: 'message.completed',
    payload: { messageId: `b${index}`, text: `Banner message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_banner', state: 'completed', prompt: 'Banner',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  const scroll = page.locator('.chat-scroll')
  const atBottom = (): Promise<boolean> => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))
  await expect.poll(atBottom).toBe(true)

  const response = await request.patch(`/v1/hosts/${HOST_ID}/sessions/${SESSION_ID}`, {
    data: {
      state: 'failed',
      error: { code: 'host_restarted', message: 'host restarted before the session terminated' },
      resumeAvailable: true,
    },
  })
  expect(response.ok()).toBe(true)
  await expect(page.locator('.chat-banner'))
    .toContainText('host restarted before the session terminated', { timeout: 15_000 })
  await expect.poll(atBottom).toBe(true)
})

test('keeps a long transcript anchored while reading history, auto-loads earlier rows, and jumps to latest', async ({ page, request }) => {
  const items = Array.from({ length: 150 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_long',
    kind: 'message.completed',
    payload: { messageId: `m${index}`, text: `Message ${index}\n${'detail '.repeat(index % 9)}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_long', state: 'completed', prompt: 'Long conversation',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  await expect(page.locator('.chat-row')).toHaveCount(120)

  const scroll = page.locator('.chat-scroll')
  await expect.poll(() => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))).toBe(true)

  await scroll.evaluate((element) => { element.scrollTop = 400 })
  // The sentinel above the window pulls the older rows in without a button.
  await expect(page.locator('.chat-row')).toHaveCount(151)
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible()
  const before = await scroll.evaluate((element) => element.scrollTop)
  expect(before).toBeGreaterThan(400)

  await emit(request, 'message.completed', {
    messageId: 'm_new', text: 'A brand new message',
  }, { turnId: 'trn_long', ordinal: true })
  await expect(page.getByText('A brand new message')).toBeVisible()
  const after = await scroll.evaluate((element) => element.scrollTop)
  expect(Math.abs(after - before)).toBeLessThan(40)
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show earlier messages' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Jump to latest' }).click()
  await expect.poll(() => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))).toBe(true)

  await scroll.evaluate((element) => { element.scrollTop = 0 })
  await expect(page.locator('.chat-row').first()).toContainText('Long conversation')
  await expect(page.locator('.chat-row')).toHaveCount(152)
})

test('jumps to latest and follows after sending while reading history', async ({ page, request }) => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_scroll_send',
    kind: 'message.completed',
    payload: { messageId: `send${index}`, text: `Scroll message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_scroll_send', state: 'completed', prompt: 'Start',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  const scroll = page.locator('.chat-scroll')
  const atBottom = (): Promise<boolean> => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))
  const jump = page.locator('.chat-jump')
  await expect.poll(atBottom).toBe(true)
  await expect(jump).toHaveAttribute('data-shown', 'false')

  await scroll.evaluate((element) => { element.scrollTop = 200 })
  await expect(jump).toHaveAttribute('data-shown', 'true')

  await send(page, 'follow the new turn')
  await expect.poll(atBottom).toBe(true)
  await expect(jump).toHaveAttribute('data-shown', 'false')
  await expect(page.getByText('Echo: follow the new turn')).toBeVisible()
  await expect.poll(atBottom).toBe(true)
  await expect(jump).toHaveAttribute('data-shown', 'false')
})

test('keeps a pinned transcript at the bottom while the composer grows', async ({ page, request }) => {
  const items = Array.from({ length: 80 }, (_, index) => ({
    ordinal: index + 2,
    turnId: 'trn_composer_grow',
    kind: 'message.completed',
    payload: { messageId: `grow${index}`, text: `Grow message ${index}` },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }))
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_composer_grow', state: 'completed', prompt: 'Start',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z',
    }],
    items,
  })
  await gotoChat(page)
  const scroll = page.locator('.chat-scroll')
  const atBottom = (): Promise<boolean> => scroll.evaluate((element) => (
    element.scrollTop + element.clientHeight >= element.scrollHeight - 24
  ))
  await expect.poll(atBottom).toBe(true)

  const box = await composer(page)
  await box.fill(Array.from({ length: 8 }, (_, index) => `line ${index}`).join('\n'))
  await expect.poll(atBottom).toBe(true)
  await box.fill('')
  await expect.poll(atBottom).toBe(true)
})


test('shows background tasks and subagents, stops them, and walks the subagent transcript', async ({ page, request }) => {
  const stamp = '2026-01-01T00:00:00.000Z'
  await resetFixture(request, {
    turns: [{
      turnId: 'trn_work', state: 'completed', prompt: 'Delegate work',
      startedAt: stamp, endedAt: '2026-01-01T00:00:03.000Z',
    }],
    items: [
      {
        ordinal: 1, turnId: 'trn_work', kind: 'message.completed',
        payload: { messageId: 'm_work', text: 'Delegating work' },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 2, turnId: 'trn_work', kind: 'subagent.updated',
        payload: {
          id: 'agent_1', groupId: 'trn_work', label: 'Audit', state: 'working',
          prompt: 'Inspect auth', startedAt: Date.now() - 3_000, taskId: 'task_agent',
        },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 3, turnId: 'trn_work', kind: 'subagent.updated',
        payload: {
          id: 'agent_2', groupId: 'trn_work', label: 'Audit', state: 'completed',
          startedAt: Date.now() - 5_000, settledAt: Date.now() - 4_000,
        },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 4, turnId: 'trn_work', kind: 'background_task.updated',
        payload: {
          id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
          state: 'working', startedAt: Date.now() - 5_000, backgrounded: true,
          summary: 'Listening on 3000',
        },
        createdAt: stamp, updatedAt: stamp,
      },
      {
        ordinal: 5, turnId: 'trn_work', kind: 'background_task.updated',
        payload: {
          id: 'task_agent', taskId: 'task_agent', kind: 'agent', label: 'Audit',
          state: 'working', startedAt: Date.now() - 3_000, backgrounded: true,
          agentId: 'agent_1',
        },
        createdAt: stamp, updatedAt: stamp,
      },
    ],
    requests: [],
    subagentTranscripts: {
      agent_1: [{
        ordinal: 10, turnId: 'trn_work', kind: 'message.completed', agentId: 'agent_1',
        payload: { messageId: 'cm1', text: 'Found the auth bug' },
        createdAt: stamp, updatedAt: stamp,
      }],
    },
  })
  await gotoChat(page)

  const dock = page.locator('.chat-task-dock')
  await expect(dock).toContainText('Background tasks')
  await expect(dock).toContainText('1 running')
  await expect(dock).not.toContainText('pnpm dev')
  await expect(dock).not.toContainText('Listening on 3000')
  await dock.locator('.chat-task-dock-toggle').click()
  await expect(dock).toContainText('pnpm dev')
  await expect(dock).toContainText('Listening on 3000')
  await expect(dock).not.toContainText('Audit')

  const group = page.locator('.chat-subagent-group').first()
  await expect(group.locator('.chat-subagent-group-summary')).toContainText('Kicked off 2 subagents')
  await expect(group.locator('.chat-subagent-group-summary')).toContainText('1 working')
  await group.locator('.chat-subagent-group-summary').click()
  await page.locator('.chat-subagent-row[data-chat-subagent-id="agent_1"] .chat-subagent-open').click()

  const view = page.locator('.chat-subagent-view')
  await expect(view).toContainText('Inspect auth')
  await expect(view).toContainText('Found the auth bug')
  await expect(page.locator('.chat-main-pane')).toBeHidden()
  const bar = page.locator('.chat-subagent-bar')
  await expect(bar).toContainText('Main agent')
  await expect(bar).toContainText('Audit')
  await expect(page.locator('.chat-subagent-switcher')).toHaveValue('agent_1')

  await page.locator('.chat-subagent-stop').click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.stoppedTaskIds
  }).toEqual(['task_agent'])
  await emit(request, 'background_task.updated', {
    id: 'task_agent', taskId: 'task_agent', kind: 'agent', label: 'Audit',
    state: 'done', startedAt: Date.now() - 3_000, settledAt: Date.now(), agentId: 'agent_1',
  }, { turnId: 'trn_work', ordinal: true })
  await emit(request, 'subagent.updated', {
    id: 'agent_1', groupId: 'trn_work', label: 'Audit', state: 'completed',
    prompt: 'Inspect auth', startedAt: Date.now() - 3_000, settledAt: Date.now(), taskId: 'task_agent',
  }, { turnId: 'trn_work', ordinal: true })
  await expect(bar).toContainText('Completed')
  await expect(page.locator('.chat-subagent-stop')).toHaveCount(0)

  await page.locator('.chat-task-dock-stop-all').click()
  await expect.poll(async () => {
    const state = await (await request.get('/v1/e2e/state')).json()
    return state.stoppedTaskIds
  }).toEqual(['task_agent', ''])
  await emit(request, 'background_task.updated', {
    id: 'task_shell', taskId: 'task_shell', kind: 'command', label: 'pnpm dev',
    state: 'done', startedAt: Date.now() - 5_000, settledAt: Date.now(), summary: 'Ready',
  }, { turnId: 'trn_work', ordinal: true })
  await expect(dock).toContainText('1 done')
  await expect(page.locator('.chat-task-dock-list')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(page.locator('.chat-subagent-view')).toHaveCount(0)
  await expect(page.locator('.chat-main-pane')).toBeVisible()
  await expect(page.locator('.chat-main-pane')).toContainText('Delegating work')
  const settled = page.locator('.chat-task-row[data-chat-task-id="task_shell"]')
  await expect(settled).toContainText('pnpm dev')
  await expect(settled).toContainText('Done')
  await expect(await composer(page)).toBeVisible()
})


test('shows message actions, copies prose and code, and quotes selections', async ({ page, request }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const readClipboard = async (): Promise<string> => (
    await page.evaluate(() => navigator.clipboard.readText())
  ).replace(/\r\n/g, '\n')
  const stamp = '2026-01-01T00:00:00.000Z'
  const firstText = 'Older answer text.'
  const latestText = 'Check [the docs](https://example.com/docs).\n\n```ts\nconst x = 1\nconst y = 2\n```\n\nMore details follow.'
  await resetFixture(request, {
    turns: [
      {
        turnId: 'trn_actions_1', state: 'completed', prompt: 'First question',
        startedAt: stamp, endedAt: '2026-01-01T00:00:01.000Z',
      },
      {
        turnId: 'trn_actions_2', state: 'completed', prompt: 'Second question',
        startedAt: '2026-01-01T00:00:02.000Z', endedAt: '2026-01-01T00:00:03.000Z',
      },
    ],
    items: [
      {
        ordinal: 1, turnId: 'trn_actions_1', kind: 'message.completed',
        payload: { messageId: 'm_actions_1', text: firstText },
        createdAt: '2026-01-01T00:00:01.000Z', updatedAt: '2026-01-01T00:00:01.000Z',
      },
      {
        ordinal: 2, turnId: 'trn_actions_2', kind: 'message.completed',
        payload: { messageId: 'm_actions_2', text: latestText },
        createdAt: '2026-01-01T00:00:03.000Z', updatedAt: '2026-01-01T00:00:03.000Z',
      },
    ],
    requests: [],
  })
  await gotoChat(page)
  const assistants = page.locator('.chat-assistant')
  await expect(assistants).toHaveCount(2)
  const older = assistants.nth(0)
  const latest = assistants.nth(1)

  // Older response controls reveal on hover; the newest answer keeps them visible.
  await expect(older.locator('.chat-message-actions')).toHaveClass(/is-hover-only/)
  expect(await older.locator('.chat-message-actions').evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
  await older.hover()
  await expect.poll(() => older.locator('.chat-message-actions').evaluate((el) => getComputedStyle(el).opacity))
    .toBe('1')
  await expect(latest.locator('.chat-message-actions')).not.toHaveClass(/is-hover-only/)
  await expect(latest.locator('.chat-message-time')).toBeVisible()

  await latest.getByRole('button', { name: 'Copy message' }).click()
  await expect(latest.getByRole('button', { name: 'Copied' })).toBeVisible()
  await expect.poll(readClipboard).toBe(latestText)

  // User prompt metadata is hover-only and copies the prompt.
  const userRow = page.locator('.chat-user').nth(1)
  await expect(userRow.locator('.chat-user-meta')).toHaveClass(/is-hover-only/)
  expect(await userRow.locator('.chat-user-meta').evaluate((el) => getComputedStyle(el).opacity))
    .toBe('0')
  await userRow.hover()
  await expect.poll(() => userRow.locator('.chat-user-meta').evaluate((el) => getComputedStyle(el).opacity))
    .toBe('1')
  await userRow.getByRole('button', { name: 'Copy message' }).click()
  await expect.poll(readClipboard).toBe('Second question')

  // Code blocks have their own copy and wrap controls.
  const code = latest.locator('.chat-code-block')
  await expect(code.locator('.chat-code-language')).toHaveText('TypeScript')
  await code.getByRole('button', { name: 'Wrap lines' }).click()
  await expect(code).toHaveClass(/is-wrapped/)
  await expect(code.getByRole('button', { name: 'Disable line wrap' })).toHaveAttribute('aria-pressed', 'true')
  await code.getByRole('button', { name: 'Copy code' }).click()
  await expect.poll(readClipboard).toBe('const x = 1\nconst y = 2\n')

  // Right-click menu: link, code, and message targets.
  await latest.locator('.chat-markdown a').click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: /Copy link/ }).click()
  await expect.poll(readClipboard).toBe('https://example.com/docs')

  await code.locator('pre').click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: /Copy code/ }).click()
  await expect.poll(readClipboard).toBe('const x = 1\nconst y = 2\n')

  await latest.locator('.chat-markdown p').last().click({ button: 'right' })
  await page.getByRole('menu').getByRole('menuitem', { name: /Copy message/ }).click()
  await expect.poll(readClipboard).toBe(latestText)

  // Selecting assistant prose offers Add to chat and quotes it into the draft.
  await page.evaluate(() => {
    const paragraph = document.querySelectorAll('.chat-assistant')[1]?.querySelector('.chat-markdown p') ?? null
    if (paragraph === null) throw new Error('missing paragraph')
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    paragraph.dispatchEvent(new MouseEvent('mouseup', {
      bubbles: true, button: 0, clientX: 420, clientY: 300, detail: 1,
    }))
  })
  const quoteButton = page.locator('.chat-selection-quote')
  await expect(quoteButton).toBeVisible()
  await expect(quoteButton).toContainText('Add to chat')
  await quoteButton.click()
  const box = await composer(page)
  await expect(box).toHaveValue('> Check the docs.\n\n')

  // The context menu offers the same quote action for a selection.
  await box.fill('')
  await page.evaluate(() => {
    const paragraph = document.querySelectorAll('.chat-assistant')[1]?.querySelector('.chat-markdown p:last-of-type') ?? null
    if (paragraph === null) throw new Error('missing paragraph')
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    paragraph.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 420, clientY: 360,
    }))
  })
  const quoteMenu = page.getByRole('menu')
  await expect(quoteMenu).toBeVisible()
  const copySelection = quoteMenu.getByRole('menuitem').filter({ hasText: /Ctrl\+C|⌘C/ })
  await expect(copySelection).toBeVisible()
  await copySelection.click()
  await expect.poll(readClipboard).toBe('More details follow.')
  await page.evaluate(() => {
    const paragraph = document.querySelectorAll('.chat-assistant')[1]?.querySelector('.chat-markdown p:last-of-type') ?? null
    if (paragraph === null) throw new Error('missing paragraph')
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    paragraph.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: 420, clientY: 360,
    }))
  })
  await page.getByRole('menu').getByRole('menuitem', { name: 'Add to chat' }).click()
  await expect(box).toHaveValue('> More details follow.\n\n')
})
