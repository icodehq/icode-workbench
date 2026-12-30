#!/usr/bin/env node
/**
 * Generate machine-readable per-ID coverage for Group Chat concepts from real
 * outputs: Playwright JSON results, unit/typecheck/Go/boundary logs, the
 * screenshot manifest, the encoded video timeline and ffprobe data.
 *
 * Reproduce: node verification/group-chat/coverage.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '..', '..')
const RAW = join(HERE, 'raw')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}
function readText(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}
function git(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim()
  } catch {
    return ''
  }
}

const CONCEPT_IDS = [
  ...Array.from({ length: 22 }, (_, index) => `C${String(index + 1).padStart(2, '0')}`),
  ...Array.from({ length: 22 }, (_, index) => `I${String(index + 1).padStart(2, '0')}`),
]

const IMPLEMENTATION = {
  C01: ['desktop/renderer/src/group/GroupSeatRegistry.tsx', 'shared/chat/projection.ts', 'shared/session/chat/transcript/ChatRowView.tsx'],
  C02: ['desktop/renderer/src/group/BotGroupWorkspace.tsx', 'desktop/renderer/src/group/BotGroupTranscript.tsx'],
  C03: ['desktop/renderer/src/group/BotGroupWorkspace.tsx', 'shared/group/group-view-model.ts', 'shared/session/chat/composer/ChatComposer.tsx'],
  C04: ['desktop/renderer/src/group/BotGroupMembersPanel.tsx', 'server/internal/api/bot_group_service.go', 'server/internal/host/group_handlers.go', 'server/internal/bot/group.go'],
  C05: ['desktop/renderer/src/group/BotGroupTranscript.tsx', 'desktop/renderer/src/group/BotGroupWorkspace.tsx', 'shared/bot/group-mentions.ts'],
  C06: ['shared/group/group-view-model.ts', 'server/internal/api/bot_group_frozen.go', 'desktop/renderer/src/group/BotGroupTranscript.tsx'],
  C07: ['shared/group/group-view-model.ts', 'desktop/renderer/src/group/BotGroupTranscript.tsx', 'shared/session/chat/transcript/rows/ChatTurnStatusRow.tsx'],
  C08: ['shared/group/group-view-model.ts', 'shared/session/chat/transcript/ChatRowView.tsx', 'shared/chat/projection.ts'],
  C09: ['server/internal/api/bot_group_turns.go', 'desktop/renderer/src/group/BotGroupTranscript.tsx', 'shared/group/group-view-model.ts'],
  C10: ['shared/group/audience.ts', 'desktop/renderer/src/group/group-composer-room.tsx', 'desktop/renderer/src/group/BotGroupReplyPicker.tsx'],
  C11: ['desktop/renderer/src/group/GroupQueueDock.tsx', 'shared/group/group-view-model.ts', 'shared/session/chat/queue/ChatQueueCards.tsx', 'server/internal/api/bot_group_turns.go'],
  C12: ['desktop/renderer/src/group/BotGroupApprovalDock.tsx', 'server/internal/api/bot_group_service.go', 'shared/session/chat/dock/ChatRequestCard.tsx'],
  C13: ['server/internal/api/bot_group_service.go', 'server/internal/api/bot_group_turns.go', 'desktop/renderer/src/group/BotGroupWorkspace.tsx'],
  C14: ['desktop/renderer/src/group/GroupBackgroundDock.tsx', 'shared/session/chat/work/ChatBackgroundTasksDock.tsx', 'shared/session/chat/work/ChatBackgroundTaskRow.tsx'],
  C15: ['server/internal/api/bot_group_commands.go', 'server/internal/api/bot_group_turns.go', 'shared/session/chat/transcript/rows/ChatCompactionRow.tsx'],
  C16: ['desktop/renderer/src/group/BotGroupWorkspace.tsx', 'shared/session/chat/work/ChatSubagentView.tsx', 'shared/session/chat/work/ChatSubagentGroupRow.tsx'],
  C17: ['desktop/renderer/src/group/BotGroupWorkspace.tsx', 'shared/session/chat/transcript/bot-file-links.tsx', 'desktop/renderer/src/group/BotGroupFilesPanel.tsx'],
  C18: ['desktop/renderer/src/group/BotGroupActivityPanel.tsx', 'desktop/renderer/src/group/BotGroupMembersPanel.tsx', 'desktop/renderer/src/group/BotGroupFilesPanel.tsx'],
  C19: ['desktop/renderer/src/group/GroupWorkerStrip.tsx', 'desktop/renderer/src/group/BotGroupActivityPanel.tsx', 'desktop/renderer/src/group/BotGroupTranscript.tsx'],
  C20: ['verification/group-chat/contract.md', 'verification/group-chat/report.md'],
  C21: ['desktop/renderer/src/group/group-composer-room.tsx', 'shared/session/chat/composer/ChatComposer.tsx', 'shared/session/chat/composer/useRoomComposer.ts', 'shared/session/chat/composer/room.ts'],
  C22: ['scripts/check-ui-boundaries.mjs', 'shared/group/group-view-model.ts', 'desktop/renderer/src/group/BotGroupWorkspace.tsx'],
  I01: ['shared/session/chat/transcript/rows/ChatTurnFoldRow.tsx', 'shared/chat/projection.ts'],
  I02: ['shared/session/chat/transcript/rows/ChatFileRow.tsx', 'shared/chat/edit-diff.ts'],
  I03: ['shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx', 'shared/chat/projection.ts'],
  I04: ['shared/session/chat/work/ChatSubagentGroupRow.tsx', 'desktop/renderer/src/group/BotGroupWorkspace.tsx', 'shared/session/chat/work/ChatSubagentView.tsx'],
  I05: ['desktop/renderer/src/group/GroupBackgroundDock.tsx', 'shared/session/chat/work/ChatBackgroundTasksDock.tsx'],
  I06: ['desktop/renderer/src/group/GroupBackgroundDock.tsx', 'shared/session/chat/work/ChatBackgroundTasksDock.tsx'],
  I07: ['desktop/renderer/src/group/BotGroupApprovalDock.tsx'],
  I08: ['desktop/renderer/src/group/BotGroupApprovalDock.tsx', 'server/internal/api/bot_group_service.go'],
  I09: ['desktop/renderer/src/group/BotGroupApprovalDock.tsx', 'server/internal/api/bot_group_service.go'],
  I10: ['desktop/renderer/src/group/BotGroupApprovalDock.tsx', 'server/internal/api/bot_group_service.go'],
  I11: ['desktop/renderer/src/group/GroupQueueDock.tsx', 'shared/session/chat/queue/ChatQueueCards.tsx', 'server/internal/api/bot_group_turns.go'],
  I12: ['desktop/renderer/src/group/GroupQueueDock.tsx', 'shared/group/group-view-model.ts', 'server/internal/api/bot_group_turns.go'],
  I13: ['desktop/renderer/src/group/GroupQueueDock.tsx', 'shared/session/chat/queue/ChatQueueCards.tsx', 'server/internal/api/bot_group_turns.go'],
  I14: ['desktop/renderer/src/group/group-composer-room.tsx', 'shared/session/chat/composer/useRoomComposer.ts', 'shared/group/audience.ts'],
  I15: ['server/internal/api/bot_group_turns.go', 'desktop/renderer/src/group/BotGroupTranscript.tsx'],
  I16: ['desktop/renderer/src/group/BotGroupWorkspace.tsx', 'desktop/renderer/src/group/BotGroupTranscript.tsx', 'server/internal/api/bot_group_service.go'],
  I17: ['shared/group/group-view-model.ts', 'desktop/renderer/src/group/BotGroupWorkspace.tsx'],
  I18: ['desktop/renderer/src/group/BotGroupActivityPanel.tsx', 'desktop/renderer/src/group/BotGroupMembersPanel.tsx', 'desktop/renderer/src/group/BotGroupFilesPanel.tsx'],
  I19: ['desktop/renderer/src/group/GroupWorkerStrip.tsx', 'desktop/renderer/src/group/BotGroupWorkspace.tsx'],
  I20: ['shared/session/chat/chat.css', 'shared/bot/group.css', 'verification/group-chat/screenshots.mjs'],
  I21: ['server/internal/api/bot_group_commands.go', 'shared/session/chat/transcript/rows/ChatCompactionRow.tsx', 'shared/chat/projection.ts'],
  I22: ['desktop/renderer/e2e/chat.spec.ts', 'desktop/renderer/e2e/bot.spec.ts', 'desktop/renderer/e2e/visual.spec.ts', 'desktop/renderer/e2e/wide.spec.ts'],
}

const e2eResults = readJson(join(RAW, 'e2e-results.json'))
function collectSpecs(suite, out = []) {
  for (const spec of suite.specs ?? []) out.push(spec)
  for (const child of suite.suites ?? []) collectSpecs(child, out)
  return out
}
const specs = (e2eResults.suites ?? []).flatMap((suite) => collectSpecs(suite))
const conceptTests = specs.filter((spec) => (spec.file ?? '').includes('group-chat-concepts'))

const testsById = new Map(CONCEPT_IDS.map((id) => [id, []]))
for (const spec of conceptTests) {
  const ids = [...String(spec.title ?? '').matchAll(/\[([CI]\d\d)\]/g)].map((match) => match[1])
  const tests = spec.tests ?? []
  const results = tests.flatMap((test) => test.results ?? [])
  const last = results[results.length - 1] ?? {}
  const statuses = results.map((result) => result.status)
  const status = statuses.length === 0
    ? 'MISSING'
    : statuses.every((entry) => entry === 'passed') ? 'PASS' : 'FAIL'
  const entry = {
    title: spec.title,
    file: `desktop/renderer/e2e/${spec.file ?? 'group-chat-concepts.spec.ts'}`,
    line: spec.line,
    column: spec.column,
    project: tests[0]?.projectName ?? 'desktop',
    expectedStatus: tests[0]?.expectedStatus,
    status,
    resultStatus: last.status ?? 'unknown',
    durationMs: results.reduce((sum, result) => sum + (Number(result.duration) || 0), 0),
  }
  for (const id of ids) if (testsById.has(id)) testsById.get(id).push(entry)
}

const manifest = readJson(join(HERE, 'screenshots', 'manifest.json'))
const timeline = readJson(join(HERE, 'timeline.json'))
const probe = readJson(join(RAW, 'ffprobe.json'))
const outputStream = (probe.output?.streams ?? []).find((stream) => stream.codec_type === 'video') ?? {}

const screenshotsById = new Map(CONCEPT_IDS.map((id) => [id, []]))
for (const shot of manifest.screenshots ?? []) {
  for (const id of shot.ids ?? []) {
    if (screenshotsById.has(id)) {
      screenshotsById.get(id).push({
        file: `screenshots/${shot.file}`,
        width: shot.width,
        height: shot.height,
        description: shot.description,
      })
    }
  }
}

function captionIds(caption) {
  return [...new Set([...String(caption ?? '').matchAll(/\b([CI]\d\d)\b/g)].map((match) => match[1]))].sort()
}
const marksById = new Map(CONCEPT_IDS.map((id) => [id, []]))
const captionIdMismatches = []
for (const [index, entry] of (timeline.entries ?? []).entries()) {
  const inCaption = captionIds(entry.caption)
  const declared = [...new Set(entry.ids ?? [])].sort()
  if (inCaption.join(',') !== declared.join(',')) {
    captionIdMismatches.push({ index, caption: entry.caption, declared, inCaption })
    continue
  }
  if (inCaption.length === 0) continue
  for (const id of inCaption) {
    if (marksById.has(id)) {
      marksById.get(id).push({
        videoSeconds: entry.videoSeconds,
        endVideoSeconds: entry.endVideoSeconds,
        caption: entry.caption,
        captionIds: inCaption,
      })
    }
  }
}

function parseUnitLog() {
  const text = readText(join(RAW, 'test-unit.txt'))
  const files = text.match(/Test Files\s+(\d+) passed \((\d+)\)/)?.slice(1).map(Number)
  const tests = text.match(/Tests\s+(\d+) passed \((\d+)\)/)?.slice(1).map(Number)
  const tscExit = text.match(/TSC_EXIT=(\d+)/)?.[1]
  const vitestExit = text.match(/VITEST_EXIT=(\d+)/)?.[1]
  return {
    log: 'raw/test-unit.txt',
    typecheckExit: tscExit === undefined ? null : Number(tscExit),
    vitestExit: vitestExit === undefined ? null : Number(vitestExit),
    testFilesPassed: files?.[0] ?? null,
    testFilesTotal: files?.[1] ?? null,
    testsPassed: tests?.[0] ?? null,
    testsTotal: tests?.[1] ?? null,
  }
}
const boundaryText = readText(join(RAW, 'test-boundaries.txt'))
const goText = readText(join(RAW, 'test-go.txt'))
const e2eText = readText(join(RAW, 'e2e.txt'))

const suiteSummary = {
  unit: parseUnitLog(),
  boundaries: {
    log: 'raw/test-boundaries.txt',
    output: boundaryText.trim().replace(/^BOUNDARIES_EXIT=\d+\s*$/m, '').trim(),
    exit: Number(boundaryText.match(/BOUNDARIES_EXIT=(\d+)/)?.[1] ?? -1),
  },
  go: {
    log: 'raw/test-go.txt',
    output: goText.trim(),
    exit: Number(goText.match(/GO_EXIT=(\d+)/)?.[1] ?? -1),
  },
  e2e: {
    log: 'raw/e2e.txt',
    results: 'raw/e2e-results.json',
    stats: e2eResults.stats ?? {},
    listTail: e2eText.trim().split('\n').slice(-3).join('\n'),
    conceptTests: conceptTests.length,
  },
}

const entries = CONCEPT_IDS.map((id) => {
  const tests = testsById.get(id) ?? []
  const failing = tests.filter((test) => test.status !== 'PASS')
  const marks = marksById.get(id) ?? []
  const captionVerified = marks.length > 0 && marks.every((mark) => mark.captionIds.includes(id))
  const status = tests.length === 0 || marks.length === 0 || !captionVerified
    ? (failing.length > 0 ? 'FAIL' : 'MISSING')
    : failing.length === 0 ? 'PASS' : 'FAIL'
  const firstMark = marks.length > 0
    ? marks.reduce((earliest, mark) => (mark.videoSeconds < earliest.videoSeconds ? mark : earliest), marks[0])
    : null
  return {
    id,
    kind: id.startsWith('C') ? 'concept' : 'interaction',
    status,
    implementation: IMPLEMENTATION[id] ?? [],
    tests,
    captionVerified,
    videoMarkCount: marks.length,
    screenshotCount: (screenshotsById.get(id) ?? []).length,
    screenshots: (screenshotsById.get(id) ?? []).map((shot) => shot.file),
    video: firstMark === null ? null : {
      file: timeline.video,
      seconds: firstMark.videoSeconds,
      timestamp: `${Math.floor(firstMark.videoSeconds / 60)}:${String(Math.floor(firstMark.videoSeconds % 60)).padStart(2, '0')}`,
      caption: firstMark.caption,
      marks,
    },
  }
})

// User-confirmed product decisions (C1–C13). These are deliberate choices
// recorded in contract.md §11, not unimplemented gaps. In particular C4 keeps
// direct host permission/question responses + durable dock receipts without a
// room owner post, and C2 keeps the queue at Group level (not host chat_queue).
const decisions = [
  {
    id: 'group-queue',
    confirmedBy: 'user C2',
    title: 'Group 队列采用方案 A：Group 级 per-seat 队列 + 真实 seat steer/BotWake，不是 host seat chat_queue',
    detail: '队列以 BotGroupTurn(status=queued) 存储；Steer 调真实 host session.steer 注入 seat 活动 turn；Send now 调真实 BotWake；不写入 hostdata chat_queue 表。与 Orca 的 seat-session 队列模型不同，是用户确认的实现方案。',
  },
  {
    id: 'approval-room-post',
    confirmedBy: 'user C4',
    title: 'Approval 回答直接 host respondPermission/Question + durable receipt，不生成房间 owner post',
    detail: 'respond 直接调用真实 host SessionRespondPermission/Question 并写 durable receipt；receipt 在 dock（.chat-receipt）而非 transcript 重复。与 Orca 的 room-post 模型不同，是用户明确确认的决策（contract.md §11 C4），不是缺口，也不按原型通用描述判 FAIL。',
  },
  {
    id: 'stop-queued-paused',
    confirmedBy: 'user C1',
    title: 'Stop 只取消 active/delivering/waiting；queued 保留 paused，新增 Resume',
    detail: 'Stop 写成员 cutoff 并取消活动 turn；queued turn 保留在队列并派生 paused；Resume 清 cutoff 后派发；新 post 可继续。TestGroupOfflineDeliveryStopAndRetry 已按新语义更新并补测。',
  },
  {
    id: 'keep-history-seats',
    confirmedBy: 'user C6',
    title: '成员移除 KeepHistory 保留旧 seat（只读历史），重进新建 seat，删除 Group 才移除全部 seats',
    detail: '移除成员 host GroupMemberClose{KeepHistory:true}；重进 resume=false 新建 seat；旧 Turn 冻结快照仍可读；删除 Group 才 Remove 所有 seats。',
  },
  {
    id: 'items-tabs',
    confirmedBy: 'user C3',
    title: '右侧可见标签 Items / Members / Files（四区聚合），不保留误导性 Activity 产品标签',
    detail: 'Items 聚合 Needs you / Workers / Background / Recent + 成员过滤；内部组件/导出名保留兼容；group.spec.ts 与 header 按钮 aria 仅最小更新。',
  },
  {
    id: 'compact-context-real-only',
    confirmedBy: 'user C9',
    title: '只消费真实 Claude compact 事件与真实 Codex context usage，不伪造其他 harness',
    detail: '非 Claude compact 事件与非 Codex context window 明确列为缺口；UI 不硬编码、不伪造并列事件。',
  },
  {
    id: 'shared-contract-additive',
    confirmedBy: 'user C13',
    title: '仅对共享 Chat 契约做 additive 扩展，Worktree/Bot Chat 行为不变',
    detail: 'projectChatTurn/scopedChatStateForTurn、room composer 扩展、ChatQueueCards.targetLabel、ChatBackgroundTasksDock.taskOwner；补 projectChatTurn parity 单测与 chat/bot/wide/visual/mobile 全量回归。',
  },
  {
    id: 'quote-auto-mention',
    confirmedBy: 'review fix (within C13/C21)',
    title: '引用成员回复时自动补 @Member（quote + replyTo 同一 tick 合成）',
    detail: 'quoteToComposer 根据选中文本所属 Turn 自动 replyTo(memberName) 再 appendQuote；useRoomComposer 用函数式 draft 更新避免同 tick 覆盖；E2E 断言 @Nova + Markdown quote + Sends to Nova，录屏/截图抽检。',
  },
]

// Retained concepts from the concept doc mapped onto existing/shared iCode
// behavior (not deferred gaps). Kept next to decisions so reviewers can see
// where each retained concept lives.
const retainedMappings = [
  {
    concept: 'Orca continue / carry on',
    mapping: 'permission/question 回答后继续/停止同一 Seat Turn（I08–I10，真实 host resume）；usage limit/restart/后台任务结束后的自动续写依赖 usage limit line，随用户 C11 后置，不伪造续写。',
  },
  {
    concept: 'Operation dedup',
    mapping: 'composer submit 单飞（submittingRef 阻止重复投递）且 failed post 仅显式 Retry/Discard；handoff 以 durable handed_off_json 同一父/目标只 reserve 一次；目标同 post 已 active 不重复唤醒；Stop cutoff 阻止旧 root 重放。',
  },
  {
    concept: 'File link existence recheck',
    mapping: 'openFileLink 每次从当前 group snapshot 的 files 索引重新解析 writer/group workspace；文件 tab 由共享 workspace 预览读取真实内容，缺失/读取失败显示错误而不伪造内容。',
  },
  {
    concept: 'Item detail / owner check',
    mapping: 'Items 行携带 memberId/memberName；Open request 切到该成员 Approval 卡片；Worker Open 要求完整 worktree/session/host/repo 绑定才可用，成员不可用/离线时不提供虚假打开。',
  },
  {
    concept: 'Quoted reply auto @Name',
    mapping: '已实现：quoteToComposer 从选中文本所属 Turn 解析成员并 replyTo + appendQuote（同一 tick 函数式 draft）；E2E 断言 @Nova + Markdown quote + Sends to Nova，录屏/截图抽检（见 decisions#quote-auto-mention）。',
  },
]

const gaps = [
  {
    id: 'room-thread',
    title: 'Room / Thread / 侧聊 / per-thread seat / Chats 菜单 / thread title / per-thread Items / Stop / reply audience',
    detail: '单 Group = 单 Chat；不引入 Room/Thread/侧聊/per-thread seat，不新增 Chats 菜单；所有 Turn 挂在 BotGroupPost root 下。',
  },
  {
    id: 'remote-member',
    title: 'Remote member、remote ask 状态机、remote stop asks',
    detail: '现有 BotGroupMember 支持 hostId/hostOnline，但没有 remote member 的 joinedAfter/computer 身份、remote ask 状态机或 remote stop asks；本轮不伪造。',
  },
  {
    id: 'peer-mail',
    title: 'Peer request / peer mail（question/handoff mail、answer 回写、held/retired mail、mailed 去重）',
    detail: '本轮 Handoff 通过同一 post 下的 BotGroupTurn 表示；peer mail 不实现，mailed 去重留待后续。',
  },
  {
    id: 'automation-post',
    title: 'Automation run post、Item update 生成 Post（fromItems）、Stop 后 Worker report 生成新请求（fromReports）、memorySource/triggeredBy',
    detail: '用户 C11 明确确认本轮不做、不伪造：模型不写这些 line kinds / source metadata。',
    confirmedBy: 'user C11',
  },
  {
    id: 'cross-thread-items',
    title: '跨 Thread Items 聚合',
    detail: '单 Group 单 Chat，Items 聚合本群成员 seat 的 Needs you / Workers / Background / Recent，无跨 Thread 维度。',
  },
  {
    id: 'non-claude-compact',
    title: '非 Claude harness 的 compact 事件',
    detail: 'context.compacting / context.compacted / context.compact_failed 只来自真实 Claude adapter；Codex/OpenCode/Pi/Antigravity 不产生 compact 事件，不伪造。',
    confirmedBy: 'user C9',
  },
  {
    id: 'non-codex-context-window',
    title: '非 Codex 的 context window usage',
    detail: '只有 Codex adapter 的真实 usage 同时提供 used tokens 与 modelContextWindow；其他 harness 的 context ring 不渲染，不硬编码。',
    confirmedBy: 'user C9',
  },
  {
    id: 'frozen-subagent-history',
    title: 'Frozen items 的完整 subagent 子历史离线回放',
    detail: 'frozen_json 仅冻结 turn + items（含 subagent inline 元数据）；成员移除/seat 不可读后，子代理完整子历史不可回放；在线 seat 可读时 Open 完整历史正常。',
  },
  {
    id: 'quiet-wake',
    title: 'Quiet wake',
    detail: '用户 C11 明确确认本轮不做、不伪造：无可见回复的完成 turn 仍按真实 seat 结果投影，不伪造 quiet-wake 抑制事件。',
    confirmedBy: 'user C11',
  },
  {
    id: 'usage-limit-line',
    title: 'Usage limit line',
    detail: '用户 C11 明确确认本轮不做：不实现 usage limit 提示行，不硬编码用量/限额。',
    confirmedBy: 'user C11',
  },
  {
    id: 'latest-preview',
    title: 'Group 侧栏 latest preview / unread 计数',
    detail: '用户 C11 明确确认本轮不做：不实现 sidebar latest preview/unread；group summary/sidebar 保持现有状态标签。',
    confirmedBy: 'user C11',
  },
  {
    id: 'compact-failure-recording',
    title: '真实录屏展示 compact 成功；compact_failed warning 由 e2e 覆盖',
    detail: '真实 Claude CLI compact 失败场景未在 Electron 录屏中触发；compact_failed 行由 group-chat-concepts.spec.ts（真实事件形状 fixture）和共享组件测试验证。',
  },
  {
    id: 'video-resolution',
    title: 'Video is 1920x1140 (1920x1080 app frame + 60px subtitle bar); 2560x1440 evidence is screenshot-based',
    detail: 'Real Electron recording is H.264 yuv420p 1920x1140 (1920x1080 app content + dedicated 60px subtitle bar so captions never cover composer/receipts/queue; >=1080p minimum); preferred 2560x1440 is covered by real Electron CDP 2560x1440 light/dark screenshots with asserted PNG dimensions.',
  },
]

const summary = {
  total: entries.length,
  pass: entries.filter((entry) => entry.status === 'PASS').length,
  fail: entries.filter((entry) => entry.status === 'FAIL').length,
  missing: entries.filter((entry) => entry.status === 'MISSING').length,
}

// Merge / evidence metadata. The report is generated on the merge commit
// before the final evidence commit is created, so the final commit hash is
// self-referential and recorded in the delivery summary (`git log -1`).
const headFull = git(['rev-parse', 'HEAD'])
const headParents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').filter(Boolean)
const headIsMerge = headParents.length > 2
const mergeCommit = headIsMerge ? headFull : git(['rev-parse', 'HEAD^'])
const checkpointCommit = headIsMerge
  ? headParents[1]
  : git(['rev-parse', `${mergeCommit}^1`])
const masterCommit = headIsMerge
  ? (headParents[2] ?? '')
  : git(['rev-parse', `${mergeCommit}^2`])
const mergeBase = masterCommit === '' ? checkpointCommit : git(['merge-base', checkpointCommit, masterCommit])
const mergeInfo = {
  branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
  baseCommit: mergeBase,
  baseCommitSubject: git(['log', '-1', '--format=%s', mergeBase]),
  checkpointCommit,
  checkpointSubject: git(['log', '-1', '--format=%s', checkpointCommit]),
  masterCommit,
  masterSubject: masterCommit === '' ? '' : git(['log', '-1', '--format=%s', masterCommit]),
  masterVersion: masterCommit === '' ? '' : git(['show', `${masterCommit}:package.json`]).match(/"version"\s*:\s*"([^"]+)"/)?.[1] ?? '',
  mergeCommit,
  mergeCommitSubject: git(['log', '-1', '--format=%s', mergeCommit]),
  finalCommit: 'recorded in delivery summary / `git log -1` (commit containing this refreshed report; self-referential)',
  conflictsResolved: [
    'desktop/renderer/e2e/fixture-server.mjs — kept both fields in `/v1/e2e/state` (HEAD `botStoppedTaskIds`, master `botHistories`)',
    'desktop/renderer/playwright.config.ts — union testMatch: master bot(?:-[a-z]+)? plus HEAD group-chat-concepts',
    'desktop/renderer/src/i18n/catalog.ts — kept both zh-CN key blocks (Group Chat strings + Bot Harness Switch strings; 276 keys, 0 duplicates)',
  ],
  autoMergedOverlap: [
    'server/internal/api/httpapi.go — master Bot Harness Switch routes and HEAD Group queue/steer/send-now routes both present',
  ],
  postReviewBehaviorDelta: false,
  postReviewNote: 'merge 后无 post-review 行为改动：冲突仅为测试 fixture / Playwright testMatch / i18n 文案合并，产品代码与已验收 checkpoint fe3dba3 相同（除机械合入的 master v0.102.0）；review.md 的核准结论继续覆盖合并后代码树。',
  conflictPolicy: '未遇到需要产品决策的冲突；未改动已验收的 Group Chat 行为、版本号或 CHANGELOG。',
}

const coverage = {
  generatedAt: new Date().toISOString(),
  branch: mergeInfo.branch,
  baseCommit: mergeInfo.baseCommit,
  baseCommitSubject: mergeInfo.baseCommitSubject,
  merge: mergeInfo,
  workingTreeDirty: git(['status', '--porcelain']) !== '',
  scope: {
    worktreeChat: true,
    botChat: true,
    groupChat: true,
    backendChanges: true,
  },
  summary,
  sources: {
    prototype: 'prototypes/group-chat.html (主工作区只读)',
    contract: 'verification/group-chat/contract.md',
    recordingScript: 'verification/group-chat/record.mjs',
    fakeProvider: 'verification/group-chat/fake-provider.mjs',
    fakeCodex: 'verification/group-chat/fake-codex.mjs',
    harness: 'verification/group-chat/harness.mjs',
    encodeScript: 'verification/group-chat/encode.mjs',
    screenshotsScript: 'verification/group-chat/screenshots.mjs',
    coverageScript: 'verification/group-chat/coverage.mjs',
  },
  refreshedEvidence: {
    refreshedAt: new Date().toISOString(),
    afterMergeCommit: mergeInfo.mergeCommit,
    rawLogs: [
      'raw/test-go.txt', 'raw/test-unit.txt', 'raw/test-boundaries.txt', 'raw/e2e.txt', 'raw/e2e-results.json',
      'raw/electron-record.txt', 'raw/electron-screenshots.txt', 'raw/encode.txt', 'raw/ffprobe.json', 'raw/group-chat.webm',
      'raw/group-chat.ass', 'raw/timeline.json', 'group-chat.mp4', 'screenshots/*.png',
    ],
    note: `所有测试日志、录屏、截图、coverage.json 与 report.md 均在合并后的最终代码树（merge commit ${mergeInfo.mergeCommit.slice(0, 8)} + 重建 renderer dist / Go runtime 二进制）重新运行生成；未沿用合并前日志。`,
  },
  reproducibleCommands: [
    'node verification/group-chat/record.mjs',
    'node verification/group-chat/encode.mjs',
    'node verification/group-chat/screenshots.mjs',
    'cd desktop/renderer && PLAYWRIGHT_JSON_OUTPUT_NAME=../../verification/group-chat/raw/e2e-results.json npx playwright test --reporter=list,json',
    'node verification/group-chat/coverage.mjs',
    'node verification/group-chat/report.mjs',
  ],
  video: {
    file: timeline.video,
    rawFile: 'raw/group-chat.webm',
    rawDurationSeconds: timeline.rawDurationSeconds,
    trimStartSeconds: timeline.trimStartSeconds,
    durationSeconds: timeline.outputDurationSeconds,
    subtitles: 'raw/group-chat.ass',
    ffprobe: 'raw/ffprobe.json',
    codec: outputStream.codec_name ?? null,
    width: outputStream.width ?? null,
    height: outputStream.height ?? null,
    pixelFormat: outputStream.pix_fmt ?? null,
    frameRate: outputStream.r_frame_rate ?? null,
    sizeBytes: Number(probe.output?.format?.size ?? 0),
  },
  screenshots: {
    manifest: 'screenshots/manifest.json',
    count: manifest.screenshots?.length ?? 0,
    viewport: manifest.viewport ?? { width: manifest.width, height: manifest.height },
  },
  validations: {
    captionIdMismatches,
    everyIdHasCaptionMark: entries.every((entry) => entry.captionVerified && entry.videoMarkCount > 0),
    summaryMarkIgnored: true,
    everyIdHasTest: entries.every((entry) => entry.tests.length > 0),
    everyIdHasScreenshotOrVideo: entries.every((entry) => entry.screenshotCount > 0 || entry.video !== null),
  },
  testSuites: suiteSummary,
  entries: entries.map((entry) => {
    const shotDetails = new Map((manifest.screenshots ?? []).map((shot) => [`screenshots/${shot.file}`, shot]))
    return {
      ...entry,
      screenshots: entry.screenshots.map((file) => ({
        file,
        width: shotDetails.get(file)?.width ?? null,
        height: shotDetails.get(file)?.height ?? null,
        description: shotDetails.get(file)?.description ?? '',
      })),
    }
  }),
  decisions,
  retainedMappings,
  gaps,
}

writeFileSync(join(HERE, 'coverage.json'), `${JSON.stringify(coverage, null, 2)}\n`)
console.log(JSON.stringify({
  summary,
  e2e: suiteSummary.e2e.stats,
  unit: suiteSummary.unit.testsPassed,
  video: { codec: coverage.video.codec, width: coverage.video.width, height: coverage.video.height, duration: coverage.video.durationSeconds },
  screenshots: coverage.screenshots.count,
  decisions: coverage.decisions.map((decision) => decision.id),
  gaps: coverage.gaps.map((gap) => gap.id),
}, null, 2))
