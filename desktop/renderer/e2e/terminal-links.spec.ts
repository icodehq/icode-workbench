import { expect, test, type Page } from '@playwright/test'
import type { TerminalLinksApi, TerminalLinksCapture } from './terminal-links-api'

type Snapshot = TerminalLinksCapture & { mouseTrackingMode: string }

async function snapshot(page: Page): Promise<Snapshot | null> {
  return await page.evaluate(() => {
    const api = (window as unknown as { __terminalLinks?: TerminalLinksApi }).__terminalLinks
    if (api === undefined) return null
    const capture = api.capture
    return {
      ready: capture.ready,
      opened: [...capture.opened],
      fileOpened: capture.fileOpened.map((item) => ({ ...item })),
      requests: capture.requests.map((item) => ({ ...item, actions: [...item.actions] })),
      copied: [...capture.copied],
      tooltip: capture.tooltip,
      data: [...capture.data],
      mouseTrackingMode: api.term.modes.mouseTrackingMode,
    }
  })
}

async function clearTerminalData(page: Page): Promise<void> {
  await page.evaluate(() => {
    const api = (window as unknown as { __terminalLinks?: TerminalLinksApi }).__terminalLinks
    if (api !== undefined) api.capture.data.length = 0
  })
}

async function gotoHarness(page: Page, mode: 'normal' | 'tui'): Promise<void> {
  await page.goto(`/e2e/terminal-links-fixture.html?mode=${mode}`)
  await expect(page.locator('[data-terminal-links-harness]')).toBeVisible()
  await expect(page.locator('[data-terminal-host] .xterm')).toBeVisible()
  await expect.poll(async () => (await snapshot(page))?.ready ?? false).toBe(true)
  if (mode === 'tui') {
    await expect.poll(async () => (await snapshot(page))?.mouseTrackingMode ?? 'none')
      .not.toBe('none')
  }
}

async function linkPoint(page: Page, needle: string): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((text) => {
    const api = (window as unknown as { __terminalLinks?: TerminalLinksApi }).__terminalLinks
    if (api === undefined) return null
    const term = api.term
    const buffer = term.buffer.active
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen')
    if (screen === null || screen === undefined) return null
    const rect = screen.getBoundingClientRect()
    for (let y = 0; y < buffer.length; y += 1) {
      const line = buffer.getLine(y)
      if (line === undefined) continue
      const lineText = line.translateToString(true)
      const index = lineText.indexOf(text)
      if (index < 0) continue
      const viewportRow = y - buffer.viewportY
      const cellWidth = rect.width / term.cols
      const cellHeight = rect.height / term.rows
      return {
        x: rect.left + (index + text.length / 2) * cellWidth,
        y: rect.top + (viewportRow + 0.5) * cellHeight,
      }
    }
    return null
  }, needle)
  if (point === null) throw new Error(`terminal link not found: ${needle}`)
  return point
}

function sgrClickReports(data: string[]): string[] {
  return data.filter((chunk) => /\u001b\[<0;\d+;\d+[Mm]/u.test(chunk))
}

test('opens OSC 8 and plain links in a mouse-aware TUI without leaking the click to the PTY', async ({ page }) => {
  await gotoHarness(page, 'tui')

  const popover = page.getByRole('dialog', { name: 'Link actions' })
  const tooltip = page.locator('[data-link-tooltip]')

  const osc = await linkPoint(page, 'OSC link')
  await page.mouse.move(osc.x, osc.y)
  await expect(tooltip).toContainText('https://example.com/osc-link')
  await clearTerminalData(page)
  await page.mouse.down()
  await page.mouse.up()
  await expect(popover).toBeVisible()
  await expect(popover).toContainText('https://example.com/osc-link')
  expect(sgrClickReports((await snapshot(page))?.data ?? [])).toEqual([])
  await popover.getByRole('button', { name: 'Open in browser', exact: true }).click()
  await expect.poll(async () => (await snapshot(page))?.opened ?? [])
    .toEqual(['https://example.com/osc-link'])
  await expect(popover).toHaveCount(0)

  // Re-entering the same link cell after the popover closes must re-arm hover.
  await page.mouse.move(osc.x, osc.y)
  await expect(tooltip).toContainText('https://example.com/osc-link')
  await clearTerminalData(page)
  await page.keyboard.down('Control')
  await page.mouse.down()
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => (await snapshot(page))?.opened ?? [])
    .toEqual(['https://example.com/osc-link', 'https://example.com/osc-link'])
  await expect(popover).toHaveCount(0)
  expect(sgrClickReports((await snapshot(page))?.data ?? [])).toEqual([])

  const plain = await linkPoint(page, 'https://example.com/plain-link')
  await page.mouse.move(plain.x, plain.y)
  await expect(tooltip).toContainText('https://example.com/plain-link')
  await clearTerminalData(page)
  await page.mouse.down()
  await page.mouse.up()
  await expect(popover).toBeVisible()
  await expect(popover).toContainText('https://example.com/plain-link')
  expect(sgrClickReports((await snapshot(page))?.data ?? [])).toEqual([])
})

test('opens OSC 8 file links and direct Ctrl-clicks in a normal terminal', async ({ page }) => {
  await gotoHarness(page, 'normal')

  const popover = page.getByRole('dialog', { name: 'Link actions' })
  const tooltip = page.locator('[data-link-tooltip]')

  const file = await linkPoint(page, 'README file')
  await page.mouse.move(file.x, file.y)
  await expect(tooltip).toContainText('file:///work/proj/README.md#L3')
  await page.mouse.down()
  await page.mouse.up()
  await expect(popover).toBeVisible()
  await expect(popover).toContainText('README.md:3')
  await popover.getByRole('button', { name: 'Open file', exact: true }).click()
  await expect.poll(async () => (await snapshot(page))?.fileOpened ?? [])
    .toEqual([{
      relativePath: 'README.md',
      absolutePath: '/work/proj/README.md',
      line: 3,
      column: null,
    }])

  const osc = await linkPoint(page, 'OSC link')
  await page.mouse.move(osc.x, osc.y)
  await expect(tooltip).toContainText('https://example.com/osc-link')
  await page.keyboard.down('Control')
  await page.mouse.down()
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect.poll(async () => (await snapshot(page))?.opened ?? [])
    .toEqual(['https://example.com/osc-link'])
  await expect(popover).toHaveCount(0)
})
