# Chat UI contract（Step 0 映射与计划）

状态：**已确认并实施**（Step 0 计划原文保留；用户后续确认记录如下）。

## 用户确认记录（A–K，2026-12-29）

- **A** Dock 包含 active + settled 任务但只保留当前/最近 task run；新 run 清掉旧 settled dock 行（transcript rows 保留，不累积整个 session 历史）。
- **B** 保持 host 语义：忙碌 Steer 按 `canSteer`；Send now 忙碌时显示但禁用并带说明；idle/paused Send now 可用；paused queue 保留不自动丢弃；不改后端。
- **C** Receipt 移到 dock（保留 `.chat-receipt` class），第二个按钮 `Allow for session`，保留 `worker_event` receipts。
- **D** 活动 turn 的 Edit diff card 默认折叠；所有 completed turns 聚合进 turn diff rollup（含单文件）；多文件 Show more；保留长 diff Show more。
- **E** Stop 移到活动 turn 顶部状态行（Working/Waiting/Compacting + elapsed + Stop，保留 `.chat-live-line` 兼容）；composer 纯输入；Escape 仍停止；底部 frontier 只显示 streamed reasoning/minimal expression。
- **F** Subagent inline 展开 prompt/last/operation；保留 Open 完整 subagent history。
- **G** 共享 `ChatSessionHeader` 在 `ChatSessionPane` 内；Bot 容器 header 不显示 Session 状态 badge（只 Bot 身份/Actions/Worker 计数）；Bot sidebar Activity 保持 Worker-only；Session status pill 仅 `Working / Waiting for approval / Idle`（无 `Session ·` 前缀）并含 monitoring note。
- **H** 同意更新旧断言（组件/文案/行为有意变化）。
- **I** 不同意 800px：≥2000px 时 transcript/dock/composer 加宽到约 1120px 并轻量放大 token；更新 `wide.spec` + visual snapshots。
- **J** paused queue 保留；仅空时隐藏；普通 completed turn 允许 host dispatch/clear。
- **K** 接受不改后端；在 coverage/report 明确记录“compact 事件仅由 Claude adapter 产生”“context window 仅 Codex usage 可解析”；C14 用真实 Codex usage 渲染 ring 并注明其它 harness 不渲染。
- 另：`docs/` 被 gitignore，契约/证据复制到 `verification/chat-ui/` 并确认可提交。

范围：`prototypes/session-chat.html` 定义的 Session Chat 概念与交互，按 iCode 真实 Session 模型落入 **Worktree Chat + Bot Chat**。Group Chat 不在本轮范围。

设计事实来源：`prototypes/session-chat.html`、`session-chat-notes.md`、`session-chat-acceptance-matrix.md`、5 张原型截图。
视觉基线：复用 iCode 现有设计系统（`shared/ui` tokens、`chat.css`、Vercel 扁平极简、dark/light、2K、motion 设置）。原型顶栏、`概念标注`、`Session 对照`、`Working/Needs you/Done` 场景切换不进入产品 UI。

---

## 1. 分层与共享契约

目前 `WorkspaceSurface` 和 `BotWorkspace` 都已渲染 `ChatSessionPane`，但 Session 状态聚合、任务停止、快照、Activity/上下文/队列动作等逻辑仍分散在 `ChatSessionPane` 内，且 `projectChat` 只产出平铺 rows。本轮整理为明确的三层：

```
Session/host API + chat store/events (真实数据)
        ↓
shared/chat/view-model.ts       纯函数契约：Session + ChatTranscriptState + Harness → ChatSessionViewModel
shared/chat/use-chat-controller.ts  React 适配：订阅 store、Session 快照、harness、任务停止、动作绑定
        ↓
ChatSessionPane → rows / dock / composer（Worktree 与 Bot 唯一入口）
```

### 1.1 新契约（计划路径）

- `shared/chat/view-model.ts`
  - 输入：`state: ChatTranscriptState`、`session: Session | null`、`harness: Harness | null`、`now?: number`
  - 输出：`ChatSessionViewModel`，至少包含：
    - `session`: `{ id, title, state, activity: ChatActivityView }`
    - `activity`: `{ state: 'working'|'waiting'|'idle'|'unknown', tone, label, note, monitoring, attentionKind, source }`
    - `transcript`: `{ rows: ChatRow[], liveLine: ChatLiveLine | null }`
    - `turns`: `{ active: ChatTurnSummary | null, items: ChatTurnSummary[] }`（统一概念状态：running/waiting/completed/failed/cancelled）
    - `work`: `{ tasks, subagents, dock: { all, active, done, supportsStop } }`
    - `queue`: `{ items, count, busy, canSteer, canSendNow, pause }`
    - `requests`: `{ pending, latestResolved }`
    - `context`: `{ usage: ChatContextUsageView | null }`
    - `composer`: `{ busy, needsYou, terminal, canSend, placeholder }`
  - **不包含**：Bot 身份/头像/Bot 状态、Worker 列表/Worker strip、Group、Worktree tabs/sidebar、Inspector Changes/Files/History、Git 状态、Bot Files、Bot Activity 面板。这些属于容器。
- `shared/chat/use-chat-controller.ts`
  - 封装 `useChatSession`、`useSessionSnapshot`（含现有 5s 轮询 + 事件驱动刷新）、`listHarnesses`、`useChatTaskStop`、队列/请求/subagent 动作，以及 `useChatTranscriptScroll` 之外的 UI 动作。
  - 动作：`sendPrompt`、`stopTurn`、`respondPermission/Question`、`steerQueued/sendQueued/deleteQueued/updateQueued/resumeQueue`、`stopTask/stopAll`、`openSubagent`。
- `shared/session/chat/ChatSessionPane.tsx`
  - 变为契约消费与布局组件；Worktree 和 Bot 都只传 hostId/sessionId/title/sessionState、生命周期回调、容器 slot、空状态。
  - 容器 slot 目前叫 `preComposer`（Bot 的 Worker strip + WorkerRequestStack）；改为语义明确的容器 slot（例如 `containerDock`），并移动到 Session dock 之上。

### 1.2 Worktree Chat / Bot Chat 共用方式

| 层 | Worktree Chat | Bot Chat | 是否共享 |
|---|---|---|---|
| 入口 | `WorkspaceSurface.tsx` 的 `ChatSessionPane` | `BotWorkspace.tsx` 的 `ChatSessionPane` | 是，同一组件 |
| Session/queue/request/tasks/compact/usage | `view-model.ts` + `use-chat-controller.ts` | 同左 | 是，同一份投影与排序 |
| rows/dock/composer | `shared/session/chat/*` | 同左 | 是 |
| 容器头部 | Worktree tabs（容器） + 共享 `ChatSessionHeader`（Session） | Bot 身份/状态头（容器） + 共享 `ChatSessionHeader`（Session） | 容器分开，Session header 共享 |
| 右侧面板 | `InspectorPane`（Changes/Files/History） | `RightSidebar`（Activity/Files） | 均不进入 view-model |
| 底部容器 slot | 无 | `BotWorkerStrip` + `BotWorkerRequestStack` | 容器 slot，不进入 view-model |
| Worker/dispatch | 无 | 独立 Session；Worker API（open/stop） | **不是** Session background task |

`WorkspaceSurface` 和 `BotWorkspace` 不得各自计算 rows、排序、请求/队列、background task、Activity 或 context usage；只负责容器 chrome 与把 Session 容器参数传给 `ChatSessionPane`。

---

## 2. Session 概念 → 数据源 → view-model → 组件 → 交互

| 概念 | 真实数据源/事件 | view-model/controller 字段 | 组件/位置 | 交互 |
|---|---|---|---|---|
| Session | `Session`（`shared/client/types/session.ts`）、chat history API | `session.id/title/state` | `ChatSessionHeader`（共享，Worktree/Bot 都渲染） | Session 是对话线程；容器概念不在其中 |
| Turn | `ChatTurn`（`pending/streaming/waiting_input/completed/failed/cancelled`）、`turn.*` 事件 | 统一 `turn.state` 概念值 `running/waiting/completed/failed/cancelled`；`turns.active` | `ChatTurnStatusRow`（活动 turn 顶部）+ 已完成 turn 的 `ChatTurnFoldRow` | 状态线：Working… / Waiting for approval/answer / Worked for …；含 Stop、耗时；完成后 work 折叠 |
| Prompt + 附件 | `ChatTurn.prompt`、`attachmentRefs`、legacy `attachments` | `rows` 的 `user` row | `ChatUserRow` | 保留现有图片缩略图/文件名回退 |
| Items | `chat_items` 事件：`message.completed`、`reasoning.completed`、`tool.started/updated/completed`、`command.output`、`plan.updated`、`log`、`auth.required` | `transcript.rows`，按 ordinal 排序 | `ChatAssistantRow`、`ChatReasoningRow`、`ChatToolsRow`/`ChatToolRow`、`ChatNoticeRow` | 运行/完成/失败状态可见；折叠/展开沿用现有 disclosure |
| Turn fold | 已完成 turn 的 foldable rows（reasoning/tools/work） | `turn-fold` row（含 duration） | `ChatTurnFoldRow` | 点击展开/收起，`aria-expanded` + chevron 旋转（现有） |
| Edit diff card | edit tool 推导 / `file.changed`（`edit-diff.ts`） | 活动 turn：`file` row（默认折叠）；已完成 turn：进入 `turn-diff` | `ChatFileRow`（改为可折叠卡片） | 默认折叠；点开显示绿/红 diff 行，chevron 旋转 |
| Turn diff rollup | 已完成 turn 收集到的真实 file changes | `turn-diff` row（files + total additions/deletions） | `ChatTurnDiffRow` | `N changed files +X −Y`；每文件行独立展开；>5 文件 Show more |
| Subagent | `subagent.updated`、`subagentHistory` API、`ChatSubagent` | `work.subagents`、`subagent-group` row | `ChatSubagentGroupRow` / `ChatSubagentEntryRow` + 现有 `ChatSubagentView` | inline 卡片可展开 prompt/last/operation + 状态/耗时/token；保留 Open 进入完整子历史 |
| Background tasks | `background_task.updated`、`ChatBackgroundTask`、`stopBackgroundTask`、`supportsTaskStop` | `work.tasks`、`work.dock`（active/done 计数） | transcript `ChatBackgroundTaskRow`（新增 Stop）+ dock `ChatBackgroundTasksDock` | turn 内 row 与 dock 同一份 task 数据；单任务 Stop / Stop all；两处同步 |
| Queue | `state.queue`、`state.queuePause`、`queue.updated`、queue API、composer send（`queue-if-active`） | `queue.items/count/busy/canSteer/canSendNow/pause` | `ChatQueueCards`（新增标题/数量/状态） | Busy 发送入队；Steer / Send now / Edit / Delete；空队列隐藏；暂停队列保留 Resume |
| Requests | `permission.requested/question.requested`、`permission.resolved/question.resolved`、`state.requests`、`respond*` | `requests.pending`、`requests.latestResolved` | `ChatRequestDock` / `ChatRequestCard` + `ChatRequestReceipt` | Allow once / Allow for session / Deny；问答卡保持现有；决定后卡片隐藏、dock receipt 出现 |
| Activity（Session 状态） | `Session.activity`（host derived）+ 当前 turn/request/task 状态（用于即时性和缺失回退） | `session.activity` / `activity` | `ChatSessionHeader` 的状态 pill + note | Working / Waiting / Idle + monitoring 说明；**与 Bot sidebar Activity 无关** |
| Compact | `context.compacting`、`context.compacted`、`context.compact_failed`、`state.compacting`、历史 items | `transcript.liveLine`（实时 Compacting…）+ `compaction` row / failure `notice` | `ChatTurnStatusRow`/live line、`ChatCompactionRow`、`ChatNoticeRow` | `/compact` 或 provider auto-compact；居中分隔行 `Context compacted · 120k → 16k tokens`（auto 文案区分）；失败 warning |
| Context usage | `ChatTurn.usage`（真实 provider payload；Codex `last.totalTokens` + `modelContextWindow`） | `context.usage`：仅当解析出真实 used + window 才非 null | `ChatContextUsageRing`（composer 右侧） | 有真实 used/window 才渲染环与真实数字；无数据源/不支持 harness 不渲染，记录缺口 |
| Composer | `ChatComposer`、composer hooks、现有附件/@/斜杠/权限选择器 | `composer` | `ChatComposer` | 纯输入 UI；空闲发送创建 Turn，忙碌进入 Queue；保留现有能力；Stop 移到 turn status line |
| 容器概念（排除） | Bot/BotWorker/Worktree/Git/Inspector/Bot Files | **不进入 view-model** | `WorkspaceSurface`、`BotWorkspace`、`InspectorPane`、`RightSidebar`、`BotWorkerStrip`、`BotWorkersBody` | 保持原容器语义与事件/API |

### 2.1 Activity 推导规则（C12 / I16）

- 优先遵循真实 `Session.activity`（host-derived）；同时用当前 chat 状态保证交互即时性：
  1. `state.requests` 有 pending 或活动 turn 为 `waiting_input`，或 `session.activity.state === 'waiting'` → **Waiting**；文案区分 `Waiting for approval` / `Waiting for an answer`。
  2. 活动 turn 为 `pending/streaming`，或 `session.activity.state === 'working'`，或存在活动 background task → **Working**。
  3. live session 且无活动 turn/request/task → **Idle**（outcome 显示 completed/failed 时可附注）。
  4. terminal session（exited/failed/unavailable）→ 不冒充 Working；沿用生命周期/Idle 语义（显示 `Stopped`/`Failed` 文案，或明确 unknown；实现前再确认细节）。
- monitoring note：从活动 background tasks 数量派生（如 `1 background task monitoring`），当 host `activity.workingMode === 'monitoring'` 或仅 background task 活跃时显示。
- 状态 pill 文案计划为 `Session · Working` / `Session · Waiting for approval` / `Session · Idle`（或视觉上 dot+状态，文案带 Session 前缀以明确 Session 边界，避免与 Bot 容器状态混淆）。
- Bot 容器头部的 `Badge` 仍由 `deriveBotActivity(session, workers)` 派生；Bot sidebar Activity 仍只展示 Worker。二者不读取/覆盖 Session activity 数据源。

### 2.2 Compact 规则（C13 / I18）

- `state.compacting[turnId] === true` → live status line 显示 `Compacting…`（spinner）。
- `context.compacted` item → 居中 `compaction` row：`Context compacted` / `Context compacted automatically` + `· {pre} → {post} tokens`；无 pre/post 时显示已有回退文案。
- `context.compact_failed` item → warning notice（保留 `Context compaction failed` + error）。
- `/compact` 路径：composer 保持现有斜杠命令/自由输入发送语义；发送 `/compact` 后由真实 Session runtime 产生上述事件。现有服务端事件入库和投影路径已存在，不需要新增协议；注意只有 Claude 适配器当前发出 compact 事件（见缺口）。

### 2.3 Context usage 规则（C14）

- 唯一真实来源：`ChatTurn.usage`（历史）与 `usage.updated`（实时）。
- 可解析的真实形状（Codex app-server `thread/tokenUsage/updated`）：
  - `used = last.totalTokens`（兼容 `last.total_tokens`）
  - `window = modelContextWindow`（兼容 `model_context_window`）
  - 二者均为正数才产出 `context.usage = { usedTokens, windowTokens, percent }`。
- 不得从 `input_tokens`/`output_tokens`、硬编码 200k 或估算值凑数。无 window 或未知形状 → `context.usage = null`，不渲染 ring。
- 已知缺口：Claude / Pi / Antigravity 的 usage payload 当前没有 context window；这些 harness 下不显示 ring（记录在报告缺口，不算 FAIL，因为无真实数据源）。

---

## 3. 现有组件处置清单

| 组件/文件 | 处置 | 说明 |
|---|---|---|
| `shared/chat/projection.ts` | 保留并扩展 | 继续作为行投影核心；新增 `compaction`、`turn-diff`、活动 turn `turn-status`（按确认方案）；请求 receipt 不再从 `state.requests` 生成 transcript row（`worker_event` receipt 保留）；保留现有 work run、fold、subagent、background task 语义 |
| `shared/chat/types.ts` / `store.ts` / `events.ts` | 保留 | 不改变现有 Session/Turn/Item/Queue/Request 语义；store 已处理 compact/usage/queue/request 事件 |
| `shared/chat/edit-diff.ts` | 保留 | 继续产真实 file changes；不新增后端 diff 计算 |
| `shared/chat/view-model.ts`（新） | 新增 | 纯函数 view-model：Activity、turn 状态、dock roster、queue、requests、context usage |
| `shared/chat/use-chat-controller.ts`（新） | 新增 | 订阅、snapshot、harness、stop controller、动作绑定 |
| `shared/session/chat/ChatSessionPane.tsx` | 抽取/瘦身 | 使用 controller；渲染 Session header、transcript、dock、composer；不再自己算 work/projection/taskStop 之外的散逻辑 |
| `ChatTranscript.tsx` / `ChatRowView.tsx` | 保留并扩展 | 传递 Stop/新增 row 类型，保持虚拟 window 与滚动逻辑 |
| `ChatUserRow` / `ChatAssistantRow` / `ChatReasoningRow` / `ChatToolsRow` / `ChatToolRow` | 保留 | 现有能力与操作菜单不回归；工具运行/完成状态通过 verb/现有状态表达，必要时补 data 属性 |
| `ChatTurnFoldRow` / `ChatDisclosure` | 保留 | 完成 turn work fold 已满足 C04/I01 |
| `ChatFileRow` / `DiffBlock` | 改造 | `ChatFileRow` 默认折叠、header 可点击、chevron 旋转；`DiffBlock` 保留长 diff 的 Show more |
| `ChatTurnDiffRow`（新） | 新增 | 聚合已完成 turn 的 file changes；文件行独立展开；多文件 Show more |
| `ChatSubagentGroupRow` / `ChatSubagentEntryRow` | 保留并增强 | 单/多 subagent 卡片可展开 prompt/last/operation；保留 `.chat-subagent-open` 与 `ChatSubagentView` 全历史 |
| `ChatBackgroundTaskRow` | 增强 | 增加 Stop 按钮（受 `supportsTaskStop` + 活动状态控制）与 stopping 状态 |
| `ChatBackgroundTasksDock` | 改造 | roster 展示 active/done 计数；有任务即显示（含已结束），空则隐藏；Stop all 仅活跃时显示；保留折叠/展开 |
| `ChatQueueCards` | 增强 | 新增 Queue 标题/数量/meta；保留 Edit/Delete；按钮 `Steer`、`Send now` 按主机语义启用/禁用；暂停队列保留 Resume |
| `ChatRequestDock` / `ChatRequestCard` | 保留并改造 | dock 顺序调整；label 与按钮文案对齐；新增 `ChatRequestReceipt`（dock 内）；移除 transcript 重复 receipt |
| `ChatComposer` / composer hooks | 保留并瘦身 | 会话 composer 不再显示 Stop 主按钮（Stop 归属 turn status line）；Escape 停止保留；发送/入队/附件/@/命令/权限选择全部保留 |
| `ChatSessionHeader` / `ChatActivityPill`（新） | 新增 | 共享 Session header + Activity 状态 pill/note；Worktree/Bot 共用 |
| `ChatContextUsageRing`（新） | 新增 | 仅当 `context.usage != null` 渲染；无数据不渲染 |
| `ChatCompactionRow`（新） | 新增 | 居中分隔行（rules + icon + label + sizes），role=separator |
| `ChatTurnStatusRow`（新，待确认位置） | 新增/复用 | 活动 turn 顶部状态行（Working/Waiting/Compacting + elapsed + Stop）；复用现有 spinner/Stop 样式 |
| `WorkspaceSurface.tsx` | 保留 | 不加入 Session 投影逻辑；容器 tabs/Inspector 保持；向 ChatSessionPane 传容器上下文 |
| `BotWorkspace.tsx` | 保留 | Bot 身份/Files/Worker strip/Bot Activity 保持容器层；容器 slot 移到 Session dock 上方；不计算 Session rows |
| `BotWorkerStrip.tsx` / `BotWorkersBody.tsx` | 保留 | Worker Open/Stop 走 Worker API，与 Session background task 不共用状态；不进入 view-model |
| `InspectorPane.tsx` / `RightSidebar.tsx` | 保留 | Worktree Changes/Files/History 与 Bot Activity/Files 保持容器资源 |
| `shared/session/chat/chat.css` | 扩展 | 新 row/dock/header/ring 样式复用现有变量与 motion reduced 规则；不另造设计系统 |

---

## 4. 后端/API 评估

**计划：不改后端协议、API、事件和存储。** 现有服务端已支持并持久化：

- `context.compacting` / `context.compacted` / `context.compact_failed` 事件与 items（`chat_runtime.go`、`chat.go`）
- `usage.updated` 写入 `chat_turns.usage_json` 并随 history 返回
- queue 的 enqueue/update/delete/steer/send/resume API 与事件
- request 的 requested/resolved、turn `waiting_input`
- background task stop（单任务/全部）与 `supportsTaskStop`
- subagent history 与 `subagent.updated`

仅记录、不在本轮后端改动：
1. 只有 Claude bridge 适配器会发出 compact 事件；Codex/OpenCode/Pi/Antigravity 目前没有 compact 事件生产者。UI 消费真实事件即可；不伪造事件，不在产品代码里补假状态。
2. Claude/Pi/Antigravity 的 usage payload 缺 context window；Codex 有 `modelContextWindow` 与 `last.totalTokens`，因此 ring 只在真实数据存在时显示。
3. Queue `Send now` 在活动 turn 期间被服务端拒绝（`ErrChatTurnActive`）；见冲突 B，不在无确认时改变后端语义。
4. `/compact` 以普通 prompt 发送到适配器；Claude SDK 的本地 `/compact` 路径会产生真实 compact 事件；不新增专用 compact API（除非后续确认需要）。

---

## 5. 冲突与待确认决策

以下冲突按原型与现有模型/测试列出；**未确认前不实现对应取舍**。

### A. Background task dock 的生命周期（原型 vs 现有测试）
- 原型：有 done 任务时 dock 仍显示 `2 done`；C09 要求 active/done 计数。
- 现有：dock 仅在存在活动任务时渲染；所有任务结束后 `ChatBackgroundTasksDock` 返回 null（现有 `ChatSessionPane.test.tsx` 和 `chat.spec.ts` 明确断言 dock 消失；done task 只在 transcript row 保留）。
- 建议：改为 **有非 ambient 任务（active 或 settled）就显示 dock**；active 时显示 Stop all；空才隐藏；transcript row 与 dock 同步。相应更新上述两条旧断言。若保持旧生命周期，则无法满足原型 Done 场景和 C09 done 计数。

### B. Queue 的 `Send now` / 空闲清空语义（原型 vs 服务端与现有测试）
- 原型：卡片同时显示 `Steer` / `Send now` / trash；空闲时清空隐藏。
- 现有服务端：活动 turn 中 `sendQueued` 返回 `ErrChatTurnActive`，只有 `steerQueued` 能进入当前 turn（且受 harness `chatSteer` 能力约束）；无活动 turn（包括 stop/failure 后的 paused queue）时 `sendQueued` 才能立即发新 turn。现有 UI 忙时只显示 Steer、空闲/暂停显示 Send；paused queue 故意保留等待 Resume，不清空。
- 建议：**保留现有主机语义**，不偷偷改成 cancel+send：
  - Queue 标题/数量/卡片始终在队列非空时显示；队列为空时隐藏。
  - Busy 时：`Steer` 仅在 `canSteer` 时启用；`Send now` 显示但禁用（title 说明当前 turn 结束/停止后才可发送）。Idle/Paused 时：`Send now` 启用、`Steer` 隐藏/禁用。
  - paused queue 在 stop/failure 后保留，提供 Resume；不自动丢弃用户消息。`Send now` 交互验收 I11 在暂停/idle 队列状态完成。
  - 按钮文案改为 `Send now`；现有测试中的 `Send` 断言同步更新；保留 Edit/Delete 现有能力。
  - 如果要求 Busy 时也能真正“Send now”，需要后端语义变更（例如取消当前 turn 后发送或扩展队列优先级），请明确确认后再做最小后端改动与测试。

### C. Request receipt 位置与 `Allow for session` 文案
- 原型：决定后 request 卡片在 dock 隐藏，dock 内出现 receipt；按钮文案 `Allow once / Allow for session / Deny`。
- 现有：`projectChat` 把 `state.requests` 的已解决 request 渲染成 transcript `.chat-receipt` row；`ChatRequestCard` 默认第二个按钮是 `Always allow`（group/worker 调用处已覆盖成 `Allow for session`）。
- 建议：Session request 的 receipt 移到 dock（`ChatRequestReceipt`，仍使用 `.chat-receipt` 类以保持现有 e2e 断言）；`worker_event` transcript receipt 保留；`ChatRequestDock` 第二按钮改为 `Allow for session`。同步更新 projection 单测与 multiclient 的 `Always allow` 文案测试。

### D. Edit diff 卡片默认折叠 + Turn diff rollup
- 原型：活动 turn 的 edit diff card 默认折叠；已完成 turn 的变更汇总为 turn diff rollup（N changed files、每文件可展开、Show more）。
- 现有：`ChatFileRow` 始终展开 DiffBlock；已完成 turn 里每个 file row 独立平铺，无 rollup。
- 建议：活动 turn 的 file rows 渲染折叠的 edit diff card；已完成 turn 将 file rows 聚合为一个 `turn-diff` rollup（默认折叠每个文件；>5 文件 Show more）。现有 projection 测试中“已完成 turn 直接产出 file row”和 pane 中默认展开 diff 行的断言需更新。是否保留单文件 completed turn 为独立 edit card 而非 1-file rollup，请确认（建议统一 rollup，行为一致）。

### E. Turn 状态线的位置与 Stop 归属
- 原型：活动 turn 顶部显示 `Working… 0:42 [Stop]` / `Waiting for approval`，work items 在其下；composer 右侧保持发送箭头。C17 要求 composer 是纯输入 UI。
- 现有：活动状态是 transcript 末尾的 frontier `.chat-live-line`（含 thinking/compact 的 reasoning disclosure）；Stop 在 composer 主按钮；Escape 也可停止。
- 建议：**把 Stop 移到活动 turn 状态线**，composer 恢复纯输入（空闲/忙碌只表达发送/入队）；在活动 turn 顶部插入 turn-status row（支持 Working/Waiting/Compacting、elapsed、Stop，带 `.chat-live-line` 兼容选择器），底部 frontier 仅保留 pending/流式推理需要的最小表达；或若担心滚动/淡出回归，可保留 frontier 位置只加 Stop。请确认采用哪一种；我倾向顶部状态行以符合原型层级。

### F. Subagent 展开方式
- 原型：单 subagent 卡片可展开显示 Prompt/Last；现有单 agent row 直接显示并带 `Open` 进入完整子历史；多 agent 已有 group disclosure。
- 建议：保留现有 `Open` 完整子历史，同时在单/多成员 row 增加 inline disclosure（prompt/last/operation），不破坏现有 `.chat-subagent-open` 和 group 摘要测试。

### G. 共享 Session header 在 Bot Chat 的位置
- 原型：Bot Chat 把 Bot 身份和 Session 状态 pill 放在同一个 header 行（用标注区分容器与 Session）。
- 现有：`BotWorkspace` 已有 Bot header（身份/状态/Activity/Files/More），`ChatSessionPane` 内部无 header；Worktree 也有自己的 tabs+Inspector 容器。
- 建议：新增共享 `ChatSessionHeader` 放在 `ChatSessionPane` 内（Worktree/Bot 都渲染），显示 Session 标题/状态 pill/note；Bot header 保持容器身份与 Actions，不把 Session 的状态逻辑塞进 Bot 容器。这样会多一行紧凑 Session header，但边界最清楚。若要求严格复刻原型单行，需要把 Session 状态提升到 BotWorkspace header（由共享 helper 计算），请确认。

### H. 队列发送按钮与既有测试
- 现有测试用按钮文本 `Send`，且部分测试断言 `Always allow`；按矩阵 C10/C11 改为 `Send now` / `Allow for session` 会要求更新这些测试断言（行为不回归，文案与原型对齐）。确认同意同步更新这些旧断言。

### I. 2K 列宽与视觉快照
- 原型 CSS 在 ≥2000px 将 transcript 放大到 1120px；iCode 现有 `wide.spec.ts` 明确断言 2560×1440 下 transcript/composer 约 800px、居中，并有 3 张视觉快照。
- 建议：视觉遵循 iCode 既有 800px 居中列与设计 tokens，不为原型改列宽；新增 header/row 会改变 `visual.spec.ts` 与 `wide.spec.ts` 快照，按新 UI 更新快照并在报告中说明。

### J. “空闲时 Queue 清空/隐藏”与 paused queue
- 原型说空闲清空隐藏；iCode 在 stop/failure 后有意保留 paused queue，等待用户 Resume 或 Send now，避免丢消息。
- 建议：保留 paused queue 可见；只有 queue 为空时隐藏；正常 completed turn 后主机自动派发并清空队列。若要求 stop/failure 自动丢队列，请明确确认（我不建议）。

---

## 6. 验收矩阵实现与测试计划（C01–C18 / I01–I18）

说明：以下测试计划全部使用真实组件/DOM 交互与真实事件（单测用 store/API mock 注入真实形状事件；e2e 用 fixture server 仅作测试数据源并驱动真实 UI；真实 Electron 录屏使用真实 embedded API/host/runtime + 脚本化 harness）。每项证据均写入机器生成的 `verification/chat-ui/coverage.json`。

### 概念覆盖

| ID | 实现方案 | 测试/证据方案 |
|---|---|---|
| C01 | `view-model.ts` + `use-chat-controller.ts`；`ChatSessionPane` 唯一渲染入口；Worktree/Bot 都使用 | 单测：view-model 输入相同 Session/state 产出相同 rows/dock；e2e 在 Worktree 和 Bot 两种容器断言同一概念 DOM；真实录屏展示两模式 |
| C02 | `ChatSessionHeader` 展示 Session 标题/状态；view-model 类型排除容器字段；Bot/Worktree 容器在外层 | 单测断言 view-model 不包含 workers/bot/worktree 字段；e2e 检查 Bot 头部与 Session header 分离；截图 |
| C03 | Turn 状态统一映射；活动 turn 状态行（Working/Waiting/Compacting/elapsed/Stop）；prompt 附件回退沿用；Done 由 fold + Idle 表达 | view-model 单测覆盖 pending/streaming/waiting_input/completed/failed/cancelled；pane 单测附件/Stop/Escape；e2e Working/Needs you/Done 场景；录屏三状态 |
| C04 | 保留 `ChatTurnFoldRow`，完成 turn 折叠 foldable rows；chevron/aria 已有 | 现有单测 + e2e 展开/收起；新 `chat-ui-concepts.spec.ts` 断言箭头/内容 before→after；录屏 |
| C05 | 保留 assistant/reasoning/tool rows；工具运行/完成/失败状态可见；按 ordinal 排序 | projection/store 单测；pane/e2e 展开 reasoning/tool；录屏展示 |
| C06 | `ChatFileRow` 默认折叠 + Edit/Added/Deleted/path/+N−M/chevron；展开 DiffBlock | 组件/pane 单测默认隐藏、点击显示、chevron/aria；e2e 展开/收起；截图 diff-expanded 对应状态 |
| C07 | 已完成 turn 聚合 `turn-diff` rollup；N files + totals；每文件展开；Show more | view-model/projection 单测多文件聚合与统计；pane 单测独立展开与 Show more；e2e；截图/录屏 |
| C08 | inline subagent 卡片 disclosure prompt/last/operation + state/time/tokens；保留 Open 全历史 | group/entry 组件单测；pane/e2e 展开/收起 + Open subagent view；录屏 |
| C09 | transcript task row（含 Stop）与 dock roster 共用 `work.tasks`；active/done 计数；Stop/Stop all 同步 | view-model 单测计数/stop key；pane 单测 row/dock 同步；e2e 单停/全停；录屏 |
| C10 | Queue header/count/meta；Steer / Send now / Delete / Edit；Busy 入队；空隐藏；paused 保留 | store/pane 单测队列事件/动作；e2e 入队+动作；真实录屏；冲突 B/J 确认后落地 |
| C11 | Request dock 卡片 + Allow once/Allow for session/Deny；决定后 dock receipt；卡片隐藏；question 保留 | pane/e2e 三种决定 + question；projection 更新；录屏三个决定 |
| C12 | view-model Activity 推导 + `ChatSessionHeader` pill/note；Bot sidebar Activity 独立 | view-model 单测状态优先级/监控文案；pane/e2e 状态流转；Bot e2e 验证 worker 不改变 Session pill；录屏 |
| C13 | 实时 Compacting live status；`ChatCompactionRow` 居中分隔行（auto/manual + pre→post）；失败 warning；`/compact` 输入路径 | projection/store/pane 单测；e2e 发送 `/compact`/事件；真实录屏 compact 成功/失败；确认 producer 缺口 |
| C14 | 解析真实 `ChatTurn.usage`（Codex used+window）；无数据不渲染；无假数字 | 单测 normalize（真实形状/缺 window/非法）与无 ring；e2e 有/无 usage；报告记录 Claude 等无 window 缺口 |
| C15 | Bot 容器保持不变：Bot header、Files、Worker strip、Bot Activity 面板；Worker API 与 Session task API 分离；容器 slot 上移 | 现有 bot.spec + 新 e2e 断言容器/ Session 分离；Worker strip Open/Stop 走 worker API；录屏 Bot 场景 |
| C16 | Worktree 容器保持不变：sidebar、tabs、Inspector Changes/Files/History；不进入 Session view-model；turn diff 仅在 transcript | WorkspaceSurface/Inspector 现有测试 + 新 e2e 断言 turn diff 与 Inspector Changes 分离；录屏 Worktree 容器 |
| C17 | Composer 纯输入；发送/入队沿用 host queue-if-active；附件/@/命令/权限选择器不回归；会话 composer 移除 Stop 主按钮 | 现有 composer/pane 单测 + chat.spec 附件/命令/mention；新 e2e 忙/闲发送；冲突 E 确认后落地 |
| C18 | 产品不实现原型顶栏/标注/场景切换；复用 tokens/design、dark/light、motion、2K | e2e 断言无 `概念标注`/`Session 对照`/场景 tabs；a11y/visual/wide 通过；2560 明暗截图 |

### 交互验收

| ID | 交互实现 | 测试/证据 |
|---|---|---|
| I01 | completed turn fold 点击切换 | 单测 + e2e 真实 click；录屏（箭头/内容 before→after） |
| I02 | edit diff card 点击切换 | 单测 + e2e 真实 click；录屏 + diff-expanded 截图 |
| I03 | turn diff rollup 单文件切换 | 单测 + e2e 点击每个文件 chevron，验证只展开对应 diff；录屏 |
| I04 | subagent 卡片展开/收起 | 单测 + e2e 点击；验证 prompt/last 可见与箭头；录屏 |
| I05 | transcript row Stop 单任务 | 单测 + e2e 点击 transcript row Stop，事件更新后 row/dock 同步 done/stopped、停止按钮消失；录屏 |
| I06 | dock Stop all | 单测 + e2e 点击 Stop all，全部活跃任务停止、summary 更新；录屏 |
| I07 | Allow once | 单测 + e2e 点击，turn 恢复/完成、dock receipt 出现、request 卡片消失；录屏 |
| I08 | Allow for session | 单测 + e2e 点击，请求决定为 `always`、receipt 出现、卡片消失；录屏 |
| I09 | Deny | 单测 + e2e 点击，请求决定为 `deny`、按现有语义 turn 结束/失败、receipt 出现；录屏 |
| I10 | Queue Steer | 单测 + e2e busy 状态下点击 Steer（harness chatSteer），验证 API/事件更新与队列移除；录屏 |
| I11 | Queue Send now | 单测 + e2e idle/paused 队列点击 Send now，验证新 turn/队列更新；录屏；冲突 B 确认后落地 |
| I12 | Queue Delete | 单测 + e2e 点击 Delete，队列及计数更新、附件恢复保持；录屏 |
| I13 | Composer 忙/闲发送 | 单测 + e2e busy 时 Enter 入队显示卡片、idle 创建新 turn；录屏 |
| I14 | Worktree ↔ Bot 切换 | 新 e2e 切换两种容器，断言同一 Session 概念渲染且 chrome 不混入；录屏；截图 |
| I15 | Worker strip Open/Stop | e2e Bot 场景点击 Worker strip Open/Stop，断言操作的是 worker API/独立 Session，不触发 Session background task stop；录屏 |
| I16 | Activity 状态流转 | view-model 单测 + e2e 事件驱动 Working→Waiting→Working→Idle 与 monitoring note；Bot sidebar 独立；录屏 |
| I17 | 2560×1440 / 窄屏 / 明暗 | e2e 2560 布局断言无溢出 + light/dark 截图；真实 Electron 2560 截图；现有 wide/visual 快照更新；录屏展示主题切换 |
| I18 | Compact 交互 | 单测 + e2e 发送 `/compact` → `context.compacting` → `context.compacted` 行；失败事件 → warning notice；录屏覆盖成功/失败 |

---

## 7. 自动化测试与证据生成计划

### 7.1 测试与命令（计划）

- 单测（`pnpm -C desktop/renderer test` 或项目现有 vitest 命令）：
  - 新增 `shared/chat/view-model.test.ts`
  - 扩展 `shared/chat/projection.test.ts`、`shared/chat/store.test.ts`
  - 扩展 `shared/session/chat/ChatSessionPane.test.tsx`、新增组件测试（diff card/rollup/compaction/context ring/queue/request receipt/subagent/turn status）
- 类型检查：`pnpm -C desktop/renderer typecheck`（或 `tsc --noEmit`）；`pnpm check:ui`
- e2e：
  - 新增 `desktop/renderer/e2e/chat-ui-concepts.spec.ts`（逐 ID 测试，用真实点击/键盘/textarea 输入，不调用内部函数改状态）
  - 运行现有 `chat.spec.ts`、`bot.spec.ts`、`wide.spec.ts`，以及受影响的 `multiclient.spec.ts`、`a11y.spec.ts`、`visual.spec.ts`
  - 若改 server（当前计划不改）：`cd server && go test ./...`；未改也运行相关 `go test ./internal/session/... ./internal/activity/...`
- 证据生成：
  - `desktop/renderer/e2e/chat-ui-concepts.spec.ts` 通过 Playwright attachment/测试钩子输出逐 ID 结果与截图到 `verification/chat-ui/screenshots/`（由测试脚本真实生成，不手写）。
  - 真实 Electron 录屏脚本输出 `verification/chat-ui/record-timeline.json`（真实步骤时间戳、ID、字幕、截图路径）。
  - `verification/chat-ui/build-coverage.mjs` 读取 Playwright JSON 结果 + timeline + 实际文件存在性，生成 `verification/chat-ui/coverage.json`（逐 ID：status/test/screenshot/videoTimestamp）；任何缺失/失败直接反映为 FAIL/缺证据。
  - 生成 `verification/chat-ui/report.md`：commit SHA、分支、命令原始摘要、逐 ID 表、ffprobe、缺口、修改测试说明。
  - 独立 reviewer 生成 `verification/chat-ui/review.md`，逐 ID 对照代码/测试/截图/抽帧视频；FAIL 修复后重跑。

### 7.2 真实 Electron 录屏方案（Step 3）

- 构建真实运行物：Go `icode-api` + `icodelet` 到 `desktop/runtime/bin/`，bridge 构建 `icode-bridge.mjs` 到同目录，`pnpm -C desktop/renderer build` 生成 `desktop/renderer/dist/`。
- 脚本（计划放 `verification/chat-ui/record.mjs`，可重跑）：使用 Playwright `_electron.launch` 启动 `desktop/`，设置隔离 `ICODE_PROFILE_DIR`（每次 clean 临时 profile）、固定 `ICODE_EMBEDDED_PORT`、`ICODE_EMBEDDED=1`、固定 seed、固定 locale/theme；使用真实 embedded API/host/bridge/session store/runtime。
- 确定性事件：在隔离 PATH 放**脚本化 harness 可执行文件**（例如实现真实 Claude/Codex adapter 协议的 fixture CLI，或 bridge test fixture 的扩展版），由真实 `icodelet` 检测并启动真实 `icode-bridge` → 真实 Session runtime 产生事件；通过真实 host API 创建 repo/worktree/session/bot/worker 与发送 prompts；**不在前端注入 DOM/store 状态**。驱动全部交互使用 Playwright 真实鼠标点击与键盘输入（`page.mouse`/`locator.click`/`fill`/`press`）。
- 录屏：脚本在隔离 display 上启动应用，用带 `x11grab`（`-draw_mouse 1`）与 `libx264`/`drawtext` 的 ffmpeg 录制真实窗口（至少 1920×1080，优先 2560×1440），中文 Microsoft YaHei/SimHei 烧录字幕，每一步字幕写明“概念 ID + 动作/结果”；脚本按时间线写出每步时间戳。产出 `verification/chat-ui/session-chat-walkthrough.mp4`、`ffprobe.txt`、`record-command.txt`、时间线 JSON 与 2560×1440 light/dark 关键截图。
- 覆盖要求：Worktree Working/Needs you/Done；Bot 容器与 Session 分离；turn fold、edit diff 展开、turn diff rollup 展开、subagent 展开、单任务 Stop、Stop all、三种 Request 决定 + receipt、Queue Steer/Send now/Delete、busy composer 入队、Compaction 行/失败、2560 布局/主题。
- 若 Electron 真实启动/隔离 profile/录屏工具在环境中遇到阻塞，会在 Step 3 明确报告阻塞与已完成尝试，不会用浏览器 harness 冒充。

---

## 8. 现有测试预计受影响的改动（需确认）

以下不是“回归”，而是原型/矩阵明确要求的行为或文案变化导致的测试更新：

1. `shared/chat/projection.test.ts`：request receipt 不再作为 transcript row；completed turn file row 改为 turn-diff；compaction row kind/字段改变。
2. `shared/session/chat/ChatSessionPane.test.tsx`：文件 diff 默认折叠；background dock 保留 done 任务；Queue `Send` → `Send now` 与 busy 下 Send now 禁用；Turn status line/Stop 位置；compaction row 类名/文案。
3. `desktop/renderer/e2e/chat.spec.ts`：background dock 在全部停止后显示 done roster 而非消失；transcript task row Stop；若有选择器变化同步更新。
4. `desktop/renderer/e2e/multiclient.spec.ts`：`Always allow` → `Allow for session`。
5. `desktop/renderer/e2e/visual.spec.ts` / `wide.spec.ts`：新增 Session header/row 后更新 Linux/Windows 快照；列宽保持现状。
6. `desktop/renderer/e2e/bot.spec.ts`：若 Session header 文案导致重复文本，会调整新 header 文案或测试作用域（优先用 Session 前缀避免改动旧断言）。

---

## 9. 等待确认的问题汇总

请回复“继续”并确认/修正以下决策；未特别回复时我将按**建议**执行：

1. A: dock 是否改为包含 done 任务的 roster（建议：是）。
2. B: Busy 时 `Send now` 是否接受禁用（建议：保留主机语义，busy 禁用、idle/paused 可用）；是否接受 paused queue 保留不清空（建议：是）。
3. C: receipt 移到 dock、`Always allow` 改为 `Allow for session`（建议：是）。
4. D: completed turn 统一用 turn-diff rollup，活动 turn 用折叠 edit diff card（建议：是）。
5. E: Stop 移到活动 turn 顶部状态行（建议）；若希望不动位置则保留 frontier。
6. F: subagent inline 展开 + 保留 Open（建议：是）。
7. G: 共享 Session header 放在 ChatSessionPane 内（Bot 多一行紧凑 Session header）（建议：是）；或提升到 Bot header 单行。
8. H/I/J: 同步更新旧文案/快照测试、保持 800px 2K 列、保留 paused queue（建议：是）。
9. 后端：本轮不改后端（建议：是）；compact 事件仅 Claude producer、usage window 仅 Codex 支持将作为明确缺口写入报告。
