# Chat UI 独立审查（reviewer，复审后最终版）

- 审查对象：worktree `/home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_fd61850e4b2c9c51e3ea8c754a610f12`
- 分支：`feature/refactor-chat-ui`；基线 `8d7d2add415dbfeadcf3ab4ef17afce68c210751`（v0.99.2）；实现为未提交工作树改动
- 复审时间：2026-12-30（首轮审查同日，结论 REJECT：F1/F2/F3；实现方修复并重新生成全部证据后复审）
- 审查方式：只读代码/测试/证据；仅修改本文件，未改产品代码、测试、脚本、原始证据、report.md、coverage.json。复审抽帧在 `/tmp/chat-ui-rereview-frames/`（准确 seek）。

## 最终结论：**APPROVE**

首轮 REJECT 的 F1、F2、F3 均已真实修复并独立复核通过：

- **F1（C17 录屏字幕/演示）— 已修复**：`raw/chat-ui.ass` 与 `timeline.json` 含 5 条显式带 `C17` 的字幕（5.333s @ 提及、8.133s 斜杠命令、10.077s 附件 chip、57.014s/59.867s 忙碌 composer 入队）；录屏真实演示 `@` 提及选择 README.md、`/` 命令选择器、附件按钮添加真实图片 chip 后移除；`encode.mjs`/`coverage.mjs` 强制 caption 文本 ID 集合与 `ids` 完全一致且不再用汇总 mark 兜底（我方独立脚本校验 73 条 caption 与 ids **0 处不一致**，36 个 ID 均有 caption mark，末条 mark `ids: []`）。
- **F2（录屏字幕/画面不同步）— 已修复**：录屏重写为 73 条动作/结果边界 mark，`encode.mjs` 用 `harness.launchStartWall` 作视频起点（`videoEpochSource` 写入 `timeline.json`），成片 **158.44s H.264 1920×1080 25fps**。先前所有长时错位点均已复核：41.5s Waiting、42.8s Allow once、44.3s Working、35.2s subagent 全历史/37.5s 返回主会话、62.0–63.2s Steer、110.5–118.5s Compacting→Compacted（分隔行停留约 3s）、124.7s Codex→127.3s 切回 Claude Chat、130–132s Bot Activity 展开、148.5s Worker Stop→150.6s 结果、152.0s Settings Dark→155.8s dark Bot。字幕与画面语义一致，仅在动作→结果 caption 切换点存在 ≤~1s 的边界重叠（见剩余风险）。
- **F3（Stop 后 Activity 仍 Working）— 已修复**：`shared/chat/view-model.ts:336-433` `deriveActivity` 现在对 live 且无 active turn/request/task 的会话直接判 Idle（host `working` 仅在 `workingMode === 'monitoring'` 或非 live 回退时采用）；`shared/chat/use-chat-controller.ts` 在 active turn 结算、active background task 归零时主动刷新 Session snapshot；新增单测 `view-model.test.ts:198` 与 e2e 回归 `chat-ui-concepts.spec.ts:1131`；`screenshots/07-worktree-queue-paused-light.png` 重拍后 header/sidebar 均为 `Idle`；视频 76.8s（点击 Stop 后）与 78.0s 显示 `Turn stopped` + `Paused after stop` + `Idle`。我重跑该 e2e 通过（33 条概念测试全通过）。

其余首轮非阻塞事项也已处理：`contract.md` 已记录已确认的 A–K 决策；`I06` e2e 改为断言 `stoppedTaskIds` 等于 `['']`；`screenshots/manifest.json` 与 `report.md` 的截图 ID 映射已修正（06→C10/I13、07→C10/I11、08→C09/C12、09→C13/I18）。没有发现新的产品 FAIL。

---

## 1. 复审重跑命令与真实结果

| 命令 | 结果 |
|---|---|
| `cd desktop/renderer && npx tsc --noEmit` | exit 0，无输出（`/tmp/rereview-tsc.txt`：`TSC_EXIT=0`） |
| `cd desktop/renderer && npx vitest run` | exit 0：`Test Files 191 passed (191)`，`Tests 1101 passed (1101)`（`/tmp/rereview-vitest.txt`） |
| `node scripts/check-ui-boundaries.mjs` | exit 0：`UI boundaries OK`（`/tmp/rereview-boundaries.txt`） |
| `cd server && go test -count=1 ./internal/session ./internal/hostdata ./internal/activity` | exit 0：`ok session 1.359s / hostdata 0.343s / activity 0.566s`（`/tmp/rereview-go.txt`） |
| `cd desktop/renderer && npx playwright test --reporter=list` | exit 0：**99 passed (2.4m)**，0 failed/flaky/skipped（`/tmp/rereview-playwright.txt`）；`chat-ui-concepts.spec.ts` **33/33 passed**（含新增 `[I16] Stop makes the Activity pill Idle immediately...`） |
| `ffprobe` `verification/chat-ui/chat-ui.mp4` | H.264，yuv420p，1920×1080，25fps，**158.44s**，7,301,908 bytes，仅视频流（`-an`，依赖烧录字幕） |
| `ffprobe` `verification/chat-ui/raw/chat-ui.webm` | VP9，1920×1080，25fps，175.4s，21,558,809 bytes |
| `file verification/chat-ui/screenshots/*.png` | 15 张全部 **2560×1440** RGBA |
| SHA-256 | `chat-ui.mp4 = bf0b8887…8516`、`raw/chat-ui.webm = 78105dab…fdc9`，与 report 一致 |
| 独立 timeline 校验 | 73 条 entry；caption 解析 ID 与 `ids` 排序比较 0 处不一致；C01–C18/I01–I18 均有 caption mark；最后一条 `ids: []` |
| 抽帧 | 111 帧（`/tmp/chat-ui-rereview-frames/f_*.png`）覆盖 0–157.5s，另含密集补帧 `d_*.png` 与 composer/ring 裁剪图 |

核对脚本产物：`raw/e2e-results.json` stats `expected=99, unexpected=0, flaky=0, skipped=0`；`coverage.json` `summary {total:36, pass:36, fail:0, missing:0}`，`validations {captionIdMismatches:[], everyIdHasCaptionMark:true, summaryMarkIgnored:true}`，由 `coverage.mjs` 从真实输出生成。

---

## 2. 首轮 FAIL 处置

| 首轮项 | 状态 | 复核证据 |
|---|---|---|
| F1 C17 无烧录 ID / 无 @ 附件演示 | **已修复** | `raw/chat-ui.ass:17-19,41-42` 含 `C17`；抽帧 `f_6.2.png`（@ 提及列表 README.md + action label）、`f_8.8.png`（`/` 命令选择器含 /review 等）、`f_11.5.png`（图片附件 chip 已添加）、`f_13.5.png`（chip 已移除）；`coverage.json` C17 `captionVerified:true`，primary 0:05（5.333s）。 |
| F2 字幕与画面不一致 | **已修复** | 见第 1 节与逐 ID 表；逐点抽帧：`f_42.0` Waiting、`f_43.8` 点击 Allow once 后 receipt/Working、`f_44.8` Working、`f_35.2` subagent 全历史、`f_37.5` 返回主会话、`f_62.0` Steer 后队列清空、`f_63.2` Steer 结果、`f_110.5`/`f_114.0` Compacting、`f_117.5`/`f_118.5` compacted 行、`f_124.7` Codex、`f_127.3` 切回 Claude Chat 无 ring、`f_131.0` Activity 打开、`f_148.5` Worker Stop 进行中、`f_150.6` Worker 已停/保留 dock、`f_152.0` Settings 点击 Dark、`f_155.8`/`f_156.2` dark Bot。无多秒陈旧/错状态字幕。 |
| F3 Stop 后 Activity 仍 Working | **已修复** | 代码 `view-model.ts:380-395`、`use-chat-controller.ts:110-138`；单测 `view-model.test.ts:198`；e2e `chat-ui-concepts.spec.ts:1131`（stale host working + Stop → Idle，重跑通过）；截图 `screenshots/07-worktree-queue-paused-light.png`（`Idle` + `Turn stopped` + `Paused after stop`）；视频 `f_76.8.png`、`f_78.0.png`。 |

---

## 3. 逐 ID 表（C01–C18 / I01–I18，复审版）

> 主时间戳取自 `coverage.json`（首个 caption 含该 ID 的 mark）；抽帧文件均在 `/tmp/chat-ui-rereview-frames/`。所有 e2e 均已在本次复审重跑通过。

| ID | 判定 | 证据（测试/代码/截图/视频抽帧） |
|---|---|---|
| C01 | PASS | 代码：`shared/chat/view-model.ts:435`、`use-chat-controller.ts:61`、`ChatSessionPane.tsx:49`；`WorkspaceSurface.tsx:311` 与 `BotWorkspace.tsx:577` 均只渲染 `ChatSessionPane`。测试：`view-model.test.ts:329`；e2e `:164 [C01]`。截图：01、12。视频 1.0s（`f_1.5.png`）与 128.1s（`f_129.0.png`/`f_129.8.png`）。 |
| C02 | PASS | 代码：`ChatSessionHeader.tsx:28`；view-model 无 workers/bot/worktree（`view-model.test.ts:368-373`）。测试：e2e `:201 [C02]`、`:915 [C15]`。截图：01、12、13。视频 1.0s（`f_1.5.png`）、128.1s（`f_129.0.png`）。 |
| C03 | PASS | 代码：`view-model.ts:109/117`、`ChatTurnStatusRow.tsx:6`、`ChatLiveLine.tsx`、`projection.ts:619-650`、composer `stops={false}`。测试：e2e `:217 [C03]`（发送→Working/elapsed/唯一 Stop→点击 Stop→cancelled）。截图：05、06。视频 44.3–45.5s（`f_44.8.png`）、52.5s（`f_52.0.png` Idle）、55.5s/56.5s（`f_55.5.png`/`f_56.5.png`）、76.8s Stop（`f_76.8.png`）。 |
| C04 | PASS | 代码：`projection.ts:880-898` turn-fold；`ChatTurnFoldRow`/`ChatDisclosure.tsx`。测试：e2e `:241 [C04][I01]`。截图：01。视频 14.5s 折叠（`f_14.9.png`）、16.1s 展开（`f_16.8.png`）。 |
| C05 | PASS | 代码：`projection.ts` 按 ordinal 产 reasoning/tools/message；`ChatRowView.tsx`。测试：e2e `:282 [C05]`。视频 17.3–22.0s（`f_18.5.png` reasoning 展开、`f_20.0.png` 推理/Read 输出/最终回答）。 |
| C06 | PASS | 代码：`ChatFileRow.tsx:9-45` 默认折叠 + chevron；`ChatDisclosure.tsx:76-81`。测试：e2e `:346 [C06][I02]`；`ChatSessionPane.test.tsx:2419`。截图：05、02、03。视频 45.5s 折叠（`f_45.8.png`）、46.6–50.3s 展开/再收起（`f_47.0.png`、`f_48.0.png`、`f_49.5.png`）。 |
| C07 | PASS | 代码：`projection.ts:475/864` rollup；`ChatTurnDiffRow.tsx:57`（N files +X−Y、独立展开、Show more）。测试：e2e `:381 [C07][I03]`；`ChatSessionPane.test.tsx:2374`。截图：02、03。视频 25.0s rollup（`f_25.5.png` 6 files +7 −1）、26.4s 展开首文件（`f_27.0.png`/`f_28.0.png`）、28.7s Show 1 more（`f_30.5.png` 6 文件+Show less）。 |
| C08 | PASS | 代码：`ChatSubagentGroupRow.tsx:35-110` inline disclosure + `.chat-subagent-open`；`projection.ts`。测试：e2e `:416 [C08][I04]`；`ChatSessionPane.test.tsx:2293`。截图：02。视频 31.2s 展开（`f_32.8.png`）、33.4s inline 完成/Open（`f_33.8.png`）、34.8s 全历史视图（`f_35.2.png`）、36.2s 返回主会话（`f_37.5.png`）。 |
| C09 | PASS | 代码：`ChatBackgroundTaskRow.tsx:57`、`ChatBackgroundTasksDock.tsx:135-185`、`view-model.ts:234 selectCurrentTaskRun`。测试：e2e `:463 [C09]`；`view-model.test.ts:261-325`；`ChatSessionPane.test.tsx:1495`。截图：08。视频 95.7–99.9s（`f_99.2.png` 两行 + dock 2 running + monitoring note，`f_100.8.png` 展开 dock）、107.2s 2 done（`f_107.2.png`）。 |
| C10 | PASS | 代码：`ChatQueueCards.tsx:62-121`、`view-model.ts:489-496`、`store.ts:565`。测试：e2e `:604 [C10]`、`:720 [I10]`、`:737 [I11]`、`:771 [I12]`；`ChatSessionPane.test.tsx:2269`。截图：06、07。视频 57–61s（`f_57.8.png`、`f_59.2.png`、`f_60.5.png` busy Queue 1）、72.7–76.2s（`f_73.0.png` 计数 2、`f_74.5.png` 删除后计数 1）、77.5s paused（`f_78.0.png`）、82s 清空（`f_81.5.png`）。 |
| C11 | PASS | 代码：`ChatRequestDock.tsx`、`ChatRequestReceipt.tsx:33`、`projection.ts:404/582`、`store.ts:611-646,861`。测试：e2e `:629 [C11]`、`:658/678/697`；`store.test.ts:134-160`。截图：04、05、14。视频 41.5–45.5s（`f_42.0.png` Waiting 请求卡、`f_43.8.png` Allow once receipt、`f_44.8.png` Working+receipt 保留）、84.6–94s（`f_85.3.png` 第二请求、`f_86.3.png` Deny receipt、`f_90.8.png` 第三请求、`f_93.2.png` Allow for session、`f_94.6.png` receipt）。 |
| C12 | PASS | 代码：`view-model.ts:336-433`（修复后即时 Idle）、`ChatSessionHeader.tsx:4-50`；Bot sidebar Activity 仍 Worker-only。测试：`view-model.test.ts:84-212`（含 `:198` stale working 回归）；e2e `:814 [C12]`、`:915 [C15]`。截图：01、04、08、14（07 已修正为 Idle）。视频 2.5s Idle、42.0s Waiting、78.0s Stop 后立即 Idle、99.2s Working + `2 background tasks monitoring`、107.2s Idle + `2 background tasks finished`（`f_78.0.png`、`f_99.2.png`、`f_107.2.png`）。 |
| C13 | PASS | 代码：`store.ts:287-297`；`projection.ts:226/766-779`；`ChatCompactionRow.tsx:4`。测试：e2e `:849 [C13]`（manual/auto/failure）；`:1200 [I18]`；`projection.test.ts:812-880`；`ChatSessionPane.test.tsx:884`。截图：09、10。视频 108.4s `/compact`、111.2–116.7s Compacting（`f_110.5.png`、`f_114.0.png`）、116.7–119.7s compacted 行（`f_117.5.png`、`f_118.5.png` 真实 `Context compacted · 1.3k → 3k tokens`）。缺口：compact 事件仅 Claude adapter 产生（已记录，真实 /compact 验证）。 |
| C14 | PASS | 代码：`view-model.ts:197 contextUsageFromTurns`（真实 used+window，缺一即 null）；`ChatContextUsageRing.tsx:5-45`；产品无硬编码数字。测试：`view-model.test.ts:214-258`；e2e `:877 [C14]`（有 ring 8.0% + 无 window 不渲染）。截图：11、15（重新生成，均清晰显示 8% ring，light/dark）。视频 119.7–124.1s Codex 会话（`f_124.7.png` 回复 “Context window usage is 8% (16k / 200k tokens).”）、125.5–128.1s 切回 Claude Chat（`f_127.3.png` 无 ring 场景）。缺口：仅 Codex 提供 context window；FinishTurn 覆盖 usage_json 仅 live 显示（已记录，未声称 reload 持久化）。 |
| C15 | PASS | 代码：`BotWorkspace.tsx:577-613` 容器 header + `containerDock`（Worker strip/Request stack）；右栏 Activity Worker-only（`:634-665`）。测试：e2e `:915 [C15]`、`:1056 [I15]`；`bot.spec.ts` 全套通过。截图：12、13。视频 128.1s Bot 容器+Session header（`f_129.0.png`）、130.5s Activity 展开（`f_131.0.png`）、136.6s Worker strip Starting（`f_137.5.png`）、150.6s 停 Worker 后 Bot dock `1 done` 保留（`f_150.6.png`）、155.8s dark（`f_155.8.png`）。 |
| C16 | PASS | 代码：`WorkspaceSurface.tsx` 容器层未变；Inspector/RightSidebar 不在 view-model。测试：e2e `:958 [C16]`（Inspector 3 tabs、turn diff 仅在 chat pane）。截图：01、02。视频 1.0s（`f_1.5.png` 左树/Worktree Tab/Inspector/共享 header）、45.8s（`f_45.8.png` Inspector Changes 与 transcript diff 分离）。 |
| C17 | PASS | 代码：`ChatComposer.tsx:240 stops={false}`、Escape 停止保留（`useSessionChatComposer.ts:296,487-492`）、send 走 host queue-if-active（`:271-286`）、附件/@/斜杠/权限保留。测试：e2e `:987 [C17]`（@ README、/review 命令、file input、发送）；chat/mobile 附件测试通过。视频 5.3s（`f_6.2.png` @ 提及选择）、8.1s（`f_8.8.png` 斜杠命令选择器）、10.1s（`f_11.5.png` 附件 chip 添加、`f_13.5.png` 移除）、57.0s（`f_57.8.png` 忙碌输入发送）、59.9s（`f_60.5.png` Queue 1）。 |
| C18 | PASS | 代码：产品无原型评审控件（grep 无 `概念标注/Session 对照/data-concept-annotation/proto-bar/Prototype`）；2K 断点 `chat.css:1850-1872`；motion/dark 基线。测试：e2e `:1010 [C18]`；visual/wide/a11y/mobile 全通过。截图：03、13、14、15。视频 151.3s 真实 Settings（`f_152.0.png` 点击 Dark action label、`f_153.5.png` dark Settings）、155.3s dark Bot（`f_155.8.png`/`f_156.2.png`）、全片无原型控件。 |
| I01 | PASS | 同 C04。e2e `:241` 点击展开/收起断言 aria/chevron/内容；视频 `f_14.9.png`（折叠→点击）→`f_16.8.png`（已展开 `Used 1 tool · 1 thought`）。 |
| I02 | PASS | 同 C06。e2e `:346`；视频 `f_45.8.png`（折叠）→`f_47.0.png`（点击）→`f_48.0.png`（绿/红 diff 行）→`f_49.5.png`（再次点击收起）。 |
| I03 | PASS | 同 C07。e2e `:381` 只展开首文件、第二文件仍折叠、Show more；视频 `f_27.0.png`/`f_28.0.png` 仅首文件展开、`f_30.5.png` 6 文件 Show less。 |
| I04 | PASS | 同 C08。e2e `:416`；视频 `f_32.8.png` inline Prompt/Last/Operation 展开、`f_35.2.png` Open 全历史、`f_37.5.png` 返回。 |
| I05 | PASS | 代码：`ChatBackgroundTaskRow.tsx:57-67`。测试：e2e `:513 [I05]`；`ChatSessionPane.test.tsx:2330`。视频 102.2s 点击单任务 Stop（`f_100.8.png` 两任务 Working）→`f_104.2.png` Watch dev server Stopped 无 Stop + Watch release build Working + dock `1 running · 1 done`。 |
| I06 | PASS | 代码：`ChatBackgroundTasksDock.tsx:171`→`use-chat-task-stop.ts:77-95`→server `chat_runtime.go:1152` 空 taskID 停全部。测试：e2e `:558 [I06]` 现断言 `stoppedTaskIds` 等于 `['']`，随后 emit done 断言 `2 done`/Stop all 消失（重跑通过）。视频 `f_105.5.png` Stop all 后两任务 Stopped + dock 2 done，`f_107.2.png` Idle + Stop all 隐藏 + 2 background tasks finished。 |
| I07 | PASS | 代码：`ChatRequestDock`/`ChatRequestReceipt` + `store.ts:611`。测试：e2e `:658 [I07]`。视频 `f_42.0.png` 请求卡 →`f_43.8.png` 点击 Allow once 后 receipt `Allowed once — you` + Working →`f_44.8.png` Working 4s + receipt 保留。 |
| I08 | PASS | 测试：e2e `:678 [I08]`。视频 `f_90.8.png` 第三请求卡 →`f_93.2.png` 点击 Allow for session 后 Working + receipt `Allowed for this session — you` →`f_94.6.png` Idle + `Command allowed for this session.`（真实 host 创建 session-marker.txt）。 |
| I09 | PASS | 测试：e2e `:697 [I09]`。视频 `f_85.3.png` 第二请求 Waiting →`f_86.3.png` Deny 后红色 receipt `Denied — the turn will stop with a receipt` + Working →`f_87.8.png` 真实语义 turn 正常结束 `I did not run the denied command.`，receipt 保留。 |
| I10 | PASS | 测试：e2e `:720 [I10]`。视频 `f_60.5.png` Queue 1 →`f_62.0.png` 点击 Steer 后队列消失 + `Steered` →`f_63.2.png` 结果 `Steered follow-up applied while the turn kept running.` 与 Idle。 |
| I11 | PASS | 测试：e2e `:737 [I11]`。视频 `f_78.0.png` paused queue（Steer 隐藏、Send now 可用、Idle）→`f_79.6.png` Send now 点击后新 Turn `Send after stop` Working + Queue 消失 →`f_81.5.png` 完成 `Sent the queued message immediately.` + 队列隐藏。 |
| I12 | PASS | 测试：e2e `:771 [I12]`。视频 `f_73.0.png` 队列计数 2 + 点击第一条 Delete →`f_74.5.png` 计数 1 仅剩第二条 →`f_76.8.png` 停止当前 Turn；`f_78.0.png` Stop 生效 paused queue 保留。 |
| I13 | PASS | 测试：e2e `:795 [I13]`。视频 `f_55.5.png` 空闲发送创建新 Turn Working（`Long task for live status`）、`f_57.8.png` 忙碌输入→`f_59.2.png` Queue 1、`f_79.6.png` paused Send now 新 Turn。 |
| I14 | PASS | 测试：e2e `:1032 [I14]`。截图 01 vs 12/13；视频 `f_1.5.png`（Worktree 共享 pane）与 `f_129.0.png`（Bot 共享 pane + 容器 header/Worker 计数），shell 一致、容器 chrome 分开。 |
| I15 | PASS | 测试：e2e `:1056 [I15]`（hover Stop 独立 Worker、无 task dock、Open 独立 Session tab）。视频 `f_137.5.png` Worker strip Starting + Activity 1 active、`f_142.0.png` 点击 Open、`f_143.8.png` 打开独立 `Fix login` Worktree Tab/Session、`f_148.5.png` 返回 Bot 点击 Worker Stop（`Stopping...`）、`f_150.6.png` Worker 移出 strip + 树 Stopped + Bot 自身 dock `1 done` 保留。 |
| I16 | PASS | 测试：e2e `:1103 [I16]`（Working→Waiting→Working→Idle）与 `:1131 [I16]`（stale host working + Stop → Idle 立即），均重跑通过；`view-model.test.ts:198`。截图：04、14（07 修复为 Idle）。视频 `f_42.0.png` Waiting、`f_44.8.png` Working、`f_78.0.png` Stop 后 Idle、`f_107.2.png` 后台任务结束 Idle。 |
| I17 | PASS | 测试：e2e `:1160 [I17]`（2560 无溢出、1120 列、dark、390×844 窄屏）；`wide.spec.ts` 2 条、`visual.spec.ts` 2 条通过。截图 15 张实测 2560×1440（CDP emulation on real Electron，已按任务接受）。视频 `f_152.0.png`/`f_153.5.png` Settings Dark、`f_155.8.png` dark Bot。 |
| I18 | PASS | 测试：e2e `:1200 [I18]` 与 `:849 [C13]`。视频 `f_110.5.png`/`f_114.0.png` 真实 Claude CLI `Compacting…` + Stop、`f_117.5.png`/`f_118.5.png` 居中 `Context compacted · 1.3k → 3k tokens`（结果停留约 3s）。失败 warning 分支仅 e2e/组件单测覆盖（report 已注明）。 |

---

## 4. 剩余风险 / 小瑕疵（不构成 FAIL）

1. **C14 ring 在录屏帧中被字幕带遮挡**：1920×1080 录制中 ASS 字幕带（marginV 42）覆盖 composer 底部工具栏，`f_124.7.png`（Codex 有 ring）与 `f_127.3.png`（Claude 无 ring）里 ring 本身被字幕黑底遮住；字幕叙述与帧内 transcript 文本（“Context window usage is 8% (16k / 200k tokens).”）一致，且 **2560 截图 11/15 清晰显示 8% ring**、e2e/单测覆盖有/无 ring 两种状态。C14 证据成立；若后续重录可把字幕上移或缩短换行以避免遮住工具栏。
2. **caption 边界仍有 ≤~1s 重叠**：结果为「动作 caption 描述动作+结果」设计，故多数边界匹配；个别结果状态早于结果 caption 约 0.7–1.2s（如 `f_116.0.png` 已出现 compacted 行而 Compacting caption 到 116.7s 才切；`f_41.0.png` 请求卡早于 41.5s Waiting caption；`f_59.2.png` Queue 早于 59.9s 结果 caption）。无多秒陈旧/错状态字幕，不影响语义与证据有效性。
3. **`report.md` §5.1 残留旧说明**：“末尾汇总 mark 覆盖全 ID，不计为主要定位”与现有实现（末条 mark `ids: []`、coverage 忽略 summary）不符，属文档小瑕疵，建议下次生成时清理。
4. **I06 e2e 仍由测试手工 emit 两个 done 事件**：已强化为断言 stop-all 请求 `['']`（服务端语义空 taskID 停全部），真实视频验证 2 done；更严格的做法可让 fixture server 在收到空 taskID 时自行发两任务 done。
5. **既有设计取舍**（与已确认决策一致，非本轮回归）：Bot Workspace header 不再显示 Bot 状态 Badge（`bot.spec.ts:403` 已同步，Bot 状态在 Workbench 侧栏 Bot 行/avatar/Activity 计数）；`resumeWaitingTurn` 在 deny 时短暂乐观置 streaming 后由 host 事件纠正；录屏 prompt 含 `[[scenario:...]]` 夹具 marker；MP4 无音轨（仅烧录字幕）。
6. **已接受缺口**（report §6 / coverage gaps）：compact 仅 Claude adapter 产生（e2e 覆盖 compact_failed，真实录屏覆盖 /compact 成功）；context window 仅 Codex usage 可解析；FinishTurn 覆盖 usage_json 使 ring 仅 live 显示（未声称 reload 持久化）；1920×1080 视频 + 2560×1440 CDP 截图；Group Chat 不在范围；Worker Starting→Working 短暂过渡（`f_137.5.png` 记录）。

---

## 5. 复审检查过的证据

- **代码/脚本**：`shared/chat/view-model.ts`（`deriveActivity` 修复）、`shared/chat/use-chat-controller.ts`（snapshot 刷新）、`view-model.test.ts:198`、`chat-ui-concepts.spec.ts:1131/1160/1200` + I06 断言、`record.mjs`、`encode.mjs`、`coverage.mjs`、`harness.mjs`（launchStartWall）、`contract.md`（A–K 确认记录）、`report.md`、`coverage.json`、`timeline.json`、`raw/chat-ui.ass`、`screenshots/manifest.json`。
- **截图（2560×1440）**：`01`–`15` 全部尺寸实测（`file`）；复审实际 Read `07`（Idle + paused queue——F3 证据）、`10`（compacted 行）、`11`/`15`（Codex 8% ring light/dark）、`12`（Bot 容器 + Worker strip + Activity）；其余文件已核对 manifest 修正后的 ID 列表，且为首轮同脚本产物结构（仅 07/10/12 等受修复影响的状态已重生成）。
- **视频**：`chat-ui.mp4`（158.44s，ffprobe + 111 帧覆盖 0–157.5s，实际 Read 约 60 帧，含 `f_6.2/8.8/11.5/13.5`（C17）、`f_14.9/16.8/18.5/20.0`（fold/work）、`f_25.5/27.0/28.0/30.5`（rollup/Show more）、`f_32.8/33.8/35.2/37.5`（subagent）、`f_41.0/42.0/43.8/44.8/45.8/47.0/48.0/49.5/52.0`（Waiting/Allow/diff/Idle）、`f_55.5/56.5/57.8/59.2/60.5/62.0/63.2`（入队/Steer）、`f_73.0/74.5/76.8/78.0/79.6/81.5`（Delete/Stop→Idle/Send now）、`f_85.3/86.3/87.8/90.8/93.2/94.6`（Deny/Allow for session）、`f_99.2/100.8/104.2/105.5/107.2`（background/Stop all）、`f_110.5/114.0/116.0/117.5/118.5`（compact）、`f_124.7/127.3`（Codex ring→Claude no ring）、`f_129.0/129.8/130.2/131.0/133.8/135.0/137.5/142.0/143.8/148.5/150.6`（Bot/Worker）、`f_152.0/153.5/155.8/156.2`（Settings Dark/dark Bot）`）。确认真实 Electron 应用（iCode Workbench、真实 Settings/Providers、真实 git Changes/untracked、真实 Claude CLI/Codex 协议对端、真实 icodectl Worker），鼠标/click action label 可见，中文烧录字幕清晰，无原型评审控件。
- **原始日志/产物**：`raw/ffprobe.json`、`raw/e2e-results.json`、`raw/test-unit.txt`、`raw/test-go.txt`、`raw/test-boundaries.txt`、`raw/chat-ui.ass`、`raw/timeline.json`、`timeline.json`、`coverage.json`、`report.md`、`screenshots/manifest.json`；SHA-256 与 report 一致。

## 6. 复审结论

F1/F2/F3 及首轮全部非阻塞项均已实质修复并通过独立重跑、代码核对、截图与录屏抽帧复核；36 个 ID 全部 PASS，无未接受缺口，无新增 FAIL。**最终结论：APPROVE。**
