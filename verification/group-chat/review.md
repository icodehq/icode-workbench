# Group Chat 独立验收审查报告（复审 #3 · 最终）

- 审查角色：独立只读 reviewer（未修改任何业务代码、测试、脚本或既有证据；仅更新本文件）
- 工作区：`/home/olive/.icode/worktrees/f0914a6e1c8e/repo_af0d7e50-a9a3-4761-9a56-d66d11377ee5/wt_2de699bef2b1d7d357ca39bdbca03bed`
- 分支 / 基线：`feature/refactor-group-chat` @ `9d2012caba5f5daeb614d518ab1f5876b250aeba` + 当前 dirty worktree（实现未提交）
- 设计事实来源：`prototypes/group-chat.html`、`prototypes/group-chat-concepts.md`、`prototypes/group-chat-acceptance-matrix.md`、原型截图
- 权威确认决策：`contract.md` §7/§11（用户 C1–C13 确认原文要点）；`report.md` §6/§6.1/§6.2/§7；`coverage.json#decisions / #retainedMappings / #gaps`
- 审查日期：2026-12-30（第 3 轮：F5/F6/F7 修复后最终复审）

## 结论：APPROVE

C01–C22、I01–I22 全部 **PASS**；用户权威决策（C1–C13，尤其 C4 直接 host 应答 + dock receipt 不生成 owner post、C11 后置清单、C2 Group 级队列、C9 真实 compact/usage、C13 共享契约 additive）已写入 contract/report/coverage 并按此判定；上一轮 F5/F6/F7 全部修复并经独立抽帧/截图复核；红线项全部未命中。

### 本轮修复复核（F5 / F6 / F7）

1. **F5（I09/I10 receipt 遮挡 + 截图缺失）— 已修复**
   - `encode.mjs` 改为在 1920×1080 应用画面下方 `pad=1920:1140:0:0:black` 增加 60px 独立字幕栏（ASS `PlayResY=1140`、`MarginV=18`）；成片 H.264 yuv420p **1920×1140**（1080p 应用内容 + 60px 字幕栏），169.92s；字幕不再覆盖 composer、审批 receipt、queue dock、context ring。
   - 抽帧验证：**78.5s** 可见 `Forge approval · Allow once` 与 `Patch approval · touch denied-marker.txt · Deny` 两行 receipt + Patch `I did not run the denied command.` + caption I10；**83.0s** 可见三行 receipt（Allow once / Deny / Allow for session）+ Forge `Command allowed for this session.` + caption I09；字幕仅在底部独立栏。
   - 新增 2560×1440 截图 **18-group-approval-deny-light.png**（C12/I10）与 **19-group-approval-session-light.png**（C12/I09），实看内容正确；07 的 manifest ids 改为仅 C12/I08；共 19 张，manifest/coverage 映射：I09→19、I10→18、C12→06/07/18/19。
2. **F6（worker prompt scenario 标记）— 已修复**
   - `fake-provider.mjs:609` 改为自然语言 `--prompt "Fix the login redirect"`，并新增 `[/fix the login/i, 'worker-slow']` 规则；文件头注释已更新。
   - 抽帧 **143.5s** 独立 `Fix login` Worktree Session prompt 显示 `Fix the login redirect`，无 `[[scenario:…]]`；`raw/group-chat.ass`、timeline、19 张截图与全部抽帧均无 scenario 标记（ASS grep 0 命中）。
3. **F7（caption 重叠）— 已修复**
   - `record.mjs` 增加前置过渡 caption：`切换到 Files 面板。`（4.58–5.52s，随后 C17 5.52s 起）——抽帧 5.4s 显示 Files 面板 + 过渡 caption、5.7s 显示 C17 + Files 面板，无错位；quote 前把 `选中 assistant 文本，点击 Add to chat…` 前移到拖动前（121.80–126.50s），抽帧 121.6s 显示 `@Scout` + `Sends to Scout` + `Codex · Full access` + **8% ring**，127.2s 显示 `@Nova` + `> quote` + `Sends to Nova` + C21/I14 caption；waitUntil 轮询 80ms。

---

## 1. 独立核验与测试结果

### 1.1 代码/证据状态确认

- 产品/测试代码自第 2 轮独立重跑（11:19–11:25）后**未再修改**：renderer dist 仍为 11:08:48 构建（`index-CJjwkV6.js`）；最新产品源文件 11:08:18（`group-composer-room.test.tsx`）/ 11:08:14（`useRoomComposer.ts`）；Go 源码最新 10:20；本轮仅修改 `verification/group-chat/` 下的 `encode.mjs` / `record.mjs` / `fake-provider.mjs` / `screenshots.mjs` / `coverage.mjs` / `report.mjs` 并重新生成录屏/截图/覆盖证据（11:26–11:37）。
- 因此第 2 轮独立重跑结果对当前产品代码仍然有效：Go `go test ./... -count=1` exit 0；`tsc --noEmit` 0；Vitest 196 files / 1183 tests 全过；UI boundaries OK；Playwright（8893/4175）**107 passed（3.3m）**（含 group-chat-concepts 8 条与 chat/bot/chat-ui-concepts/group/visual/wide/mobile 等）。

### 1.2 本轮证据核验（新成片/截图/覆盖）

| 检查 | 结果 |
|---|---|
| `ffprobe group-chat.mp4` | H.264 / yuv420p / **1920×1140** / 25fps / **169.92s** / 8,990,726 bytes / 4248 frames；SHA-256 `1df06a216b6c07ec6ea88a360f95b82945ccc2ee44d7cf4497fb3966d923e326`（与 report 一致） |
| `ffprobe raw/group-chat.webm` | VP9 / 1920×1080 / 25fps / 191.72s；SHA-256 `b288eb5a1a0fa17828038c3532406babe7c0aba2c87329fae918c2c8cdf95d7f`（与 report 一致） |
| timeline | 51 条（含 5 条无 ID 过渡 caption），`trimStart=21.786`；caption IDs 与 ids 严格一致；quote caption 与 receipt 相关 caption 时点符合画面 |
| `coverage.json` | 44/44 PASS；`validations`: `captionIdMismatches=[]`、`everyIdHasCaptionMark=true`、`everyIdHasTest=true`、`everyIdHasScreenshotOrVideo=true`；`decisions` 8 项、`retainedMappings` 5 项、`gaps` 13 项（C11 4 项带 `confirmedBy: user C11`）；所有 test 引用命中 `raw/e2e-results.json`（107 expected / 0 unexpected / 0 flaky） |
| 截图 | 19 张 PNG 逐张读 IHDR：全部 2560×1440；manifest（19 条）含 16/17 composer context ring light/dark、18 Deny receipt、19 Allow-for-session receipt；07 仅 C12/I08 |
| `raw/group-chat.ass` | 无 `[[scenario` 标记；caption 样式 `PlayResY=1140, MarginV=18` |
| report.md | 已更新为 1920×1140 / 169.92s / 19 张截图 / SHA-256 / 18-19 清单 / `video-resolution` gap 描述 |

---

## 2. 抽帧核验记录（新成片 `group-chat.mp4`，172→169.92s 时间线）

命令：`ffmpeg -ss <t> -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_<t>.jpg`

| 时间 | 实见内容 | 判定 |
|---|---|---|
| 4.2s / 4.9s | 4.2s：Members 面板 4 bots + seat 行 + caption C04/I18（cursor 点击 Files）；4.9s：Files 面板 + 过渡 caption `切换到 Files 面板。` | C04/I18 与过渡对齐 |
| 5.4s / 5.7s | 5.4s：Files 面板已显示 + 过渡 caption `切换到 Files 面板。`；5.7s：C17/I18 caption + Files 面板 | F7 对齐（无 ID/caption 错位） |
| 22.0s / 22.6s / 22.9s | inline subagent 行 + 展开 Prompt/Last/Open（C16/I04）；23.1s 起切换为完整子历史视图（`AUDIT_SUBAGENT: Inspect…` → `AUDIT_SUBAGENT checked README and the dock order.`，ChatSubagentView + Main agent 状态条） | C16/I04 一致（完整视图略早于 I04 caption 1.1s，见 §4 非阻断项） |
| 23.5s | 子代理完整历史：`AUDIT_SUBAGENT checked README and the dock order.` + 底部状态条 `Audit dock order General purpose Completed 1s · 1.3k tokens` | F3 文本修复保持 |
| 50.0s / 56.0s | 50.0s：`/compact` chip + Turn 状态行 **`Compacting… 1s`**（真实 `context.compacting` 实时态）；56.0s：`Context compacted · 1.3k → 3k tokens`（真实 Claude CLI）；自然语言 owner post | C15/I21 一致 |
| 78.5s | 两行 receipt（`Forge approval · Allow once`、`Patch approval · Deny`）+ Patch `I did not run the denied command.` + Forge `Ran the approved command once.`；caption I10；字幕在底部独立栏 | **F5 修复（I10）** |
| 83.0s | 三行 receipt（Allow once / Deny / `Forge approval · Allow for session`）+ Forge `Command allowed for this session.`；caption I09 | **F5 修复（I09）** |
| 121.6s | `@Scout`；底栏 `Sends to Scout` / `Codex · Full access` / **8% ring** 完整可见 | F2 保持 |
| 126.0s / 127.2s | 126.0s 过渡 caption + composer 已含 `@Nova` + quote（约 0.5s 重叠）；127.2s C21/I14 caption + `@Nova` + `> I updated the session surface and verified the` + `Sends to Nova` | F4/F7 一致 |
| 129.0s | 过渡 caption `打开 Replies 默认回复者选择器。` + 菜单打开（All bots / Only when mentioned / Forge / Scout / Patch / Nova） | C10/I14 一致 |
| 143.5s | 独立 `Fix login` Worktree Session：prompt `Fix the login redirect`（无 scenario 标记）；Changes/Files/History + 自身 transcript；caption I19 | **F6 修复**（worker 回复为 `Scenario complete.` 见 §4 非阻断项） |
| 142.5s / 146.5–150.6s | 142.5s Group 内 worker strip `Fix login … Open Stop`；146.5s 返回后 strip 出现 `Stop` → 点击后 `Stopping…`（147.5/148.5s）→ 149.8/150.6s 仅 `Open`；seat background task 历史仍在 | I19 Open/Stop 一致 |
| 155.7s | Forge Turn `Member removed` / `Frozen snapshot` / `Worked for 9s` / `Ran the approved command once.` / `Member removed`；Members 3 bots；toast `Removed Forge from Release room` | **F3 Frozen 入镜** |
| 158.0s | Manage members 对话框 3 picked + 过渡 caption `在 Manage members 中重新勾选 Forge 并应用。` | 一致 |
| 166.0s | Forge 重新加入：Members 4 bots，新 seat `ses_d0a12b46…` ≠ 旧 seat；旧 Turn 仍 Frozen；caption C04 | C04 一致 |
| 168.0s | Items 最终聚合 + C18/I18/C20/C22 收尾 caption；底部字幕栏不遮挡 composer | 一致 |

**2560 截图实看**：01/02/06/08/12/13/14/15/16/17（第 1–3 轮累计抽看）与新增 18/19 全部内容正确、无 scenario 标记；18 显示 `Allow once` + `Deny` 两行 receipt 与 Patch 回复；19 显示三行 receipt 与 Forge 回复；16/17 显示 `@Scout`、`Sends to Scout`、`Codex · Full access`、8% ring（light/dark）。全部 19 张尺寸 2560×1440。

---

## 3. 逐 ID 验收表（最终 · 全部 PASS）

> 视频时间戳为成片 `group-chat.mp4`（169.92s，新时间线）；`group-chat-concepts` 指 `desktop/renderer/e2e/group-chat-concepts.spec.ts`。

### 3.1 概念覆盖 C01–C22

| ID | 状态 | 证据 |
|---|---|---|
| C01 | PASS | 共享 `useChatController`（`GroupSeatRegistry.tsx:70`）+ `projectChatTurn`（`shared/chat/projection.ts:545`）+ `ChatRowView`（`BotGroupTranscript.tsx:489`）；e2e `[C01][C06][C08][C17][I01][I03]`；视频 0:07；截图 01/02；重跑 107 全过（Worktree/Bot 不回归）。 |
| C02 | PASS | 单 `.group-transcript`；无 Room/Thread/per-thread seat/Chats 菜单；e2e `[C02][C03][C04]...`；视频 0:01；截图 01。 |
| C03 | PASS | schema v12 revision/stopped/replyMode/workspace；header 头像簇/Replies/派生状态 pill+note/Items·Members·Files/菜单（`BotGroupWorkspace.tsx:967+`）；Go `TestGroupRevisionBumpsAndRejectsStalePatch`；视频 0:01/1:09/1:48（Working/Waiting/Stopped/Idle）；截图 01/06。 |
| C04 | PASS | 唯一 Seat 生命周期（`bot_group_service.go:262-286,1459+`；`host/group_handlers.go:112-118`；`bot/group.go`）；Go `TestGroupTurnBindsSeatSessionAndFreezesJournal`、`TestGroupMemberSeatKeepHistoryAndReAdd`；e2e 移除→Frozen→重进新 seat；视频 0:04/2:35/2:46；截图 04/14/15；抽帧 155.7s/166.0s（新 seat `ses_d0a12b46…` ≠ 旧 seat）。 |
| C05 | PASS | Post/root、稳定排序、乐观 post pending/retry/discard、unasked/empty；e2e `[C05][I20]`、`[C02]...`；现有 `group.spec.ts` 图片/未叫醒；视频 0:17（subagent 发送）；抽帧 22.0s。 |
| C06 | PASS | `session_id`+`host_turn_id` 绑定、snapshot `operationId/frozen`、frozen journal 回退、identity 快照（`bot_group_service.go:612+,746-762`；`bot_group_turns.go:754+`；`bot_group_frozen.go`）；Go `TestGroupTurnBindsSeatSessionAndFreezesJournal`；e2e reload；截图 02/03/14/15；视频 2:35 **155.7s 抽帧 Frozen snapshot / Member removed 清晰**。 |
| C07 | PASS | 状态机与 duration/Stop/member removed（`group-view-model.ts:276-336`）；e2e `[C07][C11][C13]...`；视频 0:37/1:24/1:44（Working/Stopped/Paused/Worked for）；抽帧 106.5s；截图 06/10/14。Compacting 实时态见 C15/I21 50.0s 抽帧（`Compacting… 1s`）。 |
| C08 | PASS | 共享 fold/reasoning/tool/edit diff/rollup/subagent/background/compact/reply；e2e `[C01]...`、`[C14]...`；视频 0:07/0:26/0:37/0:47；截图 02/03；抽帧 13.2s/15.5s/33.5s/56.0s。 |
| C09 | PASS | durable `handed_off_json`、active/cutoff/limit 防重复唤醒、prompt 含 handoff 与 room context；Go `TestGroupHandoffDedupAndStopCutoff`、`TestGroupHandoffDoesNotWakeActiveTargetOrReserveTwice`；e2e `[C02]...`；视频 0:57–1:09；抽帧 67.0s。 |
| C10 | PASS | 24k quoted room context（Go `TestGroupRoomContextIsBoundedQuotedAndExcludesCommands`）；ReplyMode/audience 预览（`group-composer-room.tsx:149-191`；unit `group-composer-room.test.tsx:525`；e2e）；截图 16/17；视频 2:00（121.6s 抽帧 `Sends to Scout` + 8% ring + meta 可见）。 |
| C11 | PASS | 每 seat 队列/Steer/Edit/Delete/Send now 禁用与 paused 可用/空隐藏（`group-view-model.ts:406`；Go `TestGroupQueueSteerPauseResumeDeleteAndEdit`、`TestGroupSendNowPausedAndResume`；e2e `[C07][C11][C13]...`）；视频 1:26–1:46；截图 09/10/11；抽帧 103.5s/105.0s/106.5s。C2 方案 A 为用户确认决策。 |
| C12 | PASS | 聚合/切换/Allow once/Allow for session/Deny/取消/receipt/决定后恢复停止/多 waiting：Go `TestGroupApprovalMultipleMembersAndReceipts`；e2e `[C12][I07][I08][I09][I10]`；视频 1:09–1:25（71.0s 切 Patch；78.5s 两行 receipt；83.0s 三行 receipt）；截图 06/07/18/19；C4 直接 host 应答 + dock receipt 为用户确认决策。 |
| C13 | PASS | Stop cutoff/Resume/旧 handoff 阻断/新 post 继续/历史保留：Go `TestGroupOfflineDeliveryStopAndRetry`、`TestGroupSendNowPausedAndResume`、`TestGroupHandoffDedupAndStopCutoff`；e2e `[C07][C11][C13]...`；视频 1:44–1:58；截图 10/11；抽帧 106.5s/111.0s/115.0s。 |
| C14 | PASS | Turn rows + `GroupBackgroundDock` 聚合 seat `dockTasks`、owner、单停/Stop all；e2e `[C14][C16][I02][I04][I05][I06]`；unit `GroupDocks.test.tsx`；视频 0:37–0:46；抽帧 42.0s/44.0s/46.0s。 |
| C15 | PASS | Go compact 解析/受众/不读 history（`TestGroupCompactCommandAudienceAndPrompt`/`Parsing`）；共享 compact 事件行 + 失败 warning（e2e `[C15][C21][I21]`）；视频 0:47–0:57（**50.0s 抽帧 `Compacting… 1s` 实时态**；56.0s 抽帧 `Context compacted · 1.3k → 3k tokens`）；截图 12。 |
| C16 | PASS | 共享 `ChatSubagentView`/inline row；e2e `[C14][C16]...`；视频 0:17–0:26；抽帧 22.6s（inline 展开 Prompt/Last/Open）与 23.5s（完整子历史 `AUDIT_SUBAGENT checked README and the dock order.`）；截图 02。 |
| C17 | PASS | owner 图片预览 + writer/group workspace 文件解析（`BotGroupWorkspace.tsx:393-427`）；e2e `[C01]...`（group tab）、`[C02]...`（Patch writer tab）；现有 `group.spec.ts` 图片；视频 0:05/0:14；截图 05/14。 |
| C18 | PASS | Items/Members/Files tabs；`buildGroupItemsView` 四区聚合 + 成员过滤（`group-view-model.ts:533`）；e2e `[C02]...`；视频 0:02/2:48；截图 01/04/05/08/14/15/17；抽帧 168.0s。 |
| C19 | PASS | `GroupWorkerStrip` + Turn worker 卡片 + 独立 Worktree Session Open/Stop（`DesktopWorkbench.openGroupWorker`）；e2e `[C19][C20][C22][I19][I22]`；视频 2:14–2:31；截图 13；抽帧 143.5s（独立 `Fix login` session，prompt 无 scenario 标记）/147.5s（`Stopping…`）。 |
| C20 | PASS | 无 Room/Thread/侧聊；后置概念 + 用户 C11 确认项逐项列入 `report.md` §7 / `coverage.json#gaps`（confirmedBy 正确）；`retainedMappings` 5 项；Worktree/Bot 107 e2e + 视觉基线全过。 |
| C21 | PASS | 共享 composer/mention/ReplyMode/draft/附件//compact/禁用原因/context usage 来自单 recipient seat/`stops=false`；unit `group-composer-room.test.tsx:525`、e2e `[C02]...` + `[C15]...`；截图 16/17 显示 8% ring/audience/meta；视频 2:00/2:06（121.6s/127.2s 抽帧底栏完全可见）。 |
| C22 | PASS | `shared/chat/view-model.ts` 未改；Group 聚合在 `shared/group` + renderer 容器层；Worker 独立 Session；`check-ui-boundaries.mjs` 通过；e2e 无 prototype/thread 标记。 |

### 3.2 交互验收 I01–I22

| ID | 状态 | 证据 |
|---|---|---|
| I01 | PASS | e2e fold 展开/折叠 + reasoning/tool；视频 0:08；抽帧 10.0s；过渡 caption 9.83–13.09 对齐收起/rollup 动作。 |
| I02 | PASS | e2e active edit 卡折叠→绿/红 diff；视频 0:26–0:37；抽帧 27.5s/33.5s；截图 02/03。 |
| I03 | PASS | e2e rollup 6 files/Show more/展开 diff；视频 0:13；抽帧 13.2s/15.5s。 |
| I04 | PASS | e2e subagent inline + Open 完整历史 + 返回；视频 0:20–0:26；抽帧 22.6s inline、23.5s 完整历史（完整视图早于 I04 caption 约 1.1s，非阻断）。 |
| I05 | PASS | e2e dock 单停 + fixture 断言；视频 0:42；抽帧 44.0s。 |
| I06 | PASS | e2e Stop all → 2 done / 按钮消失；视频 0:46；抽帧 46.0s。 |
| I07 | PASS | e2e 切换保留输入；视频 1:09–1:14；抽帧 71.0s（Patch selected）/72.0s（切回 Forge）。 |
| I08 | PASS | e2e Allow once 卡消失/receipt/Turn 继续；视频 1:13–1:15；截图 07（仅 C12/I08）；成片 78.5s 可见 `Forge approval · Allow once`。 |
| I09 | PASS | e2e Allow for session + Go；视频 1:21–1:24；**83.0s 抽帧三行 receipt（含 `Forge approval · Allow for session`）+ Forge `Command allowed for this session.`**；截图 19（C12/I09）。 |
| I10 | PASS | e2e Deny + Go；视频 1:15–1:21；**78.5s 抽帧两行 receipt（含 `Patch approval · Deny`）+ Patch `I did not run the denied command.`**；截图 18（C12/I10）。 |
| I11 | PASS | e2e Steer 真实 `session.steer` + 队列移除 + Steered 状态；Go queue 测；视频 1:31–1:43；抽帧 93.0s/98.0s。 |
| I12 | PASS | e2e busy disabled title + paused enabled 派发；视频 1:30/1:46；抽帧 90.0s/106.5s/108.0s（paused queue 可见）；截图 09/10/11。 |
| I13 | PASS | e2e Edit + Delete 保留 owner post；视频 1:43 Delete；抽帧 103.5s；unit `GroupDocks.test.tsx`。 |
| I14 | PASS | e2e Reply 预填/audience/quote/`@Patch`→`@Nova`/draft；unit same-tick；视频 1:58–2:14；抽帧 119.0s/121.6s/127.2s/129.0s/132.0s；截图 16/17。 |
| I15 | PASS | e2e handoff line/attribution；Go stop 后不再接续 + dedup；视频 0:57–1:09；抽帧 60.0s/67.0s。 |
| I16 | PASS | e2e Stop 单成员/成员菜单/Escape/Resume/新 post；Go；视频 1:44–1:58；抽帧 106.5s/108.0s/111.0s/115.0s。 |
| I17 | PASS | unit `group-view-model.test.ts:268`；视频 header Working/Waiting/Stopped/Idle + note；截图 06。 |
| I18 | PASS | e2e Items 过滤/Members seat/Files tab/文件打开；视频 0:02–0:05/2:48；截图 01/04/05/08/14/15/17；抽帧 5.4s/5.7s/166.0s/168.0s。 |
| I19 | PASS | e2e strip/Stop 不影响 seat task + Open enabled；视频 2:14–2:31；抽帧 143.5s（独立 Worker Session，prompt `Fix the login redirect`）、146.5–148.5s（strip Stop → `Stopping…`）、149.8s（strip Open only，seat background task 历史仍在）；截图 13。 |
| I20 | PASS | e2e 2560 无溢出/列宽；19 张 2560×1440 light/dark 截图；wide/mobile/visual 全过；视频 1920×1140（1080p 应用 + 60px 字幕栏，`video-resolution` gap 已更新）。 |
| I21 | PASS | e2e compacting/compacted/failed warning/空受众拒绝；Go compact 测；视频 0:47–0:57；截图 12；抽帧 **50.0s（`Compacting… 1s` 实时态）**/56.0s（`Context compacted · 1.3k → 3k tokens`）。 |
| I22 | PASS | Playwright 全量 107 passed（独立重跑 3.3m，产品/测试代码此后未变），含 chat/chat-ui-concepts/bot/group/multiclient/a11y/visual/review/terminal-links/wide/mobile 与 8 条 group-chat-concepts。 |

---

## 4. 非阻断残余观察（不影响 APPROVE，供后续打磨）

1. **Worker 录制场景的文字/重复 worker（仅录屏、非产品缺陷）**：
   - 143.5s 打开独立 `Fix login` Worktree Session 时，prompt 为自然语言 `Fix the login redirect`（F6 已修），但回复是 fixture 兜底 `Scenario complete.`，会话已 Stopped（`This chat is not running`）。原因：`fake-provider.mjs` 的自然语言规则（`[/fix the login/i, 'worker-slow']`）只在 `scenarioMarkerInText` 的 “Post from the owner:” 分支生效，worker 会话没有 owner 前缀。
   - 约 147–150s worker-report wake 的 prompt 仍包含 owner post `@Nova dispatch a worker`，被映射为 `bot-worker` 再次派发，录屏后段出现第二个 worker `icode/fix-login-2`（侧栏/Items Workers 2 可见，168.0s 抽帧），并多出一条 `Worker update` Turn（`Scenario complete.`）。19 张 2560 截图（13/14）与 168.0s 截图前状态均只有一个 `icode/fix-login`，该重复仅出现在录屏中。
   - 影响：仅降低 I19 录屏的真实感；矩阵 I19 的 Open 独立 Session / Stop / 不影响 seat background task 均已展示，e2e 与 Go 覆盖真实行为。可选修法：在 `scenarioMarkerInText` 非 owner 分支也走自然语言映射，并在 worker-report 唤醒 prompt 时避免命中 `bot-worker`（如按 triggerKind / prompt 首个 owner line 不含 dispatch 处理）。
2. **I04 完整子历史视图早于 caption ~1.1s**：完整子历史在约 23.0s 出现，`I04` caption 于 24.24s 起（过渡前已可见）；24.24–26.30s 仍完整标注，非阻断。
3. **quote 过渡 caption 约 0.5s 重叠**：126.0s 过渡 caption `选中 assistant 文本…` 显示期间 composer 已出现 `@Nova + > quote`（quote caption 126.50s 起）；127.2s 起完全对齐，非阻断。
4. **Compact 失败 warning**：成片已展示真实 `Compacting… 1s`（50.0s）与 `Context compacted · 1.3k → 3k tokens`（56.0s）；`compact_failed` warning 仍由 e2e `[C15][C21][I21]`（真实事件形状 fixture）覆盖（`compact-failure-recording` gap 已列）。
5. **视频分辨率**：成片 1920×1140（1080p 应用 + 60px 字幕栏，满足 ≥1080p），2560×1440 由 19 张截图覆盖（`video-resolution` gap 已更新）。
6. **其他已列缺口**（用户 C11/C9/C2/C4 确认或平台限制）：thread/room、remote member、peer mail、automation/item/report post、quiet wake、usage limit line、latest preview/unread、非 Claude compact、非 Codex context window、frozen subagent 离线完整历史、Group 级队列方案 A、直接 host 应答不生成 owner post — 均按权威口径记录，不伪造、不作为 FAIL。

---

## 5. 反作弊 / 红线核对

| 红线 | 结果 |
|---|---|
| 原型/Storybook/静态页/浏览器 harness 冒充真实 Electron | 未命中：真实 Electron + embedded Go API/host（10:20 构建）+ bridge + 真实 Claude CLI / Codex app-server；`record.mjs` 无 `page.evaluate`/`addInitScript`/DOM 注入；仅真实 API seed + 真实鼠标/键盘。 |
| 无真实交互录屏或漏任一 ID | 未命中：169.92s 真实录屏，44 ID 均有 caption mark；I09/I10 receipt 已完整可见；19 张 2560 截图覆盖全部 ID（至少截图或录屏）。 |
| 只靠扁平 replyText / Turn 未绑定 Seat operation/journal | 未命中：`session_id`+`host_turn_id` 绑定、journal 投影、frozen、live seat state。 |
| 引入 Room/Thread/侧聊/per-thread seat | 未命中。 |
| 为 Group 重写独立渲染/投影或破坏共享契约 | 未命中：共享 `projectChatTurn`/`ChatRowView`/`ChatComposer`/docks/`useChatController`；additive 扩展；107 e2e + 视觉基线通过。 |
| 硬编码 context usage / compact token、伪造事件 | 未命中：产品无硬编码；Codex usage 来自真实协议事件；Claude compact 来自真实 CLI；e2e fixture emit 仅测试夹具。 |
| 原型评审工具进产品 | 未命中：grep 无 `概念标注/Group 对照/data-concept/data-prototype/场景切换`；e2e 断言无 prototype 标记。 |
| 把后置概念或 FAIL 包装成已知问题 | 未命中（按用户 C4/C11 口径）：C4/C2/C9/C13 为确认决策；C11 后置项带 `confirmedBy: user C11`；保留项有 `retainedMappings`；quote 自动 @Name 已实现。 |

---

## 6. 复验命令（摘要）

```bash
# 产品/测试代码未变，第 2 轮独立重跑结果继续有效（本轮再次核对 mtime/dist/哈希）
cd server && go test ./... -count=1
cd desktop/renderer && npx tsc --noEmit && npx vitest run
node scripts/check-ui-boundaries.mjs
cd desktop/renderer && E2E_FIXTURE_PORT=8893 E2E_APP_PORT=4175 npx playwright test --reporter=list

# 新证据核验
ffprobe -v error -show_entries format=duration,size,bit_rate:stream=codec_name,width,height,pix_fmt,r_frame_rate,nb_frames -of json verification/group-chat/group-chat.mp4
ffprobe -v error -show_entries format=duration:stream=codec_name,width,height,r_frame_rate -of json verification/group-chat/raw/group-chat.webm
sha256sum verification/group-chat/group-chat.mp4 verification/group-chat/raw/group-chat.webm
ffmpeg -ss 78.5  -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_78.5.jpg   # 两行 receipt + Patch deny 回复 + I10
ffmpeg -ss 83.0  -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_83.0.jpg   # 三行 receipt + Forge allow-for-session 回复 + I09
ffmpeg -ss 143.5 -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_143.5.jpg  # 独立 Worker Session，prompt 无 scenario 标记
ffmpeg -ss 121.6 -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_121.6.jpg  # @Scout + Sends to Scout + Codex + 8% ring
ffmpeg -ss 127.2 -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_127.2.jpg  # @Nova + > quote + Sends to Nova
ffmpeg -ss 155.7 -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_155.7.jpg  # Frozen snapshot / Member removed / Members 3
ffmpeg -ss 23.5  -i verification/group-chat/group-chat.mp4 -frames:v 1 /tmp/gc3/f_23.5.jpg    # 子代理真实文本
# 其余抽帧：4.8/5.4/5.7/22.0/22.6/22.9/50/56/71/74/119/120/126/129/132/136/140/142.5/146.5/148.5/149.8/158/166/168
```
