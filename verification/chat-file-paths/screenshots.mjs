#!/usr/bin/env node
/**
 * Real-Electron screenshots and DOM assertions for chat file path display.
 *
 * Uses the real desktop shell + embedded Go API/host/bridge + real Claude Code
 * CLI adapter speaking to the deterministic local provider. The workspace root
 * is a temp repo under /home/olive/.cache so outside-workspace paths render
 * with the ~/ fallback. Screenshots are 2560x1440 (light/dark) and narrow
 * 520x900 (light/dark); PNG dimensions are read back and asserted.
 *
 * Reproduce: node verification/chat-file-paths/screenshots.mjs
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FILE_PATHS_LONG_DIR } from '../chat-ui/fake-provider.mjs'
import { sleep } from '../chat-ui/harness.mjs'
import {
  createPathSession,
  openPathSession,
  readPathRow,
  sendLivePrompt,
  waitLiveToolRow,
} from './scenario.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOT_DIR = join(HERE, 'screenshots')
const RAW_DIR = join(HERE, 'raw')
rmSync(SHOT_DIR, { recursive: true, force: true })
mkdirSync(SHOT_DIR, { recursive: true })
mkdirSync(RAW_DIR, { recursive: true })

const WIDTH = 2560
const HEIGHT = 1440
const NARROW_WIDTH = 960
const NARROW_HEIGHT = 900
const LONG_DISPLAY = `${FILE_PATHS_LONG_DIR}/ChatFileRow.tsx`

const summary = {
  startedAt: new Date().toISOString(),
  checks: {},
  screenshots: [],
  rows: {},
}

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`)
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('Screenshot is not a PNG')
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

async function setViewport(cdp, width, height) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await sleep(400)
}

async function setTheme(page, label) {
  const settingsButton = page.getByRole('button', { name: 'Settings' }).last()
  await settingsButton.click()
  await page.getByRole('heading', { name: 'Settings' }).waitFor({ state: 'visible', timeout: 15_000 })
  await page.getByRole('button', { name: label, exact: true }).click()
  await sleep(450)
  await settingsButton.click()
  await sleep(650)
}

async function prepareNarrow(page) {
  const backdrop = page.locator('.inspector-backdrop')
  if (await backdrop.isVisible().catch(() => false)) {
    await backdrop.click({ position: { x: 100, y: 400 } })
    await sleep(350)
  }
  const collapse = page.getByRole('button', { name: 'Collapse projects' })
  if (await collapse.isVisible().catch(() => false)) {
    await collapse.click()
    await sleep(350)
  }
}

async function shot(page, name, width, height, description) {
  await sleep(450)
  const file = join(SHOT_DIR, name)
  const buffer = await page.screenshot({ path: file })
  const size = pngSize(buffer)
  if (size.width !== width || size.height !== height) {
    throw new Error(`${name} is ${size.width}x${size.height}, expected ${width}x${height}`)
  }
  summary.screenshots.push({ file: name, width, height, description })
  console.log(`[shot] ${name} ${size.width}x${size.height} — ${description}`)
}

function assertPathGeometry(label, row) {
  assert(row.row !== null && row.name !== null && row.stats !== null && row.chevron !== null, `${label}: missing geometry`)
  assert(row.name.width > 20, `${label}: file name not visible (width ${row.name.width})`)
  assert(row.name.x >= row.row.x - 1, `${label}: file name starts left of row`)
  assert(row.name.right <= row.stats.x + 1, `${label}: file name overlaps stats`)
  assert(row.stats.right <= row.chevron.x + 1, `${label}: stats overlap chevron`)
  assert(row.chevron.right <= row.row.right + 1, `${label}: chevron pushed out of row`)
  assert(row.row.right <= row.viewportWidth + 1, `${label}: row extends past viewport ${row.row.right} > ${row.viewportWidth}`)
}

function assertInsideRow(label, row, { fullPath, displayPath, name, dirEndsWith = '', requiresEllipsis = true }) {
  assert(row.rawPath === fullPath, `${label}: raw path ${row.rawPath} !== ${fullPath}`)
  assert(row.fullPath === fullPath, `${label}: full path ${row.fullPath} !== ${fullPath}`)
  assert(row.displayPath === displayPath, `${label}: display path ${row.displayPath} !== ${displayPath}`)
  assert(row.nameText === name, `${label}: file name ${row.nameText} !== ${name}`)
  assert(row.title !== null && row.title.includes(displayPath), `${label}: tooltip missing relative path`)
  assert(row.title.includes(fullPath), `${label}: tooltip missing absolute path`)
  assert(row.ariaLabel !== null && row.ariaLabel.includes(displayPath), `${label}: aria missing relative path`)
  assert(row.ariaLabel.includes(fullPath), `${label}: aria missing absolute path`)
  assert(row.outside === false, `${label}: unexpectedly marked outside workspace`)
  if (dirEndsWith === '') {
    assert((row.dirText ?? '') === '', `${label}: expected no directory, got ${row.dirText}`)
  } else {
    assert(row.dirColor !== null && row.nameColor !== null, `${label}: missing colors`)
    assert(row.dirColor !== row.nameColor, `${label}: directory and file name colors match`)
    assert(row.dirText !== null && row.dirText.includes(dirEndsWith), `${label}: directory ${row.dirText} missing ${dirEndsWith}`)
    if (requiresEllipsis) {
      assert(row.dirText.includes('…'), `${label}: directory was not middle-shortened: ${row.dirText}`)
    }
  }
  assertPathGeometry(label, row)
}

async function readRename(page, rawPath) {
  const row = page.locator(`.chat-turn-diff-file[data-turn-diff-path="${rawPath}"]`).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  return row.evaluate((element) => {
    const read = (selector) => {
      const node = element.querySelector(selector)
      if (node === null) return null
      const dir = node.querySelector('.chat-path-dir')
      const name = node.querySelector('.chat-path-name')
      return {
        rawPath: node.getAttribute('data-raw-path'),
        fullPath: node.getAttribute('data-full-path'),
        displayPath: node.getAttribute('data-display-path'),
        title: node.getAttribute('title'),
        dirText: dir?.textContent ?? null,
        nameText: name?.textContent ?? null,
        outside: node.getAttribute('data-outside-workspace') === 'true',
      }
    }
    return {
      old: read('.chat-file-old'),
      current: read('.file-path'),
      arrow: element.querySelector('.chat-file-arrow')?.textContent ?? null,
      ariaLabel: element.querySelector('.chat-turn-diff-row')?.getAttribute('aria-label') ?? null,
    }
  })
}

async function main() {
  const meta = await createPathSession({ recordVideo: false, hideUntilReady: true })
  const { harness, sessionId } = meta
  const { page } = harness
  try {
    await openPathSession(harness)
    const cdp = await page.context().newCDPSession(page)
    await setViewport(cdp, WIDTH, HEIGHT)
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
    assert(viewport.width === WIDTH && viewport.height === HEIGHT, `viewport ${viewport.width}x${viewport.height}`)
    console.log(`[screenshots] viewport ${viewport.width}x${viewport.height}`)

    // ---------------------------------------------------------------------
    // 1. Light 2560x1440: long relative path, rename, outside path.
    // ---------------------------------------------------------------------
    const longRow = await readPathRow(page, meta.longRaw)
    assertInsideRow('long/light', longRow, {
      fullPath: meta.longRaw,
      displayPath: LONG_DISPLAY,
      name: 'ChatFileRow.tsx',
      dirEndsWith: '/',
    })
    summary.rows.longLight = longRow

    const appRow = await readPathRow(page, `${meta.repoDir}/app.ts`)
    assertInsideRow('app/light', appRow, {
      fullPath: `${meta.repoDir}/app.ts`,
      displayPath: 'app.ts',
      name: 'app.ts',
      requiresEllipsis: false,
    })
    assert((appRow.dirText ?? '') === '', 'app.ts should not have a directory')

    const rename = await readRename(page, meta.newRaw)
    assert(rename.old?.rawPath === meta.oldRaw, 'rename old raw path')
    assert(rename.old?.displayPath === 'src/legacy/old-name.ts', `rename old display ${rename.old?.displayPath}`)
    assert(rename.old?.dirText === 'src/legacy/', 'rename old dir')
    assert(rename.old?.nameText === 'old-name.ts', 'rename old name')
    assert(rename.old?.title === `src/legacy/old-name.ts\n${meta.oldRaw}`, 'rename old title')
    assert(rename.current?.rawPath === meta.newRaw, 'rename new raw path')
    assert(rename.current?.displayPath === 'src/current/new-name.ts', 'rename new display')
    assert(rename.current?.dirText === 'src/current/', 'rename new dir')
    assert(rename.current?.nameText === 'new-name.ts', 'rename new name')
    assert(rename.current?.title === `src/current/new-name.ts\n${meta.newRaw}`, 'rename new title')
    assert(rename.arrow === '→', 'rename arrow')
    assert(rename.ariaLabel?.includes('src/legacy/old-name.ts') && rename.ariaLabel.includes(meta.oldRaw), 'rename aria old')
    assert(rename.ariaLabel.includes('src/current/new-name.ts') && rename.ariaLabel.includes(meta.newRaw), 'rename aria new')
    summary.rows.renameLight = rename

    const outsideRow = await readPathRow(page, meta.outsideRaw)
    assert(outsideRow.rawPath === meta.outsideRaw, 'outside raw path')
    assert(outsideRow.fullPath === meta.outsideRaw, 'outside full path')
    assert(outsideRow.displayPath?.startsWith('~/'), `outside display ${outsideRow.displayPath}`)
    assert(outsideRow.displayPath.endsWith('/outside/notes/plan.md'), `outside display tail ${outsideRow.displayPath}`)
    assert(outsideRow.nameText === 'plan.md', 'outside name')
    assert(outsideRow.outside === true, 'outside marker attribute')
    assert(outsideRow.outsideBadge === 'outside', `outside badge ${outsideRow.outsideBadge}`)
    assert(outsideRow.title === `${outsideRow.displayPath}\n${meta.outsideRaw}`, 'outside title')
    assert(outsideRow.ariaLabel?.includes(meta.outsideRaw), 'outside aria absolute')
    assert(outsideRow.dirColor !== outsideRow.nameColor, 'outside dir/name colors')
    assertPathGeometry('outside/light', outsideRow)
    summary.rows.outsideLight = outsideRow

    // Expand/collapse still toggles the diff from the row.
    const longToggle = page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"] .chat-turn-diff-row`)
    assert(await longToggle.getAttribute('aria-expanded') === 'false', 'long row starts collapsed')
    await longToggle.click()
    await page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"] .chat-diff-line.add`).first()
      .waitFor({ state: 'visible', timeout: 8000 })
    assert(await longToggle.getAttribute('aria-expanded') === 'true', 'long row expanded')
    summary.checks.expandCollapse = true
    await shot(page, '01-paths-expanded-light-2560x1440.png', WIDTH, HEIGHT,
      '2560x1440 light Worktree Chat: long absolute worktree edit shortened to relative path with middle-shortened muted directory; rename old→new; outside ~/ path badge; expanded diff.')
    await longToggle.click()
    await sleep(250)

    // ---------------------------------------------------------------------
    // 2. Dark 2560x1440.
    // ---------------------------------------------------------------------
    await setTheme(page, 'Dark')
    await shot(page, '02-paths-dark-2560x1440.png', WIDTH, HEIGHT,
      '2560x1440 dark Worktree Chat: same path rows with muted directory / primary file name and outside badge.')
    const longDark = await readPathRow(page, meta.longRaw)
    assertInsideRow('long/dark', longDark, {
      fullPath: meta.longRaw,
      displayPath: LONG_DISPLAY,
      name: 'ChatFileRow.tsx',
      dirEndsWith: '/',
    })
    summary.rows.longDark = longDark
    await setTheme(page, 'Light')

    // ---------------------------------------------------------------------
    // 3. Live tool row (ChatToolRow path-like target) in light.
    // ---------------------------------------------------------------------
    await sendLivePrompt(harness, 'Read the active source file [[scenario:file-paths-tool]]')
    const toolTarget = await waitLiveToolRow(harness, sessionId)
    const tool = await toolTarget.evaluate((element) => ({
      rawPath: element.getAttribute('data-raw-path'),
      fullPath: element.getAttribute('data-full-path'),
      displayPath: element.getAttribute('data-display-path'),
      title: element.getAttribute('title'),
      ariaLabel: element.getAttribute('aria-label'),
      dirText: element.querySelector('.chat-path-dir')?.textContent ?? null,
      nameText: element.querySelector('.chat-path-name')?.textContent ?? null,
    }))
    const toolRaw = `${meta.repoDir}/src/active.ts`
    assert(tool.rawPath === toolRaw, `tool raw path ${tool.rawPath}`)
    assert(tool.fullPath === toolRaw, `tool full path ${tool.fullPath}`)
    assert(tool.displayPath === 'src/active.ts', `tool display ${tool.displayPath}`)
    assert(tool.dirText === 'src/', `tool dir ${tool.dirText}`)
    assert(tool.nameText === 'active.ts', `tool name ${tool.nameText}`)
    assert(tool.title === `src/active.ts\n${toolRaw}`, `tool title ${tool.title}`)
    assert(tool.ariaLabel === `src/active.ts (${toolRaw})`, `tool aria ${tool.ariaLabel}`)
    summary.rows.toolLight = tool
    summary.checks.toolTargetFormatted = true
    await page.locator('.chat-tool-target.chat-path').last().scrollIntoViewIfNeeded()
    await shot(page, '03-tool-path-light-2560x1440.png', WIDTH, HEIGHT,
      '2560x1440 light Worktree Chat: live Read tool row shows path-like target as workspace-relative path (src/active.ts).')

    // ---------------------------------------------------------------------
    // 4. Narrow 520x900 light + dark: filename stays visible.
    // ---------------------------------------------------------------------
    await setViewport(cdp, NARROW_WIDTH, NARROW_HEIGHT)
    await prepareNarrow(page)
    await page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"]`).scrollIntoViewIfNeeded()
    await sleep(500)
    const longNarrow = await readPathRow(page, meta.longRaw)
    assertInsideRow('long/narrow-light', longNarrow, {
      fullPath: meta.longRaw,
      displayPath: LONG_DISPLAY,
      name: 'ChatFileRow.tsx',
      dirEndsWith: '/',
    })
    assert(longNarrow.dirText !== null && longNarrow.dirText.length < LONG_DISPLAY.length - 20, `narrow dir not shortened: ${longNarrow.dirText}`)
    summary.rows.longNarrowLight = longNarrow
    await shot(page, '04-paths-narrow-light-960x900.png', NARROW_WIDTH, NARROW_HEIGHT,
      '960x900 light Worktree Chat (minimum supported width): narrow width compresses only the directory (middle ellipsis); file name, stats, and chevron remain visible.')

    const expand = page.getByRole('button', { name: 'Expand projects' })
    if (await expand.isVisible().catch(() => false)) {
      await expand.click()
      await sleep(300)
    }
    await setViewport(cdp, WIDTH, HEIGHT)
    await setTheme(page, 'Dark')
    await setViewport(cdp, NARROW_WIDTH, NARROW_HEIGHT)
    await prepareNarrow(page)
    await page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"]`).scrollIntoViewIfNeeded()
    await sleep(500)
    const longNarrowDark = await readPathRow(page, meta.longRaw)
    assertInsideRow('long/narrow-dark', longNarrowDark, {
      fullPath: meta.longRaw,
      displayPath: LONG_DISPLAY,
      name: 'ChatFileRow.tsx',
      dirEndsWith: '/',
    })
    summary.rows.longNarrowDark = longNarrowDark
    await shot(page, '05-paths-narrow-dark-960x900.png', NARROW_WIDTH, NARROW_HEIGHT,
      '960x900 dark Worktree Chat (minimum supported width): same narrow-width path compression and filename visibility in dark theme.')

    summary.checks.rowsAsserted = Object.keys(summary.rows).length
    summary.checks.geometry = 'filename visible; stats and chevron fixed right; no overlap'
    summary.checks.tooltip = 'relative/display path + full absolute path in title and aria-label'
    summary.finishedAt = new Date().toISOString()
    summary.root = meta.root
    summary.longRaw = meta.longRaw
    summary.oldRaw = meta.oldRaw
    summary.newRaw = meta.newRaw
    summary.outsideRaw = meta.outsideRaw
    writeFileSync(join(RAW_DIR, 'electron-summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
    writeFileSync(join(SHOT_DIR, 'manifest.json'), `${JSON.stringify(summary.screenshots, null, 2)}\n`)
    console.log(`[screenshots] wrote ${summary.screenshots.length} screenshots and raw/electron-summary.json`)
  } finally {
    await harness.close().catch(() => undefined)
    rmSync(meta.root, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  process.exit(1)
})
