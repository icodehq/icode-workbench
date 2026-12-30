#!/usr/bin/env node
/**
 * Real Electron verification for the Prompt Sprites bot identity system.
 *
 * Launches the real desktop app (Electron + embedded icode-api + icodelet +
 * icode-bridge) against an isolated profile under /tmp. Fake harness CLIs
 * from ./fake-harness are only used to produce deterministic session status
 * (Working / Needs you / Idle / Stopped) and harness marks. No real user data
 * is touched and nothing is sent to the network.
 *
 * Outputs:
 *   verification/bot-identity/screenshots/*.png    2560x1440 key screenshots
 *   verification/bot-identity/recording/*.webm     captioned VP9 screen recording
 *   verification/bot-identity/raw/electron/*       logs, JSON checks, DB dumps
 *
 * Run with:  PATH="$HOME/.nvm/versions/node/v24.15.0/bin:$PATH" node verification/bot-identity/tools/electron-verify.mjs
 */
import { spawn, execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TOOLS = dirname(fileURLToPath(import.meta.url))
const EVIDENCE = resolve(TOOLS, '..')
const ROOT = resolve(EVIDENCE, '../..')
const RAW = join(EVIDENCE, 'raw/electron')
const SHOTS = join(EVIDENCE, 'screenshots')
const REC = join(EVIDENCE, 'recording')
const HARNESS_DIR = join(TOOLS, 'fake-harness')
const PROFILE = '/tmp/icode-electron-verify'
const REPO_DIR = '/tmp/icode-verify-repo'
const SHOT_W = 2560
const SHOT_H = 1440

const { _electron: electron } = await import(
  pathToFileURL(join(ROOT, 'desktop/renderer/node_modules/@playwright/test/index.mjs')).href
)

// ------------------------------------------------------------------ state ---

const checks = []
const apiCalls = []
const shots = []
const logLines = []
let activeApp = null
let rec = null

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`
  logLines.push(line)
  console.log(line)
  try {
    writeFileSync(join(RAW, 'script.log'), `${logLines.join('\n')}\n`)
  } catch {}
}

function check(id, requirement, description, actual, pass) {
  const entry = {
    id,
    requirement,
    description,
    actual: typeof actual === 'string' ? actual : JSON.stringify(actual),
    pass: pass === true,
  }
  checks.push(entry)
  log(`${entry.pass ? 'PASS' : 'FAIL'} ${id} — ${description}${entry.pass ? '' : ` | actual=${entry.actual}`}`)
  return entry.pass
}

function fmtClock(ms) {
  const total = Math.max(0, Math.round(ms / 1000))
  const m = String(Math.floor(total / 60)).padStart(2, '0')
  const s = String(total % 60).padStart(2, '0')
  return `${m}:${s}`
}

function short(value, max = 600) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function findFfmpeg() {
  const candidates = []
  const cache = join(homedir(), '.cache/ms-playwright')
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache)) {
      if (entry.startsWith('ffmpeg-')) {
        const bin = join(cache, entry, 'ffmpeg-linux')
        if (existsSync(bin)) candidates.push({ entry, bin })
      }
    }
  }
  candidates.sort((a, b) => a.entry.localeCompare(b.entry))
  return candidates.length > 0 ? candidates[candidates.length - 1].bin : null
}

async function waitFor(page, label, fn, { timeout = 20000, interval = 200 } = {}) {
  const start = Date.now()
  let lastError = null
  while (Date.now() - start < timeout) {
    try {
      const value = await fn()
      if (value) return value
    } catch (cause) {
      lastError = cause
    }
    await page.waitForTimeout(interval)
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`)
}

// ----------------------------------------------------------------- launch ---

async function launchApp(label) {
  const env = {
    ...process.env,
    PATH: `${HARNESS_DIR}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
    ICODE_PROFILE_DIR: PROFILE,
    ICODE_EMBEDDED: '1',
  }
  const app = await electron.launch({
    executablePath: join(ROOT, 'desktop/node_modules/electron/dist/electron'),
    args: [join(ROOT, 'desktop'), '--no-sandbox'],
    cwd: ROOT,
    env,
    timeout: 60000,
  })
  activeApp = app
  const page = await app.firstWindow({ timeout: 60000 })
  const chunks = []
  const push = (tag, data) => {
    const line = `[${label}][${tag}] ${String(data).trimEnd()}`
    chunks.push(line)
    log(line)
  }
  app.process().stdout?.on('data', (data) => push('stdout', data))
  app.process().stderr?.on('data', (data) => push('stderr', data))
  page.on('console', (msg) => {
    if (msg.type() === 'error') push('renderer-error', msg.text())
  })
  page.on('pageerror', (error) => push('renderer-pageerror', error.message))
  return { app, page, label }
}

async function quitApp(app, label) {
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.quit()
    })
  } catch {}
  await new Promise((resolveExit) => {
    const proc = app.process()
    if (proc.exitCode !== null) return resolveExit()
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {}
      resolveExit()
    }, 8000)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolveExit()
    })
  })
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000))
  try {
    execSync(`pkill -f "${HARNESS_DIR}" 2>/dev/null || true`)
  } catch {}
  try {
    const mainLog = join(PROFILE, 'logs/main.log')
    if (existsSync(mainLog)) {
      writeFileSync(join(RAW, `main-${label}.log`), readFileSync(mainLog))
    }
  } catch {}
  activeApp = null
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 400))
}

async function setWindow(page, app, width, height) {
  // Retry until the page reports the target inner size. On this WSLg display
  // a windowed setBounds equal to the full display is clamped by 1px, so the
  // display-sized target uses real Electron fullscreen (exactly 2560x1440);
  // smaller targets use a normal window.
  const start = Date.now()
  let lastDims = null
  while (Date.now() - start < 20000) {
    await app.evaluate(({ BrowserWindow, screen }, size) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) return
      const display = screen.getPrimaryDisplay().size
      if (size.width >= display.width && size.height >= display.height) {
        if (!win.isFullScreen()) win.setFullScreen(true)
      } else {
        if (win.isFullScreen()) win.setFullScreen(false)
        win.setBounds({ x: 0, y: 0, width: size.width, height: size.height })
      }
    }, { width, height })
    await page.waitForTimeout(500)
    const dims = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    lastDims = dims
    if (dims.w === width && dims.h === height) return
    await page.waitForTimeout(400)
  }
  throw new Error(`timed out waiting for window ${width}x${height}; last=${JSON.stringify(lastDims)}`)
}

function makeApi(page) {
  const call = async (method, path, body, timeoutMs = 30000) => {
    const result = await page.evaluate(async ({ method, path, body, timeoutMs: limit }) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), limit)
      try {
        const response = await fetch(path, {
          method,
          headers: { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        })
        const text = await response.text()
        let parsed = null
        try {
          parsed = text !== '' ? JSON.parse(text) : null
        } catch {
          parsed = text
        }
        return { status: response.status, body: parsed }
      } catch (error) {
        return { status: 0, error: String(error) }
      } finally {
        clearTimeout(timer)
      }
    }, { method, path, body, timeoutMs })
    apiCalls.push({
      method,
      path,
      status: result.status,
      ...(method === 'GET' ? {} : { body: short(result.body, 800) }),
    })
    return result
  }
  const ok = async (method, path, body, timeoutMs) => {
    const result = await call(method, path, body, timeoutMs)
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`${method} ${path} -> ${result.status} ${short(result.body, 300)}`)
    }
    return result.body
  }
  return { call, ok }
}

async function waitForHost(page, api) {
  return waitFor(page, 'online local host', async () => {
    const result = await api.call('GET', '/v1/hosts')
    if (result.status !== 200) return null
    const host = result.body?.hosts?.find((entry) => entry.online === true)
    return host ?? null
  }, { timeout: 30000, interval: 500 })
}

// ------------------------------------------------------------- DOM helpers ---

const botRow = (page, name) => page.locator(`button.bot-row[aria-label^="${name},"]`).first()
const groupRow = (page, name) => page.locator(`button.bot-row.group[aria-label^="${name},"]`).first()

async function readRow(locator) {
  return locator.evaluate((el) => {
    const round = (value) => Math.round(value * 100) / 100
    const rectObj = (rect) => (rect ? { x: round(rect.x), y: round(rect.y), w: round(rect.width), h: round(rect.height) } : null)
    const avatar = el.querySelector('.bot-avatar')
    const svg = avatar?.querySelector('svg')
    const avatarRect = avatar?.getBoundingClientRect()
    const svgRect = svg?.getBoundingClientRect()
    const style = avatar ? getComputedStyle(avatar) : null
    const faces = Array.from(el.querySelectorAll('.group-faces-avatar')).map((face) => {
      const faceSvg = face.querySelector('svg')
      const faceSvgRect = faceSvg?.getBoundingClientRect()
      return {
        sprite: face.getAttribute('data-sprite'),
        accent: face.getAttribute('data-accent'),
        variant: face.getAttribute('data-variant'),
        viewBox: faceSvg?.getAttribute('viewBox') ?? null,
        box: rectObj(face.getBoundingClientRect()),
        svgBox: faceSvgRect ? [round(faceSvgRect.width), round(faceSvgRect.height)] : null,
      }
    })
    const stateRow = el.querySelector('.bot-state-row')
    const dot = el.querySelector('.bot-dot')
    const facesEl = el.querySelector('.group-faces')
    return {
      label: el.getAttribute('aria-label') ?? '',
      status: (stateRow?.textContent ?? '').trim(),
      activity: stateRow?.getAttribute('data-activity') ?? null,
      dotTone: dot?.getAttribute('data-tone') ?? null,
      sprite: avatar?.getAttribute('data-sprite') ?? null,
      accent: avatar?.getAttribute('data-accent') ?? null,
      variant: avatar?.getAttribute('data-variant') ?? null,
      viewBox: svg?.getAttribute('viewBox') ?? null,
      avatarBox: avatarRect ? [round(avatarRect.width), round(avatarRect.height)] : null,
      svgBox: svgRect ? [round(svgRect.width), round(svgRect.height)] : null,
      opacity: style?.opacity ?? null,
      filter: style?.filter ?? null,
      transform: style?.transform ?? null,
      avatarClasses: avatar?.getAttribute('class') ?? null,
      stateClassCount: el.querySelectorAll('.is-stopped, .is-working, .is-needs, [data-avatar-state]').length,
      eyeCount: avatar?.querySelectorAll('.bot-sprite-eye').length ?? 0,
      eyeAnimation: avatar?.querySelector('.bot-sprite-eye')
        ? getComputedStyle(avatar.querySelector('.bot-sprite-eye')).animationName
        : null,
      isGroup: el.classList.contains('group'),
      faces,
      faceCount: faces.length,
      braces: el.querySelectorAll('.group-faces-brace').length,
      more: el.querySelector('.group-faces-more')?.textContent?.trim() ?? null,
      groupEmpty: facesEl ? facesEl.classList.contains('is-empty') : false,
      rowScroll: el.scrollWidth,
      rowClient: el.clientWidth,
      rowRect: rectObj(el.getBoundingClientRect()),
      sectionRect: rectObj(el.closest('section')?.getBoundingClientRect() ?? null),
    }
  })
}

async function waitRow(page, name, group, predicate, label, timeout = 20000) {
  return waitFor(page, label, async () => {
    const locator = group ? groupRow(page, name) : botRow(page, name)
    if ((await locator.count()) === 0) return null
    const value = await readRow(locator)
    return predicate(value) ? value : null
  }, { timeout, interval: 250 })
}

async function allBotIdentities(page) {
  return page.evaluate(() => {
    const out = {}
    for (const row of document.querySelectorAll('button.bot-row:not(.group)')) {
      const name = row.querySelector('.bot-row-name')?.textContent?.trim() ?? row.getAttribute('aria-label')
      const avatar = row.querySelector('.bot-avatar')
      out[name] = {
        sprite: avatar?.getAttribute('data-sprite') ?? null,
        accent: avatar?.getAttribute('data-accent') ?? null,
        variant: avatar?.getAttribute('data-variant') ?? null,
        status: row.querySelector('.bot-state-row')?.textContent?.trim() ?? '',
      }
    }
    return out
  })
}

async function allGroupIdentities(page) {
  return page.evaluate(() => {
    const out = {}
    for (const row of document.querySelectorAll('button.bot-row.group')) {
      const name = row.querySelector('.bot-row-name')?.textContent?.trim() ?? row.getAttribute('aria-label')
      out[name] = {
        braces: row.querySelectorAll('.group-faces-brace').length,
        faces: Array.from(row.querySelectorAll('.group-faces-avatar')).map((face) => ({
          sprite: face.getAttribute('data-sprite'),
          accent: face.getAttribute('data-accent'),
        })),
        more: row.querySelector('.group-faces-more')?.textContent?.trim() ?? null,
        empty: row.querySelector('.group-faces')?.classList.contains('is-empty') ?? false,
      }
    }
    return out
  })
}

// --------------------------------------------------------- UI interactions ---

async function settingsOpen(page) {
  return (await page.getByRole('heading', { name: 'Settings', exact: true }).count()) > 0
}

async function toggleSettingsGear(page) {
  // The caption bar sits over the bottom-left footer; hide it for the click
  // so both the click and the recording show the Settings control clearly.
  const hadCaption = await page.evaluate(() => {
    const el = document.getElementById('verify-caption')
    return el ? el.style.visibility !== 'hidden' : false
  })
  if (hadCaption) await setCaptionVisibility(page, false)
  await page.waitForTimeout(120)
  await page.locator('button[aria-label="Settings"]').first().click()
  await page.waitForTimeout(150)
  if (hadCaption) await setCaptionVisibility(page, true)
}

async function setTheme(page, label) {
  if (!(await settingsOpen(page))) {
    await toggleSettingsGear(page)
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor({ timeout: 8000 })
  }
  await page.getByRole('button', { name: label, exact: true }).click()
  const value = label.toLowerCase()
  await waitFor(page, `theme ${value}`, async () => {
    const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? '')
    return theme === value
  }, { timeout: 5000 })
  await toggleSettingsGear(page)
  await waitFor(page, 'settings closed', async () => !(await settingsOpen(page)), { timeout: 5000 })
  await page.waitForTimeout(250)
}

async function openBotSettingsUI(page, name) {
  const row = botRow(page, name)
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Bot actions' })
  await menu.waitFor({ state: 'visible', timeout: 5000 })
  await menu.getByRole('menuitem', { name: /Bot settings/ }).click()
  await page.locator('section[aria-label="Bot settings"]').waitFor({ state: 'visible', timeout: 8000 })
}

async function openMembersUI(page, groupName) {
  const row = groupRow(page, groupName)
  await row.scrollIntoViewIfNeeded()
  await row.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: 'Group actions' })
  await menu.waitFor({ state: 'visible', timeout: 5000 })
  await menu.getByRole('menuitem', { name: /Manage members/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor({ state: 'visible', timeout: 8000 })
  await dialog.getByRole('heading', { name: 'Manage members', exact: true }).waitFor({ timeout: 5000 })
  return dialog
}

async function setMemberChecked(dialog, name, want) {
  const checkbox = dialog.getByRole('checkbox', { name: new RegExp(`\\b${name}\\b`) }).first()
  await checkbox.waitFor({ state: 'visible', timeout: 5000 })
  const currently = await checkbox.isChecked()
  if (currently !== want) await checkbox.click()
  const after = await checkbox.isChecked()
  if (after !== want) throw new Error(`checkbox ${name} did not become ${want}`)
}

async function applyMembers(page, dialog) {
  await dialog.getByRole('button', { name: 'Apply changes', exact: true }).click()
  await dialog.waitFor({ state: 'detached', timeout: 15000 })
  await page.waitForTimeout(400)
}

// ------------------------------------------------- caption + screenshots ---

async function setCaption(page, scene, title, detail) {
  if (rec) {
    const atMs = Date.now() - rec.startWall
    rec.captions.push({ scene, title, detail, atMs, at: fmtClock(atMs) })
  }
  await page.evaluate(({ scene, title, detail }) => {
    let el = document.getElementById('verify-caption')
    if (!el) {
      el = document.createElement('div')
      el.id = 'verify-caption'
      el.style.cssText =
        'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;pointer-events:none;box-sizing:border-box;display:flex;align-items:center;gap:18px;padding:12px 28px;min-height:82px;background:rgba(9,9,11,.94);border-top:1px solid rgba(255,255,255,.16);color:#fafafa;font-family:system-ui,"Segoe UI",sans-serif;box-shadow:0 -8px 24px rgba(0,0,0,.25);'
      document.documentElement.appendChild(el)
    }
    el.style.visibility = 'visible'
    el.textContent = ''
    const chip = document.createElement('span')
    chip.textContent = scene
    chip.style.cssText =
      'flex:none;background:#3D63B8;color:#fff;font-size:13px;font-weight:700;letter-spacing:.02em;padding:5px 12px;border-radius:999px;'
    const box = document.createElement('div')
    box.style.cssText = 'min-width:0;flex:1;'
    const titleEl = document.createElement('div')
    titleEl.textContent = title
    titleEl.style.cssText = 'font-size:21px;font-weight:600;line-height:1.25;letter-spacing:-.01em;'
    const detailEl = document.createElement('div')
    detailEl.textContent = detail
    detailEl.style.cssText = 'font-size:14px;line-height:1.35;color:#d4d4d8;margin-top:4px;'
    box.append(titleEl, detailEl)
    const stamp = document.createElement('div')
    stamp.textContent = 'real Electron · icode-api + icodelet + icode-bridge'
    stamp.style.cssText = 'flex:none;font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#a1a1aa;'
    el.append(chip, box, stamp)
  }, { scene, title, detail })
  await page.waitForTimeout(500)
  log(`caption [${scene}] ${title}`)
}

async function setCaptionVisibility(page, visible) {
  await page.evaluate((show) => {
    const el = document.getElementById('verify-caption')
    if (el) el.style.visibility = show ? 'visible' : 'hidden'
  }, visible)
}

async function shot(page, name, { expectWidth = SHOT_W, expectHeight = SHOT_H, note = '' } = {}) {
  const hadCaption = await page.evaluate(() => {
    const el = document.getElementById('verify-caption')
    return el ? el.style.visibility !== 'hidden' : false
  })
  if (hadCaption) await setCaptionVisibility(page, false)
  await page.waitForTimeout(220)
  const dims = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }))
  await page.screenshot({ path: join(SHOTS, name) })
  if (hadCaption) await setCaptionVisibility(page, true)
  const entry = {
    name,
    width: dims.w,
    height: dims.h,
    dpr: dims.dpr,
    ...(rec ? { atMs: Date.now() - rec.startWall, at: fmtClock(Date.now() - rec.startWall) } : {}),
    ...(note ? { note } : {}),
  }
  shots.push(entry)
  log(`screenshot ${name} ${dims.w}x${dims.h} dpr=${dims.dpr}`)
  if (dims.w !== expectWidth || dims.h !== expectHeight) {
    log(`WARN screenshot ${name} is ${dims.w}x${dims.h}, expected ${expectWidth}x${expectHeight}`)
  }
  return dims
}

// -------------------------------------------------------------- recording ---

async function startRecording(page, filename, ffmpegBin) {
  const outPath = join(REC, filename)
  const ffmpeg = spawn(ffmpegBin, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', '10', '-i', 'pipe:0',
    '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '34', '-pix_fmt', 'yuv420p',
    '-vf', 'scale=1280:720', '-r', '10', '-f', 'webm', outPath,
  ], { stdio: ['pipe', 'ignore', 'pipe'] })
  const state = {
    outPath,
    ffmpegBin,
    ffmpeg,
    encodeLog: '',
    latest: null,
    frames: 0,
    emitted: 0,
    captions: [],
    startWall: Date.now(),
    timer: null,
    cdp: null,
  }
  ffmpeg.stderr.on('data', (data) => {
    state.encodeLog += String(data)
  })
  ffmpeg.stdin.on('error', () => {})
  const cdp = await page.context().newCDPSession(page)
  state.cdp = cdp
  cdp.on('Page.screencastFrame', (event) => {
    state.latest = Buffer.from(event.data, 'base64')
    state.frames += 1
    cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {})
  })
  await cdp.send('Page.enable').catch(() => {})
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 82,
    maxWidth: 1280,
    maxHeight: 720,
    everyNthFrame: 1,
  })
  state.startWall = Date.now()
  state.timer = setInterval(() => {
    if (!state.latest) return
    const due = Math.floor((Date.now() - state.startWall) / 100)
    if (due - state.emitted > 15) state.emitted = due - 15
    while (state.emitted < due) {
      try {
        state.ffmpeg.stdin.write(state.latest)
      } catch {
        break
      }
      state.emitted += 1
    }
  }, 50)
  rec = state
  log(`recording started (${filename})`)
}

async function stopRecording(page) {
  if (!rec) return null
  const state = rec
  clearInterval(state.timer)
  const due = Math.floor((Date.now() - state.startWall) / 100)
  while (state.latest && state.emitted < due) {
    try {
      state.ffmpeg.stdin.write(state.latest)
    } catch {
      break
    }
    state.emitted += 1
  }
  await state.cdp.send('Page.stopScreencast').catch(() => {})
  try {
    state.ffmpeg.stdin.end()
  } catch {}
  await new Promise((resolveExit) => {
    if (state.ffmpeg.exitCode !== null) return resolveExit()
    state.ffmpeg.once('exit', resolveExit)
    setTimeout(resolveExit, 60000)
  })
  state.durationMs = Date.now() - state.startWall
  const encodeLog = [
    `ffmpeg=${state.ffmpegBin}`,
    `output=${state.outPath}`,
    `screencastFrames=${state.frames}`,
    `emittedFrames=${state.emitted}`,
    `durationMs=${state.durationMs}`,
    `ffmpegExit=${state.ffmpeg.exitCode}`,
    `ffmpegStderr:\n${state.encodeLog}`,
  ].join('\n')
  writeFileSync(join(RAW, 'video-encode.log'), `${encodeLog}\n`)
  log(`recording stopped: ${state.frames} captured frames, ${state.emitted} emitted, ${Math.round(state.durationMs / 100) / 10}s, ffmpeg exit=${state.ffmpeg.exitCode}`)
  rec = null
  return state
}

// --------------------------------------------------------- comparison sheet ---

async function captureCrops(page, botNames, sessionTitles) {
  const bots = []
  for (const name of botNames) {
    const locator = botRow(page, name)
    if ((await locator.count()) === 0) continue
    const data = await locator.evaluate((row) => {
      const avatar = row.querySelector('.bot-avatar')
      if (!avatar) return null
      const rect = avatar.getBoundingClientRect()
      return {
        sprite: avatar.getAttribute('data-sprite'),
        accent: avatar.getAttribute('data-accent'),
        rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      }
    })
    if (data) bots.push({ name, ...data })
  }
  const harness = []
  for (const title of sessionTitles) {
    const text = page.getByText(title, { exact: true }).first()
    if ((await text.count()) === 0) continue
    const data = await text.evaluate((el) => {
      let node = el
      for (let depth = 0; depth < 7 && node; depth += 1) {
        const shell = node.querySelector?.('[role="img"]')
        if (shell) {
          const rect = shell.getBoundingClientRect()
          if (rect.width >= 16 && rect.width <= 32) {
            const svg = shell.querySelector('svg')
            return {
              label: shell.getAttribute('aria-label'),
              viewBox: svg?.getAttribute('viewBox') ?? null,
              rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
            }
          }
        }
        node = node.parentElement
      }
      return null
    })
    if (data) harness.push({ title, ...data })
  }
  const sidebar = await page.evaluate((harnessRects) => {
    const aside = document.querySelector('aside')
    const botsSection = document.querySelector('section[aria-label="Bots"]')
    if (!aside) return null
    const r = aside.getBoundingClientRect()
    if (r.width < 150) return null
    const y = Math.max(0, r.y)
    const sectionRect = botsSection?.getBoundingClientRect()
    const bottoms = [sectionRect?.bottom ?? y + 400, ...harnessRects.map((rect) => rect.y + rect.h)]
      .filter((value) => Number.isFinite(value))
    const bottom = Math.min(r.bottom, Math.max(...bottoms) + 18)
    return { x: Math.max(0, r.x), y, w: r.width, h: Math.max(300, bottom - y) }
  }, harness.map((entry) => entry.rect))
  return { sidebar, bots, harness }
}

async function makeComparisonSheet(page, { sourceName, theme, crops, outName }) {
  const pngDataUrl = `data:image/png;base64,${readFileSync(join(SHOTS, sourceName)).toString('base64')}`
  await page.evaluate(async ({ pngDataUrl, theme, crops }) => {
    document.getElementById('verify-sheet')?.remove()
    const dark = theme === 'dark'
    const bg = dark ? '#09090b' : '#f4f4f5'
    const fg = dark ? '#fafafa' : '#09090b'
    const muted = dark ? '#a1a1aa' : '#52525b'
    const line = dark ? '#3f3f46' : '#d4d4d8'
    const sheet = document.createElement('div')
    sheet.id = 'verify-sheet'
    sheet.style.cssText = `position:fixed;inset:0;z-index:2147483646;background:${bg};color:${fg};font-family:system-ui,"Segoe UI",sans-serif;padding:36px 44px;display:flex;flex-direction:column;gap:18px;box-sizing:border-box;`
    const img = new Image()
    img.src = pngDataUrl
    await img.decode()
    const W = img.naturalWidth
    const H = img.naturalHeight
    const header = document.createElement('div')
    header.style.cssText = 'display:flex;align-items:baseline;gap:16px;'
    const h1 = document.createElement('div')
    h1.textContent = `Prompt Sprites vs harness marks — real Electron ${theme} (${W}×${H})`
    h1.style.cssText = 'font-size:26px;font-weight:650;letter-spacing:-.015em;'
    const sub = document.createElement('div')
    sub.textContent = 'Source screenshot cropped from the live app · pixel zoomed for review'
    sub.style.cssText = `font-size:14px;color:${muted};`
    header.append(h1, sub)
    const body = document.createElement('div')
    body.style.cssText = 'flex:1;min-height:0;display:flex;gap:26px;'
    // Left: sidebar crop.
    const s = crops.sidebar ?? { x: 0, y: 0, w: 320, h: 900 }
    const zoomL = Math.min(2.05, 1230 / s.h, 620 / s.w)
    const leftWrap = document.createElement('div')
    leftWrap.style.cssText = 'flex:none;display:flex;flex-direction:column;gap:8px;'
    const leftLabel = document.createElement('div')
    leftLabel.textContent = 'Sidebar: Bots (28px sprites) above Projects (24px harness marks)'
    leftLabel.style.cssText = `font-size:13px;color:${muted};`
    const left = document.createElement('div')
    left.style.cssText = `width:${Math.round(s.w * zoomL)}px;height:${Math.round(s.h * zoomL)}px;border:1px solid ${line};border-radius:10px;overflow:hidden;background-image:url(${pngDataUrl});background-size:${W * zoomL}px ${H * zoomL}px;background-position:${-s.x * zoomL}px ${-s.y * zoomL}px;image-rendering:pixelated;`
    leftWrap.append(leftLabel, left)
    // Right: zoomed tiles.
    const right = document.createElement('div')
    right.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:18px;'
    const tileRow = (title, items, kind) => {
      const wrap = document.createElement('div')
      wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;'
      const label = document.createElement('div')
      label.textContent = title
      label.style.cssText = `font-size:15px;font-weight:600;`
      const row = document.createElement('div')
      row.style.cssText = 'display:flex;gap:14px;flex-wrap:wrap;'
      for (const item of items) {
        const pad = 8
        const r = item.rect
        const bx = r.x - pad
        const by = r.y - pad
        const bw = r.w + pad * 2
        const bh = r.h + pad * 2
        const zoom = Math.min(6, 250 / bh, 250 / bw)
        const tile = document.createElement('div')
        tile.style.cssText = 'display:flex;flex-direction:column;gap:6px;'
        const art = document.createElement('div')
        art.style.cssText = `width:${Math.round(bw * zoom)}px;height:${Math.round(bh * zoom)}px;border:1px solid ${line};border-radius:10px;overflow:hidden;background-image:url(${pngDataUrl});background-size:${W * zoom}px ${H * zoom}px;background-position:${-bx * zoom}px ${-by * zoom}px;image-rendering:pixelated;`
        const caption = document.createElement('div')
        caption.textContent = kind === 'bot'
          ? `${item.name} · ${r.w}px · ${item.sprite}/${item.accent}`
          : `${item.label ?? item.title} · ${r.w}px`
        caption.style.cssText = `font-size:12px;color:${muted};max-width:${Math.round(bw * zoom)}px;`
        tile.append(art, caption)
        row.append(tile)
      }
      wrap.append(label, row)
      return wrap
    }
    right.append(
      tileRow('Bot sprites · compact 28px (zoomed; matte ink + one accent, two capsule eyes)', crops.bots, 'bot'),
      tileRow('Harness marks · 24px (zoomed; full-colour brand marks)', crops.harness, 'harness'),
    )
    const note = document.createElement('div')
    note.textContent = 'Assessment note: Bot sprites read quieter than the Claude / Codex / Antigravity marks in both themes — no halo, no filled colour tile, matte accent only; semantic colour stays in status dot + label.'
    note.style.cssText = `font-size:14px;line-height:1.45;color:${fg};border-top:1px solid ${line};padding-top:14px;margin-top:auto;`
    right.append(note)
    body.append(leftWrap, right)
    sheet.append(header, body)
    document.body.appendChild(sheet)
  }, { pngDataUrl, theme, crops })
  await page.waitForTimeout(400)
  const dims = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
  await page.screenshot({ path: join(SHOTS, outName) })
  await page.evaluate(() => document.getElementById('verify-sheet')?.remove())
  shots.push({ name: outName, width: dims.w, height: dims.h, dpr: 1, note: `comparison sheet cropped from ${sourceName}` })
  log(`screenshot ${outName} ${dims.w}x${dims.h}`)
}

// --------------------------------------------------------- legacy mapping ---

const LEGACY_SEED = [
  { name: 'Yancy', role: 'Chief of Staff', shape: 'orb', color: 'ink', sprite: 'chevron', accent: 'cobalt' },
  { name: 'Scout', role: 'Researcher', shape: 'squircle', color: 'teal', sprite: 'query', accent: 'teal' },
  { name: 'Nova', role: 'Design lead', shape: 'drop', color: 'plum', sprite: 'glob', accent: 'plum' },
  { name: 'Forge', role: 'Builder', shape: 'hex', color: 'clay', sprite: 'hash', accent: 'terracotta' },
  // Verity runs Codex in "ask" mode so the fake Codex app-server can raise a
  // real permission request (Pi only supports full-access, which auto-approves).
  { name: 'Verity', role: 'Reviewer', shape: 'capsule', color: 'rose', sprite: 'cursor', accent: 'rosewood', harness: 'codex', permissionMode: 'ask' },
  { name: 'Kestrel', role: '', shape: 'squircle', color: 'cobalt', sprite: 'brace', accent: 'cobalt' },
  { name: 'Cinder', role: '', shape: 'ghost', color: 'clay', sprite: 'percent', accent: 'terracotta' },
  { name: 'Patch', role: 'Maintainer', shape: 'cloud', color: 'teal', sprite: 'plus', accent: 'teal' },
]

function clearLegacyAvatarColumns() {
  const hostPath = join(PROFILE, 'host.db')
  const apiPath = join(PROFILE, 'api.db')
  const hostDb = new DatabaseSync(hostPath)
  const hostVersion = hostDb.prepare('PRAGMA user_version').get()
  hostDb.exec("UPDATE bots SET avatar_sprite = '', avatar_accent = ''")
  hostDb.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const hostRows = hostDb.prepare(
    'SELECT id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bots ORDER BY id',
  ).all()
  hostDb.close()
  const apiDb = new DatabaseSync(apiPath)
  const apiVersion = apiDb.prepare('PRAGMA user_version').get()
  apiDb.exec("UPDATE bot_group_members SET avatar_sprite = '', avatar_accent = ''")
  apiDb.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const memberRows = apiDb.prepare(
    'SELECT id, group_id, bot_id, name, role, avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bot_group_members ORDER BY id',
  ).all()
  apiDb.close()
  const dump = {
    host: { userVersion: hostVersion.user_version, rows: hostRows },
    api: { userVersion: apiVersion.user_version, rows: memberRows },
  }
  writeFileSync(join(RAW, 'legacy-cleared-db.json'), JSON.stringify(dump, null, 2))
  return dump
}

function dumpAvatarColumns(label) {
  const hostDb = new DatabaseSync(join(PROFILE, 'host.db'))
  const bots = hostDb.prepare(
    'SELECT id, name, harness, avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bots ORDER BY id',
  ).all()
  hostDb.close()
  const apiDb = new DatabaseSync(join(PROFILE, 'api.db'))
  const members = apiDb.prepare(
    'SELECT id, group_id, bot_id, name, avatar_shape, avatar_color, avatar_sprite, avatar_accent FROM bot_group_members ORDER BY id',
  ).all()
  const turns = apiDb.prepare(
    'SELECT COUNT(*) AS n FROM bot_group_turns',
  ).get()
  apiDb.close()
  const dump = { label, at: new Date().toISOString(), bots, members, turns: turns.n }
  writeFileSync(join(RAW, `${label}-db.json`), JSON.stringify(dump, null, 2))
  return dump
}

// ------------------------------------------------------------- main flow ---

async function main() {
  rmSync(RAW, { recursive: true, force: true })
  rmSync(SHOTS, { recursive: true, force: true })
  rmSync(REC, { recursive: true, force: true })
  rmSync(PROFILE, { recursive: true, force: true })
  rmSync(REPO_DIR, { recursive: true, force: true })
  for (const dir of [RAW, SHOTS, REC, PROFILE, REPO_DIR]) mkdirSync(dir, { recursive: true })
  execSync(
    `git -C "${REPO_DIR}" init -q && git -C "${REPO_DIR}" config user.email verify@example.invalid && git -C "${REPO_DIR}" config user.name verify && echo "verify repo" > "${REPO_DIR}/README.md" && git -C "${REPO_DIR}" add . && git -C "${REPO_DIR}" commit -qm init`,
  )
  const repoBranch = execSync(`git -C "${REPO_DIR}" rev-parse --abbrev-ref HEAD`).toString().trim()
  const repoName = basename(REPO_DIR)
  log(`worktree=${ROOT}`)
  log(`profile=${PROFILE} repo=${REPO_DIR} branch=${repoBranch} harness=${HARNESS_DIR}`)

  const ffmpegBin = findFfmpeg()
  log(`ffmpeg=${ffmpegBin ?? 'not found'}`)
  writeFileSync(join(RAW, 'ffmpeg.txt'), `${ffmpegBin ?? 'not found'}\n`)

  // ---------------------------------------------------- Launch 1: seed data ---
  log('=== Launch 1: seed legacy (old-client) rows ===')
  const l1 = await launchApp('launch1')
  const api1 = makeApi(l1.page)
  const host1 = await waitForHost(l1.page, api1)
  const hostId = host1.id
  const seededBots = {}
  for (const seed of LEGACY_SEED) {
    const payload = {
      name: seed.name,
      ...(seed.role !== '' ? { role: seed.role } : {}),
      avatarShape: seed.shape,
      avatarColor: seed.color,
      harness: seed.harness ?? 'pi',
      permissionMode: seed.permissionMode ?? 'full-access',
    }
    const body = await api1.ok('POST', `/v1/hosts/${hostId}/bots`, payload)
    seededBots[seed.name] = body.bot
    log(`seeded legacy bot ${seed.name} id=${body.bot.id} shape=${body.bot.avatarShape} color=${body.bot.avatarColor} -> api sprite=${body.bot.avatarSprite}/${body.bot.avatarAccent}`)
  }
  const launchRoom = await api1.ok('POST', `/v1/hosts/${hostId}/groups`, {
    name: 'Launch Room',
    members: ['Nova', 'Scout', 'Forge'].map((name) => ({ hostId, botId: seededBots[name].id })),
    replyMode: { kind: 'all' },
  })
  const launchRoomId = launchRoom.group.id
  log(`seeded group Launch Room id=${launchRoomId} members=${launchRoom.group.members.length}`)
  writeFileSync(join(RAW, 'seed-legacy.json'), JSON.stringify({
    hostId,
    bots: Object.fromEntries(Object.entries(seededBots).map(([name, bot]) => [name, {
      id: bot.id, role: bot.role, avatarShape: bot.avatarShape, avatarColor: bot.avatarColor,
      avatarSprite: bot.avatarSprite, avatarAccent: bot.avatarAccent,
    }])),
    group: { id: launchRoomId, name: launchRoom.group.name, members: launchRoom.group.members.map((m) => ({ name: m.name, botId: m.botId, avatarSprite: m.avatarSprite, avatarAccent: m.avatarAccent })) },
  }, null, 2))
  await quitApp(l1.app, 'launch1')

  // ------------------------------------- simulate upgraded DB with legacy rows ---
  const cleared = clearLegacyAvatarColumns()
  log(`cleared sprite columns for simulation: host.user_version=${cleared.host.userVersion}, api.user_version=${cleared.api.userVersion}, bot rows=${cleared.host.rows.length}, member rows=${cleared.api.rows.length}`)

  // ------------------------------------ Launch 2: recording, main scenarios ---
  log('=== Launch 2: migration, picker, groups, statuses, harness, light/dark ===')
  const l2 = await launchApp('launch2')
  const page = l2.page
  const api = makeApi(page)
  const host = await waitForHost(page, api)
  if (host.id !== hostId) throw new Error(`host id changed across restart: ${host.id} vs ${hostId}`)
  await setWindow(page, l2.app, SHOT_W, SHOT_H)
  await page.waitForTimeout(1200)
  await setTheme(page, 'Light')
  await waitFor(page, 'sidebar rows after migration', async () => (await page.locator('button.bot-row').count()) >= 9, { timeout: 20000 })
  await waitFor(page, 'bot rows loaded from directory', async () => (await page.locator('button.bot-row:not(.group)').count()) >= 8, { timeout: 20000 })

  await startRecording(page, 'bot-identity-electron.webm', ffmpegBin)

  // ---------------------------------------------------------------- Scene 1 ---
  await setCaption(
    page,
    '场景 1',
    '升级迁移：旧 Bot 没有 sprite 字段，仍按确定性规则呈现 Prompt Sprite',
    'Yancy→chevron · Scout→query · Nova→glob · Forge→hash · Verity→cursor · Kestrel→brace · Cinder→percent · Patch→plus；重启不变',
  )
  const apiBots = (await api.ok('GET', `/v1/hosts/${hostId}/bots`)).bots
  const apiByName = Object.fromEntries(apiBots.map((bot) => [bot.name, bot]))
  const migrationResults = []
  for (const seed of LEGACY_SEED) {
    const row = await waitRow(page, seed.name, false, () => true, `row ${seed.name}`)
    const apiBot = apiByName[seed.name]
    const dbRow = cleared.host.rows.find((entry) => entry.name === seed.name)
    migrationResults.push({
      name: seed.name,
      storedSprite: dbRow?.avatar_sprite ?? null,
      storedAccent: dbRow?.avatar_accent ?? null,
      api: { id: apiBot?.id, sprite: apiBot?.avatarSprite, accent: apiBot?.avatarAccent },
      dom: { sprite: row.sprite, accent: row.accent, variant: row.variant, box: row.avatarBox, viewBox: row.viewBox, eyes: row.eyeCount },
    })
    check(`migration-${seed.name.toLowerCase()}-api`,
      'legacy deterministic migration',
      `${seed.name}: server resolves empty sprite columns via deterministic legacy mapping -> ${seed.sprite}/${seed.accent}`,
      { actual: `${apiBot?.avatarSprite}/${apiBot?.avatarAccent}`, id: apiBot?.id },
      apiBot?.avatarSprite === seed.sprite && apiBot?.avatarAccent === seed.accent)
    check(`migration-${seed.name.toLowerCase()}-dom`,
      'legacy deterministic migration',
      `${seed.name}: sidebar renders compact 28px sprite ${seed.sprite}/${seed.accent} with two capsule eyes from legacy row`,
      { actual: row, stored: `${dbRow?.avatar_sprite}/${dbRow?.avatar_accent}` },
      row.sprite === seed.sprite && row.accent === seed.accent && row.variant === 'compact'
        && JSON.stringify(row.avatarBox) === '[28,28]' && row.viewBox === '0 0 64 64'
        && row.eyeCount === 2 && dbRow?.avatar_sprite === '' && dbRow?.avatar_accent === '')
  }
  const launchGroupRow = await waitRow(page, 'Launch Room', true, (r) => r.faceCount === 3, 'Launch Room faces after migration')
  const launchGroupFaceSet = launchGroupRow.faces.map((f) => `${f.sprite}/${f.accent}`).sort()
  check('migration-group-faces',
    'legacy deterministic migration',
    'group Launch Room with legacy member rows renders { braces } + 3 compact member sprites (17px art in 19px pills) after migration',
    launchGroupRow,
    launchGroupRow.braces === 2 && launchGroupRow.faceCount === 3
      && JSON.stringify(launchGroupFaceSet) === JSON.stringify(['glob/plum', 'hash/terracotta', 'query/teal'])
      && launchGroupRow.faces.every((f) => f.viewBox === '0 0 64 64' && JSON.stringify(f.svgBox) === '[17,17]'))
  await shot(page, '01-migration-bots-light.png')

  // ---------------------------------------------------------------- Scene 2 ---
  // Post in Launch Room so reply heads (18px) exist for the edit/sync check.
  await api.ok('POST', `/v1/groups/${launchRoomId}/posts`, { text: 'Please check the release notes.' })
  const repliesReady = await waitFor(page, 'group replies completed', async () => {
    const snap = await api.call('GET', `/v1/groups/${launchRoomId}`)
    const turns = snap.body?.group?.posts?.[0]?.turns ?? []
    return turns.length >= 3 && turns.every((turn) => turn.status === 'completed') ? turns : null
  }, { timeout: 30000, interval: 750 })
  log(`group replies completed: ${repliesReady.map((t) => `${t.memberName}:${t.status}:${short(t.replyText ?? '', 40)}`).join(' | ')}`)

  await groupRow(page, 'Launch Room').click()
  await waitFor(page, 'reply head Nova before edit', async () => {
    const head = page.locator('article[aria-label="Reply from Nova"] .group-reply-head .bot-avatar').first()
    if ((await head.count()) === 0) return null
    const info = await head.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const svg = el.querySelector('svg')
      return {
        sprite: el.getAttribute('data-sprite'),
        accent: el.getAttribute('data-accent'),
        variant: el.getAttribute('data-variant'),
        box: [Math.round(rect.width), Math.round(rect.height)],
        viewBox: svg?.getAttribute('viewBox') ?? null,
      }
    })
    return info.sprite === 'glob' ? info : null
  }, { timeout: 20000 })
  const headBefore = await page.locator('article[aria-label="Reply from Nova"] .group-reply-head .bot-avatar').first().evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      sprite: el.getAttribute('data-sprite'),
      accent: el.getAttribute('data-accent'),
      variant: el.getAttribute('data-variant'),
      box: [Math.round(rect.width), Math.round(rect.height)],
      svgBox: (() => { const r = el.querySelector('svg')?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null })(),
    }
  })
  check('reply-head-before-edit', 'reply head 18px compact', 'Nova reply head renders 18px compact glob/plum sprite before edit', headBefore,
    headBefore.sprite === 'glob' && headBefore.accent === 'plum' && headBefore.variant === 'compact'
      && JSON.stringify(headBefore.box) === '[18,18]' && JSON.stringify(headBefore.svgBox) === '[18,18]')

  await setCaption(
    page,
    '场景 2',
    '编辑 Bot：单一平面 Sprite Picker（112px 全尺寸预览 + 12 精灵网格 + 6 强调色）',
    '合并后保留 v0.102.0 Settings 字段（Harness/Permission/Provider）；方向键可选精灵；At sign + Rosewood 保存后同步侧栏 28px / 回复头 18px / 群组 17px',
  )
  await openBotSettingsUI(page, 'Nova')
  await page.waitForTimeout(900)
  const picker = page.locator('section[aria-label="Bot settings"] .bot-avatar-picker').first()
  const pickerInfo = await picker.evaluate((el) => {
    const preview = el.querySelector('.bot-avatar-picker-preview-art')
    const previewRect = preview?.getBoundingClientRect()
    const previewSvg = preview?.querySelector('svg')
    const spriteGroup = el.querySelector('[role="radiogroup"][aria-label="Avatar sprite"]')
    const accentGroup = el.querySelector('[role="radiogroup"][aria-label="Avatar accent"]')
    const checked = el.querySelector('[role="radio"][aria-checked="true"]')
    return {
      preview: {
        sprite: preview?.getAttribute('data-sprite'),
        accent: preview?.getAttribute('data-accent'),
        variant: preview?.getAttribute('data-variant'),
        box: previewRect ? [Math.round(previewRect.width), Math.round(previewRect.height)] : null,
        viewBox: previewSvg?.getAttribute('viewBox') ?? null,
        eyes: preview?.querySelectorAll('.bot-sprite-eye').length ?? 0,
      },
      spriteRadios: spriteGroup ? spriteGroup.querySelectorAll('[role="radio"]').length : 0,
      accentRadios: accentGroup ? accentGroup.querySelectorAll('[role="radio"]').length : 0,
      spriteLabels: spriteGroup ? Array.from(spriteGroup.querySelectorAll('[role="radio"]')).map((b) => b.getAttribute('aria-label')) : [],
      accentLabels: accentGroup ? Array.from(accentGroup.querySelectorAll('[role="radio"]')).map((b) => b.getAttribute('aria-label')) : [],
      checkedLabel: checked?.getAttribute('aria-label') ?? null,
      nestedDialogs: el.querySelectorAll('[role="dialog"], [role="listbox"]').length,
    }
  })
  check('picker-flat-single-layer', 'picker flat single layer', 'Bot settings picker is one flat layer: 112px full preview, 12 sprite radios, 6 accent radios, no nested dialog/listbox', pickerInfo,
    JSON.stringify(pickerInfo.preview.box) === '[112,112]' && pickerInfo.preview.variant === 'full'
      && pickerInfo.preview.viewBox === '0 0 128 128' && pickerInfo.preview.eyes === 2
      && pickerInfo.spriteRadios === 12 && pickerInfo.accentRadios === 6
      && pickerInfo.spriteLabels.includes('At sign') && pickerInfo.accentLabels.includes('Rosewood')
      && pickerInfo.checkedLabel === 'Glob' && pickerInfo.nestedDialogs === 0)
  await shot(page, '02-picker-light.png')

  // Keyboard: focus checked Glob, ArrowRight -> Tilde; Home/End spot check optional.
  const globRadio = picker.getByRole('radio', { name: 'Glob', exact: true })
  await globRadio.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(650)
  const afterArrow = await picker.evaluate((el) => ({
    sprite: el.querySelector('.bot-avatar-picker-preview-art')?.getAttribute('data-sprite'),
    checked: el.querySelector('[role="radiogroup"][aria-label="Avatar sprite"] [role="radio"][aria-checked="true"]')?.getAttribute('aria-label'),
    focused: document.activeElement?.getAttribute('aria-label') ?? null,
  }))
  check('picker-keyboard', 'picker accessible keyboard', 'ArrowRight on the sprite radiogroup moves selection Glob -> Tilde and keeps focus on the radio', afterArrow,
    afterArrow.sprite === 'tilde' && afterArrow.checked === 'Tilde' && afterArrow.focused === 'Tilde')
  await picker.getByRole('radio', { name: 'At sign', exact: true }).click()
  await page.waitForTimeout(450)
  await picker.getByRole('radio', { name: 'Rosewood', exact: true }).click()
  await page.waitForTimeout(1000)
  const previewAfterPick = await picker.evaluate((el) => ({
    sprite: el.querySelector('.bot-avatar-picker-preview-art')?.getAttribute('data-sprite'),
    accent: el.querySelector('.bot-avatar-picker-preview-art')?.getAttribute('data-accent'),
  }))
  check('picker-select', 'picker select', 'selecting At sign + Rosewood updates the 112px preview', previewAfterPick,
    previewAfterPick.sprite === 'at' && previewAfterPick.accent === 'rosewood')

  await setCaption(
    page,
    '场景 2 · 保存',
    '保存后同步：侧栏 28px、群组 17px 成员面、群组头部 22px、回复头 18px 全部更新',
    'PATCH /bots 更新身份；API 同步群成员与历史回合；无需重开对话',
  )
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  await page.getByText('Saved.', { exact: true }).waitFor({ state: 'visible', timeout: 10000 })
  const novaRow = await waitRow(page, 'Nova', false, (r) => r.sprite === 'at' && r.accent === 'rosewood', 'Nova sidebar row updated after save')
  check('save-sidebar-28', 'save updates sidebar 28px', 'after Save changes Nova sidebar row shows 28px compact at/rosewood', novaRow,
    novaRow.sprite === 'at' && novaRow.accent === 'rosewood' && novaRow.variant === 'compact' && JSON.stringify(novaRow.avatarBox) === '[28,28]')
  const launchGroupAfterEdit = await waitRow(page, 'Launch Room', true, (r) => r.faces.some((f) => f.sprite === 'at' && f.accent === 'rosewood'), 'group sidebar faces updated')
  check('save-group-17', 'save updates group mark 17px faces', 'group row faces update to at/rosewood for Nova (17px art in 19px pill)', launchGroupAfterEdit.faces,
    launchGroupAfterEdit.faces.some((f) => f.sprite === 'at' && f.accent === 'rosewood' && JSON.stringify(f.svgBox) === '[17,17]'))
  // Return to the group view to verify reply head + header mark after the save.
  await groupRow(page, 'Launch Room').click()
  await page.waitForTimeout(1000)
  const headAfter = await waitFor(page, 'reply head Nova after save', async () => {
    const locator = page.locator('article[aria-label="Reply from Nova"] .group-reply-head .bot-avatar').first()
    if ((await locator.count()) === 0) return null
    const info = await locator.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return {
        sprite: el.getAttribute('data-sprite'),
        accent: el.getAttribute('data-accent'),
        variant: el.getAttribute('data-variant'),
        box: [Math.round(rect.width), Math.round(rect.height)],
        svgBox: (() => { const r = el.querySelector('svg')?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null })(),
      }
    })
    return info.sprite === 'at' ? info : null
  }, { timeout: 15000 })
  check('save-reply-head-18', 'save updates reply head 18px', 'Nova reply head updates to 18px compact at/rosewood', headAfter,
    headAfter.sprite === 'at' && headAfter.accent === 'rosewood' && headAfter.variant === 'compact'
      && JSON.stringify(headAfter.box) === '[18,18]' && JSON.stringify(headAfter.svgBox) === '[18,18]')
  const headerFaces = await page.evaluate(() => {
    const header = document.querySelector('.group-faces-lg')
    if (!header) return null
    const face = Array.from(header.querySelectorAll('.group-faces-avatar')).map((el) => {
      const rect = el.getBoundingClientRect()
      const svgRect = el.querySelector('svg')?.getBoundingClientRect()
      return {
        sprite: el.getAttribute('data-sprite'),
        accent: el.getAttribute('data-accent'),
        box: [Math.round(rect.width), Math.round(rect.height)],
        svgBox: svgRect ? [Math.round(svgRect.width), Math.round(svgRect.height)] : null,
      }
    })
    return { braces: header.querySelectorAll('.group-faces-brace').length, faces: face }
  })
  check('group-header-22', 'group header mark 22px', 'group workspace header renders large { } mark with 22px member art in 24px pills and updated Nova face', headerFaces,
    headerFaces?.braces === 2 && headerFaces.faces.some((f) => f.sprite === 'at' && f.accent === 'rosewood' && JSON.stringify(f.svgBox) === '[22,22]' && JSON.stringify(f.box) === '[24,24]'))
  const novaApiAfter = (await api.ok('GET', `/v1/hosts/${hostId}/bots/${seededBots.Nova.id}`)).bot
  check('save-api-persisted', 'save updates API identity', 'API returns Nova persisted sprite at/rosewood with legacy mirror', { sprite: novaApiAfter.avatarSprite, accent: novaApiAfter.avatarAccent, shape: novaApiAfter.avatarShape, color: novaApiAfter.avatarColor },
    novaApiAfter.avatarSprite === 'at' && novaApiAfter.avatarAccent === 'rosewood' && novaApiAfter.avatarShape !== '' && novaApiAfter.avatarColor !== '')
  // Merged master v0.103.0 Group Chat UI: Items / Members / Files panels and
  // the Members panel's compact 24px member sprites stay wired to the identity.
  const groupTabs = await page.evaluate(() => ({
    items: document.querySelectorAll('[aria-label="Items panel"]').length,
    members: document.querySelectorAll('[aria-label="Members panel"]').length,
    files: document.querySelectorAll('[aria-label="Files panel"]').length,
  }))
  check('group-chat-ui-tabs', 'merged Group Chat UI retained', 'Group workspace keeps v0.103.0 Group Chat panels (Items / Members / Files) alongside bot identity', groupTabs,
    groupTabs.items > 0 && groupTabs.members > 0 && groupTabs.files > 0)
  await page.locator('[aria-label="Members panel"]').first().click()
  await page.locator('[aria-label="Room members"]').waitFor({ state: 'visible', timeout: 8000 })
  const memberPanel = await waitFor(page, 'members panel Nova identity', async () => {
    const row = page.locator('[aria-label="Room members"] .group-member-row[aria-label^="Nova,"]').first()
    if ((await row.count()) === 0) return null
    const info = await row.evaluate((el) => {
      const avatar = el.querySelector('.bot-avatar')
      const rect = avatar?.getBoundingClientRect()
      const svgRect = avatar?.querySelector('svg')?.getBoundingClientRect()
      return {
        ariaLabel: el.getAttribute('aria-label'),
        sprite: avatar?.getAttribute('data-sprite'),
        accent: avatar?.getAttribute('data-accent'),
        variant: avatar?.getAttribute('data-variant'),
        box: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
        svgBox: svgRect ? [Math.round(svgRect.width), Math.round(svgRect.height)] : null,
      }
    })
    return info.sprite === 'at' && info.accent === 'rosewood' ? info : null
  }, { timeout: 12000 })
  check('group-members-panel-24', 'merged Group Chat Members panel identity', 'Group Chat Members panel keeps 24px compact member sprites and shows Nova updated to at/rosewood', memberPanel,
    memberPanel.sprite === 'at' && memberPanel.accent === 'rosewood' && memberPanel.variant === 'compact'
      && JSON.stringify(memberPanel.box) === '[24,24]' && JSON.stringify(memberPanel.svgBox) === '[24,24]')
  await shot(page, '03b-group-members-light.png')
  await page.locator('[aria-label="Items panel"]').first().click()
  await page.waitForTimeout(400)
  await shot(page, '03-saved-sync-group-light.png')

  // ---------------------------------------------------------------- Scene 3 ---
  await setCaption(
    page,
    '场景 3',
    '新建 Bot：输入名称后自动建议默认精灵，可手动覆盖为 Percent / Slate；创建后直接进入列表',
    '同一 BotAvatarPicker 复用于 New Bot；提交写入 sprite/accent（并兼容旧 shape/color 镜像）',
  )
  await page.locator('button[aria-label="New bot"]').click()
  const newBotDialog = page.getByRole('dialog')
  await newBotDialog.waitFor({ state: 'visible', timeout: 8000 })
  await newBotDialog.getByRole('heading', { name: 'New bot', exact: true }).waitFor({ timeout: 5000 })
  await newBotDialog.getByPlaceholder('e.g. Nova').fill('Relay')
  await newBotDialog.getByPlaceholder('e.g. Chief of Staff').fill('Builder')
  await page.waitForTimeout(500)
  const suggested = await newBotDialog.locator('.bot-avatar-picker-preview-art').evaluate((el) => ({
    sprite: el.getAttribute('data-sprite'),
    accent: el.getAttribute('data-accent'),
  }))
  log(`new bot auto-suggested sprite=${suggested.sprite}/${suggested.accent}`)
  const harnessSelect = newBotDialog.locator('select:has(option[value="pi"])').first()
  await harnessSelect.selectOption('pi')
  await page.waitForTimeout(300)
  await newBotDialog.getByRole('radio', { name: 'Percent', exact: true }).click()
  await newBotDialog.getByRole('radio', { name: 'Slate', exact: true }).click()
  await page.waitForTimeout(250)
  const newBotPreview = await newBotDialog.locator('.bot-avatar-picker-preview-art').evaluate((el) => ({
    sprite: el.getAttribute('data-sprite'),
    accent: el.getAttribute('data-accent'),
    spriteRadios: el.closest('.bot-avatar-picker')?.querySelectorAll('[role="radiogroup"][aria-label="Avatar sprite"] [role="radio"]').length ?? 0,
    nestedDialogs: el.closest('.bot-avatar-picker')?.querySelectorAll('[role="dialog"], [role="listbox"]').length ?? 0,
  }))
  check('newbot-picker', 'New Bot picker', 'New Bot dialog reuses the flat picker (12 radios, no nested dialog) and shows Percent/Slate after override', { suggested, newBotPreview },
    newBotPreview.sprite === 'percent' && newBotPreview.accent === 'slate' && newBotPreview.spriteRadios === 12 && newBotPreview.nestedDialogs === 0 && suggested.sprite !== '')
  await page.waitForTimeout(700)
  await shot(page, '04-new-bot-picker-light.png')
  await newBotDialog.getByRole('button', { name: 'Create bot', exact: true }).click()
  await newBotDialog.waitFor({ state: 'detached', timeout: 15000 })
  const relayRow = await waitRow(page, 'Relay', false, (r) => r.sprite === 'percent' && r.accent === 'slate', 'Relay sidebar row after create', 20000)
  check('newbot-created', 'New Bot created with picked sprite', 'Relay appears in sidebar as 28px compact percent/slate', relayRow,
    relayRow.sprite === 'percent' && relayRow.accent === 'slate' && JSON.stringify(relayRow.avatarBox) === '[28,28]')
  const relayApi = (await api.ok('GET', `/v1/hosts/${hostId}/bots`)).bots.find((bot) => bot.name === 'Relay')
  check('newbot-api', 'New Bot stores sprite', 'API stores Relay avatarSprite=percent/avatarAccent=slate', relayApi && { id: relayApi.id, sprite: relayApi.avatarSprite, accent: relayApi.avatarAccent },
    relayApi?.avatarSprite === 'percent' && relayApi?.avatarAccent === 'slate')

  // Server default for a new bot created by an old client (no avatar fields).
  const beacon = (await api.ok('POST', `/v1/hosts/${hostId}/bots`, { name: 'Beacon', role: 'Reviewer', harness: 'pi', permissionMode: 'full-access' })).bot
  log(`new bot default via API: Beacon id=${beacon.id} sprite=${beacon.avatarSprite}/${beacon.avatarAccent}`)
  check('newbot-default', 'new bot stable default sprite', 'old-client create without avatar fields gets a deterministic default sprite/accent from the server', { id: beacon.id, sprite: beacon.avatarSprite, accent: beacon.avatarAccent },
    typeof beacon.avatarSprite === 'string' && beacon.avatarSprite !== '' && typeof beacon.avatarAccent === 'string' && beacon.avatarAccent !== '')

  await setCaption(
    page,
    '场景 3b',
    '群组标识：{ } 花括号框住最多 3 个紧凑精灵 + 等宽 +N；支持 0 / 1 / 2 / 3 / 5+ 成员',
    '基于 v0.103.0 单一 Group = 单一 Chat 结构；新建群组与 Manage members 增删成员后，侧栏行与头部（22px）实时同步',
  )
  await page.locator('button[aria-label="New group chat"]').click()
  const newGroupDialog = page.getByRole('dialog')
  await newGroupDialog.waitFor({ state: 'visible', timeout: 8000 })
  await newGroupDialog.getByRole('heading', { name: 'New group', exact: true }).waitFor({ timeout: 5000 })
  await newGroupDialog.getByPlaceholder('Name your group').fill('Pair Room')
  await setMemberChecked(newGroupDialog, 'Kestrel', true)
  await setMemberChecked(newGroupDialog, 'Cinder', true)
  await newGroupDialog.getByRole('button', { name: 'Create group', exact: true }).click()
  await newGroupDialog.waitFor({ state: 'detached', timeout: 20000 })
  const pairRow = await waitRow(page, 'Pair Room', true, (r) => r.faceCount === 2, 'Pair Room row with 2 faces', 20000)
  check('group-pair-2', 'group mark 2 members', 'New group via UI creates Pair Room with { } + 2 faces', pairRow,
    pairRow.braces === 2 && pairRow.faceCount === 2 && pairRow.more === null)

  // Add members to Launch Room: 3 -> 4 (+1) -> 5 (+2), then down to 1, then back to 3.
  let dialog = await openMembersUI(page, 'Launch Room')
  await setMemberChecked(dialog, 'Kestrel', true)
  await applyMembers(page, dialog)
  const room4 = await waitRow(page, 'Launch Room', true, (r) => r.faceCount === 3 && r.more === '+1', 'Launch Room 4 members (+1)', 20000)
  check('group-4-plus1', 'group mark 4 members', 'adding a 4th member shows 3 faces + mono +1', room4, room4.braces === 2 && room4.faceCount === 3 && room4.more === '+1')

  dialog = await openMembersUI(page, 'Launch Room')
  await setMemberChecked(dialog, 'Cinder', true)
  await applyMembers(page, dialog)
  const room5 = await waitRow(page, 'Launch Room', true, (r) => r.faceCount === 3 && r.more === '+2', 'Launch Room 5 members (+2)', 20000)
  check('group-5-plus2', 'group mark 5+ members', 'adding a 5th member shows 3 faces + mono +2', room5, room5.braces === 2 && room5.faceCount === 3 && room5.more === '+2')
  await shot(page, '05-group-plus2-light.png')

  dialog = await openMembersUI(page, 'Launch Room')
  await setMemberChecked(dialog, 'Kestrel', false)
  await setMemberChecked(dialog, 'Cinder', false)
  await setMemberChecked(dialog, 'Scout', false)
  await setMemberChecked(dialog, 'Forge', false)
  await applyMembers(page, dialog)
  const room1 = await waitRow(page, 'Launch Room', true, (r) => r.faceCount === 1 && r.more === null, 'Launch Room 1 member', 20000)
  check('group-1', 'group mark 1 member', 'removing members down to 1 shows { } + one face, no +N', room1, room1.braces === 2 && room1.faceCount === 1 && room1.more === null)
  await shot(page, '06-group-one-light.png')

  dialog = await openMembersUI(page, 'Launch Room')
  await setMemberChecked(dialog, 'Scout', true)
  await setMemberChecked(dialog, 'Forge', true)
  await applyMembers(page, dialog)
  const room3 = await waitRow(page, 'Launch Room', true, (r) => r.faceCount === 3 && r.more === null, 'Launch Room back to 3', 20000)
  check('group-3', 'group mark 3 members', 'restoring members to 3 shows 3 faces and no +N', room3, room3.braces === 2 && room3.faceCount === 3 && room3.more === null)

  // Empty room (0 members) and 5-member crew room via API to show every mark state.
  const emptyRoom = await api.ok('POST', `/v1/hosts/${hostId}/groups`, { name: 'Empty Room', members: [] })
  const crewMembers = ['Yancy', 'Scout', 'Nova', 'Forge', 'Verity'].map((name) => ({ hostId, botId: seededBots[name].id }))
  const crewRoom = await api.ok('POST', `/v1/hosts/${hostId}/groups`, { name: 'Crew Room', members: crewMembers, replyMode: { kind: 'all' } })
  log(`created Empty Room=${emptyRoom.group.id} and Crew Room=${crewRoom.group.id}`)
  const emptyRow = await waitRow(page, 'Empty Room', true, (r) => r.isGroup, 'Empty Room row', 20000)
  check('group-0', 'group mark 0 members', '0-member room renders empty braces { } with is-empty class and no faces/+N', emptyRow,
    emptyRow.braces === 2 && emptyRow.faceCount === 0 && emptyRow.more === null && emptyRow.groupEmpty)
  const crewRow = await waitRow(page, 'Crew Room', true, (r) => r.faceCount === 3 && r.more === '+2', 'Crew Room 5 members', 20000)
  check('group-5-api', 'group mark 5 members', '5-member Crew Room renders 3 faces + +2', crewRow, crewRow.braces === 2 && crewRow.faceCount === 3 && crewRow.more === '+2')
  const soloRoom = await api.ok('POST', `/v1/hosts/${hostId}/groups`, { name: 'Solo Room', members: [{ hostId, botId: seededBots.Yancy.id }] })
  log(`created Solo Room=${soloRoom.group.id}`)
  const soloRow = await waitRow(page, 'Solo Room', true, (r) => r.faceCount === 1, 'Solo Room 1 member', 20000)
  check('group-1-api', 'group mark 1 member', '1-member Solo Room renders { } + one face', soloRow, soloRow.braces === 2 && soloRow.faceCount === 1 && soloRow.more === null)
  await groupRow(page, 'Launch Room').click()
  await groupRow(page, 'Solo Room').scrollIntoViewIfNeeded()
  await page.waitForTimeout(600)
  await shot(page, '07-group-states-light.png')

  // ---------------------------------------------------------------- Scene 4 ---
  await botRow(page, 'Yancy').scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  await setCaption(
    page,
    '场景 4',
    '状态与身份解耦：Working / Needs you / Idle / Stopped 只由状态点 + 文案表达',
    'Stopped 头像保持 100% 不透明、不加灰；不再有 is-stopped / 眼睛变形 / 状态类；眼睛仅保留细微眨眼',
  )
  async function ensureHome(botId) {
    const chats = (await api.ok('GET', `/v1/hosts/${hostId}/bots/${botId}/chats`)).sessions ?? []
    const home = chats.find((session) => session.botHome === true)
    if (home === undefined) {
      const created = await api.ok('POST', `/v1/hosts/${hostId}/bots/${botId}/chats/home`)
      return created.session
    }
    if (home.state !== 'live') {
      const resumed = await api.ok('POST', `/v1/hosts/${hostId}/sessions/${home.id}/resume`, {})
      return resumed.session ?? home
    }
    return home
  }
  const homeNova = await ensureHome(seededBots.Nova.id)
  const homeScout = await ensureHome(seededBots.Scout.id)
  const homeVerity = await ensureHome(seededBots.Verity.id)
  const homeYancy = await ensureHome(seededBots.Yancy.id)
  const homeForge = await ensureHome(seededBots.Forge.id)
  log(`home chats: Nova=${homeNova.id} Scout=${homeScout.id} Verity=${homeVerity.id} Yancy=${homeYancy.id} Forge=${homeForge.id}`)
  // Forge: stop -> Stopped.
  await api.ok('POST', `/v1/hosts/${hostId}/sessions/${homeForge.id}/stop`, {})
  // Nova: quick completed turn -> Idle.
  await api.ok('POST', `/v1/hosts/${hostId}/sessions/${homeNova.id}/prompt`, { text: 'Status check: reply briefly.', attachments: [] })
  // Scout: hold -> Working.
  await api.ok('POST', `/v1/hosts/${hostId}/sessions/${homeScout.id}/prompt`, { text: '[[hold]] Draft the release notes.', attachments: [] })
  // Verity: permission confirm -> Needs you.
  await api.ok('POST', `/v1/hosts/${hostId}/sessions/${homeVerity.id}/prompt`, { text: '[[needs]] Run the checkout tests.', attachments: [] })
  // Yancy: work ~6s -> Working then Idle (shows transition).
  await api.ok('POST', `/v1/hosts/${hostId}/sessions/${homeYancy.id}/prompt`, { text: '[[work]] Sync the release notes.', attachments: [] })

  const novaIdle = await waitRow(page, 'Nova', false, (r) => r.status === 'Idle', 'Nova Idle', 25000)
  const scoutWorking = await waitRow(page, 'Scout', false, (r) => r.status === 'Working', 'Scout Working', 25000)
  const verityNeeds = await waitRow(page, 'Verity', false, (r) => r.status === 'Needs you', 'Verity Needs you', 30000)
  const forgeStopped = await waitRow(page, 'Forge', false, (r) => r.status === 'Stopped', 'Forge Stopped', 25000)
  const yancyIdle = await waitRow(page, 'Yancy', false, (r) => r.status === 'Idle', 'Yancy Idle after work', 30000)
  check('status-idle', 'statuses Idle', 'Nova is Idle after a completed turn', novaIdle, novaIdle.status === 'Idle' && novaIdle.activity === 'idle' && novaIdle.dotTone === 'success')
  check('status-working', 'statuses Working', 'Scout is Working while the fake harness holds the turn', scoutWorking, scoutWorking.status === 'Working' && scoutWorking.activity === 'working' && scoutWorking.dotTone === 'info')
  check('status-needs', 'statuses Needs you', 'Verity is Needs you while a permission request is pending', verityNeeds, verityNeeds.status === 'Needs you' && verityNeeds.activity === 'needs' && verityNeeds.dotTone === 'warning')
  check('status-stopped', 'statuses Stopped', 'Forge is Stopped after stopping its home chat', forgeStopped, forgeStopped.status === 'Stopped' && forgeStopped.activity === 'stopped')
  check('stopped-crisp', 'stopped avatar 100% readable', 'Stopped Forge sprite has opacity 1, no filter/transform, no is-stopped/state classes, two capsule eyes', forgeStopped,
    forgeStopped.opacity === '1' && forgeStopped.filter === 'none' && forgeStopped.stateClassCount === 0
      && forgeStopped.eyeCount === 2 && forgeStopped.sprite === 'hash' && forgeStopped.accent === 'terracotta')
  const stoppedCount = await page.locator('.is-stopped').count()
  check('no-is-stopped', 'no .is-stopped fade', 'document contains no .is-stopped element', { count: stoppedCount }, stoppedCount === 0)
  check('status-yancy-idle', 'statuses Idle transition', 'Yancy work turn completed back to Idle', yancyIdle, yancyIdle.status === 'Idle')
  await shot(page, '08-statuses-light.png')

  // Open Verity to show the pending permission request and the 24px workspace header sprite.
  await botRow(page, 'Verity').click()
  await page.getByText(/Run command\?|Run the checkout tests\?/).first().waitFor({ state: 'visible', timeout: 20000 })
  const verityHeader = await page.evaluate(() => {
    const section = document.querySelector('section[aria-label="Bot workspace"]')
    const avatar = section?.querySelector('.bot-avatar')
    const rect = avatar?.getBoundingClientRect()
    const svg = avatar?.querySelector('svg')
    return {
      sprite: avatar?.getAttribute('data-sprite'),
      accent: avatar?.getAttribute('data-accent'),
      variant: avatar?.getAttribute('data-variant'),
      box: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
      viewBox: svg?.getAttribute('viewBox') ?? null,
    }
  })
  check('workspace-header-24', 'workspace header compact sprite', 'Bot workspace header shows 24px compact Verity sprite (cursor/rosewood) next to the needs-you permission request', verityHeader,
    verityHeader.sprite === 'cursor' && verityHeader.accent === 'rosewood' && verityHeader.variant === 'compact'
      && JSON.stringify(verityHeader.box) === '[24,24]' && verityHeader.viewBox === '0 0 64 64')
  await shot(page, '09-needs-you-light.png')

  // Motion: eye blink only, disabled by Settings -> Reduce motion (data-motion=reduced).
  const blinkBefore = await page.evaluate(() => {
    const eye = document.querySelector('.bot-sprite-eye')
    return eye ? { animationName: getComputedStyle(eye).animationName, duration: getComputedStyle(eye).animationDuration } : null
  })
  await toggleSettingsGear(page)
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor({ timeout: 8000 })
  await page.getByRole('button', { name: 'Reduce motion', exact: true }).click()
  await waitFor(page, 'data-motion reduced', async () => (await page.evaluate(() => document.documentElement.dataset.motion)) === 'reduced', { timeout: 5000 })
  const blinkReduced = await page.evaluate(() => {
    const eye = document.querySelector('.bot-sprite-eye')
    return eye ? { animationName: getComputedStyle(eye).animationName } : null
  })
  await page.getByRole('button', { name: 'Full animations', exact: true }).click()
  await waitFor(page, 'data-motion full', async () => (await page.evaluate(() => document.documentElement.dataset.motion)) === 'full', { timeout: 5000 })
  const blinkFull = await page.evaluate(() => {
    const eye = document.querySelector('.bot-sprite-eye')
    return eye ? { animationName: getComputedStyle(eye).animationName, duration: getComputedStyle(eye).animationDuration } : null
  })
  await toggleSettingsGear(page)
  await waitFor(page, 'settings closed after motion', async () => !(await settingsOpen(page)), { timeout: 5000 })
  check('eyes-blink', 'eyes subtle blink', 'capsule eyes use the subtle bot-sprite-blink animation (5.8s) and stop under reduced motion', { blinkBefore, blinkReduced, blinkFull },
    blinkBefore?.animationName === 'bot-sprite-blink' && blinkBefore?.duration === '5.8s'
      && blinkReduced?.animationName === 'none' && blinkFull?.animationName === 'bot-sprite-blink')

  // ---------------------------------------------------------------- Scene 5 ---
  await setCaption(
    page,
    '场景 5',
    '层级：Prompt Sprite（Bot）不抢过 Claude / Codex / Antigravity 的 harness 标记',
    '哑光墨线 + 单一强调色 + 双胶囊眼、无光晕；在 light 与 dark 下均安静于全彩 harness 标记（同屏 24px/28px）',
  )
  const repo = (await api.ok('POST', `/v1/hosts/${hostId}/repos`, { path: REPO_DIR })).repo
  const worktrees = (await api.ok('GET', `/v1/hosts/${hostId}/repos/${repo.id}/worktrees`)).worktrees
  const worktreeId = worktrees.find((entry) => entry.kind === 'primary')?.id ?? worktrees[0].id
  const sessionSpecs = [
    { harness: 'claude', title: 'Refactor login flow' },
    { harness: 'codex', title: 'Fix checkout tests' },
    { harness: 'antigravity', title: 'Review release notes' },
  ]
  const harnessSessions = []
  for (const spec of sessionSpecs) {
    const created = await api.ok('POST', `/v1/hosts/${hostId}/worktrees/${worktreeId}/sessions`, {
      harness: spec.harness,
      kind: 'chat',
      title: spec.title,
    }, 20000)
    harnessSessions.push(created.session)
    log(`harness session ${spec.harness}: id=${created.session.id} state=${created.session.state}`)
  }
  // Expand repo tree and worktree to show the 3 harness marks.
  await waitFor(page, 'repo tree row visible', async () => (await page.getByText(repoName, { exact: true }).count()) > 0, { timeout: 15000 })
  await page.getByText(repoName, { exact: true }).first().click()
  await page.waitForTimeout(800)
  await waitFor(page, 'worktree row visible', async () => (await page.getByText(repoBranch, { exact: true }).count()) > 0, { timeout: 10000 })
  await page.getByText(repoBranch, { exact: true }).first().click()
  await page.waitForTimeout(1200)
  await waitFor(page, 'harness session rows visible', async () => {
    const count = await page.getByText('Refactor login flow', { exact: true }).count()
    return count > 0
  }, { timeout: 15000 })
  const harnessMarks = []
  for (const spec of sessionSpecs) {
    const mark = await page.getByText(spec.title, { exact: true }).first().evaluate((el) => {
      let node = el
      for (let depth = 0; depth < 7 && node; depth += 1) {
        const shell = node.querySelector?.('[role="img"]')
        if (shell) {
          const rect = shell.getBoundingClientRect()
          const svg = shell.querySelector('svg')
          const svgRect = svg?.getBoundingClientRect()
          return {
            label: shell.getAttribute('aria-label'),
            viewBox: svg?.getAttribute('viewBox') ?? null,
            box: [Math.round(rect.width), Math.round(rect.height)],
            markBox: svgRect ? [Math.round(svgRect.width), Math.round(svgRect.height)] : null,
          }
        }
        node = node.parentElement
      }
      return null
    })
    harnessMarks.push({ ...spec, mark })
  }
  const harnessExpect = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
  check('harness-marks', 'harness marks present', 'real Electron tree shows Claude, Codex and Antigravity 24px harness mark tiles next to the Bot list', harnessMarks,
    harnessMarks.every((entry) => entry.mark && JSON.stringify(entry.mark.box) === '[24,24]' && entry.mark.label === harnessExpect[entry.harness]))
  await groupRow(page, 'Launch Room').click()
  await page.waitForTimeout(1800)
  const crops = await captureCrops(page, ['Yancy', 'Scout', 'Nova', 'Forge', 'Verity'], sessionSpecs.map((spec) => spec.title))
  writeFileSync(join(RAW, 'crops.json'), JSON.stringify(crops, null, 2))
  log(`crops: sidebar=${JSON.stringify(crops.sidebar)} bots=${crops.bots.length} harness=${crops.harness.length}`)
  await shot(page, '10-harness-light.png')

  await setTheme(page, 'Dark')
  await page.waitForTimeout(1200)
  await shot(page, '11-harness-dark.png')

  await openBotSettingsUI(page, 'Nova')
  await page.waitForTimeout(800)
  await shot(page, '12-picker-dark.png')
  const darkPicker = await page.locator('section[aria-label="Bot settings"] .bot-avatar-picker').first().evaluate((el) => {
    const preview = el.querySelector('.bot-avatar-picker-preview-art')
    return {
      previewSprite: preview?.getAttribute('data-sprite'),
      previewAccent: preview?.getAttribute('data-accent'),
      spriteRadios: el.querySelectorAll('[role="radiogroup"][aria-label="Avatar sprite"] [role="radio"]').length,
      accentRadios: el.querySelectorAll('[role="radiogroup"][aria-label="Avatar accent"] [role="radio"]').length,
      theme: document.documentElement.dataset.theme,
    }
  })
  check('picker-dark', 'picker in dark', 'settings picker renders in dark theme with the same flat single-layer controls', darkPicker,
    darkPicker.previewSprite === 'at' && darkPicker.previewAccent === 'rosewood' && darkPicker.spriteRadios === 12 && darkPicker.accentRadios === 6 && darkPicker.theme === 'dark')
  await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
  await waitFor(page, 'left bot settings', async () => (await page.locator('section[aria-label="Bot settings"]').count()) === 0, { timeout: 8000 })
  await setTheme(page, 'Light')
  await page.waitForTimeout(800)

  // ---------------------------------------------------------------- Scene 6 ---
  // v0.102.0 Harness Switch + v0.103.0 Group Chat: edit Beacon (harness +
  // identity), confirm the switch dialog, verify the new Codex Home chat and
  // that the identity lands in the sidebar row, settings header and a room face.
  const switchRoom = await api.ok('POST', `/v1/hosts/${hostId}/groups`, {
    name: 'Switch Room',
    members: [{ hostId, botId: beacon.id }],
  })
  const switchRoomId = switchRoom.group.id
  const switchInitial = await waitRow(page, 'Switch Room', true,
    (r) => r.faceCount === 1 && r.faces[0]?.sprite === beacon.avatarSprite && r.faces[0]?.accent === beacon.avatarAccent,
    'Switch Room initial face')
  check('switch-room-before', 'harness switch room before', 'Switch Room renders Beacon face from its current identity before the switch', { beacon: { sprite: beacon.avatarSprite, accent: beacon.avatarAccent }, face: switchInitial.faces[0] },
    switchInitial.faceCount === 1 && switchInitial.faces[0]?.sprite === beacon.avatarSprite && switchInitial.faces[0]?.accent === beacon.avatarAccent)
  await ensureHome(beacon.id)
  await page.waitForTimeout(500)
  await setCaption(
    page,
    '场景 6',
    'Harness Switch（v0.102.0）与 Group Chat 合并：切换 Agent + 修改精灵 → 确认弹窗 → 新 Home Chat',
    '保留 Provider 校验 / 确认弹窗 / Start fresh；确认后身份写入、44px 设置头、28px 侧栏行、群成员面同步更新',
  )
  await openBotSettingsUI(page, 'Beacon')
  await page.waitForTimeout(800)
  const settingsSection = page.locator('section[aria-label="Bot settings"]')
  const settingsFields = await settingsSection.evaluate((el) => {
    const text = el.textContent ?? ''
    return {
      harness: text.includes('Harness'),
      permissionMode: text.includes('Permission mode'),
      provider: text.includes('Provider'),
      model: text.includes('Model'),
      coordinator: text.includes('Coordinator approvals'),
      hasPicker: el.querySelector('.bot-avatar-picker') !== null,
    }
  })
  check('settings-harness-fields', 'merged Bot Settings layout retained', 'Bot Settings keeps v0.102.0 harness switch fields (Harness/Permission/Provider/Model/approvals) alongside the sprite picker', settingsFields,
    settingsFields.harness && settingsFields.permissionMode && settingsFields.provider && settingsFields.model && settingsFields.coordinator && settingsFields.hasPicker)
  const beaconHarness = settingsSection.locator('select:has(option[value="codex"])').first()
  await beaconHarness.selectOption('codex')
  await page.waitForTimeout(500)
  const beaconPicker = settingsSection.locator('.bot-avatar-picker').first()
  await beaconPicker.getByRole('radio', { name: 'Slash', exact: true }).click()
  await page.waitForTimeout(350)
  await beaconPicker.getByRole('radio', { name: 'Slate', exact: true }).click()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  const switchDialog = page.getByRole('dialog')
  await switchDialog.waitFor({ state: 'visible', timeout: 12000 })
  const switchDialogInfo = await switchDialog.evaluate((el) => ({
    text: (el.textContent ?? '').slice(0, 500),
    title: el.querySelector('h2, h3, [role="heading"]')?.textContent ?? '',
    hasConfirm: Array.from(el.querySelectorAll('button')).some((button) => (button.textContent ?? '').trim() === 'Switch and start new chat'),
  }))
  check('harness-switch-dialog', 'merged harness switch confirmation dialog', 'switching Beacon from Pi to Codex with an active chat opens the v0.102.0 confirmation dialog', switchDialogInfo,
    /Switch agent to Codex\?/.test(`${switchDialogInfo.title} ${switchDialogInfo.text}`)
      && /stops and archives the current chat/i.test(switchDialogInfo.text)
      && switchDialogInfo.hasConfirm)
  await shot(page, '15-harness-switch-dialog-light.png')
  await switchDialog.getByRole('button', { name: 'Switch and start new chat', exact: true }).click()
  await switchDialog.waitFor({ state: 'detached', timeout: 15000 })
  await page.getByText('Saved. A new chat was started with Codex.', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  const beaconApi = (await api.ok('GET', `/v1/hosts/${hostId}/bots/${beacon.id}`)).bot
  const beaconChats = (await api.ok('GET', `/v1/hosts/${hostId}/bots/${beacon.id}/chats`)).sessions ?? []
  const newBeaconHome = beaconChats.find((session) => session.botHome === true && session.archived !== true)
  const beaconRow = await waitRow(page, 'Beacon', false, (r) => r.sprite === 'slash' && r.accent === 'slate', 'Beacon row after switch', 20000)
  const switchRoomAfter = await waitRow(page, 'Switch Room', true,
    (r) => r.faceCount === 1 && r.faces[0]?.sprite === 'slash' && r.faces[0]?.accent === 'slate',
    'Switch Room face synced after switch', 20000)
  const switchHeader = await settingsSection.locator('header .bot-avatar').first().evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return {
      sprite: el.getAttribute('data-sprite'),
      accent: el.getAttribute('data-accent'),
      variant: el.getAttribute('data-variant'),
      box: [Math.round(rect.width), Math.round(rect.height)],
    }
  })
  check('harness-switch-identity', 'harness switch keeps identity + group sync', 'confirmed switch starts a new Codex Home chat, stores slash/slate, updates the 28px row, 44px settings header and the Switch Room member face', {
    beaconApi: { harness: beaconApi.harness, sprite: beaconApi.avatarSprite, accent: beaconApi.avatarAccent },
    newHome: newBeaconHome && { id: newBeaconHome.id, harness: newBeaconHome.harness, state: newBeaconHome.state, botHome: newBeaconHome.botHome },
    beaconRow: { sprite: beaconRow.sprite, accent: beaconRow.accent, box: beaconRow.avatarBox },
    switchRoomFaces: switchRoomAfter.faces,
    switchHeader,
  }, beaconApi.harness === 'codex' && beaconApi.avatarSprite === 'slash' && beaconApi.avatarAccent === 'slate'
      && newBeaconHome !== undefined && newBeaconHome.harness === 'codex' && newBeaconHome.state === 'live'
      && beaconRow.sprite === 'slash' && beaconRow.accent === 'slate' && JSON.stringify(beaconRow.avatarBox) === '[28,28]'
      && switchRoomAfter.faces[0]?.sprite === 'slash' && switchRoomAfter.faces[0]?.accent === 'slate'
      && switchHeader.sprite === 'slash' && switchHeader.accent === 'slate' && JSON.stringify(switchHeader.box) === '[44,44]')
  await shot(page, '16-harness-switch-synced-light.png')
  await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
  await waitFor(page, 'left beacon settings', async () => (await page.locator('section[aria-label="Bot settings"]').count()) === 0, { timeout: 8000 })
  await page.waitForTimeout(400)

  // ------------------------------------------------------------- stop record ---
  const recording = await stopRecording(page)
  const videoExists = existsSync(join(REC, 'bot-identity-electron.webm'))
  check('recording-webm', 'real Electron recording', 'captioned VP9 WebM recording written', {
    file: 'recording/bot-identity-electron.webm',
    bytes: videoExists ? readFileSync(join(REC, 'bot-identity-electron.webm')).length : 0,
    durationMs: recording?.durationMs,
    fps: 10,
    size: '1280x720',
  }, videoExists && readFileSync(join(REC, 'bot-identity-electron.webm')).length > 50000)

  // Persist final identities before closing.
  const finalBots = await allBotIdentities(page)
  const finalGroups = await allGroupIdentities(page)
  writeFileSync(join(RAW, 'final-identities.json'), JSON.stringify({ bots: finalBots, groups: finalGroups }, null, 2))

  // Picker dark re-check already captured; ensure final state light for restart.
  await quitApp(l2.app, 'launch2')
  const afterDb = dumpAvatarColumns('after')
  const novaDb = afterDb.bots.find((row) => row.name === 'Nova')
  const relayDb = afterDb.bots.find((row) => row.name === 'Relay')
  const beaconDb = afterDb.bots.find((row) => row.name === 'Beacon')
  const legacyUntouched = ['Yancy', 'Scout', 'Forge', 'Verity', 'Kestrel', 'Cinder', 'Patch']
    .map((name) => afterDb.bots.find((row) => row.name === name))
    .every((row) => row && row.avatar_sprite === '' && row.avatar_accent === '')
  check('db-after', 'DB persistence additive', 'host.db stores Nova at/rosewood, Relay percent/slate and the switched Beacon slash/slate + codex; untouched legacy rows keep empty sprite columns', {
    nova: novaDb, relay: relayDb, beacon: beaconDb, legacyUntouched,
  }, novaDb?.avatar_sprite === 'at' && novaDb?.avatar_accent === 'rosewood'
    && relayDb?.avatar_sprite === 'percent' && relayDb?.avatar_accent === 'slate'
    && beaconDb?.avatar_sprite === 'slash' && beaconDb?.avatar_accent === 'slate' && beaconDb?.harness === 'codex'
    && legacyUntouched)

  // ------------------------------------ Launch 3: restart + narrow + sheets ---
  log('=== Launch 3: restart stability, DB no-rewrite, narrow sidebar, comparison sheets ===')
  const l3 = await launchApp('launch3')
  const page3 = l3.page
  const api3 = makeApi(page3)
  await waitForHost(page3, api3)
  await setWindow(page3, l3.app, SHOT_W, SHOT_H)
  await page3.waitForTimeout(1200)
  await waitFor(page3, 'sidebar rows after restart', async () => (await page3.locator('button.bot-row:not(.group)').count()) >= 10, { timeout: 20000 })
  const restartedBots = await allBotIdentities(page3)
  const restartedGroups = await allGroupIdentities(page3)
  const botsStable = Object.keys(finalBots).every((name) =>
    restartedBots[name] && restartedBots[name].sprite === finalBots[name].sprite && restartedBots[name].accent === finalBots[name].accent)
  const groupsStable = Object.keys(finalGroups).every((name) =>
    restartedGroups[name] && JSON.stringify(restartedGroups[name].faces) === JSON.stringify(finalGroups[name].faces)
    && restartedGroups[name].more === finalGroups[name].more)
  check('restart-stable', 'restart stability', 'after restart all bot sprites/accents and group faces are identical', { bots: restartedBots, groups: restartedGroups, botsStable, groupsStable }, botsStable && groupsStable)
  const restartDb = dumpAvatarColumns('restart')
  const legacyStillEmpty = ['Yancy', 'Scout', 'Forge', 'Verity', 'Kestrel', 'Cinder', 'Patch']
    .map((name) => restartDb.bots.find((row) => row.name === name))
    .every((row) => row && row.avatar_sprite === '' && row.avatar_accent === '')
  check('restart-no-rewrite', 'read does not rewrite legacy rows', 'relaunch leaves legacy sprite columns empty (resolution happens on read)', { legacyStillEmpty, bots: restartDb.bots.filter((r) => ['Nova', 'Relay', 'Beacon', 'Yancy'].includes(r.name)) }, legacyStillEmpty)
  writeFileSync(join(RAW, 'restart-check.json'), JSON.stringify({ botsStable, groupsStable, restartedBots, restartedGroups }, null, 2))
  await shot(page3, '13-restart-stable-light.png')

  // Comparison sheets rendered from the real 2560x1440 screenshots.
  const cropsForSheet = JSON.parse(readFileSync(join(RAW, 'crops.json'), 'utf8'))
  try {
    await makeComparisonSheet(page3, { sourceName: '10-harness-light.png', theme: 'light', crops: cropsForSheet, outName: 'harness-comparison-light.png' })
    await makeComparisonSheet(page3, { sourceName: '11-harness-dark.png', theme: 'dark', crops: cropsForSheet, outName: 'harness-comparison-dark.png' })
  } catch (cause) {
    log(`comparison sheet failed: ${cause.message}`)
  }

  // Narrow window check (the app's minimum window is 1100x700). At this
  // breakpoint the workbench inspector becomes an overlay drawer; close it
  // via its backdrop, open a group room, and reveal all group rows.
  await setWindow(page3, l3.app, 1100, 700)
  await page3.waitForTimeout(700)
  const backdrop = page3.locator('.inspector-backdrop')
  if ((await backdrop.count()) > 0) {
    await backdrop.click({ position: { x: 80, y: 80 } })
    await page3.waitForTimeout(600)
  }
  await groupRow(page3, 'Launch Room').click()
  await page3.waitForTimeout(800)
  await page3.locator('button.bot-row.group').last().scrollIntoViewIfNeeded()
  await page3.waitForTimeout(700)
  const narrow = await page3.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('button.bot-row.group')).map((row) => {
      const rect = row.getBoundingClientRect()
      const section = row.closest('section')?.getBoundingClientRect()
      const faces = row.querySelector('.group-faces')?.getBoundingClientRect()
      return {
        label: row.getAttribute('aria-label'),
        scrollWidth: row.scrollWidth,
        clientWidth: row.clientWidth,
        rowRight: Math.round(rect.right),
        sectionRight: section ? Math.round(section.right) : null,
        facesRight: faces ? Math.round(faces.right) : null,
        facesLeft: faces ? Math.round(faces.left) : null,
        facesCount: row.querySelectorAll('.group-faces-avatar').length,
        more: row.querySelector('.group-faces-more')?.textContent?.trim() ?? null,
      }
    })
    return { innerWidth: innerWidth, innerHeight: innerHeight, rows }
  })
  const narrowOk = narrow.rows.length >= 5 && narrow.rows.every((row) =>
    row.scrollWidth <= row.clientWidth + 1
    && (row.sectionRight === null || row.facesRight === null || row.facesRight <= row.sectionRight + 1)
    && (row.facesLeft === null || row.facesLeft >= 0))
  writeFileSync(join(RAW, 'narrow-check.json'), JSON.stringify(narrow, null, 2))
  check('narrow-sidebar', 'group mark narrow sidebar', 'at the app minimum 1100x700 group rows keep braces/faces/+N inside the sidebar without horizontal overflow', narrow, narrowOk)
  await shot(page3, '14-narrow-1100.png', { expectWidth: 1100, expectHeight: 700 })
  await quitApp(l3.app, 'launch3')

  // ------------------------------------------------------------- captions.md ---
  const captionLines = []
  if (recording) {
    captionLines.push('# Recording captions & timestamps', '')
    captionLines.push(`- File: \`recording/bot-identity-electron.webm\` (VP9, 1280×720, 10 fps)`)
    captionLines.push(`- Duration: ${fmtClock(recording.durationMs)} (${Math.round(recording.durationMs / 100) / 10}s)`)
    captionLines.push(`- Captions are burned in by the verification harness overlay (real Electron page DOM).`, '')
    captionLines.push('| Start | Scene | Title | Key conclusion |')
    captionLines.push('| --- | --- | --- | --- |')
    for (const caption of recording.captions) {
      captionLines.push(`| ${caption.at} | ${caption.scene} | ${caption.title} | ${caption.detail} |`)
    }
    captionLines.push('')
    writeFileSync(join(REC, 'captions.md'), `${captionLines.join('\n')}\n`)
    writeFileSync(join(RAW, 'captions.json'), JSON.stringify({
      file: 'recording/bot-identity-electron.webm',
      durationMs: recording.durationMs,
      duration: fmtClock(recording.durationMs),
      fps: 10,
      resolution: '1280x720',
      captions: recording.captions,
    }, null, 2))
  }

  // ---------------------------------------------------------------- results ---
  const passed = checks.filter((entry) => entry.pass).length
  const failed = checks.length - passed
  writeFileSync(join(RAW, 'results.json'), JSON.stringify({
    runAt: new Date().toISOString(),
    worktree: ROOT,
    profile: PROFILE,
    hostId,
    checks,
    summary: { total: checks.length, passed, failed },
    apiCalls,
    shots,
    recording: recording ? {
      file: 'recording/bot-identity-electron.webm',
      durationMs: recording.durationMs,
      duration: fmtClock(recording.durationMs),
      frames: recording.frames,
      emitted: recording.emitted,
    } : null,
  }, null, 2))
  log(`DONE checks=${checks.length} passed=${passed} failed=${failed}`)
  if (failed > 0) {
    log(`FAILED checks: ${checks.filter((entry) => !entry.pass).map((entry) => entry.id).join(', ')}`)
  }
  // Playwright/CDP handles can keep the event loop alive after all work is
  // written; exit explicitly so the script returns a real exit code.
  process.exit(failed > 0 ? 1 : 0)
}

main().catch(async (error) => {
  log(`ERROR ${error?.stack ?? String(error)}`)
  try {
    if (rec) await stopRecording(activeApp?.firstWindow ? await activeApp.firstWindow() : null).catch(() => {})
  } catch {}
  try {
    if (activeApp) {
      await activeApp.evaluate(({ app }) => app.quit()).catch(() => {})
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1500))
    }
  } catch {}
  try {
    execSync(`pkill -f "${HARNESS_DIR}" 2>/dev/null || true`)
  } catch {}
  writeFileSync(join(RAW, 'results.json'), JSON.stringify({
    runAt: new Date().toISOString(),
    worktree: ROOT,
    error: error?.stack ?? String(error),
    checks,
    summary: { total: checks.length, passed: checks.filter((entry) => entry.pass).length, failed: checks.filter((entry) => !entry.pass).length + 1 },
    apiCalls,
    shots,
  }, null, 2))
  process.exit(1)
})
