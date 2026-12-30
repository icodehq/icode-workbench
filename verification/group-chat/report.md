# Group Chat 概念实现与验证报告

- 生成时间：2026-12-30T04:00:31.743Z
- 分支：`feature/refactor-group-chat`
- 基线 commit：`9d2012caba5f5daeb614d518ab1f5876b250aeba`（docs: refresh contributor image cache）
- 合并 commit：`09faf9e4582f76366f8fe22b3af0ccc39dbb2f04`（merge: sync origin/master into feature/refactor-group-chat）；master：`484aa55c83bdfe65bf60a2dc5c6c6fc232230463`（chore(release): v0.102.0，v0.102.0）；checkpoint：`fe3dba3290f324554d179f1009bd392fc32112cf`（feat(group): unify group chat implementation）
- 最终 commit：recorded in delivery summary / `git log -1` (commit containing this refreshed report; self-referential)
- 工作区：包含未提交变更（证据刷新产物）
- 范围：在 iCode 真实 Group 模型上按原型实现 Group Chat 概念（单 Group = 单 Chat + 每成员唯一 Seat Session + 共享 Chat 契约复用），Worktree Chat / Bot Chat 不回归；含最小后端改动（API schema v12 + 新队列/stop/resume 端点 + host KeepHistory）。

> 独立 reviewer 的 PASS/FAIL 结论见 `verification/group-chat/review.md`。本报告由 `report.mjs` 从真实测试/录制/截图输出生成，不替代独立审查。

## 0. 合并最新 master 与证据刷新

- **合并方式**：`git merge origin/master`（非 rebase）；master 为 `484aa55c83bdfe65bf60a2dc5c6c6fc232230463`（v0.102.0，chore(release): v0.102.0），含 Bot Harness Switch / Antigravity mark 等。
- **checkpoint**：`fe3dba3290f324554d179f1009bd392fc32112cf`（feat(group): unify group chat implementation），合并前保存全部 Group Chat 实现、测试与 `verification/group-chat/` 证据。
- **冲突文件与解决**（全部机械解决，无产品决策）：
  - desktop/renderer/e2e/fixture-server.mjs — kept both fields in `/v1/e2e/state` (HEAD `botStoppedTaskIds`, master `botHistories`)
  - desktop/renderer/playwright.config.ts — union testMatch: master bot(?:-[a-z]+)? plus HEAD group-chat-concepts
  - desktop/renderer/src/i18n/catalog.ts — kept both zh-CN key blocks (Group Chat strings + Bot Harness Switch strings; 276 keys, 0 duplicates)
- **自动合并的重叠文件**：
  - server/internal/api/httpapi.go — master Bot Harness Switch routes and HEAD Group queue/steer/send-now routes both present
- **post-review 行为改动**：无 — merge 后无 post-review 行为改动：冲突仅为测试 fixture / Playwright testMatch / i18n 文案合并，产品代码与已验收 checkpoint fe3dba3 相同（除机械合入的 master v0.102.0）；review.md 的核准结论继续覆盖合并后代码树。
- **证据刷新**：所有测试日志、录屏、截图、coverage.json 与 report.md 均在合并后的最终代码树（merge commit 09faf9e4 + 重建 renderer dist / Go runtime 二进制）重新运行生成；未沿用合并前日志。
- **刷新日志**：`raw/test-go.txt`、`raw/test-unit.txt`、`raw/test-boundaries.txt`、`raw/e2e.txt`、`raw/e2e-results.json`、`raw/electron-record.txt`、`raw/electron-screenshots.txt`、`raw/encode.txt`、`raw/ffprobe.json`、`raw/group-chat.webm`、`raw/group-chat.ass`、`raw/timeline.json`、`group-chat.mp4`、`screenshots/*.png`

- 合并后重建：`cd desktop/renderer && npm run build`；`cd server && go build -o ../desktop/runtime/bin/icode-api ./cmd/icode-api`（icodelet / icodectl 同理）；bridge 未受 master 影响。
- 合并后全量重跑：Go `go test -count=1 ./...` exit 0；tsc exit 0；Vitest 199 files / 1196 tests 全过；UI boundaries OK；Playwright 112 passed（含 master 新增 `bot-harness.spec.ts` 与 Group Chat 8 条）；真实 Electron record + encode + 19 张 2560×1440 截图 + coverage/report 重新生成（详见 §2/§3）。

## 1. 实现摘要

- **单 Group = 单 Chat**：`BotGroupPost` 为 root；不引入 Room/Thread/侧聊/per-thread seat，不新增 Chats 菜单；所有 `BotGroupTurn` 挂在 post 下。
- **每成员唯一 Seat Session**：`(groupId, botId) → member.sessionId`；turn 首次派发冻结 `sessionId`/`operationId = hostTurnId`；成员移除使用 host `GroupMemberClose{KeepHistory:true}` 保留旧 seat（只读历史、不再 active），重进用 `resume=false` 新建 seat，删除 Group 才真正移除全部 seats。
- **Seat Bridge 复用共享 Chat 契约**：`GroupSeatRegistry.tsx` 只为 active 且有 `sessionId` 的成员挂载一个共享 `useChatController(hostId=member.botHostId, sessionId=member.sessionId)`，microtask 批量汇报；`shared/group/group-view-model.ts` 用 `projectChatTurn`/`ChatRowView` 投影每个 Turn（live/frozen/reply 回退），不写第二套 rows 渲染。真实运行时发现 `BotWake` 预建 turn 行导致 `turn.started` 不再广播，`liveStateForTurn` 合成缺失 turn 以保证 live 增量行；同时修复 `hostdata.FinishTurn` 保留 `usage_json`，使真实 Codex context usage 在历史/重开后仍可读。
- **后端最小改动**：API SQLite schema v12（`revision`、`stopped_through_seq`、`command_json`、turn 的 `session_id/outcome/duration_ms/frozen_json/queue_text/steered_into_turn_id/queue_removed/handed_off_json`、`keep_history`）；protocol snapshot additive 字段；per-member stop / queue resume / steer / send-now / queue edit/delete 端点；`@Name /compact [instructions]` 解析与受众；24k quoted room context；handoff durable reserve/cutoff；store_migration_test schemaVersion 11→12。
- **队列方案 A**：Group 级 per-seat 队列由 `BotGroupTurn(status=queued)` 派生，UI 复用共享 `ChatQueueCards`；Steer 调真实 host `session.steer` 注入活动 seat turn；Send now 调真实 `BotWake`；Stop 只取消 active/delivering/waiting，queued 保留 paused，Resume 清 cutoff 并派发；**不是** host seat `chat_queue`（用户 C2 确认决策，见 §6，不是缺口）。
- **Approval**：聚合 `pendingRequests`，多成员 switcher 保留卡状态；复用共享 `ChatRequestCard`；回答直接调 host `SessionRespondPermission/Question` + durable receipt；receipt 在 dock（`.chat-receipt`），transcript 不重复；**不生成房间 owner post**（用户 C4 确认决策，见 §6，与 Orca room-post 模型不同，不是缺口）。
- **Compact / Context**：仅消费真实 Claude compact 事件（Compacting → Context compacted → 失败 warning）与真实 Codex context usage；其他 harness 不伪造；空受众 `/compact` 400 可读拒绝；带附件按普通帖。
- **Items / Members / Files**：右侧可见标签 Items / Members / Files；Items 聚合 Needs you / Workers / Background / Recent + 成员过滤；Members 显示 `seat · {sessionId}`、Coordinator、Stop member 菜单；Files 保留 group/member tree 与 writer 解析。
- **Worker 边界**：`GroupWorkerStrip` 位于共享 background dock 上方，合并 `activeWorkers`/turn workers；Worker 是独立 Session dispatch，不是 Seat background task，二者数据源/UI 分离。
- **共享 Chat additive 扩展**：`projectChatTurn`/`scopedChatStateForTurn`、room composer `audience/audienceFor/recipientMeta/contextUsage/draftScopeKey/onEscape` 与 handle `replyTo/appendQuote`、`ChatQueueCards.targetLabel`、`ChatBackgroundTasksDock.taskOwner`；Worktree Chat / Bot Chat 行为不变（chat/bot/wide/visual/mobile 全量通过）。
- **Quote 自动提及**：引用成员回复时，`quoteToComposer` 由选中文本所属 Turn 自动 `replyTo(memberName)` 再 `appendQuote`；`useRoomComposer` 以函数式 draft 更新串接同一 tick 的 replyTo+appendQuote；composer 显示 `@Member` + Markdown quote 且 audience 预览为 `Sends to Member`。

## 2. 复现命令与原始结果

### 2.1 Typecheck + 单元测试（`cd desktop/renderer`）

```bash
cd desktop/renderer && npx tsc --noEmit
cd desktop/renderer && npx vitest run
```

原始输出摘要（完整见 `raw/test-unit.txt`）：

```text
TSC_EXIT=0
 Test Files  199 passed (199)
      Tests  1196 passed (1196)
   Duration  33.72s (environment 49%, import 24%, tests 20%, transform 4%, worker 2%, setup 1%)
VITEST_EXIT=0
```

### 2.2 UI 边界检查

```bash
node scripts/check-ui-boundaries.mjs
```

```text
UI boundaries OK
BOUNDARIES_EXIT=0
```

### 2.3 Go 测试

```bash
cd server && go test ./... -count=1   # 或相关包：./internal/api ./internal/host ./internal/bot ./internal/session ./internal/hostdata
```

```text
ok  	github.com/icodehq/icode-workbench/server/cmd/icodelet	0.028s
ok  	github.com/icodehq/icode-workbench/server/internal/activity	0.621s
ok  	github.com/icodehq/icode-workbench/server/internal/agentbridge	0.053s
ok  	github.com/icodehq/icode-workbench/server/internal/api	6.980s
ok  	github.com/icodehq/icode-workbench/server/internal/approval	0.040s
ok  	github.com/icodehq/icode-workbench/server/internal/bot	0.596s
ok  	github.com/icodehq/icode-workbench/server/internal/botcli	0.045s
ok  	github.com/icodehq/icode-workbench/server/internal/bridgewire	0.135s
ok  	github.com/icodehq/icode-workbench/server/internal/cloneauth	0.251s
ok  	github.com/icodehq/icode-workbench/server/internal/execx	3.592s
ok  	github.com/icodehq/icode-workbench/server/internal/fsx	3.201s
ok  	github.com/icodehq/icode-workbench/server/internal/gitx	3.096s
ok  	github.com/icodehq/icode-workbench/server/internal/globx	0.052s
ok  	github.com/icodehq/icode-workbench/server/internal/harness	0.397s
ok  	github.com/icodehq/icode-workbench/server/internal/harness/trust	0.049s
ok  	github.com/icodehq/icode-workbench/server/internal/host	1.714s
ok  	github.com/icodehq/icode-workbench/server/internal/hostdata	0.828s
ok  	github.com/icodehq/icode-workbench/server/internal/hostfs	0.052s
ok  	github.com/icodehq/icode-workbench/server/internal/imagex	0.050s
ok  	github.com/icodehq/icode-workbench/server/internal/legacy	0.117s
ok  	github.com/icodehq/icode-workbench/server/internal/localcert	0.014s
ok  	github.com/icodehq/icode-workbench/server/internal/lockfile	0.023s
ok  	github.com/icodehq/icode-workbench/server/internal/mediax	0.007s
ok  	github.com/icodehq/icode-workbench/server/internal/netproxy	0.029s
ok  	github.com/icodehq/icode-workbench/server/internal/protocol	0.404s
ok  	github.com/icodehq/icode-workbench/server/internal/provider	0.174s
ok  	github.com/icodehq/icode-workbench/server/internal/ptyx	1.741s
ok  	github.com/icodehq/icode-workbench/server/internal/session	2.847s
ok  	github.com/icodehq/icode-workbench/server/internal/storage	0.399s
ok  	github.com/icodehq/icode-workbench/server/internal/trashx	0.008s
ok  	github.com/icodehq/icode-workbench/server/internal/workspace	7.500s
ok  	github.com/icodehq/icode-workbench/server/internal/wslbridge	0.030s
GO_EXIT=0
```

完整见 `raw/test-go.txt`。

### 2.4 Playwright e2e 全量（含新 `group-chat-concepts.spec.ts`）

```bash
cd desktop/renderer
E2E_FIXTURE_PORT=8892 E2E_APP_PORT=4174 PLAYWRIGHT_JSON_OUTPUT_NAME=../../verification/group-chat/raw/e2e-results.json \
  npx playwright test --reporter=list,json
```

原始输出尾部（完整见 `raw/e2e.txt`，JSON 见 `raw/e2e-results.json`）：

```text
  ✓  107 [desktop] › e2e/visual.spec.ts:5:1 › matches the reviewed chat appearance in light mode (646ms)
  ✓  108 [desktop] › e2e/visual.spec.ts:22:1 › matches the reviewed chat appearance in dark mode (666ms)
  ✓  109 [mobile] › e2e/mobile.spec.ts:9:1 › fits a phone viewport and keeps touch targets usable (836ms)
  ✓  110 [mobile] › e2e/mobile.spec.ts:32:1 › pastes and sends an image with touch interactions (1.6s)
  ✓  111 [wide] › e2e/wide.spec.ts:5:1 › uses the centered column and a windowed transcript at 2K (1.6s)
  ✓  112 [wide] › e2e/wide.spec.ts:49:1 › keeps background tasks and subagent rows inside the 2K column (793ms)

  112 passed (3.2m)
```

机器可读统计：expected=112, unexpected=0, flaky=0, skipped=0, durationMs=192713.585；新增 group-chat-concepts 测试数=8。

### 2.5 真实 Electron 录屏与成片

```bash
node verification/group-chat/record.mjs     # 真实 Electron + embedded Go API/host/bridge + 真实 Claude/Codex CLI；输出 raw/group-chat.webm + raw/timeline.json（日志：raw/electron-record.txt）
node verification/group-chat/encode.mjs     # 裁掉 21.864s 非镜头准备段 + ASS 中文字幕烧录 + H.264 MP4（日志：raw/encode.txt）
```

- 录制方式：`desktop/main.cjs` 真实 Electron 启动，真实 embedded Go API/host（`icode-api`/`icodelet`）+ 真实 bridge runtime；隔离临时 profile + 固定 seed git repo + 共享 room workspace；真实 Linux Claude Code CLI 与真实 Codex app-server 协议对端为 `fake-provider.mjs`/`fake-codex.mjs`；owner post 使用自然语言 prompt（不在 UI 暴露 scenario 标记）；无前端 DOM/store 注入；所有事件经 bridge → host → 每 seat ChatSessionStore → UI；交互为 Playwright Electron 真实鼠标/键盘；Playwright `recordVideo` 1920×1080 25fps。
- 对齐与字幕校验：`record.mjs` 在动作/结果边界精确打 mark（每个 caption 显式包含且仅包含其 ids，脚本强校验；动作前后有明确停顿和结果验证，如 quote 断言 `@Nova` + quote 后再切 caption）；`encode.mjs` 以 harness 记录的 `launchStartWall` 作为 Playwright 视频起点校准并再次校验 caption IDs 后才生成 ASS 字幕；`encode.mjs` 在 1920×1080 应用画面下方 pad 60px 独立字幕栏（1920×1140，ASS PlayResY=1140，MarginV=18），字幕不覆盖 composer、审批 receipt dock、队列或 context ring；`coverage.mjs` 从 caption 文本解析 ID，缺失/不一致即失败，汇总 caption 不计入 ID 证据。
- 字幕：`raw/group-chat.ass` 由 timeline 生成，中文字幕包含概念 ID + 动作/结果，经 ffmpeg libass（Microsoft YaHei，fontsdir）烧录；共 51 条 timeline 标记，覆盖全部 C01–C22 / I01–I22。
- 原始录制：`raw/group-chat.webm`（VP9，1920×1080，25fps，200.32s）；成片：`group-chat.mp4`（H.264 yuv420p，1920×1140 = 1920×1080 应用画面 + 60px 独立字幕栏，25fps，faststart，178.44s，满足 60–180s 与 ≥1920×1080；2560×1440 由独立截图覆盖）。
- SHA-256：group-chat.mp4 `a0e3e469e788dfc19b7a9c3ccfa796c3d56bdbf633be88fffda0ea7248937c2a`；raw/group-chat.webm `712335db8fb57e00e32ef923977adc340cbf3c52dcf753eddd6f5da8ff8789a2`。

### 2.6 2560×1440 明暗关键截图

```bash
node verification/group-chat/screenshots.mjs   # 日志：raw/electron-screenshots.txt
```

- 真实 Electron 页面经 CDP `Emulation.setDeviceMetricsOverride({width:2560,height:1440,deviceScaleFactor:1,mobile:false})` 后由真实 `page.screenshot` 输出；每个 PNG 读写尺寸断言 2560×1440；共 19 张（light/dark，含 16/17 composer context usage ring + audience/recipient meta 的 light/dark 截图），清单见 `screenshots/manifest.json`。

### 2.7 覆盖率生成

```bash
node verification/group-chat/coverage.mjs
node verification/group-chat/report.mjs
```

```json
{
  "summary": {
    "total": 44,
    "pass": 44,
    "fail": 0,
    "missing": 0
  },
  "e2e": {
    "startTime": "2026-12-30T03:50:46.383Z",
    "duration": 192713.585,
    "expected": 112,
    "skipped": 0,
    "unexpected": 0,
    "flaky": 0
  },
  "unit": {
    "log": "raw/test-unit.txt",
    "typecheckExit": 0,
    "vitestExit": 0,
    "testFilesPassed": 199,
    "testFilesTotal": 199,
    "testsPassed": 1196,
    "testsTotal": 1196
  },
  "video": {
    "codec": "h264",
    "width": 1920,
    "height": 1140,
    "pixelFormat": "yuv420p",
    "frameRate": "25/1",
    "durationSeconds": 178.44,
    "sizeBytes": 9279867
  },
  "screenshots": 19
}
```

## 3. ffprobe 证据

```bash
ffprobe -v error -show_entries format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate -of json verification/group-chat/group-chat.mp4
```

```json
{
  "codec": "h264",
  "width": 1920,
  "height": 1140,
  "pixelFormat": "yuv420p",
  "frameRate": "25/1",
  "durationSeconds": 178.44,
  "sizeBytes": 9279867,
  "bitRate": 416044
}
```

完整原始输出见 `raw/ffprobe.json`。

## 4. 逐 ID 覆盖（由 coverage.json 生成）

| ID | 状态 | Playwright 测试（group-chat-concepts） | 视频时间戳 / 标记数 | 截图数 | 实现文件 |
|---|---|---|---|---|---|
| C01 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:07 (1) | 2 | `desktop/renderer/src/group/GroupSeatRegistry.tsx`<br>`shared/chat/projection.ts`<br>`shared/session/chat/transcript/ChatRowView.tsx` |
| C02 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:01 (1) | 1 | `desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx` |
| C03 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:01 (1) | 1 | `desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`shared/group/group-view-model.ts`<br>`shared/session/chat/composer/ChatComposer.tsx` |
| C04 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:03 (4) | 3 | `desktop/renderer/src/group/BotGroupMembersPanel.tsx`<br>`server/internal/api/bot_group_service.go`<br>`server/internal/host/group_handlers.go`<br>`server/internal/bot/group.go` |
| C05 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats<br>[PASS] [C05][I20] optimistic post failure retry/discard and 2560 wide layout | 0:17 (1) | 0 | `desktop/renderer/src/group/BotGroupTranscript.tsx`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`shared/bot/group-mentions.ts` |
| C06 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:07 (5) | 4 | `shared/group/group-view-model.ts`<br>`server/internal/api/bot_group_frozen.go`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx` |
| C07 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:24 (1) | 2 | `shared/group/group-view-model.ts`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx`<br>`shared/session/chat/transcript/rows/ChatTurnStatusRow.tsx` |
| C08 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:07 (2) | 2 | `shared/group/group-view-model.ts`<br>`shared/session/chat/transcript/ChatRowView.tsx`<br>`shared/chat/projection.ts` |
| C09 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:57 (2) | 0 | `server/internal/api/bot_group_turns.go`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx`<br>`shared/group/group-view-model.ts` |
| C10 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 2:01 (2) | 2 | `shared/group/audience.ts`<br>`desktop/renderer/src/group/group-composer-room.tsx`<br>`desktop/renderer/src/group/BotGroupReplyPicker.tsx` |
| C11 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:24 (3) | 3 | `desktop/renderer/src/group/GroupQueueDock.tsx`<br>`shared/group/group-view-model.ts`<br>`shared/session/chat/queue/ChatQueueCards.tsx`<br>`server/internal/api/bot_group_turns.go` |
| C12 | PASS | [PASS] [C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write dock receipts | 1:10 (1) | 4 | `desktop/renderer/src/group/BotGroupApprovalDock.tsx`<br>`server/internal/api/bot_group_service.go`<br>`shared/session/chat/dock/ChatRequestCard.tsx` |
| C13 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:44 (3) | 4 | `server/internal/api/bot_group_service.go`<br>`server/internal/api/bot_group_turns.go`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx` |
| C14 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:37 (3) | 2 | `desktop/renderer/src/group/GroupBackgroundDock.tsx`<br>`shared/session/chat/work/ChatBackgroundTasksDock.tsx`<br>`shared/session/chat/work/ChatBackgroundTaskRow.tsx` |
| C15 | PASS | [PASS] [C15][C21][I21] compact command audience, live compacting/compacted/failed events and empty-audience rejection | 0:47 (2) | 1 | `server/internal/api/bot_group_commands.go`<br>`server/internal/api/bot_group_turns.go`<br>`shared/session/chat/transcript/rows/ChatCompactionRow.tsx` |
| C16 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:17 (2) | 0 | `desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`shared/session/chat/work/ChatSubagentView.tsx`<br>`shared/session/chat/work/ChatSubagentGroupRow.tsx` |
| C17 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:05 (2) | 2 | `desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`shared/session/chat/transcript/bot-file-links.tsx`<br>`desktop/renderer/src/group/BotGroupFilesPanel.tsx` |
| C18 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:02 (2) | 9 | `desktop/renderer/src/group/BotGroupActivityPanel.tsx`<br>`desktop/renderer/src/group/BotGroupMembersPanel.tsx`<br>`desktop/renderer/src/group/BotGroupFilesPanel.tsx` |
| C19 | PASS | [PASS] [C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks | 2:14 (1) | 1 | `desktop/renderer/src/group/GroupWorkerStrip.tsx`<br>`desktop/renderer/src/group/BotGroupActivityPanel.tsx`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx` |
| C20 | PASS | [PASS] [C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks | 2:56 (1) | 1 | `verification/group-chat/contract.md`<br>`verification/group-chat/report.md` |
| C21 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats<br>[PASS] [C15][C21][I21] compact command audience, live compacting/compacted/failed events and empty-audience rejection | 1:58 (3) | 2 | `desktop/renderer/src/group/group-composer-room.tsx`<br>`shared/session/chat/composer/ChatComposer.tsx`<br>`shared/session/chat/composer/useRoomComposer.ts`<br>`shared/session/chat/composer/room.ts` |
| C22 | PASS | [PASS] [C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks | 0:01 (2) | 0 | `scripts/check-ui-boundaries.mjs`<br>`shared/group/group-view-model.ts`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx` |
| I01 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:08 (1) | 1 | `shared/session/chat/transcript/rows/ChatTurnFoldRow.tsx`<br>`shared/chat/projection.ts` |
| I02 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:26 (2) | 1 | `shared/session/chat/transcript/rows/ChatFileRow.tsx`<br>`shared/chat/edit-diff.ts` |
| I03 | PASS | [PASS] [C01][C06][C08][C17][I01][I03] group turns reuse shared seat rows, folds, diff rollup and file links | 0:13 (1) | 1 | `shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx`<br>`shared/chat/projection.ts` |
| I04 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:17 (3) | 0 | `shared/session/chat/work/ChatSubagentGroupRow.tsx`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`shared/session/chat/work/ChatSubagentView.tsx` |
| I05 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:41 (2) | 0 | `desktop/renderer/src/group/GroupBackgroundDock.tsx`<br>`shared/session/chat/work/ChatBackgroundTasksDock.tsx` |
| I06 | PASS | [PASS] [C14][C16][I02][I04][I05][I06] active edit cards, subagent full history and background task stops | 0:45 (1) | 0 | `desktop/renderer/src/group/GroupBackgroundDock.tsx`<br>`shared/session/chat/work/ChatBackgroundTasksDock.tsx` |
| I07 | PASS | [PASS] [C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write dock receipts | 1:10 (1) | 1 | `desktop/renderer/src/group/BotGroupApprovalDock.tsx` |
| I08 | PASS | [PASS] [C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write dock receipts | 1:14 (1) | 1 | `desktop/renderer/src/group/BotGroupApprovalDock.tsx`<br>`server/internal/api/bot_group_service.go` |
| I09 | PASS | [PASS] [C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write dock receipts | 1:21 (1) | 1 | `desktop/renderer/src/group/BotGroupApprovalDock.tsx`<br>`server/internal/api/bot_group_service.go` |
| I10 | PASS | [PASS] [C12][I07][I08][I09][I10] multi-member approvals switch without losing card state and write dock receipts | 1:16 (1) | 1 | `desktop/renderer/src/group/BotGroupApprovalDock.tsx`<br>`server/internal/api/bot_group_service.go` |
| I11 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:30 (2) | 1 | `desktop/renderer/src/group/GroupQueueDock.tsx`<br>`shared/session/chat/queue/ChatQueueCards.tsx`<br>`server/internal/api/bot_group_turns.go` |
| I12 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:30 (2) | 3 | `desktop/renderer/src/group/GroupQueueDock.tsx`<br>`shared/group/group-view-model.ts`<br>`server/internal/api/bot_group_turns.go` |
| I13 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:24 (2) | 1 | `desktop/renderer/src/group/GroupQueueDock.tsx`<br>`shared/session/chat/queue/ChatQueueCards.tsx`<br>`server/internal/api/bot_group_turns.go` |
| I14 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 1:58 (4) | 2 | `desktop/renderer/src/group/group-composer-room.tsx`<br>`shared/session/chat/composer/useRoomComposer.ts`<br>`shared/group/audience.ts` |
| I15 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:57 (2) | 0 | `server/internal/api/bot_group_turns.go`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx` |
| I16 | PASS | [PASS] [C07][C11][C13][I11][I12][I13][I16] per-seat queue steer/send-now/edit/delete, member stop and Escape | 1:44 (2) | 1 | `desktop/renderer/src/group/BotGroupWorkspace.tsx`<br>`desktop/renderer/src/group/BotGroupTranscript.tsx`<br>`server/internal/api/bot_group_service.go` |
| I17 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 1:10 (1) | 4 | `shared/group/group-view-model.ts`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx` |
| I18 | PASS | [PASS] [C02][C03][C04][C05][C09][C10][C18][C21][I14][I15][I17][I18] handoff, composer audience/draft/quote, items and members seats | 0:02 (4) | 4 | `desktop/renderer/src/group/BotGroupActivityPanel.tsx`<br>`desktop/renderer/src/group/BotGroupMembersPanel.tsx`<br>`desktop/renderer/src/group/BotGroupFilesPanel.tsx` |
| I19 | PASS | [PASS] [C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks | 2:22 (2) | 1 | `desktop/renderer/src/group/GroupWorkerStrip.tsx`<br>`desktop/renderer/src/group/BotGroupWorkspace.tsx` |
| I20 | PASS | [PASS] [C05][I20] optimistic post failure retry/discard and 2560 wide layout | 2:56 (1) | 0 | `shared/session/chat/chat.css`<br>`shared/bot/group.css`<br>`verification/group-chat/screenshots.mjs` |
| I21 | PASS | [PASS] [C15][C21][I21] compact command audience, live compacting/compacted/failed events and empty-audience rejection | 0:47 (2) | 1 | `server/internal/api/bot_group_commands.go`<br>`shared/session/chat/transcript/rows/ChatCompactionRow.tsx`<br>`shared/chat/projection.ts` |
| I22 | PASS | [PASS] [C19][C20][C22][I19][I22] worker strip open/stop stays separate from seat background tasks | 2:56 (1) | 0 | `desktop/renderer/e2e/chat.spec.ts`<br>`desktop/renderer/e2e/bot.spec.ts`<br>`desktop/renderer/e2e/visual.spec.ts`<br>`desktop/renderer/e2e/wide.spec.ts` |

> 视频时间戳为成片 `group-chat.mp4` 中的第一个 mark 时间；每个 ID 的 caption 均含 ID 并有机器校验 `captionVerified=true`。

## 5. 后端摘要

- **Schema v12**（`server/internal/api/store.go`）：`bot_groups.revision`、`bot_group_members.stopped_through_seq`、`bot_group_posts.command_json`、`bot_group_turns.session_id/outcome/duration_ms/frozen_json/queue_text/steered_into_turn_id/queue_removed/handed_off_json`、`bot_group_cleanups.keep_history`；迁移路径 v11→v12 与 `store_migration_test.go` 断言。
- **Seat / 历史**：`ensureMemberSeat(..., resume)` / `closeMemberSeat(..., keepHistory)`；移除成员先 cancel/freeze 再 host `GroupMemberClose{KeepHistory:true}`；重进 `resume=false` 新建 seat 不删旧 seat；`EnsureGroupSeatSession` 新 seat 语义；删除 Group 仍清理所有 seats/workspace。
- **Turn 绑定与冻结**：`deliverGroupTurnLocked` 绑定 `session_id`/`host_turn_id`；完成/失败/取消抓取 seat history（分页回溯、512KB 截断标记 `truncated`）写 `frozen_json`；`snapshotLocked` 输出 `operationId/sessionId/outcome/durationMs/frozen/paused/memberRemoved/queue*`；`sessionId` 冻结保证历史 Turn 指向旧 seat。
- **Stop / Resume**：`POST /groups/{id}/stop {memberId?}` 取消 active（host `SessionCancelTurn`，标记 cancelled+outcome stopped）并设置成员 cutoff；queued 保留并派生 paused；`POST /groups/{id}/queue/resume` 清 cutoff + `group.stopped=false` 并派发；新 post seq 大于 cutoff 可继续并清 group stopped。
- **Queue**：`POST /turns/{id}/steer`（要求 queued + 成员 active hostTurnId；真实 `session.steer` 后 mark steered）、`POST /send-now`（busy 409；idle/paused 清 cutoff + 真实 `BotWake`）、`PATCH/DELETE /turns/{id}/queue`（queue_text / removed_queue；不篡改 owner post）。
- **Compact / 受众**：`bot_group_commands.go` 解析 `@Name /compact [instructions]`，仅前置 mention 为受众（否则 replyMode），空受众 400 可读拒绝，带附件按普通帖；command post prompt 为裸 `/compact`，不读 room history；命令 post 不进入后续成员 room context。
- **Room context / Handoff**：普通 post prompt 构建带作者归属的 quoted room history（24k 上限、旧行优先淘汰，排除 command/自己/当前 post）；handoff 使用 `handed_off_json` durable reserve、同一父/目标只 reserve 一次、目标已有 active turn 不重复唤醒、stop cutoff 阻止新 handoff、达到上限写 `handoffLimitReached`。
- **Approval / Frozen / usage**：respond 直接调 host respondPermission/Question + durable receipt；`FinishTurn` 改为 `COALESCE(?, usage_json)` 保留运行中写入的真实 usage，避免重开/历史丢失 Codex context window；hostdata 新增回归测试。

## 6. 决策与冲突落地（用户已确认 C1–C13，确认决策不是缺口）

> 以下决策均已在 `contract.md` §11 由用户确认。尤其 C2（Group 队列方案 A，非 host `chat_queue`）与 C4（直接 host respond + durable receipt，不生成房间 owner post）是与 Orca 模型的有意差异，不得当作未实现缺口或 FAIL 依据。

- **C1 / Stop**：Stop 不再取消 queued；queued 保留 paused，新增 Resume；`TestGroupOfflineDeliveryStopAndRetry` 更新断言并补测试。
- **C2 / 队列**：采用方案 A（Group 级每 Seat 队列 + 真实 host steer/BotWake）；报告已注明不是 host seat `chat_queue`。
- **C3 / 命名**：右侧可见标签改为 Items / Members / Files，header 按钮 `Items panel` / `Items`；`group.spec.ts` 仅最小更新该选择器。
- **C4 / Approval**：保留直接 host 应答 + durable receipt，不生成房间 owner post；报告注明与 Orca room-post 模型不同。
- **C5 / Receipt**：receipt 移到 dock，保留 `.chat-receipt` 类与可读文本；transcript 不再重复。
- **C6 / Former seat**：移除保留旧 seat（KeepHistory），重进新建 seat；旧 Turn 通过 frozen/session 绑定保留历史。
- **C7 / Header**：header 使用派生 Working / Waiting / Idle / Stopped / Offline + note；sidebar 保持现有 labels（Idle/Stopped/Needs you/N working）。
- **C8–C9 / Compact & Context**：空受众拒绝 + 附件普通帖；只消费真实 Claude compact/真实 Codex usage；缺口列明。
- **C10 / 测试更新**：仅更新计划内 intentional 断言（Stop 语义、schemaVersion 12、Items 标签、transcript receipt 移出/共享 rows、optimistic 失败态、Members Stop 菜单项等）。
- **C11 / 后置清单**：Room/Thread、remote member/ask、peer mail、automation/item/report post、跨 Thread Items、quiet wake、usage limit line、unread/latest preview 等均列入 §7；不伪造。
- **C12 / Handoff 去重**：同一父 Turn 同一目标 durable 只 reserve 一次；目标同 post 已有 active 不重复唤醒；上限写 `handoffLimitReached`。
- **C13 / 共享扩展**：允许且仅做 additive 扩展；补 `projectChatTurn` parity 单测 + chat/bot/wide/visual/mobile e2e 回归。
- **Quote 自动提及（review 修复，属 C13/C21 范围）**：`quoteToComposer` 从选中文本所属 Turn 解析成员并 `replyTo` + `appendQuote`；`useRoomComposer` 使用函数式 draft 更新保证同一 tick 组合正确；E2E 断言 `@Nova` + Markdown quote + `Sends to Nova`，真实录屏/截图抽检。

### 6.1 确认决策与模型差异（非缺口，机器记录见 `coverage.json#decisions`）

- **group-queue**（user C2）— Group 队列采用方案 A：Group 级 per-seat 队列 + 真实 seat steer/BotWake，不是 host seat chat_queue：队列以 BotGroupTurn(status=queued) 存储；Steer 调真实 host session.steer 注入 seat 活动 turn；Send now 调真实 BotWake；不写入 hostdata chat_queue 表。与 Orca 的 seat-session 队列模型不同，是用户确认的实现方案。
- **approval-room-post**（user C4）— Approval 回答直接 host respondPermission/Question + durable receipt，不生成房间 owner post：respond 直接调用真实 host SessionRespondPermission/Question 并写 durable receipt；receipt 在 dock（.chat-receipt）而非 transcript 重复。与 Orca 的 room-post 模型不同，是用户明确确认的决策（contract.md §11 C4），不是缺口，也不按原型通用描述判 FAIL。
- **stop-queued-paused**（user C1）— Stop 只取消 active/delivering/waiting；queued 保留 paused，新增 Resume：Stop 写成员 cutoff 并取消活动 turn；queued turn 保留在队列并派生 paused；Resume 清 cutoff 后派发；新 post 可继续。TestGroupOfflineDeliveryStopAndRetry 已按新语义更新并补测。
- **keep-history-seats**（user C6）— 成员移除 KeepHistory 保留旧 seat（只读历史），重进新建 seat，删除 Group 才移除全部 seats：移除成员 host GroupMemberClose{KeepHistory:true}；重进 resume=false 新建 seat；旧 Turn 冻结快照仍可读；删除 Group 才 Remove 所有 seats。
- **items-tabs**（user C3）— 右侧可见标签 Items / Members / Files（四区聚合），不保留误导性 Activity 产品标签：Items 聚合 Needs you / Workers / Background / Recent + 成员过滤；内部组件/导出名保留兼容；group.spec.ts 与 header 按钮 aria 仅最小更新。
- **compact-context-real-only**（user C9）— 只消费真实 Claude compact 事件与真实 Codex context usage，不伪造其他 harness：非 Claude compact 事件与非 Codex context window 明确列为缺口；UI 不硬编码、不伪造并列事件。
- **shared-contract-additive**（user C13）— 仅对共享 Chat 契约做 additive 扩展，Worktree/Bot Chat 行为不变：projectChatTurn/scopedChatStateForTurn、room composer 扩展、ChatQueueCards.targetLabel、ChatBackgroundTasksDock.taskOwner；补 projectChatTurn parity 单测与 chat/bot/wide/visual/mobile 全量回归。
- **quote-auto-mention**（review fix (within C13/C21)）— 引用成员回复时自动补 @Member（quote + replyTo 同一 tick 合成）：quoteToComposer 根据选中文本所属 Turn 自动 replyTo(memberName) 再 appendQuote；useRoomComposer 用函数式 draft 更新避免同 tick 覆盖；E2E 断言 @Nova + Markdown quote + Sends to Nova，录屏/截图抽检。

### 6.2 概念文档“保留”项的落地映射（非缺口，机器记录见 `coverage.json#retainedMappings`）

- **Orca continue / carry on** — permission/question 回答后继续/停止同一 Seat Turn（I08–I10，真实 host resume）；usage limit/restart/后台任务结束后的自动续写依赖 usage limit line，随用户 C11 后置，不伪造续写。
- **Operation dedup** — composer submit 单飞（submittingRef 阻止重复投递）且 failed post 仅显式 Retry/Discard；handoff 以 durable handed_off_json 同一父/目标只 reserve 一次；目标同 post 已 active 不重复唤醒；Stop cutoff 阻止旧 root 重放。
- **File link existence recheck** — openFileLink 每次从当前 group snapshot 的 files 索引重新解析 writer/group workspace；文件 tab 由共享 workspace 预览读取真实内容，缺失/读取失败显示错误而不伪造内容。
- **Item detail / owner check** — Items 行携带 memberId/memberName；Open request 切到该成员 Approval 卡片；Worker Open 要求完整 worktree/session/host/repo 绑定才可用，成员不可用/离线时不提供虚假打开。
- **Quoted reply auto @Name** — 已实现：quoteToComposer 从选中文本所属 Turn 解析成员并 replyTo + appendQuote（同一 tick 函数式 draft）；E2E 断言 @Nova + Markdown quote + Sends to Nova，录屏/截图抽检（见 decisions#quote-auto-mention）。

> 注：`Answer as room post` 按用户 C4 明确决策改为直接 host 应答 + durable dock receipt（见 §6.1 approval-room-post），不是缺口；`quiet wake` / `usage limit line` / `unread / latest preview` 按用户 C11 明确确认列入后置缺口，不是“包装已知问题”。

## 7. 缺口与后置概念（本轮明确不做、不伪造；机器记录见 `coverage.json#gaps`）

- **room-thread** — Room / Thread / 侧聊 / per-thread seat / Chats 菜单 / thread title / per-thread Items / Stop / reply audience：单 Group = 单 Chat；不引入 Room/Thread/侧聊/per-thread seat，不新增 Chats 菜单；所有 Turn 挂在 BotGroupPost root 下。
- **remote-member** — Remote member、remote ask 状态机、remote stop asks：现有 BotGroupMember 支持 hostId/hostOnline，但没有 remote member 的 joinedAfter/computer 身份、remote ask 状态机或 remote stop asks；本轮不伪造。
- **peer-mail** — Peer request / peer mail（question/handoff mail、answer 回写、held/retired mail、mailed 去重）：本轮 Handoff 通过同一 post 下的 BotGroupTurn 表示；peer mail 不实现，mailed 去重留待后续。
- **automation-post**（user C11 已确认） — Automation run post、Item update 生成 Post（fromItems）、Stop 后 Worker report 生成新请求（fromReports）、memorySource/triggeredBy：用户 C11 明确确认本轮不做、不伪造：模型不写这些 line kinds / source metadata。
- **cross-thread-items** — 跨 Thread Items 聚合：单 Group 单 Chat，Items 聚合本群成员 seat 的 Needs you / Workers / Background / Recent，无跨 Thread 维度。
- **non-claude-compact**（user C9 已确认） — 非 Claude harness 的 compact 事件：context.compacting / context.compacted / context.compact_failed 只来自真实 Claude adapter；Codex/OpenCode/Pi/Antigravity 不产生 compact 事件，不伪造。
- **non-codex-context-window**（user C9 已确认） — 非 Codex 的 context window usage：只有 Codex adapter 的真实 usage 同时提供 used tokens 与 modelContextWindow；其他 harness 的 context ring 不渲染，不硬编码。
- **frozen-subagent-history** — Frozen items 的完整 subagent 子历史离线回放：frozen_json 仅冻结 turn + items（含 subagent inline 元数据）；成员移除/seat 不可读后，子代理完整子历史不可回放；在线 seat 可读时 Open 完整历史正常。
- **quiet-wake**（user C11 已确认） — Quiet wake：用户 C11 明确确认本轮不做、不伪造：无可见回复的完成 turn 仍按真实 seat 结果投影，不伪造 quiet-wake 抑制事件。
- **usage-limit-line**（user C11 已确认） — Usage limit line：用户 C11 明确确认本轮不做：不实现 usage limit 提示行，不硬编码用量/限额。
- **latest-preview**（user C11 已确认） — Group 侧栏 latest preview / unread 计数：用户 C11 明确确认本轮不做：不实现 sidebar latest preview/unread；group summary/sidebar 保持现有状态标签。
- **compact-failure-recording** — 真实录屏展示 compact 成功；compact_failed warning 由 e2e 覆盖：真实 Claude CLI compact 失败场景未在 Electron 录屏中触发；compact_failed 行由 group-chat-concepts.spec.ts（真实事件形状 fixture）和共享组件测试验证。
- **video-resolution** — Video is 1920x1140 (1920x1080 app frame + 60px subtitle bar); 2560x1440 evidence is screenshot-based：Real Electron recording is H.264 yuv420p 1920x1140 (1920x1080 app content + dedicated 60px subtitle bar so captions never cover composer/receipts/queue; >=1080p minimum); preferred 2560x1440 is covered by real Electron CDP 2560x1440 light/dark screenshots with asserted PNG dimensions.

## 8. 2560×1440 截图清单

| 文件 | IDs | 说明 |
|---|---|---|
| `screenshots/01-group-overview-light.png` | C01, C02, C03, C18, I17, I18 | 2560x1440 light Group room: header status/Replies chip, single timeline, Items/Members/Files sidebar. |
| `screenshots/02-group-turn-details-light.png` | C01, C06, C08, C17, I01, I02, I03 | 2560x1440 light Group turn details: Worked for fold, 6-file diff rollup with expanded diff, shared seat rows. |
| `screenshots/03-group-turn-details-dark.png` | C06, C08, C18, I17 | 2560x1440 dark Group turn details: shared rows and diff rollup on the flat design baseline. |
| `screenshots/04-group-members-light.png` | C04, C18, I18 | 2560x1440 light Members panel: unique seat ids, roles, presence and default reply coordinator. |
| `screenshots/05-group-files-light.png` | C17, C18, I18 | 2560x1440 light Files panel: shared group workspace tree with member writer hints. |
| `screenshots/06-group-approvals-light.png` | C07, C12, I07, I17 | 2560x1440 light Waiting: header Waiting + note, multi-member Approval switcher with shared request cards. |
| `screenshots/07-group-approval-receipt-light.png` | C12, I08 | 2560x1440 light Approval receipt: Allow once writes a durable dock receipt; remaining member card stays mounted. |
| `screenshots/18-group-approval-deny-light.png` | C12, I10 | 2560x1440 light Deny receipt: Patch approval Deny is kept in the dock beside Forge Allow once; Patch turn replies without running the denied command. |
| `screenshots/19-group-approval-session-light.png` | C12, I09 | 2560x1440 light Allow for session receipt: three durable dock receipts (Allow once, Deny, Allow for session) with Forge turn continuing after the host allow-for-session decision. |
| `screenshots/08-group-items-dark.png` | C18, I18, C20 | 2560x1440 dark Items panel: Needs you / Workers / Background / Recent aggregation; no prototype tools or threads. |
| `screenshots/09-group-queue-busy-light.png` | C07, C11, C13, I11, I12, I13 | 2560x1440 light busy Queue: per-seat target → Nova, Steer enabled, Send now disabled with explanation. |
| `screenshots/10-group-queue-paused-light.png` | C11, C13, I12, I16 | 2560x1440 light stopped turn: active turn cancelled, queued turn retained paused with Resume and enabled Send now. |
| `screenshots/11-group-queue-paused-dark.png` | C11, C13, C18, I12 | 2560x1440 dark paused Queue: Paused after stop retained on the flat design baseline. |
| `screenshots/12-group-compact-light.png` | C15, I21 | 2560x1440 light Compact: real Claude CLI compaction row inside the group turn; command audience /compact → Nova. |
| `screenshots/13-group-worker-light.png` | C19, I19 | 2560x1440 light Worker strip: independent Worker Session dispatch above shared background dock. |
| `screenshots/14-group-frozen-members-light.png` | C04, C06, C18 | 2560x1440 light member removal: former seat keeps old turns as a visibly marked Frozen snapshot; new seat on re-add. |
| `screenshots/15-group-frozen-members-dark.png` | C04, C06, C13, C18, I17 | 2560x1440 dark frozen history: former seat turns stay readable as partial/frozen content, never faked as live. |
| `screenshots/16-group-composer-context-light.png` | C10, C14, C21, I14 | 2560x1440 light composer: @Scout mention shows Sends to Scout audience, Codex recipient meta and real 8% context usage ring. |
| `screenshots/17-group-composer-context-dark.png` | C10, C14, C21, C18, I14 | 2560x1440 dark composer: audience preview, Codex recipient meta and real context usage ring on the flat design baseline. |

清单 JSON：`screenshots/manifest.json`；全部 2560×1440，共 19 张。

## 9. 原始证据索引

- `verification/group-chat/contract.md` — Step 0 契约/映射/冲突/逐 ID 计划 + 用户 C1–C13 确认记录与实现补充
- `verification/group-chat/raw/` — Go/unit/boundaries/e2e 日志与 JSON、electron-record.txt、electron-screenshots.txt、encode.txt、原始 webm、ASS、ffprobe、timeline
- `verification/group-chat/timeline.json` — 成片时间线（每个 caption + 视频秒数）
- `verification/group-chat/coverage.json` — 机器生成逐 ID 覆盖
- `verification/group-chat/screenshots/` — 2560×1440 light/dark PNG + manifest
- `verification/group-chat/review.md` — 独立 reviewer 审查结论

