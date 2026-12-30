# iCode upgrade-continuity 实现工作包（最终架构）

- 配套文档：`DESIGN.md`（架构与状态机）、`TEST-MATRIX.md`（验收矩阵）、`QUESTIONS.md`（5 项已决定记录）。
- 基线：`feature/session-daemon` @ `484aa55`（v0.102.0）。本文不修改产品代码；所有路径均指当前仓库真实文件。
- 执行原则：
  1. **一次交付最终架构**：W1–W16 共同构成最终形态；编号只表示工程依赖顺序，不是产品阶段，也不存在会被替换的过渡架构。
  2. 每个工作包都必须满足其 DoD 与验证；不允许留下未实现的占位。
  3. 5 项已决定（macOS 固定身份、默认按需启动、安全更新不静默停会话、首次升级告知、跨架构降级契约）是硬约束，已体现在相关 W 的范围内。
  4. 所有长驻进程、协议、表结构变更都必须具备回滚/降级方式；无法回滚的迁移必须走两阶段提交或备份恢复契约。

---

## 1. 总览、依赖 DAG 与粗估

### 1.1 工作包总表

| 包 | 名称 | 主要依赖 | 规模 | 粗估（人日） |
| --- | --- | --- | --- | --- |
| W1 | 协议、manifest/registry/endpoint、DB 契约与冻结 daemon core 规范 | —（S1 先行/并行） | L | 12–18 |
| W2 | runtime 版本槽、manager/launcher、按需启动与可选登录自启、发现/认证/TLS/endpoint、pin/GC/回滚 | W1 | L | 15–22 |
| W3 | session owner core：slot 进程、PTY/ConPTY 所有权、终端流/lease/scrollback、Job/cgroup/进程组 | W1（S2） | L | 14–20 |
| W4 | session owner chat：bridge/独立 Node/harness 所有权、turn/request/background、activity ingress、spool/ack/背压、provider cleanup | W1、W3（S2） | L | 16–24 |
| W5 | `icodelet` host.db 单写者、schema/online migration/备份、清理点分区改造、对账基础、queue/activity 投影 | W1、W3、W4 | M/L | 10–15 |
| W6 | `icodelet` 多 slot 路由、quiesce/handover/adopt/commit、两阶段 ack、失败回滚、host 崩溃接管、storage-move | W2、W5（S6） | L | 15–22 |
| W7 | API 重启编排、UI/客户端重连、混合版本协议区间/capability、`/v1/meta`、跨架构降级保护接口 | W1、W2、W6 | L | 12–18 |
| W8 | 更新 staging/校验/状态机、安全强制更新策略（不静默停会话）、更新失败回滚 | W2、W7 | M/L | 10–15 |
| W9 | 首次 v0.102.0 迁移（首启摘要/连续性标记/pre-continuity 备份）与跨架构降级（`downgrade-prepare`/备份恢复） | W2、W7、W8 | M | 8–12 |
| W10 | WSL 独立 guest host、稳定代理、隧道重连、guest runtime staging、guest daemon slots | W2、W3、W4、W6（S4） | L | 12–18 |
| W11 | 远程 host runtime 模式、管理员/CLI/API opt-in 升级、协议窗口降级 | W2、W6 | M | 7–11 |
| W12 | Windows：安装器/文件锁、独立 bridge 运行时、ConPTY Job、命名管道/DACL、可选登录任务、Authenticode | W2、W3、W4（S3） | M | 8–12 |
| W13 | macOS：固定 Team ID/helper identifier、签名/公证、TCC 归属、可选 LaunchAgent | W2、W3、W4（S5） | M | 8–12 |
| W14 | Linux：AppImage/deb/rpm、按需 launcher、可选 systemd/XDG autostart、XDG socket/noexec | W2、W3、W4 | S/M | 5–8 |
| W15 | 安全与可观测性加固：IPC 认证/权限、更新校验、spool 配额/权限、日志脱敏、审计、孤儿/端口检查 | W1–W4、W8 | M | 6–10 |
| W16 | 测试与证据基础设施：真实 Electron 夹具、fake provider/harness、故障/崩溃注入、三平台/WSL/远程、证据包、CI | W1 起贯穿；完成依赖 W1–W15 | L | 15–22 |

**总粗估**：约 **180–270 人日**（±30%，含 spikes，不含发布审批/Apple 证书申请等待；并行后日历周期取决于投入人数）。估算按单包含测试与文档工作计；spikes 若暴露阻塞性风险，相关包需重估。

### 1.2 依赖 DAG

```
S1 ──► W1 ──► W2 ───────────────┐
        │      ├─► W12 (Win)     │
        │      ├─► W13 (macOS)   │
        │      └─► W14 (Linux)   │
        ├─► S2 ─► W3 ─► W4 ─► W5 ─► S6 ─► W6 ─┬─► W7 ─► W8 ─► W9 ─┐
        │                                  ├─► W10 (S4)          │
        │                                  ├─► W11               │
        │                                  └─────────────────────┤
        └─────────────────────────────► W15                     ├─► W16
S3 (Windows) 先于 W12 定稿；S4 先于 W10；S5 先于 W13；S6 先于 W6 定稿。
```

- **关键路径**：`S1 → W1 → W3/W4 → W5 → S6 → W6 → (W7→W8→W9) / W10 / W11 → W16`。
- W2 可与 W3/W4 并行（W1 契约稳定后）；W12–W14 在 W2/W3/W4 接口冻结后并行；W15 贯穿各包并在 W8 后收口。
- 每个 spike 的结论必须回写 W1 契约文档与对应 W 的实现，不允许 spike 与实现脱节。

### 1.3 必须先做的 Spikes（退出标准）

| Spike | 目标/问题 | 方法 | 退出标准（可判定） | 影响包 |
| --- | --- | --- | --- | --- |
| **S1 冻结 daemon core 协议 + 多 slot 接管证明** | 冻结 core v1 是否足够支撑中继、重放、请求/审批、多 slot 路由与永久向后兼容？ | 写一份协议 spec + 假 daemon/host 原型（Linux），模拟 live local terminal + chat 跨 host 重启；同时起 v1/v2 两个 slot | 1) spec 列出全部方法/事件/错误码/ack/游标语义并冻结；2) host 重启后同 PTY/chat 会话继续，事件 seq 连续、ack 后不重放、重放幂等；3) host 同时路由两个 slot 且新会话走 preferred；4) 明确任何未来只允许增量方法/capability | W1、W3、W4、W6 |
| **S2 PTY/ConPTY/bridge/harness/activity 所有权抽取与崩溃清理** | 把 `ptyx`、`agentbridge`、`activity` 从 `icodelet` 抽到独立 daemon 是否可行？daemon 崩溃能否无孤儿？ | 原型 daemon 持有真实 PTY + bridge（Node）+ harness；在 Windows 上包 Job Object、Linux cgroup/进程组、macOS PGID 记录；`kill -9` daemon 后检查子进程 | 1) 终端/chat 在 host 重启时由 daemon 保持；2) Windows Job 关闭即清理 bridge/harness/终端，无孤儿；3) Linux 进程组/cgroup 清理通过；macOS 记录 PGID 并在下次启动清理成功；4) bridge 子进程加入 daemon Job/cgroup（修正 `bridge/src/process/child.ts:10-22` 的 detached）；5) activity ingress 由 daemon 持有且 hook 事件正常 | W3、W4、W12 |
| **S3 Windows 安装器/文件锁 + bridge 运行时脱离安装目录** | 在会话存活时运行 NSIS 更新能否成功替换 app？独立 Node/SEA bridge 是否可行且签名/体积可接受？ | 用现有 `tests/release/update-e2e-win.cjs` 夹具：运行终端+chat，用独立 Node/SEA 启动 bridge（runtimeRoot 内），触发真实 NSIS 更新 | 1) NSIS 更新成功替换 app，无“文件被占用”；2) 会话 PTY PID/starttime 与 chat turn 连续，bridge 无锁冲突；3) bridge 运行时位于 runtimeRoot 且签名/启动验证通过；4) 明确 Node 打包 vs SEA 的最终选型与体积/签名影响 | W12、W2、W8 |
| **S4 WSL 独立 guest host + 稳定代理 + 隧道重连** | 能否让 guest host/daemon 脱离 `wsl.exe`/`wsl-bridge` 存活？API 端口变化与 bridge 重启时如何重连？ | 原型：guest 内 setsid/pidfile（或 systemd --user）启动 host；guest listener（TLS+secret）写 endpoint；wsl-bridge 发现并隧道；API 换端口、杀 wsl-bridge、杀 API；guest 运行终端+chat | 1) 杀 wsl-bridge/API 后 guest host/daemon 与会话存活；2) 新 bridge 自动重连 guest；3) API 端口变化后 guest 代理/endpoint 恢复；4) `host.json` 不再需改写即可访问 API；5) WSL 网络模式（NAT/镜像）可达性验证通过 | W10 |
| **S5 macOS 固定签名 / TCC / LaunchAgent** | 固定 Team ID + helper identifier 能否保证跨版本槽路径变化 TCC 授权保持？LaunchAgent 可选启停是否可靠？ | 用真实 Developer ID/notarization 构建 v1/v2 helper；从 .app 复制到 Application Support 的不同 `versions/<v>` 路径运行；授予受保护目录访问后升级；测试 LaunchAgent 开关/Stop & Quit/登录 | 1) 两版本 `codesign --verify --deep --strict`、`spctl`、notarization 通过且 code requirement 相同；2) v1 授权后 v2 访问同一受保护目录无需再次弹窗（TCC 数据库记录一致）；3) LaunchAgent 仅开启设置时存在，label 固定，重启 manager 不杀子进程；关闭/Stop & Quit 行为符合设计；4) 明确 quarantine/复制流程 | W13 |
| **S6 host 两阶段回滚与 DB 迁移 + spool 重放** | 候选 host 在迁移/apply 后、commit 前失败时，备份恢复 + daemon spool 重放能否做到不丢不重？ | 原型 host.db 备份 + daemon spool，注入候选 host 迁移后失败/写库后失败，验证恢复旧 host 重放（幂等） | 1) 回滚后 DB 无丢行/重复行；2) daemon spool 未 trim，旧 host 从旧 `acked_seq` 重放收敛；3) 破坏性迁移失败恢复备份成功；4) 明确 host.db schema compat 策略与测试用例 | W5、W6 |

Spike 失败/超标的处置：若 S1 无法冻结稳定 core、S2 在任一平台无法避免孤儿或无法抽取、S3 更新仍受文件锁、S4 隧道不可靠、S5 TCC 不保持或签名受阻、S6 重放不幂等 —— 必须回到设计评审调整方案（不能搁置该能力或静默停会话）。S3 的 Node vs SEA 选型、S2 的 Job/cgroup 方案需在 spike 结束时写 ADR 附在 `prototypes/upgrade-continuity/` 或工程文档中。

---

## 2. 工作包详情

> 约定：每个包列出的现有文件/函数是**必须改造/对接的真实起点**；新增包/文件命名是实现建议，不限制等价实现，但契约需一致。

### W1 协议、manifest/registry/endpoint 与数据契约（含冻结 daemon core 规范）

- **目标与范围**：
  - 冻结 `icode-sessiond` core 协议 v1（§DESIGN 4）及兼容/扩展规则；定义 host↔API 协议区间 + capabilities；定义 UI↔API `/v1/meta`；定义 runtime manifest、slot registry、manager endpoint、进程 registry、host.db `session_owner_runtime` 表与 schema/compat 策略。
  - 不做：不实现 daemon 进程/manager 逻辑；不改业务行为。
- **涉及模块/文件/协议/表**：
  - 现有：`server/internal/protocol/envelope.go`（`Version=2`、精确匹配）、`methods.go`、`dto.go`、`conn.go`；`server/internal/api/hostws.go`（`HostHello` 69-70 精确检查）；`server/internal/bridgewire/types.go`（bridge 协议不变，仅内部）；`server/internal/host/identity.go`（host.json）；`server/internal/hostdata/schema.go`（`schemaVersion=15`）、`store.go`（`user_version`/`ErrSchemaNewer`）；`server/internal/api/store.go`（`api.db` schema 11）；`desktop/main.cjs`（endpoint/更新环境变量）；`desktop/wsl-manager.cjs`。
  - 新增（建议）：`server/internal/sessiond/protocol`（daemon core v1 blob/类型）、`server/internal/runtime/spec`（manifest/registry/endpoint 类型与校验）、`shared/` 或 `desktop/renderer/src` 的 `/v1/meta` 客户端类型；`IMPLEMENTATION` 时代 ADR。
- **关键接口/数据契约/状态机变化**：
  - `HostHello`: `{protocolMin, protocolMax, capabilities}`；`HostHelloResult`: `{protocol, serverCapabilities, heartbeatIntervalMs}`；API 选择交集、拒绝返回 `unsupported_version{supportedMin,supportedMax}`；未知方法 `host_unsupported`。
  - `/v1/meta`: `{apiVersion, apiCompatibility:{minClient,maxClient}, capabilities}`。
  - Daemon core v1：传输（Unix socket/Windows named pipe/guest TLS listener）、认证 token+peer、`daemon.hello`、`session.list/spawn/attach/ack/commit/detach/stop/remove`、`pty.*`、`chat.prompt/steer/cancel/respond/commands/setPermissionMode/stopBackgroundTask`、`activity.ack`、事件 envelope `{sessionId, incarnationId, seq, bridgeSeq?, type, data}`、错误码、spool 配额/溢出语义；冻结规则（核心不删改，扩展只增能力）。
  - Manifest：版本、组件路径/sha256/平台签名、协议区间（api/host/daemon）、Node/bridge 资产、WSL guest 二进制。Registry：slot 注册文件/socket/pipe 地址/pid/starttime/协议/caps/sessionCount；manager endpoint/进程 registry。
  - `session_owner_runtime` DDL 与迁移策略（additive、`compat_version`）。
- **依赖与顺序**：无前置；S1 结论回写本包；先冻结字段/错误码，后续包按此实现。
- **DoD**：
  - 协议 spec + JSON schema/Go 类型有单元测试（编解码、区间协商、错误码、版本不匹配）；host.db 迁移测试（新表创建、旧库升级、compat 行为）；manifest/registry/endpoint 校验测试（含路径穿越/符号链接拒绝用例）；所有包引用的契约字段在此有唯一来源。
- **验证**：Go 单测（`go test ./server/internal/protocol/...` + 新包）；`go vet`/race；tsc typecheck（共享类型）；契约 golden 文件；S1 原型验收。
- **风险/回滚/降级**：
  - 风险：过早冻结 core 导致后续功能受限。对策：只冻结“控制/订阅/重放/请求/终端/聊天基础”最小集；扩展走 capabilities；S1 用真实 PTY+chat 场景演练。
  - 回滚：所有新增字段/表为 additive，旧 host（新架构 previous）可忽略未知项；协议常量支持窗口可调但要测试。
- **Spike**：S1（必须先做/并行）。

### W2 runtime 版本槽、manager/launcher、按需启动与可选登录自启、发现/认证/TLS/endpoint、pin/GC/回滚

- **目标与范围**：
  - 实现 `icode-runtime` manager + 稳定 `icode-runtime-launcher`；per-user runtimeRoot 版本槽、manifest 校验 staging、pin/注册/GC/回滚；detached 子进程 registry；endpoint/TLS/token 管理；按需启动与可选登录自启（决定 D2）；manager 重启/升级接管；WSL bridge 监督（仅托管，不含 WSL 协议）。
  - 不做：不实现 daemon PTY/chat（W3/W4）；不实现 host 业务/DB（W5/W6）；不安装任何登录项除非用户显式开启设置。
- **涉及模块/文件**：
  - 现有：`desktop/main.cjs`（runtime 路径 63-68、spawn 217-225、start/stop 242-313/525-645、bridge env 588-597、updates 990-1129、IPC 1413-1462、before-quit/window-all-closed 1954-1962）；`desktop/preload.cjs`、`desktop/renderer/src/use-updates.ts`、`SettingsPage.tsx`（新增“登录后启动 runtime”设置与 runtime 状态）、`desktop/renderer/src/useRuntimeInfo.ts`、`desktop/wsl-manager.cjs`；`desktop/scripts/package.cjs`、`desktop/electron-builder.cjs`；`server/internal/localcert`、`server/internal/lockfile`、`server/cmd/icode-api/main.go`、`server/cmd/icodelet/main.go`；`server/internal/host/identity.go`、`agent.go`（endpoint 刷新与启动参数）。
  - 新增（建议）：`server/cmd/icode-runtime`、`server/internal/runtime/{manager,registry,slots,endpoint,service,autostart}`；`server/internal/runtime/proc`（detached spawn/pid+starttime 校验/Job 兼容）；OS 服务配置模板。
- **关键接口/契约/状态机**：
  - 目录布局 `runtimeRoot/versions/<ver>/`、`current.json`、`pins/`、`state/processes/*.json`、`state/manager.json`、`state/desired.json`、`state/api-endpoint.json`、`runtime-endpoint.json`（§DESIGN 3.4）。
  - 控制协议：`runtime.status/stage/apply/restart-api/handover-host/prefer-daemon/stop-all/shutdown-manager/downgrade-check/downgrade-prepare`；manager 控制 socket/pipe 认证（同用户 token）。
  - 按需启动状态机：未运行→Electron/CLI 启动 launcher→manager→API/host/daemon；普通 Quit 后保持（有会话）或空闲超时退出（无会话）；Stop & Quit 写 `desired.stopped` 并 0 退出；登录项 `--at-login` 清除标记；登录项安装/开启/关闭/卸载仅由设置驱动；服务配置 `Restart=on-failure/KeepAlive SuccessfulExit=false`。
  - endpoint：持久端口、证书复用、fingerprint 推送；`api.endpoint` 控制通知；host 重连前刷新。
- **依赖与顺序**：W1；S2 提供 detached/Job 语义（并行）。先做 registry/版本槽/校验/endpoint，再做 stage/GC，再做登录项设置、manager 接管。
- **DoD**：
  - 版本槽 staging/校验拒绝篡改/穿越/符号链接；GC 保留 current/previous/pinned/占用；pin 用 pid+starttime 验证；manager 重启/升级不杀子进程并重新接管；endpoint 稳定与换端口刷新；Electron 不再直接 spawn/stop runtime；默认无登录项（三平台分别验证），开启/关闭设置正确；控制接口有权限保护；可执行文件路径/权限/服务配置文档化。
- **验证**：
  - Go 单测：slot 目录/manifest/GC/pin/pid 校验/endpoint/registry/lock；`go test -race`。
  - 桌面壳 `node --check`、`node --test desktop/wsl-manager.test.cjs` 等（更新/新增单测）。
  - 渲染层 `pnpm typecheck`、`pnpm test`（设置开关）、`pnpm test:e2e`。
  - 真实 Electron 集成：`T-MGR-01/02/05`、`T-AUTOSTART-01..07`、`T-SEC-01/04`；三平台模拟更新；WSL bridge 注册/监督（配合 W10）。
- **风险/回滚**：
  - 风险：Windows 计划任务/杀进程树、macOS LaunchAgent 对 detached 子进程、systemd 作用域；OC 校验误拒合法构建；endpoint 端口竞争。
  - 回滚：保留 previous 版本并支持 pointer 回退；登录项可通过设置/卸载清理；控制接口支持关闭登录项不杀会话；失败升级保留原运行进程。
- **Spike**：S2（Job/cgroup 与 detached 语义）、S3（Windows 锁）、S5（LaunchAgent 可选）。

### W3 session owner core：slot 进程模型、PTY/ConPTY 所有权、终端流/lease/scrollback、Job/cgroup/进程组

- **目标与范围**：
  - 新建 `icode-sessiond` 可执行与内部核心：slot 注册/启动（detached）、协议 server（core/terminal 部分）、PTY/ConPTY 创建/持有/关闭、终端子进程、scrollback ring、事件 seq/订阅/快照、input lease/resize/write、Job Object/cgroup/进程组归属、slot 空闲退出/崩溃清理。
  - 不做：不实现 chat/bridge/activity spool（W4）；不写 host.db；不实现 host 路由/接管（W5/W6）。
- **涉及模块/文件**：
  - 现有：`server/internal/ptyx/{manager.go,session.go,process.go,ring.go,subscriber.go,config.go,go_pty.go,go_pty_unix.go,conpty_windows.go,spawn.go}`；`server/internal/session/terminal.go`（Attach/Terminal 逻辑）、`lifecycle.go`（Stop 语义）、`shell.go`（shell 启动参数）；`server/cmd/icodelet/main.go`；`server/internal/host/terminal.go`（relay 逻辑保留于 host 侧）。
  - 新增：`server/cmd/icode-sessiond`、`server/internal/sessiond/{server,slot,registry,terminal,process_owner}`；protocol 客户端/host 代理接口（W6 使用）。
- **关键接口/契约/状态机**：
  - `session.spawn` kind terminal/shell：argv/cwd/env/cols/rows/scrollback；`session.list/attach/ack/detach/stop/remove`；`pty.attach/input/resize/lease/detach`；事件 `pty.data/lagged/exit`；每会话 terminal seq；快照/截断语义沿用 `ptyx` 2 MiB ring 与 `MaxSnapshotBytes`（`protocol/envelope.go`）。
  - Slot 生命周期：launch → registry 写入 → READY；`sessionCount=0` 空闲超时退出；`shutdown` 仅 Stop & Quit；崩溃清理（Job/cgroup/PGID）记录。
  - 日志：`sessiond-<slot>.log`（0600，脱敏）。
- **依赖与顺序**：W1、S2；先在 Linux/Windows 验证 PTY ownership 与崩溃清理，再接 macOS（S5/W13 身份）。
- **DoD**：
  - daemon 进程内独立持有终端会话；`icodelet` 不再创建 PTY（由代理调用）；PTY PID/输出在 host 重启时由 daemon 保持；lease/resize/snapshot/lagged/exit 与现有 `ptyx` 行为测试等价；Job/cgroup/PGID 清理测试通过（无孤儿）；slot 注册/空闲退出/白名单寄存器；协议单测。
- **验证**：
  - Go 单测（sessiond + ptyx 复用，`go test -race ./server/internal/sessiond/... ./server/internal/ptyx/...`）；Windows 单测/集成（ConPTY、Job）；Linux 集成；macOS 模拟。
  - 真实 Electron：`T-HOST-01`、`T-DAEMON-01/02/06`、`T-RECON-01`、`T-SEC-05`。
  - Playwright/真实终端：终端命令与心跳、lease 多客户端（`T-UI-07`）。
- **风险/回滚**：
  - 风险：Windows ConPTY 句柄/Job 语义、Unix 进程组与 bridge 子进程冲突、macOS socket 路径长度、PTY 性能/内存。
  - 回滚：实现期间保留 host 内旧路径不可行（最终架构必须切换）；通过 W3/W4 的 feature flag（仅开发/验证期）允许旧 in-process 运行以对比测试，但发布必须走最终路径；版本槽允许回退 previous 二进制。
- **Spike**：S2。

### W4 session owner chat：bridge/独立 Node/harness 所有权、turn/request/background、activity ingress、spool/ack/背压、provider cleanup

- **目标与范围**：
  - daemon 持有 chat bridge 进程（`icode-sessiond` 启动 Node + `icode-bridge.mjs`，拥有 stdio 两端）、harness/ACP 子进程归属与清理、turn 流/bridge seq、pending permission/question waiter、background/subagent 事件、activity ingress 与 hook 资产、provider cleanup 回调、事件 spool/ack/重放/配额、chat 协议方法。
  - 不做：不实现 host 业务管线/DB（W5）；不实现路由/adoption（W6）；不设计 UI。
- **涉及模块/文件**：
  - 现有：`server/internal/agentbridge/{supervisor.go,runtime.go}`；`server/internal/bridgewire/{client.go,types.go}`；`bridge/src/{main.ts,bridge.ts}`；`bridge/src/sessions/{manager.ts,session.ts,state.ts}`；`bridge/src/process/{child.ts,command.ts,lines.ts,logs.ts}`；`bridge/src/adapters/*`；`server/internal/activity/{service.go,ingress.go,observer.go,claude.go,opencode.go,program.go,parser.go,state.go,files.go}`；`server/internal/provider/materialize.go`（cleanupPath 约定）；`server/internal/session/{chat.go,chat_runtime.go,chat_queue.go}`（逻辑参考/事件语义）。
  - 新增：`server/internal/sessiond/{chat,bridge_owner,activity,spool,request_waiter}`；bridge 启动封装（独立 Node 路径由 manifest 解析）；spool 文件格式/索引。
- **关键接口/契约/状态机**：
  - `session.spawn` chat spec（launch/model/permission/instructions/providerHandle/cleanupPaths/harness capabilities/bridgeAssetVersion）；`chat.prompt/steer/cancel/respond/commands/setPermissionMode/stopBackgroundTask`；事件列表与 bridge seq 透传；`request.opened/closed`；`activity.summary/ack`；`journal_overflow`。
  - Spool：append、按 seq 重放、ack 截断、配额/溢出显式失败、两阶段 commit ack（与 W6 契约）、文件权限 0600/目录 0700。
  - Activity：每 slot ingress `127.0.0.1:0`，每会话 token，资产目录 `<hostData>/activity/<slotId>/`，按 harness 能力注入 env/args/settings/plugin；unread/attention 状态与 host ack 协调。
  - Bridge 子进程归属：修正 `bridge/src/process/child.ts` 脱离 daemon Job/cgroup 的 `detached` 行为；`closeChild` 按组清理保留。
- **依赖与顺序**：W1、W3（slot/server）；S2；先做 bridge/harness 所有权与 spool，再做 activity 迁移，再做请求/背压。
- **DoD**：
  - daemon 独立运行 chat 会话，host 重启期间 turn 继续、事件入 spool、重连后按 seq 重放不丢不重；pending waiter 跨 host 重连保持；activity ingress 在 host 重启后仍有效；provider cleanup 目录在会话结束/daemon 崩溃后按契约清理；配额溢出显式错误；spool 不落密钥；协议/单测覆盖所有方法。
- **验证**：
  - Go 单测：`agentbridge`/bridgewire 适配改造测试；fake bridge 进程；spool/ack/replay/overflow；activity ingress 重启场景；provider cleanup。
  - `pnpm -C bridge test`（现有 Vitest）与 bridge 构建/类型检查；新增 chat daemon 集成测试。
  - 真实 Electron + fake provider（`verification/chat-ui/fake-provider.mjs`、`fake-codex.mjs`、wrapper）：`T-UI-02/03/04`、`T-HOST-02/03/04/05/11/12`、`T-RECON-02/03`、`T-SEC-06`。
- **风险/回滚**：
  - 风险：bridge stdin EOF 退出语义（`bridge/src/main.ts:35-38`）与 daemon 崩溃/重启的耦合；Node 资产体积/签名；hook 资产多 slot 隔离；spool 增长/敏感内容。
  - 回滚：slot 版本槽保留 previous；spool 格式版本化；bridge 资产随 slot pin；功能开关仅开发期用（最终发布不切回 host 内 bridge）。
- **Spike**：S2。

### W5 `icodelet` host.db 单写者、schema/online migration/备份、清理点分区改造、对账基础、queue/activity 投影

- **目标与范围**：
  - host.db 继续是唯一写者；新增 `session_owner_runtime` 游标表与迁移策略；把 `Service.Start/Close` 的全局清理改为逐会话/分区处理；provider Sweep exclusion；queue 平滑接管规则；activity host 侧投影；备份/恢复工具；对账基础函数（幂等 upsert、cursor 管理）。
  - 不做：不实现 daemon 进程；不实现 handover 编排/API（W6/W7）。
- **涉及模块/文件**：
  - 现有：`server/internal/hostdata/{store.go,schema.go,sessions.go,chat.go,bots.go,groups.go}`；`server/internal/session/{service.go,lifecycle.go,chat_runtime.go,chat_queue.go,events.go,create.go}`；`server/internal/host/{agent.go,handlers.go,events.go,worker_handlers.go,bot_handlers.go,group_handlers.go}`；`server/internal/provider/materialize.go`；`server/internal/activity/*`（host 投影改造）。
  - 新增：`server/internal/hostdata/backup.go`（checkpoint/copy/restore/verify）、`session/owner_runtime.go`、`session/recovery.go`（分区恢复）、`session/handover_state.go`。
- **关键接口/契约/状态机**：
  - `session_owner_runtime` 读写与 `acked_seq` 游标；迁移 `user_version/compat_version` 策略；备份目录/校验。
  - `Service.Start` 改为接受 adoption 集合：adopted 会话跳过 `RecoverActive/ExpirePendingRequests/FailOpenTurns/SettleOpenWork/Sweep`；非 adopted 走旧逻辑；`Service.Close` 的 normal handover 模式不调用 `pty.Close/chat.Close`，只 detach/flush；仅 Stop & Quit/无 daemon 场景全停。
  - Queue：平滑接管不置 `restarted`；崩溃/Stop 置暂停；activity 投影与 `activity.ack`。
- **依赖与顺序**：W1、W3、W4；S6 先行验证备份/回滚。先做 schema/备份/Sweep 排除/恢复分区，再做 queue/activity 投影。
- **DoD**：
  - 迁移可升级旧 v15 host.db 并支持 previous 新架构 host 打开（compat 策略测试）；备份/恢复校验通过；所有清理点按 §DESIGN 6.3 分区，有对应单测；adopt 会话不被误删 provider/过期请求/误 fail turn；数据库无重复；queue 规则测试通过。
- **验证**：
  - Go 单测：`hostdata` 迁移/备份/恢复、`session` 恢复分区、`provider` sweep exclusion、queue 状态机；`go test -race`。
  - S6 原型；后续 W6 集成场景 `T-HOST-07/08/10/11/12`。
- **风险/回滚**：
  - 风险：SQLite 备份一致性/WAL、老 schema 兼容、清理逻辑遗漏。
  - 回滚：每次迁移前备份；additive 优先；旧版本可读 compat 内 schema；破坏性迁移依赖备份恢复 + spool 重放（W6）。
- **Spike**：S6。

### W6 `icodelet` 多 slot 路由、quiesce/handover/adopt/commit、两阶段 ack、失败回滚、host 崩溃接管、storage-move

- **目标与范围**：
  - host 成为多 daemon slot 客户端与路由器；实现 quiesce → handover → adopt → commit 状态机；slot 发现/验证/清理；daemon 代理 runtime（ChatSession/Terminal 实现）；接管对账（四类映射、pending/queue/turn）；两阶段 ack/commit；host 崩溃自动接管；停止/重试/回滚；storage-move 集成；provider ephemeral 清理协调。
  - 不做：不实现 daemon 内部；不实现 API/UI 重连（W7）。
- **涉及模块/文件**：
  - 现有：`server/internal/session/{service.go,lifecycle.go,terminal.go,chat_runtime.go,chat_queue.go,events.go}`；`server/internal/host/{agent.go,handlers.go,events.go,terminal.go,storage_handlers.go,worker_handlers.go,bot_handlers.go,group_handlers.go}`；`server/cmd/icodelet/main.go`；`server/internal/api/hostws.go`（host hello 对接）；`server/internal/storage/*`（move 集成）。
  - 新增：`server/internal/host/sessiond_client.go`、`routing.go`、`handover.go`；`server/internal/session/daemon_runtime.go`（ChatSession/Terminal 代理）；`server/internal/sessiond/client`（若放在 sessiond 包）。
- **关键接口/契约/状态机**：
  - Slot 发现：扫描 `<hostData>/sessiond/slots/*.json` → pid/starttime 校验 → `daemon.hello` 区间协商 → `session.list`；stale 清理；孤儿会话显式 stop。
  - 路由：`sessionId/incarnationId → slotId`；host RPC 全部按会话路由；`session.create` 选 preferred 兼容 slot（必要时启动新 slot）。
  - Handover 状态机（§DESIGN 5.4）：quiesce（拒绝新 mutating RPC 返回 `host_restarting`、flush、释放锁、退出、不发 daemon stop）→ 新 host 启动（备份/迁移、adopt、重放、connect API、健康窗口）→ commit（ack/commit 释放 spool、更新 registry/current、旧 host un-pin）；失败恢复备份+旧 host 重放；并发锁。
  - 两阶段 ack：adoption 期间不 ack/不 trim；健康通过后 commit；host 崩溃/回滚重放幂等。
  - `Service.Stop/loop` 与 daemon stop 语义；storage-move 顺序（停会话→停 daemon→move→重启）。
- **依赖与顺序**：W2、W5、S6；先做 slot discovery/路由/单 slot adopt，再做 handover 状态机与回滚，再做 host crash 接管与 storage-move。
- **DoD**：
  - 候选 host 可在 live 会话存在时完成 handover；adopt 后 PTY/slot/PID/incarnation 不变、turn/request/queue 连续；失败注入回滚无丢无重；host 崩溃重启自动 adopt；storage-move 按契约停止/迁移/重启；旧 daemon slot 可被新 host 接管；协议区间无交集显式失败不杀会话；所有事件幂等与游标有测试。
- **验证**：
  - Go 单测：routing/adoption/recovery/backup/ack 幂等；集成测试用真实 daemon（W3/W4）+ fake API/Electron；`T-HOST-01..15`。
  - 真实 Electron：`T-UI-01/02`、`T-HOST-*`、`T-LIFE-03/05/06/07`、`T-DAEMON-01/02/03`、`T-MIX-05`、`T-RECON-*`、`T-SEC-05`。
  - 故障注入：S6 场景（迁移后失败、apply 后失败、ack 前杀 host）。
- **风险/回滚**：
  - 风险：多 slot 生命周期竞态、两阶段 ack 遗漏、quiesce 期间新 RPC、旧 host 回滚 schema、daemon 协议不兼容。
  - 回滚：H2 失败恢复备份+旧 host；daemon 不 trim spool；slot 不因升级被杀；所有控制操作幂等可重试。
- **Spike**：S1（协议/多 slot）、S6（两阶段回滚）。

### W7 API 重启编排、UI/客户端重连、混合版本协议区间/capability、`/v1/meta`、跨架构降级保护接口

- **目标与范围**：
  - API 升级/重启状态机与备份回滚；host 重连时 endpoint 刷新与协议协商；renderer 自动重连（事件/终端/聊天/Group）与 `/v1/meta` 能力降级；host 旧版本/旧 API 混合组合协议；为 W9 提供降级检查/阻断接口。
  - 不做：不实现 daemon/host handover（W3–W6）；不实现更新器 staging（W8）。
- **涉及模块/文件**：
  - 现有：`server/cmd/icode-api/main.go`（signal/shutdown）；`server/internal/api/{server.go,hostws.go,hosts.go,wsapi.go,store.go,httpapi.go,bot_dispatch_service.go,bot_group_service.go,bot_group_turns.go,bot_dispatch_store.go}`；`server/internal/host/{agent.go,events.go}`；`shared/client/events/host-events-controller.ts`；`shared/terminal/terminal-controller.ts`、`TerminalPane.tsx`；`desktop/renderer/src/{useRuntimeInfo.ts,use-updates.ts,use-wsl.ts,shell.d.ts}`、`desktop/preload.cjs`、`desktop/main.cjs`（endpoint 代理/`runtime:info`）、`desktop/renderer/src/group/use-group-events.ts`。
  - 新增：`server/internal/api/meta.go`、host protocol negotiation helper、UI cap-gating 状态/组件；endpoint 刷新事件。
- **关键接口/契约/状态机**：
  - API 升级：graceful shutdown → 备份 api.db → 新版本同端口/证书/DB 启动 → 失败恢复备份/重启旧版；host 重连 backoff；group `delivering→queued`、dispatch 恢复。
  - 混合协议：HostHello 区间/能力；API 支持窗口 `[current-2,current]`；`/v1/meta`；旧 host 缺能力 → `host_unsupported` + UI 降级提示；无交集 → `unsupported_version` 保留 host 会话；旧 API + 新 host 按 serverCapabilities 降级。
  - UI 重连：终端自动 ticket + attach（区分 disconnected vs ended）；事件 resync；chat history/streaming；Group events；endpoint 变化刷新/重载。
  - 降级保护接口：`runtime.downgrade-check/prepare`（实现由 W9 提供，W7 暴露 UI/manager 调用契约）。
- **依赖与顺序**：W1、W2、W6；先做 host hello/meta/API 编排与重连，再做 UI 自动重连，再做混合版本组合测试与降级保护对接。
- **DoD**：
  - API 升级/失败回滚测试通过；host 重连/协议区间/降级矩阵全部实现；终端自动重连、聊天/Group 恢复测试通过；旧 host/旧 API/旧 UI（新架构 N−1/N−2）行为符合矩阵；降级 guard 接口可供 W9 调用。
- **验证**：
  - Go 单测：`api` 协议协商/中断恢复/`/v1/meta`；`host` 重连 endpoint 刷新；`go test -race`。
  - 渲染层 `pnpm typecheck`、`pnpm test`、`pnpm test:e2e`（终端重连/能力降级 UI）。
  - 真实 Electron：`T-API-01..10`、`T-UI-01..08`、`T-RECON-01..05`、`T-MIX-01..09`。
- **风险/回滚**：
  - 风险：API 重启窗口内请求语义、host 重连风暴、UI/API 版本矩阵、终端重连重复 snapshot/输入 lease。
  - 回滚：API 备份恢复上一版；UI/API 支持 N−2 窗口；endpoint 持久端口；重连退避。
- **Spike**：无独立 spike（依赖 S1 协议与 W6 接管）。

### W8 更新 staging/校验/状态机、安全强制更新策略（不静默停会话）、更新失败回滚

- **目标与范围**：
  - Electron 更新检查/下载/stage/应用状态机；manifest 校验（sha/签名）；`runtime.apply` 编排（API/host/daemon/UI 顺序）；强制/安全更新受限模式与截止时间；显式 Stop & Quit/强制更新确认框（默认取消、影响列表）；更新失败回滚；更新状态持久化。
  - 不做：不实现首次迁移摘要/降级（W9）；不实现平台签名本身（W12/W13）。
- **涉及模块/文件**：
  - 现有：`desktop/main.cjs`（`setupUpdates` 1011-1129、`installUpdate` 990-996、`updateSnapshot`/IPC 1413-1433、E2E env 53-60）；`desktop/renderer/src/use-updates.ts`、`SettingsPage.tsx`、`desktop/preload.cjs`；`desktop/scripts/{package.cjs,lib/update-metadata.cjs}`；`tests/release/update-e2e-win.cjs`。
  - 新增：`server/internal/runtime/update.go`（plan/受限状态/确认状态机）、`desktop/renderer/src/UpdateBanner/Dialog`（影响列表/默认取消/提示）。
- **关键接口/契约/状态机**：
  - `runtime.stage/apply/status`；`updatePlan`；`state/update.json`：`{targetVersion, mandatory, deadline, restricted, blockNewSessions, blockNewTurns, acknowledged?}`；受限错误码 `update_required`（或既有错误码扩展）。
  - 强制策略（决定 D3）：到期前提示；到期受限（新会话/新 turn/prompt/queue/steer 拒绝；现有 turn/approval 继续）；停会话仅显式 Stop & Quit/强制确认（默认取消、精确影响）；不自动退出/停会话；无 UI 仍持久化。
  - 更新应用：Electron 退出（普通 Quit 语义）→ 安装器替换 app（runtimeRoot 不受影响）→ 新 Electron 连接 → manager 应用 API/host/daemon preferred；失败回滚上一组件/版本并告警。
- **依赖与顺序**：W2、W7；先做 stage/apply/失败回滚，再做强制受限状态与确认 UI，再接平台签名校验。
- **DoD**：
  - 更新检查/下载/stage/apply 全链路与失败回滚测试；受限状态持久化并实测不中断已运行 turn；确认框影响列表准确、默认取消、拒绝无副作用、确认后 requested 停止；无任何自动强停路径；更新状态 UI 清晰（标红/截止时间/原因）；E2E 环境变量兼容。
- **验证**：
  - Go 单测（update plan/state/受限 gate/错误码）；Electron 主进程测试/`node --check`；渲染层 Vitest/Playwright（受限 UI、确认框默认取消/影响列表）。
  - 真实更新 E2E：Windows NSIS、Linux/mac 模拟；`T-SECUPDATE-01..06`、`T-UI-08`、`T-LIFE-08`。
- **风险/回滚**：
  - 风险：到期受限影响正常用户/审批流程、后台无 UI 状态、强制策略误触发；更新中途失败导致版本不一致。
  - 回滚：组件级上一版本回滚；`state/update.json` 可被用户/管理员清除？不——到期策略持久化但不得自动停止；失败回滚保留原版本。
- **Spike**：S3（Windows 更新流程与打包校验）。

### W9 首次 v0.102.0 迁移与跨架构降级（首启摘要/连续性标记/pre-continuity 备份/`downgrade-prepare`）

- **目标与范围**：
  - 实现决定 D4/D5：首次迁移检测、pre-continuity 备份、发布说明模板、首启摘要结构化数据/UI/标记/幂等/失败重试；跨架构降级阻止、`downgrade-prepare` 备份/恢复契约、`downgrade.json`、绕过路径错误处理、再升级路径；降级 guard UI/CLI。
  - 不做：不实现 daemon/host handover；不实现更新器本身。
- **涉及模块/文件**：
  - 现有：`desktop/main.cjs`（启动/迁移/legacy `migrateLocalHost` 509-523、`runtime:info`）；`desktop/renderer/src/SettingsPage.tsx`、`use-updates.ts`、i18n catalog；`server/internal/hostdata/{store.go,schema.go}`；`server/cmd/icodelet/main.go`（migrate/storage-move）；`server/internal/runtime/*`（W2 新增）。
  - 新增：`server/internal/runtime/continuity.go`（检测/摘要/标记/备份）、`downgrade.go`（guard/prepare/manifest/restore）、`server/cmd/icode-runtime` 子命令；UI 首启摘要/降级窗口；i18n 条目；发布说明模板文件。
- **关键接口/契约/状态机**：
  - `continuity.json` schema（§DESIGN 5.11）；首启检测条件/幂等/失败重试；pre-continuity 备份路径/校验。
  - `runtime.downgrade-check` → `{allowed, reason, liveSessions[], requires:["stop-and-quit","downgrade-prepare"], minArchitectureVersion}`；`runtime.downgrade-prepare` 前置校验、pre-downgrade 备份、pre-continuity 恢复、`downgrade.json`、缺失备份拒绝。
  - 更新通道拦截低于 `architectureMinVersion` 的目标；直接旧 app 失败信息/文档。
  - 首启摘要 UI 字段/文案/按钮/中英文；`acknowledgedAt`。
- **依赖与顺序**：W2、W7、W8；先做迁移检测/备份/标记，再做摘要 UI/文案，再做降级 prepare/恢复与 guard。
- **DoD**：
  - 模拟 v0.102.0 profile 首启：正确检测、备份、迁移、写标记、展示一次摘要、重开/再升级不重复；无 live 会话时 total=0 处理；写入失败重试且同 migrationId 幂等。
  - 降级：有会话阻断；Stop & Quit 后未 prepare 旧 app 失败；prepare 后旧 app 正常启动、数据差异披露一致、备份/清单/权限正确；pre-continuity 缺失拒绝；直接影响干净。
- **验证**：
  - Go 单测（检测/标记/备份/恢复/manifest/幂等/校验）；Electron 主进程测试；渲染层 Vitest/Playwright（摘要文案/DOM/按钮/i18n、降级阻断/确认）。
  - 真实 Electron：`T-FIRST-01..05`、`T-DOWNGRADE-01..06`、`T-MIX-08`。
- **风险/回滚**：
  - 风险：首次检测误判（已有连续性标记的 profile）、备份空间/权限、摘要重复显示、降级后数据披露不清、旧 app 直接启动破坏新数据。
  - 回滚：pre-continuity 与 pre-downgrade 双备份；失败不迁移/不写标记；所有破坏动作先备份并校验。
- **Spike**：无独立 spike（依赖 W2/W8；需与 S6 备份校验共用实现）。

### W10 WSL 独立 guest host、稳定代理、隧道重连、guest runtime staging、guest daemon slots

- **目标与范围**：
  - 重构 WSL：guest host/daemon 脱离 `wsl.exe`/`wsl-bridge` 生命周期；guest 内按需 detached 启动（setsid/pidfile 或 guest systemd --user）；稳定 guest endpoint/TLS+secret；wsl-bridge 只做隧道与 staging、可重启/重连；`ServeListener` 循环 accept；API 端口变化稳定代理重定向；`host.json` 不再只读一次；guest runtime 版本槽与 guest host/daemon 升级（含 guest daemon slots）。
  - 不做：不改本地 host 核心（复用 W3/W4/W6）；不改 Windows 侧 manager 基础（W2）。
- **涉及模块/文件**：
  - 现有：`desktop/wsl-manager.cjs`（startBridge/exit/retry/dispose）；`server/internal/wslbridge/{bridge_windows.go,util.go,wslbridge.go,tunnel.go,list_windows.go}`；`server/cmd/icodelet/main.go`（`wsl-bridge`/`wsl-list`/`run --serve` 146-193）；`server/internal/host/agent.go`（`ServeListener` 299-350）；`desktop/main.cjs`（WSL manager 启动/退出）。
  - 新增：guest runtime provisioning/staging 模块（在 wslbridge 或 runtime）、guest host 启动脚本/服务单元、guest endpoint/TLS 生成、guest manager/daemon slots 启动逻辑（复用 W2/W3/W4 为 guest 编译的二进制）。
- **关键接口/契约/状态机**：
  - guest endpoint 文件 `{hostId, listenAddr, port, certPin, secretRef, version, pid/starttime}`；guest host listener TLS + 256-bit secret；wsl-bridge 使用 pin 证书校验。
  - 隧道状态机：连接 → API 断线关闭重试（不杀 guest）→ bridge 重启重新发现 guest endpoint → guest host 仍服务；API 端口变化 → guest 代理 target 更新/重写。
  - guest runtime 版本槽与 host handover/daemon slots（复用 W6 逻辑）；启动使用 `--at-login` 无关（guest 按需）。
- **依赖与顺序**：W2、W3、W4、W6；S4 先行。先做 guest detached host/listener/ServeListener 循环，再做结构代理/隧道重连，再做 guest staging/handover。
- **DoD**：
  - 杀/重启 wsl-bridge 或 API 时 guest 会话持续；guest host 监听仅 WSL 可达 + TLS/secret 认证；API 换端口后 guest Bot CLI/API 访问恢复；guest host/daemon 升级保持会话；旧架构 guest 首次迁移在停会话前显式确认（默认取消）并写摘要/标记；`host.json` 不需改写；WSL2 NAT/镜像模式均验证；无 LAN 暴露。
- **验证**：
  - Go 单测（tunnel/endpoint/TLS/secret/parse/agent ServeListener 循环）；WSL2 本地/CI 集成；真实 Electron + WSL：`T-WSL-01..07`、`T-PLAT-WSL-01..05`；`T-SEC-03` 网络边界。
- **风险/回滚**：
  - 风险：WSL 网络模式差异、guest 进程脱离 wsl.exe 的可靠性、guest systemd 可用性、路径/权限。
  - 回滚：保留旧 guest runtime previous 版本；bridge 失败重试不杀 guest；guest host 启动失败记录并回退 previous 版本。
- **Spike**：S4。

### W11 远程 host runtime 模式、管理员/CLI/API opt-in 升级、协议窗口降级

- **目标与范围**：
  - `icode-runtime` host 模式（无 Electron）：OS 服务/管理员 CLI 运行 manager + host + daemon slots；`stage/apply/status/handover` CLI；API `host.upgrade` 仅在管理员显式 `allowRemoteUpgrade=true` 时可用；远程 host 首次迁移需管理员显式确认（影响列表）；协议窗口外 host 会话继续、API 提示需升级。
  - 不做：不实现桌面按需启动/登录项；不实现 WSL。
- **涉及模块/文件**：
  - 现有：`server/cmd/icodelet/main.go`、`server/internal/host/{agent.go,identity.go,handlers.go}`、`server/internal/api/{server.go,httpapi.go,bot_dispatch_service.go,hostws.go,hosts.go}`、`server/internal/runtime/*`（W2）。
  - 新增：`icode-runtime` CLI 命令实现；远程 host 安装/服务模板（systemd/launchd/Windows 服务）；API `host.upgrade` 处理器与授权开关；远程首次迁移确认流程/日志。
- **依赖与顺序**：W2、W6；先实现 CLI 生命周期/服务脚本，再接 API opt-in 与协议窗口提示。
- **DoD**：
  - 管理员 stage/apply 远程 host：会话保持、版本上报、失败回滚；`allowRemoteUpgrade` 默认关闭，未开启时 API 不触发升级/停止；协议窗口外 API 保留 host 行并提示升级；首次迁移显式确认/公告记录完整。
- **验证**：Go 单测/集成（host 模式/CLI/授权）；容器/第二数据目录模拟：`T-REMOTE-01..05`、`T-MIX-02/03`、`T-FIRST` 远程变体；真实远程主机 smoke（可选 CI job）。
- **风险/回滚**：远程文件系统/权限/服务管理差异；管理员误操作；回滚 previous 版本 + backup 恢复（同 W6）。
- **Spike**：无独立（复用 S1/S6；若远程环境不可得需在真实 Linux VM 上做一次手工认证）。

### W12 Windows 平台：安装器/文件锁、独立 bridge 运行时、ConPTY Job、命名管道/DACL、可选登录任务、Authenticode

- **目标与范围**：
  - 保证 Windows 安装器更新不触碰运行中会话；bridge Node/SEA 运行时独立于 Electron/安装目录；ConPTY + bridge/harness 的 Job Object（KILL_ON_JOB_CLOSE、breakaway 与 manager 重启）；命名管道 DACL/token；默认无登录任务、设置开启才注册当前用户登录计划任务；Authenticode 签名与 staging 校验；安装/卸载清理。
  - 不做：不实现核心会话/协议（W2–W6）。
- **涉及模块/文件**：
  - 现有：`desktop/electron-builder.cjs`（nsis `oneClick:false`、`installer.nsh`、extraResources）、`desktop/scripts/package.cjs`（build bridge/runtime/WSL guest）、`desktop/main.cjs`（bridgeEnv 588-597、updates/stop）、`desktop/wsl-manager.cjs`；`server/internal/ptyx/{conpty_windows.go,process.go}`；`bridge/src/process/child.ts`；`server/internal/runtime/*`（W2）；`tests/release/update-e2e-win.cjs`。
  - 新增：Windows Job owner 模块（在 sessiond 进程层）；named pipe listener/client；Autostart 计划任务注册/删除；manifest 签名校验；CI 打包/签名脚本更新。
- **依赖与顺序**：W2、W3、W4；S2/S3 先行。先做独立 bridge 运行时与文件锁，再做 Job/管道，再做登录任务/签名/卸载。
- **DoD**：
  - 真实 NSIS 更新在有 live 终端/chat 时成功且会话 PID/心跳连续；runtime/bridge 不在安装目录且已签名；daemon 崩溃子进程无孤儿；命名管道仅当前用户 + token；默认无计划任务/启动项，开启设置后任务参数正确且 manager 重启不杀会话；安装/卸载无残留（除用户数据）。
- **验证**：
  - Windows Go 单测/集成（`go test ./...`、Job/ConPTY/pipe 测试）；`tests/release/update-e2e-win.cjs` 扩展；真实 Electron：`T-UI-01`、`T-HOST-01/02/06/07`、`T-DAEMON-01/06`、`T-AUTOSTART-01/03/07`、`T-SEC-02/05`；Authenticode/Defender/SmartScreen 检查记录。
- **风险/回滚**：
  - 风险：NSIS 静默参数/文件锁、Job 继承/breakaway、杀软误报、Node/SEA 体积签名、计划任务杀进程树。
  - 回滚：previous runtime 槽；安装器失败不破坏 runtime；任务可通过设置卸载；依赖 S3 选型。
- **Spike**：S2、S3。

### W13 macOS 平台：固定 Team ID/helper identifier、签名/公证、TCC 归属、可选 LaunchAgent

- **目标与范围**：
  - 落实决定 D1：冻结 Team ID + helper bundle identifier `dev.icode.runtime` + launchd label `dev.icode.runtime`；发布流水线 signing/notarization/entitlements；runtime helper 从 Application Support 版本槽运行且保持 TCC 身份；可选 LaunchAgent（仅设置开启）；复制/升级/卸载的签名与 quarantine 处理；CI 身份门禁。
  - 不做：不实现核心协议/会话（W2–W6）。
- **涉及模块/文件**：
  - 现有：`desktop/electron-builder.cjs`（mac binaries 104-107、hardenedRuntime/entitlements）、`desktop/scripts/package.cjs`、`resources/build/entitlements*.plist`、`server/internal/runtime/*`（W2）、`server/internal/localcert`（guest? 不适用）。
  - 新增：helper bundle 结构/Info.plist（固定 identifier）、entitlements、签名/公证脚本/CI 校验、LaunchAgent plist 模板（固定 label、`--at-login`）、TCC 验证指南/夹具、runtime 复制签名校验。
- **依赖与顺序**：W2、W3、W4；S5 先行（必须在正式实现前完成签名/TCC 验证与身份冻结）。
- **DoD**：
  - 发布流水线对身份不一致构建失败；v1→v2 版本槽路径变化后 TCC 授权保持（实测记录）；从 .app 复制到 Application Support 后签名有效、无 Gatekeeper 阻断；默认无 LaunchAgent，开启设置后 label/参数/重启策略正确且不杀子进程，关闭/Stop & Quit/登录行为符合设计；卸载清理。
- **验证**：
  - 真实 macOS（arm64/x64）构建/签名/公证验证（`codesign --verify --deep --strict`、`spctl -a`、`notarytool log`）；TCC 测试 `T-MAC-02`；LaunchAgent `T-MAC-03`、`T-AUTOSTART-04`；Electron 场景 `T-UI-01`、`T-HOST-01/02`、`T-DAEMON-01`；CI 负向用例 `T-MAC-01`。
- **风险/回滚**：
  - 风险：证书/公证流程、TCC 行为随 macOS 版本变化、LaunchAgent/进程组 kill、quarantine；Team ID/identifier 不可变。
  - 回滚：previous runtime 槽（同一签名身份）；LaunchAgent 通过设置/卸载移除；签名失败阻断发布前不替换用户 runtime。
- **Spike**：S5（必须先做）。

### W14 Linux 平台：AppImage/deb/rpm、按需 launcher、可选 systemd/XDG autostart、XDG socket/noexec

- **目标与范围**：
  - Linux 打包与更新（AppImage/deb/rpm）不触碰 runtimeRoot；默认按需启动；可选登录自启（systemd --user 或 XDG autostart）；XDG_RUNTIME_DIR socket/权限；noexec 检测与 `ICODE_RUNTIME_DIR`；卸载/清理。
  - 不做：不实现核心协议/会话（W2–W6）。
- **涉及模块/文件**：
  - 现有：`desktop/electron-builder.cjs`（linux target）、`desktop/scripts/package.cjs`、`desktop/main.cjs`/`wsl-manager.cjs`（启动接入）、`server/internal/runtime/*`（W2）、`server/internal/lockfile`。
  - 新增：systemd user unit 模板、XDG autostart 文件模板、systemd 检测与回退逻辑、打包后安装/卸载钩子、socket 路径选择逻辑（W2 共用）。
- **依赖与顺序**：W2、W3、W4；先做 runtime 目录/launcher/socket，再做可选 systemd/XDG 与包类型验证。
- **DoD**：
  - AppImage/deb/rpm 升级不影响运行中会话；默认无 unit/autostart；开启设置后正确安装/删除且 `KillMode=process` 不杀 detached 子进程；noexec 检测与覆盖提示；socket/token 权限正确；卸载清理。
- **验证**：
  - 真实 Linux（容器/VM/Xvfb）集成：`T-UI-01`、`T-API-01/06`、`T-HOST-01/02`、`T-DAEMON-01`、`T-AUTOSTART-01/05/07`、`T-MOVE-01`、`T-QUIT-01/03`、`T-SEC-02/03`；Go 单测 `/tmp`/XDG socket 路径与权限。
- **风险/回滚**：
  - 风险：容器/无 systemd 环境、noexec 数据目录、不同桌面环境 XDG；AppImage 路径变化；权限清理。
  - 回滚：previous 版本槽；登录项仅设置开启时存在且可直接删除；回退到按需 launcher。
- **Spike**：无独立（可在 W2 内用 Linux 容器验证）。

### W15 安全与可观测性加固：IPC 认证/权限、更新校验、spool 配额/权限、日志脱敏、审计、孤儿/端口检查

- **目标与范围**：
  - 横切安全控制：daemon/manager socket/pipe 认证（token、peer UID/DACL）、WSL TLS/secret、activity ingress 仅 loopback+token、更新 staging 签名/哈希/路径校验、pin/GC 越界保护、spool 配额/权限/脱敏、日志审计、孤儿进程清理与端口扫描检查、macOS 身份门禁执行（与 W13 协作）、降级/首次迁移审计。
  - 不做：不重复实现业务逻辑/各平台签名构建（W12–W14）。
- **涉及模块/文件**：
  - 现有：`server/internal/lockfile/*`、`server/internal/hostdata/store.go`（路径校验）、`server/internal/provider/*`（路径校验）、`server/internal/runtime/*`、`server/internal/sessiond/*`、`server/internal/activity/*`、`server/internal/api/{auth.go,crypto.go,localcert...}`、`desktop/main.cjs`、`desktop/renderer/src/SettingsPage.tsx`（审计/日志入口）。
  - 新增：审计事件格式/日志筛选、权限/端口/路径的公共校验工具、spool 配额管理器、更新 manifest 验签模块、测试用攻击夹具（非产品代码）。
- **依赖与顺序**：W1–W4、W8；贯穿集成验证。
- **DoD**：
  - 无未授权本地/网络端口；其他用户/无 token 无法连接任何控制面；spool/日志/备份权限与脱敏检查通过；更新篡改/穿越拒绝；GC 越界拒绝；孤儿进程在崩溃后被清理/记录；macOS identity 门禁在 CI 生效；所有安全项在 `TEST-MATRIX.md` §14/§18 有证据。
- **验证**：
  - Go 安全单测（权限/路径/socket/peer/token/manifest/spool 配额/日志）；脚本化网络扫描/权限检查；CI 负向测试；真实平台集成（T-SEC-01..07、T-MAC-01/04、T-WSL-07）。
- **风险/回滚**：
  - 风险：权限校验过严破坏合法流程（Windows DACL/Unix peer）、日志脱敏遗漏、spool 配额影响长任务、WSL 监听边界。
  - 回滚：所有校验提供明确错误码与可诊断日志；权限/配额阈值可配置但默认安全；不通过降低安全标准回滚。
- **Spike**：无独立（与 S2/S4/S5 的边界验证结合）。

### W16 测试与证据基础设施：真实 Electron 夹具、fake provider/harness、故障/崩溃注入、三平台/WSL/远程、证据包、CI

- **目标与范围**：
  - 搭建并自动化 `TEST-MATRIX.md` 全部场景所需的测试基础设施与 CI：真实 Electron + 隔离 profile/runtimeRoot + 临时 host.db；可配置 fake provider/harness（心跳、长 turn、permission/question、kill-detector、PID/starttime）；manager/host/daemon 控制与故障注入（启动失败、迁移失败、ack 前崩溃、spool 溢出、端口占用、更新强制状态）；三平台/WSL/远程模拟；证据采集/打包/保留；CI 分层与 label 触发；首次迁移/降级/签名/DACL/端口扫描用例。
  - 不做：不实现产品逻辑；不替代单元测试。
- **涉及目录/文件**：
  - 现有：`verification/chat-ui/{harness.mjs,fake-provider.mjs,fake-codex.mjs,record.mjs,...}`、`verification/bot-harness-switch/`、`tests/release/{update-e2e-win.cjs,selftest-update-metadata.cjs}`、`desktop/renderer/e2e/*`、`.github/workflows/ci.yml`（jobs 432-486、527-533、607-625、636-664、728-735）、`desktop/wsl-manager.test.cjs`、`desktop/clipboard-files.test.cjs`。
  - 新增：`verification/upgrade-continuity/`（夹具、fake provider/harness、运行器、证据打包、场景定义映射到 TEST-MATRIX ID）；CI 新增 jobs/labels；Windows/macOS/Linux/WSL/remote runner 配置；证据归档脚本。
- **依赖与顺序**：W1 起定义场景契约；夹具可在 W2 完成后逐步就绪；最终完成依赖 W1–W15 全部接口。
- **DoD**：
  - `TEST-MATRIX.md` 所有章节场景均有可运行实现或明确 CI job（含三平台/WSL/远程/首次/降级/强制更新/自启/签名/TCC/Job/DACL/端口扫描）；
  - 每个场景产出 §TEST-MATRIX 1.2 证据包（manifest、前后快照、心跳、DB 快照、日志审计、截图/录像、断言结果）；
  - 失败保留 profile/runtimeRoot/备份并归档；CI 分层稳定运行（Linux 全量核心、Windows 真实安装器/WSL、macOS 签名/TCC）；
  - 负向对照（Stop & Quit、storage-move、强制确认、daemon crash）纳入常规回归，证明连续性断言有效。
- **验证**：
  - 自测：故意注入杀死会话/重复事件/错误状态码，确认断言失败（防“假绿灯”）；证据包 schema 校验；场景 ID 覆盖率报告（TEST-MATRIX → 实际用例映射）；CI 耗时/稳定性；flake 重试策略与失败归档。
- **风险/回滚**：
  - 风险：真实 Electron/三平台资源成本高、WSL/macOS 环境依赖、视频/证据体积、时序 flake。
  - 回滚：用例分层与 label 触发；失败自动归档；保留核心断言集；测试基础设施不进入产品运行时。
- **Spike**：无独立（与 S1–S6 的验证产出合并）。

---

## 3. 关键路径、主要风险与未知项

### 3.1 关键路径
1. S1 → W1（冻结协议/契约）是所有后续的硬前提。
2. W3/W4（session owner 抽取）与 W2（版本槽/manager）并行；随后 W5（host.db 分区/备份/对账）与 S6，再 W6（handover/adopt/commit）。
3. W6 完成后，W7（API/UI/混合版本）→ W8（更新/强制策略）→ W9（首次迁移/降级）串行收口；W10（WSL）、W11（远程）与 W12–W14（平台）在契约冻结后并行。
4. W16 从 W1 起随包建设，最终用三平台/WSL/远程全套证据收口。

### 3.2 主要风险 / 未知项（需 spike 或早期验证解答）
1. **daemon core 协议冻结的可扩展性**（S1）：若最小核心仍不足以支撑未来能力且需破坏兼容，会影响 daemon 长期共存承诺；必须用真实 PTY/chat + 多 slot 演练。
2. **PTY/ConPTY/bridge/activity 所有权抽取**（S2）：`bridge/src/process/child.ts` 的 detached 进程组、Windows Job 继承/breakaway、macOS 无 cgroup 的 best-effort 清理是最大技术不确定性。
3. **Windows 文件锁与 bridge 运行时**（S3）：独立 Node vs SEA 选型、NSIS 静默更新、签名/杀软误报、runtime 体积。
4. **WSL 进程脱离 wsl.exe 与网络可达性**（S4）：WSL2 NAT/镜像模式、guest 内 systemd 可用性、guest listener 安全边界。
5. **macOS TCC/签名身份**（S5）：证书/公证依赖发布组织；TCC 在版本槽路径变化下是否严格保持；LaunchAgent 与 detached 子进程关系。
6. **两阶段回滚与 DB 迁移**（S6）：破坏性迁移失败恢复、spool 重放幂等、queue/turn dispatch 重放不重复。
7. **长时间 host 离线/spool 配额**：Bot 长会话在 host 长期不可用时的 spool 增长与显式失败策略；配额阈值需压测。
8. **多 slot 资源与旧版本长期驻留**：Bot home chat/Group seat 长期 pin 旧 slot，内存/进程数/磁盘增长；需要监控与用户可见的旧版本会话统计（UI/`runtime.status`）。
9. **API/UI 混合版本矩阵**：N−2 窗口组合测试量；`/v1/meta`、capability gating 遗漏可能导致旧 UI 调新接口。
10. **产品交互细节**：受限更新模式下“新 turn/新 prompt/queue/steer 拒绝”的 UI 文案、错误码与用户引导需与现有 UI 风格/i18n 对齐；强制确认框默认取消的交互需可用性验证。
11. **测试环境成本**：Windows 真实 NSIS、WSL、macOS 签名/TCC 的 CI 可用性/耗时；需用 label/分层与本地脚本保证可重复。
12. **首次迁移/降级数据披露与备份体积**：pre-continuity/pre-downgrade 备份保留策略、磁盘占用、用户理解。

### 3.3 依赖/协作前提
- Apple Team ID、Developer ID 证书/公证凭据与 CI 接入（D1）为 macOS 发布阻塞项。
- Windows 代码签名证书与 CI 签名/杀软验证环境；WSL2 测试环境；三平台打包机器。
- 产品/文案/i18n 对首启摘要、强制更新受限文案、降级确认/数据披露文案的确认（设计与默认已定，文案可在实现中按现有 i18n 流程落地）。

---

## 4. 最终完成定义（整体）

- `DESIGN.md` 中全部最终机制落地：session owner slots、冻结 core、host handover/adopt/commit、API/UI 重连、混合版本区间、WSL/远程机制、按需启动、更新/强制策略、首次迁移摘要、跨架构降级、macOS 固定身份与三平台打包。
- `TEST-MATRIX.md` 全部场景可运行并通过（含三平台/WSL/远程、首次迁移、降级、强制更新、自启、签名/TCC/Job/DACL/端口扫描），证据包完整且负向对照有效。
- `QUESTIONS.md` 的 5 项决定全部反映在代码/构建/发布流水线/UI 文案与 CI 门禁中；无未决设计问题。
- 发布流水线具备身份校验/签名/公证门禁；升级、回滚、降级、备份恢复与卸载路径均可重复验证。
