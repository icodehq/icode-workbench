#!/usr/bin/env node
/**
 * Reproducible real-Electron recording for the Chat UI concepts.
 *
 * - Launches the real desktop shell (`desktop/main.cjs`) with its embedded
 *   Go API/host (`icode-api`, `icodelet`) and the built bridge bundle.
 * - Seeds a real git repo, provider, Worktree Chat session, Codex session and
 *   Bot through the embedded HTTP API. Model turns are produced by the real
 *   Claude Code CLI / Codex adapter speaking to a deterministic local
 *   provider; every event goes through bridge -> host -> Session store -> UI.
 * - Drives every interaction with real mouse/keyboard input through
 *   Playwright's Electron automation and records the real window.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHarness, sleep, waitUntil } from './harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RAW_DIR = join(HERE, 'raw')
const SHOT_DIR = join(HERE, 'screenshots')
mkdirSync(RAW_DIR, { recursive: true })
mkdirSync(SHOT_DIR, { recursive: true })

const timeline = []
const startedAt = Date.now()
let closeWall = 0

function mark(caption, ids = []) {
  const captionIds = [...new Set([...caption.matchAll(/\b([CI]\d\d)\b/g)].map((match) => match[1]))]
  const expected = [...new Set(ids)]
  for (const id of expected) {
    if (!captionIds.includes(id)) {
      throw new Error(`Timeline caption is missing ID ${id}: ${caption}`)
    }
  }
  for (const id of captionIds) {
    if (!expected.includes(id)) {
      throw new Error(`Timeline caption mentions unlabelled ID ${id}: ${caption}`)
    }
  }
  if (expected.length === 0 && captionIds.length > 0) {
    throw new Error(`Summary caption must not contain concept IDs: ${caption}`)
  }
  const wall = Date.now()
  timeline.push({ wall, caption, ids: captionIds })
  console.log(`[record +${((wall - startedAt) / 1000).toFixed(1)}s] ${captionIds.join(' ')} ${caption}`)
}

const beat = (ms = 900) => sleep(ms)

async function expectVisible(locator, label, timeout = 20_000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label}: ${String(error.message ?? error)}`)
  }
}

async function sendMessage(page, text, { composer = null } = {}) {
  const box = composer ?? page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
  await expectVisible(box, 'composer', 15_000)
  await box.click()
  await box.fill(text)
  await box.press('Enter')
  await sleep(120)
  const value = await box.inputValue()
  if (value.trim() !== '') {
    // A slash-command popup consumed the first Enter; send the accepted text.
    await box.press('Enter')
  }
}

async function main() {
  const harness = await createHarness({
    recordVideo: true,
    hideUntilReady: true,
    verbose: true,
  })
  const { page, api, hostId } = harness
  try {
    // ---------------------------------------------------------------------
    // Off-camera real-runtime seed (all through the embedded API/host).
    // ---------------------------------------------------------------------
    const { repoId, worktreeId } = await harness.seedRepository()
    const providerId = await harness.createProvider({ harness: 'claude', name: 'Recording Provider' })
    const worktreeSession = await harness.createWorktreeSession({
      worktreeId,
      harness: 'claude',
      providerId,
      title: 'Polish the chat surface',
      permissionMode: 'accept-edits',
    })
    await harness.waitSessionLive(worktreeSession.id)

    // Done turn: 6 real file edits from the Claude CLI -> turn diff rollup.
    await harness.seedPrompt(worktreeSession.id, 'Update the chat surface files [[scenario:done-turn]]')
    // Subagent turn (synchronous real Agent tool call -> completed subagent).
    await harness.seedPrompt(worktreeSession.id, 'Delegate an audit of the dock [[scenario:subagent]]')
    await harness.waitTurnsIdle(worktreeSession.id, { quietMs: 700 })
    // Switch the session to Ask so live permission cards exercise real asks.
    await api('PATCH', `/v1/hosts/${hostId}/sessions/${worktreeSession.id}`, { permissionMode: 'ask' })
    await sleep(300)

    // Codex session for the real context usage ring (16k / 200k => 8%).
    const codexProviderId = await harness.createProvider({ harness: 'codex', name: 'Recording Codex Provider' })
    const codexSession = await harness.createWorktreeSession({
      worktreeId,
      harness: 'codex',
      providerId: codexProviderId,
      title: 'Context ring (Codex)',
      permissionMode: 'ask',
    })
    await harness.waitSessionLive(codexSession.id)

    // Bot + Home Chat; the worker is dispatched live in front of the camera.
    const botResult = await api('POST', `/v1/hosts/${hostId}/bots`, {
      name: 'Nova',
      role: 'Chief of Staff',
      avatarShape: 'orb',
      avatarColor: 'ink',
      harness: 'claude',
      providerId,
      permissionMode: 'full-access',
      workspacePath: harness.botWorkspace,
      instructions: 'Keep answers short and operational.',
    })
    const botId = botResult.bot.id
    const homeResult = await api('POST', `/v1/hosts/${hostId}/bots/${botId}/chats/home`)
    const homeSessionId = homeResult.session.id
    await harness.waitSessionLive(homeSessionId)
    await harness.seedPrompt(homeSessionId, 'Welcome the operator home [[scenario:bot-home]]')
    await harness.waitTurnsIdle(homeSessionId, { quietMs: 400 })

    // Reload the renderer so the sidebar/tree reads all seeded host state,
    // then reveal the real window and start the recorded walkthrough.
    await harness.showWindow()
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await sleep(1400)

    // ---------------------------------------------------------------------
    // A. Worktree Chat: Done state, container, composer, fold, rollup, subagent.
    // ---------------------------------------------------------------------
    const treeSession = page.getByRole('treeitem').filter({ hasText: 'Polish the chat surface' })
    await expectVisible(treeSession, 'worktree session tree row')
    await treeSession.click()
    const visiblePane = page.locator('.chat-pane:visible')
    await expectVisible(visiblePane.locator('[data-chat-session-header]'), 'shared session header')
    const pill = visiblePane.locator('[data-chat-session-activity]')
    await expectVisible(pill, 'session activity pill')
    await sleep(600)

    mark('C02/C16/C01 进入 Worktree Chat：项目树/Worktree Tab/Inspector 留在容器层；共享 ChatSessionPane 渲染 header/transcript/composer。', ['C02', 'C16', 'C01'])
    await beat(1500)
    mark('C12/C03 已完成 Turn：Session pill 为 Idle + last turn completed；Done 由 fold + Idle 表达，无底部重复 spinner。', ['C12', 'C03'])
    await beat(1300)

    // C17 + I13: composer is pure input; @ mention, slash command picker and
    // attachment picker are the existing real capabilities.
    const composerBox = visiblePane.getByRole('textbox', { name: 'Message' })
    await composerBox.click()
    await composerBox.fill('@')
    const mentionOption = page.getByRole('option', { name: /README\.md/ }).first()
    await expectVisible(mentionOption, 'mention option', 10_000).catch(async () => {
      await composerBox.fill('@REA')
    })
    if (!(await mentionOption.isVisible().catch(() => false))) {
      await composerBox.fill('@REA')
    }
    mark('C17 composer 纯输入（无 Stop 主按钮）：输入 @ 打开真实 @ 提及选择器并选择 README.md。', ['C17'])
    await beat(1200)
    await mentionOption.click()
    await composerBox.press('/')
    await expectVisible(page.getByText('Review the current diff').first(), 'slash command option')
    mark('C17 输入 / 打开斜杠命令选择器（保留 /review 等命令），随后清空输入。', ['C17'])
    await beat(1200)
    await composerBox.fill('')
    const attachButton = visiblePane.getByRole('button', { name: 'Attach a file' })
    await expectVisible(attachButton, 'attach button')
    mark('C17 点击附件按钮打开真实文件选择器：添加图片附件 chip 后移除（附件能力保留）。', ['C17'])
    await beat(300)
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZcZ8AAAAASUVORK5CYII=',
      'base64',
    )
    const fileChooserPromise = page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null)
    await attachButton.click()
    const chooser = await fileChooserPromise
    if (chooser !== null) {
      await chooser.setFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png })
    } else {
      await page.locator('input[type="file"]').first().setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png })
    }
    const attachment = visiblePane.locator('.chat-attachment').first()
    await expectVisible(attachment, 'attachment chip', 10_000)
    await beat(1200)
    const removeAttachment = visiblePane.getByRole('button', { name: /Remove image/ }).first()
    await removeAttachment.click()
    await waitUntil(async () => (await visiblePane.locator('.chat-attachment').count()) === 0, { label: 'attachment removed', timeoutMs: 6000 })
    await beat(500)

    // Turn fold (C04 / I01) + work items (C05).
    const foldToggle = visiblePane.locator('.chat-turn-fold > .chat-disclosure-summary').first()
    await expectVisible(foldToggle, 'turn fold')
    mark('C04/I01 点击已完成 Turn 的 Worked for 折叠条，展开 work fold。', ['C04', 'I01'])
    await beat(500)
    await foldToggle.click()
    await expectVisible(visiblePane.locator('.chat-work').first(), 'expanded work')
    await beat(300)
    mark('C04/I01 work fold 已展开：显示 work 汇总（Read/Edited 与 thought 数量），aria/chevron 同步。', ['C04', 'I01'])
    await beat(1200)
    const workSummary = visiblePane.locator('.chat-work > .chat-disclosure-summary').first()
    await expectVisible(workSummary, 'work summary')
    mark('C05 展开 work 内 reasoning 与 tool call：按序显示推理、工具结果/完成状态与最终 assistant 消息。', ['C05'])
    await beat(300)
    await workSummary.click()
    await beat(350)
    const reasoning = visiblePane.locator('.chat-work .chat-reasoning').first()
    await expectVisible(reasoning, 'reasoning row')
    await reasoning.locator('.chat-disclosure-summary').click()
    await beat(300)
    const tool = visiblePane.locator('.chat-work .chat-tool').first()
    await expectVisible(tool, 'tool row')
    await tool.locator('.chat-disclosure-summary').click()
    await beat(1300)
    mark('C07 收起 work fold 与 work 详情，查看已完成 Turn 的文件改动汇总。', ['C07'])
    await beat(150)
    await workSummary.click()
    await foldToggle.click()
    await beat(350)

    // Turn diff rollup (C07 / I03).
    const rollup = visiblePane.locator('.chat-turn-diff').first()
    await expectVisible(rollup, 'turn diff rollup')
    await rollup.scrollIntoViewIfNeeded().catch(() => {})
    mark('C07 已完成 Turn 的 6 个真实文件改动聚合为 Turn diff rollup：6 changed files +7 −1。', ['C07'])
    await beat(1400)
    const firstDiffRow = rollup.locator('.chat-turn-diff-row').first()
    mark('C07/I03 点击首个文件行：只展开该文件的内联绿/红 diff，其他文件保持折叠。', ['C07', 'I03'])
    await beat(350)
    await firstDiffRow.click()
    await expectVisible(rollup.locator('.chat-diff-line.add').first(), 'expanded diff lines')
    await beat(1100)
    const moreFiles = rollup.locator('.chat-turn-diff-more')
    if (await moreFiles.count() > 0) {
      mark('C07 点击 Show 1 more：补齐第 6 个文件，按钮变为 Show less。', ['C07'])
      await beat(300)
      await moreFiles.click()
      await waitUntil(async () => {
        const text = await moreFiles.textContent().catch(() => '')
        return (text ?? '').includes('Show less')
      }, { label: 'show less button', timeoutMs: 5000 })
      await beat(1300)
    }

    // Subagent inline expansion (C08 / I04) + full history.
    const subagentRow = visiblePane.locator('.chat-subagent-row').first()
    await expectVisible(subagentRow, 'subagent row')
    await subagentRow.scrollIntoViewIfNeeded().catch(() => {})
    mark('C08/I04 点击 subagent 卡片展开：显示 Prompt / Last / Operation、状态、耗时与 tokens。', ['C08', 'I04'])
    await beat(350)
    await subagentRow.locator('.chat-subagent-toggle').click()
    const inlineDetail = subagentRow.locator('[data-chat-subagent-detail]')
    await expectVisible(inlineDetail, 'subagent inline detail')
    await beat(1100)
    mark('C08/I04 inline 展开完成（chevron/aria 同步）；点击 Open 进入完整子历史。', ['C08', 'I04'])
    await beat(300)
    await subagentRow.locator('.chat-subagent-open').click()
    await expectVisible(visiblePane.locator('.chat-subagent-view'), 'subagent full history view')
    await beat(300)
    mark('C08 Open 进入完整子历史视图：独立子会话 transcript + Main agent 返回状态条。', ['C08'])
    await beat(1400)
    mark('C08 点击 Main agent 返回主会话，并收起 inline 详情。', ['C08'])
    await beat(300)
    await visiblePane.locator('.chat-subagent-bar').getByRole('button', { name: 'Main agent' }).click()
    await expectVisible(subagentRow, 'subagent row back')
    await subagentRow.locator('.chat-subagent-toggle').click()
    await beat(500)
    mark('C11 发送 Edit 提示：真实会话即将请求 Allow Edit 权限。', ['C11'])
    await beat(250)

    // ---------------------------------------------------------------------
    // B. Live permission Waiting + Allow once + Working + active edit diff.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Edit src/active.ts and keep the diff visible [[scenario:slow-after-edit]]')
    const requestCard = visiblePane.locator('.chat-request-dock .chat-card')
    await expectVisible(requestCard, 'permission request card')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Waiting for approval', { label: 'waiting pill', timeoutMs: 5000 })
    await beat(300)
    mark('C11/I16 Session 进入 Waiting for approval：Session pill + Turn 状态行 Waiting，request 卡片含 Allow once / Allow for session / Deny。', ['C11', 'I16'])
    await beat(1300)
    mark('C11/I07 点击 Allow once：请求卡消失，dock 出现 “Allowed once — you” receipt，真实 Turn 恢复 Working。', ['C11', 'I07'])
    await beat(350)
    await requestCard.getByRole('button', { name: 'Allow once' }).click()
    const fileCard = visiblePane.locator('.chat-file').last()
    await expectVisible(fileCard, 'active edit diff card')
    await expectVisible(visiblePane.locator('.chat-request-dock .chat-receipt'), 'allow once receipt')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Working', { label: 'working pill', timeoutMs: 5000 })
    await beat(300)
    mark('C03/C12/I16/I07 Working：活动 Turn 状态行显示 Working + elapsed + 单个 Stop；header pill Working，dock receipt 保留。', ['C03', 'C12', 'I16', 'I07'])
    await beat(1200)
    mark('C06 活动 Turn 的 Edit diff card 默认折叠：Edited / src/active.ts / +1 −1，无 diff 行。', ['C06'])
    await beat(1100)
    const fileHead = fileCard.locator('.chat-file-head')
    mark('C06/I02 点击 diff card 展开：显示绿/红 diff 行，chevron 旋转；再次点击收起。', ['C06', 'I02'])
    await beat(300)
    await fileHead.click()
    await expectVisible(fileCard.locator('.chat-diff-line.add').first(), 'active diff lines')
    await beat(1100)
    await fileHead.click()
    await waitUntil(async () => (await fileCard.locator('.chat-diff').count()) === 0, { label: 'diff collapsed', timeoutMs: 4000 })
    await beat(250)
    mark('C03/C12 收起 diff 后等待 Turn 完成：完成后活动状态行移除，Session pill 回到 Idle。', ['C03', 'C12'])
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Idle', { label: 'idle pill after edit', timeoutMs: 4000 })
    await beat(200)
    mark('C03/C12 Turn 完成：Session pill 回到 Idle，活动状态行移除。', ['C03', 'C12'])
    await beat(900)

    // ---------------------------------------------------------------------
    // C. Busy composer queue, Steer, Stop, Delete, paused queue Send now.
    // ---------------------------------------------------------------------
    mark('C03/I13 空闲发送长任务：composer 创建新 Turn，进入 Working。', ['C03', 'I13'])
    await beat(180)
    await sendMessage(page, 'Long task for live status [[scenario:slow-turn]]')
    await expectVisible(visiblePane.locator('.chat-turn-status .chat-live-line'), 'slow turn status')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Working', { label: 'working pill slow turn', timeoutMs: 5000 })
    await beat(250)
    mark('C03/C12/I13 长任务进入 Working：Turn 状态行 Working + elapsed + Stop，composer 保持纯输入。', ['C03', 'C12', 'I13'])
    await beat(800)
    mark('C10/I13/C17 忙碌时在 composer 输入并发送 Steer follow-up：消息将进入 Queue。', ['C10', 'I13', 'C17'])
    await beat(200)
    await sendMessage(page, 'Steer follow-up [[scenario:steer]]')
    const queue = visiblePane.locator('.chat-queue')
    await expectVisible(queue, 'busy queue')
    await beat(250)
    mark('C10/I13/C17 Queue 已显示：计数 1、busy 说明、Steer 可用、Send now 禁用。', ['C10', 'I13', 'C17'])
    await beat(1200)
    mark('I10 点击 Steer：队列项移除，真实 host 将消息 steer 到当前 Turn。', ['I10'])
    await beat(250)
    await queue.getByRole('button', { name: 'Steer' }).click()
    await waitUntil(async () => (await visiblePane.locator('.chat-queue').count()) === 0, { label: 'queue cleared after steer', timeoutMs: 8000 })
    await beat(250)
    mark('I10 Steer 生效：Queue 清空隐藏，跟随消息进入当前 Turn。', ['I10'])
    await beat(900)
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Idle', { label: 'idle pill after steer', timeoutMs: 4000 })
    await beat(250)
    mark('C03/C12 Steer 后 Turn 完成：Session pill 回到 Idle，Queue 保持隐藏。', ['C03', 'C12'])
    await beat(700)
    mark('C03/I13 发送可停止任务并继续入队：新 Turn 进入 Working，状态行含 elapsed 与 Stop。', ['C03', 'I13'])
    await beat(200)
    await sendMessage(page, 'Stop before output [[scenario:stop-turn]]')
    await expectVisible(visiblePane.locator('.chat-turn-status .chat-live-line'), 'stop-turn status')
    await beat(250)
    await sendMessage(page, 'Delete this queued row')
    await sendMessage(page, 'Send after stop [[scenario:paused-send]]')
    const queue2 = visiblePane.locator('.chat-queue')
    await expectVisible(queue2, 'queue with two items')
    await waitUntil(async () => (await visiblePane.locator('.chat-queue-count').textContent().catch(() => '')) === '2', { label: 'queue count 2', timeoutMs: 5000 })
    await beat(250)
    mark('C10/I12 忙碌中继续入队两条：Queue 计数 2；点击第一条 Delete。', ['C10', 'I12'])
    await beat(1100)
    mark('I12 点击 Delete：移除第一条队列消息，剩余消息保留。', ['I12'])
    await beat(300)
    await queue2.locator('.chat-queue-item').filter({ hasText: 'Delete this queued row' }).getByRole('button', { name: 'Delete' }).click()
    await waitUntil(async () => (await visiblePane.locator('.chat-queue-count').textContent().catch(() => '')) === '1', { label: 'queue count 1 after delete', timeoutMs: 6000 })
    await beat(300)
    mark('I12 Delete 生效：计数 2 → 1，剩余消息保留；点击状态行 Stop 停止当前 Turn。', ['I12'])
    await beat(900)
    const stopButton = visiblePane.locator('.chat-turn-status button[aria-label="Stop"]')
    await expectVisible(stopButton, 'turn status stop')
    mark('C03 点击状态行 Stop 取消当前 Turn（composer 无 Stop 主按钮）。', ['C03'])
    await beat(120)
    await stopButton.click()
    await waitUntil(async () => (await visiblePane.locator('.chat-turn-status').count()) === 0, { label: 'turn stopped', timeoutMs: 8000 })
    const pausedQueue = visiblePane.locator('.chat-queue')
    await expectVisible(pausedQueue, 'paused queue retained')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Idle', { label: 'idle pill after stop', timeoutMs: 4000 })
    await beat(200)
    mark('C10/I11 Stop 生效：Turn 取消，Queue 保留显示 Paused after stop；Session pill 立即回到 Idle，Send now 可用。', ['C10', 'I11'])
    await beat(1500)
    mark('I11 点击 Send now：暂停队列消息立即发出成为新 Turn，Queue 清空隐藏。', ['I11'])
    await beat(300)
    await pausedQueue.getByRole('button', { name: 'Send now' }).click()
    await waitUntil(async () => (await visiblePane.locator('.chat-queue').count()) === 0, { label: 'queue cleared by send now', timeoutMs: 8000 })
    await expectVisible(visiblePane.locator('.chat-turn-status'), 'send-now turn')
    await beat(300)
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })
    mark('I11 Send now 生效：暂停消息立即成为新 Turn 并完成，Queue 保持隐藏。', ['I11'])
    await beat(900)

    // ---------------------------------------------------------------------
    // D. Request Deny + Allow for session with receipts.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Try a denied command [[scenario:permission-deny]]')
    const denyCard = visiblePane.locator('.chat-request-dock .chat-card')
    await expectVisible(denyCard, 'deny permission card')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Waiting for approval', { label: 'waiting pill deny', timeoutMs: 5000 })
    await beat(300)
    mark('C11/I16 第二个真实权限请求进入 Waiting for approval：header pill 与 request 卡片同步 Waiting。', ['C11', 'I16'])
    await beat(1200)
    mark('I09 点击 Deny：请求卡消失，dock 出现红色 receipt “Denied — the turn will stop with a receipt”。', ['I09'])
    await beat(300)
    await denyCard.getByRole('button', { name: 'Deny' }).click()
    const denyReceipt = visiblePane.locator('.chat-request-dock .chat-receipt')
    await expectVisible(denyReceipt, 'denied receipt')
    await beat(300)
    mark('I09 Deny 生效：request 卡片消失，红色 receipt 保留；真实 Turn 按 host 语义继续结束。', ['I09'])
    await beat(1100)
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })
    mark('C11 发送第三个真实权限请求（Allow for session 场景）。', ['C11'])
    await beat(200)
    await sendMessage(page, 'Allow a session command [[scenario:permission-session]]')
    const sessionCard = visiblePane.locator('.chat-request-dock .chat-card')
    await expectVisible(sessionCard, 'session permission card')
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Waiting for approval', { label: 'waiting pill session', timeoutMs: 5000 })
    await beat(300)
    mark('C11/I16 第三个真实权限请求进入 Waiting for approval：header pill Waiting。', ['C11', 'I16'])
    await beat(1100)
    mark('C11/I08 点击 Allow for session：允许本 Session 内同类请求，随后出现 receipt。', ['C11', 'I08'])
    await beat(300)
    await sessionCard.getByRole('button', { name: 'Allow for session' }).click()
    await expectVisible(visiblePane.locator('.chat-request-dock .chat-receipt'), 'session receipt')
    await beat(300)
    mark('I08 Allow for session 生效：receipt 显示 “Allowed for this session — you”。', ['I08'])
    await beat(1200)
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 400 })
    mark('C09 发送后台任务提示：进入真实 background task monitoring 场景。', ['C09'])
    await beat(200)

    // ---------------------------------------------------------------------
    // E. Background tasks: dock + transcript, Stop single, Stop all.
    // ---------------------------------------------------------------------
    await sendMessage(page, 'Start background watchers [[scenario:background]]')
    const dock = visiblePane.locator('.chat-task-dock')
    await expectVisible(dock, 'background task dock')
    await waitUntil(async () => (await visiblePane.locator('.chat-task-row').count()) >= 2, { label: 'two task rows', timeoutMs: 15_000 })
    await beat(300)
    mark('C09/C12 两个真实后台任务运行中：transcript task row 与 dock “2 running” 同步；header Working + monitoring note。', ['C09', 'C12'])
    await beat(1300)
    mark('C09 点击 Background tasks dock 展开：列出两个运行中任务与 Stop / Stop all。', ['C09'])
    await beat(300)
    await dock.locator('.chat-task-dock-toggle').click()
    await sleep(400)
    await beat(900)
    const firstTaskRow = visiblePane.locator('.chat-task-row').first()
    mark('I05 点击单个任务行 Stop：仅停止第一个任务。', ['I05'])
    await beat(250)
    await firstTaskRow.locator('.chat-task-row-stop').click()
    await waitUntil(async () => (await dock.textContent())?.includes('1 running · 1 done') ?? false, { label: 'dock single stop', timeoutMs: 10_000 })
    await beat(300)
    mark('I05 单任务停止生效：transcript row 与 dock 同步 done/Stopped，单任务 Stop 按钮消失。', ['I05'])
    await beat(1200)
    mark('I06 点击 Stop all：停止其余全部活跃任务。', ['I06'])
    await beat(150)
    await dock.locator('.chat-task-dock-stop-all').click()
    await waitUntil(async () => (await dock.textContent())?.includes('2 done') ?? false, { label: 'dock stop all', timeoutMs: 10_000 })
    await waitUntil(async () => (await pill.textContent().catch(() => '')) === 'Idle', { label: 'idle pill after stop all', timeoutMs: 5000 })
    await beat(200)
    mark('I06 Stop all 生效：全部后台任务停止（2 done），Stop all 隐藏，Session pill 回到 Idle。', ['I06'])
    await beat(1200)
    await dock.locator('.chat-task-dock-toggle').click().catch(() => {})
    await sleep(250)
    mark('C13/I18 发送 /compact：进入真实 Claude CLI 上下文压缩流程。', ['C13', 'I18'])
    await beat(150)

    // ---------------------------------------------------------------------
    // F. Compact: /compact live Compacting and real compacted row.
    // ---------------------------------------------------------------------
    await sendMessage(page, '/compact')
    await waitUntil(async () => {
      const text = await visiblePane.locator('.chat-live-line').first().textContent().catch(() => '')
      return (text ?? '').includes('Compacting')
    }, { label: 'live compacting', timeoutMs: 12_000 })
    await beat(250)
    mark('C13/I18 发送 /compact：真实 Claude CLI 进入 Compacting… 实时状态（spinner + 状态行）。', ['C13', 'I18'])
    await beat(900)
    const compaction = visiblePane.locator('.chat-compaction-row')
    await expectVisible(compaction, 'compaction row', 20_000)
    await compaction.scrollIntoViewIfNeeded().catch(() => {})
    await waitUntil(async () => (await compaction.textContent().catch(() => ''))?.includes('Context compacted') ?? false, { label: 'compacted row text', timeoutMs: 8000 })
    await beat(200)
    mark('C13/I18 compact 完成：居中分隔行 “Context compacted · pre → post tokens”（真实 token 统计）。', ['C13', 'I18'])
    await beat(2400)
    await harness.waitTurnsIdle(worktreeSession.id, { timeoutMs: 20_000, quietMs: 500 })

    // ---------------------------------------------------------------------
    // G. Codex context usage ring (C14); Claude Chat without ring.
    // ---------------------------------------------------------------------
    const codexRow = page.getByRole('treeitem').filter({ hasText: 'Context ring (Codex)' })
    await expectVisible(codexRow, 'codex session tree row')
    mark('C14 点击 Codex Session Tab：打开真实 Codex 会话。', ['C14'])
    await beat(200)
    await codexRow.click()
    const codexPane = page.locator('.chat-pane:visible')
    await expectVisible(codexPane.locator('[data-chat-session-header]'), 'codex chat pane')
    await beat(400)
    mark('C14 在 Codex Chat 发送提示：等待真实 usage 更新渲染 composer Context ring。', ['C14'])
    await beat(200)
    await sendMessage(page, 'Show context usage ring', { composer: codexPane.getByRole('textbox', { name: 'Message' }) })
    const ring = codexPane.locator('.chat-context-usage')
    await expectVisible(ring, 'context usage ring', 15_000)
    await beat(300)
    mark('C14 真实 Codex usage（last.totalTokens=16k，modelContextWindow=200k）驱动 Context ring：8% / 16k / 200k tokens。', ['C14'])
    await beat(1400)
    mark('C14 点击 Claude Worktree Tab：切换到无 context window 数据的 Claude Chat。', ['C14'])
    await beat(250)
    await treeSession.click()
    const claudePane = page.locator('.chat-pane:visible')
    await expectVisible(claudePane.locator('[data-chat-session-header]'), 'claude pane for no-ring check')
    await waitUntil(async () => (await claudePane.locator('.chat-context-usage').count()) === 0, { label: 'no ring on claude chat', timeoutMs: 5000 })
    await beat(250)
    mark('C14 Claude Chat 无 context window 数据：composer 不渲染 ring，数字绝不硬编码。', ['C14'])
    await beat(1300)

    // ---------------------------------------------------------------------
    // H. Bot container: Bot Chat (Home Session), Worker strip Open/Stop.
    // ---------------------------------------------------------------------
    const botRow = page.getByRole('button', { name: /^Nova,/ }).first()
    await expectVisible(botRow, 'bot sidebar row')
    mark('C15/C02/I14 进入 Bot Chat：Bot 容器 header 仅 Bot 身份/Actions/Files/Worker 计数；共享 ChatSessionPane 渲染 Home Chat + Idle。', ['C15', 'C02', 'I14'])
    await beat(300)
    await botRow.click()
    const botWorkspace = page.locator('section[aria-label="Bot workspace"]')
    await expectVisible(botWorkspace, 'bot workspace')
    await expectVisible(page.locator('.chat-pane:visible [data-chat-session-header]'), 'bot home chat')
    await beat(1300)
    mark('C15 点击 Bot 右侧 Activity：打开 side panel 查看 Worker 活动。', ['C15'])
    await beat(200)
    await botWorkspace.getByRole('button', { name: 'Activity' }).click()
    await beat(700)
    mark('C15 Activity 已展开：只展示 Worker 活动（当前无 Worker），与 Session header 的 Session 状态分离。', ['C15'])
    await beat(800)
    mark('C15/I15 在 Bot Chat 发送 Worker 派发请求（真实 icodectl）。', ['C15', 'I15'])
    await beat(200)
    const botComposer = page.locator('.chat-pane:visible').getByRole('textbox', { name: 'Message' })
    await sendMessage(page, 'Dispatch a worker to fix login [[scenario:bot-worker]]', { composer: botComposer })
    const workerRow = page.locator('.chat-dock:visible').filter({ hasText: 'Fix login' })
    await expectVisible(workerRow, 'bot worker strip', 30_000)
    await beat(250)
    mark('C15/I15 Bot 通过真实 icodectl 派发独立 Worker Session：Worker strip 显示 Fix login（Starting → Working），不是 Session background task。', ['C15', 'I15'])
    await beat(1200)
    // Wait for the real worker Session launch to finish, then let the UI poll
    // (2s) pick up the worker's session/worktree ids before opening it.
    await waitUntil(async () => {
      const result = await api('GET', `/v1/hosts/${hostId}/bots/${botId}/workers`)
      const worker = (result.workers ?? []).find((entry) => entry.title === 'Fix login')
      if (!worker?.sessionId || !worker?.worktreeId) return null
      const snapshot = await api('GET', `/v1/hosts/${hostId}/sessions/${worker.sessionId}`)
      return snapshot.session?.state === 'live' ? worker : null
    }, { timeoutMs: 25_000, label: 'worker session live' })
    mark('I15 点击 Worker strip Open：打开独立 Worker Session（Worktree Tab “Fix login”），不是 Session background task。', ['I15'])
    await beat(250)
    const workerOpen = workerRow.getByRole('button', { name: /Open worker Fix login/ })
    const workerTab = page.getByRole('tab', { name: /Fix login/ })
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await sleep(900)
      await workerOpen.click()
      try {
        await workerTab.first().waitFor({ state: 'visible', timeout: 1100 })
        break
      } catch {
        // The UI worker snapshot may still be the pre-launch poll; retry.
      }
    }
    await expectVisible(workerTab, 'worker session tab', 12_000)
    await expectVisible(page.locator('.chat-pane:visible'), 'worker chat pane')
    await beat(300)
    mark('I15 已打开独立 Worker Session：Worktree Tab “Fix login” + 独立 transcript，不是 Session background task。', ['I15'])
    await beat(1300)
    mark('I15 返回 Bot 并点击 Worker strip Stop：停止独立 Worker Session，不影响 Bot 自身 background task dock。', ['I15'])
    await beat(250)
    const botRowBack = page.getByRole('button', { name: /^Nova,/ }).first()
    await expectVisible(botRowBack, 'bot sidebar row back')
    await botRowBack.click()
    await expectVisible(page.locator('section[aria-label="Bot workspace"]'), 'bot workspace back')
    await beat(500)
    const strip = page.locator('.chat-dock:visible').filter({ hasText: 'Fix login' })
    await expectVisible(strip, 'worker strip back')
    const activeCard = strip.locator('.group').filter({ hasText: 'Fix login' })
    await activeCard.hover()
    await activeCard.getByRole('button', { name: 'Stop', exact: true }).click()
    await waitUntil(async () => (await strip.count()) === 0, { label: 'worker stopped and removed from strip', timeoutMs: 12_000 })
    await beat(250)
    mark('I15 Worker 已停止并移出 strip；Bot Session 自身 background task dock 保留。', ['I15'])
    await beat(1200)

    // ---------------------------------------------------------------------
    // I. Design baseline: dark theme via real Settings UI (C18 / I17).
    // ---------------------------------------------------------------------
    mark('C18/I17 在真实 Settings 切换 Dark：扁平极简设计基线；2560×1440 明暗截图独立验证。', ['C18', 'I17'])
    await beat(300)
    const settingsButton = page.getByRole('button', { name: 'Settings' }).last()
    await settingsButton.click()
    await expectVisible(page.getByRole('heading', { name: 'Settings' }), 'settings page')
    await beat(300)
    await page.getByRole('button', { name: 'Dark', exact: true }).click()
    await beat(600)
    await settingsButton.click()
    await beat(500)
    mark('C15/C18/I17 Dark 主题下 Bot 容器与共享 Chat surface 保持同一设计基线，无原型控制项（概念标注/Session 对照/场景 tabs）。', ['C15', 'C18', 'I17'])
    const botWorkspaceDark = page.locator('section[aria-label="Bot workspace"]')
    if ((await botWorkspaceDark.count()) === 0) {
      const botRowDark = page.getByRole('button', { name: /^Nova,/ }).first()
      await botRowDark.click()
      await expectVisible(botWorkspaceDark, 'bot workspace dark')
    }
    await beat(1700)

    mark('真实 Electron + 真实 host/API/Session runtime 演示结束。', [])
    await beat(1300)

    // Save raw video + timeline.
    const video = page.video()
    await page.close().catch(() => {})
    closeWall = Date.now()
    const videoPath = video ? await video.path() : null
    await harness.close()
    if (!videoPath) throw new Error('Playwright did not produce a video recording')
    const rawVideo = join(RAW_DIR, 'chat-ui.webm')
    rmSync(rawVideo, { force: true })
    copyFileSync(videoPath, rawVideo)
    writeFileSync(join(RAW_DIR, 'timeline.json'), JSON.stringify({
      startedAt,
      closeWall,
      timing: harness.timing,
      rawVideo: 'raw/chat-ui.webm',
      entries: timeline,
    }, null, 2))
    console.log(`\nRecording saved: ${rawVideo}`)
    console.log(`Timeline entries: ${timeline.length}`)
  } catch (error) {
    closeWall = Date.now()
    try {
      await page.screenshot({ path: join(RAW_DIR, 'failure.png') }).catch(() => {})
      const video = page.video()
      if (video) {
        const path = await video.path()
        const rawVideo = join(RAW_DIR, 'chat-ui-failed.webm')
        copyFileSync(path, rawVideo)
        console.error(`Failed run video saved: ${rawVideo}`)
      }
      await harness.close()
    } catch {
      // Best effort cleanup.
    }
    throw error
  }
}

main().then(() => {
  process.exit(0)
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
