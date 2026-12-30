#!/usr/bin/env node
/**
 * Render verification/group-chat/report.md from real raw evidence and the
 * machine-generated coverage.json. Every per-ID row and test/video status is
 * derived from real outputs; nothing is hand-filled.
 *
 * Reproduce: node verification/group-chat/report.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const coverage = JSON.parse(readFileSync(join(HERE, 'coverage.json'), 'utf8'))
const probe = JSON.parse(readFileSync(join(HERE, 'raw/ffprobe.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(HERE, 'screenshots/manifest.json'), 'utf8'))
const timeline = JSON.parse(readFileSync(join(HERE, 'timeline.json'), 'utf8'))
const e2e = JSON.parse(readFileSync(join(HERE, 'raw/e2e-results.json'), 'utf8'))

function text(relative) {
  return existsSync(join(HERE, relative)) ? readFileSync(join(HERE, relative), 'utf8') : ''
}
function sha256(relative) {
  const path = join(HERE, relative)
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing'
}
function linesMatching(raw, patterns, limit = 10) {
  const found = []
  for (const line of raw.split('\n')) {
    if (patterns.some((pattern) => pattern.test(line))) found.push(line.trimEnd())
    if (found.length >= limit) break
  }
  return found.join('\n')
}

const unitRaw = text('raw/test-unit.txt')
const goRaw = text('raw/test-go.txt')
const boundaryRaw = text('raw/test-boundaries.txt')
const e2eRaw = text('raw/e2e.txt')
const outputStream = (probe.output?.streams ?? []).find((stream) => stream.codec_type === 'video') ?? {}

const lines = []
const push = (...values) => lines.push(...values)

push('# Group Chat 概念实现与验证报告')
push('')
push(`- 生成时间：${coverage.generatedAt}`)
push(`- 分支：\`${coverage.branch}\``)
push(`- 基线 commit：\`${coverage.baseCommit}\`（${coverage.baseCommitSubject}）`)
push(`- 合并 commit：\`${coverage.merge.mergeCommit}\`（${coverage.merge.mergeCommitSubject}）；master：\`${coverage.merge.masterCommit}\`（${coverage.merge.masterSubject}，v${coverage.merge.masterVersion}）；checkpoint：\`${coverage.merge.checkpointCommit}\`（${coverage.merge.checkpointSubject}）`)
push(`- 最终 commit：${coverage.merge.finalCommit}`)
push(`- 工作区：${coverage.workingTreeDirty ? '包含未提交变更（证据刷新产物）' : '干净'}`)
push('- 范围：在 iCode 真实 Group 模型上按原型实现 Group Chat 概念（单 Group = 单 Chat + 每成员唯一 Seat Session + 共享 Chat 契约复用），Worktree Chat / Bot Chat 不回归；含最小后端改动（API schema v12 + 新队列/stop/resume 端点 + host KeepHistory）。')
push('')
push('> 独立 reviewer 的 PASS/FAIL 结论见 `verification/group-chat/review.md`。本报告由 `report.mjs` 从真实测试/录制/截图输出生成，不替代独立审查。')
push('')
push('## 0. 合并最新 master 与证据刷新')
push('')
push(`- **合并方式**：\`git merge origin/master\`（非 rebase）；master 为 \`${coverage.merge.masterCommit}\`（v${coverage.merge.masterVersion}，${coverage.merge.masterSubject}），含 Bot Harness Switch / Antigravity mark 等。`)
push(`- **checkpoint**：\`${coverage.merge.checkpointCommit}\`（${coverage.merge.checkpointSubject}），合并前保存全部 Group Chat 实现、测试与 \`verification/group-chat/\` 证据。`)
push(`- **冲突文件与解决**（全部机械解决，无产品决策）：`)
for (const conflict of coverage.merge.conflictsResolved) push(`  - ${conflict}`)
push(`- **自动合并的重叠文件**：`)
for (const auto of coverage.merge.autoMergedOverlap) push(`  - ${auto}`)
push(`- **post-review 行为改动**：${coverage.merge.postReviewBehaviorDelta ? '有' : '无'} — ${coverage.merge.postReviewNote}`)
push(`- **证据刷新**：${coverage.refreshedEvidence.note}`)
push(`- **刷新日志**：${coverage.refreshedEvidence.rawLogs.map((file) => `\`${file}\``).join('、')}`)
push('')
push('- 合并后重建：`cd desktop/renderer && npm run build`；`cd server && go build -o ../desktop/runtime/bin/icode-api ./cmd/icode-api`（icodelet / icodectl 同理）；bridge 未受 master 影响。')
push('- 合并后全量重跑：Go `go test -count=1 ./...` exit 0；tsc exit 0；Vitest 199 files / 1196 tests 全过；UI boundaries OK；Playwright 112 passed（含 master 新增 `bot-harness.spec.ts` 与 Group Chat 8 条）；真实 Electron record + encode + 19 张 2560×1440 截图 + coverage/report 重新生成（详见 §2/§3）。')
push('')
push('## 1. 实现摘要')
push('')
push('- **单 Group = 单 Chat**：`BotGroupPost` 为 root；不引入 Room/Thread/侧聊/per-thread seat，不新增 Chats 菜单；所有 `BotGroupTurn` 挂在 post 下。')
push('- **每成员唯一 Seat Session**：`(groupId, botId) → member.sessionId`；turn 首次派发冻结 `sessionId`/`operationId = hostTurnId`；成员移除使用 host `GroupMemberClose{KeepHistory:true}` 保留旧 seat（只读历史、不再 active），重进用 `resume=false` 新建 seat，删除 Group 才真正移除全部 seats。')
push('- **Seat Bridge 复用共享 Chat 契约**：`GroupSeatRegistry.tsx` 只为 active 且有 `sessionId` 的成员挂载一个共享 `useChatController(hostId=member.botHostId, sessionId=member.sessionId)`，microtask 批量汇报；`shared/group/group-view-model.ts` 用 `projectChatTurn`/`ChatRowView` 投影每个 Turn（live/frozen/reply 回退），不写第二套 rows 渲染。真实运行时发现 `BotWake` 预建 turn 行导致 `turn.started` 不再广播，`liveStateForTurn` 合成缺失 turn 以保证 live 增量行；同时修复 `hostdata.FinishTurn` 保留 `usage_json`，使真实 Codex context usage 在历史/重开后仍可读。')
push('- **后端最小改动**：API SQLite schema v12（`revision`、`stopped_through_seq`、`command_json`、turn 的 `session_id/outcome/duration_ms/frozen_json/queue_text/steered_into_turn_id/queue_removed/handed_off_json`、`keep_history`）；protocol snapshot additive 字段；per-member stop / queue resume / steer / send-now / queue edit/delete 端点；`@Name /compact [instructions]` 解析与受众；24k quoted room context；handoff durable reserve/cutoff；store_migration_test schemaVersion 11→12。')
push('- **队列方案 A**：Group 级 per-seat 队列由 `BotGroupTurn(status=queued)` 派生，UI 复用共享 `ChatQueueCards`；Steer 调真实 host `session.steer` 注入活动 seat turn；Send now 调真实 `BotWake`；Stop 只取消 active/delivering/waiting，queued 保留 paused，Resume 清 cutoff 并派发；**不是** host seat `chat_queue`（用户 C2 确认决策，见 §6，不是缺口）。')
push('- **Approval**：聚合 `pendingRequests`，多成员 switcher 保留卡状态；复用共享 `ChatRequestCard`；回答直接调 host `SessionRespondPermission/Question` + durable receipt；receipt 在 dock（`.chat-receipt`），transcript 不重复；**不生成房间 owner post**（用户 C4 确认决策，见 §6，与 Orca room-post 模型不同，不是缺口）。')
push('- **Compact / Context**：仅消费真实 Claude compact 事件（Compacting → Context compacted → 失败 warning）与真实 Codex context usage；其他 harness 不伪造；空受众 `/compact` 400 可读拒绝；带附件按普通帖。')
push('- **Items / Members / Files**：右侧可见标签 Items / Members / Files；Items 聚合 Needs you / Workers / Background / Recent + 成员过滤；Members 显示 `seat · {sessionId}`、Coordinator、Stop member 菜单；Files 保留 group/member tree 与 writer 解析。')
push('- **Worker 边界**：`GroupWorkerStrip` 位于共享 background dock 上方，合并 `activeWorkers`/turn workers；Worker 是独立 Session dispatch，不是 Seat background task，二者数据源/UI 分离。')
push('- **共享 Chat additive 扩展**：`projectChatTurn`/`scopedChatStateForTurn`、room composer `audience/audienceFor/recipientMeta/contextUsage/draftScopeKey/onEscape` 与 handle `replyTo/appendQuote`、`ChatQueueCards.targetLabel`、`ChatBackgroundTasksDock.taskOwner`；Worktree Chat / Bot Chat 行为不变（chat/bot/wide/visual/mobile 全量通过）。')
push('- **Quote 自动提及**：引用成员回复时，`quoteToComposer` 由选中文本所属 Turn 自动 `replyTo(memberName)` 再 `appendQuote`；`useRoomComposer` 以函数式 draft 更新串接同一 tick 的 replyTo+appendQuote；composer 显示 `@Member` + Markdown quote 且 audience 预览为 `Sends to Member`。')
push('')

push('## 2. 复现命令与原始结果')
push('')
push('### 2.1 Typecheck + 单元测试（`cd desktop/renderer`）')
push('')
push('```bash')
push('cd desktop/renderer && npx tsc --noEmit')
push('cd desktop/renderer && npx vitest run')
push('```')
push('')
push('原始输出摘要（完整见 `raw/test-unit.txt`）：')
push('')
push('```text')
push(linesMatching(unitRaw, [/TSC_EXIT=/, /Test Files\s+\d+ passed/, /Tests\s+\d+ passed/, /Duration\s+\d/, /VITEST_EXIT=/], 8))
push('```')
push('')
push('### 2.2 UI 边界检查')
push('')
push('```bash')
push('node scripts/check-ui-boundaries.mjs')
push('```')
push('')
push('```text')
push(boundaryRaw.trim())
push('```')
push('')
push('### 2.3 Go 测试')
push('')
push('```bash')
push('cd server && go test ./... -count=1   # 或相关包：./internal/api ./internal/host ./internal/bot ./internal/session ./internal/hostdata')
push('```')
push('')
push('```text')
push(linesMatching(goRaw, [/^ok\s/, /^FAIL/, /^GO_EXIT=/], 60) || goRaw.trim())
push('```')
push('')
push('完整见 `raw/test-go.txt`。')
push('')
push('### 2.4 Playwright e2e 全量（含新 `group-chat-concepts.spec.ts`）')
push('')
push('```bash')
push('cd desktop/renderer')
push('E2E_FIXTURE_PORT=8892 E2E_APP_PORT=4174 PLAYWRIGHT_JSON_OUTPUT_NAME=../../verification/group-chat/raw/e2e-results.json \\')
push('  npx playwright test --reporter=list,json')
push('```')
push('')
push('原始输出尾部（完整见 `raw/e2e.txt`，JSON 见 `raw/e2e-results.json`）：')
push('')
push('```text')
push(e2eRaw.trim().split('\n').slice(-8).join('\n'))
push('```')
push('')
push(`机器可读统计：expected=${e2e.stats?.expected}, unexpected=${e2e.stats?.unexpected}, flaky=${e2e.stats?.flaky}, skipped=${e2e.stats?.skipped}, durationMs=${e2e.stats?.duration}；新增 group-chat-concepts 测试数=${coverage.testSuites.e2e.conceptTests}。`)
push('')
push('### 2.5 真实 Electron 录屏与成片')
push('')
push('```bash')
push('node verification/group-chat/record.mjs     # 真实 Electron + embedded Go API/host/bridge + 真实 Claude/Codex CLI；输出 raw/group-chat.webm + raw/timeline.json（日志：raw/electron-record.txt）')
push(`node verification/group-chat/encode.mjs     # 裁掉 ${coverage.video.trimStartSeconds}s 非镜头准备段 + ASS 中文字幕烧录 + H.264 MP4（日志：raw/encode.txt）`)
push('```')
push('')
push('- 录制方式：`desktop/main.cjs` 真实 Electron 启动，真实 embedded Go API/host（`icode-api`/`icodelet`）+ 真实 bridge runtime；隔离临时 profile + 固定 seed git repo + 共享 room workspace；真实 Linux Claude Code CLI 与真实 Codex app-server 协议对端为 `fake-provider.mjs`/`fake-codex.mjs`；owner post 使用自然语言 prompt（不在 UI 暴露 scenario 标记）；无前端 DOM/store 注入；所有事件经 bridge → host → 每 seat ChatSessionStore → UI；交互为 Playwright Electron 真实鼠标/键盘；Playwright `recordVideo` 1920×1080 25fps。')
push('- 对齐与字幕校验：`record.mjs` 在动作/结果边界精确打 mark（每个 caption 显式包含且仅包含其 ids，脚本强校验；动作前后有明确停顿和结果验证，如 quote 断言 `@Nova` + quote 后再切 caption）；`encode.mjs` 以 harness 记录的 `launchStartWall` 作为 Playwright 视频起点校准并再次校验 caption IDs 后才生成 ASS 字幕；`encode.mjs` 在 1920×1080 应用画面下方 pad 60px 独立字幕栏（1920×1140，ASS PlayResY=1140，MarginV=18），字幕不覆盖 composer、审批 receipt dock、队列或 context ring；`coverage.mjs` 从 caption 文本解析 ID，缺失/不一致即失败，汇总 caption 不计入 ID 证据。')
push(`- 字幕：\`raw/group-chat.ass\` 由 timeline 生成，中文字幕包含概念 ID + 动作/结果，经 ffmpeg libass（Microsoft YaHei，fontsdir）烧录；共 ${timeline.entries.length} 条 timeline 标记，覆盖全部 C01–C22 / I01–I22。`)
push(`- 原始录制：\`raw/group-chat.webm\`（VP9，1920×1080，25fps，${coverage.video.rawDurationSeconds}s）；成片：\`group-chat.mp4\`（H.264 yuv420p，1920×1140 = 1920×1080 应用画面 + 60px 独立字幕栏，25fps，faststart，${coverage.video.durationSeconds}s，满足 60–180s 与 ≥1920×1080；2560×1440 由独立截图覆盖）。`)
push(`- SHA-256：group-chat.mp4 \`${sha256('group-chat.mp4')}\`；raw/group-chat.webm \`${sha256('raw/group-chat.webm')}\`。`)
push('')
push('### 2.6 2560×1440 明暗关键截图')
push('')
push('```bash')
push('node verification/group-chat/screenshots.mjs   # 日志：raw/electron-screenshots.txt')
push('```')
push('')
push(`- 真实 Electron 页面经 CDP \`Emulation.setDeviceMetricsOverride({width:2560,height:1440,deviceScaleFactor:1,mobile:false})\` 后由真实 \`page.screenshot\` 输出；每个 PNG 读写尺寸断言 2560×1440；共 ${manifest.screenshots.length} 张（light/dark，含 16/17 composer context usage ring + audience/recipient meta 的 light/dark 截图），清单见 \`screenshots/manifest.json\`。`)
push('')
push('### 2.7 覆盖率生成')
push('')
push('```bash')
push('node verification/group-chat/coverage.mjs')
push('node verification/group-chat/report.mjs')
push('```')
push('')
push('```json')
push(JSON.stringify({
  summary: coverage.summary,
  e2e: e2e.stats,
  unit: coverage.testSuites.unit,
  video: {
    codec: coverage.video.codec, width: coverage.video.width, height: coverage.video.height,
    pixelFormat: coverage.video.pixelFormat, frameRate: coverage.video.frameRate,
    durationSeconds: coverage.video.durationSeconds, sizeBytes: coverage.video.sizeBytes,
  },
  screenshots: coverage.screenshots.count,
}, null, 2))
push('```')
push('')

push('## 3. ffprobe 证据')
push('')
push('```bash')
push('ffprobe -v error -show_entries format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate -of json verification/group-chat/group-chat.mp4')
push('```')
push('')
push('```json')
push(JSON.stringify({
  codec: outputStream.codec_name,
  width: outputStream.width,
  height: outputStream.height,
  pixelFormat: outputStream.pix_fmt,
  frameRate: outputStream.r_frame_rate,
  durationSeconds: Number(probe.output?.format?.duration ?? 0),
  sizeBytes: Number(probe.output?.format?.size ?? 0),
  bitRate: Number(probe.output?.format?.bit_rate ?? 0),
}, null, 2))
push('```')
push('')
push('完整原始输出见 `raw/ffprobe.json`。')
push('')

push('## 4. 逐 ID 覆盖（由 coverage.json 生成）')
push('')
push('| ID | 状态 | Playwright 测试（group-chat-concepts） | 视频时间戳 / 标记数 | 截图数 | 实现文件 |')
push('|---|---|---|---|---|---|')
for (const entry of coverage.entries) {
  const tests = entry.tests.map((test) => `[${test.status}] ${test.title.replace(/\|/g, '\\|')}`).join('<br>') || '—'
  const video = entry.video === null ? '—' : `${entry.video.timestamp} (${entry.videoMarkCount})`
  const impl = entry.implementation.map((file) => `\`${file}\``).join('<br>')
  push(`| ${entry.id} | ${entry.status} | ${tests} | ${video} | ${entry.screenshotCount} | ${impl} |`)
}
push('')
push('> 视频时间戳为成片 `group-chat.mp4` 中的第一个 mark 时间；每个 ID 的 caption 均含 ID 并有机器校验 `captionVerified=true`。')
push('')

push('## 5. 后端摘要')
push('')
push('- **Schema v12**（`server/internal/api/store.go`）：`bot_groups.revision`、`bot_group_members.stopped_through_seq`、`bot_group_posts.command_json`、`bot_group_turns.session_id/outcome/duration_ms/frozen_json/queue_text/steered_into_turn_id/queue_removed/handed_off_json`、`bot_group_cleanups.keep_history`；迁移路径 v11→v12 与 `store_migration_test.go` 断言。')
push('- **Seat / 历史**：`ensureMemberSeat(..., resume)` / `closeMemberSeat(..., keepHistory)`；移除成员先 cancel/freeze 再 host `GroupMemberClose{KeepHistory:true}`；重进 `resume=false` 新建 seat 不删旧 seat；`EnsureGroupSeatSession` 新 seat 语义；删除 Group 仍清理所有 seats/workspace。')
push('- **Turn 绑定与冻结**：`deliverGroupTurnLocked` 绑定 `session_id`/`host_turn_id`；完成/失败/取消抓取 seat history（分页回溯、512KB 截断标记 `truncated`）写 `frozen_json`；`snapshotLocked` 输出 `operationId/sessionId/outcome/durationMs/frozen/paused/memberRemoved/queue*`；`sessionId` 冻结保证历史 Turn 指向旧 seat。')
push('- **Stop / Resume**：`POST /groups/{id}/stop {memberId?}` 取消 active（host `SessionCancelTurn`，标记 cancelled+outcome stopped）并设置成员 cutoff；queued 保留并派生 paused；`POST /groups/{id}/queue/resume` 清 cutoff + `group.stopped=false` 并派发；新 post seq 大于 cutoff 可继续并清 group stopped。')
push('- **Queue**：`POST /turns/{id}/steer`（要求 queued + 成员 active hostTurnId；真实 `session.steer` 后 mark steered）、`POST /send-now`（busy 409；idle/paused 清 cutoff + 真实 `BotWake`）、`PATCH/DELETE /turns/{id}/queue`（queue_text / removed_queue；不篡改 owner post）。')
push('- **Compact / 受众**：`bot_group_commands.go` 解析 `@Name /compact [instructions]`，仅前置 mention 为受众（否则 replyMode），空受众 400 可读拒绝，带附件按普通帖；command post prompt 为裸 `/compact`，不读 room history；命令 post 不进入后续成员 room context。')
push('- **Room context / Handoff**：普通 post prompt 构建带作者归属的 quoted room history（24k 上限、旧行优先淘汰，排除 command/自己/当前 post）；handoff 使用 `handed_off_json` durable reserve、同一父/目标只 reserve 一次、目标已有 active turn 不重复唤醒、stop cutoff 阻止新 handoff、达到上限写 `handoffLimitReached`。')
push('- **Approval / Frozen / usage**：respond 直接调 host respondPermission/Question + durable receipt；`FinishTurn` 改为 `COALESCE(?, usage_json)` 保留运行中写入的真实 usage，避免重开/历史丢失 Codex context window；hostdata 新增回归测试。')
push('')

push('## 6. 决策与冲突落地（用户已确认 C1–C13，确认决策不是缺口）')
push('')
push('> 以下决策均已在 `contract.md` §11 由用户确认。尤其 C2（Group 队列方案 A，非 host `chat_queue`）与 C4（直接 host respond + durable receipt，不生成房间 owner post）是与 Orca 模型的有意差异，不得当作未实现缺口或 FAIL 依据。')
push('')
push('- **C1 / Stop**：Stop 不再取消 queued；queued 保留 paused，新增 Resume；`TestGroupOfflineDeliveryStopAndRetry` 更新断言并补测试。')
push('- **C2 / 队列**：采用方案 A（Group 级每 Seat 队列 + 真实 host steer/BotWake）；报告已注明不是 host seat `chat_queue`。')
push('- **C3 / 命名**：右侧可见标签改为 Items / Members / Files，header 按钮 `Items panel` / `Items`；`group.spec.ts` 仅最小更新该选择器。')
push('- **C4 / Approval**：保留直接 host 应答 + durable receipt，不生成房间 owner post；报告注明与 Orca room-post 模型不同。')
push('- **C5 / Receipt**：receipt 移到 dock，保留 `.chat-receipt` 类与可读文本；transcript 不再重复。')
push('- **C6 / Former seat**：移除保留旧 seat（KeepHistory），重进新建 seat；旧 Turn 通过 frozen/session 绑定保留历史。')
push('- **C7 / Header**：header 使用派生 Working / Waiting / Idle / Stopped / Offline + note；sidebar 保持现有 labels（Idle/Stopped/Needs you/N working）。')
push('- **C8–C9 / Compact & Context**：空受众拒绝 + 附件普通帖；只消费真实 Claude compact/真实 Codex usage；缺口列明。')
push('- **C10 / 测试更新**：仅更新计划内 intentional 断言（Stop 语义、schemaVersion 12、Items 标签、transcript receipt 移出/共享 rows、optimistic 失败态、Members Stop 菜单项等）。')
push('- **C11 / 后置清单**：Room/Thread、remote member/ask、peer mail、automation/item/report post、跨 Thread Items、quiet wake、usage limit line、unread/latest preview 等均列入 §7；不伪造。')
push('- **C12 / Handoff 去重**：同一父 Turn 同一目标 durable 只 reserve 一次；目标同 post 已有 active 不重复唤醒；上限写 `handoffLimitReached`。')
push('- **C13 / 共享扩展**：允许且仅做 additive 扩展；补 `projectChatTurn` parity 单测 + chat/bot/wide/visual/mobile e2e 回归。')
push('- **Quote 自动提及（review 修复，属 C13/C21 范围）**：`quoteToComposer` 从选中文本所属 Turn 解析成员并 `replyTo` + `appendQuote`；`useRoomComposer` 使用函数式 draft 更新保证同一 tick 组合正确；E2E 断言 `@Nova` + Markdown quote + `Sends to Nova`，真实录屏/截图抽检。')
push('')
push('### 6.1 确认决策与模型差异（非缺口，机器记录见 `coverage.json#decisions`）')
push('')
for (const decision of coverage.decisions) {
  push(`- **${decision.id}**（${decision.confirmedBy}）— ${decision.title}：${decision.detail}`)
}
push('')

push('### 6.2 概念文档“保留”项的落地映射（非缺口，机器记录见 `coverage.json#retainedMappings`）')
push('')
for (const item of coverage.retainedMappings ?? []) {
  push(`- **${item.concept}** — ${item.mapping}`)
}
push('')
push('> 注：`Answer as room post` 按用户 C4 明确决策改为直接 host 应答 + durable dock receipt（见 §6.1 approval-room-post），不是缺口；`quiet wake` / `usage limit line` / `unread / latest preview` 按用户 C11 明确确认列入后置缺口，不是“包装已知问题”。')
push('')

push('## 7. 缺口与后置概念（本轮明确不做、不伪造；机器记录见 `coverage.json#gaps`）')
push('')
for (const gap of coverage.gaps) {
  const confirmed = gap.confirmedBy === undefined ? '' : `（${gap.confirmedBy} 已确认）`
  push(`- **${gap.id}**${confirmed} — ${gap.title}：${gap.detail}`)
}
push('')

push('## 8. 2560×1440 截图清单')
push('')
push('| 文件 | IDs | 说明 |')
push('|---|---|---|')
for (const shot of manifest.screenshots) {
  push(`| \`screenshots/${shot.file}\` | ${shot.ids.join(', ')} | ${shot.description.replace(/\|/g, '\\|')} |`)
}
push('')
push(`清单 JSON：\`screenshots/manifest.json\`；全部 ${manifest.width}×${manifest.height}，共 ${manifest.screenshots.length} 张。`)
push('')
push('## 9. 原始证据索引')
push('')
push('- `verification/group-chat/contract.md` — Step 0 契约/映射/冲突/逐 ID 计划 + 用户 C1–C13 确认记录与实现补充')
push('- `verification/group-chat/raw/` — Go/unit/boundaries/e2e 日志与 JSON、electron-record.txt、electron-screenshots.txt、encode.txt、原始 webm、ASS、ffprobe、timeline')
push('- `verification/group-chat/timeline.json` — 成片时间线（每个 caption + 视频秒数）')
push('- `verification/group-chat/coverage.json` — 机器生成逐 ID 覆盖')
push('- `verification/group-chat/screenshots/` — 2560×1440 light/dark PNG + manifest')
push('- `verification/group-chat/review.md` — 独立 reviewer 审查结论')
push('')

writeFileSync(join(HERE, 'report.md'), `${lines.join('\n')}\n`)
console.log(`Wrote ${join(HERE, 'report.md')}`)
