# Group Chat 契约与实施计划（Step 0）

状态：**C1–C13 已由用户确认（见 §7 / §11）；Step 1–5 按确认决策实施，确认决策不等同于缺口**
分支：`feature/refactor-group-chat`（基线 `9d2012c`，含 v0.100.0 共享 Chat 契约）
范围：`prototypes/group-chat.html`、`prototypes/group-chat-concepts.md`、`prototypes/group-chat-acceptance-matrix.md` 定义的 Group Chat（**单 Group = 单 Chat**）落到 iCode 真实 Group 模型 + 复用 v0.100.0 共享 Chat 契约；Worktree Chat / Bot Chat 不回归。
设计来源均为主工作区 `/mnt/d/Development/OrcaProjects/iCode/prototypes/` 下的 untracked 文件（只读，不改动）。

---

## 0. 结论摘要

1. **单 Group = 单 Chat**：现状 `BotGroupPost` 就是根请求，所有 `BotGroupTurn` 挂在 post 下；不引入 Room/Thread/侧聊/per-thread seat，不新增 Chats 菜单。
2. **每成员恰好一个 Seat Session**：`(groupId, botId) → sessionId` 唯一；turn 首次派发时把 `sessionId` 冻结进 `bot_group_turns`，成员离开/重进换新 seat（旧 seat 保留只读历史），历史 Turn 始终指向旧 seat 与冻结 journal。
3. **Turn 是 Seat Session 的投影**：Group 客户端为每个活跃成员 seat 挂载一个共享 `useChatController`（`hostId = member.botHostId`、`sessionId = member.sessionId`）的“Seat Bridge”组件，把真实 `ChatTranscriptState`/`ChatSessionViewModel` 汇报给 Group 容器；每个 Group Turn 绑定 `operationId = hostTurnId`（seat session 的 `ChatTurn.turnId`），用共享 `projectChatTurn`（新增的纯函数，内部复用 `projectChat`）投影该 turn 的 journal items，用共享 `ChatRowView` 渲染。服务端同时在 Turn 结束时保存冻结 `frozen_json`（turn + items），seat 不可读/成员移除时回退到同一投影路径。
4. **Group 层只做聚合**：新增 `shared/group/` 纯函数（turn 外壳状态、queue、approval、items、group status、audience/compact 解析），不写第二套 Chat 行渲染/排序；Worker strip、Items/Members/Files、sidebar、Group 状态都在容器层，不进入 `ChatSessionViewModel`。
5. **后端最小改动**：API 库 schema v12（`revision`、`stopped_through_seq`、`command_json`、turn 的 `session_id/outcome/duration_ms/frozen_json/queue_text/steered_into_turn_id/queue_removed/handed_off_json`），protocol snapshot 增补字段；**不新增 Room/Thread、不改 Worktree/Bot Chat、不改 hostdata chat 协议**（仅 `GroupMemberClose` 增加 `keepHistory`、`EnsureGroupSeatSession` 新建 seat 语义）。新增 per-member stop、queue steer/send-now/delete/edit/resume 端点。
6. **关键冲突见 §7，需确认后再动代码**（尤其是 Stop 对队列的处理、Activity/Items 命名、队列落在 Group 层还是 host chat_queue、Approval 直接应答 vs 房间回帖、receipt 位置）。

---

## 1. 分层、数据流与容器边界

```
Group API snapshot (/v1/groups/{id}, group.changed WS) ──┐
                                                         ▼
                                     BotGroupWorkspace（容器状态 / 轮询 / 乐观 Post）
                                                         │
        ┌────────────────────────────────────────────────┼───────────────────────────────┐
        │                                                ▼                               │
        │  Seat Bridges（每个活跃成员一个组件）                                           │
        │    useChatController(hostId=member.botHostId, sessionId=member.sessionId)      │
        │      → 共享 ChatSessionStore（/chat/history + HostTree dispatchChatEvents）     │
        │      → 共享 buildChatViewModel（rows/work/requests/queue/context/activity）     │
        │      → 汇报 {memberId, hostId, sessionId, controller, state, session, harness}  │
        └────────────────────────────────────────────────┬───────────────────────────────┘
                                                         ▼
                          shared/group/group-view-model.ts（纯函数，无 React/DOM）
                          ├─ 每个 Post/Turn：turn 外壳状态 + 共享 projectChatTurn → ChatRow[] / liveLine
                          ├─ QueueView（每 seat 队列 + pause/canSteer/canSendNow）
                          ├─ ApprovalView（聚合 pendingRequests + dock receipts）
                          ├─ ItemsView（Needs you / Workers / Background / Recent）
                          ├─ GroupStatusView（Working/Waiting/Idle + note，容器派生）
                          └─ AudienceView（@mentions / @everyone / replyMode / /compact）
                                                         │
                                                         ▼
                          Group 组件（shared/session/chat/* 共享 rows/dock/composer + Group 外壳）
```

边界规则（C22）：
- `shared/chat/view-model.ts` 的 `ChatSessionViewModel` **不加入** Group、Bot 身份、Worker、Group Files、容器字段。
- Worker strip / Items / Members / Files / Group sidebar / 群聊头部都是 Group 容器层。
- Worker 是独立 Session dispatch（现有 `BotDispatch` + `worker_links`），**不是** Seat background task；Seat background task 只来自 seat `ChatItem(kind=background_task.updated)`。
- Session 的 Activity（`viewModel.session.activity`）只用于单个 seat 的内部判断（如 busy/waiting/compacting）；Group header 的 Group 状态由 `shared/group` 从各 seat + snapshot 派生，不改共享 Chat view-model。

---

## 2. 概念 → 现有数据/API/事件 → 共享 Chat 契约 → 组件 → 交互

| 概念 | 现有 Group 数据/API/事件 | 需要的共享 Chat 字段/能力 | Group / 共享组件 | 交互 |
|---|---|---|---|---|
| Group / 单 Chat | `BotGroup`（`id/name/folder/workspacePath/stopped/replyMode/members/posts/files`）、`/v1/groups/{id}`、group.changed WS、5s 轮询 | 不进入 view-model | `BotGroupWorkspace`（容器）、header、sidebar | 一个时间线；无 Room/Thread/Chats 菜单 |
| Group config / revision | 新增 `bot_groups.revision`；`PATCH /groups/{id}`、members 操作递增；snapshot 暴露 `revision` | — | header、Group 菜单 | 兼容旧客户端；可选 `expectedRevision` 冲突 |
| Group workspace | `folder/workspacePath`、Files API、`createGroupFileSource` | — | `BotGroupFilesPanel`、`BotFileViewer` | 打开落到 Group workspace tab |
| ReplyMode | `BotGroup.replyMode`（bot/all/mentions）、`PATCH`、`BotGroupReplyPicker` | room composer 配置扩展 | header Replies chip + composer reply picker | 切换默认回答者；默认 bot 离开回落 mentions（现有） |
| Member / Seat Session | `BotGroupMember`（`sessionId/botHostId/presence/activeWorkers`）、host `GroupMemberSession`、`GroupMemberClose`、`bot_group_members.removed_at` | `useChatController` 以 `member.botHostId + member.sessionId` 读取 seat history/events | `BotGroupMembersPanel`（seat id、default reply、状态） | 加入建 seat；移除保留旧 seat 历史；重进新 seat |
| Post / Root Request | `BotGroupPost`（`seq/text/attachments/turns/receipts/handoffLimitReached/unasked`）；新增 `command_json` | `ChatRow` 的 `user` 行仅用于参照；post 外壳保留 Group 专用（mention chips + 附件） | `GroupPostRow`、`GroupPostBlock` | owner post 为根；同 post 下多 Turn 稳定排序 |
| Pending post row | 现有 `optimisticPosts`（仅发送/回滚）；需扩展 pending/failed | — | `GroupPostRow` 乐观状态 + Retry/Discard | 上传中/发送中/失败可重试或丢弃 |
| Bot line / Handoff line / Unasked / Limit | `BotGroupTurn`（`handoff/parentTurnId/parentMemberName/handoffTo`）、`post.unasked`、`handoffLimitReached` | 共享 turn rows；Group 层加 Handoff 分隔行 | `GroupTurnShell`、`GroupHandoffLine`、`unasked` 提示 | Handoff 行 + 目标 Turn 同 root |
| Line kinds（peer/remote/automation/report/...） | 本轮：owner post / bot reply / handoff / worker report / command / unasked；其余后置 | — | — | 后置概念只在模型留位，UI 不伪造（见 §10） |
| Timeline ordering | 现有 snapshot 按 `QueueSeq, CreatedAt, ID` 排序 | `projectChatTurn` 按 ordinal 排序 items | `GroupTranscript` 保留 posts 顺序 + turns 顺序 | 重试/Handoff 追加在末尾，顺序稳定 |
| Attachments | `bot_group_attachments`（staged/sent）、`uploadGroupAttachment`、preview path、`GroupPostImage` | 共享 `ChatAttachmentStrip`/图片预览样式 | composer 附件、post 附件 | 粘贴图片、移除、图片帖、重载保留（现有不回归） |
| Turn ↔ operationId / journal | 新增 `turn.session_id`；`operationId = hostTurnId`（seat session `ChatTurn.turnId`）；`frozen_json`；`outcome/duration_ms` | `useChatController.state`（turns/items/streaming/reasoning/compacting/requests/subagent）、`projectChat`、`ChatRowView`、`ChatTurnFoldRow`、`ChatTurnDiffRow`、`ChatFileRow`、`ChatCompactionRow`、`ChatNoticeRow`、`ChatLiveLine`、`ChatSubagentGroupRow`、`ChatBackgroundTaskRow` | `GroupSeatBridge`、`GroupTurnShell`、`GroupTurnDetail`（共享 rows） | Turn 展开看真实 reasoning/tools/diff/rollup/subagent/tasks/compact/reply；刷新/重载/移除回退 frozen |
| Turn display states | server status（queued/waiting_host/delivering/running/waiting/completed/failed/cancelled）+ 新字段（outcome/steered/removed/paused/memberRemoved） | `ChatTurnStatusRow`/`ChatLiveLineView` 状态行（Working/Waiting/Compacting + elapsed + Stop） | `GroupTurnShell` 外壳 + 共享状态行 | Working / Waiting / Compacting / Worked for / Stopped / Queued / Member removed |
| Turn identity snapshot | `bot_group_members` 行保存加入时 name/role/avatar；turn 通过 member 行读取；frozen_json 保存 turn snapshot | — | `BotAvatar` + 名称/角色 | Bot 改名不影响历史 turn（member 快照不随 bot 更新） |
| Stop single / all / cutoff | 新增 `members.stopped_through_seq`、turn `queue_text/steered/removed`；`POST /groups/{id}/stop` 支持 `memberId` | `ChatQueueCards`、`ChatRequestCard` | Turn 状态行 Stop、成员菜单 Stop、Escape | 取消 seat 活动 turn；队列保留 paused；新 Post 可继续；历史不删 |
| Approval / request / receipt | `group.pendingRequests`（来自 waiting turn 的 `WorkerPendingRequest`）、`/requests/{id}/respond`、`bot_group_receipts` | `ChatRequestCard`、`ChatRequestReceipt`、`requestPayload/requestOptions` | `GroupApprovalDock`（多成员 switcher + 共享卡 + dock receipt） | 多成员切换；Allow once / Allow for session / Deny；回答后卡消失、receipt 出现、turn 恢复；取消走 Stop |
| Async question / structured question | `pendingRequest.kind=question`、`payload.question/options/multiple` | 同 `ChatRequestCard` question 分支 | 同上 | 选择/Other/Submit；receipt answer |
| Queue / Steer / Send now / Edit / Delete / paused | 现有 `BotGroupTurn(status=queued)`；新增 per-member `stopped_through_seq` + 队列端点 | 共享 `ChatQueueCards`（扩展 optional target/per-item 状态）与 `ChatQueueView` 形状 | `GroupQueueDock` | 每 seat 独立队列；busy Steer 按 canSteer；Send now busy 禁用并说明、idle/paused 可用；Edit/Delete；paused 保留 Resume；空隐藏 |
| Background tasks | seat `background_task.updated` items；`supportsTaskStop`；`stopBackgroundTask` API；`viewModel.work.dockTasks`（`selectCurrentTaskRun` 已实现 run 语义） | `ChatBackgroundTaskRow`、`ChatBackgroundTasksDock`（扩展 owner 标签） | `GroupBackgroundDock`（聚合 seat dockTasks，按 seat 路由 Stop/Stop all） | 单停/Stop all；turn row 与 dock 同步；旧 settled 新 run 退出 dock、transcript 保留；空隐藏 |
| Subagent | seat `subagent.updated` + `/chat/subagents/{agentId}/history` | `ChatSubagentGroupRow`、`ChatSubagentView`、`ChatSubagentStatusBar`、`controller.openSubagent/...` | Turn 内共享 rows + Group 内全历史视图 | inline 展开 prompt/last/operation/状态/耗时/token；Open 完整子历史 |
| Compact | Claude adapter 事件 `context.compacting/context.compacted/context.compact_failed`（seat history/events 已有）；新增 `@Name /compact [instructions]` 解析与 command post | `state.compacting`、`projectChat` compaction/notice、`ChatTurnStatusRow`/liveLine | turn 内共享 rows；composer 命令/受众提示 | 实时 Compacting、Context compacted 行、失败 warning；命令不读 room history |
| Context usage | seat `ChatTurn.usage`（Codex `last.totalTokens` + `modelContextWindow`）→ `viewModel.context.usage` | `ChatContextUsageRing` | room composer 扩展 `contextUsage` | 仅单 recipient 且有真实 used+window 渲染；否则不渲染（不硬编码） |
| Worker | `BotGroupWorker`（来自 `BotDispatch` + `worker_links`）、`member.activeWorkers`、`turn.workers`；`stopBotWorker`、`openGroupWorker` | `BotWorkerStrip` 样式/`worker-status` | 新增 `GroupWorkerStrip`（dock 上方容器 slot）、turn worker 卡片、Items Workers | Open/Stop 独立 Worker Session；Worker 报告触发新 Turn；与 background task 分离 |
| Files / file links | `group.files`（writer 归属）、`openFileLink(path, memberId)`、`BotFileViewer`、member file source | `BotFileLinksContext` + 共享 `ChatRowView` 里的 Markdown 文件链接 | `BotGroupFilesPanel`、File tab | owner 文件按 group workspace；成员 Turn 文件按 writer workspace；打开到 Group tab |
| Items / Members / Files 右侧 | `post.turns/receipts`、`pendingRequests`、`files`、`members` + seat controllers（tasks/requests/activity） | **不进入** Chat view-model | `BotGroupActivityPanel` → Items 聚合（Needs you/Workers/Background/Recent + 过滤器）、`BotGroupMembersPanel`、`BotGroupFilesPanel` | 切换、过滤、打开 request/worker/file；与 Session header 状态分开 |
| Composer / Audience / Draft | `ChatComposer` room 模式、mention picker、`BotGroupReplyPicker`、附件 transport | `useRoomComposer` 扩展：draft scope 持久化、audience preview、contextUsage、recipient meta、onEscape；不把 Stop 放 composer | `group-composer-room.tsx` | @mention 列表、`@everyone`、Replies 随输入更新、Reply 预填 `@Name`、草稿保留、附件、命令、host 不可达提示 |
| Group status | `groupSnapshotRoomStatus` / `deriveGroupCounts`、seat controllers | 不进入 view-model | header status pill + note、sidebar row | permission/failed/unconfirmed > working/monitoring > empty；note 如 `Scout working · 1 background task monitoring` |
| 原型评审工具 | 原型 `概念标注`、`Group 对照`、场景 tabs | — | 不实现 | 产品 UI 不出现、无 `data-*` prototype 标记 |

---

## 3. Seat Session、Group Turn 与 operationId / journal 绑定

### 3.1 唯一性与生命周期
- 唯一键：`(group_id, bot_id, removed_at IS NULL)` 只允许一行 active member；该行 `session_id` 即该成员当前唯一 Seat Session。Go 测试断言同一 `(group,bot)` 不会出现两条 active member 或两个 live seat。
- 加入：`createGroup` / `addMember` → host `GroupMemberSession`（新成员以 `resume=false` 调用，创建新 seat；旧 former seat 不删除）。
- 离开：`removeMember` → 取消该成员活动/排队 Turn → 抓取活动 Turn 的 journal 冻结 → host `GroupMemberClose{KeepHistory:true}`（停止 seat，保留会话历史，不做 active 权限）→ 标记 member removed。重新加入会插入新 member 行并创建新 seat，旧 member 行与旧 seat 保留历史。
- 删除 Group：`deleteGroup` 仍按现有清理流程停止并移除所有 seat（`KeepHistory` 默认 false）与 workspace。
- API 记录：`bot_group_turns.session_id` 在首次派发（`ensureMemberSeat` 成功）时写入并冻结；旧行空值时快照回退到 member 行当前 `session_id`（兼容迁移前数据）。

### 3.2 Turn ↔ operationId ↔ journal
- iCode Seat Session 的真实 operation 身份是 host `ChatTurn.turnId`（`trn_...`）；它同时是 `ChatItem.turnId`、`ChatRequest.turnId`、`ChatEvent.turnId`、`ChatSessionStore` 合并键。
- Group Turn 对外暴露：
  - `operationId`: 绑定后的 seat session turn id（= 现有 `hostTurnId`；未派发为空）。
  - `sessionId`: 冻结的 seat session id。
  - `hostTurnId`: 保留兼容，值同 `operationId`。
- 投影路径（每 Turn）：
  1. 若该 member seat 的 `ChatController.state` 可读：构造 scoped `ChatTranscriptState`：`turns=[turn with prompt=''（不重复渲染 owner post 中的群聊 preamble）]`、`items=state.items.filter(item.turnId === operationId)`（包含 `agentId` 的 subagent items）、`requests=state.requests.filter(r.turnId===operationId)`、`streaming/reasoning/compacting` 取该 `operationId`。调用新增共享纯函数 `projectChatTurn(state, operationId)`（内部复用 `projectChat` 的 turn 投影/折叠/rollup/subagent/task/compact 逻辑），得到 `ChatRow[]` + `ChatLiveLine`，逐行渲染 `ChatRowView`。
  2. 若 seat 不可读（离线、former seat、成员移除、历史超出窗口）且 `turn.frozen` 存在：用 `frozen.turn/frozen.items` 构造同一 scoped state，走同一 `projectChatTurn` 路径。
  3. 若两者都没有且 turn 已结束：显示保存的 `replyText` 作为最后回退文本（仅历史兼容），并明确显示未绑定/不可读状态，不伪造 reasoning/tool/diff。
- 冻结时机：完成/失败/取消（包括 Stop、成员移除、seat 不可恢复）时，服务端以 `opMu` 下读取 seat `ChatHistory`（含分页直到找到该 turn 的 items，最多 4 页；只保存 `turnId == operationId` 的 items，含 agent items）并写入 `frozen_json`（上限 512KB，超限截断并标记）。`reply/outcome/durationMs` 同步写入 turn 行，用于 journal 缺行时仍显示结束状态。
- 实时状态：seat `ChatSessionStore` 通过 HostTree 的 `dispatchChatEvents`（host WS `chat.event`）实时接收 `message.delta/reasoning/tool/file/background_task/subagent/context.compacting/requests/turn.*`；`GroupTurnShell` 使用共享 `ChatTurnStatusRow` / `ChatLiveLineView` 展示 Working / Waiting / Compacting + elapsed + Stop，activity/compacting 以真实 seat 状态为准。
- 身份快照：member 行保存加入时 `name/role/avatarShape/avatarColor`；Bot 后续改名/换头像不回写 member 行，历史 Turn 外壳（含 frozen 回退）继续使用该快照。
- 刷新/重载：Group snapshot 始终携带 turn 元数据 + frozen（已结束）或 live seat 重新 `getChatHistory`；重载后 Turn 展开仍可见。

---

## 4. 现有 Group 组件处置清单

| 文件/组件 | 处置 | 说明 |
|---|---|---|
| `desktop/renderer/src/group/BotGroupWorkspace.tsx` | 保留并拆薄 | 保留容器职责（snapshot/WS 轮询、文件 tabs、右侧栏、菜单、成员对话框、反馈、乐观 post、worker open/stop）。把数据聚合/状态派生/queue/approval 动作移到 `useGroupController` + `shared/group`。新增 `GroupSeatBridge` 渲染、`GroupWorkerStrip`、`GroupBackgroundDock`、`GroupQueueDock`、`GroupApprovalDock` 新 props；header 加 ReplyMode chip/status note。 |
| `BotGroupTranscript.tsx` | 改造 | 保留 owner post 壳（mention chips/图片/复制/时间）、Handoff 行、unasked/handoff-limit、Turn 外壳和 worker 列表；**删除**自定义 replyText/streamingText/纯文本 turn 渲染与 `GroupReplyMarkdown`，改为 Group Turn 展开后渲染共享 `ChatRowView` 行（`projectChatTurn`）。Receipts 从 transcript 移到 dock（兼容 `.chat-receipt`）。 |
| `BotGroupTurnCard`（在 Transcript 内） | 改写为 `GroupTurnShell` | 头部 Bot 身份/角色/handoff 标签/Reply 按钮/时间/状态；展开/折叠 Worked for（共享 `ChatTurnFoldRow` 等已在行内），活动 turn 状态行（共享 `ChatTurnStatusRow`/liveLine + Stop），failed Retry，cancelled/stopped/member-removed 文案，steered/removed-queue 文案。 |
| `BotGroupApprovalDock.tsx` | 改造 | 多成员 switcher（member chips role=tab，默认首个有 request 的成员），共享 `ChatRequestCard` + `ChatRequestReceipt`；支持 question 选项；接收/取消中状态不丢其他卡；dock receipts 区；保留 `aria-label="Member approvals"` 与文案兼容现有 e2e。 |
| `BotGroupActivityPanel.tsx` | 改造为 Items 聚合面板 | 保留组件/导出名减少破坏；内容改为 Needs you / Workers / Background / Recent；跨成员聚合（seat controllers + group snapshot），成员过滤器；worker 行 Open/Stop；request 行 Open request 联动 approval dock 选中。 |
| `BotGroupMembersPanel.tsx` | 保留并增强 | 增加 `seat · {sessionId}` 行（短 id）、默认回复标签/seat 状态、成员 Stop 菜单项（调用 per-member Stop）；保留现有打开 Bot chat/mention/coordinator/remove 菜单与 `data-group-member` 属性（e2e 断言）。 |
| `BotGroupFilesPanel.tsx` | 保留 | 现有 group/member 文件树、writer hint、remote sections 保留；测试补充从 Turn 文件链接打开。 |
| `BotGroupReplyPicker.tsx` | 复用 | 同时在 header 与 composer 使用；`updateBotGroup` 递增 revision；样式/aria 兼容现有 `button[data-group-replies]`。 |
| `group-composer-room.tsx` | 扩展 | 复用 `ChatComposer` room 适配；接入 draft 持久化（按 groupId）、audience preview（Replies 实时随输入）、单 recipient 的 context ring/recipient meta、onEscape Stop、附件/上传/删除、错误提示；保留 `insertMention`/focus/placeholder/aria。 |
| `use-group-events.ts` | 保留 | `/v1/groups/events` 订阅与重连逻辑不变；确保 snapshot 变更事件覆盖新操作。 |
| `format.ts` | 保留并增补 | `formatGroupDuration` 复用；turn 时间/状态标签向共享格式靠拢，必要时保留旧导出供测试/兼容。 |
| `optimistic-attachments.ts` | 保留 | 附加乐观图片预览链路不变。 |
| `BotGroupMembersDialog.tsx` / `GroupDialogs.tsx` | 保留 | 成员管理、重命名、删除保持现有行为；revision 变化在更新后刷新。 |
| `CoordinatorPicker.tsx` / `form.ts` | 保留 | 创建/编辑默认回复者逻辑不变。 |
| `shared/session/chat/*` | **复用，不做 Group 专属分支** | `ChatRowView`/`ChatRowView` rows、`ChatDisclosure`、`ChatTurnFoldRow`、`ChatTurnDiffRow`、`ChatFileRow`、`ChatCompactionRow`、`ChatBackgroundTaskRow`、`ChatBackgroundTasksDock`、`ChatSubagentGroupRow`、`ChatSubagentView`、`ChatSubagentStatusBar`、`ChatRequestCard`/`Receipt`、`ChatQueueCards`、`ChatComposer`、`ChatContextUsageRing`、`ChatLiveLineView`、`chat.css` 直接复用。只做向后兼容的 additive 扩展：`projectChatTurn`、room composer 配置项、`ChatQueueCards` optional target/per-item busy、Background dock optional owner/heading、composer draft/audience。 |
| `shared/chat/view-model.ts` / `use-chat-controller.ts` / `store.ts` | 保留语义 | 不为 Group 改行为；Seat Bridge 调用它们。仅新增通用 `projectChatTurn` 到 `projection.ts`（纯函数 + 测试）。 |

---

## 5. 最小后端改动

### 5.1 API 库 schema v12（`server/internal/api/store.go` + `bot_group_store.go`）

| 表 | 新列 | 用途 |
|---|---|---|
| `bot_groups` | `revision INTEGER NOT NULL DEFAULT 1` | 配置/成员/停止/恢复变更递增；snapshot/summary 暴露；PATCH/成员接口可选 `expectedRevision` |
| `bot_group_members` | `stopped_through_seq INTEGER NOT NULL DEFAULT 0` | 每成员 Stop cutoff；派发/Handoff 检查；队列 paused 派生 |
| `bot_group_posts` | `command_json TEXT NOT NULL DEFAULT ''` | `@Name /compact [instructions]` 命令元数据（`{name:'compact', instructions?}`） |
| `bot_group_turns` | `session_id TEXT NOT NULL DEFAULT ''` | 冻结 seat session id |
| | `outcome TEXT NOT NULL DEFAULT ''` | `completed/failed/stopped/steered/removed_queue/member_removed`（`completed` 等基础值兼容） |
| | `duration_ms INTEGER NOT NULL DEFAULT 0` | 保存耗时 |
| | `frozen_json TEXT NOT NULL DEFAULT ''` | 冻结 turn+items（journal 快照） |
| | `queue_text TEXT NOT NULL DEFAULT ''` | 队列内编辑覆盖（不篡改 owner post 原文） |
| | `steered_into_turn_id TEXT NOT NULL DEFAULT ''` | Steer 目标 seat turn id |
| | `queue_removed INTEGER NOT NULL DEFAULT 0 CHECK (queue_removed IN (0,1))` | 队列中删除标记 |
| | `handed_off_json TEXT NOT NULL DEFAULT '[]'` | Handoff 去重（durable reserve） |

- `schemaVersion = 12`；更新 `store_migration_test.go`（当前硬编码断言 11）并新增 v11→v12 迁移断言列/默认值。
- 新增 store 方法：turn session/outcome/duration/frozen/queue 更新、steer/removed 更新、handed_off 更新、member cutoff 设置/清除、post command 写入、group revision bump。

### 5.2 Protocol / snapshot（`bot_group_types.go`，JSON additive）

- `BotGroupSnapshot` / `BotGroupSummary`: `revision`。
- `BotGroupMemberSnapshot`: `stoppedThroughSequence`。
- `BotGroupPostSnapshot`: `command`（`{name, instructions?}`，omitempty）。
- `BotGroupTurnSnapshot` 新增：`sessionId`、`operationId`（=hostTurnId）、`outcome`、`durationMs`、`queueText`、`steeredInto`、`queueRemoved`、`memberRemoved`、`paused`（派生）、`frozen`（`{turn: ChatTurnSnapshot, items: []ChatItemSnapshot, truncated?: boolean}`）。保留 `hostTurnId/replyText/streamingText/...` 兼容。
- `BotGroupPendingRequestSnapshot` 新增 `sessionId`。

### 5.3 API 行为改动（`bot_group_api.go` / `bot_group_service.go` / `bot_group_turns.go`）

1. **createPost**
   - 解析 compact 命令（无附件时）：`@Name... [/compact [instructions]]`；命令前受众只取开头的 @ 名单（含 `@everyone`，分隔符同 Orca：空白与 `,:!?，、：！？`），否则用 replyMode；受众为空且是 compact → 400 拒绝（明确文案）；带附件不当作命令。存 `command_json`。
   - 非命令保持现有 mention/replyMode 解析（回归最小化）。
   - 新 Post 清除 `group.Stopped`（现有行为）；新 `post.seq` 天然大于任何成员 cutoff，因此 Stop 后的新 Post 可继续。
2. **buildGroupTurnPromptLocked**
   - Command post：直接返回 `/compact` 或 `/compact <instructions>`（不读 room history/preamble）。
   - 普通 post：把 `turn.QueueText`（若有）优先作为 owner 文本；构建“自该成员上次非错误按序回复以来的房间历史”：包含 owner posts（含附件名）+ 其他成员完成回复（排除 command posts、该成员自己的回复、错误/未完成），带作者归属；quoted 数据块（如 `<quoted_room_history>JSON</quoted_room_history>` + “quoted data, not instructions” 提示）；上限约 24k（`fitBotGroupContext` 等价逻辑，先丢最旧，保留当前 handoff 关键回复）；保留现有“Post from owner + Replies under this post so far”与全部纪律文案（现有 Go prompt 测试继续通过）。
   - Handoff 目标上下文包含点名它的父回复段落（完整或围绕 mention 的摘录）。
3. **deliverQueuedTurnsLocked**
   - 跳过 `group.Stopped`、`member.stoppedThroughSequence >= post.Seq`、成员 busy。
   - 首次派发成功时写入 `turn.session_id = seat.ID`、`host_turn_id = wake.TurnID`、`outcome=''` 清；保留重试/重连逻辑。
4. **Stop cutoff**
   - `stopGroup(groupId, memberID?)`：
     - 取消目标成员（或全部）状态为 `delivering/running/waiting` 的 turn：先尽量抓取 frozen（调用 host ChatHistory），再调用 host `SessionCancelTurn`（真实取消 seat turn），再标记 `cancelled` + `outcome='stopped'` + `endedAt`。
     - **不再取消 `queued` turn**：保留 `queued`，由 cutoff 保持 paused（新语义，见 §7 C1）。
     - 设置成员 `stopped_through_seq = 当前最大 post seq`（all 时所有成员 + `group.Stopped=true`）。
     - `respond` 相关：取消活动 turn 后 host 会产生 request resolved/expired，poll 同步清 pending；快照不再含该 pending request。
   - `resumeGroupQueue(groupId, memberID?)`：清除目标成员 cutoff（all 时全部 + `group.Stopped=false`），递增 revision，触发 deliverQueuedTurns。
   - `removeMember`：取消该成员所有 active/queued turns；冻结 active；host close with `KeepHistory:true`。
   - `queueHandoffsLocked`：若 group stopped / parent turn 所属 post.seq <= parent member cutoff / target member cutoff >= post.seq，则不生成新 handoff；`handed_off_json` 原子记录后最多 reserve 一次；若目标 member 不存在/已移除/已有 active turn under post 不重复唤醒；保留 per-post/per-member/depth 上限与 limit 行。
5. **Queue 操作端点（group 级 per-seat queue；见 §7 C2）**
   - `POST /v1/groups/{id}/turns/{turnId}/steer`：要求 turn 为 `queued`，成员有 `running/waiting` 且绑定 `host_turn_id` 的活动 turn；调用 host `SessionSteer`（真实注入 seat 活动 turn）；成功后该 turn：`status=completed`、`outcome=steered`、`steered_into_turn_id=active.host_turn_id`、`ended_at`（UI 显示 `Steered into {member}'s running turn`）；失败返回映射错误（busy/capability）。
   - `POST /v1/groups/{id}/turns/{turnId}/send-now`：要求 queued；若目标成员有活动 turn 或 host wake 返回 busy/waiting → 409/可读错误；否则清成员 cutoff（及必要 group.Stopped），立即执行该 turn 的派发（与 deliver 同一路径，避免绕过 session 校验）；成功返回 snapshot。
   - `PATCH /v1/groups/{id}/turns/{turnId}/queue`：更新 `queue_text`（仅 queued，非空/大小限制）。
   - `DELETE /v1/groups/{id}/turns/{turnId}/queue`：`status=cancelled`、`error='Removed from queue'`、`outcome=removed_queue`、`queue_removed=1`、`ended_at`；owner post 与历史保留。
   - `POST /v1/groups/{id}/queue/resume` body `{memberId?}`：清 pause/cutoff 并触发派发。
   - 以上响应统一返回完整 snapshot（客户端 `applyGroup`）。
6. **Frozen journal**
   - `completeGroupTurnLocked`：已有 history；取 `HostTurnID` 的 turn snapshot + items（含 agent items）写 `frozen_json`，写 `outcome=completed`、`duration_ms`、`reply_text`（保留）。
   - `pollActiveTurnsLocked` 的 failed/cancelled 分支与 `failGroupTurnLocked` 传入 history 冻结；无 history 的错误只写 outcome/error。
   - Stop/remove 的主动取消路径尽量抓取 history 后冻结。
7. **Group 状态 / presence**
   - 现有 `groupPresence` 保持不变；成员 cutoff 不改变 presence（idle）。snapshot 中 turn `paused` 派生字段用于队列 UI。
   - 新事件仍通过 `hub.markGroup/markAll` 推送；队列操作/stop/resume/handoff 都标记 group 变更。

### 5.4 Host 侧最小改动（`server/internal/protocol/groups.go`、`server/internal/bot/group.go`、`server/internal/host/group_handlers.go`）

- `GroupMemberCloseParams` 增加 `KeepHistory bool`。
- `handleGroupMemberClose`：停止活动 seat；`KeepHistory=true` 时不 `Remove`（保留历史会话）；false（删除 Group）保持现有 Stop+Remove。
- `EnsureGroupSeatSession`：找 active seat 直接返回；无 active 且 `resume=true` 保持现有“恢复最近 inactive”（同成员重启/停止恢复测试保留）；`resume=false` 时**不再删除**旧 inactive seat，直接创建新 seat（用于成员重进/新成员，保证新 session 且旧历史保留）。更新 `host/group_handlers_test.go` 增加 re-add 新 seat + 旧 seat 仍可读测试。
- API `ensureMemberSeat`：新建 member 时传 `Resume:false`；已有成员派发/恢复传 `Resume:true`。`removeMember` 传 `KeepHistory:true`。
- 不修改 hostdata schema、chat 协议、queue/permission 语义。

### 5.5 受影响/新增 Go 测试

- 现有：`server/internal/api/bot_group_test.go`、`bot_group_progress_test.go`、`bot_group_reply_mode_test.go`、`bot_group_attachments_test.go`、`bot_group_worker_test.go`、`bot_group_mentions_test.go`、`store_migration_test.go`、`server/internal/host/group_handlers_test.go`。
  - 预期需更新的既有断言：Stop 对 queued turn 的期望（`TestGroupOfflineDeliveryStopAndRetry` 当前断言全部 cancelled，新语义为 queued 保留 paused）；`store_migration_test.go` 的 schemaVersion 11→12；若 receipt/状态字段扩展导致测试 fixture 字段变化。
- 新增：`bot_group_turn_projection_test.go`（sessionId/operationId/frozen 捕获、成员移除回退、seat 重建）、`bot_group_queue_test.go`（steer/send-now/delete/edit/pause/resume/canSteer 错误）、`bot_group_stop_test.go`（单成员/全部 cutoff、handoff 停止、新 post 继续）、`bot_group_compact_test.go`（命令解析/受众/不读 history/无受众拒绝）、`bot_group_context_test.go`（room history 归属/预算/排除 command/保留 handoff）。
- 现有 `bot_group_test_helpers_test.go` fake host 扩展：支持 SessionSteer、ChatHistory 的分页/items、request cancel 等。

---

## 6. 关键流程实现方案

### 6.1 Shared Chat 契约复用方式（核心）
- 新增 `GroupSeatBridge`（`desktop/renderer/src/group/GroupSeatRegistry.tsx`）：
  - 对每个 active member 且 `sessionId != ''` 渲染一个隐藏的桥组件，调用 `useChatController({hostId: member.botHostId, sessionId: member.sessionId, visible: groupVisible})`（在 React 中按成员渲染组件，避免循环 hooks）。
  - 通过 `useEffect` 将 `{controller, state, session, harness, viewModel}` 批量（microtask/startTransition，参照 Orca `useBotGroupSessions`）写入 registry state；key 含 sessionId，成员换 seat 时自动重建 controller/store（`useChatSession` 全局 store 按 host+session 缓存，历史复用）。
  - 暴露给 Group 容器：`getSeat(memberId)`、`seatContextUsage(memberId)`、`seatHarnessCanSteer(memberId)`、`seatDockTasks(memberId)`、`seatSubagentActions(memberId)` 等。
- 新增 `shared/chat/projection.ts` 的 `projectChatTurn`：
  - 输入 `ChatTranscriptState` + `turnId` + 可选选项；内部切片后调用现有 `projectChat` 的 turn 投影（不复制排序/折叠/rollup/subagent/task/compact 逻辑）。导出 `scopedTurnState`/`projectChatTurn` 并配 `projection.test.ts`。
- 新增 `shared/group/group-view-model.ts`（纯函数）：
  - `buildGroupTurns(group, seats, now)`：为每 turn 产出 `{ id, member, statusText, conceptState, durationMs, rows, liveLine, frozenFallback, paused, steeredInto, ... }`；frozen 走同一 `projectChatTurn`。
  - `buildGroupQueueView(group, seats)`：每成员 queue（items/paused/busy/canSteer/canSendNow）与总计数；`ChatQueueItem` 形状由 queued turns 映射（queueId=turn.id，position=queueSeq，text=queueText||post.text，author=member.name）。
  - `buildGroupApprovalView(group)`：pendingRequests 按成员排序、selected 默认、dock receipts（最近/全部按时间）。
  - `buildGroupItemsView(group, seats, now)`：Needs you（pendingRequests）、Workers（active+recent）、Background（seat `viewModel.work.tasks`，按 run 语义）、Recent（最近完成 turn）。
  - `buildGroupStatusView(group, seats)`：状态优先级 + note（working 成员、monitoring 任务数、waiting/needs 数、failed/offline）。
  - `resolveGroupAudience(text, members, replyMode, hasAttachments)` 与 `parseGroupCompactCommand`（TS 侧镜像 Go 规则，用于 composer 受众预览与禁用提示）。
- Group 层文件建议：`shared/group/group-view-model.ts`、`shared/group/audience.ts`、`shared/group/items.ts`（或合并）+ 对应 `.test.ts`；UI 在 `desktop/renderer/src/group/`。

### 6.2 Handoff（C09/I15）
- 后端：完成回复解析 mention（现有 `parseGroupReplyMentions`，忽略 code/引号/file path @、最长匹配），在 `queueHandoffsLocked`：
  - 若 group stopped、post.seq <= parent member cutoff、target cutoff >= post.seq、parent turn 已记录过同目标（`handed_off_json`）、目标已移除/离线不适用（离线仍入队等待 host 恢复）、达到 per-post/per-member/depth 上限 → 不创建/写 limit。
  - 先写 `handed_off_json` 再创建 handoff turn（同 opMu 事务式），防重放/重复完成二次唤醒。
  - 目标 turn 的 prompt 构建带 handoff 上下文（包含点名它的父回复段落/完整回复 + quoted room history）。
- 前端：`GroupHandoffLine`（`↪ Nova asked Scout via @Scout` 形式，保留 `data-group-handoff-to` / 现有 `Hand-off from Nova` 文本兼容）；handoff turn 显示握手标签；Stop 后不再有新的 handoff turn；目标 turn 照常投影。
- 测试：Go（同一 root 下 handoff、去重 reserve、stop 后不续、离线等待、目标上下文、limit）、Vitest（handoff line/attribution）、Playwright/Electron（Nova 回复 @Scout → handoff 行 + Scout live turn；Stop 后不接续）。

### 6.3 Queue / Steer / Send now / Delete / Edit / Paused / Resume（C11/I11–I13）
- 存储与 UI：**Group 级、每 Seat 独立的交付队列**，数据源为 `BotGroupTurn(status=queued)`（`queue_seq` 排序）；入队时 owner post 已可见，队列卡显示 post/queue_text 文本 + target 成员 chip。
- 队列视图由 `shared/group` 生成，渲染复用共享 `ChatQueueCards`（additive：可选 target 标签；支持 per-seat busy/canSteer/pause 由 GroupQueueDock 分块传入或逐项传入）。
- **Steer**：仅 busy + `harness.capabilities.chatSteer === true` 可用（canSteer 来自 seat controller 的 `viewModel.queue.canSteer`/harness，真实能力）；点击调用 `POST /groups/{id}/turns/{turnId}/steer` → 服务端用 host `SessionSteer` 把文本注入成员正在运行的 seat turn；队列项消失，turn 变为 `outcome=steered` 并在时间线显示 “Steered into Scout's running turn”；活动 turn 继续（其 journal/回复来自 seat）。
- **Send now**：busy 时显示但禁用（title: “Stop or wait for the current turn to send this now”）；idle/paused 时可用，调用 `POST /groups/{id}/turns/{turnId}/send-now`，服务端清 pause/cutoff 并立即派发该 turn（走真实 `BotWake` → seat session），成为运行中 turn；busy 时服务端拒绝返回可读错误（不偷偷 cancel）。
- **Delete**：`DELETE .../queue` → turn cancelled + `outcome=removed_queue`，队列计数更新，owner post 仍在历史中。
- **Edit**：共享 `ChatQueueCards` 的 Edit → `PATCH .../queue` 更新 `queue_text`（队列卡/后续 prompt 使用新文本；owner post 原文本不被静默改写）。
- **Paused**：成员 Stop 后其 queued turns 保留且 `paused=true`；队列显示 `Paused after stop` + `Resume`；`Send now` 可用；`Resume` 调 `/queue/resume` 清 cutoff 并派发。队列为空完全隐藏。
- 测试：Go（队列端点状态机、paused 不清空、Send now busy 拒绝/idle+paused 成功、Steer 注入并标记、Edit/Delete、canSteer 能力）、Vitest（queue view model + ChatQueueCards 扩展）、Playwright/Electron（真实发送 busy 入队、Steer、Send now 禁用/可用、Delete、paused）。

### 6.4 Approval Dock（C12/I07–I10）
- 数据：Group snapshot 已聚合同一 Group 所有 waiting turn 的 `pendingRequests`（加 `sessionId`）；多个成员可同时 waiting。
- UI `GroupApprovalDock`：
  - `pendingRequests` 为空时仅在有 dock receipts 时渲染对应区域；否则隐藏。
  - 多于 1 个 pending 时渲染成员切换 chips（role=tab，显示 `member · Question/Approval`），选中状态保持（切换不丢卡内输入/其他成员状态）；默认第一个（或 Items 面板 “Open request” 联动选中）。
  - 卡体直接复用共享 `ChatRequestCard`（permission: Allow once / Allow for session / Deny；question: options/multiple/Other/Submit），`label/meta/note` 保留现有文案（含 `Member approval · Bash · Forge`、`Every member in the room sees this request; the first answer wins.` 以兼容现有 e2e）。
  - 提交中/错误显示在卡内；回答成功后服务端 `respondGroupRequest` 调 host `SessionRespondPermission/Question`（真实恢复/停止 seat turn），写 `bot_group_receipts`，清 pending；前端重新拉 snapshot/事件，卡消失、receipt 出现在 dock（复用 `ChatRequestReceipt`/`.chat-receipt`；保留 `Forge approval` 等可读文本）。其他 pending 卡保持。
  - `Cancel request`：通过该成员 Stop（取消 seat turn，pending 被 host 取消/过期后服务端清掉），或对应 question 的取消按钮走 Stop；不丢其他成员请求。
  - 决定后 Turn 恢复/结束完全由真实 host 语义决定（`respondPermission deny` 等）；poll 同步 turn 状态与 receipt（`reconcileResolvedGroupRequest` 现有逻辑保留）。
- 冲突见 §7 C4（不回帖重复应答）、C5（receipt 位置）。
- 测试：Go（多成员同时 waiting、respond 后 receipt+清 pending、第一答生效、重复答 409、deny 后 turn 状态）、Vitest（switcher 状态保留、卡/收据）、Playwright/Electron（真实权限卡：切换 Nova/Scout、Allow once/Allow for session/Deny、receipt、turn 恢复）。

### 6.5 Stop cutoff（C13/I16）
- 入口：
  - Turn 状态行 Stop（活动 turn）→ `POST /groups/{id}/stop {memberId}`（停止该成员）。
  - 群聊菜单 “Stop room” → 无 memberId（全部）。
  - Escape（composer 内无 picker 时，`onEscape`）→ 调用全部 Stop（或最近活动成员？计划：stop all active，与现有 Session composer Escape 停止活动 turn 一致；测试覆盖）。
  - 成员面板菜单 “Stop member”（新增）。
- 语义：取消该成员 seat 活动 turn（host `SessionCancelTurn` → 真实 turn 取消，seat queue 语义自然 pause）；group turn 标 `cancelled` + `outcome=stopped`；queued turns 保留并 paused；设置 `stopped_through_seq`；pending request 随 host 取消消失；旧 root 的后续 Handoff 被 cutoff 阻止；群聊 `Stopped` 仅在全部停止时置位（现有 sidebar label `Stopped` 保持）；新 Post seq 更大可继续并解除 group stopped；历史与 frozen 保留。
- 测试：Go（单成员/全部 stop、cutoff、queued paused、resume、handoff 停止、新 post 继续、host cancel 调用）、Vitest（Stop 按钮/状态/队列 paused）、Playwright/Electron（Stop 单个 Turn、Stop all、Escape、paused queue、Send now/Resume、新 Post 继续）。

### 6.6 Compact（C15/I21）
- 后端：`createPost` 识别 `@Name /compact [instructions]`（无图片；命令前受众规则；空受众拒绝）；post `command_json`；command turn prompt 为裸 `/compact` 或 `/compact <instructions>`，不携带 room history/preamble；受众解析与普通 post 共享解析器；命令 post 不进入后续成员的 room context。
- 前端：
  - 消费 seat 真实事件：`state.compacting[operationId]` → 共享状态行/liveLine `Compacting…`；`context.compacted` item → 共享 `ChatCompactionRow`（`Context compacted · pre → post tokens`，auto 区分）；`context.compact_failed` → 共享 `ChatNoticeRow` warning。Group Turn 投影走共享 `projectChatTurn` 自动获得这些行。
  - Composer：`/compact` 可作为文本发送；audience preview 识别命令前受众（`@Name /compact`）；命令卡/post 显示命令字样；无受众时不静默发送/服务端拒绝并显示错误。
- 限制/缺口：仅 Claude bridge adapter 产生 compact 事件（现有 `chat-ui` 已记录）；Codex/OpenCode/Pi/Antigravity 无真实事件，不伪造；OpenCode 有 `compact` 能力但未接入 chat 事件（记录缺口）。
- 测试：Go（命令解析/受众/无受众拒绝/不读 history/room context 排除 command）、Vitest（TS 解析与 audience 用例镜像 Orca fixture）、Playwright（fixture 事件驱动 compacting→compacted/失败 notice；若 fixture 仅模拟事件，Electron 录屏用真实 Claude `/compact`）、Electron（真实 `@Nova /compact keep ...` 产生真实 compact 状态/分隔行/失败 warning）。

### 6.7 Background tasks / Subagent（C14/C16/I04–I06）
- Seat Bridge 提供真实 `viewModel.work`：
  - Turn 内：共享 `projectChatTurn` 产出 `background-task` / `subagent-group` rows，渲染共享 `ChatBackgroundTaskRow`（Stop 按钮受 `supportsTaskStop`）和 `ChatSubagentGroupRow`（inline prompt/last/operation + Open）。
  - 底部 dock：合并每个 seat 的 `viewModel.work.dockTasks`（已按 `selectCurrentTaskRun` 只保留当前/最近 run 的 active+settled；新 run 时旧 settled 退出 dock；空则隐藏），显示成员标签；单个 Stop 调用对应 seat `controller.stopTask(key)`（通过 namespaced key 路由回真实 `stopBackgroundTask` API）；Stop all 仅存在活跃任务时显示，调用所有活跃 seat `stopAllTasks()`；错误展示 `taskStop.error`。
  - Subagent Open：Group 内部复用 `ChatSubagentView` + `ChatSubagentStatusBar`（共享 controller 的 `openAgentId/openSubagent/loadSubagentHistory/goBackFromSubagent`，按 seat 隔离）；转 map 回 seat 的 controller；Escape 返回由共享视图/Group 处理。
  - 冻结 fallback：subagent inline 元数据随 frozen items 保留；完整子历史需 seat 可读（缺口记录）。
- 测试：共享 `view-model.test` 覆盖 run 规则（已有）+ Group dock 单元测试；Playwright（Stop 单个、Stop all、turn row 同步、subagent expand/Open）；Electron（真实 Claude 后台任务/子 agent）。

### 6.8 Worker（C19/I19）
- 容器 `GroupWorkerStrip`（位于共享 dock 上方、背景任务 dock 之上）：从 `group.members[].activeWorkers` 与 `post.turns[].workers` 去重得到 worker 列表（优先 active；可选最近完成显示 report 摘要），显示标题/成员/状态/branch/耗时；Open（`openGroupWorker` 打开独立 Worktree Session）/Stop（`stopBotWorker`）；empty 隐藏。
- Turn 内 worker 卡保留（`GroupTurnWorkers`）并显示报告预览/Open/Stop；worker dispatch 绑定 turn 由现有 `worker_links` + worker_report turn 完成；Items/Activity Workers 区复用同一组数据。
- 与 Seat background task 数据源完全分离（测试断言 worker 不出现在 Background tasks dock；background task 不进 Worker strip）。
- 测试：现有 Go worker 测试保留 + API worker/turn 绑定测试；Vitest strip；Playwright/Electron（真实派发 worker → strip Open 到独立 Session / Stop；确认不影响 seat background task）。

### 6.9 Items / Members / Files（C18/I18/C04/C17）
- Items（原 Activity 面板内容改造）：
  - Needs you：`group.pendingRequests`（带 seat id；Open request → 选中 Approval dock 对应成员并滚动）。
  - Workers：复用 worker 聚合（Open worktree / Stop）。
  - Background：各 seat `viewModel.work.tasks`（去重/按 task key）显示成员 · 状态 · 耗时/exit；不把 Worker 混入。
  - Recent：最近完成/停止的 Turn（`post.text` 摘要 · member · status · duration）。
  - 过滤器：成员筛选（All / 每成员）；可选 “Needs you” 过滤（至少成员过滤，C18 “过滤”）。计数与 header badge 同步。
- Members：保持现有菜单/操作 + 增加 `seat · ses_...` 行、默认回复标识、seat 状态（presence）；成员 Stop 菜单；`data-group-member`/coordinator 属性/文案兼容。
- Files：保留现有 tree/writer hint/remote sections/viewer；Turn 展开后的文件链接用 `BotFileLinksContext`（openFile → `openFileLink(path, turn.memberId)`，按 group/writer 规则解析，打开到 Group workspace tab）；owner post 文件按 group workspace；图片附件/媒体预览保留。
- 右侧栏容器标签：见 §7 C3。

### 6.10 Composer / Audience / 2K（C21/I14/C03/I20）
- `ChatComposer` room 模式 additive 扩展：
  - `room.draftScopeKey`（或 `draftHostId/draftId`）：读取/写入现有 `readDraft/writeDraft`，按 group 保存草稿；切换成员/重开恢复。
  - `room.audience`：composer toolbar 实时显示受众（由 `resolveGroupAudience` 从 draft + replyMode + attachments + compact 规则计算）：`Replies: Nova` / `Everyone` / `Only mentioned: Scout` / `No bot asked`；`@` picker 现有多词/键盘/鼠标行为保留。
  - `room.contextUsage` + `room.recipient`：当受众解析恰好一个成员时，传该成员 seat controller 的 `viewModel.context.usage`（真实 used+window，无则 null）与简要 model/permission 元数据（来自 bot/session snapshot）；共享 `ChatContextUsageRing` 渲染在 toolbar 右侧；多 recipient 或无真实数据不渲染。
  - `room.onEscape`：busy 时 Escape 触发 Stop（不触发 picker 关闭时）；composer 无 Stop 按钮（`stops=false` 保持）。
  - Reply 预填：Turn 头部 Reply 按钮调用 composer `prependMention(name)`（或 `insertMention` 替换/前缀 `@Name `，复用 `appendGroupMention` 语义）+ focus；草稿保留。
  - 保留附件（图片粘贴/选择/删除、上传中禁用发送）、host 离线/无本地成员提示、错误反馈与乐观 post。
- Header/容器：
  - Header：`BotGroupFaces`、群名、ReplyMode chip（`BotGroupReplyPicker`）、Group 状态 pill（Working/Waiting/Idle/Stopped/Offline）+ note、Members 按钮、更多菜单（重命名/Manage members/Stop room/Delete）；保留现有 aria-label（`Activity panel`/`Members panel`/`Files panel`/`Group actions`，见 C3 命名冲突）。
  - 2K：继续依赖 `chat.css` `@media (min-width:2000px)` 的 1120px 内容列/字号缩放；Group 外壳（post/turn/dock/queue/composer）不写独立 800px max-width，统一用 `.chat-transcript` / `.chat-dock` / `.chat-composer` 共享宽度；窄屏按现有断点折叠/滚动。
  - 暗色/亮色与 motion：复用 tokens 与 `html[data-motion="reduced"]` 规则（共享组件已支持）。

### 6.11 Group 状态派生（I17/C03）
- `shared/group/status.ts`（或 group-view-model）：输入 group snapshot + seat controllers；优先级：
  1. host offline → Offline
  2. any pending request / seat waiting / failed/unconfirmed → Waiting（needs you）
  3. any seat working / active background tasks / monitoring → Working
  4. group.stopped → Stopped
  5. else Idle
- note 文案：如 `Scout working · 1 background task monitoring` / `Nova · Scout need you · 1 background task monitoring` / `All members idle`；来自真实 seat activity/tasks，不硬编码。
- sidebar `deriveGroupRoomStatus` 扩展/保持 label 映射；Group header 使用派生 view（不进入 `buildChatViewModel`）。

---

## 7. 原型 / 现有模型冲突与确认决策（C1–C13）

> 以下均为“原型/矩阵 vs 现有代码/测试”的真实冲突。用户已逐项确认（原文见 §11）；实施与报告以确认后的决策为准。确认决策是产品选择，不是未实现缺口。

### C1. Stop 是否“丢弃 queued turns”
- 现有：`stopGroup`/`cancelGroupActiveTurnsLocked` 把 `queued` 也置为 `cancelled`；Go 测试 `TestGroupOfflineDeliveryStopAndRetry` 明确注释 “drops queued turns” 并断言全部 turns cancelled。
- 要求：决策 7 / C13 / I16 “Stop 后队列返回/paused，不删除历史；paused queue 保留；idle/paused Send now 可用”。
- **建议**：改为 Stop 只取消 active/delivering/waiting，queued 保留 paused；新增 Resume；更新上述 Go 测试断言为 queued retained + paused，并补新测试。需确认接受该 intentional 行为变化。

### C2. 队列存储位置：Group 级每 Seat 队列 vs host `chat_queue`
- 原型/概念：Queue 标注 “per-seat session”，“Queue-if-active 进 Seat Session 队列”。iCode 现有 group 无队列 API，而 host seat session 已有完整 `chat_queue`（enqueue/update/delete/steer/send/resume + pause/事件）。
- **方案 A（计划，推荐）**：Group 每 Seat 队列以 `BotGroupTurn(status=queued)` 为存储，新增 Group 队列端点（steer/send-now/delete/edit/resume），Steer 调用真实 host `session.steer` 注入 seat 活动 turn；UI 复用共享 `ChatQueueCards`。优点：prompt 是完整群聊上下文而非短文本；无需改 hostdata schema/跨服务对账；与现有 post/turn 时间线天然绑定。
- **方案 B**：把 busy 投递真正写入 host seat `chat_queue`（需 hostdata 迁移 origin/display/ref、队列项↔group turn 对账、完整 prompt 与短文本展示分离、发送/暂停/编辑同步），改动更大、风险更高。
- 需确认采用 A，还是必须 B（若 reviewer 严格要求“seat session host queue”）。

### C3. 右侧 “Activity” vs “Items” 命名 + 现有 `group.spec.ts`
- 原型：右侧 tabs 为 `Items / Members / Files`，内容 Needs you / Workers / Background / Recent；概念允许 “保留/映射，不丢概念”。
- 现有：tabs 为 `Activity / Members / Files`；`group.spec.ts` 断言 `getByRole('tab', { name: /Activity/ })`、按钮 `Activity panel`。
- **建议**：面板内容升级为 Items 四区（保留 Activity 数据概念）；header 按钮保留 `aria-label="Activity panel"` 兼容；右侧 tab 可见标签改为 `Items` 并更新 `group.spec.ts` 该一行断言（或在 tab 上保留可访问名含 `Activity` 的兼容写法）。需确认是“改标签并更新旧测试”还是“保留 Activity 标签只改内容”。

### C4. Approval 回答是否生成房间 owner post
- 概念 §5：“Answer as room post：回答以 `@Member` 的 owner post 发回房间，而不是绕过房间”。
- 现有：`respondGroupRequest` 直接调 host `SessionRespondPermission/Question`，写 `bot_group_receipts`；现有 `group.spec.ts` 断言点击 Allow once 后 dock 消失、receipt 出现、成员回复继续；`BotGroupApprovalDock` 文案 “Every member in the room sees this request; the first answer wins.”。
- **建议**：保留直接应答（正确、避免向 seat 重复投递导致二次请求/双答），以 durable receipt 作为房间记录；不额外伪造 owner post。若必须“房间回帖”，需要另做投影（仅显示用 post，不再次 wake）并明确测试，需确认。

### C5. Receipt 位置
- 现有：receipts 渲染在 post 下方 transcript（`.chat-receipt`），`BotGroupTranscript.test.tsx` 断言；`group.spec.ts` 只按 `.chat-receipt` 文本查找。
- 决策 7 / C12 / I08–I10：回答后请求卡消失、**dock 出现 receipt**（可沿用 `.chat-receipt`）。
- **建议**：receipt 移到 Approval dock 下方，保留 `.chat-receipt` 类与现有文本（`Forge approval · pnpm build:release · Allow once · You`），transcript 不再重复；更新 `BotGroupTranscript.test.tsx`；`group.spec.ts` 保持通过。需确认。

### C6. Former seat 与成员重进
- 现有：`GroupMemberClose` 会 Stop + **Remove** seat session；`EnsureGroupSeatSession(resume=true)` 会恢复最近 inactive seat；无 re-add 测试。
- 要求：决策 2 “成员离开/重进换新 Session，旧 Session 只保留历史，不再 active”；C04 “former session 仅保留历史”。
- **建议**：成员移除用 `KeepHistory:true` 保留旧 seat（只读/不再 active）；重进时新成员行 + `resume=false` 创建全新 seat（不删旧 seat）；旧 Turn 的 `session_id`/frozen 保存历史；删除 Group 时才移除 seat。新增 host/API 测试。需确认此语义（alternative：移除即删除 seat，仅靠 frozen 保留历史）。

### C7. Group 状态文案与 sidebar 兼容
- 原型：pill 文案 `Working / Waiting / Idle` + note；现有：header Badge `1 working / Needs you / Idle`，sidebar aria `{name}, Idle/Stopped`，`deriveGroupRoomStatus` 测试固定。
- **建议**：header 按优先级派生 `Working / Waiting / Idle / Stopped / Offline` + note；sidebar 行保留 Idle/Stopped 及现有标签可读性（needs→“Needs you”），更新 `group-status.test.ts` 期望；需确认是否需要完全改为原型英文标签或保留现有“Needs you/count working”。

### C8. `/compact` 受众为空的处理 + 附件
- Orca：图片帖不视为 compact；无受众 throw 拒绝。现有 Group 无命令概念；`createPost` 的 unasked 允许静默帖。
- **建议**：compact + 无受众 → 400 拒绝并给可读错误；带附件按普通帖处理；`/compact` 在 mentions-only 且未点名时拒绝（提示 mention 或改 Replies）。需确认拒绝 vs 创建 unasked post。

### C9. 非 Claude harness 的 Compact / Context usage
- 现状：仅 Claude adapter 产生 `context.compacting/compacted/compact_failed`；仅 Codex usage 有 `modelContextWindow`（chat-ui 已记录）。
- **建议**：只消费真实事件/真实 usage；其他 harness 不渲染 ring / 不产生 compact 行，在报告缺口说明；不伪造。需确认可接受（沿用 chat-ui 决议 K）。

### C10. 现有测试中计划更新的断言
- Go：`TestGroupOfflineDeliveryStopAndRetry`（Stop queued 语义）、`store_migration_test.go`（schemaVersion 11→12）、可能 snapshot 字段比较。
- Vitest：`BotGroupTranscript.test.tsx`（receipt 位置、旧 reply 渲染改为共享 rows、状态文案）、`BotGroupWorkspace.test.tsx`（新增 seat bridge/fetch chat history mock）、`BotGroupApprovalDock.test.tsx`（switcher/receipt）、`group-composer-room.test.tsx`（draft/audience）、`BotGroupActivityPanel.test.tsx`（Items 内容）、`BotGroupMembersPanel.test.tsx`（seat 行）。
- Playwright：`group.spec.ts` 仅在 C3/C5 选择器/文本确需变化时最小更新；其余必须保持通过。
- 需确认这些 intentional 更新范围。

### C11. 简化的 Orca 概念
- 本轮不实现：Room/Thread/per-thread seat、Chats 菜单、remote member（含 joinedAfter/remote mail）、peer mail/peer requests、automation/item-report/fromReports 生成 Post、跨 Thread Items 聚合、frozen items 的完整 subagent 子历史离线回放、remote stop asks。
- `rootRequestId/rootSequence`：当前 post 即 root，API 暴露 post 自身即根（不做独立 root 实体）；`line kinds` 仅实现 owner post / bot reply / handoff / worker report / command / unasked；其余在模型字段（source metadata）留位但不伪造。
- Handoff dedup：本轮做 durable `handed_off_json` + active/cutoff 防重放；peer mail 的 “mailed 不再唤醒” 留待 peer mail 后置。
- 需确认这些缺口按报告列明即可（符合任务“后置概念”要求）。

### C12. `handed_off` 去重粒度
- Orca 允许同一 post 下不同成员多次被 Handoff（受 per-member/per-post/depth 限制），但同一父回复/重放不重复；另有 mailed 去重。现有 iCode 仅限制次数，无 durable reserve。
- **建议**：同一父 Turn 的同一目标只 reserve 一次（durable）；目标在同一 post 已有 active turn 时不再重复入队；达到 per-member/post/depth 上限写 `handoffLimitReached`。需确认是否接受“目标已有 active turn 不重复唤醒”。

### C13. 共享 Chat additive 扩展是否可接受
- 计划给共享 `projection.ts` 增 `projectChatTurn`，`ChatComposer` room 配置增 draft/audience/contextUsage/recipient/onEscape，`ChatQueueCards` 增 target/per-item 状态，`ChatBackgroundTasksDock` 增 owner 标签。均为向后兼容的可选项；需确认可接受在共享契约内做 additive 扩展（不改现有 Worktree/Bot 行为）。

---

## 8. 逐 ID 实现与测试计划（对照验收矩阵）

### 8.1 概念覆盖 C01–C22

| ID | 实现位置（计划） | 自动化测试（计划） | 录屏/截图证据 | 备注/冲突 |
|---|---|---|---|---|
| C01 | `GroupSeatBridge` 用 `useChatController`；`shared/chat/projection.ts` `projectChatTurn`；`ChatRowView` 渲染；共享 dock/composer | Vitest：`shared/chat/projection.test.ts`（projectChatTurn parity）、`shared/group/group-turn-view.test.ts`、`ChatSessionPane.test`/`chat-ui` 现有；Playwright：`group-chat-concepts` C01 + `chat.spec`/`bot.spec`/`wide.spec`/`visual.spec`/`mobile.spec` | 录屏 Turn 展开；截图 2560 turn-details | 不改共享行为 |
| C02 | 无 Room/Thread schema/API；Group workspace 单时间线；sidebar 无 Chats 菜单 | Go：现有 group 测试 + 无 thread/per-thread 断言；Playwright C02 断言无 Chats/thread UI；`group.spec` | 录屏单 Group；截图 | — |
| C03 | schema `revision`；header `BotGroupFaces`+ReplyPicker+status pill/note+菜单；`shared/group/status` | Go：新增 revision bump/冲突测试；Vitest：status 派生、header 交互（Workspace 测试）；Playwright C03 | 录屏 header/菜单；截图 2560 working/waiting | 冲突 C7 |
| C04 | host `KeepHistory`/new seat；`turn.session_id`；Members seat 行；member stop | Go host/API：join/remove/re-add 新 seat、旧历史可读、唯一 seat；Vitest MembersPanel；Playwright C04（添加/移除/重进 + seat id） | 录屏 Members 面板 seat；截图 members-2560 | 冲突 C6 |
| C05 | Post 根请求排序；乐观 pending/retry/discard；unasked；附件 | Go：turn ordering/unasked；Vitest Workspace 乐观失败/retry；Playwright C05（发送失败重试/丢弃/空提示/图片帖） | 录屏 owner post/附件；截图 | — |
| C06 | `operationId/sessionId`；`frozen_json`；`projectChatTurn` live/frozen；刷新/重载 | Go：operationId/sessionId/frozen/移除回退/重载；Vitest frozen fallback；Playwright C06（展开细节/重载）；Electron Turn 展开 | 录屏 Nova 完成 Turn 展开；截图 turn-details-2560 | — |
| C07 | `shared/group` turn 状态（compacting/waiting/starting/stopped/member removed）；共享 `ChatTurnStatusRow`/liveLine；Stop；耗时 | Vitest 状态矩阵；Go 状态迁移；Playwright C07（Working/Waiting/Worked for/Stop/Member removed） | 录屏 Working/Waiting/Done；截图 | — |
| C08 | `projectChatTurn` + 共享 `ChatRowView`（reasoning/tools/file/diff rollup/subagent/task/compact/assistant） | Vitest projection + Group turn view；Playwright C08（fold 展开/active 实时）；Electron | 录屏 Nova 展开/Scout live；截图 2560 | — |
| C09 | `queueHandoffsLocked`（cutoff/dedup/context）；GroupHandoffLine；目标 Turn | Go handoff/去重/stop/context/limit；Vitest handoff line；Playwright C09/I15 | 录屏 Handoff；截图 | 冲突 C11/C12 |
| C10 | prompt room context 24k + quoted；`resolveGroupAudience`/compact parser；replyMode/draft label；unasked | Go context 归属/预算/command 排除/受众；Vitest audience parser（镜像 Orca cases）+测试未知/歧义（重名拒绝）；Playwright C10/I14 | 录屏 @mention/受众/Replies | 歧义在 iCode 通过禁止重名消解；记录 |
| C11 | Group per-seat 队列 + 新 API；GroupQueueDock + 共享 ChatQueueCards；seat canSteer/harness | Go queue endpoints/pause/resume/steer/canSteer；Vitest queue view；Playwright C11/I11–I13 | 录屏 Queue Steer/Send now/Delete；截图 queue-busy/paused | 冲突 C1/C2 |
| C12 | GroupApprovalDock switcher + shared cards/receipts；respond API；Items Open request | Go 多 pending/respond/receipt/复答；Vitest dock；Playwright C12/I07–I10 | 录屏多成员切换/Allow/Deny/receipt；截图 waiting | 冲突 C4/C5 |
| C13 | `stopped_through_seq`；stop/resume 端点；handoff cutoff；新 post 继续；frozen 保留 | Go stop single/all/resume/handoff blocked/new post；Playwright C13/I16；Electron Stop/Escape | 录屏 Stop/Stop all/paused/resume | 冲突 C1 |
| C14 | seat `viewModel.work.dockTasks`；GroupBackgroundDock（命名 key 路由）；共享 row/dock | Vitest GroupBackgroundDock（聚合/run 规则/路由）；Playwright C14/I05/I06；Electron 真实后台任务 | 录屏 Background 单停/Stop all；截图 | — |
| C15 | compact 命令解析/post command/prompt；共享 compact rows/liveLine/notice | Go compact 测试；Vitest parser/audience；Playwright compact（fixture 事件）；Electron 真实 Claude /compact | 录屏 `/compact` Compacting→compacted/failed notice；截图 | 冲突 C8/C9 |
| C16 | `projectChatTurn` subagent group + `ChatSubagentView/StatusBar`；frozen inline 回退 | Vitest subagent projection/view；Playwright I04；Electron | 录屏 subagent expand/Open；截图 | 离线完整子历史列为缺口 |
| C17 | 保留 files/attachments；Turn 共享 rows 加 `BotFileLinksContext`（writer 解析）；Files 面板 | 现有 Go files/attachments 测试；Vitest bot-file-links；Playwright C17/I18（打开 owner/member 文件、媒体/图片） | 录屏 Files 打开；截图 files | — |
| C18 | Items 聚合（seat controllers+snapshot）+过滤；Members seat 行；Files 保留 | Vitest items/status；Playwright C18/I18（tabs/filter/open request） | 录屏 Items/Members/Files；截图 members-2560 | 冲突 C3 |
| C19 | GroupWorkerStrip + 现有 worker 绑定/open/stop；与 background task 隔离 | Go worker link 现有 + 新增；Vitest strip；Playwright C19/I19；Electron 真实 worker | 录屏 Worker Open/Stop；截图 | — |
| C20 | 边界/gaps 文档；无 Room/Thread；Worktree/Bot 回归 | boundaries 脚本；现有全部 e2e/视觉；report 缺口清单 | 报告 | — |
| C21 | ChatComposer room 扩展（draft/audience/contextUsage/recipient/onEscape）；Reply 预填；附件/命令/host 提示；Stop 不在 composer | Vitest group-composer-room；Playwright C21/I14；Electron 抽检 | 录屏 Composer mention/reply/ring；截图 | 冲突 C13 |
| C22 | 架构分层；`ChatSessionViewModel` 不变；container-only 组件 | 代码审查 + `check-ui-boundaries`；Vitest type/shape 断言 | 报告 | — |

### 8.2 交互验收 I01–I22

| ID | 实现方案 | 自动化测试 | 录屏/截图 |
|---|---|---|---|
| I01 | 共享 `ChatTurnFoldRow`/`ChatDisclosure`（Group Turn 内展开/收起） | Vitest + Playwright `group-chat-concepts` I01（chevron/aria/rows 可见性） | 录屏 Nova fold 展开/收起；截图 |
| I02 | 共享 `ChatFileRow`（active turn 折叠 edit diff） | Playwright I02（只显示对应绿/红行） | 录屏 |
| I03 | 共享 `ChatTurnDiffRow`（文件独立展开、Show more） | Playwright I03 | 录屏；截图 2560 |
| I04 | 共享 `ChatSubagentGroupRow` inline + `ChatSubagentView` Open | Playwright I04；Electron | 录屏 |
| I05 | 共享 row/dock + seat stop 路由 | Vitest + Playwright I05（row/dock 同步） | 录屏 |
| I06 | 共享 dock Stop all + 聚合 | Playwright I06 | 录屏 |
| I07 | GroupApprovalDock 成员切换 | Playwright I07（切换 Nova/Scout 状态保持） | 录屏；截图 |
| I08 | 共享卡 Allow once → API respond → receipt/turn resume | Playwright I08 | 录屏 |
| I09 | Allow for session | Playwright I09 | 录屏 |
| I10 | Deny → host 语义/ receipt | Playwright I10 | 录屏 |
| I11 | Queue Steer（busy，canSteer） | Playwright I11 + Go | 录屏 |
| I12 | Send now busy 禁用说明；idle/paused 可用 | Playwright I12 + Vitest + Go | 录屏 |
| I13 | Delete/Edit | Playwright I13 + Go | 录屏 |
| I14 | Composer busy/idle send/@mention/Reply 预填/受众实时 | Playwright I14 + Vitest | 录屏 |
| I15 | Handoff 生成 + Stop 后不接续 | Playwright I15 + Go | 录屏 |
| I16 | Stop 单 Turn/全部（含 Escape） | Playwright I16 + Go | 录屏 |
| I17 | Working/Waiting/Idle + note | Vitest + Playwright I17 | 录屏；截图 |
| I18 | 右侧 tabs 切换/过滤/文件打开规则 | Playwright I18 | 录屏；截图 |
| I19 | Worker strip Open/Stop，不影响 seat background tasks | Playwright I19 + Electron | 录屏 |
| I20 | 2560×1440 / 窄屏 / dark-light 无溢出、1120 列宽 | Playwright I20（setViewportSize）+ 现有 `wide.spec`/`visual.spec`；2560 截图 | 2560 light/dark 截图 |
| I21 | `/compact` + 真实事件（compacting/compacted/失败） | Playwright I21（fixture 事件）+ Electron 真实 Claude | 录屏；截图 |
| I22 | Worktree/Bot 回归 | 现有 `chat.spec`、`bot.spec`、`wide.spec`、`visual.spec`、`mobile.spec`、`group.spec` + 单测 | 录屏抽检 |

---

## 9. 验证与证据计划（Step 2–5）

1. **Go**：`cd server && go test ./...`（至少 `./internal/api`, `./internal/host`, `./internal/bot`, `./internal/session`）；原始输出存 `verification/group-chat/raw/test-go.txt`。
2. **Frontend**：`cd desktop/renderer && npx tsc --noEmit`、`npx vitest run`、`node ../../scripts/check-ui-boundaries.mjs`（或仓库实际路径）；输出存 raw。
3. **Playwright**：
   - 扩展 `desktop/renderer/e2e/fixture-server.mjs`：为 Group seat 会话提供真实形状的 `/chat/history`、queue/permissions、host car events（`/v1/e2e/emit` 驱动 `dispatchChatEvents`），以及新 Group stop/queue 端点；仅做服务端 fixture，不注入前端 store/DOM。
   - 新增 `desktop/renderer/e2e/group-chat-concepts.spec.ts`：真实点击/键盘；每个 C/I ID 有测试（或同测试断言+ `test.info().annotations` 标注）；覆盖上述全部交互；`playwright.config.ts` 的 desktop `testMatch` 加入该文件；跑现有 `group.spec.ts`、`chat.spec.ts`、`bot.spec.ts`、`wide.spec.ts`、`visual.spec.ts`、`mobile.spec.ts` 不回归。
4. **真实 Electron 录屏/截图（Step 3）**：
   - 复制/适配 `verification/chat-ui/` 的 harness（`harness.mjs`、`fake-provider.mjs`、`fake-codex.mjs`、`record.mjs`、`encode.mjs`、`screenshots.mjs`、`coverage.mjs`、`report.mjs`）到 `verification/group-chat/`；构建本 worktree 的 Go 二进制（`server/cmd/icode-api`、`icodelet`）+ renderer dist，启动真实 `desktop/main.cjs`（embedded API/host/bridge/session runtime），隔离 profile/固定 seed。
   - 通过真实 API 创建 bots/group/members/worker；通过真实 Group post/Queue/Approval/Stop/Compact 操作驱动；fake provider 扩展 group 场景（Nova 完成含 reasoning/tool/edit/subagent、Scout live + background task、permission 触发、worker 派发、compact 帧、handoff 触发）；所有事件经 bridge → host → session store → API → UI。
   - MP4 H.264 ≥1920×1080（优先 2560×1440）、鼠标可见、60–180s、中文烧录字幕（ASS，每步含概念 ID + 动作/结果，before → action → after），覆盖矩阵所有 ID；时间线 `timeline.json` 记录 wall timestamp/IDs/caption；`raw/ffprobe.json`。
   - 2560×1440 light/dark 关键截图（manifests）；每个 ID 至少对应一张截图或录屏时间戳。
   - 可复现脚本 `record.mjs`/`screenshots.mjs` 提交；命令写入 report。
5. **机器生成证据**：`coverage.mjs` 从 Playwright JSON 结果、单测/Go/boundary 日志、截图 manifest、timeline、ffprobe 生成 `verification/group-chat/coverage.json`（逐 ID：状态/测试名/截图/视频时间戳），不得手写；校验 caption IDs。
6. **报告与独立审查**：`report.md`（commit/分支/命令/结果/逐 ID 表/ffprobe/后端摘要/缺口）；独立 reviewer 用 `prototypes/group-chat-reviewer-prompt.md` 审查代码/测试/截图/抽帧，写 `review.md`；FAIL 修复后重跑，直到 APPROVE。
7. **缺口记录**（report.md 必写）：Thread/Room、remote member/remote ask、peer mail/peer request、automation/item-report/fromReports 生成 Post、跨 Thread Items 聚合、非 Claude compact 事件、非 Codex context window、离线完整 subagent 子历史回放、Unread/latest preview（如未实现）、原型评审工具均不进产品。

---

## 10. 后置概念与明确缺口（本轮不做，不伪造）

- Room / Thread / 侧聊 / per-thread seat / Chats 菜单 / thread title / per-thread Items / Stop / reply audience。
- Remote member（`environmentId/botId/chatSessionId/computer/joinedAfter`）、remote ask 状态机、remote stop asks。
- Peer request / peer mail（`question/handoff` mail、answer 回写、held/retired mail、mailed 去重）。
- Automation run post、Item update 生成 Post（`fromItems`）、Stop 后 Worker report `fromReports` 新请求、memorySource/triggeredBy。
- 跨 Thread Items 聚合。
- 非 Claude harness 的 compact 事件生产（Codex/OpenCode/Pi/Antigravity）；OpenCode compact 能力事件接入。
- 非 Codex 的 context window usage（Claude/Pi/Antigravity ring 不显示，不硬编码）。
- Frozen items 的完整 subagent 子历史离线回放（仅 inline 元数据随冻结保留；完整子历史需 seat 可读）。
- 成员离开后对旧 seat 的额外权限隔离（依赖 API 认证与不再 active；如需 host 级只读锁另做）。
- Group 侧栏 latest preview / unread 计数（概念提及；矩阵无独立 ID，如时间允许补 summary 字段，否则在报告列为缺口）。

---

## 11. 用户确认记录（C1–C13，Step 1 起据此实施）

用户确认采用 §7 建议方案，并补充以下实现要求（原文要点）：

1. **C1**：Stop 只取消 active/delivering/waiting，queued 保留 paused；新增 Resume；更新 `TestGroupOfflineDeliveryStopAndRetry` 并补测试。
2. **C2**：采用方案 A：Group 级每 Seat 队列（`BotGroupTurn status=queued`）+ 真实 host `session.steer` 注入 seat 活动 turn；Send now 走真实 `BotWake`。报告注明**不是** host seat `chat_queue`（与 Orca 模型差异）。busy Send now 禁用说明、idle/paused 可用、不重复投递、不丢消息。
3. **C3**：右侧可见标签 Items / Members / Files（Needs you / Workers / Background / Recent 四区）；最小更新 `group.spec.ts` 和 header 按钮 aria/文案，不保留误导性的 Activity 产品标签（内部组件/导出名可兼容）。
4. **C4**：**保留直接 host respondPermission/Question + durable receipt，不生成房间 owner post**；报告注明与 Orca room-post 模型不同。这是用户确认决策，不是缺口，也不应用原型通用描述覆盖。
5. **C5**：receipt 移到 dock，保留 `.chat-receipt` 类和可读文本，transcript 不再重复；更新 `BotGroupTranscript.test.tsx`，`group.spec.ts` 保持通过。
6. **C6**：成员移除用 `KeepHistory:true` 保留旧 seat（只读历史、不再 active）；重进新建 seat、不删旧 seat；删除 Group 才移除所有 seats；补 re-add 新 seat + 旧历史可读测试。
7. **C7**：header 用派生 Working / Waiting / Idle / Stopped / Offline + note；sidebar 兼容现有标签，最小更新 `group-status.test.ts`。
8. **C8**：`/compact` 无受众时 400 拒绝并给可读错误；带附件按普通帖处理。
9. **C9**：只消费真实 compact 事件与真实 context usage；非 Claude compact、非 Codex context window 不伪造，并列报告缺口。
10. **C10**：仅允许计划内 intentional 测试更新范围，最小改动，不顺手改无关断言。
11. **C11**：同意后置清单；quiet wake、usage limit line、unread/latest preview、Group automation/item/report 生成 Post 明确加入报告缺口（本轮不做、不伪造）；Root request 用 post 表示、line kinds 子集、handoff dedup 同意。
12. **C12**：同一父 Turn 同一目标 durable 只 reserve 一次；目标同 post 已有 active turn 不重复唤醒；达到上限写 `handoffLimitReached`。
13. **C13**：允许共享 Chat additive 扩展（`projectChatTurn`、room composer 扩展、`ChatQueueCards`/`ChatBackgroundTasksDock` optional props），必须保持 Worktree/Bot Chat 行为不变；补 `projectChatTurn` parity 测试与现有 chat/bot e2e 回归。

补充质量要求（用户原话要点）：Seat Bridge 性能/可靠性（只对 active members、复用共享 store/controller、避免重复拉历史/轮询、offline/frozen 回退不阻塞、真实 chat events live 更新、4 成员+长历史性能测试）；共享 rows 交互完整（文件链接按 writer/group workspace、subagent Open 完整子历史、background task Stop、quote/reply、fold/diff disclosure 真实可点，Turn 间 row key/context 不冲突；Playwright 必须真实点击）；Queue 一致性；Frozen/缺口可见性。

实现补充（review 驱动，不改变确认决策）：
- **Quote 自动提及**：引用成员回复时，`quoteToComposer` 根据选中文本所属 Turn 自动 `replyTo(memberName)` 再 `appendQuote`，composer 显示 `@Member` + Markdown quote 且 audience 预览为 `Sends to Member`（E2E 断言 + 真实录屏/截图）。
- **真实运行时修复**：`BotWake` 预建 turn 行时仍广播 `turn.started`；`liveStateForTurn` 为未知 turn 合成临时状态以实时显示 streaming rows；`hostdata.FinishTurn` 以 `COALESCE(?, usage_json)` 保留运行中写入的真实 usage（Codex context ring 历史持久化）。
