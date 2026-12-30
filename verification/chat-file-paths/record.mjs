#!/usr/bin/env node
/**
 * Short real-Electron recording (20–40s after trimming setup) of the chat file
 * path display: long absolute worktree edit, rename, outside path, expand /
 * collapse, and live ChatToolRow path target. Every interaction is real
 * mouse/keyboard input in the real desktop shell with embedded API/host/bridge
 * and the real Claude Code CLI adapter against the deterministic provider.
 *
 * Reproduce: node verification/chat-file-paths/record.mjs
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { sleep } from '../chat-ui/harness.mjs'
import {
  createPathSession,
  openPathSession,
  sendLivePrompt,
  waitLiveToolRow,
} from './scenario.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RAW_DIR = join(HERE, 'raw')
mkdirSync(RAW_DIR, { recursive: true })

const timeline = []
const startedAt = Date.now()
let closeWall = 0

function mark(caption) {
  const wall = Date.now()
  timeline.push({ wall, caption })
  console.log(`[record +${((wall - startedAt) / 1000).toFixed(1)}s] ${caption}`)
}

const beat = (ms) => sleep(ms)

async function main() {
  const meta = await createPathSession({ recordVideo: true, hideUntilReady: true })
  const { harness, sessionId } = meta
  const { page } = harness
  try {
    await openPathSession(harness)
    const pane = page.locator('.chat-pane:visible')
    await beat(900)
    mark('长 worktree 绝对路径编辑记录显示为工作区相对路径：目录 muted、文件名 primary；长目录中间省略，文件名始终完整可见。')
    await beat(3400)

    mark('重命名 old-name.ts → new-name.ts 两边按同一规则显示；工作区外路径显示 ~/ 并带 outside 标记，完整绝对路径保留在 tooltip 与 aria-label。')
    await beat(3600)

    const longToggle = page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"] .chat-turn-diff-row`)
    await longToggle.click()
    await page.locator(`.chat-turn-diff-file[data-turn-diff-path="${meta.longRaw}"] .chat-diff-line.add`).first()
      .waitFor({ state: 'visible', timeout: 8000 })
    mark('点击行展开 / 收起 diff 保持正常；+N −N 统计与展开 chevron 固定在右侧，不被长路径挤走。')
    await beat(3000)
    await longToggle.click()
    await beat(900)

    await sendLivePrompt(harness, 'Read the active source file [[scenario:file-paths-tool]]')
    const toolTarget = await waitLiveToolRow(harness, sessionId)
    await toolTarget.scrollIntoViewIfNeeded()
    mark('ChatToolRow 的 path-like target（Read）同样格式化为相对路径；command / URL / pattern 等非路径目标保持原样。')
    await beat(3600)

    mark('真实 Electron + 内嵌 API/host/bridge + 真实 Claude Code CLI：Chat 文件路径显示修复验证结束。')
    await beat(2200)

    const video = page.video()
    await pane.locator('.chat-composer-card').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined)
    await page.close().catch(() => undefined)
    closeWall = Date.now()
    const videoPath = video ? await video.path() : null
    await harness.close()
    if (!videoPath) throw new Error('Playwright did not produce a video recording')
    const rawVideo = join(RAW_DIR, 'recording.webm')
    rmSync(rawVideo, { force: true })
    copyFileSync(videoPath, rawVideo)
    writeFileSync(join(RAW_DIR, 'timeline.json'), `${JSON.stringify({
      startedAt,
      closeWall,
      timing: harness.timing,
      rawVideo: 'raw/recording.webm',
      entries: timeline,
    }, null, 2)}\n`)
    console.log(`Recording saved: ${rawVideo} (${timeline.length} marks)`)
  } catch (error) {
    closeWall = Date.now()
    try {
      const video = page.video()
      if (video) {
        const path = await video.path()
        copyFileSync(path, join(RAW_DIR, 'recording-failed.webm'))
      }
      await harness.close()
    } catch {
      // Best effort.
    }
    throw error
  } finally {
    rmSync(meta.root, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error)
  process.exit(1)
})
