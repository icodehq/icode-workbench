# Bot Harness 切换与旧聊天归档：实现与验证报告

- 生成时间：2026-12-30（合并 origin/master 后最终刷新）
- 分支：`feature/bot-harness-switch`
- 实现基线：来自 `9d2012c`（`docs: refresh contributor image cache`）；checkpoint `ff3db46`；已合并 `origin/master` `c9cec3d`（`chore(release): v0.101.0`，含 `20f5546 feat(workbench): add Antigravity harness mark`）
- 工作区：最终代码树包含合并结果与刷新后的验证证据（未 push、未合并到 master、未发布）
- 范围：Bot 设置切换 Harness/Agent 的原子切换、回滚、校验；旧不一致数据的明确提示与自助修复；Group seat 不误伤；host/API 协议向后兼容
- 独立审查：见 `verification/bot-harness-switch/review.md`（结论 **PASS WITH NITS**；首轮 finding 1 已修复并复核，剩余为非阻塞 nits）。该审查对应 Bot Harness 实现 diff；合并 origin/master 仅为依赖同步与 `harness-avatar.tsx` 自动合并，无 Bot Harness 行为 delta；合并后 nit 核对见“合并与 review nit 处理”一节

> 说明：所有测试结果与截图来自真实命令输出，原始日志在 `raw/`。没有使用前端注入假状态；真实 Electron 验证的 Antigravity 使用了仓库既有 ACP fixture 作为 `agy` 可执行文件（本机真实 `agy` 未登录，`agy models` 返回 “Please sign in”），见第 5 节。

## 1. 实现摘要

### 后端
- **保留 `bot.update` 返回扁平 `BotSnapshot`**（兼容旧 API / 旧 host 握手，`protocol.Version` 不变）。
- **新增 host 内部方法 `bot.updateSwitch`**（`protocol.BotUpdateResult{bot, session?}`）：
  - API 仅在“已确认 Harness 切换”时调用它；普通保存（包括未变 Harness、无聊天切换 Harness）仍调用扁平 `bot.update`。
  - 旧 host 不支持该方法时返回 `-32601`，API 映射为清晰的 `host_unsupported`（503，`update this host to switch a bot's agent while keeping its chats`），在修改任何数据前失败。
  - 未确认的 Harness 切换在 API 侧先调用 `bot.chatList` 预检：有活跃聊天直接 409 `bot_harness_switch_required`，旧 host 也不会被静默改坏；新 host 的 `bot.update` 同样在 service 层拒绝。
- **原子切换（`bot.Service.Update`）**：
  - 无活跃非 Group 聊天：只保存 Bot 配置，`session` 为空，之后 `EnsureHomeChat` 用新 Harness 创建。
  - 有活跃聊天且未确认：`ErrHarnessSwitchConfirmation` → 409 `bot_harness_switch_required`，零修改。
  - 有活跃聊天且确认：预检 `starting` chat（否则 `ErrChatStarting` → `session_starting`，零修改）→ 归档旧活跃聊天（停止 live、保留 transcript）→ 保存新 Bot 配置 → 用新 Harness/provider/model/permission/instructions 创建新 Home Chat；任一步失败回滚旧 Bot 记录、Unarchive 并 Resume 原 active 聊天、移除失败的替代 Session。
  - 旧 Session 的 `harness` 字段永不修改；只新建 Session。
- **复用 StartFresh 回滚语义**：抽出 `archiveChatsLocked` / `restoreChatsLocked` / `createHomeChatLocked`，`StartFresh` 与 Harness 切换共用；`StartFresh` 与 `EnsureHomeChat` 创建前也校验 provider，旧不一致 Bot（`harness=antigravity` 但 provider 仍是 Claude）修复时返回清晰 `provider_invalid` 并引导到 Bot settings。
- **Provider 校验在 API + host/service 双层**：
  - API `handleBotUpdate` 校验 effective provider 与 effective harness 匹配（显式传入或保留旧 provider 两种）；保留且匹配的 provider 也会 `conn.Grant`（修复首轮审查 finding 1）。
  - Host `handleBotUpdate` / `updateSwitch` 合并并校验 harness chat 能力、permission mode、instructions；host service 通过 `ProviderHarness`（由 `remoteResolver` 解析）在 Harness/provider 变化及创建新 Home Chat 前再次校验 provider，拒绝 stale provider 且零半改。
  - `handleBotChatFresh` 在 API 层预检 stale provider，返回 400 `provider_invalid` 和指向 Bot settings 的提示。
- **Group seat**：只处理 `ListByBot`（`group_id=''` 且未归档）的聊天；切换不归档/不修改任何 Group seat；新/重建 seat 仍由 `EnsureGroupSeatSession` 使用当前 Bot 新 Harness 创建（未做 Group seat 迁移/轮换）。
- **错误映射**：新增 `bot_harness_switch_required`（409）；`session_starting`（409，清晰启动中提示）；`provider_invalid`（400）；`unsupported_permission_mode` / `invalid_request`（400）；host provider 错误去除 `bot: provider is invalid:` 前缀。

### 前端
- 新 `shared/bot/bot-harness.ts` 比较 Bot 保存的 Harness 与活跃 Home Chat 实际 Harness；`HarnessAvatar` 导出 `harnessLabel`。
- `BotSettingsPage.tsx`：
  - 新增 **Provider** 字段（`Machine default` 或匹配当前 Harness 的 provider；不匹配时显示警告、列为不可用并禁用保存）；
  - Lifecycle 卡片显示 **当前聊天实际 Agent**（来自活跃 Home Chat 的 `session.harness`）；
  - 选择新 Harness 时显示归档/不继承上下文/群聊席位提示，并重置不兼容的 permissionMode / model / provider；
  - 有活跃聊天且 Harness 变更时，保存前弹出确认框（取消不请求、不丢表单；确认发送 `confirmHarnessSwitch: true`；失败在弹窗内展示错误并保持表单；成功更新 Bot 与目录 chats）；无活跃聊天直接保存；
  - 文案明确：Permission mode 立即应用到活跃聊天，provider/model/instructions 变更应用到新聊天；
  - 旧不一致 Banner + 修复弹窗（Start fresh 路径）。
- 新 `bot/BotHarnessMismatchNotice.tsx`：Banner 文案 `This chat is still using {chatAgent}, but the Bot agent is set to {botAgent}.` + `Start a new chat with {botAgent}`；点击后确认弹窗，确认调用 `startFreshBotChat`（归档旧聊天+用当前 Bot Harness 新建+失败回滚），取消无操作；`provider_invalid` 失败时显示错误并提供 `Open Bot settings`（Bot Workspace）。
- `BotWorkspace.tsx`：header 增加当前聊天实际 Agent 徽标（`HarnessAvatar` + `harnessLabel(session.harness)`）；显示同一不一致 Banner；Start fresh 失败若为 `provider_invalid` 也提供 `Open Bot settings`；保留原 Start fresh 确认弹窗文案与 Stop/Resume 行为。
- `DesktopWorkbench.tsx`：Settings 保存后同步更新 Bot 与新 Home Chat 的 chats；Bot Workspace 支持跳转 Settings。
- 新增中文翻译条目至 `desktop/renderer/src/i18n/catalog.ts`。

## 2. 改动文件

后端：
- `server/internal/bot/service.go`、`server/internal/bot/service_test.go`
- `server/internal/api/bot_api.go`、`server/internal/api/httpapi.go`、`server/internal/api/bot_api_test.go`
- `server/internal/host/agent.go`、`server/internal/host/bot_handlers.go`、`server/internal/host/handlers.go`、`server/internal/host/bot_handlers_test.go`
- `server/internal/protocol/bots.go`、`errors.go`、`methods.go`

共享/前端：
- `shared/client/types/bot.ts`、`shared/client/api/bots.ts`、`shared/client/api/bots.test.ts`
- `shared/workbench/harness-avatar.tsx`
- `shared/bot/bot-harness.ts`、`shared/bot/bot-harness.test.ts`
- `desktop/renderer/src/BotSettingsPage.tsx`、`BotSettingsPage.test.tsx`
- `desktop/renderer/src/BotWorkspace.tsx`、`BotWorkspace.test.tsx`
- `desktop/renderer/src/bot/BotHarnessMismatchNotice.tsx`
- `desktop/renderer/src/bot/form.ts`、`form.test.ts`
- `desktop/renderer/src/DesktopWorkbench.tsx`
- `desktop/renderer/src/i18n/catalog.ts`

E2E / 验证：
- `desktop/renderer/e2e/fixture-server.mjs`（Antigravity harness、确认切换/starting/provider 校验/群聊席位过滤语义、histories 状态）
- `desktop/renderer/e2e/bot-harness.spec.ts`（新增 5 条）
- `desktop/renderer/e2e/bot.spec.ts`（fixture 新增 Antigravity 后更新 Harness 选项断言）
- `desktop/renderer/playwright.config.ts`（包含 `bot-harness.spec.ts`）
- `verification/bot-harness-switch/`（`harness.mjs`、`run.mjs`、`raw/`、`screenshots/`、`bot-harness-switch.webm`、`review.md`、本报告）

## 3. 测试清单与结果

### 3.1 自动化命令（合并 origin/master 后最终工作树重跑，原始日志见 `raw/`）

| 命令 | 结果 | 日志 |
|---|---|---|
| `cd server && go test -count=1 ./...` | `GO_EXIT=0`（全部包通过） | `raw/test-go.txt` |
| `cd desktop/renderer && npx tsc --noEmit` | `TSC_EXIT=0` | `raw/test-tsc.txt` |
| `cd desktop/renderer && npx vitest run` | `Test Files 194 passed (194)` / `Tests 1114 passed (1114)` / `VITEST_EXIT=0` | `raw/test-unit.txt` |
| `node scripts/check-ui-boundaries.mjs` | `UI boundaries OK` / `BOUNDARIES_EXIT=0` | `raw/test-boundaries.txt` |
| `cd desktop/renderer && PLAYWRIGHT_JSON_OUTPUT_NAME=... npx playwright test --reporter=list,json` | **104 passed (3.3m)** / `E2E_EXIT=0`；JSON stats `expected=104, unexpected=0, flaky=0, skipped=0` | `raw/e2e.txt`、`raw/e2e-results.json` |
| `node verification/bot-harness-switch/run.mjs`（真实 Electron，合并后重建 runtime/renderer） | 3 个场景全部通过，`electron-summary.json` `ok=true`，`ELECTRON_EXIT=0` | `raw/electron.txt`、`raw/electron-summary.json` |

> 合并后重建了 `desktop/runtime/bin/{icode-api,icodelet,icodectl,icode-bridge.mjs}` 与 `desktop/renderer/dist/`，因此真实 Electron 截图/录屏来自最终合并代码树。

### 3.2 需求测试覆盖

| 需求 | 测试/证据 |
|---|---|
| 1. 新建 Bot 选 Antigravity → Home Chat harness=antigravity | `TestEnsureHomeChatUsesNewHarness`（`server/internal/bot/service_test.go`）；真实 Electron 场景 A 切换为 Antigravity 后新 Chat live |
| 2. 无聊天切换 Harness → 只更新 Bot | `TestUpdateHarnessWithoutChatsOnlyUpdatesBot`；`BotSettingsPage.test.tsx` “saves a harness switch directly when the bot has no chats”；API compat 空聊天旧 host 切换 |
| 3. 有活跃聊天无确认 → 拒绝且数据不变 | `TestUpdateHarnessWithActiveChatRequiresConfirmation`；`TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult`；`TestBotUpdateCompatibilityWithOldHost`（旧 host 预检拒绝）；e2e/Electron 取消路径 |
| 4. 有活跃聊天确认 → 旧 chat archived/exited、新 chat 新 Harness、旧 transcript 保留、旧 session harness 未改 | `TestUpdateHarnessConfirmedReplacesHomeChat`；e2e `confirms a harness switch...`；真实 Electron 场景 A（old archived/exited harness=claude turns=1；new antigravity live；`botHistories` 保留；旧历史 API 仍可读） |
| 5. 新 Harness 创建/启动失败 → 旧 Bot 配置恢复、旧 chat 恢复 live | `TestUpdateHarnessRollbackOnCreateFailure`、`TestUpdateHarnessRollbackRemovesFailedReplacement`、`TestUpdateHarnessArchiveFailureKeepsEverything`、`TestUpdateHarnessPartialArchiveFailureRestoresEarlierChats`；组件测试失败保持弹窗；e2e starting 错误零修改 |
| 6. `starting` 状态清晰错误 | `TestUpdateHarnessBlockedWhenChatStarting`；e2e `reports a starting chat clearly and keeps the bot unchanged`；`describeBotError` 映射 `session_starting` |
| 7. Group seat 不被归档/修改；重建使用新 Harness | `TestUpdateHarnessLeavesGroupSeatsUntouched`、`TestRebuiltGroupSeatUsesNewHarnessAfterSwitch`；e2e `does not archive or modify group seat sessions when switching harness` |
| 8. provider/model/permission/instructions 校验与重置 | `TestValidateBotHarness`；`TestBotHandlersSwitchRejectsStaleProviderBeforeChanging`；`TestUpdateHarnessValidatesProviderBeforeChanging`（含 stale provider 修复失败与修复后成功）；`TestBotUpdateConfirmedSwitchNewHostAndProviderValidation`；`TestBotUpdateHarnessSwitchGrantsRetainedMatchingProvider`；`TestUpdateHarnessRejectsInvalidFieldsWithoutChanges`；e2e/Electron 场景 C；`form.test.ts` + `BotSettingsPage.test.tsx` 重置规则 |
| Host 协议兼容 | `TestBotUpdateCompatibilityWithOldHost`（新 API/旧 host 普通保存成功；未确认有聊天拒绝；确认切换 `host_unsupported` 且无 `bot.update` 调用；空聊天旧 host 切换成功）；`TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult`（新 host `bot.update` 仍返回扁平 `BotSnapshot`；`bot.updateSwitch` 返回 `BotUpdateResult`）；`TestOldAPIDecodesNewHostFlatUpdateResult` |
| 旧不一致数据提示 + 修复；显示实际 Agent | `bot-harness.test.ts`；`BotSettingsPage.test.tsx`、`BotWorkspace.test.tsx` 不一致 Banner/修复/当前 Agent/失败指引；e2e `repairs a legacy harness mismatch from Bot chat and from settings`；真实 Electron 场景 B（截图 06/07） |
| 非 Harness 变更文案 | `BotSettingsPage.tsx`：Permission mode “Changes apply immediately to the active chat.”；Provider/Model/Instructions “Changes apply to new chats.”；真实 Electron 截图 10 |
| 现有功能不回归 | 全量 Playwright **104 passed**（含 `bot.spec.ts`、`chat.spec.ts`、`chat-ui-concepts.spec.ts`、`group.spec.ts`、`wide.spec.ts`、`visual.spec.ts`、`a11y.spec.ts`、`mobile.spec.ts` 等）；全量 Vitest 1114 passed |

### 3.3 新增/更新测试文件
- Go：`server/internal/bot/service_test.go`（+10 个场景）、`server/internal/host/bot_handlers_test.go`、`server/internal/api/bot_api_test.go`
- Vitest：`desktop/renderer/src/BotSettingsPage.test.tsx`（8 tests）、`desktop/renderer/src/BotWorkspace.test.tsx`（3 tests）、`shared/bot/bot-harness.test.ts`、`shared/client/api/bots.test.ts`、`desktop/renderer/src/bot/form.test.ts`
- Playwright：`desktop/renderer/e2e/bot-harness.spec.ts`（5 tests）+ fixture 扩展

## 4. 真实 Electron 验证

- 脚本：`verification/bot-harness-switch/harness.mjs`、`run.mjs`
- 运行方式：真实 Electron 45.8.1（`desktop/main.cjs`）+ 隔离 profile + 内嵌真实 Go `icode-api`/`icodelet` + 构建后的真实 `icode-bridge.mjs` + 真实 `host.db`；每次操作经真实 UI（Playwright Electron 真实鼠标/键盘）与真实 HTTP API/Session store。
- 日志与摘要：`raw/electron.txt`、`raw/electron-summary.json`（`ok: true`）
- 截图（全部 1440×1000 PNG，位于 `screenshots/`）：
  - `01-bot-chat-claude.png`：切换前 Bot Chat（实际 Agent 徽标 `Claude Code`，旧回答可见）
  - `02-settings-harness-selected.png`：Settings 选择 Antigravity（当前聊天 Agent + 归档/不继承/群聊席位提示）
  - `03-settings-confirm-dialog.png`：Settings 确认弹窗（“Switch agent to Antigravity?”）
  - `04-settings-after-switch.png`：确认切换后的 Settings（新 Chat 已启动，当前聊天 Agent Antigravity）
  - `05-bot-chat-antigravity.png`：切换到 Antigravity 后的新 Bot Chat（真实 bridge/Antigravity adapter 经 ACP fixture 产生 `OK` 回复；旧回答已不在新聊天）
  - `06-mismatch-before.png`：旧不一致 Bot（bot.harness=antigravity，活跃 Chat=claude）的 Banner 与实际 Agent 徽标 Claude Code
  - `07-mismatch-repaired.png`：修复后的新 Antigravity Chat 空对话
  - `08-stale-provider-error.png`：stale provider 修复失败错误 + `Open Bot settings` 链接
  - `09-stale-provider-settings.png`：Settings 中 Provider 警告（当前 provider 不匹配 Antigravity，Save 被阻止）
  - `10-stale-provider-repaired.png`：改 provider 为 Machine default 并修复后的 Settings（当前聊天 Agent Antigravity）
- 录屏：`verification/bot-harness-switch/bot-harness-switch.webm`（场景 A，Playwright Electron 实时录制，约 1.8 MB）
- 场景结果（来自 `raw/electron-summary.json`）：
  - **场景 A（Settings 切换）**：真实 Claude Chat（真实 Claude CLI + 确定性 fake API provider）产生 1 个 turn；Settings 选择 Antigravity → 确认弹窗 → 取消后 Bot 仍为 claude、旧 Chat 仍 live；确认后旧 Session `archived=true, state=exited, harness=claude`，旧历史仍可读（turns=1），新 Session `harness=antigravity, state=live`，新 Chat 经真实 bridge/Antigravity adapter 发送 Prompt 并收到 `OK`（turns=1）。
  - **场景 B（旧不一致数据）**：关闭应用后对真实 `host.db` 执行 `UPDATE bots SET harness='antigravity', provider_id=NULL`（模拟旧数据），重启后 UI 显示 Banner 与实际 Agent Claude Code；取消不归档；确认修复后旧 Chat 归档（`state=unavailable` 是 host 重启恢复终态）、`harness` 仍为 claude，旧历史保留，新 Chat `harness=antigravity, state=live`。
  - **场景 C（stale provider）**：真实 `host.db` 仅改 `bots.harness='antigravity'`，保留 Claude `provider_id`；修复弹窗显示 `provider "..." does not match agent "antigravity"; choose a matching provider in Bot settings` 与 `Open Bot settings`，旧 Chat 未归档且状态不变；打开 Settings 后 Provider 警告且 Save 禁用，改为 Machine default 保存后再次修复成功（旧 Chat 归档、新 Antigravity Chat live）。
- **Harness 说明**：本机真实 `claude` 可用，真实 `agy` 已安装但未登录（`agy models` 返回 “Please sign in”），因此 Antigravity 使用仓库既有 `bridge/test/fixtures/antigravity-acp-child.mjs` 作为 `agy` 可执行文件经真实 `icode-bridge` Antigravity adapter 启动；未直接使用真实云端 Antigravity。所有 Session 创建/归档/历史查询均通过真实 host/API/Session store 与真实 `host.db`，没有前端注入假状态。
- **独立 Reviewer**：`verification/bot-harness-switch/review.md` 结论 **PASS WITH NITS**；首轮审计出的 retained-provider 缺少 `conn.Grant` 已修复并添加测试，独立 reviewer 复核后更新了 addendum 与最终结论；剩余 nit（provider ID 显示、fixture 细节顺序、partial archive/重建 group seat 测试已补、ChatHome old-host 预检有意不做）均不阻塞。

## 5. 合并 origin/master 与 review nit 处理

- **合并方式**：`git merge origin/master`（非 rebase），merge commit `64b7ec5`；无冲突文件，无冲突标记残留，`git diff --check` 干净。
- **自动合并的敏感文件**：`shared/workbench/harness-avatar.tsx` 同时保留 master 的 `AntigravityMark` 与 `harness-avatar.test.ts`，以及本分支的 `export function harnessLabel` / Bot harness 使用；`NOTICE`、`CHANGELOG.md`、`package.json` / `desktop/package.json` 的 `0.101.0` 版本号均来自 origin/master 且未被修改。
- **review nit「providers 加载前选择 Harness 的瞬间重置竞态」**：核对后判定 UI 路径不可达，保留为 follow-up，不做行为修改。理由：`BotSettingsPage` 在同一 `Promise.all([listHarnesses, listProviders])` 回调中批量 `setHarnesses` / `setProviders` / `setProvidersLoaded`；Harness `<select>` 在 `selectableHarnesses.length === 0` 时 `disabled`，因此用户能在界面选择 Harness 之前 providers 已加载完成。即便未来其他入口提前触发 `chooseHarness`，该函数只重置 provider/model，不会覆盖用户选中的 Harness 状态。
- **其他 nits**：provider ID 展示文案、fixture 校验顺序细节、staged 切换时 permission hint 文案等均为非阻塞 follow-up，本次不扩大范围。
- **post-review delta**：合并后未对 Bot Harness 行为代码做超出 reviewer 复核范围的修改；本次重跑验证仅覆盖合并后的最终树（master 同步 + 自动合并 + 既有已复核实现）。

## 6. 剩余风险与缺口

1. **跨表回滚尽力而为**：Bot 表与 Session 表没有跨表事务；切换靠进程内互斥与内存 undo（与既有 `StartFresh` 相同）。预检 `starting` 与归档后恢复覆盖常见失败；若回滚时 `Store.Bots().Update` 或 `Resume` 自身失败只能尽力而为。
2. **`starting` 阶段归档竞态**：预检与归档之间若聊天进入 starting，`archiveChatsLocked` 会转为 `ErrChatStarting` 并恢复已归档项；不会半改 Bot。
3. **Group seat 不迁移**：已有 Group seat 保持原 Agent；新加入/重建 seat 才使用新 Harness（按设计）。确认文案已提示。
4. **旧 host 的未确认切换预检存在极短 TOCTOU**：API 在调用旧 host `bot.update` 前查 `bot.chatList`；若期间新建聊天，旧 host 可能只改 Bot。新 host 在 service 层原子拒绝，因此只影响旧版本 host + 并发创建聊天的边缘场景。
5. **`bot.chatHome` 旧 host + 无活跃聊天 + stale provider**：新 host 会在 `EnsureHomeChat` 创建前校验 provider；旧 host 无此校验时可能以通用 `provider_resolve` 失败。已有活跃聊天时仍会打开并显示不一致 Banner（有意不加校验，以免阻断查看旧聊天与修复入口）。
6. **provider/model/instructions 不改已存在 Session**：按设计已有 Session 绑定自身模型/上下文；仅 permissionMode 继续即时同步，新聊天/Start fresh 使用新配置；Settings 文案已说明。
7. **Antigravity 真实云端未验证**：本机 `agy` 未登录，使用 ACP fixture 走真实 bridge adapter；未做真实 Antigravity 账号登录下的端到端验证。
8. **失败注入未在真实 Electron 中制造引擎启动失败**：创建/启动失败回滚由 Go 单测（`createErr`、`failLaunch`、`LaunchError` 清理、partial archive）与组件测试覆盖；真实 Electron 覆盖了成功切换、旧不一致修复与 stale provider 失败。
9. **UI toast / 权限模式 hint 小问题**：独立 reviewer 提到 staged 切换时 permission hint 仍写“立即应用到活跃聊天”的细微语义、providers 加载前瞬间选择 Harness 的默认 provider/model 重置竞态，均不影响主流程。
10. **未提交**：按要求未合并/发布，所有改动保留在当前 worktree 工作区；等待 review。
