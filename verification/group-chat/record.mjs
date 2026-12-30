#!/usr/bin/env node
/**
 * Reproducible real-Electron recording for the Group Chat concepts.
 *
 * - Launches the real desktop shell (`desktop/main.cjs`) with its embedded Go
 *   API/host (`icode-api`, `icodelet`) and the built bridge bundle.
 * - Creates real Bots, a real Group (with real per-member Seat Sessions) and
 *   real group turns through the embedded HTTP API. Model turns are produced by
 *   the real Claude Code CLI / Codex adapter speaking to a deterministic local
 *   provider; every event goes bridge -> host -> seat ChatSessionStore -> UI.
 * - Drives all interactions with real mouse/keyboard input via Playwright's
 *   Electron automation and records the real window.
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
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
    if (!captionIds.includes(id)) throw new Error(`Timeline caption is missing ID ${id}: ${caption}`)
  }
  for (const id of captionIds) {
    if (!expected.includes(id)) throw new Error(`Timeline caption mentions unlabelled ID ${id}: ${caption}`)
  }
  if (expected.length === 0 && captionIds.length > 0) {
    throw new Error(`Summary caption must not contain concept IDs: ${caption}`)
  }
  const wall = Date.now()
  timeline.push({ wall, caption, ids: captionIds })
  console.log(`[record +${((wall - startedAt) / 1000).toFixed(1)}s] ${captionIds.join(' ')} ${caption}`)
}

const beat = (ms = 800) => sleep(Math.round(ms * 0.78))

async function expectVisible(locator, label, timeout = 30_000) {
  try {
    await locator.first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(`Timed out waiting for ${label}: ${String(error.message ?? error)}`)
  }
}

async function main() {
  const harness = await createHarness({ recordVideo: true, hideUntilReady: true, verbose: true })
  const { page, api, hostId, root } = harness
  try {
    // ---------------------------------------------------------------------
    // Off-camera real-runtime seed.
    // ---------------------------------------------------------------------
    await harness.seedRepository()
    const claudeProviderId = await harness.createProvider({ harness: 'claude', name: 'Group Recording Claude' })
    const codexProviderId = await harness.createProvider({ harness: 'codex', name: 'Group Recording Codex' })

    async function createBot(spec) {
      const dir = join(root, 'bots', spec.name.toLowerCase())
      mkdirSync(dir, { recursive: true })
      const result = await api('POST', `/v1/hosts/${hostId}/bots`, {
        name: spec.name,
        role: spec.role,
        avatarShape: spec.shape,
        avatarColor: spec.color,
        harness: spec.harness,
        providerId: spec.providerId,
        permissionMode: spec.permissionMode,
        workspacePath: dir,
        ...(spec.harness === 'claude' ? { instructions: 'Keep answers short and operational.' } : {}),
      })
      return result.bot
    }

    const nova = await createBot({
      name: 'Nova', role: 'Chief of Staff', shape: 'orb', color: 'ink',
      harness: 'claude', providerId: claudeProviderId, permissionMode: 'full-access',
    })
    const forge = await createBot({
      name: 'Forge', role: 'Builder', shape: 'squircle', color: 'amber',
      harness: 'claude', providerId: claudeProviderId, permissionMode: 'ask',
    })
    const patch = await createBot({
      name: 'Patch', role: 'Maintainer', shape: 'hex', color: 'cobalt',
      harness: 'claude', providerId: claudeProviderId, permissionMode: 'ask',
    })
    const scout = await createBot({
      name: 'Scout', role: 'Researcher', shape: 'bloom', color: 'teal',
      harness: 'codex', providerId: codexProviderId, permissionMode: 'full-access',
    })

    const created = await api('POST', `/v1/hosts/${hostId}/groups`, {
      name: 'Release room',
      members: [nova, forge, patch, scout].map((bot) => ({ hostId, botId: bot.id })),
    })
    const groupId = created.group.id
    console.log(`[record] group ${groupId}`)
    // Seed the room workspace like a real repo checkout so real Read/Edit tools work.
    const roomWorkspace = created.group.workspacePath
    mkdirSync(join(roomWorkspace, 'src'), { recursive: true })
    writeFileSync(join(roomWorkspace, 'README.md'), '# Release room\n\nShared workspace for the release.\n')
    writeFileSync(join(roomWorkspace, 'src', 'active.ts'), 'export const active = 1\n')

    async function groupSnapshot() {
      const result = await api('GET', `/v1/groups/${groupId}`)
      return result.group
    }

    async function waitGroupSettled({ minPosts = 1, minTurns = 0, timeoutMs = 45_000 } = {}) {
      return waitUntil(async () => {
        const group = await groupSnapshot()
        const turns = group.posts.flatMap((post) => post.turns)
        const active = turns.some((turn) => ['delivering', 'running', 'waiting'].includes(turn.status))
        const queued = turns.some((turn) => ['queued', 'waiting_host'].includes(turn.status))
        const pending = (group.pendingRequests ?? []).length > 0
        if (active || queued || pending) return null
        if (group.posts.length < minPosts || turns.length < minTurns) return null
        return group
      }, { timeoutMs, intervalMs: 200, label: 'group settled' })
    }

    // Wait for all four seat sessions to come online.
    await waitUntil(async () => {
      const group = await groupSnapshot()
      const sessions = group.members ?? []
      if (sessions.length !== 4 || sessions.some((member) => !member.sessionId)) return null
      for (const member of sessions) {
        try {
          const snapshot = await api('GET', `/v1/hosts/${hostId}/sessions/${member.sessionId}`)
          if (snapshot.session?.state !== 'live') return null
        } catch {
          return null
        }
      }
      return true
    }, { timeoutMs: 45_000, intervalMs: 300, label: 'group seats live' })

    async function postApi(text) {
      const before = await groupSnapshot()
      const result = await api('POST', `/v1/groups/${groupId}/posts`, { text })
      const group = result.group
      return waitGroupSettled({ minPosts: before.posts.length + 1, timeoutMs: 45_000 }).then(() => group)
    }

    // Seed real completed history off-camera: rich turn (fold + diff rollup + file link) and Codex usage.
    await postApi('@Nova draft the release plan')
    await postApi('@Scout measure context usage')
    await sleep(300)

    // Reload the renderer so the sidebar reads the seeded group, then reveal the window.
    await harness.showWindow()
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await sleep(1600)

    const row = page.getByRole('button', { name: /^Release room, / })
    await expectVisible(row, 'group sidebar row')
    await row.click()
    const workspace = page.locator('section[aria-label="Group workspace"]')
    await expectVisible(workspace, 'group workspace')
    const composer = workspace.locator('textarea')
    await expectVisible(composer, 'group composer')
    await sleep(900)

    async function sendMessage(text) {
      await composer.click()
      await composer.fill(text)
      await composer.press('Enter')
      await sleep(160)
      if ((await composer.inputValue()).trim() !== '') await composer.press('Enter')
    }
    let expectedPosts = (await groupSnapshot()).posts.length
    async function groupSend(text) {
      await sendMessage(text)
      expectedPosts += 1
    }
    function settle(timeoutMs = 45_000) {
      return waitGroupSettled({ minPosts: expectedPosts, timeoutMs })
    }

    const sidebar = workspace.getByRole('complementary', { name: 'Group sidebar' })
    const approvals = workspace.locator('[aria-label="Member approvals"]')
    const backgroundDock = workspace.locator('[data-chat-task-dock]')
    const queueDock = workspace.locator('[data-group-queue-count]')
    const activeTurnStop = workspace.locator('.chat-turn-status button[aria-label="Stop"]')

    // ---------------------------------------------------------------------
    // 1. Room shell: single timeline, header, Items/Members/Files.
    // ---------------------------------------------------------------------
    await expectVisible(workspace.locator('.group-transcript'), 'group transcript')
    mark('C02/C03/C22 打开 Release room：单 Group = 单 Chat 时间线；header 显示群名、Replies: Nova、派生状态 pill/note；无 Room/Thread/Chats 菜单（容器边界 C22）。', ['C02', 'C03', 'C22'])
    await beat(1400)

    await expectVisible(sidebar.locator('[aria-label="Group items"]'), 'items panel')
    mark('C18/I18 右侧可见标签为 Items / Members / Files；Items 默认展示 Needs you / Workers / Background / Recent 聚合区。', ['C18', 'I18'])
    await beat(1000)
    await workspace.getByRole('button', { name: 'Members panel' }).click()
    const novaMember = sidebar.locator('[data-group-member="Nova"]')
    await expectVisible(novaMember.locator('.group-member-seat'), 'Nova seat id')
    const novaSeatBefore = await novaMember.locator('.group-member-seat').textContent()
    mark('C04/I18 Members 面板显示每个活跃成员唯一 Seat（seat · ses_…）、角色与 presence；移除保留历史、重进换新 seat。', ['C04', 'I18'])
    await beat(1100)
    mark('切换到 Files 面板。', [])
    await beat(150)
    await workspace.getByRole('button', { name: 'Files panel' }).click()
    await expectVisible(sidebar.getByText('group-release-room', { exact: true }), 'files root')
    mark('C17/I18 Files 面板展示共享工作区树；成员 Turn 中的文件链接按 writer/group workspace 解析。', ['C17', 'I18'])
    await beat(1000)
    await workspace.getByRole('button', { name: 'Items panel' }).click().catch(() => undefined)
    await beat(400)

    // ---------------------------------------------------------------------
    // 2. Shared seat rows: fold, diff rollup, file link.
    // ---------------------------------------------------------------------
    const novaDone = workspace.locator('.group-reply').filter({ hasText: 'verified the diff in' }).first()
    await expectVisible(novaDone.locator('.group-turn-rows'), 'Nova shared rows')
    const fold = novaDone.locator('.chat-turn-fold')
    await expectVisible(fold, 'turn fold')
    mark('C01/C06/C08 真实 Seat Bridge 通过共享 projectChatTurn 渲染 Nova 已完成 Turn：Worked for 折叠条、diff rollup、assistant 行（无重复 transcript）。', ['C01', 'C06', 'C08'])
    await beat(900)
    mark('I01 点击 Worked for 折叠条展开 Turn work fold，显示真实 reasoning/tool 行。', ['I01'])
    await fold.locator('> .chat-disclosure-summary').click()
    await expectVisible(fold.locator('.chat-work'), 'expanded work')
    await beat(1100)
    mark('收起 work fold，打开 diff rollup 并点击 Show more。', [])
    await fold.locator('> .chat-disclosure-summary').click()
    await beat(250)
    const rollup = novaDone.locator('.chat-turn-diff')
    await expectVisible(rollup, 'diff rollup')
    await rollup.locator('.chat-turn-diff-row').first().click()
    await expectVisible(rollup.locator('.chat-diff-line.add').first(), 'expanded diff')
    await rollup.locator('.chat-turn-diff-more').click()
    await beat(400)
    mark('I03/C08 diff rollup 已展开：单文件 diff 行显示绿/红行，Show more 展开 6 个改动文件。', ['I03', 'C08'])
    await beat(1100)

    const fileLink = novaDone.locator('button.chat-file-link').first()
    await expectVisible(fileLink, 'group file link')
    mark('C17 点击 Turn 中的 src/change-0.ts 文件链接，打开共享工作区文件 tab。', ['C17'])
    await beat(300)
    await fileLink.click()
    await expectVisible(workspace.getByRole('tab', { name: 'change-0.ts' }), 'file tab')
    await beat(1100)
    await workspace.getByRole('button', { name: 'Close change-0.ts' }).click()
    await beat(350)

    // ---------------------------------------------------------------------
    // 3. Subagent live turn + full history.
    // ---------------------------------------------------------------------
    mark('C05/C16/I04 发送 @Nova 真实 subagent 任务：乐观 post 立即出现，Turn 由真实 Claude Agent tool 驱动。', ['C05', 'C16', 'I04'])
    await beat(250)
    await groupSend('@Nova delegate an audit of the dock')
    const subagentRow = workspace.locator('.chat-subagent-row').last()
    await expectVisible(subagentRow, 'subagent row', 40_000)
    await beat(350)
    mark('C16/I04 Subagent 行 inline 展示 label/prompt/last/operation/状态；点击展开 inline 详情。', ['C16', 'I04'])
    await subagentRow.locator('.chat-subagent-toggle').click()
    await expectVisible(subagentRow.locator('[data-chat-subagent-detail]'), 'subagent detail')
    await beat(900)
    await subagentRow.locator('.chat-subagent-open').click()
    const subView = workspace.locator('[data-chat-subagent-view]')
    await expectVisible(subView, 'subagent full history')
    await beat(450)
    mark('I04 Open 打开独立子历史视图（共享 ChatSubagentView + Main agent 状态条），显示真实子代理消息。', ['I04'])
    await beat(1200)
    await workspace.locator('.chat-subagent-bar').getByRole('button', { name: 'Main agent' }).click()
    await expectVisible(workspace.locator('.group-transcript'), 'group transcript back')
    await settle()
    await beat(350)

    // ---------------------------------------------------------------------
    // 4. Active edit diff card + background tasks.
    // ---------------------------------------------------------------------
    mark('C06/I02 发送真实 Edit 任务：活动 Turn 的 Edit diff 卡片默认折叠。', ['C06', 'I02'])
    await beat(250)
    await groupSend('@Nova edit src/active.ts and keep the turn visible')
    const activeFileCard = workspace.locator('.chat-file').last()
    await expectVisible(activeFileCard, 'active edit card', 30_000)
    await expectVisible(activeFileCard.locator('.chat-file-head'), 'active edit head')
    await beat(800)
    await activeFileCard.locator('.chat-file-head').click()
    await expectVisible(activeFileCard.locator('.chat-diff-line.add').first(), 'active diff lines')
    mark('I02 点击活动 diff 卡片展开：显示真实绿/红 diff 行，chevron 与 aria-expanded 同步。', ['I02'])
    await beat(1000)
    await settle()

    mark('C14 发送真实 background watcher 任务：进入真实 background task monitoring 场景。', ['C14'])
    await beat(250)
    await groupSend('@Nova start background watchers')
    await expectVisible(backgroundDock, 'background dock', 30_000)
    await settle()
    await beat(300)
    mark('C14/I05 两个真实后台任务在 Turn rows 与共享 Background dock 同步显示（owner: Nova）；展开 dock。', ['C14', 'I05'])
    await backgroundDock.locator('.chat-task-dock-toggle').click()
    await sleep(350)
    await beat(900)
    const novaTaskRow = backgroundDock.locator('.chat-task-dock-row').first()
    mark('I05 点击单个任务 Stop：仅停止第一个后台任务，Turn row 与 dock 同步 done。', ['I05'])
    await beat(300)
    await novaTaskRow.locator('.chat-task-dock-action').click()
    await waitUntil(async () => (await backgroundDock.textContent())?.includes('1 running · 1 done') ?? false, { label: 'dock single stop', timeoutMs: 15_000 })
    await beat(900)
    mark('I06 点击 Stop all：停止其余全部活跃后台任务，Stop all 按钮移除。', ['I06'])
    await beat(250)
    await backgroundDock.locator('.chat-task-dock-stop-all').click()
    await waitUntil(async () => (await backgroundDock.textContent())?.includes('2 done') ?? false, { label: 'dock stop all', timeoutMs: 15_000 })
    await beat(1100)

    // ---------------------------------------------------------------------
    // 5. Compact command + real Claude compact events.
    // ---------------------------------------------------------------------
    mark('C15/I21 在 room composer 输入 @Nova /compact：受众预览识别命令受众，发送真实 compact command post。', ['C15', 'I21'])
    await beat(250)
    await composer.click()
    await composer.fill('@Nova /compact')
    await beat(650)
    await composer.press('Enter')
    await expectVisible(workspace.locator('.group-command-chip').last(), 'compact command chip', 15_000)
    const compactRule = workspace.locator('.chat-compaction-row')
    await expectVisible(compactRule, 'compaction row', 45_000)
    await settle()
    await beat(300)
    mark('C15/I21 真实 Claude CLI 完成上下文压缩：Turn 内出现共享 Context compacted 分隔行（真实 token 统计），无伪造 compact 事件。', ['C15', 'I21'])
    await beat(1400)

    // ---------------------------------------------------------------------
    // 6. Handoff via real @mention in a reply.
    // ---------------------------------------------------------------------
    mark('C09/I15 发送 @Nova handoff 任务：Nova 回复 @Patch，服务端 durable reserve 后在同 post 下生成 handoff Turn。', ['C09', 'I15'])
    await beat(250)
    await groupSend('@Nova plan the handoff')
    const handoffLine = workspace.locator('.group-handoff-line').last()
    await expectVisible(handoffLine, 'handoff line', 45_000)
    await expectVisible(workspace.locator('.group-reply').filter({ hasText: 'Hand-off from Nova' }).last(), 'handoff attribution', 45_000)
    await settle()
    await beat(300)
    mark('C09/I15 Hand-off 分隔行显示“Nova asked Patch via @Patch”，目标 Patch Turn 展示 Hand-off from Nova 且带房间上下文。', ['C09', 'I15'])
    await beat(1300)

    // ---------------------------------------------------------------------
    // 7. Multi-member approvals, receipts, direct host respond.
    // ---------------------------------------------------------------------
    await groupSend('@Forge build the release')
    await expectVisible(approvals, 'Forge approval dock', 30_000)
    await groupSend('@Patch try a denied command')
    await expectVisible(approvals.locator('[data-request-member]').first(), 'approval switcher chip', 30_000)
    await waitUntil(async () => (await approvals.locator('[data-request-member]').count()) >= 2, { label: 'two waiting members', timeoutMs: 30_000 })
    await beat(400)
    mark('C12/I07/I17 两名成员同时 Waiting：Group header 状态 Waiting + note；Approval dock 多成员 switcher 保留各自卡片状态。', ['C12', 'I07', 'I17'])
    await beat(1300)
    await approvals.locator('[data-request-member]').filter({ hasText: 'Patch' }).click()
    await expectVisible(approvals.locator('.chat-card:visible').filter({ hasText: 'Patch' }), 'Patch card')
    await beat(700)
    await approvals.locator('[data-request-member]').filter({ hasText: 'Forge' }).click()
    await expectVisible(approvals.locator('.chat-card:visible').filter({ hasText: 'Forge' }), 'Forge card')
    await beat(400)
    mark('I08 点击 Forge Allow once：直接调用真实 host respondPermission，卡片消失、dock 出现 durable receipt。', ['I08'])
    await beat(250)
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Allow once' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Forge approval' }), 'Forge receipt', 15_000)
    await beat(1000)
    mark('I10 切回 Patch 点击 Deny：请求卡消失、dock 留下 Deny receipt；Forge Turn 按真实 host 语义继续回复。', ['I10'])
    await beat(250)
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Deny' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Patch approval' }), 'Patch receipt', 15_000)
    await settle()
    await beat(900)

    await groupSend('@Forge allow a session command')
    await expectVisible(approvals.locator('.chat-card:visible'), 'Forge session card', 30_000)
    mark('I09 第三次真实请求：点击 Allow for session，host 允许同类请求，dock 新增 Allow for session receipt。', ['I09'])
    await beat(300)
    await approvals.locator('.chat-card:visible').getByRole('button', { name: 'Allow for session' }).click()
    await expectVisible(workspace.locator('.group-request-receipts .chat-receipt').filter({ hasText: 'Allow for session' }), 'session receipt', 15_000)
    await settle()
    await beat(1000)

    // ---------------------------------------------------------------------
    // 8. Queue: busy Steer, Edit/Delete, Stop single, paused Send now, Escape Stop all.
    // ---------------------------------------------------------------------
    mark('C07/C11/I13 发送长任务：Turn 状态行走共享 Working + elapsed + Stop；composer 持续可输入。', ['C07', 'C11', 'I13'])
    await beat(250)
    await groupSend('@Nova long task for live status')
    await expectVisible(activeTurnStop, 'slow turn status')
    await beat(800)
    await groupSend('@Nova steer follow-up')
    await expectVisible(queueDock, 'group busy queue')
    await waitUntil(async () => (await queueDock.locator('.chat-queue-item').count()) === 1, { label: 'queued steer item', timeoutMs: 10_000 })
    await expectVisible(queueDock.locator('.chat-queue-target'), 'queue target')
    await beat(400)
    mark('C11/I11/I12 Queue 显示 → Nova 目标与 busy 说明：Steer 可用，Send now 禁用并带原因。', ['C11', 'I11', 'I12'])
    await beat(1200)
    mark('I11 点击 Steer：调用真实 host session.steer 注入运行中的 Nova Turn，队列项移除并显示 steered 记录。', ['I11'])
    await beat(250)
    await queueDock.getByRole('button', { name: 'Steer' }).click()
    await waitUntil(async () => (await workspace.locator('[data-group-queue-count]').count()) === 0, { label: 'queue cleared after steer', timeoutMs: 10_000 })
    await settle()
    await beat(700)

    await groupSend('@Nova stop before output')
    await expectVisible(activeTurnStop, 'stoppable turn status')
    await beat(300)
    await groupSend('@Nova delete this queued row')
    await groupSend('@Nova send after stop')
    await expectVisible(queueDock, 'queue with two items')
    await waitUntil(async () => (await queueDock.locator('.chat-queue-item').count()) === 2, { label: 'queue count 2', timeoutMs: 10_000 })
    await beat(300)
    mark('C11/I13 忙碌中继续入队两条：Queue 计数 2；点击第一条 Delete 仅移出队列、owner post 保留。', ['C11', 'I13'])
    await beat(250)
    await queueDock.locator('.chat-queue-item').filter({ hasText: 'delete this queued row' }).getByRole('button', { name: 'Delete' }).click()
    await waitUntil(async () => (await queueDock.locator('.chat-queue-item').count()) === 1, { label: 'queue count 1 after delete', timeoutMs: 10_000 })
    await beat(350)
    mark('C06/C13/I16 点击 Nova 状态行 Stop：真实取消 active Turn；其余 queued Turn 保留 paused，不删除历史。', ['C06', 'C13', 'I16'])
    await beat(300)
    await activeTurnStop.click()
    await waitUntil(async () => (await workspace.locator('.chat-turn-status').count()) === 0, { label: 'turn stopped', timeoutMs: 10_000 })
    await expectVisible(queueDock, 'paused queue retained')
    await expectVisible(queueDock.getByRole('button', { name: 'Resume' }), 'resume button')
    await beat(350)
    mark('I12 Stop 后 Queue 显示 Paused after stop + Resume，Send now 恢复可用；点击 Send now 立即派发 queued Turn。', ['I12'])
    await beat(300)
    await queueDock.getByRole('button', { name: 'Send now' }).click()
    await waitUntil(async () => (await workspace.locator('[data-group-queue-count]').count()) === 0, { label: 'queue cleared by send now', timeoutMs: 10_000 })
    await settle()
    await beat(800)

    mark('C13/I16 再发送可停止任务，composer 内按 Escape 触发 Stop all：取消全部活动 Turn 并回到 Stopped/Idle。', ['C13', 'I16'])
    await beat(250)
    await groupSend('@Patch stop before output')
    await expectVisible(activeTurnStop, 'Patch stoppable turn')
    await beat(300)
    await composer.click()
    await page.keyboard.press('Escape')
    await expectVisible(page.getByText('Stopped Release room').first(), 'stopped toast', 12_000)
    await waitUntil(async () => (await workspace.locator('.chat-turn-status').count()) === 0, { label: 'all turns stopped', timeoutMs: 10_000 })
    await beat(500)
    mark('C13 新 post 在 Stop 后继续：发送 @Nova after stop，group.stopped 被新 post 清除并正常完成回复。', ['C13'])
    await beat(250)
    await groupSend('@Nova after stop')
    await settle()
    await beat(800)

    // ---------------------------------------------------------------------
    // 9. Composer: Reply prefill, audience preview, context ring, quote, replies.
    // ---------------------------------------------------------------------
    await workspace.getByRole('button', { name: 'Items panel' }).click().catch(() => undefined)
    const doneArticle = workspace.locator('.group-reply').filter({ hasText: 'verified the diff in' }).first()
    await expectVisible(doneArticle.getByRole('button', { name: 'Reply to Nova' }), 'reply button')
    mark('C21/I14 点击 Turn Reply：composer 预填 @Nova，实时 audience 预览显示 Sends to Nova。', ['C21', 'I14'])
    await beat(250)
    await doneArticle.getByRole('button', { name: 'Reply to Nova' }).click()
    await expectVisible(workspace.locator('[data-group-audience]'), 'audience preview')
    await beat(1000)
    await composer.fill('@Scout')
    await expectVisible(workspace.locator('[data-chat-context-usage]'), 'context ring', 10_000)
    mark('C10/C14/C21/I14 输入 @Scout：受众实时变为 Sends to Scout；单 recipient seat 真实 Codex context usage 显示 8% ring 与 recipient 元数据。', ['C10', 'C14', 'C21', 'I14'])
    await beat(1600)
    mark('选中 assistant 文本，点击 Add to chat 将 Markdown quote 追加到 room composer。', [])
    await beat(200)
    const paragraph = doneArticle.locator('.chat-assistant p').first()
    const box = await paragraph.boundingBox()
    if (box !== null) {
      await page.mouse.move(box.x + 1, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + Math.min(box.width - 2, 260), box.y + box.height / 2, { steps: 8 })
      await page.mouse.up()
      await sleep(250)
      const quoteButton = workspace.locator('[data-chat-selection-quote]')
      if (await quoteButton.isVisible().catch(() => false)) {
        await quoteButton.click()
        await waitUntil(async () => {
          const value = await composer.inputValue()
          return /^@Nova\s[\s\S]*>/u.test(value)
        }, { label: 'quote auto mention + quote', timeoutMs: 5000, intervalMs: 80 })
        await expectVisible(workspace.locator('[data-group-audience]'), 'quote audience')
        mark('C21/I14 quote 已追加：composer 自动补 @Nova 提及并显示 Sends to Nova 受众预览。', ['C21', 'I14'])
        await beat(1400)
      }
    }
    await composer.fill('')
    const replies = workspace.locator('button[data-group-replies]')
    mark('打开 Replies 默认回复者选择器。', [])
    await replies.click()
    await expectVisible(page.getByRole('menuitemradio', { name: 'All bots' }), 'reply mode menu')
    await beat(500)
    await page.getByRole('menuitemradio', { name: 'All bots' }).click()
    await waitUntil(async () => (await workspace.locator('.group-header-replies').getAttribute('data-group-reply-mode')) === 'all', { label: 'reply mode all', timeoutMs: 5000 })
    await beat(350)
    mark('C10/I14 切换 All bots：默认回复者与 audience 预览随 ReplyMode 实时更新。', ['C10', 'I14'])
    await beat(1100)
    await replies.click()
    await page.getByRole('menuitemradio', { name: /Nova/ }).click()
    await beat(500)

    // ---------------------------------------------------------------------
    // 10. Worker strip: real icodectl dispatch, Open independent session, Stop.
    // ---------------------------------------------------------------------
    mark('C19 发送 worker 任务：真实 icodectl 派发独立 Worker Session，Group Worker strip 显示（非 seat background task）。', ['C19'])
    await beat(250)
    await groupSend('@Nova dispatch a worker')
    const strip = workspace.locator('[data-group-worker-strip]')
    await expectVisible(strip, 'worker strip', 45_000)
    await sleep(1200)
    await beat(800)
    mark('I19 点击 Worker strip Open：离开 Group 打开独立 Worker Worktree Session（与 seat background task 分离）。', ['I19'])
    await beat(250)
    await strip.getByRole('button', { name: 'Open' }).click()
    await waitUntil(async () => (await page.locator('section[aria-label="Group workspace"]').count()) === 0, { label: 'worker opened', timeoutMs: 15_000 })
    await beat(1400)
    await page.getByRole('button', { name: /^Release room, / }).click()
    await expectVisible(workspace, 'group workspace after worker')
    await expectVisible(strip, 'worker strip after return')
    await beat(500)
    mark('I19 返回 Group 并点击 Worker strip Stop：停止独立 Worker，不影响 seat background task 历史。', ['I19'])
    await beat(250)
    await strip.getByRole('button', { name: 'Stop', exact: true }).click()
    await waitUntil(async () => (await strip.getByRole('button', { name: 'Stop', exact: true }).count()) === 0, { label: 'worker stopped', timeoutMs: 15_000 })
    await settle()
    await beat(900)

    // ---------------------------------------------------------------------
    // 11. Member remove keeps old seat history frozen; re-add gets a new seat.
    // ---------------------------------------------------------------------
    await workspace.getByRole('button', { name: 'Members panel' }).click()
    const forgeRow = sidebar.locator('[data-group-member="Forge"]')
    await expectVisible(forgeRow, 'Forge member row')
    const forgeSeatBefore = await forgeRow.locator('.group-member-seat').textContent()
    mark('C04/C06 移除 Forge：旧 seat 保留历史不再 active，历史 Turn 回退到冻结 journal 快照。', ['C04', 'C06'])
    await beat(250)
    await forgeRow.click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name: 'Remove Forge from room…' }).click()
    const confirm = page.getByRole('dialog', { name: 'Remove Forge from Release room?' })
    await confirm.getByRole('button', { name: 'Remove', exact: true }).click()
    const frozenNote = workspace.locator('.group-turn-note').filter({ hasText: 'Frozen snapshot' }).first()
    await expectVisible(frozenNote, 'frozen mark', 15_000)
    await frozenNote.scrollIntoViewIfNeeded().catch(() => undefined)
    await beat(600)
    mark('C04/C06 Forge 已移除：旧 seat 的历史 Turn 明确标记 Frozen snapshot / Member removed，旧历史仍可读。', ['C04', 'C06'])
    await beat(1300)
    mark('在 Manage members 中重新勾选 Forge 并应用。', [])
    await sidebar.getByRole('button', { name: 'Add or remove members' }).click()
    const manage = page.getByRole('dialog', { name: 'Manage members' })
    await expectVisible(manage, 'manage members dialog')
    await manage.getByRole('checkbox', { name: /Forge/ }).check()
    await manage.getByRole('button', { name: 'Apply changes' }).click()
    await expectVisible(forgeRow.locator('.group-member-seat'), 're-added Forge seat', 15_000)
    const forgeSeatAfter = await forgeRow.locator('.group-member-seat').textContent()
    if (forgeSeatAfter === forgeSeatBefore) throw new Error(`Forge re-add reused old seat ${forgeSeatBefore}`)
    mark('C04 重新加入 Forge 创建全新 seat（与旧 seat 不同），旧历史仍可读；删除 Group 才真正移除全部 seats。', ['C04'])
    await beat(1200)

    // ---------------------------------------------------------------------
    // 12. Final overview: design baseline / gaps / regressions.
    // ---------------------------------------------------------------------
    mark('切回 Items 面板查看最终聚合状态。', [])
    await workspace.getByRole('button', { name: 'Items panel' }).click()
    await sleep(400)
    mark('C18/I18 回到 Items 四区聚合与成员过滤；C20/C22 后置概念（Room/Thread、remote member、peer mail、automation post、非 Claude compact、非 Codex context window、离线完整子历史等）不在产品伪造；I20 2560×1440 明暗截图与 I22 Worktree/Bot Chat 回归由独立截图与测试覆盖。', ['C18', 'I18', 'C20', 'C22', 'I20', 'I22'])
    await beat(1700)
    mark('真实 Electron + 真实 embedded Go API/host + 真实 bridge + 真实 Claude/Codex CLI 演示结束。', [])
    await beat(1200)

    const video = page.video()
    await page.close().catch(() => {})
    closeWall = Date.now()
    const videoPath = video ? await video.path() : null
    await harness.close()
    if (!videoPath) throw new Error('Playwright did not produce a video recording')
    const rawVideo = join(RAW_DIR, 'group-chat.webm')
    rmSync(rawVideo, { force: true })
    copyFileSync(videoPath, rawVideo)
    writeFileSync(join(RAW_DIR, 'timeline.json'), JSON.stringify({
      startedAt,
      closeWall,
      timing: harness.timing,
      rawVideo: 'raw/group-chat.webm',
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
        const rawVideo = join(RAW_DIR, 'group-chat-failed.webm')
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
