# iCode 不中断升级 —— 一步到位最终架构设计

- 日期：2026-12-30
- 基线：`feature/session-daemon` @ `484aa55`（`chore(release): v0.102.0`）；`git fetch origin` 后与 `origin/master` 一致，无需同步。
- 本轮性质：只读调研 + 设计；**未修改任何产品代码、依赖、lockfile、测试或迁移**。所有 `path:line` 引用均针对基线 `484aa55`。
- 目标：一次性给出最终形态架构，覆盖 UI、API、host、session owner（daemon）自身升级，以及 Windows / macOS / Linux / WSL / 远程 host 的完整连续性；不再保留任何过渡架构或分阶段假设。

---

## 0. 最终架构一句话结论

**每个 host 运行可多版本共存的会话所有者 `icode-sessiond`（session owner slots）：PTY/ConPTY、chat bridge、harness/ACP 子进程、终端 scrollback/事件序列、turn 流、pending 请求 waiter、background task 实时态、activity ingress、未 ack 事件 spool 全部归它持有；`icodelet` 只做 host 控制面与 `host.db` 唯一写者，通过本地协议同时连接多个 daemon slot，并可在自身版本替换时无损接管所有 slot 的会话；`icode-api` 独立重启（客户端短暂重连）；桌面端由脱离 Electron 的 per-user `icode-runtime` supervisor/launcher 管理版本槽、API/host/daemon 进程、endpoint、WSL 隧道与更新准入；Electron 只是客户端。**

daemon 自身升级通过**版本槽并存**完成：新版本启动为新 slot 只接新会话，旧 slot 保留并继续服务既有会话直到自然结束，随后退役/GC；不迁移 PTY/ConPTY（跨进程迁移在 Windows 不可靠且无必要）。host 与 daemon 之间的协议冻结最小核心（v1 core）+ 能力扩展，保证任意新 host 能接管任意活着的历史 daemon slot。整个体系里唯一无法消除的一次性中断是从 ≤ v0.102.0 旧架构第一次切到新架构的那次（旧进程不具备任何交接能力），按 §5.11 诚实处理；此后所有 UI / API / host / daemon / supervisor 升级均不停止会话。

---

## 1. 目标保证与边界

| 升级对象 | 目标保证 | 备注 |
| --- | --- | --- |
| 桌面应用 / UI（Electron、renderer、安装器） | Electron 退出/替换/重启期间，所有终端的 PTY 子进程、Bot Chat、Group Chat 会话零中断；新 UI 自动重连并恢复视图（终端从 daemon scrollback 快照重建，chat 从 `host.db` durable history + daemon streaming 快照重建） | runtime 与 bridge 运行时不在安装目录；安装器不锁运行中的会话进程 |
| `icode-api`（控制面） | API 重启/升级时客户端短暂重连或自动恢复；本地/WSL/远程 host 自动重连；进行中的会话、turn、pending approval/question、队列、Bot dispatch、Group 协调继续 | host/daemon 会话不依赖 API；API 只重建自己的 `api.db` 编排服务 |
| `icodelet`（host/runtime） | 已有终端、Bot Chat、Group Chat 的进行中 turn 与子进程继续；新会话立即使用新 host 逻辑；host 崩溃后 daemon 存活也能被重启的 host 接管；绝不静默杀会话 | 通过 quiesce → handover → adopt → commit 完成 |
| `icode-sessiond`（session owner / daemon） | 升级不牺牲现有会话：新 slot 服务新会话、旧 slot 保留既有会话直到结束；协议冻结核心保证新 host 可继续接管旧 slot；daemon 崩溃属于 crash recovery 边界 | 不迁移 PTY/ConPTY；旧 slot 随会话结束自然退役 |
| `icode-runtime` supervisor / launcher | 管理器自身重启/升级不影响 API/host/daemon/sessions（子进程 detached + 注册表 + 重新协调） | 默认按需启动（Electron/CLI/设置项），不默认安装登录自启服务；稳定 launcher 承载 |
| WSL guest host | 与本地 host 同等保证：Windows 侧 UI/API 升级、wsl-bridge/隧道重启、guest host 升级、guest daemon 升级均不丢 guest 会话 | guest 内独立 host + daemon slots；wsl-bridge 只做隧道，不再拥有/杀死 guest 进程 |
| 远程 host | 提供与本地相同的 host + daemon slot 机制；升级由管理员/OS 服务或显式授权的 API 协调触发；API/host 协议区间 + capability 降级 | 机制差异见 §9.5；远程 host 服务由管理员管理，不受桌面“默认不登录自启”影响 |
| 首次从 v0.102.0 升级 | 明确告知并界定：这一次切换会停止当时运行中的会话（旧进程无法交接）；发布说明 + 首次启动摘要 + 写入连续性标记；之后所有升级满足上表 | §5.11 |
| 跨架构降级（≤ v0.102.0） | 不支持保留会话；不允许静默降级；有活跃会话默认阻止；必须先显式 Stop & Quit，再按备份/恢复契约准备旧版兼容状态 | §7.3、§8 |

**明确不承诺（crash recovery 边界，§5.10）**：机器重启/断电、daemon 崩溃、文件系统损坏时进行中 turn 的无损恢复；PTY/ConPTY 句柄跨进程迁移（选择版本槽共存而非 live handover）；跨架构降级保留会话（仅支持 Stop & Quit + 备份恢复，§7.3）。

---

## 2. 现状证据（为什么需要这些机制）

### 2.1 当前进程与所有权

```
Electron main (desktop/main.cjs)
├─ spawn icode-api  run --listen 127.0.0.1:<random> --tls-* --data-dir <profile>   [api.db, admin.token, master.key, tls/]
├─ spawn icodelet   run --data-dir <hostData> --location-file ... --api-ca ...      [host.db, host.lock, providers/, activity/]
│    ├─ ptyx.Manager（PTY/ConPTY 句柄、scrollback、终端子进程）
│    ├─ agentbridge.Supervisor → node(icode-bridge.mjs)（单进程承载全部 chat）
│    │    └─ harness/ACP 子进程（claude/codex/opencode/pi/antigravity）
│    └─ activity.Service（loopback 随机端口 ingress + 内存 token + hook 资产）
└─ per-WSL-distro: icodelet.exe wsl-bridge → wsl.exe → guest icodelet run --serve
```

- Electron 拥有 runtime：`desktop/main.cjs:63-68` 从安装目录 `resources/runtime/bin` 取二进制（打包见 `desktop/electron-builder.cjs:50-56,104-107`）；启动顺序见 `desktop/main.cjs:525-609`（迁移 legacy → `local-cert` → 随机端口 → spawn API → `waitForApi` → 读 `admin.token` → 重写 `host.json` 的 `apiUrl`（339-346,564）→ enroll → 启动 host → `waitForHost` → WSL manager）。
- bridge 用 Electron 自带 Node：`desktop/main.cjs:588-597` 设置 `ICODE_BRIDGE_NODE = process.execPath`、`ICODE_BRIDGE_ENV={"ELECTRON_RUN_AS_NODE":"1"}`；`server/cmd/icodelet/main.go:339-347` 拼 `[node, script]`。
- 进程不是 detached：`desktop/main.cjs:217-225` `spawnRuntime`；中途重试见 `242-277`；WSL bridge 见 `desktop/wsl-manager.cjs:437-540`。
- 资源所有权（现状）：host.db 与 `host.lock` 归 `icodelet`（`server/internal/host/agent.go:133-137`；`hostdata/store.go:21-72`，SQLite WAL、单连接、`synchronous=FULL`）；PTY/ConPTY 与 2 MiB scrollback 在 `icodelet` 进程内 `ptyx`（`ptyx/manager.go:9-15,63-107,160-190`；`ptyx/session.go:125-180,382-439`；Windows 绑定 `conpty_windows.go:27-173`）；chat bridge 由 `agentbridge.Supervisor` 通过 stdio 启动并持有（`agentbridge/supervisor.go:50-171,263-282`；`bridgewire/client.go:61-181`）；bridge 内 adapter 持有全部 harness 子进程 stdio（`bridge/src/process/child.ts:10-59`；`bridge/src/sessions/manager.ts:134-138`）；activity ingress 在 `icodelet` 进程内（`activity/service.go:102-180,181-278`）；provider ephemeral home 由 host 创建并 `Sweep` 全删（`provider/materialize.go:75-125,291-343`；`session/service.go:309-314`）；跨主机编排归 `icode-api` 的 `api.db`（`api/server.go:72-135`；`api/store.go:14-17`；`bot_dispatch_service.go:117-164`；`bot_group_service.go:138-200`）。

### 2.2 退出 / 更新链路（当前会停会话的原因）

- 非 macOS 关窗即 `app.quit()`（`desktop/main.cjs:1960-1962`）；`before-quit`（1954-1958）调用 `stopEmbeddedRuntime()`（611-645）：先 `wslManager.dispose()`（`wsl-manager.cjs:706-716` → `killChild` 380），再按 host、api 顺序 `child.kill('SIGTERM')`（631-632），不等待退出。Windows 上 Node 的 `kill('SIGTERM')` 是强制终止，Go 的 signal handler / `Service.Close` 不保证执行。
- 更新：`installUpdate` → `autoUpdater.quitAndInstall(true, true)`（`desktop/main.cjs:990-996`）；`autoDownload=false`、`autoInstallOnAppQuit=false`（1043-1044）；E2E 自动装见 1098-1103；renderer 走 preload `updates.*` 与 `use-updates.ts`，Settings 仅有 `Restart & install`（`SettingsPage.tsx:784-829`）。安装器会替换安装目录（含 runtime 二进制）。
- `icodelet` 收到 ctx 取消或退出后：`Agent.Run` 返回并 `defer a.service.Close()`（`host/agent.go:254-296`）；`Service.Close`（`session/service.go:353-396`）先 `RecoverActive` 把所有 `starting/live` 标 `unavailable/host_restarted`（366；`hostdata/sessions.go:251-262`），再 `pty.Close`（372）杀全部 PTY/子进程，`chat.Close`（375）关 bridge stdin → bridge 退出（`bridge/src/main.ts:25-38`）→ `SessionManager.shutdown` → adapter `closeChild`（Unix 杀进程组、Windows `taskkill /T /F`，`child.ts:24-59`）。
- 下次启动 `Service.Start`（`session/service.go:291-350`）：`providerFiles.Sweep`（312，删 `providers/ephemeral/*`，`materialize.go:291-343`）、`RecoverActive`（316）、`AcknowledgeTerminal`（321）、`ExpirePendingRequests`（324）、`FailOpenTurns("host restarted before the turn ended")`（327）、`SettleOpenWork("unverifiable")`（330）。

### 2.3 API 重启的既有韧性 与 缺口

- 本地 host：连接断开走 `Agent.dropConn`（`host/agent.go:479-524`）：取消订阅、detach 终端（不杀 PTY）、取消 repo 操作；**不关闭 service/PTY/bridge**；`Agent.Run` 自动重连（254-296）。API 重启后 renderer 的 `HostEventsController` 自动重连并 `onSync()`（`shared/client/events/host-events-controller.ts:206-300`）；`ChatHistory` 返回 `turns/items/requests/streaming`（`session/chat_runtime.go:1080-1125`）；pending approval/question 同时在 `chat_requests` 表和 host 内存 waiter 中（`agentbridge/runtime.go:220-300`），回答路径 `session.respondChat`（`chat_runtime.go:985-1028`）；Group 服务启动把 `delivering→queued` 并按 500ms 轮询 host（`bot_group_service.go:138-200`；`bot_group_turns.go:397-538`）；dispatch 启动清理超时 `starting` 并轮询（`bot_dispatch_service.go:117-164,930-1025`；`bot_dispatch_store.go:558-563`）。
- 缺口：
  1. renderer 终端 `TerminalController.handleClose` 进入 `disconnected` 后不自动重连（`shared/terminal/terminal-controller.ts:453-472`）。
  2. WSL guest `Agent.ServeListener` 只接受一个连接（`host/agent.go:299-350`），`serveConn` 结束即返回 → `runAgent` 返回 → `defer agent.Close()`（`cmd/icodelet/main.go:180`）杀会话；wsl-bridge 的 pump 结束会 `guest.Close()`（`wslbridge/bridge_windows.go:144-203,554-570`）。
  3. API 端口每次 Electron 启动随机（`main.cjs:316-337,546`），只重写一次 `host.json`（339-346,564）；`icodelet` 在 `host.New` 时一次 `LoadIdentity`（`host/identity.go:45-78`），重连不会重读；host 跨 UI 重启存活时无法跟随新端口。
  4. host↔API 协议精确相等（`protocol/envelope.go:16-17` `Version=2`；`api/hostws.go:69-70`），`unsupported_version` 被 host 视为永久错误（`host/agent.go:627-638`）。
  5. host.db v15 / api.db v11 打开时拒绝更高 schema（`hostdata/store.go:126-132`；`api/store.go:456-461`），旧二进制不能读新 schema。

### 2.4 为什么不能“重启后原样恢复”（物理约束）

1. **PTY/ConPTY 与子进程**：`ptyx.Session` 持有 master fd/HPCON、reader、waiter、ring、subscriber；没有 export/import；Windows ConPTY 的 `HPCON`/管道无法跨进程安全移交；Unix 传 fd 不足以恢复 waiter/termios/observer/ring。
2. **bridge 管道与进程树**：`bridgewire.Start` 用 `StdinPipe/StdoutPipe`（`bridgewire/client.go:61-110`）；stdin `end` 即触发 bridge 关闭（`bridge/src/main.ts:37`）；harness 子进程 stdio 归 bridge，`closeChild` 在关闭时杀进程组/进程树。
3. **activity ingress 绑定启动时环境**：hook URL/token 是在 `Prepare` 时写入子进程 env/`--settings` 的（`activity/service.go:181-278`）；host 重启换成新端口/token 对已启动 harness 失效。
4. **provider ephemeral home 会被新 host 全量 Sweep**（§2.2 最后一条）。
5. **host.db 单写者与互斥锁**：`host.lock` + SQLite 单连接；不能同时运行新旧两个 `icodelet` 写同一数据目录。
6. **bridge 依赖安装目录里的 Electron 可执行文件**（§2.1）：Windows 安装器运行时该 exe 被锁；升级覆盖会与运行中的 bridge 冲突。

### 2.5 现有验证设施（可复用）

- Go 单测（177 个 `_test.go`，CI Linux/macOS `-race`、Windows）；桌面 shell 单测（`node --check`、`wsl-manager.test.cjs`、`clipboard-files.test.cjs`，`ci.yml:455-486`）；渲染层 Vitest + Playwright 浏览器 E2E；三平台打包 smoke（隔离 `ICODE_PROFILE_DIR`、`ICODE_WSL=0`、`ICODE_SMOKE=1`，`ci.yml:527-533,607-625,728-735`）。
- 真实更新 E2E：仅 Windows NSIS（`tests/release/update-e2e-win.cjs`，本地静态 feed + `ICODE_UPDATE_FEED_BASE_URL`/`ICODE_UPDATE_E2E*`，钩子在 `main.cjs:53-60,1011-1129,2009-2012`）。
- 真实 Electron 夹具：`verification/chat-ui/harness.mjs`（Playwright `_electron.launch`、隔离 profile、`ICODE_EMBEDDED_PORT`、fake provider `fake-provider.mjs`、fake codex、真实 Go runtime/bridge/host.db）；`verification/bot-harness-switch/` 有同类夹具与录屏/截图约定。

---

## 3. 最终目标架构

### 3.1 进程模型（桌面 + 本地 host + WSL + 远程 host）

```
每个用户（桌面，默认按需启动）:
Electron 启动 / 用户显式启动 /（可选设置开启后）登录项
  └─ icode-runtime-launcher（稳定小 shim，读 current.json）
       └─ icode-runtime@<ver>（版本化 manager：协调/注册/升级/准入；detached 常驻至空闲/Stop & Quit）
   │ 控制 socket + 状态文件（detached 子进程注册表）
   ├─ icode-api@<ver>        [api.db, admin.token, master.key, tls/；稳定端口]
   ├─ icodelet@<ver> (local) [host.db, host.lock；hostId=local]
   │     ├─ icode-sessiond@<verA> slot A  [PTY/ConPTY、bridge、harness、activity、spool]
   │     └─ icode-sessiond@<verB> slot B  [并存；旧会话留旧 slot，新会话用 preferred]
   └─ wsl-bridge (per distro，隧道 + guest runtime staging，不拥有 guest 进程)
        └─ guest(WSL): 按需拉起的 detached guest host + icode-sessiond@<verA/B> slots

Electron shell（UI，可独立退出/替换/升级）
  └─ 读取 runtime-endpoint.json；proxy /v1 → icode-api；renderer WebSocket 直连 API

远程 host（无桌面）:
OS 服务（systemd/launchd/Windows 服务，管理员配置）或管理员 CLI
  └─ icode-runtime@<ver>（同一二进制，host 模式）
       ├─ icodelet@<ver> [host.db, host.lock]
       └─ icode-sessiond@<verA/B> slots
```

### 3.2 组件职责与所有权表

| 组件 | 职责 | 不负责 |
| --- | --- | --- |
| Electron / renderer | 窗口、协议代理、`/v1` 转发、更新 UI、自动重连（事件/终端/聊天/Group） | 不 spawn/停止任何 runtime 进程；不持有会话状态 |
| `icode-runtime`（manager）+ launcher | 安装/校验/暂存 runtime 版本槽；维护 `current.json`、pin/GC；启动/协调/detached 注册 API/host/daemon slots/WSL bridges；endpoint/TLS/token 文件；更新准入与升级编排；Stop & Quit；崩溃后 reconcile | 不持有 PTY/chat/DB；不直接写 host.db/api.db；manager 自身重启不影响子进程 |
| `icode-api` | 控制面 API、认证、hosts/providers/users、`api.db`、Bot dispatch、Group 协调、UI 连接 | 不持有会话进程；不写 host.db |
| `icodelet`（host 控制面） | `host.db` 唯一写者与迁移；workspace/git/fs/repo ops；session 生命周期元数据、队列、bot/group 本地逻辑；API 控制连接与事件转发；**daemon slot 路由**（`sessionId/incarnationId → slot`）；host 自升级 quiesce/handover/adopt/commit；provider 解析与 ephemeral home 创建 | 不持有 PTY/harness/bridge/activity ingress；不直接杀/重启 daemon；不写 daemon spool |
| `icode-sessiond`（session owner，版本槽） | 见下方逐项资源 | 不打开 host.db；不写 api.db；不做业务 RPC/workspace 操作 |
| `wsl-bridge`（桌面侧） | WSL 隧道、guest runtime 版本推送、API 端口变化时重定向 guest 代理；发现 guest host 监听并转发 | 不拥有/不杀死 guest host/daemon；不持有会话 |
| 远程 host runtime manager | 与桌面 supervisor 同一套版本槽/协调逻辑；由 OS 服务/管理员触发 | 无 Electron；不自动升级除非管理员开启 |

**资源逐项归属：**

| 资源/状态 | 所有者 | 持久化 | 说明 |
| --- | --- | --- | --- |
| PTY/ConPTY 句柄、终端子进程（shell/terminal harness） | sessiond slot | 进程级；随会话结束/daemon 崩溃消失 | Windows 放 Job Object（`KILL_ON_JOB_CLOSE`）；Unix 独立进程组/session；崩溃后不 reattach |
| 终端 scrollback ring（2 MiB 默认）、输出扇出、lag 通知 | sessiond slot | 内存有界 | attach 返回 snapshot + 起始 seq；慢消费者收到 `lagged{droppedBytes}` |
| 终端 input lease / resize / 写入 | sessiond slot | 内存 | host 只做 relay |
| 终端/聊天事件单调序号 `seq` 与 attach 游标 | sessiond slot | git daemon 内存 + spool | 每会话 `seq` 单调；host 用游标重放 |
| chat bridge 进程（`icode-bridge.mjs` + 固定 Node 运行时） | sessiond slot | 进程级，随 slot 版本 pin | 同一 slot 可承载多个 chat；不同 slot 可并行多个 bridge/版本；不再依赖 Electron 可执行文件 |
| harness/ACP 子进程（claude/codex/opencode/pi/antigravity）与 stdio | sessiond slot（经 bridge） | 进程级 | 子进程清理与崩溃边界由 daemon 的 Job/cgroup/进程组负责 |
| 进行中 turn 的实时流、bridge `seq`、streaming 文本、`provider_handle` 观察 | sessiond slot | 内存 + 未 ack spool | `provider_handle` 变更同步事件给 host 落库 |
| pending permission/question 的运行期 waiter | sessiond slot | 内存（阻塞 bridge） | 稳定 `requestId`；host 重启不丢；DB 行在 host |
| background task / subagent 实时状态与事件 | sessiond slot | 内存 + spool | durable 投影在 host `chat_items` |
| activity ingress（loopback HTTP 端点）、每会话 token、Claude/OpenCode hook 资产、活动内存态与 unread | sessiond slot | 进程级；资产文件在 hostData/activity/<slotId>/ | 每个 slot 独立端口/资产目录；host 不再为 adopted 会话启动 ingress |
| provider ephemeral home **创建**（凭据物化） | `icodelet` | hostData/providers/ephemeral/<incarnation> | 需要 API 凭据解析；host 把路径与清理职责交给 daemon |
| provider ephemeral home **删除** | sessiond slot（会话结束） + host Sweep 兜底 | 目录 | host Sweep 排除 daemon 注册表 active incarnations |
| 未 ack 聊天/控制事件 spool、slot 注册表 | sessiond slot | hostData/sessiond/spool/<slotId>/、slots/<slotId>.json | 0600/0700；配额；ack 后截断 |
| `host.db`（schema/migration/备份）、`host.lock` | `icodelet` 唯一写者 | 持久 | 含 sessions/turns/items/requests/queue/bots/groups/review/worktrees + 新增 `session_owner_runtime` 游标表 |
| workspace/git/fs/browser、repo ops、storage-move、provider 解析 | `icodelet` | — | 业务 RPC |
| Bot/Group 本地逻辑（Wake/Seat/Session/RPC） | `icodelet` | host.db | API 侧编排在 api.db |
| 跨主机编排（hosts/tokens/providers/users/dispatch/group rooms） | `icode-api` | api.db | 重启后从 api.db 重建并轮询 host |
| runtime 版本槽、manifest、pin、GC、`current.json`、endpoint、manager 控制 socket、WSL bridge 注册 | `icode-runtime`（桌面/远程 OS 服务） | runtimeRoot/state | 与安装目录、host 数据目录分离 |
| 更新下载/安装（app 包） | Electron + `electron-updater` | — | 安装器只替换 app 目录，不触碰 runtimeRoot |

**原则**：*sessiond 拥有“进程与实时流”；icodelet 拥有“持久产品状态与业务逻辑”；icode-api 拥有“跨主机编排”；icode-runtime 拥有“版本与进程生命周期”；Electron 只是客户端。*

### 3.3 daemon 版本槽、路由与协议冻结核心

- 一个 host 可同时运行多个 `icode-sessiond` slot（版本 A/B/…）。每个 slot 有唯一 `slotId`、独立注册文件、独立 socket/管道、独立 activity ingress、独立 spool、独立 bridge/Node 资产 pin。
- `icodelet` 通过 `session_owner_runtime`（host.db）和 slot 注册表维护 `sessionId/incarnationId → slotId` 路由，同时连接所有活跃 slot。RPC 按会话路由；`session.list` 可在接管时枚举全部。
- 新 session 创建时：host 读取 runtime 的 `current.json` 中的 `daemonVersion`；若 host 自身支持该 daemon 版本（协议区间 + 必需 capabilities），且当前没有该版本的活跃 slot，则从 `runtimeRoot/versions/<ver>/icode-sessiond` 启动新 slot（detached）；否则沿用上一个兼容 slot（或创建上一个兼容版本 slot）。旧 slot 不因新版本出现而停止；当旧 slot 的会话数归零且空闲超时，slot 自行退出并删除注册文件；代码目录由 GC 回收。
- **冻结核心协议**：`sessiond` 协议 v1 core 永久向后兼容（handshake、session.list/spawn/attach/ack/stop、pty.*、chat.prompt/steer/cancel/respond/commands、events/request/error、activity.*、shutdown）。新功能只做**增量方法 + capability 声明**；host 必须永久支持 v1 core，以及所有它可能接管的 slot 的协议版本（通过 manifest `daemonProtocolMin/Max` 与 host 支持区间判断）。这正是旧 slot 可以跨多个 host 版本长期存活的前提。若未来确实必须破坏核心（“daemon era 断裂”），只能通过 §5.5 的显式强制停止流程处理，属极少数例外；默认永不发生。
- **bridge 协议**只在 slot 内部（daemon ↔ bridge）使用，与 host 无关；slot 版本附带自己的 `icode-bridge.mjs` 与独立 Node 运行时（runtimeRoot 下按内容寻址/版本共享），因此 bridge 可以随 slot 演进而不影响 host，也不影响旧 slot 会话。
- **PTY/ConPTY 不跨 slot 迁移**：旧 slot 继续持有旧 PTY 是最安全、跨平台一致的“交接”；host 只切换路由与新会话的 preferred slot。

### 3.4 runtime 版本槽、目录布局、endpoint、启动与发现

**目录（桌面默认；均可用环境变量覆盖以隔离测试）**

| 用途 | 默认路径 | 说明 |
| --- | --- | --- |
| 安装目录 | Electron app（Windows NSIS / macOS .app / Linux AppImage 或 /usr） | 只含 UI 与 bootstrap payload；安装器更新只影响这里 |
| runtime root | Windows `%LOCALAPPDATA%\iCode\runtime`；macOS `~/Library/Application Support/iCode/runtime`；Linux `${XDG_DATA_HOME:-~/.local/share}/iCode/runtime`；覆盖 `ICODE_RUNTIME_DIR` | 含 `versions/<ver>/`、`current.json`、`pins/`、`state/`、`bin/icode-runtime-launcher`；不随 host 数据目录移动 |
| profile（现有） | `appData/iCode` 或 `ICODE_PROFILE_DIR` | `api.db`、`admin.token`、`master.key`、`tls/`、`runtime-endpoint.json`、`logs/`、WSL 配置；仍是 host 默认数据目录（可被 storage-move 移动） |
| host 数据目录 | `readHostDataDir()`（可被 storage-move） | `host.db`、`host.lock`、`host.json`、`providers/`、`activity/`、`sessiond/`（注册表/spool）、`worktrees/` |
| WSL guest runtime root | `$HOME/.icode/runtime`（guest 内） | guest `icodelet` + `icode-sessiond` + Node/bridge 版本槽 |
| 运行期 socket 目录 | Linux `$XDG_RUNTIME_DIR/icode/`；macOS `$TMPDIR/icode-<uid>/`（0700）；回退 runtimeRoot/run；Windows 命名管道 `\\.\pipe\icode-sessiond-<hostHash>-<slotId>` | 避免 macOS 104 字符 Unix socket 路径限制；registry 中记录完整地址 |

**版本槽 content manifest**（`versions/<version>/manifest.json`，随 app 签名/哈希校验）：

```json
{
  "version": "0.110.0+abcd1234",
  "apiProtocol": {"min": 2, "max": 3},
  "hostProtocol": {"min": 2, "max": 3},
  "daemonProtocol": {"min": 1, "max": 1},
  "components": {
    "icode-api": {"path": "bin/icode-api", "sha256": "…"},
    "icodelet": {"path": "bin/icodelet", "sha256": "…"},
    "icode-sessiond": {"path": "bin/icode-sessiond", "sha256": "…"},
    "icode-runtime": {"path": "bin/icode-runtime", "sha256": "…"},
    "icode-bridge.mjs": {"path": "bridge/icode-bridge.mjs", "sha256": "…"},
    "node": {"path": "node/node", "sha256": "…"},
    "wsl": {"guestBinaries": ["wsl/icodelet-linux-amd64", ...], "sha256": "…"}
  }
}
```

- **暂存/校验**：Electron 更新下载完成后（或首次安装启动时）把 `process.resourcesPath/runtime` 交给 manager `runtime.stage`：manager 校验 manifest 每个文件 sha256/平台签名（Windows Authenticode/macOS codesign），拒绝符号链接/路径穿越，原子落盘到 `versions/<ver>/`（0700），写 `available.json`。运行中的目录不可变；不覆盖已有版本。
- **`current.json`**：`{apiVersion, hostVersion, daemonVersion, supervisorVersion, updatedAt}`；由升级编排按顺序更新（见 §5），只有兼容性检查通过才推进 preferred daemonVersion。
- **pin / 注册**：每个长驻进程（API/host/daemon slot/WSL bridge）在 `runtimeRoot/state/processes/` 或对应 host registry 中登记 `{role, version, pid, processStartTime, endpoint, hostId, startedAt}`；manager 自身也写 `state/manager.json`。版本目录被 pin 时 GC 不删除。退出/死亡后 pin 清理用 pid + `processStartTime` 校验（防 PID 复用）。
- **GC**：保留 `current`、`previous`（可配置额外保留窗口，如最近 2 个发布版本）、所有有活跃进程/会话的版本；仅在无 pin 且文件不被占用（Windows `ERROR_SHARING_VIOLATION` 视为占用）时删除；校验路径始终位于 runtimeRoot 下。
- **launcher 与 manager 重启/升级**：稳定 `bin/icode-runtime-launcher`（极小二进制，读 `current.json` 启动 `versions/<v>/bin/icode-runtime --service` 并转发信号/重启失败子进程）默认由 Electron/CLI 按需拉起；仅在用户开启“登录后启动 runtime”设置后才由 per-user 登录项拉起。manager 重启/升级时：所有长驻子进程以 detached 方式创建、独立于 manager 进程组/Job，登记于 state；新 manager 启动后读取 registry 与 endpoint，接管/补拉缺失组件，不向已有进程发信号。因此 manager 自身可安全升级。若登录项存在，其配置需避免把子进程纳入会被 `Restart`/stop 连坐杀死的 scope（systemd `KillMode=process` 或为子进程建独立 scope；launchd 只跟踪 launcher；Windows 计划任务启动的 detached 子进程不随任务结束终止；详见 §9）。
- **endpoint**：`<profile>/runtime-endpoint.json`（0600）：`{version, apiUrl, caPath, certFingerprint, adminTokenPath, managerSocket, hostId, apiPid, startedAt}`。API 优先绑定持久化端口（首次选空闲端口后持久化在 `state/api-endpoint.json`）；端口冲突时才换端口并原子更新 endpoint；`localcert.Ensure` 继续复用 `<profile>/tls` 证书（`server/internal/localcert`）。
- **host 发现 API endpoint**：`host.json` 仍保存 `hostId/hostToken/apiUrl` 初始值，但 `icodelet` 每次重连前读取 endpoint 变化（manager 通过控制通道推送 `api.endpoint` / host 监听 `runtime-endpoint.json` + 定期校验；WSL guest 通过 wsl-bridge 的稳定 guest 代理，不依赖端口不变）。避免现状“只读一次 host.json”。
- **认证**：API 继续使用 loopback TLS + `admin.token`（0600）+ host token（`host.json` 0600）+ ticket WS；Electron 代理注入 admin token 的方式不变；证书指纹 pin 不变；端口变化时新 fingerprint 写入 endpoint 并推送给 Electron，renderer 收到 `runtime:endpoint` 后重连（或重载）。
- **启动方式（决定 #2：默认按需启动，登录自启默认关闭）**：
  - 默认**不安装/不启用任何登录自启项**。Electron 启动（或用户执行 `icode-runtime` CLI）时探测 manager 控制 socket；未运行则按需启动 launcher/manager；manager 再拉起 API/host（首次启动时完成版本槽初始化/enroll）。
  - 普通 Quit 后，只要仍有 live 会话（host/daemon 或 WSL guest），manager 保持 detached 运行（不依赖 Electron 存活）；无 live 会话且无 UI 时，manager 可在空闲超时（如 5 分钟）后以退出码 0 退出，下次启动重新协调。会话关闭不因 manager 空闲退出而受影响。
  - 用户可在设置中显式开启“登录后启动 runtime”：manager 安装并启用 per-user 登录项——macOS `~/Library/LaunchAgents/dev.icode.runtime.plist`（label `dev.icode.runtime`）；Linux `~/.config/systemd/user/dev.icode.runtime.service`（不可用时回退 `~/.config/autostart/dev.icode.runtime.desktop`）；Windows 当前用户登录计划任务（无管理员权限）。登录项只运行 launcher/manager，不直接监管会话子进程；登录项配置为仅在非零退出/崩溃时重启（launchd `KeepAlive SuccessfulExit=false`、systemd `Restart=on-failure`、计划任务不自动重试），且 manager 需 `--at-login` 启动（清除 `desired.stopped`）。
  - 关闭设置：删除登录项配置；不影响当前正在运行的 manager/会话（需要停止会话仍用 Stop & Quit）。
  - Stop & Quit：先写 `state/desired.json={stopped:true}`，按 §8 有序停止全部会话与进程，manager 以 0 退出；即使登录项存在也不会立即拉起；下次 Electron 启动/显式 CLI/下次登录（若登录自启开启）清除标记并启动。
  - manager 崩溃：若登录项已启用，由登录项/系统服务重启；未启用时，Electron 若打开则由其看门狗重启 manager，若 Electron 已退出则子进程（API/host/daemon/WSL bridge）继续存活，直到下次 Electron/CLI 启动 manager 时从 registry 接管。
  - 卸载/关闭登录自启：由 app/manager 清理登录项与 runtime 槽；默认不留下启动痕迹。详见 §8、§9、`TEST-MATRIX.md` T-AUTOSTART-*。

### 3.5 WSL 架构

- Windows manager 持有每个 distro 的 `wsl-bridge`（detached，有 registry）；它只做三件事：
  1. 把新 runtime 版本槽推送到 guest `$HOME/.icode/runtime/versions/<ver>/`（现有 sha 校验 + 原子 `mv` 思路，`wslbridge/bridge_windows.go:368-408`）；
  2. 确保 guest 内有独立、脱离 `wsl.exe` 生命周期的 `icodelet` 与 daemon slots（由 wsl-bridge 按需拉起 detached guest host：guest 内用 `setsid`/nohup + pidfile，或 guest 已有 systemd --user 时用其启动；guest host 监听一个仅 WSL 可达地址 + TLS/secret，写 `guest-endpoint.json`）；
  3. 发现 guest listener 并建立 API↔guest 隧道；API 端口变化时更新自己的转发目标；断开后自动重连，绝不 `guest.Close()` 杀 guest 进程。
- guest `icodelet` 的 `--serve` 改为循环接受连接（每次 API 断线只是 tunnel 断开，host/daemon 不动）；`host.json` 中的 API URL 指向 guest 内稳定代理地址（由 wsl-bridge 维护并重定向到当前 Windows API endpoint），解决随机端口/只读一次问题。
- guest daemon slots 与本地完全同构（Unix socket in guest、spool/registry 在 guest hostData）；guest host 升级同样 quiesce→adopt；guest daemon 槽版本由 guest host 从 guest runtime root 选择。Windows 侧升级/重启 `wsl-bridge` 或 API 不影响 guest 会话。
- 限制：WSL 未运行/被注销时进程仍会消失（crash boundary）；guest 监听地址需绑定到 WSL 虚拟网络/网关可达接口，不能暴露到宿主机 LAN（安全见 §10）；WSL1 不支持（与现状一致，按 WSL2 设计）。

### 3.6 远程 host

- 远程 host 安装与桌面相同的 runtime bundle，由 OS 服务（systemd/launchd/Windows 服务，管理员配置）运行 `icode-runtime`（无 Electron 的 host 模式），或管理员手工使用 `icode-runtime` CLI。
- 机制相同：`icodelet` + 多 `icode-sessiond` slots + host.db 单写者 + 接管/提交/回滚 + 冻结 daemon core；API 地址固定（host.json 配置）。
- 升级触发差异：没有桌面 App 更新通道，由管理员 `icode-runtime stage <bundle>` + `apply` 触发；或当 host 管理员显式启用 `allowRemoteUpgrade` 时，API 可调用 `host.upgrade`（带影响列表与协议兼容检查，默认关闭）。旧远程 host 若低于 API 支持协议窗口，API 保留其行并显示“需升级 host”，不删除/不静默断开会话；升级只能由管理员完成。
- 风险：远程主机若长期不升级，只能停留在兼容窗口内；窗口之外的协议能力不可用，但会话继续由本地 host 运行（API 不连接）。管理员升级时同样的连续性保证（不杀会话）。

---

## 4. 本地协议草案（sessiond ↔ icodelet / supervisor）

### 4.1 传输与认证

- **传输**：Linux/macOS Unix domain socket（目录 0700、socket 0600，路径见 §3.4）；Windows 命名管道 `\\.\pipe\icode-sessiond-<hostHash>-<slotId>`，DACL 仅当前用户；WSL guest 内 Unix socket。daemon 不监听任何 TCP。
- **token**：daemon 启动时生成 32 字节随机 token 写 `<hostData>/sessiond/slots/<slotId>.token`（0600，拒绝符号链接）；客户端首帧必须带 token。token 随 daemon 进程生命周期有效，slot 退出即删除。
- **对端校验**：Unix 校验 peer UID（`SO_PEERCRED`/`LOCAL_PEERCRED`）；Windows 校验 DACL + 记录 `GetNamedPipeClientProcessId`；slot 注册文件 0600。
- **slot 发现**：`icodelet` 扫描 `<hostData>/sessiond/slots/*.json`：`{slotId, version, pid, processStartTime, protocolMin, protocolMax, capabilities, socketOrPipe, startedAt, sessionCount}`。校验 pid 存活 + start time 匹配 + 能握手；否则判定 stale：杀残留进程组/Job（若可见且属于我们记录的 pgid/job）、删除注册/token/spool，并按 crash recovery 处理其会话。
- **WSL guest host listener 认证**：guest host 用自签 TLS（guest 内生成/持久化）+ 256-bit 每次连接 secret；wsl-bridge 只信任 pin 的 guest 证书；绑定 WSL 虚拟接口地址（尽量非 `0.0.0.0`），不暴露 LAN。

### 4.2 握手与版本协商

`daemon.hello`：

```json
{
  "client": "icodelet",
  "clientVersion": "0.110.0+abcd",
  "hostId": "hst_…",
  "protocolMin": 1,
  "protocolMax": 1,
  "capabilitiesWanted": ["activity.v1", "terminal.lease.v1", "chat.steer.v1"]
}
```

`daemon.hello.result`：

```json
{
  "slotId": "sd_…",
  "daemonVersion": "0.110.0+abcd",
  "protocol": 1,
  "protocolMin": 1,
  "protocolMax": 1,
  "capabilities": ["activity.v1", "terminal.lease.v1", "chat.steer.v1", "spool.v1"],
  "sessions": [{"sessionId":"ses_…","incarnationId":"inc_…","kind":"chat","runtimeId":"rt_…"}],
  "spool": {"maxBytesPerSession": 67108864, "maxTotalBytes": 1073741824}
}
```

- 版本必须落在双方区间交集；无交集返回 `unsupported_protocol{supportedMin, supportedMax}`，host 不使用该 slot（不杀它；若它持有会话则视为不可接管，触发显式告警/升级流程）。
- 所有可选能力通过 `capabilities` 协商；host 不认识的方法不调用，daemon 不认识的请求返回 `unsupported_method`。核心方法永不删除/改变语义（冻结 core）。

### 4.3 方法与事件（草案）

**会话控制**

- `session.list` → 当前 slot 全部会话摘要（id/incarnation/kind/runtimeId/pid/state/sessionCount/lastSeq/streaming/pendingRequests/providerHandle/activity/startedAt/assetVersions）。
- `session.spawn {sessionId, incarnationId, kind, spec}` → `{runtimeId}`。`spec`：
  - terminal/shell：`{argv, cwd, env, cols, rows, scrollbackBytes?}`（host 已解析 harness/provider/activity 之外的参数；activity 相关由 daemon 注入，见下）；
  - chat：`{harness, harnessVersion, capabilities, launch: {program,args,env,cwd}, model, effort, permissionMode, instructions, providerHandle?, cleanupPaths[], activity: {harness...}}`；
  - 统一含 `bridgeAssetVersion`（slot 决定）、`providerEphemeralDir?`（daemon 退出/结束负责删除）。
- `session.attach {sessionId, incarnationId, sinceSeq?}` → chat：`{nextSeq, streaming, pendingRequests[], activity, providerHandle, runtimeId, sessions...}`；terminal：`{snapshot, truncated, droppedBytes, cols, rows, nextSeq, inputLeaseOwner}`。之后事件通过订阅流推送（`seq > sinceSeq` 从 spool/ring 重放，再 live）。
- `session.ack {sessionId, incarnationId, throughSeq, commit?: bool}`；默认只在 host.db 提交后发送；`commit` 用于两阶段接管（§5.4）。
- `session.detach`（解除订阅，不停会话/不删 spool）、`session.stop {sessionId, incarnationId, requested: true, reason}`（优雅停：chat cancel/close、terminal terminate）、`session.remove {…}`（确认删除并清 spool/provider dir）。
- `session.error {sessionId, code, message}`（含 `journal_overflow`）。

**终端**

- `pty.attach {sessionId, clientId, cols, rows}` / `pty.detach` / `pty.input {data}` / `pty.resize {cols, rows}` / `pty.lease {action: acquire|takeover|release}`；事件 `pty.data {seq, data}`（大块走二进制帧）、`pty.lagged {seq, droppedBytes}`、`pty.exit {seq, code, requested, signal?}`。host 把 API 的终端 WS 流原样 relay（保持现有 snapshot/chunk 语义，`api/wsapi.go:134+`、`host/terminal.go:13-78`）。
- `pty.observer` 语义（OSC 活动解析）在 daemon 内执行，不再经过 host。

**聊天**

- `chat.prompt {sessionId, turnId, input}`（`turnId` 由 host 生成并落库；daemon 幂等去重）、`chat.steer {turnId, input}`、`chat.cancel {turnId}`、`chat.respond {requestId, kind, decision|answers}`（幂等；返回 `{accepted, state}`）、`chat.commands`、`chat.setPermissionMode`、`chat.stopBackgroundTask`。
- 事件（daemon → host，带 `seq` 与 `bridgeSeq`）：转发 bridge 的 `turn.started`、`message.delta/completed`、`reasoning.*`、`tool.*`、`command.output`、`file.changed`、`plan.updated`、`usage.updated`、`permission.requested/resolved`、`question.requested/resolved`、`turn.completed/failed/cancelled`、`background_task.updated`、`subagent.*`、`session.status`、`session.exited`。
- 控制事件：`request.opened {requestId, kind, turnId, payload}`、`request.closed {requestId, state, response}`、`activity.summary {state, kind, unread, tool?, ...}`、`activity.ack`（host→daemon 清 unread）。
- 幂等：`turnId`/`requestId` 在 daemon 生命周期内去重；重复 `chat.prompt` 返回同一 turn 状态；重复 `chat.respond` 返回 `already_resolved`。

**Activity**

- daemon 启动 slot 自己的 ingress（`127.0.0.1:0` 或 slot 内持久端口），生成每会话 token，写 slot 私有资产目录（如 `<hostData>/activity/<slotId>/claude/settings.json`、opencode plugin）；`session.spawn` 的 spec 带 harness capabilities，daemon 负责把 `ICODE_ACTIVITY_URL/TOKEN`、`--settings`、`OPENCODE_TUI_CONFIG` 注入 argv/env（与现有 `activity.Service.Prepare` 逻辑等价，`activity/service.go:181-278`）。host 通过 `activity.summary` 事件投影；attention ack 经 host `activity.ack` 回传。

**Supervisor/manager 控制协议**（Unix socket/管道路径 `<runtimeRoot>/state/manager.sock`，同用户认证）：`runtime.status`（版本、进程表、endpoint、live 会话、restartImpact）、`runtime.stage {payloadDir}`、`runtime.apply {plan}`、`runtime.restart-api`、`runtime.handover-host`、`runtime.prefer-daemon {version}`、`runtime.stop-all {drainTimeout}`、`runtime.gc`、`runtime.shutdown-manager`（manager 退出但保留子进程）。

### 4.4 事件顺序、spool、ack 与背压

- 每个会话 `seq` 单调递增（terminal 与 chat 各自编号）；事件先写 spool（chat/控制事件）或 ring（终端输出），再推给已订阅 host。chat spool 为追加式磁盘文件（`0600`），按 slot 会话目录组织；终端输出不落盘（ring 重放，允许 `lagged`）。
- host 重连/接管：`session.attach(sinceSeq = host.db 游标)`；daemon 重放 `seq > sinceSeq` 的事件（spool 或 ring），随后转 live。host 对事件执行现有业务管线（幂等 upsert，见 §6.2），事务提交后 `session.ack`；daemon 截断 spool 已 ack 前缀并更新内存水位。
- **两阶段提交（接管专用）**：host 在校验/健康检查通过前不发送 ack/commit；daemon 保留全部未 ack 事件（即使 host 已读入内存/写库）。候选 host 失败回滚时，旧 host 从备份中的旧游标重放，daemon 不会因提前截断而丢事件（§5.4）。
- **背压**：每连接有界 outbound 队列；终端读 goroutine 不阻塞（ring 丢最旧并累计 `lagged`）；chat 事件写 spool 不依赖 host 在线；`chat.prompt`/`session.spawn` 在 spool 配额不足或订阅队列满时返回显式错误 `busy`/`journal_overflow`，不静默丢终态/请求事件。spool 配额溢出策略：显式失败该 turn/会话（`journal_overflow`），host 记录 failed；绝不静默截断终态事件。
- **崩溃后 spool**：daemon 死 → 进程丢失，spool 中未 ack 的内容不用于“假装完成”；host 标记该会话 unavailable、open turn failed（crash boundary）。可清理该 slot spool。

### 4.5 安全约束

- daemon/slot/manager 控制 socket 仅同用户可访问；token 0600；不写日志；不监听网络；WSL guest listener 启用 TLS + secret + 绑定限制；API 仍是唯一网络入口（默认 loopback；移动网关按现有配置）。
- spool 含完整聊天/工具输出：目录 0700、文件 0600、按会话清理、配额、日志脱敏；provider API key 不进入事件/spool（只在 session env 中）。
- 严格路径校验：拒绝符号链接、`..`、绝对路径逃逸（沿用 `hostdata.Open`/`provider` 现有校验惯例）；GC/删除先验证位于 runtimeRoot 内。

---

## 5. 升级状态机（最终形态）

### 5.1 更新包与 staging

1. Electron `electron-updater` 下载 app 安装包（渠道不变；autoDownload=false 默认，用户确认下载）。
2. Electron 调用 manager `runtime.stage {payloadDir: process.resourcesPath/runtime}`：manager 校验 manifest（版本、sha256、平台签名、路径安全），将 components 原子复制到 `runtimeRoot/versions/<ver>/`（若已存在则校验一致后跳过），写入 `available` 状态。**不停止任何进程**。
3. manager 计算 `upgradePlan`：`{ui:{version, required:true}, api:{from,to,restartMs}, host:{from,to,handover:true}, daemon:{from,to,preferredForNewSessions:true}, compatibility:{...}}`；向 Electron/UI 提供 `restartImpact`（正常情况下显示 `0 sessions interrupted`，列出既有会话、新会话将使用的新版本、API 重连窗口；仅在例外情况列出阻塞会话）。
4. 所有组件从同一个版本 bundle 来，但**应用顺序彼此独立**：API 先切换（短重连），host 随后 handover（会话不断），daemon 的 preferred 版本只影响之后的新会话；旧 daemon slot 继续。

### 5.2 `icode-api` 升级/重启状态机

```
running --(manager 触发 api.apply / 更新)
  → 通知 host/客户端：API 即将重启（可选；renderer 显示重连）
  → 旧 API graceful shutdown（http.Server.Shutdown 10s；WS 关闭；停止 dispatch/group 定时器；关闭 api.db）
  → 备份 api.db（如 schema 迁移）
  → 启动新版本 API（同一持久端口 + 复用 TLS 证书 + 同一 admin.token / api.db）
       ├─ 成功（/v1/health；schema 迁移事务提交）→ 更新 endpoint/registry → 旧版本退役
       └─ 失败 → 恢复 api.db 备份 → 重启上一版本 API → 记录错误并告警
```

- host 行为：`Agent.Run` 重连循环已有（`host/agent.go:254-296`）；新架构补充：重连前刷新 endpoint、协议区间协商（§7）；重连期间不关闭会话/daemon。
- renderer：事件 WS/终端 WS 断开后自动重连（新 ticket），`HostEventsController` 已有重连 + `onSync()`；`TerminalController` 新增自动重连与重新 attach（从 daemon snapshot 恢复）；聊天重取 `ChatHistory`（含 requests/streaming）。
- Group 服务：启动时 `delivering→queued`、轮询 host 继续（现有）；dispatch 轮询继续；`api.db` 无会话进程状态。
- 所有 pending approval/question 在 `host.db` + daemon waiter 中，不依赖 API 进程；回答经新 API→host→daemon 完成。

### 5.3 Electron / UI 升级状态机

```
idle → update-downloaded → manager runtime.stage（§5.1）
  → UI 显示 “Update ready — Restart & install”（可随时点；默认不自动装，点击后无会话影响）
  → 用户点击 “Restart & install”→ Electron 退出（普通 Quit 语义，不调用 stopEmbeddedRuntime）
  → 安装器替换 app 目录（runtime root 与所有会话进程在用户目录，不受文件锁影响）
  → 新 Electron 启动 → 读取 runtime-endpoint.json → 连接 manager/API
  → manager 并行/顺序应用 API restart + host handover + daemon preferred（可选与安装并行，API 短暂重连）
  → 新 renderer 连接；事件 resync、终端 reattach、chat history 恢复
```

- 旧 UI（new-architecture 但较老版本）在 UI↔API 窗口内按能力降级（§7）；跨架构旧 UI（≤ v0.102.0）不支持（§7.3）。
- **强制/安全更新（决定 #3）**：安全/兼容策略可把更新标为 mandatory，但**绝不静默强停会话**。
  - 到期前：UI 持久横幅/对话框给出清晰截止时间与原因；仍可按普通更新流程由用户点击 “Restart & install”（安装只重启 UI/API/host/daemon，会话继续）。
  - 到期时：允许进入受限模式——阻止新建会话、限制新 turn（对已有会话的 prompt/queue/steer 拒绝并返回稳定错误 `update_required` 并提示）、更新状态标红、可限制未升级组件的新功能；但**不影响已经在运行的会话/进行中 turn**（已有 pending approval/question 仍可回答以完成进行中 turn）。
  - 停掉进行中的会话只有在用户通过明确的 **Stop & Quit** 或“强制更新确认框”操作时发生；确认框列出精确影响范围（会话数/类型/进行中 turn/pending 请求/队列），默认按钮为 **取消/暂不**，并明确写出“不会自动停止”；用户确认后才按 requested 语义停止并更新。
  - 核心协议断裂（极罕见）与首次迁移适用同一规则：任何会中断进行中会话的动作都必须显式确认并列出影响；默认不确认。首次从旧 v0.102.0 桌面升级的例外边界见 §5.11。
  - 若用户一直不确认：会话保持运行；受限状态持续（新会话/新 turn 被阻止），不自动退出 Electron、不自动停会话。
- 普通退出/关窗不触发安装（除非用户选择“Restart & install”或未来显式开启“退出时安装”）。

### 5.4 `icodelet`（host）升级状态机：quiesce → handover → adopt → commit

前置：manager（本地/WSL guest manager/远程管理员）已 stage 新 host 版本；daemon slots 全部存活。

```
H1 running
 1. quiesce H1
    - 拒绝新 mutating RPC（session.create/prompt/queue send/worker start 等）返回 host_restarting{retryAfterMs}
    - 等待 in-flight RPC 完成（有超时）；停止写业务表
    - 确认所有 daemon slot 会话已登记；flush host.db（checkpoint WAL）
    - 写 handover 标记（候选版本、daemon slot 列表、时间）；断开 API；释放 host.lock；退出
      * 不向 daemon slot 发送 SIGTERM/stop；daemon 进程与子进程保持运行
      * 断开连接只触发 daemon 的 host detach（停止推送/保留 spool）
 2. start H2（同一 host 数据目录，新版本目录）
    2a. 打开 host.db，取 host.lock
    2b. 如 schema 需迁移：先做一致性备份（lock 内 checkpoint + copy 或 SQLite backup），再事务迁移
    2c. 扫描 sessiond/slots 注册表 → 校验存活 → 连接每个 slot（daemon.hello，协议/caps 协商）
    2d. 读取各 slot session.list；与 host.db 对账（§6）：
        - 同 incarnation 的 live/starting 行 → adopt（跳过恢复清理；补 MarkLive；同步 providerHandle/activity）
        - DB live 但无 slot 会话 → crash 恢复语义（unavailable/FailOpenTurns/ExpireRequests/SettleWork）
        - slot 有会话但 DB 缺失/终态 → 不接管；显式 session.stop(reason=orphan) 并审计
    2e. 为每个被接管会话建立代理 runtime（daemon-backed ChatSession/终端），attach(sinceSeq=DB 游标)；
        重放事件通过现有 handleChatEvent 管线幂等写入 DB；此时 **不 ack**（daemon 保留 spool）
    2f. 连接 API（新 host hello：版本/协议区间/capabilities）；API 标记 host online
 3. 健康窗口（如 30s：API 正常、事件循环无错误、adoption 完成）
    - 成功 → 向所有 daemon slot 发送 session.ack/commit（释放 spool 已处理前缀）→ 写 current/registry → H1 un-pin
    - 失败（任何步骤；包括迁移后/adoption 后崩溃）
         → 停止 H2（不发 daemon stop）→ 若 DB 备份存在则恢复 → 启动 H1（旧版本）
         → H1 重新连接 daemon slots，按旧游标重放（daemon 未 trim spool，事件幂等）→ 恢复 online
         → 记录失败与回滚日志，UI 显示“主机更新失败，已回退；会话继续”
```

- 健康窗口内新 UI 看到 host offline/重连；会话在 daemon 中继续运行，turn 事件累积在 spool。窗口短（通常秒级；DB 迁移可能更久但不影响会话）。
- **H1 崩溃而非正常 quiesce**：manager（本地/WSL/远程服务）检测 host 进程退出 → 直接启动当前/候选 H2，执行步骤 2-3；daemon 未收到停止，继续持有会话；这比正常升级更强（host 崩溃不断会话）。
- **并发控制**：manager 持有 host 升级锁；quiesce 前先拒绝新 session.create，避免“刚决定升级又新建会话”；升级期间 API/UI 的 session.create 得到 `host_restarting` 并自动重试。
- **H1 目录**保留到回滚窗口结束（previous），由 GC 回收。
- **旧 host 回滚到上一版本（new-architecture previous）**：依赖 schema 兼容策略（§6.4）。对破坏性迁移，自动回滚用备份恢复 + daemon spool 重放；备份恢复会丢掉 host 侧在备份后的写入（窗口内主要是 adoption/replay 已写行，会被 daemon 重放幂等重建；其他业务写入在 quiesce 后已禁止），因此正常失败回滚不丢产品数据。成功提交后不再自动回滚到旧二进制去读新 schema。

### 5.5 `icode-sessiond`（session owner / daemon）升级状态机：版本槽共存

```
daemon@{vA} slot A running (sessions S1..Sn)
stage vB  → manager available；host 支持 vB 协议/能力
host 升级完成（候选新 host）→ manager / host 将 preferredDaemonVersion = vB（current.json）
  → 现有 slot A 不受影响（不发送 stop、不重启、不迁移 PTY）
  → 下一个新会话到达：host 启动 vB 的 slot B（detached，独立 socket/token/registry/activity ingress/spool）
      → slot B 接新会话 S(n+1..) ；新会话立即使用 vB 的 daemon/bridge/Node/PTY 逻辑
  → 旧 slot A 继续服务 S1..Sn（其 bridge/Node 资产来自 vA 目录，已 pin）
  → 当 slot A sessionCount == 0（且空闲超时，如 60s）：
        slot A 关闭 activity ingress、删除注册/token、退出；host 清理路由；spool 为空
        manager GC 在无 pin/无会话后回收 vA 目录（保留 previous/当前）
  → 若 vB 启动失败/不兼容：新会话回退到 vA（或上一个兼容 slot）并告警；不停止任何现有会话
```

- **协议冻结核心**保证：任何新 host 版本可接管任何旧 slot（只要 slot 活跃）。host 启动/升级时按 `session_owner_runtime.daemonVersion` 与 slot 注册信息连接所有 slot，不要求所有 slot 同版本。
- **槽容量与资源**：slot A 的会话全部结束时才退出；长生命周期 Bot home chat/Group seat 会让旧 slot 长期存在——这是预期（“保留旧 owner”），目录/进程 pin 保证不被 GC；同时运行多个 slot 的 PTY/bridge 资源各自独立；全局资源上限由 manager/host 统计并暴露 UI（旧版本会话数）。
- **daemon 升级异常**：
  - 新 slot 启动后握手失败/健康检查失败 → 停止新 slot（无会话，安全），新会话继续落到上一兼容 slot；不触碰旧 slot。
  - 如果必须替换旧 slot 的二进制（极罕见：安全漏洞且旧 slot 协议核心已废弃/无法继续运行）：按决定 #3 处理——到期只做阻断/标红（阻止新会话、限制新 turn），**不静默停止**；必须由用户通过明确的 Stop & Quit/强制更新确认框确认（列出旧 slot 会话与影响，默认不确认）后，才按 requested 语义停止旧 slot 并切换。正常路径永不发生。设计上把 daemon 核心协议冻结为长期承诺，避免此分支成为常规操作。
  - 不提供 PTY/ConPTY 跨 slot 迁移；不重启运行中 slot。
- **slot 的 `current.json`/preferred 推进条件**：manager 只在 host 已升级到支持该 daemon 版本的版本（或确认兼容）后才更新 preferred；否则新会话仍用旧版本 slot。这避免“新 daemon + 旧 host”不兼容。
- **WSL guest**：同样在 guest 内并存多个 daemon slot，由 guest host 管理；Windows 侧无感知。

### 5.6 `icode-runtime`（manager/launcher）升级

- manager 自身不持有会话状态；所有长驻子进程（API/host/daemon/bridge、WSL bridge）都 detached 并登记于 `state/` + 各 host 的 slot registry。
- 升级 manager：launcher 启动新版本 `versions/<v>/bin/icode-runtime --service`（新进程先连接/接管 manager 控制 socket 与锁），旧 manager 停止协调循环并退出（不向任何子进程发信号）；新 manager 读取 registry，确认运行中的 API/host/daemon 版本与 endpoint，补齐缺失组件，不重启健康组件。
- manager 崩溃：若用户开启登录自启且登录项正在运行，由系统/登录项拉起重启 launcher/manager；未开启时，Electron 若在运行则看门狗重启 manager，若 Electron 已退出则仅子进程继续存活（会话不丢），直到下次 Electron/CLI 启动时从 registry 接管。host 若也崩溃则按 host crash 处理（daemon 仍活着则接管）。
- launcher 本身为稳定 entry；升级用原子替换 `bin/icode-runtime-launcher` 并让下一次按需启动/登录项启动生效；不要求 launcher 在运行中热替换。默认不安装登录项时，launcher 仅由 Electron/CLI 按需拉起。

### 5.7 WSL 升级状态机

- **Windows UI/API/Electron 升级**：wsl-bridge 属于 runtime，由 manager 维持；Electron 退出/安装不影响 wsl-bridge（不 detached 于 Electron）；API 重启时 wsl-bridge 的隧道断开重连；guest host/daemon 不变。
- **wsl-bridge 重启/升级**：不杀 guest；新 wsl-bridge 重新发现 guest listener（guest endpoint 文件）并建立隧道；guest 会话继续。
- **guest host 升级**：wsl-bridge 推送新 guest runtime 版本到 `$HOME/.icode/runtime/versions/<v>/`；guest 内按 §5.4 执行 guest host quiesce→handover→adopt（guest daemon slots 保持会话）；Windows 隧道短暂重连。若 guest 仍是旧架构（无 daemon/交接能力，首次迁移）：新架构 Windows manager/wsl-bridge 在停止旧 guest 前必须展示明确确认对话框（列出 guest 会话与影响，默认取消，符合决定 #3）；用户确认后旧 guest 会话停止一次，之后 guest 走连续性路径并写 guest 连续性标记/摘要（决定 #4 同理）。
- **guest daemon 升级**：guest 内按 §5.5 多 slot 共存。
- **guest 运行时**：guest `icodelet`/`icode-runtime` 由 wsl-bridge 按需拉起的 detached 进程（guest 内 `setsid`/pidfile；若 guest 已有 systemd --user 可用其启动）运行，不依赖 `wsl.exe` 父进程存活；不默认安装 guest 登录服务；`wsl.exe` 仅用于执行 staging/管理命令。

### 5.8 远程 host 升级状态机

- 管理员流程：`icode-runtime stage <bundle>` → `icode-runtime apply`：与本地相同，API 重启不涉及远程（API 在 master，remote host 只是客户端重连）；host handover + daemon slots 在远程执行；API 观测到 host 短暂 offline 后重连新版本；会话继续。
- API 协调流程（仅当远程 host 管理员显式 `allowRemoteUpgrade=true`）：API 发 `host.upgrade` RPC（携带候选版本路径/下载 URL + 影响检查）；远程 manager 执行 stage/apply；结果回报 API。默认关闭；未开启时 API UI 显示“该主机需由管理员升级”，仅做能力降级，不尝试杀会话。
- 远程 host 首次从旧架构升级（无 daemon/交接能力）：管理员/API 流程必须在停止旧 host 前显式确认影响范围（默认不确认），停一次后写连续性标记/摘要；之后远程升级走上述连续路径。
- 远程 host 首次切换（旧架构 → 新架构）：同 §5.11，一次停止会话；之后连续。

### 5.9 `storage-move` 与独占迁移

- `storage-move` 是**显式破坏性操作**（现有 UI 已提示 “Running sessions will stop”，`SettingsPage.tsx:725-731`）：通过 manager/CLI 触发，显示影响列表并二次确认。
- 流程：host 收到 move 请求 → 通过 daemon 停止全部 live 会话（requested 语义：chat cancelled、terminal exit_requested、queue paused）→ 确认无任何 daemon 会话 → 停止并退出 daemon slots（spool 清理）→ host 退出释放 `host.lock` → manager 从稳定 runtime 槽执行 `icodelet storage-move --pending-file`（不依赖被移动的 host 目录；现有 `storage.Move`/`Recover` 逻辑 `host/storage_handlers.go:71-160`、`server/internal/storage/move.go`）→ 更新 location/pending → manager 用新数据目录启动 host + daemon（新目录下的 slot registry）；旧数据清理按现有 `storage.Cleanup` 策略。
- 迁移期间 manager 拒绝版本切换；失败按 `storage.Recover` 回旧数据目录并恢复启动；UI 诚实显示失败。
- 其他必须独占的迁移：legacy `icodelet migrate`（启动前、无会话）、schema 破坏性迁移（不需要停 daemon 会话，见 §6.4；host 离线期间 daemon 继续）、数据库损坏恢复（crash boundary）。

### 5.10 崩溃恢复边界（与升级的区分）

| 事件 | 结果 |
| --- | --- |
| Electron 崩溃/被杀 | runtime/API/host/daemon/sessions 继续；重启 UI 重连 |
| manager 崩溃 | 开启登录自启时由系统/登录项重启 manager；未开启时由打开的 Electron 看门狗或下次显式启动重启 manager；API/host/daemon/会话继续（registry 接管）；无 UI 时子进程继续存活直至下次启动接管 |
| API 崩溃 | manager（Electron 看门狗/登录项/下次启动）重启 API；host 重连；会话继续 |
| host 崩溃（正常/异常） | daemon 继续持有会话与 spool；manager 重启 host（可同版本或新版本），按 §5.4 adopt；turn/请求继续（除非 host 未能及时重启导致 spool 配额溢出→显式失败） |
| sessiond slot 崩溃 | **crash boundary**：slot 内 PTY/ConPTY/bridge/harness 进程由 Job/cgroup/进程组清理（不留孤儿）；host 将该 slot 会话标 `unavailable`、open turn `failed`、pending request `expired`、work `unverifiable`；不尝试 reattach；可用 Resume（chat 用 provider handle，部分 harness 用 resume token）；不产生假 live |
| 机器重启/断电 | 全部进程丢失；启动后按 host.db 中 live 行无 daemon 会话走现有恢复语义；`host_restarted` 标记 |
| 文件损坏 | 启动失败/备份恢复；超出范围 |

**孤儿清理与进程归属**：Windows 每个 slot 的终端与 bridge 放入 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），daemon 崩溃由内核清理；Linux 使用 cgroup v2 scope（可用时）或独立 session + 记录 PGID/starttime，下次启动校验后清理；macOS 记录 PGID/starttime 下次启动清理（无 cgroup，接受 best-effort）；bridge 内 `closeChild`（`bridge/src/process/child.ts:24-59`）保留，daemon 崩溃时 job/cgroup 兜底。**实现注意**：`bridge/src/process/child.ts:10-22` 当前在 Unix 用 `detached: true` 为每个 harness 自建进程组，这会脱离 daemon 的进程组/cgroup 管理；最终实现必须让 harness 子进程加入所属 daemon slot 的会话 cgroup（Linux）/Job（Windows）/同一受管理进程组（macOS，记录各自 PGID），同时保留 `closeChild` 的按组清理语义，确保 daemon 崩溃时不会留下孤儿。

### 5.11 首次从 v0.102.0 升级到新架构（一次性中断；决定 #3/#4）

- **事实边界**：v0.102.0 的 Electron 在 `before-quit` 里会先 `SIGTERM` 掉它自己的 `icodelet`/`icode-api`（`desktop/main.cjs:611-645,1954-1958`），而旧 `icodelet` 的 PTY/bridge/harness 全在进程内、没有交接接口。新架构进程尚未存在，无法接管旧会话。**因此从 v0.102.0 升级到首个新架构版本的那一次，运行中的会话必然停止（chat 可 Resume 历史，终端结束）。** 这一事实无法通过新版本代码消除；按决定 #4 不额外发布“过渡版本”。
- **决定 #3 的边界说明**：对于已安装 v0.102.0 的桌面升级，停止会话发生在旧 app 的 `quitAndInstall`/`before-quit` 中，**新架构代码此时尚未运行，无法插入确认对话框**；这是一个已由决定 #4 接受的一次性例外。用户触发安装更新（并看到发布说明）是这一次的显式动作；新架构不会在之后任何升级中静默停会话。**任何由新架构自身控制的中断场景**（WSL guest 旧进程升级、远程旧 host 升级、未来核心协议断裂）都必须在停会话前展示明确确认对话框与影响范围，默认不确认（§5.3 强制更新规则）。
- **自动创建 pre-continuity 备份**：首次迁移时、写入任何新 schema/表之前，manager 将旧 profile 的 `host.db`、`api.db`、`admin.token`、`tls/` 元数据及 legacy 标记复制到 `<profile>/backups/pre-continuity-<ts>/`（0600/0700），写 `backup.json`（版本、schema、sha256）。该备份是跨架构降级（§7.3）的兼容状态来源。
- **发布说明（release notes）必须包含**：
  - 标题/段落：这是一次性迁移；本次更新会重启本地运行时，运行中的会话将结束一次；
  - 说明原因：旧版本的会话由旧进程直接持有，无法交接给新架构；
  - 说明后续保证：从此以后 UI / API / host / daemon 升级不会中断会话（session owner slots 持有 PTY/bridge/harness 与进行中 turn）；
  - 说明影响与恢复：进行中的 chat turn 会失败但可从历史 Resume；终端需重新启动；排队消息保留并暂停；
  - 可选：受影响数量（如果 feed 能估算则仅作提示，以首启摘要为准）。
- **首次启动摘要（one-time first-boot summary）**：
  - 触发与幂等：新架构首次启动时检查 `runtime/state/continuity.json`；若不存在且 profile 中检测到 v0.102.0 时代数据（`host.db` 存在，schema 为旧版或存在 `unavailable/error_code=host_restarted` 行），则生成一次性摘要并原子写入标记；标记存在后永不重复显示（即使重装/重启）。
  - 信息结构（UI 只读此结构，扁平无嵌套弹窗）：
    ```json
    {
      "schema": 1,
      "architecture": "continuity-v1",
      "firstBootAt": "…",
      "fromVersion": "0.102.0",
      "toVersion": "0.110.0",
      "migrationId": "…",
      "preContinuityBackup": "backups/pre-continuity-…",
      "impacted": {
        "total": 3,
        "terminals": 2,
        "chats": 1,
        "botChats": 0,
        "groupSeats": 0,
        "resumableChats": 1,
        "sessions": [{"id":"ses_…","title":"…","kind":"terminal|chat","state":"unavailable"}]
      },
      "summaryShownAt": "…",
      "acknowledgedAt": null
    }
    ```
  - 摘要文案（英文/中文 i18n）要点：标题 “iCode 已完成一次性升级”；正文说明“本次升级重启了本地运行时，N 个会话已结束（列出类型/标题）；其中 M 个聊天可从历史 Resume，终端需要重新启动”；明确“以后的所有更新（UI、API、主机、会话服务）都不会再中断运行中的会话”；主按钮 “知道了” 写入 `acknowledgedAt`；次按钮 “查看受影响会话”（跳转列表/过滤）；不提供“重试/自动恢复会话”的误导按钮。
  - 文案示例（zh-CN / en，参数由 `impacted` 渲染）：
    - zh：标题「iCode 已完成一次性升级」；正文「本次升级重启了本地运行时，{total} 个会话已结束（终端 {terminals}、聊天 {chats}、Bot {botChats}、群组 {groupSeats}）。其中 {resumableChats} 个聊天可以从历史继续，终端需要重新打开。之后 iCode 的界面、控制面、主机和会话服务升级都不会再中断运行中的会话。」；按钮「知道了」「查看受影响会话」。
    - en："iCode finished a one-time upgrade" / "This upgrade restarted the local runtime; {total} session(s) ended (terminals {terminals}, chats {chats}, bot chats {botChats}, group seats {groupSeats}). {resumableChats} chat(s) can continue from history; terminals need to be reopened. From now on, UI, control-plane, host, and session-service updates will not interrupt running sessions." / "Got it", "View affected sessions".
  - 若旧版本无 live 会话：`impacted.total=0`，摘要可简化为“已完成一次性架构切换；之后升级不会中断会话”。
  - 标记与备份写入失败时：不阻塞启动，但记录告警并重试；摘要可再次显示直到成功（幂等 key = migrationId）。
- **首次启动流程**：按 §5.4/§5.5 建好 runtime 槽（不安装登录自启项，默认按需启动），创建 manager/API/host/daemon（此时无旧会话）；完成旧数据迁移（含 pre-continuity 备份）；写 `continuity.json`；展示摘要；之后所有升级走连续路径。
- 验证：`TEST-MATRIX.md` 的 `T-FIRST-01..05` 明确区分首次（允许 `host_restarted`、会话结束、摘要字段/文案/标记、备份存在）与第二次（必须连续、incarnation/PID 不变）。

---

## 6. 接管对账、DB 与迁移策略

### 6.1 host.db 单写者与状态划分

- `host.db` 永远只由 `icodelet` 打开/写入（`host.lock` + SQLite 单连接/WAL 不变）。daemon 不打开 host.db；它只写自身 spool/registry/资产。
- 权威划分：daemon 是“进程存活、in-flight turn/bridge 流、pending waiter、未 ack 事件”的权威；host.db 是“产品持久行”的权威；二者通过 §6.2 对账收敛。
- 新增 additive 表（首次新架构启动时迁移）：

```sql
CREATE TABLE session_owner_runtime (
  session_id     TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  incarnation_id TEXT NOT NULL,
  slot_id        TEXT NOT NULL,
  daemon_version TEXT NOT NULL,
  daemon_protocol INTEGER NOT NULL,
  runtime_id     TEXT NOT NULL,
  acked_seq      INTEGER NOT NULL DEFAULT 0,
  updated_at     INTEGER NOT NULL
) STRICT;
```

（精确列名/约束可在实现调整，但语义：session→slot/runtime、已 ack 游标。）

### 6.2 接管对账与幂等

1. **发现**：H2 读取 `<hostData>/sessiond/slots/*.json`，校验 `pid + processStartTime`，连接并 `daemon.hello`；无法握手的 slot 按 stale 处理（不杀有会话但不兼容的 slot；记告警，按 §5.5 显式流程）。
2. **四类映射**：
   - DB `starting/live` + slot 同 incarnation 会话 → **adopt**。跳过 §2.2 中所有全局恢复动作对该会话的作用；若 DB 为 `starting` 补 `MarkLive`（幂等）；同步 `providerHandle`/activity summary；建立代理 runtime。
   - DB `starting/live` + 无 slot 会话 → **丢失**：走旧恢复（`unavailable`/`host_restarted`、`ExpireRequests`、`FailOpenTurns`、`SettleWork`）。
   - slot 有会话 + DB 无行或已是终态 → **不接管**：调用 `session.stop(reason=orphan)` 并记录审计，绝不留下不可见进程。
   - DB 有 `session_owner_runtime` 行但 slot 不存在/进程已死 → 清理游标，按丢失处理。
3. **事件重放**：从 `acked_seq` 起 `session.attach`，daemon 推 `seq > ackedSeq` 的历史（spool/ring）再 live；host 用现有 `handleChatEvent`/`handleChatPermissionRequested`/`finishChatTurn` 等管线 apply。幂等保证：
   - `AppendItem` 已 `ON CONFLICT(incarnation_id,item_key) DO UPDATE`（`hostdata/chat.go:136-162`）；
   - `RecordRequest` 已 `ON CONFLICT(session_id,incarnation_id,request_id) DO UPDATE`（164-182）；
   - `EnsureTurn` 是 `INSERT OR IGNORE`（327-348）；
   - `SetTurnState/FinishTurn/ResolveRequest` 对同一终态重复执行等价（`ResolveRequest` 只更新 `pending`，天然幂等，183-195）；
   - host 以 `acked_seq` 跳过已处理事件；apply 在 DB 事务内提交；`session.ack` 只在提交后/健康提交阶段发送。
4. **Pending 请求对账**：
   - daemon pending 列表是运行期权威；`chat_requests` 行是持久投影。接管时：daemon pending 但 DB 无行 → 补 `RecordRequest(pending)`；DB pending 但 daemon 无 waiter → 按 `expired`（reason=owner_gone）处理并在 UI 显示；DB 已 resolved 但 daemon 仍 waiting → 把 DB response 再发 `chat.respond`（幂等），daemon 返回 `already_resolved` 后以 daemon 状态修正；DB pending + daemon pending → 正常等待回答。
   - `respond` 顺序：host 校验 DB `pending` → `chat.respond` 到 daemon（拿到 accepted/already_resolved）→ DB `ResolveRequest`。host 在两步间崩溃：接管时按上一条规则收敛，不重复展示/不丢答案。
   - Full-access 自动放行：host 在重放 `permission.requested` 时按策略立即 `chat.respond`（`chat_runtime.go:461-488` 的逻辑保留）；host 离线期间请求阻塞在 daemon，恢复后重放处理。
5. **Queue**：
   - 平滑接管（H2 adopt，daemon 存活）：不人为置 `restarted`；重放 `turn.completed` 驱动 `dispatchQueuedChat`（`chat_runtime.go:412-460`）；原有 `stopped/failed` 暂停保持。
   - 无 daemon 的崩溃重启：保留 `holdQueueAfterRestart`（`chat_queue.go:533-559`）的 `restarted` 暂停语义。
6. **Background/subagent**：由 daemon 实时事件持续投影到 `chat_items`；仅当无 daemon 会话时才 `SettleOpenWork("unverifiable")`（`hostdata/chat.go:373-391`）。
7. **两阶段 ack**：adoption 期间 host 不 ack；健康窗口通过后发 `session.ack(commit=true)`（或逐个 ack 释放）。失败回滚时 daemon 未截断 spool，H1 从备份游标重放，幂等收敛。
8. **Provider ephemeral home**：host 创建于 `<hostData>/providers/ephemeral/<incarnation>`（`provider/materialize.go:75-125`）；`session.spawn` 的 `cleanupPaths` 交给 daemon，会话结束/slot 关闭时删除；host `Sweep`（`materialize.go:291-343`）只清理**不在任何活跃 slot 会话注册表**中的 incarnation 目录，接管时被 adopt 的目录绝不删除。
9. **Activity ingress**：见 §3.2/§4.3；host 新进程不启动全局 ingress；旧 ingress 随旧 host 退出消失，但被 adopt 会话的 ingress 在 daemon slot 内，不受影响；新会话由对应 slot 注入新的资产路径/环境。
10. **host.lock**：H1 退出必须释放；H2 获取失败说明 H1 未退出（或另一进程占用），升级中止/回滚，不强行杀 H1/daemon。
11. **Activity/attention ack**：host.db `attention_acked_at` 保留；ack 经 daemon `activity.ack` 清 unread；接管时 daemon 的 unread 与 host db 的 ack 时间以 host 为准做一次校正（避免重复提示）。

### 6.3 不应被接管误伤的清理点清单（实现必须逐项处理）

| 现有清理点 | 位置 | 最终行为 |
| --- | --- | --- |
| `RecoverActive` 全局 UPDATE | `session/service.go:316,366`；`hostdata/sessions.go:251-262` | 改为逐会话判定：仅对未 adopt 的 live/starting 行执行；adopt 跳过 |
| `AcknowledgeTerminal` | `service.go:321` | 对 adopt 会话无影响；保留 |
| `ExpirePendingRequests` 全局 | `service.go:324`；`hostdata/chat.go:237-248` | 仅过期“属于未 adopt 会话/无 daemon waiter”的请求；adopt 会话的 pending 保留 |
| `FailOpenTurns` 全局 | `service.go:327`；`hostdata/chat.go:261-273` | 仅 fail 未被 daemon 持有/未在 spool 中继续的 open turns |
| `SettleOpenWork` 全局 | `service.go:330`；`hostdata/chat.go:373-391` | 仅 settle 未被 adopt 的 incarnation 的 work 行 |
| `providerFiles.Sweep` | `service.go:312`；`materialize.go:291-343` | 增加 exclusion 集（活跃 daemon slot 的 incarnation）；只清孤儿目录 |
| `Service.Close` 的 `RecoverActive` + `pty.Close` + `chat.Close` | `service.go:353-396` | host 正常 handover/退出时不再调用会杀 daemon 会话的路径；host 只 detach/ack flush；仅 Stop & Quit/无 daemon 场景走全停 |
| `holdQueueAfterRestart` | `chat_queue.go:533-559` | 仅无 daemon 会话的崩溃重启触发；平滑接管不置 `restarted` |
| activity ingress 启动/重装资产 | `activity/service.go:102-180` | 从 host 移除；由 daemon slot 拥有（每 slot 独立端口/资产目录/token） |
| `terminal_controller disconnected` | `shared/terminal/terminal-controller.ts:453-472` | 自动退避重连 + 新 ticket + 重新 attach；仅会话 ended/unavailable 显示结束 |
| host.json API URL 只读一次 | `host/identity.go`、`host/agent.go:254-296` | host 每次重连前刷新 endpoint（control 推送/文件监听/WSL 代理），不依赖启动快照 |
| WSL `ServeListener` 单连接即退出 | `host/agent.go:299-350` | 改为循环 accept 重连；wsl-bridge 不拥有/不杀 guest host |
| `Agent.Close` 对 daemon 的误伤 | `host/agent.go:565-626` | host 退出不再向 daemon 发 stop/SIGTERM；Stop & Quit 由显式控制流程执行 |

### 6.4 DB 迁移、兼容、备份与回滚

- **schema 策略**：从新架构首个版本起，host.db 使用 `user_version` + `compat_version`。**存量迁移（存量表改造）**在 host handover 期间由新 host 在 `host.lock` 下执行，带前置一致性备份（checkpoint WAL 后复制或 SQLite backup API）；迁移完成并提交前不对外接受写 RPC（host 短暂离线，daemon 会话继续）。**新增能力优先 additive**（新表/新列/新索引），使上一版 host 仍能在需要时打开（`ErrSchemaNewer` 策略放宽为：已知 compat 范围内可读；未知更大版本才拒绝）。破坏性迁移通过 `compat_version` 显式标记；回滚到旧版本需要备份恢复。
- **两阶段提交保护回滚**：候选 H2 在健康窗口内不 ack daemon 事件（§6.2-7）。若 H2 失败：停止 H2、恢复迁移前 host.db 备份、启动上一版本 H1；H1 从备份中的 `acked_seq` 重放 daemon spool（未截断）→ 事件幂等重建 adopt 期间的投影；quiesce 后业务写入被禁止，所以不会丢窗口内产品写入。健康窗口通过后提交 ack/current，则不再自动回滚到旧二进制。
- **API DB**：`api.db` 迁移在 API 升级时执行；先备份；失败恢复备份并重启上一版 API（API 无会话状态，安全）。破坏性迁移同样标记 compat；UI/API 回滚窗口内保持兼容。
- **备份位置与保留**：`<hostData>/backups/host-<from>-<to>-<ts>.db`（0600，受配额/条数限制，GC 保留最近 N 次成功升级的备份，失败回滚后保留证据）；API 同样在 `<profile>/backups/`。首次迁移时额外创建 `<profile>/backups/pre-continuity-<ts>/`（§5.11），它是跨架构降级（§7.3）的旧格式兼容来源，不参与普通 GC（需用户显式清理）。
- **回滚目标**：`runtimeRoot/versions/` 保留 previous 与仍在 pin 的版本；manager 的 `rollback` 仅在同架构（新架构版本间）可用；跨架构降级（≤ v0.102.0）不支持（§7.3）。
- **storage-move 与备份**：备份随 host 数据目录移动；storage-move 本身会停会话（§5.9），不依赖连续性。
- **遗留旧 schema 到新 schema**：首次新架构启动时按普通迁移处理（无会话被 adopt）；若从旧版本带 `host_restarted` 行，摘要提示 §5.11。

---

## 7. 混合版本与协议兼容

### 7.1 协议区间与 capability

- **host ↔ API**：`HostHello` 扩展为 `{protocolMin, protocolMax, capabilities}`；API 在 `HostHelloResult` 返回 `{protocol, serverCapabilities}`（`api/hostws.go:62-124` 改造）。API 支持 `[current−2, current]` 的 host 协议（至少跨 2 个发布版本，按 6 个月/2 个 minor 取宽者，具体见 §12 决策）。无交集时返回 `unsupported_version{supportedMin, supportedMax}`，host 保持存活与本地会话，UI 显示“主机协议过旧，需要升级主机”。新 RPC 全部 capability-gated；旧 host 缺能力时 API 返回 `host_unsupported`（现有 `rpcErrorCode` 对 `CodeMethodNotFound → ErrHostUnsupported` 的映射，`api/bot_dispatch_service.go:188-200` 可复用），UI 隐藏/禁用功能并提示，不断开连接、不强制升级。
- **UI ↔ API**：`/v1/meta` 暴露 `{apiVersion, apiCompatibility:{minClient,maxClient}, capabilities}`。UI 支持 `[apiVersion−2, apiVersion]`；正常路径 UI/API 同版本一起切换（API 短暂重启）。回滚/失败时 UI 在窗口内降级运行；窗口外显示明确阻断提示，不发起破坏性请求。
- **host ↔ daemon**：冻结 v1 core（§3.3）；`protocolMin/Max` + capabilities；host 支持其可接管的全部 slot 的 core 版本；新 slot 只在 host 兼容时成为 preferred。
- **bridge ↔ daemon**：slot 内部一致，与 host/API 无关。
- **部署窗口总原则**：本地 host/daemon 自动跟随更新（无缝），因此混合状态是短暂/回滚状态；远程 host 可长期滞后，API 至少兼容两个协议大版本，超出窗口只降级/提示，不删数据、不杀会话。

### 7.2 版本组合矩阵

| 组合 | 行为 |
| --- | --- |
| 新 UI + 新 API + 新 host + 新 daemon | 正常；全部升级连续 |
| 新 UI + 新 API + 旧 host（窗口内） | 协议区间协商成功；旧 host 保持在线；缺失 capability 的功能隐藏/禁用并提示更新主机；会话不受影响 |
| 新 UI + 新 API + 旧 host（窗口外） | API 拒绝 host 连接并返回支持区间；host 保持本地运行与会话；UI 显示“主机需升级”；不静默停会话 |
| 新 API + 旧 host 但仍持有旧 daemon slot | 同上；旧 daemon slot 的冻结 core 不受 API 版本影响（host 仍能连接它） |
| 旧 API（窗口内）+ 新 host | host 按 `HostHelloResult.serverCapabilities` 降级，仅调用旧 API 支持的方法；不执行破坏性动作 |
| 新 UI + 旧 API（窗口内，如 API 升级失败回滚） | UI 按 `/v1/meta` 降级/隐藏新功能；会话继续 |
| 新 host + 旧 daemon slot | 冻结 core 接管；旧 slot 继续原会话；新会话按 preferred（若 preferred 新 daemon 不被 host 支持则继续旧 slot） |
| 新 daemon slot + 旧 host | manager 仅在 host 支持其协议/caps 后才把 preferredDaemonVersion 指向它；否则新会话仍沿用旧兼容 slot |
| 旧 UI（旧架构 ≤ v0.102.0）+ 新 runtime | **不支持且默认阻止**：旧 UI 启动会尝试自带 embedded runtime，因 `api.lock`/`host.lock` 冲突而启动失败；新 runtime/会话继续运行，不被破坏。跨架构降级必须显式 Stop & Quit + `downgrade-prepare` 备份/恢复（§7.3） |
| 新架构旧 UI（窗口内）+ 新 API/runtime | UI↔API 区间内降级；terminal/事件重连逻辑存在于旧 UI（新架构版本）则自动恢复 |
| 新 UI + 旧架构 host/daemon（不可能同时存在） | 首次切换前旧 runtime 被旧 Electron 停止（§5.11）；新架构启动后不会出现此组合 |

### 7.3 跨架构降级到 ≤ v0.102.0（决定 #5）

- **已接受的事实**：旧版本（≤ v0.102.0）重新引入 Electron-owned embedded runtime，与 `host.lock`/`api.db` 以及新 schema 不兼容，也不具备会话交接能力；跨架构降级**不支持保留会话**，不属于升级连续性承诺，且**不允许静默降级**。
- **默认阻止**：
  - 新架构 Electron 的更新/安装入口与 manager 控制接口（`runtime.downgrade-check`、`runtime.downgrade-prepare`）识别目标版本低于 `architectureMinVersion=continuity-v1` 时，若存在任何 live 会话/RUNNING manager/daemon/host，**默认拒绝**并列出活跃会话与原因（“需要先 Stop & Quit”）；不自动停止任何会话；不提供默认确认按钮。
  - 用户显式完成 Stop & Quit 后仍不能直接降级：必须先执行 `downgrade-prepare`（UI 提供“准备降级”操作）完成备份与旧格式状态恢复，否则旧 app 即使启动也会因 schema/锁失败。
- **备份 / 恢复契约（`downgrade-prepare`，在 Stop & Quit 完成且无 host/daemon 进程时执行）**：
  1. 前置校验：无 `host.lock`/`api.lock`/active daemon slot/live 会话；manager 独占执行并记录审计。
  2. **备份当前新架构状态**：创建 `<profile>/backups/pre-downgrade-<ts>/`，包含 `host.db`、`api.db`、`host.json`、`admin.token`、`tls/` 元数据、`runtime-endpoint.json`、`continuity.json`、`runtime/state/` 关键状态与 `downgrade-manifest.json`（原版本、目标版本、schema、sha256、时间、原因）。worktree 目录不复制（保留在原路径并在 manifest 中记录路径与 git 状态摘要）。备份目录 0700、文件 0600，并受保留/GC 策略管理。
  3. **准备 v0.102.0 兼容状态**：从首次迁移时自动保存的 `backups/pre-continuity-<ts>/`（§5.11：旧 v0.102.0 的 `host.db`/`api.db`/`admin.token`/`tls/` 元数据等）恢复旧格式文件到 active profile（原子替换）；若 pre-continuity 备份缺失/损坏，**拒绝自动降级**并说明需手工数据导出（不在默认承诺内）。明确告知用户：升级后新增的数据（新会话、Bot、Review 等）不会出现在旧版本；当前新架构状态保留在 pre-downgrade 备份中。
  4. 写 `<profile>/downgrade.json`（`{preparedAt, from, to, backupDir, restoredFrom, manifestSha256}`），标记降级已准备；之后才允许安装/启动旧版 app。
  5. 再升级回新架构：走 §5.11 首次迁移流程（旧架构无交接，仍会有一次性会话中断）；manager 可提示存在 pre-downgrade 备份但**默认不自动合并**（合并语义风险），只提供备份路径供手工处理。
- **绕过路径处理**：
  - 新架构更新通道拒绝低于架构最低版本的目标并展示阻断说明；不自动安装。
  - 若用户手动运行旧安装包/旧 app：新 runtime 仍在运行时，旧 app 的 embedded 启动因 `api.lock`/`host.lock` 冲突失败（明确报错，非静默成功），新 runtime 与会话继续运行不受影响；若用户已 Stop & Quit 但未 `downgrade-prepare`，旧 app 打开新 schema DB 会得到 `ErrSchemaNewer` 启动失败（同样非静默成功）。两种情况下都必须按上述流程准备。
- 验证：`TEST-MATRIX.md` 的 `T-DOWNGRADE-01..06`（活动会话阻止、Stop & Quit、备份/恢复、直接安装失败、schema 拒绝、再升级一次性中断与数据披露）。

---

## 8. 产品交互语义（明确默认值，不再把架构决定抛给用户）

| 场景 | 默认行为 | 说明 |
| --- | --- | --- |
| 关闭窗口（X，Win/Linux） | 隐藏到托盘/后台，不停止 Electron（macOS 常规关闭窗口，应用留在 Dock）；首次出现一次性通知：“iCode 会让会话继续运行；完全停止请用 Stop & Quit” | 托盘菜单：Open iCode / Restart & install（如有更新）/ Stop & Quit |
| 普通 Quit（菜单/Cmd+Q/托盘 Quit） | 只退出 Electron UI；runtime/API/host/daemon/会话继续；下次启动自动重连 | 不再调用 `stopEmbeddedRuntime`；若没有 live 会话且用户无更新待装，manager 可在短空闲后退出以省资源（不影响语义） |
| Stop & Quit（完全退出） | 显式二次确认，列出 live 会话（终端/Bot/Group 数量与进行中 turn/pending 请求）；确认后写 `desired.stopped=true`，按 requested 停止全部会话、关闭 daemon slots、host、API、manager，manager 以 0 退出（服务不自动拉起） | chat turn 记 `cancelled`/requested，terminal `exit_requested=true`，排队消息保留但暂停（`stopped`）；不写 `host_restarted`；无残留锁/socket |
| API 重启/升级 | 自动进行；UI 短暂显示“Reconnecting…”，自动重连并恢复终端/聊天/Group；不弹确认框 | 除非 API 升级失败触发回滚提示 |
| 更新下载/等待/应用 | 自动检查（6h，沿用 `desktop-updates.json` 偏好）；下载默认手动点击（与现状一致）或设置自动下载；下载后 UI 显示 “Update ready — Restart & install”，同时显示 “0 sessions will be interrupted; existing sessions continue, new sessions use <ver>”；点击后按普通 Quit 安装（更新在 Electron 退出后安装），会话继续 | 不因 host/daemon 更新弹会话影响确认（因为没有影响）；仅异常/首次/核心断裂时弹出影响列表 |
| 强制/安全更新 | 决定 #3：到期前持久横幅/对话框给出清晰截止时间与原因；到期后进入受限模式（阻止新会话、限制新 turn、更新状态标红、可限制新功能），**不自动停止进行中的会话、不自动退出 Electron**。只有用户明确点击 Stop & Quit / 强制更新确认框（列出精确影响、默认按钮为取消）才停止会话并更新 | 核心协议断裂/首次迁移适用同一显式确认规则（v0.102.0 首次迁移的特殊边界见 §5.11） |
| 更新失败/回滚 | UI 显示“更新失败，已回退上一版本；会话继续”与日志入口；不自动重试死循环（退避） | host/API 失败回滚按 §5.4/§5.2 |
| 首次 v0.102.0 升级 | 发布说明 + 新架构首启一次性摘要（结构化 `impacted` 列表、类型/标题、可 Resume 数、后续保证说明）+ 写入 `runtime/state/continuity.json` 标记 + 自动 pre-continuity 备份；标记写入后不再显示 | §5.11；交付不依赖“过渡版本” |
| 普通重启 host（手动） | 通过 UI 的 “Restart host” 使用同一 handover 流程，显示“会话不会中断”；不提供静默杀会话的快捷方式 | 与自动升级共用状态机 |
| storage move | 显式破坏性确认（现有文案 + 精确会话列表）；确认后 stop 全部会话（requested）再迁移 | §5.9 |
| 跨架构降级（≤ v0.102.0） | 决定 #5：默认阻止；有活跃会话时拒绝并说明原因；必须先显式 Stop & Quit，再执行 `downgrade-prepare`（备份当前新架构状态 + 从 pre-continuity 备份恢复旧版兼容状态），才允许安装/启动旧版 app；无静默降级路径 | §7.3；新架构新增数据不进入旧版本，保留在 pre-downgrade 备份 |
| OS 服务/登录自启 | 决定 #2：默认**按需启动**，不安装/不启用任何登录自启项。Electron/CLI 需要时启动 launcher/manager；普通 Quit 后 runtime 保留直到空闲或 Stop & Quit。用户可在 Settings → 通用 显式开启“登录后启动 runtime”（macOS LaunchAgent / Linux systemd --user 或 XDG autostart / Windows 当前用户登录计划任务）；关闭设置只移除登录项，不打断当前会话 | 仅用户级权限；卸载清理登录项；默认关闭验收见 `T-AUTOSTART-*` |
| 通知 | 首次关窗/首启、首次摘要时一次性说明；之后不打扰；更新走 Settings/托盘提示 | 扁平、不嵌套弹窗（符合现有 UI 偏好） |

**启动约定**：Electron 启动时先连接 manager 控制 socket；若 manager 未运行（默认按需场景：首次启动、上次 Stop & Quit、manager 空闲退出或机器重启后），清除 `desired.stopped` 标记并按需启动 launcher/manager，等待 endpoint 就绪后再创建窗口。登录自启开启时，登录项在登录时以 `--at-login` 运行 launcher（清除 `desired.stopped`）；Stop & Quit 写入 `desired.stopped=true` 且 manager 退出码 0，登录项/服务不会立即拉起，直到下次登录或用户再次显式启动。

---

## 9. 平台差异与限制

### 9.1 Windows

- **安装器与文件锁**：NSIS 替换安装目录（`desktop/electron-builder.cjs`）；runtime 全部在 `%LOCALAPPDATA%\iCode\runtime`，bridge 使用独立 Node/SEA（不再 `process.execPath`），因此运行中的会话不持有安装目录可执行文件/资源；安装器可安全替换 app。
- **ConPTY / Job**：每个 slot 的终端与 bridge/harness 子进程放进 Job Object（daemon 自己创建；`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），daemon 崩溃时内核清理子进程，避免孤儿；slot 之间/manager 与子进程之间允许 breakaway，避免 manager 重启/升级误杀。`ptyx/conpty_windows.go` 保留自研 ConPTY 绑定。
- **IPC**：命名管道 `\\.\pipe\icode-sessiond-<hostHash>-<slotId>`，DACL 仅当前用户 + token；manager 管道类似。
- **服务/自启（决定 #2）**：默认**按需启动**，不注册任何登录项或计划任务；Electron/CLI 需要时通过 detached launcher 启动 manager。仅当用户在 Settings 显式开启“登录后启动 runtime”时，注册当前用户登录计划任务（无管理员权限）运行稳定 launcher；关闭设置时删除该任务（不停止当前会话）。登录项启动使用 `--at-login`；不要使用会杀进程树的“结束任务”行为；child 进程 detached。
- **签名**：runtime 槽内所有 exe 使用 Authenticode 签名；staging 校验签名/SHA；SmartScreen/Defender 需在 CI 验证。
- **限制**：Windows 注销/重启会结束所有进程（crash boundary）；升级不依赖 Windows 重启。

### 9.2 macOS（决定 #1：稳定签名 / TCC 身份）

- **安装更新**：zip/dmg 替换 `.app`；runtime 在 `~/Library/Application Support/iCode/runtime`；不触碰运行中进程。
- **固定身份（发布阻塞项）**：采用组织冻结的稳定 Team ID 与固定 helper bundle identifier：
  - 主 app：`dev.icode.app`（既有）；
  - runtime helper/守护：固定 identifier `dev.icode.runtime`（作为 signed helper bundle 或稳定单二进制标识，所有版本使用同一 identifier/Team ID；禁止 ad-hoc 签名、禁止按构建更换）；
  - launchd label：固定 `dev.icode.runtime`（仅当用户开启“登录后启动 runtime”时写入 `~/Library/LaunchAgents/dev.icode.runtime.plist`，`RunAtLoad=true`、`KeepAlive SuccessfulExit=false`；子进程独立进程组，manager 重启不连带杀会话；关闭设置删除 plist，不停止当前会话）。
  - 该身份是**发布流水线阻塞项**：任何构建若 Team ID、helper identifier、硬编码 entitlements 与基线不一致，CI 必须失败，禁止发布。
- **签名/公证流程**：runtime 槽内所有可执行文件（`icode-runtime`、`icode-runtime-launcher`、`icode-api`、`icodelet`、`icode-sessiond`、独立 Node、helper bundle）均由发布流水线用同一 Team ID 签名并公证；vaulted 证书/密钥由发布系统管理；staging 时验证 `codesign --verify --deep --strict`、`spctl -a` 与 notarization ticket；从 `.app` 复制到 Application Support 时保留签名与扩展属性，不剥离签名/quarantine。
- **TCC 归属与升级约束**：TCC 授权按 helper 的 code requirement（identifier + Team ID）识别；daemon/harness 子进程继承/归属于稳定的 runtime helper 身份；版本槽路径变化（`versions/<v>/…`）不得改变身份，因此同一用户从 v1 升级到 v2 后已授予的 Desktop/Documents/Downloads/Full Disk Access 授权继续生效、不重复弹窗；如果未来更改 Team ID/identifier，会导致重新授权与 LaunchAgent 归属变化，必须视为破坏性变更并重新评审。首启若触发 TCC 提示，由用户授予；测试需覆盖 v1→v2 路径变化后授权保持。
- **限制**：无 cgroup；daemon 崩溃后子进程清理为 best-effort（记录 PGID/starttime，下次启动清理）；登录项（若开启）只保证 manager 存活，不保证会话跨机器重启。

### 9.3 Linux

- **安装更新**：AppImage 文件替换或 deb/rpm 包管理器替换 `/usr` 文件；runtime 在 `${XDG_DATA_HOME:-~/.local/share}/iCode/runtime`（用户可写、可执行）；若挂载 noexec，启动时检测并允许 `ICODE_RUNTIME_DIR` 覆盖，否则明确报错。
- **启动/自启（决定 #2）**：默认按需启动（Electron/CLI 启动 detached launcher）；不创建 systemd 单元或 autostart 文件。仅当用户开启设置时安装 `~/.config/systemd/user/dev.icode.runtime.service`（`KillMode=process`、`Restart=on-failure`）；若不可用则写 `~/.config/autostart/dev.icode.runtime.desktop` 启动 launcher；关闭设置删除对应配置但不停止当前会话。登录启动使用 `--at-login`。确保 `systemctl --user stop` 不会连带杀死 detached 会话（或明确其为 OS 级停止=crash boundary；manager 升级不通过 stop service 实现，而是 launcher 内切换）。
- **IPC**：`$XDG_RUNTIME_DIR/icode/` Unix socket（0700），token 0600，`SO_PEERCRED` 校验 UID；无 XDG_RUNTIME_DIR 时回退 runtimeRoot/run。
- **限制**：无 systemd 的桌面环境（freedesktop 等）以 XDG autostart/按需回退模式运行；AppImage 升级路径变化不影响 runtime。

### 9.4 WSL（Windows guest）

- **机制差异**：guest 不是 Electron 子进程；guest runtime 由 guest 内独立进程（wsl-bridge 按需拉起的 `setsid`/pidfile，或 guest 已有 systemd --user 时由其启动）运行；wsl-bridge 只做隧道/staging。单连接 `ServeListener` 改为循环 accept；API 端口变化通过 guest 稳定代理重定向；`host.json` 的 API URL 指向稳定代理，不再只读一次失效。
- **限制**：WSL 关闭/注销/机器重启是 crash boundary；guest 监听地址需限制在 WSL 虚拟接口（不可暴露 LAN），使用 TLS + secret；WSL1 不支持；需验证 WSL 镜像网络/NAT 模式下 Windows→guest 可达性（现有 `dialGuestAddress` 已尝试多地址，`wslbridge/bridge_windows.go:787-841`）。
- **升级**：Windows UI/API/Electron、wsl-bridge、guest host、guest daemon 均按 §5.7 连续；首次从旧架构升级同样一次性中断（§5.11）。

### 9.5 远程 host

- **机制差异**：无桌面 Electron/快捷键/托盘；runtime manager 由 OS 服务/管理员管理（服务器场景与桌面“默认不登录自启”不同：远程 host 通常需要常驻服务，由管理员配置/CLI 管理）；升级由管理员 `icode-runtime stage/apply` 或显式启用的 API `host.upgrade` 触发；没有 WSL；API 地址固定（host.json），不需要 endpoint 漂移处理（但支持热更新以防部署变更）。
- **限制**：协议窗口外不能接入新 API（但本地会话继续）；远程主机权限/服务由管理员控制；首次切换一次性中断需管理员公告；管理员控制的升级若会停会话必须先显式确认影响。

---

## 10. 安全模型与注意项

1. **本地控制面**：所有 daemon/manager socket/pipe 仅同用户；目录 0700、文件 0600、token 文件+socket 双认证、Unix peer UID 校验、Windows DACL+token；daemon/manager 不监听 TCP；不会留下未授权网络端口。每个 daemon slot 的 activity ingress 仅绑定 `127.0.0.1:0`，使用每会话随机 token，随 slot 退出关闭端口；不接受无 token 或跨用户请求。
2. **WSL 跨边界**：guest host 监听启用 TLS（guest 自签 + bridge 证书 pin）+ 每次连接 secret，绑定 WSL 虚拟接口；wsl-bridge secret 不落日志；guest 数据目录 0700。
3. **更新供应链**：electron-updater 的签名/sha512 验证；runtime staging 校验 manifest 每个文件的 sha256 与平台签名（Windows Authenticode / macOS codesign + notarization）；拒绝符号链接/路径穿越；版本槽目录不可变、0700；GC 路径校验在 runtimeRoot 内；不执行临时/世界可写目录中的二进制。
4. **旧版本 pin 与回滚**：pin 文件不可被普通 GC 删除；进程存活校验用 pid+starttime 防 PID 复用；旧版本仅保留受控窗口；失败回滚只允许新架构版本内且验证签名。
5. **数据与日志**：spool 含完整聊天/工具输出（0600/0700、配额、按会话清理）；日志不记录 admin token/host token/provider key/bridge secret；provider 密钥仅在子进程环境中；host.json/host.db/api.db 保持 0600。
6. **本地同用户威胁模型**：同用户进程可读取该用户文件（token/spool/host.db），与现状一致；不提供跨用户保护承诺；不同用户隔离由 OS 权限/命名管道 DACL/0700 保证。
7. **移动网关/远程 API**：不改变现有 API 认证（ticket/cookie/admin token/host token/TLS）；新本地通道不引入对公网监听。
8. **服务权限与自启**：默认不安装/不启用登录自启；仅在用户显式开启设置后安装 per-user 登录项（LaunchAgent/systemd --user 或 XDG autostart/普通用户计划任务），不要求管理员/root；关闭设置删除登录项但不停止当前会话；卸载清理登录项与 runtime 目录（保留用户数据由用户选择）。
9. **macOS 固定身份**：Team ID、helper bundle identifier（`dev.icode.runtime`）、launchd label（`dev.icode.runtime`）与 entitlements 在发布流水线强制校验，任何不一致构建不得发布；这是 TCC/Gatekeeper 授权与升级连续性的发布阻塞项（§9.2）。

---

## 11. 实现工作包与依赖顺序（仅工程依赖顺序，不是产品阶段）

详细拆分（每个工作包的范围、模块/文件、接口/表、DoD、验证、风险、spike）见 `IMPLEMENTATION.md`。总览：

| 包 | 名称 | 依赖（工程顺序） | 粗估 |
| --- | --- | --- | --- |
| W1 | 协议、manifest、endpoint/registry 与数据契约（含冻结 daemon core 规范、host↔API 区间/caps、`/v1/meta`、`session_owner_runtime`、schema/compat 策略） | —（配合 S1） | L（12–18 人日） |
| W2 | runtime 版本槽、manager/launcher、发现/认证/TLS/endpoint、按需启动与可选登录自启、pin/GC/回滚、manager 重启接管 | W1 | L（15–22 人日） |
| W3 | session owner core：slot 进程模型、PTY/ConPTY 所有权、终端流/lease/scrollback、Job/cgroup/进程组 | W1（S2） | L（14–20 人日） |
| W4 | session owner chat：bridge/独立 Node/harness 所有权、turn/pending/background、activity ingress、spool/ack/背压、provider cleanup | W1、W3（S2） | L（16–24 人日） |
| W5 | `icodelet` host.db 单写者、schema/online migration/备份、清理点分区改造、对账基础、queue/activity 投影 | W1、W3、W4 | M/L（10–15 人日） |
| W6 | `icodelet` 多 slot 路由、quiesce/handover/adopt/commit、两阶段 ack、失败回滚、host 崩溃接管、storage-move | W2、W5（S6） | L（15–22 人日） |
| W7 | API 重启编排、UI/客户端重连、混合版本协议区间/capability 降级、`/v1/meta`、跨架构降级保护接口 | W1、W2、W6 | L（12–18 人日） |
| W8 | 更新 staging/校验/状态机、强制/安全更新策略（不静默停会话）、更新失败回滚 | W2、W7 | M/L（10–15 人日） |
| W9 | 首次 v0.102.0 迁移（首启摘要/连续性标记/pre-continuity 备份）与跨架构降级（downgrade-prepare/备份恢复契约） | W2、W7、W8 | M（8–12 人日） |
| W10 | WSL 独立 guest host/稳定代理/隧道重连/guest runtime staging/guest daemon slots | W2、W3、W4、W6 | L（12–18 人日） |
| W11 | 远程 host runtime 模式、管理员/CLI/API opt-in 升级、协议窗口降级 | W2、W6 | M（7–11 人日） |
| W12 | Windows 平台：安装器/文件锁、独立 bridge 运行时、ConPTY Job、命名管道/DACL、可选登录任务、Authenticode | W2、W3、W4 | M（8–12 人日） |
| W13 | macOS 平台：固定 Team ID/helper identifier、签名/公证、TCC 归属、可选 LaunchAgent | W2、W3、W4 | M（8–12 人日） |
| W14 | Linux 平台：AppImage/deb/rpm、按需 launcher、可选 systemd/XDG autostart、XDG socket/noexec | W2、W3、W4 | S/M（5–8 人日） |
| W15 | 安全与可观测性加固：IPC 认证/权限、更新校验、spool 配额/权限、日志脱敏、审计、孤儿/端口检查 | W1–W4、W8 | M（6–10 人日） |
| W16 | 测试与证据基础设施：真实 Electron 夹具、fake provider/harness、故障/崩溃注入、三平台/WSL/远程、证据包、CI | W1 起贯穿，完成依赖 W1–W15 | L（15–22 人日） |

- 关键路径：`S1 → W1 → (W3/W4 与 W2 并行) → W5 → S6 → W6 → (W7→W8→W9) / W10 / W11 → W16`；W12–W14 在 W2/W3/W4 后并行；W15 贯穿。
- 总粗估：约 **180–270 人日**（±30%，含 spikes，不含发布审批/证书申请等待；并行后日历周期取决于团队规模）。spikes 与依赖详见 `IMPLEMENTATION.md`。

---

## 12. 已落定的 5 个决策与默认值

以下 5 项由产品负责人已拍板（详细影响见 `QUESTIONS.md`），不再作为开放问题：

1. **macOS 稳定签名 / TCC 身份**：固定 Team ID + helper bundle identifier（`dev.icode.runtime`）+ launchd label（`dev.icode.runtime`）；流水线强制签名/公证并校验；身份漂移为发布阻塞项；升级后 TCC 授权保持（§9.2、§10-9）。
2. **per-user 登录自启**：默认按需启动，不安装/不启用登录自启项；Settings 显式开启“登录后启动 runtime”才安装 LaunchAgent/systemd --user/XDG autostart/Windows 登录任务；关闭设置仅移除登录项不打断会话（§3.4、§8、§9）。
3. **安全强制更新**：不静默强停会话；到期前提示/截止时间；到期可阻止新会话、限制新 turn、标红状态；停进行中会话必须由用户通过明确的 Stop & Quit/强制更新确认框操作（列出影响，默认取消）；核心协议断裂/首次迁移同规则（v0.102.0 首次迁移的旧代码限制见 §5.11）（§5.3、§5.5、§8）。
4. **首次 v0.102.0 升级告知**：发布说明 + 首次启动摘要（结构化 `impacted` 列表、可 Resume 数、后续保证）+ 写入 `runtime/state/continuity.json` + 自动 pre-continuity 备份；不额外发布过渡版本；一次性中断不可避免（§5.11）。
5. **跨架构降级到 ≤ v0.102.0**：不支持保留会话；不允许静默降级；有活跃会话默认阻止；必须显式 Stop & Quit 后执行 `downgrade-prepare`（备份当前新架构状态 + 从 pre-continuity 备份恢复旧格式），再安装旧 app；新增数据不进入旧版（§7.3）。

其余默认值：

- 退出/关窗：关窗隐藏到托盘/后台；普通 Quit 只退 UI；Stop & Quit 才停会话（§8）。
- API 升级：允许短暂重启（自动重连），不需要零重启。
- 更新：UI 更新由用户点击应用；host/daemon/API 随更新自动无缝应用；强制/安全更新的受限行为与显式停止确认见决定 #3。
- daemon 升级：版本槽共存 + 旧 slot 保留到会话结束 + 冻结 core；不做 PTY live handover。
- 混合版本窗口：host↔API 与 UI↔API 支持至少当前 + 前 2 个版本（6 个月）；host↔daemon core 永久兼容（新能力 capability-gated）。
- storage-move：显式破坏性确认后停止全部会话再迁移。
- stop 语义：向用户/主动停止记 `cancelled`/`exit_requested`；queue 保留并暂停；崩溃记 failed/`host_restarted`。
- 队列在平滑接管中不人为暂停；仅崩溃/主动停止暂停。
- 运行时保留：current + previous + 有 pin 的版本；spool 每会话 64 MiB/总 1 GiB（可配置）。

**未决问题：无。** 设计层面无需再拍板的不可逆问题；`QUESTIONS.md` 仅保留 5 项决定的记录与影响说明。运维前置（非设计问题）：发布组织需提供决定 #1 所需的 Apple Team ID、分发证书/公证凭据并接入发布流水线；缺失将阻断 macOS 发布，但不会改变架构。

---

## 13. 验证入口

完整验收矩阵、证据标准、平台/WSL/远程/混合版本/首次迁移/降级/自启/强制更新/签名场景见 `TEST-MATRIX.md`；工作包、依赖、DoD、验证方式与 spikes 见 `IMPLEMENTATION.md`；5 项已决定记录见 `QUESTIONS.md`。

---

## 14. 附录：关键证据索引（基线 `484aa55`）

| 主题 | 位置 |
| --- | --- |
| Electron runtime 路径/启动/退出/更新 | `desktop/main.cjs:63-68,217-225,242-313,485-507,525-645,990-996,1011-1129,1413-1433,1452-1462,1954-1962` |
| bridge 使用 Electron Node / 打包 | `desktop/main.cjs:588-597`；`desktop/electron-builder.cjs:50-56,104-107`；`desktop/scripts/package.cjs` |
| WSL manager 启停/隧道/guest | `desktop/wsl-manager.cjs:374-384,437-540,706-716`；`server/internal/wslbridge/bridge_windows.go:144-203,368-408,554-570,660-780` |
| icodelet 入口/signal/serve/bridge 命令 | `server/cmd/icodelet/main.go:102-193,282-287,339-347` |
| icode-api 入口/signal | `server/cmd/icode-api/main.go:59-139` |
| Host 生命周期/锁/连接/清理 | `server/internal/host/agent.go:133-137,254-296,299-350,352-373,479-524,565-626` |
| Host 事件/终端 relay/storage move | `server/internal/host/events.go:12-43`；`terminal.go:13-78`；`storage_handlers.go:71-160` |
| 会话 Service Start/Close | `server/internal/session/service.go:291-350,353-396` |
| Chat 启动/事件/审批/queue/history | `server/internal/session/chat_runtime.go:122-260,281-620,809-1028,1080-1125`；`chat_queue.go:410-584` |
| PTY/ConPTY | `server/internal/ptyx/manager.go:9-15,63-107,160-190`；`session.go:125-180,382-439`；`conpty_windows.go:27-173` |
| Bridge wire/supervisor/adapter 子进程 | `server/internal/bridgewire/client.go:61-181`；`agentbridge/supervisor.go:50-171,263-282,329-348`；`runtime.go:154-170,220-300`；`bridge/src/main.ts:25-38`；`bridge/src/sessions/manager.ts:134-138`；`session.ts:262-276`；`bridge/src/process/child.ts:10-59` |
| Activity ingress/资产 | `server/internal/activity/service.go:102-180,181-278` |
| Provider 物化/Sweep | `server/internal/provider/materialize.go:75-125,291-343` |
| host.db schema/恢复/幂等 SQL | `server/internal/hostdata/schema.go:3`；`store.go:21-72,126-132`；`sessions.go:251-262`；`chat.go:136-195,237-273,327-391` |
| API 重启恢复 | `server/internal/api/server.go:72-135,192-214`；`bot_dispatch_service.go:117-164,188-200,930-1025`；`bot_group_service.go:138-200`；`bot_group_turns.go:36-172,397-538`；`bot_dispatch_store.go:558-563` |
| 协议/版本/身份 | `server/internal/protocol/envelope.go:16-17`；`api/hostws.go:62-124`；`host/identity.go:45-78`；`host/resolver.go:16-51`；`bridgewire/types.go:7` |
| 渲染层重连/更新 UI | `shared/client/events/host-events-controller.ts:206-300`；`shared/terminal/terminal-controller.ts:453-472`；`desktop/renderer/src/SettingsPage.tsx:784-829`；`desktop/preload.cjs`；`desktop/renderer/src/use-updates.ts` |
| 验证设施 | `verification/chat-ui/harness.mjs`；`verification/bot-harness-switch/`；`tests/release/update-e2e-win.cjs`；`.github/workflows/ci.yml:432-486,527-533,607-625,728-735` |

---

## 15. As-built 落地说明与偏差（2026-12-30）

实际实现与 §3–§10 的最终设计保持一致，具体代码/测试索引见 `IMPLEMENTATION.md §5`，验证证据见 `verification/upgrade-continuity/report.md`。以下为落地时明确的实现选择与偏差：

1. **进程模型**：Electron 已移除 API/host 子进程启动（仅通过稳定 launcher 调用 `icode-runtime` CLI/IPC）；`icode-runtime` manager 以 detached 进程持有 `icode-api`、`icodelet` 与版本化 `icode-sessiond` slots。普通 Quit 不停止 runtime/会话；Stop & Quit 通过 host 本地控制 socket 先 finalize owner 会话（写回 exited/requested）再停 host/API/slots/manager；30 分钟无会话 idle exit（保留 daemon slot 空闲自退/stale GC 机制）。
2. **版本、地板与 v0.105.0 release-prep**：v0.104.0 合并（`341314c` → `4c4e6b4`）后，release-prep 将 `package.json`/`desktop/package.json`/`mobile/app.json` 版本统一为 **`0.105.0`**（CHANGELOG `## [0.105.0] - 2026-12-30`；不改写 v0.104.0 历史，不移动 tag）。连续性架构下限 `ArchitectureMinVersion = "0.105.0"`：官方 v0.104.0 不带 continuity 架构（hostdata v16 / API v13），被视为跨架构降级；manager 对 `target == opts.Version`（0.105.0）放行，其他 `<0.105.0` 目标（0.104.0、0.103.0、0.102.0）均需 Stop & Quit + `downgrade-prepare`，不会静默降级。默认首次升级来源 `FromVersion = "0.104.0"`，目标为当前版本（0.105.0），打包 Electron 正常启动不依赖 `ICODE_FROM_VERSION`。
3. **协议**：daemon core 冻结为 `sessiond.ProtocolVersion = 1`，capabilities 列出 `core.v1/terminal.v1/chat.v1/activity.v1/spool.v1/multi-slot.v1`；API host 协议范围 [2,3]、legacy `ProtocolVersion=2` 兼容；host hello 不要求精确版本相等，协商取交集最高版本。daemon 自身不做多协议协商（v1 永久保持；未来只增能力/方法）。
4. **状态与 DB（合并后的迁移链）**：API DB 最终 schema **v14**：`v12`（既有 Group Chat 契约）→ `v13`（master v0.104 Bot Identity：`bot_group_members.avatar_sprite/avatar_accent`）→ `v14`（continuity：`hosts.protocol`）。host.db 最终 schema **v17**：`v15`（既有群聊/workspace）→ `v16`（master v0.104 Bot Identity：`bots.avatar_sprite/avatar_accent`）→ `v17`（continuity：`session_owner_runtime` 表与索引）。v15 + API v11 的 v0.102 profile 与官方 v0.104.0 profile（host v16/API v13）均一次打开依次跑完所有迁移，保留 Bot Identity 值与 continuity 表/列；未发布 feature-branch v13/v16 profile 也通过 v14/v17 条件补齐收敛。迁移前备份 `backups/host.db.pre-v17.<ts>.db` + `migration.json`（保留最近 3）。`downgrade-prepare` 按 pre-continuity 备份恢复：官方 v0.104.0 profile 恢复 host v16/API v13，v0.102 profile 恢复 host v15/API v11。所有本地 IPC 使用 localipc：Unix 0600 socket/0700 dir + Linux peer UID；Windows 命名管道 owner-only DACL。
5. **连续性/降级**：首次启动前 `EnsureContinuity` 幂等写 `continuity.json`、首次 pre-continuity 备份（host.db/api.db/身份/TLS/endpoint，带 SHA256 manifest）及结构化受影响摘要；UI 首启摘要对话框写 shown/ack；fresh profile 不显示摘要。`downgrade-prepare` 校验 runtime 停止且无 live 会话，备份当前状态（保留连续性标记副本）并恢复 pre-continuity 状态、清标记、写 `downgrade.json`。
6. **WSL**：guest host 已实现独立 detached（setsid/registry/secret 0600）、持久多连接监听、guest runtime 版本目录 staging、稳定 Bot API proxy port、动态重连 API endpoint、guest daemon slot 同构；但桌面 WSL manager 仍负责启动/持有每个 distro 的 wsl-bridge 子进程（guest host/daemon 会话不随 Electron 退出而消失，重启后重连）。把 bridge 监督迁入 `icode-runtime` host 模式及真实 Windows/WSL2 验证列为环境阻塞项。
7. **平台**：Linux 完成真实打包（unpacked）与 Electron/runtime 连续验证；Windows/macOS 完成代码、打包/签名/服务/Job/DACL/LaunchAgent 配置与交叉编译，无真实宿主/证书/公证/TCC 验证。详见 `IMPLEMENTATION.md §5.3`。
