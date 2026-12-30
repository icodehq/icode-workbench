# 决策记录（5 项已拍板；无未决不可逆问题）

- 状态：产品负责人已对上一轮列出的 5 项不可逆问题作出决定；本文改为**决策记录**，不再向用户重新提问。
- 所有决定已写入 `DESIGN.md`、`TEST-MATRIX.md` 与 `IMPLEMENTATION.md`；三者以本文为准保持一致。
- **未决问题：无。** 设计层面不再有需要用户拍板的不可逆点。发布组织仍需在发布前提供 macOS 签名/公证所需凭据（见文末“发布前置”），这是资源/流水线前置而非设计决策。

---

## D1. macOS 签名 / 公证 / TCC 身份（已决定）

- **决定**：接受并采用**稳定的 Team ID + 固定的 helper bundle identifier**；这是发布阻塞项，禁止每次构建更换身份。
  - 主 app 保持 `dev.icode.app`；
  - runtime helper/守护固定 identifier **`dev.icode.runtime`**；
  - launchd label 固定 **`dev.icode.runtime`**；
  - 所有 runtime 可执行文件（`icode-runtime`、`icode-runtime-launcher`、`icode-api`、`icodelet`、`icode-sessiond`、独立 Node、helper bundle）使用同一 Team ID 签名并公证。
- **影响/约束**：
  - 发布流水线必须校验 identity/entitlements/签名/公证；任何不一致构建直接失败，不得发布（§9.2、§10-9）。
  - TCC 授权按 helper 的 code requirement（identifier + Team ID）识别；版本槽路径变化（`versions/<v>` → `versions/<v+1>`）不得改变身份，已授权目录（Desktop/Documents/Downloads/Full Disk Access）在升级后继续生效、不重复弹窗。
  - 从 `.app` 复制到 `~/Library/Application Support/iCode/runtime` 时保留签名与 quarantine 状态，不剥离签名；staging 校验 `codesign --verify --deep --strict`、`spctl` 与 notarization ticket。
  - LaunchAgent 仅在用户开启“登录后启动 runtime”时安装，使用固定 label（决定 D2）。
  - 未来若更换 Team ID / identifier，视为破坏性变更并触发 TCC 重新授权；不在正常升级路径内。
- **验证**：`TEST-MATRIX.md` 的 `T-MAC-01..04`、`T-AUTOSTART-04`；`IMPLEMENTATION.md` 的 S5、W13。
- **发布前置（非设计问题）**：发布组织在首次发布前提供 Apple Team ID、Developer ID 证书/私钥、App Store Connect/notary 凭据并接入 CI；缺失则阻断 macOS 发布，不改变架构。

---

## D2. per-user 登录自启（已决定）

- **决定**：桌面端**默认按需启动**，不默认安装/启用任何 per-user 登录自启服务。
  - runtime/daemon 在需要时由 Electron 启动、CLI 显式启动或测试/工具调用启动；普通 Quit 后只要仍有 live 会话，detached manager/runtime 继续运行；无 live 会话且无 UI 时 manager 可在空闲超时后退出，下次按需重新拉起。
  - 用户可在 Settings 中显式开启“登录后启动 runtime”：开启时安装并启用 per-user 登录项；关闭时删除登录项但不打断当前运行的会话。
  - 登录项形态（仅开启时）：macOS `~/Library/LaunchAgents/dev.icode.runtime.plist`（label 固定）；Linux `~/.config/systemd/user/dev.icode.runtime.service`（不可用时 `~/.config/autostart/dev.icode.runtime.desktop`）；Windows 当前用户登录计划任务（无管理员权限）。登录项以 `--at-login` 运行稳定 launcher/manager，仅在非零退出时重启（`KeepAlive SuccessfulExit=false` / `Restart=on-failure` / 计划任务不自动重试），且不得连带杀死 detached 子进程。
  - manager 崩溃恢复：开启登录自启时由登录项/系统拉起；未开启时由打开的 Electron 看门狗或下次显式启动拉起；期间子进程继续存活、会话不丢。
  - Stop & Quit 写 `state/desired.json={stopped:true}` 并以 0 退出；登录项/服务不会立即拉起；下次显式启动或下次登录（若开启自启，`--at-login`）清除标记并启动。
- **影响**：
  - 默认安装不留下 LaunchAgent/systemd/计划任务/XDG autostart 文件；卸载/关闭设置清理登录项。
  - “普通 Quit 后会话继续”不依赖登录自启服务存在：manager/daemon 以 detached 进程保留直至空闲/Stop & Quit。
  - 远程 host 是服务器场景，仍由管理员配置 OS 服务/CLI；不受桌面“默认不登录自启”影响（§9.5）。
- **验证**：`TEST-MATRIX.md` 的 `T-AUTOSTART-01..07`、`T-MGR-02/03/05`、`T-LIFE-03/04`；`IMPLEMENTATION.md` 的 W2、W12/W13/W14。

---

## D3. 安全强制更新策略（已决定）

- **决定**：**不做静默强停会话**。
  - 到期前：清晰提示/截止时间/原因（持久横幅/对话框）。
  - 到期：可以阻止新会话、限制新 turn（拒绝新的 prompt/queue/steer 并返回稳定错误码如 `update_required`）、更新状态标红、限制未升级组件的新功能；**已经在运行的会话与进行中 turn 继续运行**（进行中的 pending approval/question 仍可回答以完成 turn）。
  - 停掉进行中的会话**必须**由用户通过明确的 Stop & Quit 或“强制更新确认框”操作；确认框列出精确影响范围（会话数/类型/进行中 turn/pending/队列），默认按钮为取消/暂不，并明确写出不会自动停止；用户确认后才按 requested 语义停止并更新。
  - 核心协议断裂（极罕见）与首次迁移遵守同一规则：任何会中断进行中会话的动作都必须显式确认并列出影响，默认不确认；不自动退出 Electron、不自动停会话。
  - 首次从 v0.102.0 桌面升级的特殊边界：旧 app 的 `before-quit` 在新代码运行前停止旧 runtime，新架构无法插入确认框；按决定 D4 由发布说明 + 首启摘要告知（唯一一次性例外）。任何由新架构控制的中断迁移（WSL guest、远程 host、未来核心断裂）必须在停会话前展示确认框。
- **影响**：
  - 受限状态持久化（`state/update.json`），manager 重启/无 UI/重新登录后仍生效，不因重启解除。
  - 安全团队不能通过更新通道静默杀会话；如需要极端的“强制停止”，必须走同一确认框（默认取消）或 Stop & Quit，并记录审计。
  - 正常强制更新只影响 UI 重启/安装（会话继续）；只有显式停止确认才触发 `cancelled`/`exit_requested`。
- **验证**：`TEST-MATRIX.md` 的 `T-SECUPDATE-01..06`、`T-DAEMON-08`、`T-FIRST-01`；`IMPLEMENTATION.md` 的 W8、W9。

---

## D4. 首次从 v0.102.0 升级的告知（已决定）

- **决定**：采用**发布说明 + 首次启动摘要 + 写入连续性标记**；**不额外发布“过渡版本”**。
  - 明确承认：从 v0.102.0 首次切到新架构时的一次性中断不可避免（旧 Electron 的 `before-quit` 先停止旧 runtime，旧进程无交接能力，新代码尚未运行）。
  - 解释原因与后续保证：旧版本的会话进程由旧进程直接持有；新架构之后通过 session owner slots + 版本槽 + 协议冻结核心，使 UI/API/host/daemon 升级不再中断会话。
- **首启摘要信息结构**（写入/显示于 `continuity.json`，扁平无嵌套弹窗）：
  - `schema: 1`、`architecture: "continuity-v1"`、`firstBootAt`、`fromVersion`、`toVersion`、`migrationId`；
  - `preContinuityBackup` 路径；
  - `impacted: {total, terminals, chats, botChats, groupSeats, resumableChats, sessions:[{id,title,kind,state}]}`；
  - `summaryShownAt`、`acknowledgedAt`。
  - 文案要点：“iCode 已完成一次性升级”；本次升级重启了本地运行时，N 个会话已结束（终端/聊天/Bot/Group 分类与标题）；M 个聊天可从历史 Resume，终端需重新启动；以后 UI/API/主机/会话服务升级都不会再中断运行中的会话；主按钮“知道了”（写 `acknowledgedAt`），次按钮“查看受影响会话”；不出现“自动恢复旧会话”等误导文案；中英文一致。
  - 触发与幂等：无 `continuity.json` 且检测到旧 profile 数据时显示并原子写入；已存在标记则永不重复显示；写入失败可重试但同一 `migrationId` 只完成一次。
- **发布说明**：包含“一次性迁移、原因、后续保证、影响与 Resume 说明”；更新 feed/release notes 与 UI 更新说明一致。
- **影响**：同时自动创建 `<profile>/backups/pre-continuity-<ts>/`（旧格式 `host.db`/`api.db`/元数据），作为 D5 降级恢复来源；不安装登录自启项（D2）。
- **验证**：`TEST-MATRIX.md` 的 `T-FIRST-01..05`；`IMPLEMENTATION.md` 的 W9、W16。

---

## D5. 跨架构降级到 ≤ v0.102.0（已决定）

- **决定**：明确接受旧版本不支持保留会话；**不允许静默降级**。
  - 有活跃会话时默认阻止降级并说明原因（列出 live 会话；不自动停止）。
  - 降级必须显式 **Stop & Quit** + 运行 `downgrade-prepare` 走备份/恢复流程后才能安装/启动旧版 app。
- **备份/恢复契约**：
  1. 前置：Stop & Quit 完成，无 host/daemon/API 进程与锁；manager 校验。
  2. 备份当前新架构状态：`<profile>/backups/pre-downgrade-<ts>/`（`host.db`、`api.db`、`host.json`、`admin.token`、`tls/` 元数据、`runtime-endpoint.json`、`continuity.json`、`runtime/state/` 关键状态、`downgrade-manifest.json` 含版本/schema/sha256/时间/原因；worktree 目录不复制，仅记录路径/状态摘要）；0700/0600。
  3. 恢复 v0.102.0 兼容状态：从 `backups/pre-continuity-<ts>/` 恢复旧格式文件到 active profile；pre-continuity 备份缺失/损坏则拒绝自动降级。明确告知：升级后新增数据不进入旧版本，但保留在 pre-downgrade 备份中。
  4. 写 `<profile>/downgrade.json`（`preparedAt/from/to/backupDir/restoredFrom/manifestSha256`）；之后才允许安装/启动旧版 app。
  5. 再升级回新架构走首次迁移（仍一次性中断），默认不自动合并 pre-downgrade 备份。
- **绕过路径**：新架构更新通道拒绝低于架构最低版本的目标；直接运行旧安装包/旧 app 时，新 runtime 仍运行会因 `api.lock`/`host.lock` 冲突失败、未准备时旧 app 打开新 schema 会 `ErrSchemaNewer` 失败；两者都非静默成功，新 runtime/会话不被破坏。
- **验证**：`TEST-MATRIX.md` 的 `T-DOWNGRADE-01..06`、`T-MIX-08`；`IMPLEMENTATION.md` 的 W9、W16。

---

## 决定对设计的关键影响汇总

| 决定 | 主要修改位置 | 关键影响 |
| --- | --- | --- |
| D1 macOS 身份 | DESIGN §9.2/§10-9；TEST T-MAC-01..04；IMPLEMENTATION W13/S5 | 固定 Team ID + `dev.icode.runtime` helper id/label；发布流水线阻断；TCC 升级保持；LaunchAgent 可选 |
| D2 默认按需启动 | DESIGN §1/§3.1/§3.4/§5.6/§5.10/§8/§9/§10-8/§12；TEST T-AUTOSTART-01..07、T-MGR；IMPLEMENTATION W2/W12-14 | 移除“默认安装登录服务”；新增按需启动、空闲退出、watchdog/下次启动恢复、可选设置登录项、`--at-login`、`desired.stopped` 语义 |
| D3 强制更新 | DESIGN §5.3/§5.5/§8/§12；TEST T-SECUPDATE-01..06、T-DAEMON-08；IMPLEMENTATION W8 | 不再自动退出或停会话；到期只限制新会话/新 turn/标红；停会话必须显式确认（默认取消）；受限状态持久化 |
| D4 首次升级 | DESIGN §5.11/§8/§12；TEST T-FIRST-01..05；IMPLEMENTATION W9 | 新增发布说明要求、结构化首启摘要、`continuity.json` 字段、幂等/验收、pre-continuity 备份；不发布过渡版本 |
| D5 跨架构降级 | DESIGN §7.3/§8/§12；TEST T-DOWNGRADE-01..06、T-MIX-08；IMPLEMENTATION W9 | 新增降级阻止、Stop & Quit + `downgrade-prepare` 备份/恢复契约、`downgrade.json`、绕过路径处理与再升级边界 |

---

## 发布前置（不是未决设计问题）

- Apple Team ID、Developer ID 证书/私钥、公证（notarytool）凭据必须由发布组织提供并接入发布流水线（决定 D1）。若不能提供，macOS 构建无法签名/公证，按发布阻塞处理；设计仍保持不变。
- 其余事项（Team 命名、CI runner、发布节奏、门禁阈值等）可由工程/发布团队按现有流程决定，不需要产品另拍板。


---

## v0.105.0 release-prep 说明（2026-12-30）

- 产品范围与 5 项决定不变；以下是发布前收口的版本/地板澄清，按本说明执行：
- 发布版本统一为 **`0.105.0`**（`package.json`/`desktop/package.json`/`mobile/app.json`，CHANGELOG `## [0.105.0] - 2026-12-30`）；不改写 v0.104.0 历史，不移动 tag。
- 连续性架构下限 `ArchitectureMinVersion = "0.105.0"`：官方 v0.104.0 不带 continuity 架构（hostdata v16 / API v13），因此官方 v0.104.0 与更早的 ≤ v0.102.0 都属于 D5 所述跨架构降级；必须 Stop & Quit + `downgrade-prepare`，不允许静默降级。`downgrade-prepare` 按 pre-continuity 备份恢复：官方 v0.104.0 profile 恢复 host v16/API v13，v0.102 profile 恢复 host v15/API v11。
- 默认首次升级来源 `FromVersion = "0.104.0"`（`desktop/README.md` 同步），目标为当前版本 0.105.0；打包 Electron 正常启动不依赖 `ICODE_FROM_VERSION`（该变量仅用于测试模拟更早来源，如 v0.102 脚本）。
- D4 的首次升级摘要/标记/pre-continuity 备份行为同样适用于官方 v0.104.0 profile：合成 v0.104 profile 升级到 0.105 时默认 `fromVersion=0.104.0`、`toVersion=0.105.0`，保留 Bot Identity 值并生成 pre-v17 迁移备份。
- 未推送、未合并 master、未打 tag、未发布；真实 Windows/macOS/WSL2、签名/公证/TCC、真实自动更新 feed 仍按环境阻塞处理。
