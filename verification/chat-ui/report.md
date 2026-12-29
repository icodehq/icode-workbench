# Chat UI 概念实现与验证报告（Worktree Chat + Bot Chat）

- 生成时间：2026-12-29T16:51:02.387Z
- 分支：`feature/refactor-chat-ui`
- 基线 commit：`8d7d2add415dbfeadcf3ab4ef17afce68c210751`（chore(release): v0.99.2）
- 工作区：包含未提交变更（当前工作树 diff + verification/chat-ui 证据）
- 范围：Worktree Chat + Bot Chat；Group Chat 明确不在范围；后端未改动（决策 K）

> 说明：独立 reviewer 的 PASS/FAIL 结论见 `verification/chat-ui/review.md`。本报告不替代独立审查；所有状态与时间戳由 `coverage.mjs` 从真实测试/录制输出生成。

## 1. 实现摘要

- 共享 Chat contract：`shared/chat/view-model.ts` 与 `shared/chat/use-chat-controller.ts` 将 Session 状态投影为统一 rows/dock/composer 视图模型；Worktree Chat（`shared/workbench/WorkspaceSurface.tsx`）与 Bot Chat（`desktop/renderer/src/BotWorkspace.tsx`）都只渲染 `ChatSessionPane`，没有重复排序/投影。
- 共享 UI：`ChatSessionHeader`、`ChatTurnStatusRow`、`ChatFileRow`、`ChatTurnDiffRow`、`ChatSubagentGroupRow`、`ChatBackgroundTaskRow`、`ChatBackgroundTasksDock`、`ChatQueueCards`、`ChatRequestDock`、`ChatRequestReceipt`、`ChatCompactionRow`、`ChatContextUsageRing`、`ChatComposer`。
- 决策落地：
  - A Dock 只保留当前/最近 task run（`selectCurrentTaskRun` 按时间区间分组，旧 settled run 不累积；transcript 保留）；
  - B 保持 host 语义：忙碌 Steer 按 `canSteer`，Send now 忙碌禁用并说明，idle/paused 可用，paused queue 保留；
  - C receipt 在 dock（保留 `.chat-receipt`），第二个按钮 `Allow for session`，保留 worker_event receipts；
  - D 活动 Turn Edit diff 默认折叠；所有 completed turns 汇总 turn diff rollup（含单文件），多文件 Show more，保留长 diff Show more；
  - E Stop 移到活动 Turn 顶部状态行（Working/Waiting/Compacting + elapsed + Stop，保留 `.chat-live-line` 兼容）；composer 纯输入；Escape 仍可停止；底部仅 streamed reasoning/minimal expression；
  - F inline subagent 展开 prompt/last/operation，保留 Open 完整子历史；
  - G 共享 `ChatSessionHeader` 在 `ChatSessionPane` 内；Bot 容器 header 不显示 Session 状态 badge（只 Bot 身份/Actions/Worker 计数），Bot sidebar Activity 仅 Worker；Session pill 仅 `Working / Waiting for approval / Idle`，无 `Session ·` 前缀，含 monitoring note；
  - H 更新旧断言；I ≥2000px 内容宽度约 1120px + 轻量 token 缩放，更新 wide.spec 与 visual snapshots；J paused queue 保留、仅空时隐藏；K 不改后端并记录缺口；
  - 真实 store 修复：permission/question 解决后 waiting turn 恢复 streaming；`sendQueued` 使用真实返回 turnId 建立 optimistic turn（支撑真实 I11）；`selectCurrentTaskRun` 修复并发活动+settled 任务被旧 ordinal 误清。

## 2. 复现命令与原始结果

### 2.1 Typecheck + 单元测试（`cd desktop/renderer`）

```bash
node --version   # v24.15.0
cd desktop/renderer && npx tsc --noEmit
cd desktop/renderer && npx vitest run
```

原始输出摘要（完整见 `verification/chat-ui/raw/test-unit.txt`）：

```text
TSC_EXIT=0
 Test Files  191 passed (191)
      Tests  1101 passed (1101)
   Duration  15.96s (environment 51%, import 22%, tests 20%, transform 4%, setup 2%, worker 1%)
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

完整见 `verification/chat-ui/raw/test-boundaries.txt`。

### 2.3 Go 测试（server 未改动，仅验证相关包不回归）

```bash
cd server && go test -count=1 ./internal/session ./internal/hostdata ./internal/activity
```

```text
ok  	github.com/icodehq/icode-workbench/server/internal/session	1.350s
ok  	github.com/icodehq/icode-workbench/server/internal/hostdata	0.339s
ok  	github.com/icodehq/icode-workbench/server/internal/activity	0.575s
GO_EXIT=0
```

完整见 `verification/chat-ui/raw/test-go.txt`。

### 2.4 Playwright e2e 全量（含新 `chat-ui-concepts.spec.ts`）

```bash
cd desktop/renderer
PLAYWRIGHT_JSON_OUTPUT_NAME=../../verification/chat-ui/raw/e2e-results.json \
  npx playwright test --reporter=list,json
```

原始输出尾部（完整见 `verification/chat-ui/raw/e2e.txt`，JSON 见 `verification/chat-ui/raw/e2e-results.json`）：

```text
  ✓  96 [mobile] › e2e/mobile.spec.ts:9:1 › fits a phone viewport and keeps touch targets usable (917ms)
  ✓  97 [mobile] › e2e/mobile.spec.ts:32:1 › pastes and sends an image with touch interactions (1.5s)
  ✓  98 [wide] › e2e/wide.spec.ts:5:1 › uses the centered column and a windowed transcript at 2K (1.6s)
  ✓  99 [wide] › e2e/wide.spec.ts:49:1 › keeps background tasks and subagent rows inside the 2K column (738ms)

  99 passed (2.2m)
```

机器可读统计：expected=99, unexpected=0, flaky=0, skipped=0, durationMs=130450.916；新增 concept spec 测试数=33。existing chat/bot/wide/visual/mobile/a11y/review/group/multiclient/terminal-links 全部通过。

### 2.5 真实 Electron 录屏与成片

```bash
node verification/chat-ui/record.mjs     # 真实 Electron + embedded API/host/bridge + 真实 Claude/Codex CLI；输出 raw/chat-ui.webm + raw/timeline.json
node verification/chat-ui/encode.mjs     # 裁掉 16.953s 非镜头准备段 + ASS 中文字幕烧录 + H.264 MP4
```

- 录制方式：`desktop/main.cjs` 真实 Electron 启动，真实 embedded Go API/host（`icode-api`/`icodelet`）+ 真实 bridge runtime；隔离临时 profile + 固定 seed git repo；真实 Linux Claude Code CLI 与真实 Codex app-server 协议对端为 `fake-provider.mjs`/`fake-codex.mjs`；无前端 DOM/store 注入；所有事件经 bridge → host → Session store → UI；交互为 Playwright Electron 真实鼠标/键盘（`showActions` cursor=pointer）；Playwright `recordVideo` 1920×1080 25fps。
- 对齐与字幕校验：`record.mjs` 在动作/结果边界精确打 mark（每个 caption 显式包含且仅包含其 ids，脚本强校验）；`encode.mjs` 以 harness 记录的 `launchStartWall` 作为 Playwright 视频起点校准（`videoEpochSource` 写入 `timeline.json`），并再次校验 caption IDs 与 ids 一致后才生成 ASS 字幕；`coverage.mjs` 从 caption 文本解析 ID，缺失/不一致即失败，且不再用汇总 mark 兜底。
- 字幕：`raw/chat-ui.ass` 由 timeline 生成，中文字幕包含概念 ID + 动作/结果，经 ffmpeg libass（Microsoft YaHei，fontsdir）烧录；共 73 条 timeline 标记。
- 原始录制：`raw/chat-ui.webm`（VP9，1920×1080，25fps，记录时长见 raw ffprobe）；成片：`chat-ui.mp4`（H.264 yuv420p，1920×1080，25fps，faststart，158.44s，满足 60–180s 与 ≥1920×1080；2560×1440 由独立截图覆盖）。
- SHA-256：chat-ui.mp4 `bf0b8887d30266d18b4942be4d72f494331063e9b3ba168fea385c0db4698516`；raw/chat-ui.webm `78105dab6e8268c184f8a021d6f9daa83c88a21925990f3cef37098acd3efdc9`。

### 2.6 2560×1440 明暗关键截图

```bash
node verification/chat-ui/screenshots.mjs
```

- 真实 Electron 页面经 CDP `Emulation.setDeviceMetricsOverride({width:2560,height:1440,deviceScaleFactor:1,mobile:false})` 后由真实 `page.screenshot` 输出；每个 PNG 读写尺寸断言 2560×1440；共 15 张（light/dark），清单见 `screenshots/manifest.json`。

### 2.7 覆盖率生成

```bash
node verification/chat-ui/coverage.mjs
```

```json
{
  "summary": {
    "total": 36,
    "pass": 36,
    "fail": 0,
    "missing": 0
  },
  "e2e": {
    "startTime": "2026-12-29T16:48:46.243Z",
    "duration": 130450.916,
    "expected": 99,
    "skipped": 0,
    "unexpected": 0,
    "flaky": 0
  },
  "unit": {
    "log": "raw/test-unit.txt",
    "typecheckExit": 0,
    "vitestExit": 0,
    "testFilesPassed": 191,
    "testFilesTotal": 191,
    "testsPassed": 1101,
    "testsTotal": 1101
  },
  "video": {
    "codec": "h264",
    "width": 1920,
    "height": 1080,
    "pixelFormat": "yuv420p",
    "frameRate": "25/1",
    "durationSeconds": 158.44,
    "sizeBytes": 7301908
  },
  "screenshots": 15
}
```

## 3. ffprobe 证据

```bash
ffprobe -v error -show_entries format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate -of json verification/chat-ui/chat-ui.mp4
```

```json
{
  "programs": [],
  "stream_groups": [],
  "streams": [
    {
      "index": 0,
      "codec_name": "h264",
      "codec_type": "video",
      "width": 1920,
      "height": 1080,
      "pix_fmt": "yuv420p",
      "r_frame_rate": "25/1",
      "avg_frame_rate": "25/1"
    }
  ],
  "format": {
    "duration": "158.440000",
    "size": "7301908",
    "bit_rate": "368690"
  }
}
```

完整原始输出见 `raw/ffprobe.json`（含 raw webm ffprobe）。

## 4. 2560×1440 截图清单

| 文件 | 尺寸 | 覆盖 ID | 说明 |
|---|---|---|---|
| `screenshots/01-worktree-done-light.png` | 2560×1440 | C01, C02, C03, C12, C16 | 2560x1440 light Worktree Chat Done: shared header Idle, Worktree tabs, Inspector, transcript. |
| `screenshots/02-worktree-diff-expanded-light.png` | 2560×1440 | C06, C07, C08, I02, I03, I04 | 2560x1440 light Worktree Chat: 6-file turn diff rollup with expanded diff and inline subagent detail. |
| `screenshots/03-worktree-diff-expanded-dark.png` | 2560×1440 | C06, C07, C08, C18, I17 | 2560x1440 dark Worktree Chat: same done turn, diff rollup/expanded diff and subagent detail. |
| `screenshots/04-worktree-waiting-light.png` | 2560×1440 | C11, C12, I16 | 2560x1440 light Worktree Chat Waiting for approval: Session header Waiting + request card Allow once/Allow for session/Deny. |
| `screenshots/05-worktree-working-diff-light.png` | 2560×1440 | C03, C06, C11, I02, I07 | 2560x1440 light Worktree Chat Working: active turn status row + Stop, receipt in dock, expanded edit diff card. |
| `screenshots/06-worktree-queue-busy-light.png` | 2560×1440 | C10, I13 | 2560x1440 light Worktree Chat busy composer: Queue card with Steer enabled, Send now disabled + explanation. |
| `screenshots/07-worktree-queue-paused-light.png` | 2560×1440 | C10, I11 | 2560x1440 light Worktree Chat paused queue after Stop: retained queue with Send now enabled and Session pill Idle. |
| `screenshots/08-worktree-background-light.png` | 2560×1440 | C09, C12 | 2560x1440 light Worktree Chat monitoring: two running background task rows and expanded dock with Stop/Stop all. |
| `screenshots/09-worktree-compacting-light.png` | 2560×1440 | C13, I18 | 2560x1440 light Worktree Chat live Compacting status from real Claude CLI /compact. |
| `screenshots/10-worktree-compacted-light.png` | 2560×1440 | C13, I18 | 2560x1440 light Worktree Chat compacted divider row with real pre->post token counts. |
| `screenshots/11-codex-context-ring-light.png` | 2560×1440 | C14 | 2560x1440 light Codex Session: real usage 16k/200k tokens renders composer Context usage ring 8%. |
| `screenshots/12-bot-container-light.png` | 2560×1440 | C02, C15, I14, I15 | 2560x1440 light Bot Chat: Bot container header + shared Session header + Worker strip Working + Activity sidebar showing worker 1 active. |
| `screenshots/13-bot-container-dark.png` | 2560×1440 | C02, C15, C18, I14, I15, I17 | 2560x1440 dark Bot Chat: same Bot container/Worker strip/Activity separation under dark theme. |
| `screenshots/14-worktree-waiting-dark.png` | 2560×1440 | C11, C18, I16, I17 | 2560x1440 dark Worktree Chat Waiting for approval with request card and Session Waiting pill. |
| `screenshots/15-codex-context-ring-dark.png` | 2560×1440 | C14, C18, I17 | 2560x1440 dark Codex Session: context usage ring 8% with real usage data. |

## 5. 逐 ID 覆盖矩阵（C01–C18 / I01–I18）

> 生成源：`coverage.json`。每个 ID 至少有一个 `chat-ui-concepts.spec.ts` 真实 UI 测试（点击/键盘），有至少一个录屏时间戳（`chat-ui.mp4`），部分 ID 另有 2560×1440 截图。全部 36 个 ID 状态见下；N/A=0，FAIL=0。

| ID | 状态 | 实现 | 测试（真实 UI / 结果） | 2560 截图 | 视频时间戳 | 备注/缺口 |
|---|---|---|---|---|---|---|
| C01 | PASS | `shared/chat/view-model.ts`, `shared/chat/use-chat-controller.ts`, `shared/session/chat/ChatSessionPane.tsx` | chat-ui-concepts.spec.ts:164 [C01] Worktree Chat and Bot Chat share one Session chat surface [desktop] — passed (1418ms) | `screenshots/01-worktree-done-light.png` | `chat-ui.mp4` @ 0:01（1s） |  |
| C02 | PASS | `shared/session/chat/ChatSessionHeader.tsx`, `shared/chat/view-model.ts`, `desktop/renderer/src/BotWorkspace.tsx`, `shared/workbench/WorkspaceSurface.tsx` | chat-ui-concepts.spec.ts:201 [C02] Session header stays inside Chat while Bot container identity stays outside [desktop] — passed (1094ms) | `screenshots/01-worktree-done-light.png`<br>`screenshots/12-bot-container-light.png`<br>`screenshots/13-bot-container-dark.png` | `chat-ui.mp4` @ 0:01（1s） |  |
| C03 | PASS | `shared/chat/view-model.ts`, `shared/session/chat/transcript/rows/ChatTurnStatusRow.tsx`, `shared/session/chat/ChatSessionPane.tsx` | chat-ui-concepts.spec.ts:217 [C03] Turn shows prompt, Working status, elapsed time and a single Stop control [desktop] — passed (715ms) | `screenshots/01-worktree-done-light.png`<br>`screenshots/05-worktree-working-diff-light.png` | `chat-ui.mp4` @ 0:02（2.501s） |  |
| C04 | PASS | `shared/session/chat/transcript/ChatTranscript.tsx`, `shared/session/chat/ChatDisclosure.tsx` | chat-ui-concepts.spec.ts:241 [C04] [I01] Completed turn folds work behind Worked for and toggles open [desktop] — passed (862ms) | —（见视频） | `chat-ui.mp4` @ 0:14（14.507s） |  |
| C05 | PASS | `shared/chat/projection.ts`, `shared/session/chat/transcript/ChatRowView.tsx` | chat-ui-concepts.spec.ts:282 [C05] Items render assistant, reasoning, tool call and result in order with states [desktop] — passed (1117ms) | —（见视频） | `chat-ui.mp4` @ 0:17（17.343s） |  |
| C06 | PASS | `shared/session/chat/transcript/rows/ChatFileRow.tsx`, `shared/chat/edit-diff.ts`, `shared/session/chat/transcript/tools/DiffBlock.tsx` | chat-ui-concepts.spec.ts:346 [C06] [I02] Active edit diff card is collapsed by default and toggles diff lines [desktop] — passed (811ms) | `screenshots/02-worktree-diff-expanded-light.png`<br>`screenshots/03-worktree-diff-expanded-dark.png`<br>`screenshots/05-worktree-working-diff-light.png` | `chat-ui.mp4` @ 0:45（45.526s） | C06 的 Edit 卡片 e2e 断言 Edited/path/+N−M/chevron 展开收起；C07 的 e2e 同时断言 Added/Deleted/Edited 标签；真实录屏另有真实 Write/Edit diff。 |
| C07 | PASS | `shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx`, `shared/chat/view-model.ts` | chat-ui-concepts.spec.ts:381 [C07] [I03] Completed turns roll up file diffs with per-file expand and Show more [desktop] — passed (955ms) | `screenshots/02-worktree-diff-expanded-light.png`<br>`screenshots/03-worktree-diff-expanded-dark.png` | `chat-ui.mp4` @ 0:21（21.968s） |  |
| C08 | PASS | `shared/session/chat/work/ChatSubagentGroupRow.tsx`, `shared/chat/projection.ts` | chat-ui-concepts.spec.ts:416 [C08] [I04] Subagent card expands inline details and keeps Open full history [desktop] — passed (743ms) | `screenshots/02-worktree-diff-expanded-light.png`<br>`screenshots/03-worktree-diff-expanded-dark.png` | `chat-ui.mp4` @ 0:31（31.151s） |  |
| C09 | PASS | `shared/session/chat/work/ChatBackgroundTaskRow.tsx`, `shared/session/chat/work/ChatBackgroundTasksDock.tsx`, `shared/chat/view-model.ts` | chat-ui-concepts.spec.ts:463 [C09] Background tasks render in transcript and dock with active/done counts [desktop] — passed (661ms) | `screenshots/08-worktree-background-light.png` | `chat-ui.mp4` @ 1:35（95.666s） |  |
| C10 | PASS | `shared/session/chat/queue/ChatQueueCards.tsx`, `shared/chat/view-model.ts`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:604 [C10] Queue cards show count, busy Steer, disabled Send now and hide when empty [desktop] — passed (717ms) | `screenshots/06-worktree-queue-busy-light.png`<br>`screenshots/07-worktree-queue-paused-light.png` | `chat-ui.mp4` @ 0:57（57.014s） |  |
| C11 | PASS | `shared/session/chat/dock/ChatRequestDock.tsx`, `shared/session/chat/dock/ChatRequestReceipt.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:629 [C11] Requests put Session in Waiting and move a receipt to the dock after decision [desktop] — passed (644ms) | `screenshots/04-worktree-waiting-light.png`<br>`screenshots/05-worktree-working-diff-light.png`<br>`screenshots/14-worktree-waiting-dark.png` | `chat-ui.mp4` @ 0:38（38.608s） |  |
| C12 | PASS | `shared/chat/view-model.ts`, `shared/session/chat/ChatSessionHeader.tsx` | chat-ui-concepts.spec.ts:814 [C12] Session activity pill shows Working/Waiting/Idle and monitoring note [desktop] — passed (847ms) | `screenshots/01-worktree-done-light.png`<br>`screenshots/04-worktree-waiting-light.png`<br>`screenshots/08-worktree-background-light.png` | `chat-ui.mp4` @ 0:02（2.501s） | Activity 即时性修复：live 且无 active turn/request/task 时优先 Idle（不让陈旧 host working 覆盖），并在 turn 结束/后台任务停止时主动刷新 Session snapshot；e2e 新增 stale host working + Stop→Idle 回归，录屏 76.8–78.0s 与截图 07 显示 Stop 后立即 Idle。 |
| C13 | PASS | `shared/session/chat/transcript/rows/ChatCompactionRow.tsx`, `shared/chat/projection.ts`, `shared/chat/view-model.ts`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:849 [C13] Context compaction renders separator rows and failure notice [desktop] — passed (719ms) | `screenshots/09-worktree-compacting-light.png`<br>`screenshots/10-worktree-compacted-light.png` | `chat-ui.mp4` @ 1:48（108.438s） | 真实 compact 事件仅由 Claude adapter 产生（缺口见第 6 节）；e2e 覆盖 compacting/compacted/compact_failed 与 /compact 路径；真实录屏/截图覆盖成功 /compact，失败 warning 仅由 e2e/组件单测验证（未在真实录屏中触发 compact_failed）。 |
| C14 | PASS | `shared/session/chat/composer/ChatContextUsageRing.tsx`, `shared/session/chat/composer/ChatComposer.tsx`, `shared/chat/view-model.ts` | chat-ui-concepts.spec.ts:877 [C14] Context usage ring renders only from real used and window tokens [desktop] — passed (844ms) | `screenshots/11-codex-context-ring-light.png`<br>`screenshots/15-codex-context-ring-dark.png` | `chat-ui.mp4` @ 1:59（119.728s） | 仅 Codex adapter 提供 used + contextWindow；真实录屏/截图用真实 Codex usage 16k/200k 显示 8% ring。FinishTurn 不保留 usage_json 的持久化缺口见第 6 节。 |
| C15 | PASS | `desktop/renderer/src/BotWorkspace.tsx`, `desktop/renderer/src/bot/BotWorkerStrip.tsx`, `shared/session/chat/ChatSessionPane.tsx` | chat-ui-concepts.spec.ts:915 [C15] Bot container keeps identity, Files and workers in the container layer [desktop] — passed (1232ms) | `screenshots/12-bot-container-light.png`<br>`screenshots/13-bot-container-dark.png` | `chat-ui.mp4` @ 2:08（128.105s） | Bot 容器 header 仅 Bot 身份/Actions/Files/Worker 计数；Session 状态 pill 在共享 ChatSessionHeader；Bot 侧栏 Activity 仅 Worker。Worker 启动短暂 Starting→Working，字幕已注明。 |
| C16 | PASS | `shared/workbench/WorkspaceSurface.tsx`, `shared/session/chat/ChatSessionPane.tsx` | chat-ui-concepts.spec.ts:958 [C16] Worktree container keeps sidebar, tabs and Inspector separate from turn diff [desktop] — passed (1384ms) | `screenshots/01-worktree-done-light.png` | `chat-ui.mp4` @ 0:01（1s） |  |
| C17 | PASS | `shared/session/chat/composer/ChatComposer.tsx`, `shared/chat/store.ts`, `shared/session/chat/chat.css` | chat-ui-concepts.spec.ts:987 [C17] Composer is pure input and preserves mentions, commands and attachments [desktop] — passed (876ms) | —（见视频） | `chat-ui.mp4` @ 0:05（5.333s） | 真实录屏演示 composer 纯输入：@ 提及选择器选择 README.md、/ 斜杠命令选择器、附件按钮添加真实图片 chip 后移除；e2e 另覆盖发送/回归。 |
| C18 | PASS | `shared/session/chat/chat.css`, `desktop/renderer/e2e/visual.spec.ts-snapshots`, `desktop/renderer/e2e/wide.spec.ts-snapshots` | chat-ui-concepts.spec.ts:1010 [C18] Prototype review controls stay out of product and motion/theme baseline holds [desktop] — passed (651ms) | `screenshots/03-worktree-diff-expanded-dark.png`<br>`screenshots/13-bot-container-dark.png`<br>`screenshots/14-worktree-waiting-dark.png`<br>`screenshots/15-codex-context-ring-dark.png` | `chat-ui.mp4` @ 2:31（151.268s） | e2e 断言产品无原型顶栏/概念标注/Session 对照/场景 tabs；a11y/visual/wide/mobile 全量通过；2560 截图经 CDP emulation，录屏真实 Electron 1920×1080。 |
| I01 | PASS | `shared/session/chat/ChatDisclosure.tsx`, `shared/chat/projection.ts` | chat-ui-concepts.spec.ts:241 [C04] [I01] Completed turn folds work behind Worked for and toggles open [desktop] — passed (862ms) | —（见视频） | `chat-ui.mp4` @ 0:14（14.507s） |  |
| I02 | PASS | `shared/session/chat/transcript/rows/ChatFileRow.tsx`, `shared/chat/edit-diff.ts` | chat-ui-concepts.spec.ts:346 [C06] [I02] Active edit diff card is collapsed by default and toggles diff lines [desktop] — passed (811ms) | `screenshots/02-worktree-diff-expanded-light.png`<br>`screenshots/05-worktree-working-diff-light.png` | `chat-ui.mp4` @ 0:46（46.627s） |  |
| I03 | PASS | `shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx`, `shared/chat/view-model.ts` | chat-ui-concepts.spec.ts:381 [C07] [I03] Completed turns roll up file diffs with per-file expand and Show more [desktop] — passed (955ms) | `screenshots/02-worktree-diff-expanded-light.png` | `chat-ui.mp4` @ 0:26（26.373s） |  |
| I04 | PASS | `shared/session/chat/work/ChatSubagentGroupRow.tsx` | chat-ui-concepts.spec.ts:416 [C08] [I04] Subagent card expands inline details and keeps Open full history [desktop] — passed (743ms) | `screenshots/02-worktree-diff-expanded-light.png` | `chat-ui.mp4` @ 0:31（31.151s） |  |
| I05 | PASS | `shared/session/chat/work/ChatBackgroundTaskRow.tsx`, `shared/session/chat/work/ChatBackgroundTasksDock.tsx` | chat-ui-concepts.spec.ts:513 [I05] Stop single background task syncs transcript row and dock [desktop] — passed (735ms) | —（见视频） | `chat-ui.mp4` @ 1:42（102.236s） |  |
| I06 | PASS | `shared/session/chat/work/ChatBackgroundTasksDock.tsx` | chat-ui-concepts.spec.ts:558 [I06] Stop all background tasks clears active controls and updates summary [desktop] — passed (682ms) | —（见视频） | `chat-ui.mp4` @ 1:44（104.888s） |  |
| I07 | PASS | `shared/session/chat/dock/ChatRequestDock.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:658 [I07] Request Allow once resumes the turn and shows the receipt [desktop] — passed (602ms) | `screenshots/05-worktree-working-diff-light.png` | `chat-ui.mp4` @ 0:42（42.833s） |  |
| I08 | PASS | `shared/session/chat/dock/ChatRequestDock.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:678 [I08] Request Allow for session records the session decision and receipt [desktop] — passed (611ms) | —（见视频） | `chat-ui.mp4` @ 1:32（92.661s） |  |
| I09 | PASS | `shared/session/chat/dock/ChatRequestDock.tsx`, `shared/session/chat/dock/ChatRequestReceipt.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:697 [I09] Request Deny fails the turn and shows the denied receipt [desktop] — passed (715ms) | —（见视频） | `chat-ui.mp4` @ 1:25（85.759s） |  |
| I10 | PASS | `shared/session/chat/queue/ChatQueueCards.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:720 [I10] Queue Steer removes the item and steers the active turn [desktop] — passed (1465ms) | —（见视频） | `chat-ui.mp4` @ 1:01（61.067s） |  |
| I11 | PASS | `shared/session/chat/queue/ChatQueueCards.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:737 [I11] Queue Send now dispatches immediately at idle or paused state [desktop] — passed (733ms) | `screenshots/07-worktree-queue-paused-light.png` | `chat-ui.mp4` @ 1:17（77.529s） |  |
| I12 | PASS | `shared/session/chat/queue/ChatQueueCards.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:771 [I12] Queue Delete removes the item, updates count and hides empty queue [desktop] — passed (731ms) | —（见视频） | `chat-ui.mp4` @ 1:12（72.651s） |  |
| I13 | PASS | `shared/session/chat/composer/ChatComposer.tsx`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:795 [I13] Composer enqueues while busy and starts a new turn while idle [desktop] — passed (717ms) | `screenshots/06-worktree-queue-busy-light.png` | `chat-ui.mp4` @ 0:53（53.427s） |  |
| I14 | PASS | `desktop/renderer/src/BotWorkspace.tsx`, `shared/session/chat/ChatSessionPane.tsx`, `shared/workbench/WorkspaceSurface.tsx` | chat-ui-concepts.spec.ts:1032 [I14] Same Session concepts render in Worktree and Bot containers [desktop] — passed (1931ms) | `screenshots/12-bot-container-light.png`<br>`screenshots/13-bot-container-dark.png` | `chat-ui.mp4` @ 2:08（128.105s） |  |
| I15 | PASS | `desktop/renderer/src/BotWorkspace.tsx`, `desktop/renderer/src/bot/BotWorkerStrip.tsx`, `shared/bot/worker-status.ts` | chat-ui-concepts.spec.ts:1056 [I15] Bot Worker strip opens and stops independent Worker sessions [desktop] — passed (1717ms) | `screenshots/12-bot-container-light.png`<br>`screenshots/13-bot-container-dark.png` | `chat-ui.mp4` @ 2:12（132.97s） |  |
| I16 | PASS | `shared/chat/view-model.ts`, `shared/session/chat/ChatSessionHeader.tsx` | chat-ui-concepts.spec.ts:1103 [I16] Activity transitions Working, Waiting, Working and Idle [desktop] — passed (796ms)<br>chat-ui-concepts.spec.ts:1131 [I16] Stop makes the Activity pill Idle immediately even when the host snapshot is stale working [desktop] — passed (728ms) | `screenshots/04-worktree-waiting-light.png`<br>`screenshots/14-worktree-waiting-dark.png` | `chat-ui.mp4` @ 0:41（41.532s） | Stop 后 Activity pill 立即 Idle（deriveActivity 修复 + turn 结束快照刷新）；e2e 新增 stale host working 场景回归；录屏与 2560 截图 07 验证。 |
| I17 | PASS | `shared/session/chat/chat.css`, `desktop/renderer/e2e/wide.spec.ts` | chat-ui-concepts.spec.ts:1160 [I17] 2560x1440 and narrow layouts stay within bounds in light and dark themes [desktop] — passed (1160ms) | `screenshots/03-worktree-diff-expanded-dark.png`<br>`screenshots/13-bot-container-dark.png`<br>`screenshots/14-worktree-waiting-dark.png`<br>`screenshots/15-codex-context-ring-dark.png` | `chat-ui.mp4` @ 2:31（151.268s） | 2560×1440 通过真实 Electron + CDP Emulation.setDeviceMetricsOverride 截图 15 张（light/dark），视频为 1920×1080 满足最低规格；wide.spec 与 visual snapshots 已更新并全量通过。 |
| I18 | PASS | `shared/session/chat/transcript/rows/ChatCompactionRow.tsx`, `shared/chat/view-model.ts`, `shared/chat/store.ts` | chat-ui-concepts.spec.ts:1200 [I18] /compact enters Compacting state and finishes with a compacted row [desktop] — passed (718ms) | `screenshots/09-worktree-compacting-light.png`<br>`screenshots/10-worktree-compacted-light.png` | `chat-ui.mp4` @ 1:48（108.438s） |  |

### 5.1 视频时间戳定位说明

- `timeline.json` 保存每个 timeline mark 的 `videoSeconds` / `endVideoSeconds` / `caption`；`coverage.json` 的 `entries[].video.marks` 列出包含该 ID 的全部时间点，首个 mark 为表中主时间戳。
- 录屏末尾结束 mark 的 `ids` 为空且 caption 不含概念 ID，`coverage.mjs` 不把它作为任何 ID 的兜底证据；每个 ID 必须有 caption 文本显式包含该 ID 的 mark（并校验 caption ID 集合 == `ids`），否则记为 MISSING/FAIL。
- 字幕与视频帧可自查：例如 `ffmpeg -ss <seconds> -i verification/chat-ui/chat-ui.mp4 -frames:v 1 /tmp/frame.png`。

## 6. 明确缺口（未隐藏）

### compact-producer: Compact events only come from the Claude adapter

In the current runtime, context.compacting / context.compacted / context.compact_failed events are emitted only by the Claude adapter. Other harnesses do not emit them, so the live Compacting state and ChatCompactionRow are exercised with the real Claude CLI (/compact -> real summarization request -> real tokens). No backend changes were made (decision K).

证据：`raw/e2e-results.json (C13/I18)`, `chat-ui.mp4 (C13/I18)`, `screenshots/09-worktree-compacting-light.png`, `screenshots/10-worktree-compacted-light.png`

### context-window-producer: Context window usage is only parseable from the Codex adapter

Only the Codex usage event currently provides both used tokens and a model context window (thread/tokenUsage/updated -> usage.updated). Other harnesses (including the Claude adapter) provide no context window data; the composer ring is therefore not rendered for them and no number is hardcoded. C14 is exercised with the real Codex CLI fake app-server emitting last.totalTokens=16000 / modelContextWindow=200000 (8%).

证据：`raw/e2e-results.json (C14)`, `chat-ui.mp4 (C14)`, `screenshots/11-codex-context-ring-light.png`, `screenshots/15-codex-context-ring-dark.png`

### usage-persistence: Hostdata FinishTurn overwrites usage_json, so Codex usage is live-only

Discovered during the real Electron recording: hostdata.FinishTurn writes an empty usage value from finishChatTurn, so usage_json is not retained after the turn completes/reloads. The Context usage ring is verified live from real Codex usage in the same view (video + screenshots), but reload/history persistence of the ring is not verified. Backend was intentionally not modified (decision K).

证据：`chat-ui.mp4 (C14)`, `screenshots/11-codex-context-ring-light.png`

### video-resolution: Recording is 1920x1080; 2560x1440 evidence is screenshot-based

The environment display/Electron window is 1920x1080, so the real Electron recording (Playwright recordVideo, real mouse/keyboard) is 1920x1080 MP4 H.264, meeting the >=1920x1080 minimum. The preferred 2560x1440 size is covered by real Electron screenshots captured after CDP Emulation.setDeviceMetricsOverride({width:2560,height:1440}) with real page.screenshot and asserted PNG dimensions (15 files, light+dark).

证据：`raw/ffprobe.json`, `screenshots/manifest.json`

### group-chat: Group Chat is explicitly out of scope

Per the task, Group Chat was not changed or included in this Chat UI concept verification.

证据：`verification/chat-ui/contract.md`

### worker-lifecycle-caption: Worker strip briefly shows Starting before Working

A real dispatched worker Session launches asynchronously; the Worker strip shows Fix login (Starting -> Working). The video subtitle for C15/I15 records that transition; C15/I15 screenshots capture the Working state.

证据：`chat-ui.mp4 (C15/I15)`, `screenshots/12-bot-container-light.png`

## 7. 独立审查

- 独立只读 reviewer 首轮结论 REJECT（F1 C17 录屏字幕/演示缺失；F2 字幕与画面多段不同步；F3 Stop 后 Activity 仍 Working），实现方修复后重新生成全部证据并复审；最终 `verification/chat-ui/review.md` 结论为 **APPROVE**，C01–C18 / I01–I18 全部 PASS（36/36）。
- 首轮问题修复复核：F1 录屏真实演示 @ 提及/斜杠命令/附件 chip 且 C17 字幕显式出现；F2 73 条 caption 与画面边界对齐、caption ID 与 ids 0 处不一致；F3 `deriveActivity` 即时 Idle + snapshot 刷新，单测/e2e/截图 07/录屏均通过。
- Reviewer 残余非 FAIL 备注（已记录，不掩盖）：(1) C14 Context ring 在 1920×1080 录屏中受底部字幕带部分遮挡，但 2560×1440 截图 11/15 与 e2e/单测清晰验证；(2) 少量动作→结果 caption 切换点存在 ≤~1s 边界重叠；(3) I06 e2e 在断言 host stop-all 调用（`stoppedTaskIds === ['']`）后仍由测试 emit done 事件断言 UI 2 done（服务端真实空 taskID 停全部由 Go 测试与真实录屏 105.5–107.2s 证明）；(4) 已接受缺口（仅 Claude compact 事件、仅 Codex context window、hostdata usage_json 仅 live、视频 1920×1080 + 2560 CDP 截图）保持文档化。
- 本报告中的测试/ffprobe/时间戳均为脚本生成的原始输出；逐 ID 判定与抽帧证据见 `verification/chat-ui/review.md`。

## 8. 可提交性与环境

- `verification/chat-ui/` 未被 gitignore，可作为证据提交（`contract.md` 为 `docs/` 中被 ignore 的契约副本；原始脚本/截图/录屏/日志/覆盖率均在 `verification/chat-ui/`）。
- 未改动任何后端 Go 文件；未实现 Group Chat；未修改无关页面。
- 环境：Node v24.15.0；Electron 45.8.1；Playwright 1.66.0；Go 1.26.3；ffmpeg/ffprobe 静态 7.0.2（libx264 + libass；无 drawtext，因此使用 ASS subtitles 滤镜）；显示环境 1920×1080（2560×1440 通过 CDP emulation 采集）。
- 真实 Claude CLI 使用 Linux 二进制并在 wrapper 中清理继承的 `CLAUDE*`/`ANTHROPIC_API_KEY`、隔离 fake HOME；provider 注入到进程的临时 base URL/token 不写入证据日志；无 secrets 进入报告/截图/视频。

