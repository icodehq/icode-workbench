# iCode 升级连续性验证合同（最终架构验收矩阵）

- 配套设计：`DESIGN.md`（基线 `484aa55` / v0.102.0）
- 本矩阵按最终架构定义验收，**不按阶段拆分**。所有场景必须能在真实 Electron + 隔离 profile + 隔离 runtimeRoot + 临时 host.db + 真实 Go runtime/daemon/bridge + 可控更新/重启/崩溃注入下复现；单元测试仅作补充。
- 强制边界：除 `T-FIRST-*`（首次从 v0.102.0 迁移）与显式 Stop & Quit / storage-move / daemon 崩溃场景外，任何导致 live 会话 incarnation 变化、PTY PID 变化、turn 中断/重复、pending 请求静默过期、事件丢失/重复、`host_restarted` 标记出现的场景均判失败。

---

## 1. 验证基础设施

### 1.1 夹具与隔离

- 真实 Electron：Playwright `_electron.launch({ executablePath, args: ['desktop','--no-sandbox'], env })`，参考 `verification/chat-ui/harness.mjs`。
- 隔离目录：每个场景 `mkdtemp` 后设置：
  - `ICODE_PROFILE_DIR=<tmp>/profile`（现有）
  - `ICODE_RUNTIME_DIR=<tmp>/runtime`（新环境变量，隔离版本槽/状态/服务测试；测试中不触碰真实用户服务，或使用隔离 HOME/临时 launchd/systemd 测试命名空间）
  - 临时 host 数据目录：默认 `<profile>`，storage-move 场景用 `host-location.json` 指向 `<tmp>/hostdata`
  - 可选 pin `ICODE_EMBEDDED_PORT`；每组至少一条不 pin 的用例验证端口持久化/变化刷新。
- 控制接口：通过 `icode-runtime` 控制 socket/测试 CLI 操作，不直接 `kill`（除显式崩溃注入）：`runtime.status`、`runtime.stage`、`runtime.apply`、`runtime.restart-api`、`runtime.handover-host`、`runtime.prefer-daemon`、`runtime.stop-all`、`runtime.shutdown-manager`、`runtime.downgrade-check`、`runtime.downgrade-prepare`。
- Fake provider / harness：
  - 复用 `verification/chat-ui/fake-provider.mjs`（可控流式 token、延迟、触发 permission/question、记录调用次数）。
  - fake CLI wrapper 必须支持：
    - 终端心跳：PTY 内每 500ms 输出 `HB <seq> <epoch_ms>`，并可执行任意控制命令（验证输入输出）；
    - chat 长 turn：按 provider 指令输出 N 个 delta、触发 permission/question、等待响应后完成并写 marker（只写一次，含 provider 调用计数）；
    - kill-detector：收到信号/被终止时写 `KILLED <signal> <ts>` 到独立文件；
    - PID/启动时间记录。
- 更新与版本模拟：
  - 构建同一 runtime bundle 的两个版本（`v1`、`v2`，ldflags 注入版本；daemon/bridge manifest 一致），通过 `runtime.stage` 注入；不需要真实网络下载即可覆盖运行时切换。
  - 真实 App 更新：Windows 走现有 `tests/release/update-e2e-win.cjs` 扩展（本地 feed + `ICODE_UPDATE_FEED_BASE_URL`、`ICODE_UPDATE_E2E*`）；Linux/macOS 优先真实 AppImage/zip feed，受限环境用“新 app 目录/新 Electron 二进制”模拟替换并重启，验证 Electron 退出→新 renderer→连接既有 runtime 的完整路径。
  - API/host/manager 失败注入：manager 测试钩子（环境变量）让候选启动失败/迁移失败/健康检查超时，用于回滚场景。
- 崩溃注入：`kill -9`/`TerminateProcess`（API、host、daemon slot、manager、Electron）；断言不依赖优雅路径。
- 观测：API 客户端（admin token + TLS CA，参考 `verification/chat-ui/harness.mjs` 的 `api()`）；`host.db`/`api.db` 只读快照或 Go probe；进程表（PID、ppid、starttime、pgid/job）；日志（`main.log`、`runtime.log`、`sessiond-<slot>.log`）；心跳/ kill-detector；截图/录屏；`runtime.status` JSON；slot 注册表目录。

### 1.2 证据标准（每场景必须产出）

1. `manifest.json`：commit、平台、各组件版本（electron/UI/API/host/daemon/manager/bridge/协议）、profile/runtimeRoot 路径、hostId、sessionId、incarnationId、slotId、PID/starttime、时间线。
2. 升级/重启/崩溃前后快照：
   - API `GET /v1/hosts/{hostId}/sessions/{sessionId}`（state/incarnation/activity/error）；
   - `chat.history`（turns/items/requests/streaming）；
   - `host.db`：`sessions`、`chat_turns`、`chat_items`、`chat_requests`、`chat_queue_state`、`session_owner_runtime`；`api.db`：`bot_dispatches`、`bot_group_turns` 等；
   - `runtime.status`（版本、进程注册表、slot 列表、preferred 版本、endpoint）；
   - 终端心跳与命令往返输出；harness kill-detector；进程表采样（覆盖整个窗口）。
3. 审计日志：manager/host/daemon/main 日志中的升级事件；必须有明确无停止证据（§1.3）；失败/回滚场景保留失败日志与备份文件。
4. 可视化：关键流程截图；可选录屏（未来放 `verification/upgrade-continuity/<scenario>/`）。

### 1.3 证明“升级没有偷偷 stop 会话”的可执行断言

每个连续性场景同时要求正向与负向证据：

**正向**
1. 终端：PTY 子进程 PID 与 starttime 前后相同；心跳 counter 单调、相邻时间差 ≤1.5s（排除机器抖动）；升级中/后继续向同一 PTY 写命令并读到输出。
2. Chat（Bot/Group/普通）：turnId 不变；最终恰好完成一次；`chat_items` 该 turn 无重复 `item_key`、`bridge_seq` 连续或按设计重放一致；provider 调用计数恰一次 prompt；完成 marker 恰一次。
3. 进程/序号：daemon slot PID/starttime 不变；`session_owner_runtime.slot_id/runtime_id` 不变（daemon 升级场景允许新会话新 slot，旧会话 slot 不变）；`acked_seq` 单调；事件重放后 DB 无重复。
4. 视图恢复：重连后终端可读快照并继续输入；chat 历史/streaming 可恢复；pending approval/question 可回答；Group snapshot 正确。

**负向**
1. `sessions.incarnation_id` 不变，`state` 全程 `live`（采样不出现 unavailable/exited 再恢复），`error_code` 无 `host_restarted`。
2. 日志审计：无 `session.stop`（非用户触发）、无 daemon `shutdown`/`terminated`、无 `Service.Close` 全停路径作用于被观察会话、无 SIGTERM/SIGKILL 发往会话进程/daemon slot（崩溃注入/Stop & Quit 场景除外）。
3. `kill-detector` 文件不存在（harness 未被杀）。
4. 若 `restartImpact` 列出该会话而最终未停会话，必须有 `handover/adopt` 日志与 `acked_seq`/slot 证据。
5. **负向对照**：同一夹具执行 `Stop & Quit` 或 `storage-move` 或 daemon `kill -9`，断言 kill-detector 被写、`exit_requested` 或 `unavailable/failed` 出现——证明上述断言确实能捕捉到停止。

**状态差分**：重连前后对 session/turn/item/request/queue 做结构化 diff；除允许增长的新事件/新 turn 外，已存在行不得消失、不得重复、状态不得倒退。

---

## 2. Electron / UI 升级场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-UI-01 | 终端运行心跳命令；记录 PTY PID/incarnation/slot | 触发 App 更新：Electron 退出→安装器替换 app（Windows 真实 NSIS；Linux/mac 真实或模拟新 app）→新 Electron 启动 | 会话零中断：PTY PID/incarnation 不变，心跳无断；新 UI 自动连接并重挂终端，继续命令往返；runtime/API/host/daemon 进程未重启（或仅 API 按设计短暂重启） | 心跳；PID/starttime；`runtime.status`；日志；截图 |
| T-UI-02 | Bot home chat 进行中长 turn（fake provider 流式输出 30s）；记录 turnId | 同 T-UI-01 更新 Electron | turn 继续并完成一次；`chat_items` 无重复/无缺；重连后 streaming/历史完整；provider 调用恰一次 | turn/items 快照；provider 计数；日志；截图 |
| T-UI-03 | Group room 至少两个成员，其中 seat 正在长 turn 并可能 @ 另一成员；记录 group turn/post | 更新 Electron（含 API 重启） | seat 会话与正在进行的 turn 继续；API 重启后 Group 服务恢复轮询/投递，handoff 正常完成；无重复 group turn/重复回复 | `api.db bot_group_turns/posts`；host 历史；group events 日志 |
| T-UI-04 | chat turn 处于 permission.requested（ask 模式）或 question.requested；记录 requestId | 更新 Electron（API 重启） | 请求保持 pending，重连后 UI 可见并可回答；回答后 turn 继续完成；无重复回答/过期 | `chat_requests` 行；回答响应；turn 状态；日志 |
| T-UI-05 | chat 当前 turn 运行中，队列有 2 条 queued（未暂停） | 更新 Electron（API 重启） | turn 完成后队列继续自动派发，两条最终完成；队列未被误置 `restarted` | `chat_queue`/`chat_queue_state`；turn 序列 |
| T-UI-06 | 终端 + chat 运行中，客户端正在接收流式输出（含 `message.delta`/tool 事件） | 更新 Electron；客户端重连 | 重连后不丢不重：缺失的 delta 由 daemon streaming 快照/事件重放恢复；`chat_items` 与 UI 最终一致；无重复 item | 事件 seq 前后；streaming 快照；DB diff；UI 抓取 |
| T-UI-07 | 多客户端（桌面 + 移动或第二窗口）；终端 input lease 在 A | A 更新重启；B 在线 | A 重连后 lease 语义正确（不抢占 B 输入，需重新申请）；B 无中断；会话不变 | lease 状态；事件；截图 |
| T-UI-08 | 安装器更新已下载 but 用户未点击 | 普通 Quit 后重新打开；再测试点击 “Restart & install” | 普通 Quit 不自动安装更新（默认策略）；点击后安装且会话零中断；UI 状态与 `runtime.status` 一致 | 版本号；更新 UI 截图；心跳 |

## 3. `icode-api` 升级 / 重启场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-API-01 | 本地终端心跳 + chat 长 turn；记录 host/PTY PID | `runtime.restart-api`（同版本或新版本 API，同端口） | API 1–2s 内重启；host 自动重连；终端/chat 不中断；新 UI 或现有 UI 自动重连并重挂终端 | 日志断连/重连；心跳；PID；API health；`runtime.status` |
| T-API-02 | chat turn 流式输出 + pending permission（ask）；记录 requestId | API 升级；恢复后回答 permission | turn 继续并完成一次；permission 可回答；streaming/历史完整；无重复 item/request | DB；provider 日志；API 前后快照 |
| T-API-03 | chat 队列 2 条 queued（未暂停） | API 重启 | turn 完成后队列自动继续；最终两条完成；不被置 `restarted` | queue 表；turn 记录 |
| T-API-04 | Bot worker dispatch 运行中（worker chat turn 长跑） | API 重启 | dispatch 保留；轮询恢复；worker turn 完成并生成 report/mail；无重复派发 | `api.db bot_dispatches`；host 历史；日志 |
| T-API-05 | Group turn 运行中 + seat pending question | API 重启；恢复后回答 | group turn 恢复并完成；无重复/丢 turn；question 状态一致 | `api.db` turn 表；`chat_requests`；snapshot |
| T-API-06 | 不 pin 端口；预先占用已持久化端口迫使 API 换端口 | API 重启 | endpoint 文件更新；host 通过 endpoint 刷新/manager 推送连到新端口；UI 获得新 endpoint（必要时重连/重载）；WSL 代理重定向；会话不丢 | endpoint 文件；host/manager 日志；UI 截图；API `/v1/hosts` |
| T-API-07 | API 启动失败注入（错误二进制/迁移失败） | 触发 API 升级 | 自动恢复 api.db 备份并重启上一版本 API；host/UI 重连；会话不受影响；UI 显示回滚提示 | 备份/恢复日志；版本号；心跳；API health |
| T-API-08 | API 被 `kill -9` | 崩溃注入（manager 应拉起） | manager 重启 API；api.db 恢复；host 重连；`delivering→queued` 重置；dispatch/group 轮询恢复；会话继续 | `api.db`；日志；心跳；API 状态 |
| T-API-09 | 远程 host 运行中；清理/重启 master API | API 重启 | 远程 host 按协议区间重连；会话继续；若在窗口外 API 明确显示需升级 host（见 T-MIX） | 远程 host 日志；API host 表；心跳 |
| T-API-10 | API 升级窗口内客户端发起 session.create/prompt | 并发请求 | 返回明确 `host_offline`/`host_restarting`/超时错误并可由 UI 重试；不产生半创建/重复会话；恢复后重试成功 | API 响应；重试结果；DB 无半行 |

## 4. `icodelet`（host）升级 / 重启场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-HOST-01 | 终端心跳运行；记录 PTY PID/incarnation/daemon slot | `runtime.handover-host` 切换到新 host 版本（quiesce→handover→adopt→commit） | 新 host 版本上线；PTY PID/slot/incarnation 不变；心跳无断；无 `host_restarted`；host 短暂 offline 后恢复；daemon 未收到 stop | 心跳；PID；日志（quiesce/adopt/commit）；`runtime.status`；DB |
| T-HOST-02 | Bot home chat 长 turn 进行中；记录 turnId/request 状态 | 平滑 host 升级 | turn 继续并完成一次；`chat_items` 无重复/seq 连续；pending auto/ask 策略正确；provider 恰一次 prompt | DB；provider 日志；事件 seq；日志 |
| T-HOST-03 | Group seat 长 turn + pending permission/question（ask）；记录 group turnId | 平滑 host 升级；恢复后回答请求 | seat turn 继续；请求保持可回答；完成后 group turn completed；无重复 group/host turn | `api.db` 与 host DB；请求行；snapshot |
| T-HOST-04 | 当前 turn 运行中；队列 2 条（未暂停）；另有 1 条 pending question | 平滑 host 升级 | turn 完成队列照常推进（不置 restarted）；pending question 保持；原本暂停的队列保持暂停 | `chat_queue_state`；turn 序列；请求行 |
| T-HOST-05 | chat 有 background task/subagent 活跃事件（fake harness） | 平滑 host 升级 | 实时事件继续流入；`chat_items` 中活跃 task 状态不丢；结束后最终 settle 状态正确；不被 `SettleOpenWork("unverifiable")` 误伤 | `chat_items` 快照；事件日志 |
| T-HOST-06 | 终端 + chat 运行中；记录 host PID | 杀 host（崩溃注入），manager 重启 host | daemon 会话继续；新 host 自动 adopt；turn 继续/完成；无 `host_restarted`；API 短暂 offline | 日志；DB；心跳；API 状态 |
| T-HOST-07 | 候选 host 启动失败/迁移失败/健康窗口超时（注入） | 触发 host 升级 | 自动回滚：恢复 host.db 备份→启动旧 host→从 daemon spool 重放（未 ack 未截断）→会话/事件恢复一致；daemon/PTY 未受影响；UI 显示回滚；无重复 item | 备份/恢复日志；DB diff；spool 状态；心跳；日志 |
| T-HOST-08 | 候选 host 在 QUIESCE 后、commit 前被杀（注入）；分别在 apply 事件后、ack 前 | 崩溃注入 | 同上回滚；daemon 未 trim spool；旧 host 重放幂等、无重复/无丢 | spool 大小/游标；DB 行数；日志 |
| T-HOST-09 | chat turn 完成瞬间与 host 升级并发（时序注入：事件在 host 离线期间产生） | 平滑 host 升级 | 事件 spool 保存；新 host 重放后 turn 完成一次；queue 正确推进；无 loss/dup | DB；spool；provider 计数；日志 |
| T-HOST-10 | host.db 需要迁移（含 additive/破坏性测试迁移） | 平滑 host 升级 | 备份→迁移事务→adopt→健康检查→提交；会话继续；spec 内容/请求/队列完整；旧版本回退仅按设计（备份恢复） | 迁移日志；备份文件；DB 结构/数据；心跳 |
| T-HOST-11 | 被 adopt 会话使用 provider ephemeral home（provider 会话） | 平滑 host 升级 | host 启动 Sweep 不删除活跃会话的 ephemeral home；会话继续可用凭据；结束后 daemon 清理目录；孤儿目录才被 Sweep | 目录列表；provider 调用成功；日志 |
| T-HOST-12 | 被 adopt 会话使用 Claude/OpenCode activity hooks（触发 hook 事件） | 平滑 host 升级 | daemon 拥有的 ingress 持续可用；host 重启后活动状态/attention 继续正确；hook 无失效/无重装到旧端口 | activity 事件；session activity 快照；hook 日志 |
| T-HOST-13 | host 升级期间并发 session.create / prompt | 并发请求 | 返回 `host_restarting`（可重试）或在新 host 上线后成功；不产生半创建/重复 turn；现有会话不受影响 | API 响应；DB；重试结果 |
| T-HOST-14 | host 升级后旧 host 目录/进程 | 成功提交 | 旧 host 进程退出、host.lock 释放、旧版本 un-pin；daemon slot 继续；GC 策略保留 previous | 进程表；lock/pin；`runtime.status` |
| T-HOST-15 | host 重启时旧 host 仍持有 host.lock/未退出（注入） | 触发 handover | 新 host 获取锁失败→不强行启动/不杀旧 host→超时告警并回滚保持旧 host；会话不受影响 | 日志；锁文件；`runtime.status` |

## 5. `icode-sessiond`（daemon）升级与共存场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-DAEMON-01 | slot A（v1）有终端 + chat 会话；记录 slot/PID/session | stage v2 daemon；host 升级后 preferred=v2；创建新终端 + 新 chat | slot A 进程/会话继续（PID/心跳/ turn 不变）；slot B（v2）启动并服务新会话；host 路由正确；UI 同时显示旧/新 slot 会话 | 两 slot PID/注册表；session_owner_runtime；心跳；API/UI 快照 |
| T-DAEMON-02 | T-DAEMON-01 后旧会话自然结束（stop/关闭/自然退出） | 等待旧 slot 空闲 | slot A sessionCount=0 后退出、删除注册/token；spool 清空；版本目录 v1 解除 pin 并可 GC（保留 previous 策略）；新会话仍走 v2 | 进程表；注册表；GC 日志；`runtime.status` |
| T-DAEMON-03 | slot A 有长会话（Bot home chat） | 多次 host 升级（跨版本）后新 host 继续服务 slot A 会话；过程中 slot A 产生新事件/turn | 冻结 core 协议始终可 attach/adopt；旧会话继续；新 host 无误报/无降级丢失事件；host 支持所有活跃 slot 协议 | host/daemon 日志；协议协商；心跳；DB |
| T-DAEMON-04 | 新 daemon slot 启动失败/握手失败（注入） | 触发 preferred=v2 并创建新会话 | 新会话回退到上一兼容 slot 并显式告警；旧 slot 会话不受影响；不留下半死 slot 注册（清理） | 日志；注册表；会话创建结果；心跳 |
| T-DAEMON-05 | host 尚不支持 v2 daemon 协议（旧 host + stage v2 runtime） | stage v2 后由旧 host 创建新会话 | host 忽略不兼容 preferred，继续使用/启动旧版本兼容 slot；不启动不兼容 slot；不停止旧会话 | `runtime.status`；会话创建；日志 |
| T-DAEMON-06 | slot A 运行时崩溃（`kill -9`） | 崩溃注入 | crash boundary：slot A 的终端/bridge/harness 子进程由 Job/cgroup/进程组清理无孤儿；host 标该 slot 会话 `unavailable`、open turn failed、pending expired、work unverifiable；不 reattach、不假 live；可 Resume（chat）/Restart（terminal）；其他 slot 不受影响 | 进程表（无孤儿）；DB 行/错误码；日志；UI |
| T-DAEMON-07 | daemon slot 长期 pin 的旧版本目录 | 触发 GC | 有 pin/活跃会话的版本目录不被删；无 pin 且非 current/previous 的才删除；路径校验拒绝越界/符号链接 | GC 日志；目录内容 |
| T-DAEMON-08 | 极端例外：旧 slot 协议核心不兼容且无法共存（测试注入一个“核心断裂”候选） | 触发升级 | 不静默杀；默认不停止并列出会话影响（可进入受限模式）；只有用户通过明确 Stop & Quit/强制更新确认框（列出影响、默认取消）确认后，才按 requested 停止旧 slot 并切换；确认与拒绝均有审计 | UI/日志；DB；kill-detector（仅确认后出现）；确认框截图 |

## 6. `icode-runtime`（manager/launcher）与服务场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-MGR-01 | API/host/daemon 会话运行中 | `runtime.shutdown-manager` + 按需/launcher 重启 manager；模拟 manager 升级到新版本 | 子进程不受影响；新 manager 从 registry 接管；endpoint 不变；host/API/daemon 不重启；会话心跳连续；新 manager 版本上报 | 进程表；日志；心跳；`runtime.status` |
| T-MGR-02 | 同 T-MGR-01；Electron 在线（默认未开启登录自启） | `kill -9` manager | Electron 看门狗按需重启 manager；重新接管；会话继续；缺失/死亡组件按策略补起；不误杀健康组件 | 进程表；Electron/manager 日志；心跳 |
| T-MGR-03 | 同 T-MGR-01；默认未开启登录自启；再测试用户开启登录自启 | 首次启动检查登录项；在 Settings 开启“登录后启动 runtime”→检查登录项/服务配置；关闭设置 | 默认无任何登录项/服务；开启后仅 per-user 权限并配置 `--at-login` 与重启策略（重启 manager 不连带杀子进程）；关闭只移除登录项、不停止当前会话 | 登录项/服务配置；设置截图；进程表；心跳 |
| T-MGR-04 | 版本槽 multiple versions + current/previous | 触发 GC 与回滚 | GC 保留 pin/current/previous；回滚 pointer 后新启动使用 previous；运行中旧版本不受影响 | 目录；`runtime.status`；日志 |
| T-MGR-05 | manager 与 Electron 均已退出，API/host/daemon 会话仍存活（普通 Quit + 空闲前） | 重新启动 Electron（或 CLI 启动 runtime） | 按需启动 launcher/manager；从 registry 接管现有进程与 endpoint；会话/心跳连续；不重复启动 API/host/daemon | 进程表；`runtime.status`；心跳；日志 |

## 7. 客户端重连与事件一致性（不丢不重）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-RECON-01 | 终端输出持续；记录 snapshot + seq | 断网/断 API/重挂终端多次 | 每次重新 attach 从 correct snapshot + seq 恢复；客户端输出不重复/不丢关键行；`truncated/droppedBytes` 语义正确 | snapshot/seq 记录；终端缓冲区 diff |
| T-RECON-02 | chat turn 产生大量 delta/tool/item；客户端中途断线 | 重连（host 离线/API 重启/UI 重启组合） | 从 DB 历史 + daemon streaming 快照恢复；无重复 `item_key`；事件 seq 连续或显式 gap+resync；最终 transcript 与 provider 输出一致 | DB items；UI/历史抓取；seq 日志 |
| T-RECON-03 | pending permission/question 等待中；客户端断线重连 | 重连后回答 | 请求仍可回答一次；重复回答返回已解决；无重复弹窗/过期 | `chat_requests`；API 响应；UI 截图 |
| T-RECON-04 | Group events WS 断开重连；group turn 进行中 | 重连 group events | 事件重连/同步；group snapshot 与 `api.db` 一致；无重复 turn/reply | group WS 日志；snapshot；DB |
| T-RECON-05 | 客户端重连时 API 端口已变化 | 触发换端口 + 重连 | 客户端获得新 endpoint（IPC/重载），重连成功；会话不丢 | endpoint；UI 日志；心跳 |

## 8. 混合版本与协议降级场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-MIX-01 | 新 UI + 新 API + 旧 host（N−1 协议） | 启动/连接 | 协议区间协商成功；host 保持在线；缺失 capability 功能隐藏/禁用并提示“更新主机”；已有会话不受影响 | hello 结果/日志；API host 行；UI 截图 |
| T-MIX-02 | 旧 host 低于 API 支持最小协议 | API 连接 | API 返回 `unsupported_version{min,max}`；host 保持运行与会话（不退出、不杀）；UI 显示需升级主机；local host 由 manager 自动 handover 升级后恢复 | API 响应；host 存活/心跳；UI 提示；日志 |
| T-MIX-03 | 旧 API（窗口内）+ 新 host | 启动连接 | host 按 `serverCapabilities` 降级，不调用未知方法；会话继续；功能相应降级 | 协议日志；API 响应；心跳 |
| T-MIX-04 | 新 UI + 旧 API（窗口内，API 启动失败回滚） | 模拟 API 回滚 | UI 按 `/v1/meta` 降级；不崩、不误发破坏性请求；会话继续；UI 提示 | `/v1/meta`；UI 行为；日志 |
| T-MIX-05 | 新 host + 旧 daemon slot | 平滑 host 升级接管旧 slot | 冻结 core 兼容；旧会话继续；新会话用 preferred；无重复/丢事件 | 日志；DB；心跳；`runtime.status` |
| T-MIX-06 | 新 daemon slot + 旧 host（旧 host 不支持新 daemon 协议） | stage 新 runtime 后由旧 host 创建新会话 | host 不选择不兼容 preferred，沿用旧兼容 slot；旧会话不受影响；UI/日志提示 | `runtime.status`；会话创建；日志 |
| T-MIX-07 | 新架构旧 UI（N−1/N−2，窗口内）+ 新 API/新 runtime | 启动旧 UI 连接新 runtime | 窗口内按 `/v1/meta` 降级；终端/事件重连（该 UI 版本已有自动重连）工作；会话继续 | UI 行为；API meta；日志 |
| T-MIX-08 | 旧架构 UI（≤ v0.102.0）在新型 runtime 运行中被启动（跨架构降级尝试） | 启动旧 app | 旧 app 因 `api.lock`/`host.lock` 冲突无法启动 embedded runtime，显示失败；新 runtime/会话不受影响、不被杀；新架构的降级入口/文档明确要求 Stop & Quit + `downgrade-prepare`（§7.3 / T-DOWNGRADE-*） | 旧 UI 错误；进程表；`runtime.status`；心跳 |
| T-MIX-09 | 新架构旧 UI 超出窗口 + 新 API | 启动 | 明确阻断/提示更新/回滚，不发起不兼容请求；会话不受影响 | UI 提示；API 日志；心跳 |

## 9. 平台差异场景

| 平台 | 必须验证的场景 | 预期/限制 |
| --- | --- | --- |
| Windows x64 | T-UI-01（真实 NSIS 安装/更新）、T-API-01/06、T-HOST-01/02/06/07、T-DAEMON-01/06、T-QUIT-01/02/03、T-MIX-08、T-AUTOSTART-01..03、T-FIRST-01/02、T-DOWNGRADE-* | runtime/bridge 不锁安装目录 exe；Job Object 清理子进程；命名管道权限；默认不注册计划任务/计划任务仅用户级（开启设置后）；Authenticode 校验 |
| macOS（x64/arm64） | T-UI-01（zip/dmg 或模拟替换）、T-API-01/06、T-HOST-01/02、T-DAEMON-01、T-QUIT-02、T-AUTOSTART-01/04、T-MAC-01..04、T-FIRST-01 | 固定 Team ID/helper bundle identifier/launchd label；签名/公证、TCC 授权在版本槽路径变化后保持（codesign/spctl、首次访问受保护目录提示记录）、quarantine 行为；LaunchAgent 仅开启设置时存在且不杀子进程；Unix socket 长度回退 |
| Linux（AppImage/deb/rpm） | T-UI-01、T-API-01/06、T-HOST-01/02、T-DAEMON-01、T-MOVE-01、T-QUIT-01/03、T-AUTOSTART-01/05、T-FIRST-01 | 默认无 systemd/autostart；开启设置后 systemd --user 或 XDG autostart，`KillMode=process` 不连坐子进程；runtime 目录可执行（noexec 检测/覆盖）；AppImage 替换不影响 runtime |
| WSL2 guest | 见 §10 | guest 进程脱离 wsl.exe；隧道重连；API 端口变化；guest host/daemon 升级连续；首次迁移一次性中断；不可暴露 LAN |
| 远程 host | 见 §11 | OS 服务/管理员升级连续；协议窗口外拒绝但会话继续；远程触发升级 opt-in |

## 10. WSL 专项场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-WSL-01 | Windows 桌面 + WSL host；guest 内终端 + chat + pending approval 运行 | 更新/重启 Electron（含 API 重启） | wsl-bridge 由 manager 持有不随 Electron 退出；隧道重连；guest host/daemon 不重启；会话/请求继续；心跳连续 | Windows/guest 进程表；guest 心跳；wsl-bridge 日志；API 快照 |
| T-WSL-02 | 同上 | 重启/升级 wsl-bridge（kill + manager 重启）；API 换端口 | 新 wsl-bridge 重新发现 guest 监听并建隧道；guest 进程不因 `keep-alive` 断开被杀；guest 代理重定向到新 API endpoint；会话继续 | guest PID/starttime；心跳；隧道日志；endpoint/代理配置 |
| T-WSL-03 | guest 内终端/chat + pending request 运行 | 升级 guest host（stage 新 guest 版本→handover→adopt） | guest daemon slot 保留会话；guest 新 host 版本接管；pending 可回答；新会话用新 guest 版本；Windows 侧只经历短暂 host offline | guest 日志/DB；PID；心跳；API 状态 |
| T-WSL-04 | guest 内有 v1 daemon 会话 | guest preferred daemon 升级到 v2；新建会话 | 旧 guest slot 会话继续；新会话走 v2；旧 slot 排空后退役/GC | guest 注册表/进程表；`runtime.status`；心跳 |
| T-WSL-05 | guest 有 live 会话 | 关闭/注销 WSL distro 或 `wsl --shutdown` | crash boundary：会话不可恢复，标 unavailable；重开 WSL 后 guest runtime 启动；无假 live/无残留注册被误当存活 | guest/Windows 日志；DB；进程表 |
| T-WSL-06 | 旧架构 guest 首次升级到新架构（有 live 会话） | 触发 guest runtime 升级；先取消确认框，再显式确认 | 新架构在停止旧 guest 前显示确认框（列出 guest 会话/影响、默认取消）；取消则不停止 guest 会话；确认后一次性中断（旧 guest 被停止），写 guest 连续性标记/摘要；第二次升级全链路连续 | 确认框截图；首次 vs 第二次对比；guest/Windows 日志；标记/摘要；心跳 |
| T-WSL-07 | 安全负向：guest 监听地址/端口 | 网络探测 | 仅 WSL 虚拟接口可达（或仅 wsl-bridge 可达）；TLS + secret 强制；无 secret 连接被拒绝；不从宿主机 LAN 暴露 | 监听地址；扫描结果；认证失败日志 |

## 11. 远程 host 场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-REMOTE-01 | 远程 host（systemd/launchd/服务）运行终端 + chat turn；API master 在线 | 管理员 `icode-runtime stage/apply` 升级远程 host | 远程 host handover+adopt；会话/turn 继续；API 短暂 offline 后重连；新 host 版本上报；daemon slot 保持 | 远程日志/进程表；API host 行；turn 记录；心跳 |
| T-REMOTE-02 | 远程 host 旧架构首次升级（有 live 会话） | 管理员/API 按首次迁移执行（含取消确认再确认） | 停止旧 host 前必须显式确认影响（默认取消）；取消则旧会话继续；确认后一次性中断并写连续性标记/摘要；之后 T-REMOTE-01 连续 | 确认记录/截图；日志；DB；标记/摘要；版本 |
| T-REMOTE-03 | 远程 host 低于 API 最小协议 | API 连接 | API 标“需升级 host”，host 会话继续运行；管理员升级后恢复；不删除/不杀会话 | API 响应；远程心跳；日志 |
| T-REMOTE-04 | 远程 host 开启 `allowRemoteUpgrade` 并 API 触发 `host.upgrade` | 触发升级 | 与 T-REMOTE-01 相同；未开启时 API 不得发起升级/停止操作 | API/远程日志；`runtime.status`；心跳 |
| T-REMOTE-05 | 远程 host 网络中断后恢复；host 进程崩溃但 daemon 存活 | 断网/`kill -9` host | 断网不杀会话；host 崩溃由服务重启并 adopt daemon 会话；turn 继续；无重复事件 | 远程/API 日志；DB；心跳 |

## 12. 生命周期与数据迁移场景

| ID | 操作 | 预期 | 证据 |
| --- | --- | --- | --- |
| T-LIFE-01 关闭窗口（Win/Linux） | 窗口隐藏到托盘；Electron 未退出（macOS 窗口关闭应用留 Dock）；会话继续；首次一次性通知出现一次 | 进程表；心跳；通知截图 |
| T-LIFE-02 普通 Quit（菜单/Cmd+Q） | Electron 退出；runtime/API/host/daemon/会话继续；重开 Electron 自动重连恢复视图；无 `host_restarted` | 进程表（Electron 消失、runtime 存活）；心跳；新窗口快照 |
| T-LIFE-03 Stop & Quit（二次确认） | 确认框列出 live 会话；确认后全部停止：chat turn `cancelled`/requested、terminal `exit_requested`、queue 暂停 `stopped`；daemon/host/API/manager 有序退出；无 `host_restarted`；无残留锁/socket/注册；kill-detector 被写 | 确认框截图；DB 行；进程表；目录/锁；日志 |
| T-LIFE-04 Stop & Quit 后重新启动 | 重新启动 Electron/按需启动 runtime 正常（默认无登录项自动拉起；下次显式启动清除 `desired.stopped`）；无旧状态误判（空 daemon 注册表被清理）；新会话/旧 resume 路径可用 | 启动日志；DB；`runtime.status`；登录项状态 |
| T-LIFE-05 storage-move（有 live 会话） | 显示影响并确认；全部会话 requested 停止；daemon 退出；迁移从稳定 runtime 槽执行；新数据目录启动 host/daemon；无残留 pending；旧目录清理策略生效 | UI 截图；location/pending；进程表；DB 可打开；日志 |
| T-LIFE-06 storage-move 失败/中断 | 迁移失败按 `storage.Recover` 回滚；旧数据目录可启动；host.db 完整；UI 提示 | 日志；pending 文件；DB |
| T-LIFE-07 storage-move 期间触发升级/Electron 重启 | 迁移不被 Electron 影响（manager 持有）；升级在迁移后按策略进行；无并发切换 | manager 日志；完整性 |
| T-LIFE-08 更新安装失败/安装器中断 | runtime 与会话不受影响；Electron 保持/可重启；下次更新可重试；无坏半装 app 影响 runtime | 安装日志；进程表；心跳 |

## 13. 首次从 v0.102.0 升级（决定 #4；一次性中断界定与验证）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-FIRST-01 | 安装 v0.102.0（或等价旧构建）；创建终端 + chat turn + pending approval（均有 live 进程） | 执行首次升级到新架构版本（真实安装器/模拟；不依赖额外过渡版本） | 旧 Electron 按旧代码停止旧 runtime → 旧会话结束（chat 可 Resume、terminal 结束）；新架构首次启动创建 runtime 槽（**不安装登录自启项**）/按需 manager/API/host/daemon；展示一次性首启摘要（结构化字段：受影响总数/终端/chat/Bot/Group/可 Resume 数/会话列表）；写入 `continuity.json`；创建 `backups/pre-continuity-<ts>/`；发布说明包含一次性告知与后续保证 | 旧/新日志；新旧进程表；DB `host_restarted` 行与摘要 UI 截图；`continuity.json` 完整字段；pre-continuity 备份文件/sha；更新说明/feed 文本 |
| T-FIRST-02 | T-FIRST-01 完成后，新架构运行终端 + Bot/Group 会话 | 再次升级（UI/API/host/daemon/daemon slot） | 走连续路径：无 `host_restarted`、incarnation/PID 不变、turn 完成、心跳连续；`continuity.json` 不再变化；无首启摘要 | 同 §1.2/§1.3 完整证据 |
| T-FIRST-03 | 旧版本无 live 会话时升级 | 首次升级 | 无实际会话损失；摘要显示 `impacted.total=0` 或简化“已完成切换”；标记/备份写入；后续连续 | 摘要/标记/备份；DB |
| T-FIRST-04 | 首启摘要/审计 | 检查告知文案、结构化数据与日志 | 文案准确说明“一次性”“为什么旧会话不能保留”“之后所有更新不中断（UI/API/host/daemon）”；受影响数量/类型与实际 DB/进程一致；主按钮写入 `acknowledgedAt`；无“自动恢复旧会话”的误导文案；i18n 中英文一致 | 截图；DOM/文案断言；日志；DB |
| T-FIRST-05 | T-FIRST-01/02 完成后重启、重装同架构版本、再升级 | 检查摘要幂等与标记 | 标记存在后首启摘要永不再次显示；`continuity.json` 不重复/不覆盖；pre-continuity 备份不被普通 GC 删除；若标记/摘要写入首次失败则重试且同 migrationId 只完成一次 | 标记/备份目录；UI 截图；日志 |

## 14. 安全与边界场景

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-SEC-01 staging 校验 | 篡改 manifest/sha/签名、路径穿越/符号链接 payload | `runtime.stage` | 拒绝并保留原状态；不产生可执行版本目录；记录审计/错误；不停止任何进程 | 错误返回；目录；日志 |
| T-SEC-02 本地 IPC 权限 | 其他用户/无 token 进程连接 daemon/manager socket/pipe | 连接尝试 | 被拒绝（权限/认证）；无授权会话信息泄露；同用户带 token 正常 | 连接结果；权限位；日志 |
| T-SEC-03 网络暴露 | 枚举监听端口（除 loopback API/mobile 配置） | 网络扫描 | 无 daemon/manager 网络监听；WSL guest listener 仅限定接口 + TLS/secret；API 仍 loopback TLS | 监听表；扫描；TLS 握手 |
| T-SEC-04 旧版本 pin/GC 越界 | 构造异常 pin/路径/符号链接 | GC | 只删除 runtimeRoot 内无 pin 版本；拒绝越界；运行中版本保留 | GC 日志；目录 |
| T-SEC-05 daemon 崩溃孤儿清理 | daemon `kill -9`（Windows Job / Linux cgroup/进程组 / macOS best-effort） | 崩溃注入 | 子进程被清理或下次启动清理；无长期孤儿；无未授权残留 | 进程表；日志；清理记录 |
| T-SEC-06 spool 配额溢出 | 制造 host 离线且事件超过配额 | 持续生成事件 | 超配额显式 `journal_overflow` 失败可见；终态/请求事件不静默丢；spool 权限 0600/目录 0700；日志无密钥 | spool 大小/权限；错误码；DB/UI；日志 |
| T-SEC-07 日志脱敏 | 完整流程后检查日志/spool | 日志审计 | 无 admin/host token、provider API key、bridge secret；聊天内容仅在 spool（0600）且按会话清理 | 日志 grep；spool 目录 |

## 15. 按需启动与可选登录自启（决定 #2）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-AUTOSTART-01 | 全新隔离 profile/runtimeRoot，干净用户环境（模拟 HOME/用户目录） | 首次安装并启动 Electron；普通 Quit；再次启动 | 安装/启动后**不存在**任何登录自启项（无 `~/Library/LaunchAgents/dev.icode.runtime.plist`、无 systemd unit/autostart 文件、无 Windows 计划任务/启动项）；Electron/CLI 按需启动 launcher/manager；有 live 会话的普通 Quit 后 runtime 保留；无 live 会话空闲后 manager 可退出，再次启动按需拉起并接管 | 文件/注册表/`systemctl --user list-unit-files`/`launchctl print`/计划任务枚举；进程表；`runtime.status`；日志 |
| T-AUTOSTART-02 | 默认按需状态；有 live 会话 | 在 Settings 开启“登录后启动 runtime”→模拟注销/登录（或等价启动命令 `--at-login`）→关闭设置 | 开启后安装且仅安装 per-user 登录项（固定 label/identifier，无管理员权限）；登录后无需打开 UI 即启动 runtime/API/host/sessions 可达；关闭设置后登录项被删除，但当前运行中的会话不被停止；开启/关闭动作有明确 UI 状态 | 登录项文件/命令输出；设置截图；进程表；心跳；API 状态 |
| T-AUTOSTART-03 | Windows 开启登录自启 | 检查计划任务参数（`--at-login`、仅当前用户、不杀进程树）；重启/升级 manager | 计划任务仅当前用户并正确传参；Stop & Quit 后 `desired.stopped` 阻止立即拉起；任务配置不连带杀死 detached 会话；关闭设置删除任务 | 计划任务配置；进程表；日志；注册表/文件 |
| T-AUTOSTART-04 | macOS 开启登录自启 | 检查 `~/Library/LaunchAgents/dev.icode.runtime.plist`（label、RunAtLoad、KeepAlive SuccessfulExit=false、程序路径）；登录→Stop & Quit→再登录 | label 固定 `dev.icode.runtime`，仅用户级，子进程独立进程组、重启 manager 不杀会话；Stop & Quit 后不立即重启，下次登录/显式启动恢复 | plist 内容；`launchctl`；进程表；心跳 |
| T-AUTOSTART-05 | Linux 开启登录自启（systemd --user 可用与不可用两种） | 检查 unit 或 XDG autostart；`systemctl --user restart`/login；关闭设置 | 可用时用 `~/.config/systemd/user/dev.icode.runtime.service`（`KillMode=process`、`Restart=on-failure`），不可用时回退 `~/.config/autostart/dev.icode.runtime.desktop`；重启 manager 不连带杀会话；关闭设置删除配置但不停止会话 | unit/desktop 文件；`systemctl --user`；进程表；心跳 |
| T-AUTOSTART-06 | 登录自启开启 + 有 live 会话 | Stop & Quit；观察一段时间；不重新登录；再显式启动 Electron | Stop & Quit 立即退出且不被登录项/服务拉起；显式启动清除 `desired.stopped` 并恢复；若再次登录则按设置启动；会话状态（停止后）与 DB 一致 | 进程表；`desired.json`；日志；DB |
| T-AUTOSTART-07 | 卸载/移除 app（隔离模拟） | 执行卸载/清理 | 登录项、autostart/unit/task、runtime 槽与 socket 清理；用户数据按策略保留/提示；无残留自启项 | 文件/服务/计划任务枚举；日志 |

## 16. 安全/强制更新策略（决定 #3：不静默强停会话）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-SECUPDATE-01 | 终端 + chat turn + pending approval 运行；mandatory 更新未到期 | 触发检查/下载；查看 UI；不点击安装 | 持久横幅/对话框显示原因与截止时间；会话/turn/approval 不受影响；仍可由用户正常点击安装（会话继续）；不自动退出/停会话 | 更新 UI 截图/文案；心跳；DB；日志 |
| T-SECUPDATE-02 | 同上；将截止时间推进到到期后 | 到达截止时间；尝试新建会话、向现有 chat 发新 prompt/queue/steer、查看状态 | 进入受限模式：`session.create`/新 prompt/queue/steer 被拒绝并返回稳定错误码（如 `update_required`）；**已在进行的 turn 继续运行并可完成**；现有 pending approval/question 仍可回答以完成；更新状态标红；不自动停止/退出；重启 Electron/manager 后受限状态仍生效 | API 错误码；turn 完成；DB；UI 截图；事件日志 |
| T-SECUPDATE-03 | 受限模式 + live 会话 | 点击强制更新/Stop & Quit 入口；先点取消；再显式确认 | 确认框列出精确影响（会话数/类型/进行中 turn/pending/队列），默认按钮为取消；取消后会话/进程完全不变；确认后按 requested 停止会话并安装更新；只有确认后 kill-detector 才出现 | 确认框截图；取消前后进程/心跳；确认后 DB/进程表；kill-detector；日志 |
| T-SECUPDATE-04 | 模拟“核心协议断裂”候选（测试注入）/ 新架构控制的旧 WSL guest 或远程 host 升级 | 触发升级动作 | 不静默停会话；展示阻断/影响确认框（默认取消）；取消后旧会话继续运行且服务继续可用（可处于受限/旧版本）；确认后才停止并切换 | UI/日志；会话心跳；进程表；确认记录 |
| T-SECUPDATE-05 | v0.102.0 旧架构升级到新架构（见 T-FIRST-01） | 首次升级 | 新架构运行后不会补做自动停止；首启摘要/发布说明诚实告知；任何由新架构控制的中断迁移（WSL/远程/未来 core 断裂）均走确认框而非静默 | 发布说明/摘要/日志；WSL/远程确认截图 |
| T-SECUPDATE-06 | 受限状态且无 Electron（仅登录自启/后台 runtime） | 后台 manager 重启/重新登录/无 UI 时继续运行 | 受限状态持久化（不因重启解除）；不自动停止会话/不自动退出；UI 重开显示同一截止/受限状态 | `state/update.json`；API 错误码；心跳；UI 截图 |

## 17. 跨架构降级与备份/恢复（决定 #5）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-DOWNGRADE-01 | 新架构运行且有 live 会话 | 尝试通过新架构更新/CLI/Settings 降级到 ≤ v0.102.0 | 默认阻止并列出活跃会话/原因；不停止会话；不提供默认一键降级；UI/CLI 明确说明需先 Stop & Quit + 准备降级 | 阻断 UI/CLI 输出；心跳；进程表；日志 |
| T-DOWNGRADE-02 | 无 live 会话但未执行 `downgrade-prepare` | 停止 runtime 后直接启动旧 app v0.102.0（未准备） | 旧 app 启动被新 schema 拒绝（`ErrSchemaNewer`）或无法启动 embedded runtime；明确报错，不是静默降级成功；当前数据保留；提示执行准备流程 | 旧 app 错误；DB schema；日志 |
| T-DOWNGRADE-03 | 新架构运行过（含新增 bot/review/session 数据）；执行 Stop & Quit | 运行 `downgrade-prepare` 后安装/启动旧 app | 生成 `backups/pre-downgrade-<ts>/` + manifest/sha；从 pre-continuity 备份恢复 v0.102.0 兼容 host.db/api.db/元数据；写 `downgrade.json`；旧 app 正常启动 embedded runtime；新增数据不在旧版但明确告知且保留在 pre-downgrade 备份；worktree 路径保留 | 备份目录/清单/sha；downgrade.json；旧 app 启动日志；DB 版本；数据差异报告 |
| T-DOWNGRADE-04 | T-DOWNGRADE-03 边界 | 删除/损坏 pre-continuity 备份再尝试 prepare；检查权限 | 拒绝自动降级并明确说明缺失；不写入半成品；备份目录 0700/文件 0600；当前新架构状态不被破坏 | CLI/UI 错误；目录权限；日志 |
| T-DOWNGRADE-05 | 新 runtime 运行且有 live 会话 | 直接运行旧安装包安装并启动旧 app | 旧 app 因 `api.lock`/`host.lock` 冲突启动失败；新 runtime/会话继续运行不被杀；不出现静默降级；提示按正式流程 | 旧 app 错误；进程表；`runtime.status`；心跳 |
| T-DOWNGRADE-06 | T-DOWNGRADE-03 已降级到旧 app | 再次升级到新架构 | 再次走首次迁移（§5.11）：一次性中断 + 摘要 + 标记更新/重新建立；提示 pre-downgrade 备份存在但不自动合并；数据披露一致 | 首启摘要/标记/备份；旧新日志；DB；UI 截图 |

## 18. macOS 固定签名 / TCC / LaunchAgent（决定 #1）

| ID | 前置条件 | 操作 | 预期 | 证据 |
| --- | --- | --- | --- | --- |
| T-MAC-01 | 发布流水线构建 runtime bundle | 运行身份校验（Team ID、helper identifier、entitlements、launchd label）；构造不一致构建 | 所有可执行/helper 使用固定 Team ID 与 `dev.icode.runtime` identifier；`codesign --verify --deep --strict`、`spctl`、notarization ticket 通过；CI 对身份不一致/缺失直接失败并阻断发布 | codesign/spctl 输出；notarization 日志；CI 失败用例；manifest/签名记录 |
| T-MAC-02 | 已安装 v1 并在 v1 下授予受保护目录访问（TCC 记录） | 升级到 runtime v2（不同 `versions/<v2>` 路径）并运行终端/chat 访问同一受保护目录 | 已授予的 TCC 授权继续生效，不新增/重复授权弹窗；daemon/harness 归属稳定 helper 身份；TCC 数据库记录 code requirement 不变；无 Gatekeeper 拦截 | TCC 记录/系统日志；路径前后；访问成功；截图；codesign 输出 |
| T-MAC-03 | 默认按需安装 | 检查 LaunchAgent；开启设置→登录→关闭设置；Stop & Quit | 默认无 `dev.icode.runtime.plist`；开启后 label 固定、RunAtLoad、`KeepAlive SuccessfulExit=false`、`--at-login`，重启 manager 不杀会话；关闭删除 plist 不停止当前会话；Stop & Quit 不被立即拉起 | plist 内容/`launchctl`；进程表；心跳；设置截图 |
| T-MAC-04 | 已签名/公证 app 首次启动复制 runtime 到 Application Support；升级/卸载 | 验证复制后签名/quarantine；旧版本 pin/GC；卸载 | 复制后所有二进制 `codesign --verify` 通过且签名/Team/identifier 不变；不剥离签名；旧版本 pin 保留可回滚；卸载清理 helper/LaunchAgent/runtime（用户数据按策略保留） | codesign/xattr 检查；目录/GC；卸载后枚举；日志 |

## 19. 断言模板（示例）

```text
# 连续性断言（所有升级/重连场景）
assert before.session.incarnationId == after.session.incarnationId
assert before.session.state == "live" and after.session.state == "live"
assert after.session.errorCode == ""
assert before.terminal.pid == after.terminal.pid
assert before.terminal.starttime == after.terminal.starttime
assert max(heartbeat.gaps) <= 1500ms
assert after.chat.turn[turnId].state == "completed"
assert count(chat_items where item_key == key) == 1
assert provider.prompt_count(turnId) == 1
assert harness.kill_detector_absent
assert no_log("session.stop for session ...")  # 非用户触发
assert no_signal("SIGTERM/SIGKILL", session_or_daemon_pids)
assert runtime.owner_slot(sessionId) unchanged (daemon 升级场景：旧会话同 slot)
assert daemon.slot_process.pid/starttime unchanged
assert session_owner_runtime.acked_seq monotonic
assert hostdb.diff(before, after) has no deleted/duplicated rows

# 负向对照（Stop & Quit / storage move / daemon crash）
assert after.session.exitRequested == true or state == "unavailable"/"failed"
assert harness.kill_detector_present or process_exited
assert chat.turn.state in {"cancelled","failed"} per design

# 决定 #2：默认按需启动
assert not exists(login_item_launchd_plist) and not active(systemd_user_unit) and not exists(windows_login_task)
assert manager.started_by in {"electron","cli","login_setting_enabled"}

# 决定 #3：强制更新不静默停会话
assert update.restricted_mode does not stop running_sessions
assert stop_requires_explicit_confirm(default_action == "cancel")
assert kill_detector_absent until user_confirmed_force_stop
assert new_session_rejected == "update_required" and active_turn_continues

# 决定 #4：首次迁移摘要与标记
assert first_summary.schema == 1 and first_summary.impacted.total == actual_affected
assert exists(continuity_json) and pre_continuity_backup.exists()
assert not first_summary_shown on second_start_or_next_upgrade

# 决定 #5：跨架构降级
assert downgrade_blocked(active_sessions) and sessions_untouched
assert not silent_downgrade_possible
assert downgrade_prepare.requires_post_stop_and_quit and pre_downgrade_backup.exists()
assert downgrade_manifest.sha256_matches and restored_from.pre_continuity_backup

# 决定 #1：macOS 稳定身份
assert codesign_team_id == frozen_team_id and helper_bundle_id == "dev.icode.runtime"
assert codesign_requirement_unchanged(v1, v2) and tcc_grant_persists_without_reprompt
```

允许的短暂现象：API/host 升级窗口内 UI 显示重连/offline 并自动恢复；终端 snapshot 重绘；chat streaming 从快照恢复；事件按 seq 重放但 DB 幂等；受限更新模式下新会话/新 turn 被拒绝。其他任何入侵性现象均判失败。

## 20. 执行覆盖建议

- 三平台 CI 均跑 §1.3 核心连续集：T-UI-01/02/04、T-API-01/02/03/04、T-HOST-01/02/03/06/07、T-DAEMON-01/02/06、T-MGR-01/02/05、T-RECON-01/02/03、T-LIFE-01/02/03、T-AUTOSTART-01/06、T-SECUPDATE-01/02/03、T-FIRST-01/02/04/05、T-DOWNGRADE-01/03/05。
- Windows 额外跑真实 NSIS 更新、T-UI-01、Job Object、T-WSL-*（WSL2 runner/本地）、T-AUTOSTART-03；macOS 额外跑 T-MAC-01..04、T-AUTOSTART-04、签名/TCC/LaunchAgent；Linux 额外跑 T-AUTOSTART-05、systemd/AppImage/deb/rpm 与 noexec。
- 远程 host 场景在 CI 用容器/本机第二数据目录模拟 systemd 服务；按 label 触发完整远程套件。
- 每个失败场景必须保留 profile/runtimeRoot/logs/备份目录，证据包化（`verification/upgrade-continuity/<scenario>/`）。

---

## 21. As-built 执行结果（2026-12-30）

实际执行命令、原始日志、截图/视频与逐项状态见 `verification/upgrade-continuity/report.md`。本表只记录与矩阵对应的实际覆盖，不把未执行平台标为 PASS：

| 矩阵范围 | 状态 | 对应实际测试/证据 |
| --- | --- | --- |
| Electron/UI 连续升级、首次摘要、受限更新、终端重连、Bot/Group Chat | Linux 真实打包 Electron 已执行；其余平台未执行 | `verification/upgrade-continuity/run-electron-continuity.mjs`（9 steps 全 PASS，2560×1440 截图 01–09、`video/electron-continuity.webm`、raw 日志）；`run-legacy-downgrade.mjs`（4 steps 全 PASS，截图 10、`video/legacy-downgrade.webm`）；Playwright 116 passed；renderer vitest 203 文件 1261 用例（v0.104.0 合并后） |
| API 重启/重连/协议区间/`/v1/meta`/update policy/降级 guard | Linux 已执行 | `internal/api/upgrade_continuity_test.go`（meta/continuity/update policy/协议协商）；`internal/continuity` API restart、host crash restricted 测试；Electron step API restart 终端自动重连；renderer terminal-controller 单测 |
| host 多 slot/handover/adopt/两阶段 ack/host 崩溃/storage move/回滚 | Linux 已执行 | `internal/continuity`: terminal across upgrade、chat across handover/API restart、host crash adoption、manager restart adoption、storage move、apply failure rollback、Stop & Quit；`internal/host/upgrade_test.go`；`internal/sessiond/integration_test.go` |
| daemon PTY/chat/spool/lease/清理 | Linux 已执行；Windows Job/macOS 未实机 | `internal/sessiond/integration_test.go`（终端跨重连/停止/lease 断开释放、chat pending reapply/ack trim、鉴权/协议、idle exit、helper bridge）；`internal/ptyx` 单测；Windows Job/macOS 进程组仅交叉编译/代码检查 |
| runtime 版本槽/stage/apply/GC/rollback/登录自启/on-demand | Linux 已执行 | `internal/runtime/runtime_test.go`；Electron 脚本 stage/apply 0.105、旧槽存活/新槽新会话、失败回滚；`TestRuntimeIdleExitWithoutSessions`；autostart 单测（默认关/显式开关） |
| WSL 专项 T-WSL-01..07 | 部分：Linux 模拟 guest host；Windows/WSL2 未执行 | `TestWSLGuestHostIndependentReconnect`（真实 `icodelet wsl-host` 模拟）、`netproxy` 动态目标测试、`wslbridge`/`localipc` Windows 交叉编译；桌面 wsl-manager 仍持有 bridge 进程（见 IMPLEMENTATION §5.3） |
| 远程 host T-REMOTE-01..05 | 本机第二数据目录模拟已执行；真实远程服务未执行 | `TestRemoteHostModeUpgradeAndOptInRequest`（enroll + host-mode manager + CLI stage/apply + API opt-in upgrade，终端会话保持）；`TestRemoteUpgradeRequiresExplicitOptIn`；服务模板文件存在但未在真实宿主运行；T-REMOTE-03 专用 UI 提示/旧远程首次确认 UI 未实现 |
| 首次 v0.102 迁移 / 降级 T-FIRST / T-DOWNGRADE | 真实打包 Electron + 真正 host v15/API v11 合成 profile 已执行 | legacy 脚本（host v15→v17 保留 Bot Identity+OwnerRuntime、API v11→v14 保留 avatar/protocol、pre-v17 备份；marker/backup/impacted summary/UI ack/live session 阻止降级/silent 0.102 apply 拒绝/Stop & Quit/downgrade-prepare 恢复 host v15 + API v11/清标记）；`internal/runtime` continuity/downgrade 单测；`TestStopAndQuitFinalizesLiveSessionsForDowngrade` |
| 安全 T-SEC-01..07 | Linux 已执行部分；Windows DACL/日志扫描未自动化 | staging 篡改/路径穿越单测、localipc 权限测试、GC pin 测试、受限更新策略测试、spool trim/配额代码、audit 日志；未做 spool 超配额触发自动化、日志秘密扫描自动化、Windows DACL 实机 |
| Windows T-WIN/T-MAC/T-LINUX 平台场景 | Windows/macOS 未执行（环境阻塞）；Linux unpacked 已执行 | `GOOS=windows/darwin go build ./...` 与关键包 `go test -c` 全通过；Linux package 实测。真实 NSIS/文件锁/ConPTY Job/命名管道/DACL/Authenticode、macOS 签名/公证/TCC/LaunchAgent、Linux AppImage/deb/rpm/noexec/systemd 登录未实机执行，详见 report.md 环境阻塞项 |


## 22. v0.104.0 合并复验（2026-12-30）

- `git fetch origin` 确认 `origin/master == 341314c`（v0.104.0）；以 merge commit `4c4e6b4f1d556666cd13fd2a47a9ce6933fa5484` 合入 `feature/session-daemon`（无 rebase）；版本保持 `0.104.0`，未手改 CHANGELOG 发布段落。
- Schema 冲突：hostdata/API 双方原先都占 v16/v13。合并后统一迁移链为 API `v12 → v13（master Bot Identity）→ v14（continuity hosts.protocol）`、hostdata `v15 → v16（master Bot Identity）→ v17（continuity session_owner_runtime）`；v17/v14 同时可条件修复未发布 feature 分支 v16/v13 profile；hostdata 迁移前备份前缀为 `pre-v17`。
- 新增/更新测试：`internal/api` v11/v12→v14、master v13→v14、feature v13→v14；`internal/hostdata` v15→v17、master v16→v17、feature v16→v17；legacy Electron 脚本合成真正 host v15 + API v11 并验证迁移与 `downgrade-prepare` 恢复 host v15/API v11。
- 最终验证结果：`go test -count=1 ./...` 37 包 ok（59.777s）；`go test -race -count=1 ./...` 37 包 ok（1m13.916s）；`go vet`/`gofmt` 通过；renderer tsc 通过、vitest 203 文件/1261 用例、Playwright 116 passed；UI boundaries OK；mobile 12 文件/45 用例；desktop node tests 26 passed；Linux unpacked 打包（v0.104.0）成功；真实 Electron 9/9 步骤 + legacy 4/4 步骤通过（10 张 2560×1440 截图、2 个 WebM）；Windows/Darwin 全包交叉编译及关键包 `go test -c` 通过。
- 环境阻塞保持不变：Windows/macOS/WSL2 实机、Apple 签名/公证/TCC、真实 NSIS/自动更新 feed、AppImage/deb/rpm/noexec/systemd 登录、WSL bridge 迁入 manager、旧 guest/远程确认 UI 等未实机执行，详见 `verification/upgrade-continuity/report.md`。

## 23. v0.105.0 release-prep 复验（2026-12-30）

- 版本统一：`package.json`/`desktop/package.json`/`mobile/app.json` = `0.105.0`；`CHANGELOG.md` 在 `[Unreleased]` 下新增 `## [0.105.0] - 2026-12-30`，未改写 v0.104.0 历史、未移动 tag。
- Floor / 默认来源：`ArchitectureMinVersion = "0.105.0"`（官方 v0.104.0 被视为跨架构降级）；`FromVersion` 默认 `0.104.0`（manager + `EnsureContinuity` + `desktop/README.md`）；打包 Electron 正常启动不依赖 `ICODE_FROM_VERSION`。`IsCrossArchitectureDowngrade("0.104.0") == true`、`("0.105.0") == false`；`DowngradeCheckFor(target=0.104.0)` 在 live 会话下 `allowed=false` 且 `requires` 含 `stop-and-quit` + `downgrade-prepare`。
- 版本耦合脚本：`run-electron-continuity.mjs` 从 `desktop/package.json` 读取当前版本（0.105.0），下一版合成 0.106.0、失败候选 0.107.0，断言所有 slot/路径/rollback；`run-legacy-downgrade.mjs` 保留 v0.102（host v15/API v11）路径并断言升级到 0.105.0、降级回 0.102.0 仍为跨架构降级并恢复 v15/v11；新增 `run-official-v104-downgrade.mjs` 合成官方 v0.104.0 profile（host v16/API v13，含 Bot Identity rows）且不设置 `ICODE_FROM_VERSION`：验证默认 0.104.0→0.105.0、host v16→v17/API v13→v14、avatar 保留、hosts.protocol 默认 2、pre-v17 备份/migration.json、pre-continuity 备份为 v16/v13、首启摘要/ack、downgrade-check(target=0.104.0) 被 floor 与 live 会话阻断、Stop & Quit 后 downgrade-prepare 恢复 v16/v13 并清除 marker。未运行官方 v0.104 打包程序，只验证合成 profile 与恢复后的官方 schema。
- 最终验证结果：gofmt 无输出、`go vet` exit 0；`go test -count=1 ./...` 37 包 ok（1m2.693s）；`go test -race -count=1 ./...` 37 包 ok（1m31.492s）；renderer tsc exit 0、vitest 203 文件/1261 用例（25.61s）、Playwright 116 passed（5.3m）；UI boundaries OK；mobile typecheck + 12 文件/45 用例；desktop node tests 26 passed；Linux package build manifest version `0.105.0`；Electron continuity 9/9（0.106 apply / 0.107 rollback）、legacy v0.102 4/4、official v0.104 profile 4/4；11 张 2560×1440 截图 + 3 个 WebM；Windows/Darwin 全包交叉编译与 24 个关键包 `go test -c` 全通过。
- 环境阻塞项保持：Windows/macOS/WSL2 真实 runtime、Apple 签名/公证/TCC、真实 NSIS/自动更新 feed、非 Linux 安装包/noexec/systemd 登录、WSL bridge manager 归属、旧 guest/远程确认 UI 等未实机执行（ENV-BLOCKED，不标 PASS），详见 `verification/upgrade-continuity/report.md`。
