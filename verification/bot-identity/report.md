# Bot 身份系统（Direction A · Prompt Sprites）— 合并 master 后的验证报告

- Worktree：`feature/brand-language-design`
- 分支历史（本地，未 push）：`c9d055d`（checkpoint：Bot Identity + 证据）→ 合并 `origin/master` `64cbb27`（v0.103.0）得 `fb1bb49` → 再合并 `origin/master` `865d8ce`（v0.103.1）得**最终合并 commit**（含本报告与刷新证据；自引用 hash 见交付回复 / `git log -1`）。
- `origin/master`（`865d8ce`，v0.103.1）是 HEAD 的祖先；未合并到 master、未 push、未发布、未手动改版本号/CHANGELOG（v0.103.1 元数据来自合并的 master）。
- `prototypes/brand-exploration/` 原地保留，未跟踪、未修改。
- 独立评审：**未进行**（未伪造“评审通过”；材料留待后续独立评审，见 §11）。

---

## 1. 合并记录（Step 1 / Step 2）

### 1.1 保存与同步

1. `git fetch origin`；分支 `feature/brand-language-design`，HEAD `c9cec3d`；`origin/master` 当时为 `64cbb27`（v0.103.0：Bot Harness Switch + Group Chat 单一 Group = 单一 Chat）。当时 `git status --short` 包含全部 Bot Identity 实现、测试与 `verification/bot-identity/`；`prototypes/brand-exploration/` 未跟踪保留。
2. Checkpoint：`git add -A -- . ':(exclude)prototypes'` → **`c9d055d`** `feat(bot): add prompt sprite identity (checkpoint)`（143 文件）。
3. `git merge origin/master`（merge，非 rebase）合并 `64cbb27`：10 个冲突全部解决，保留 master 新架构并移植 Bot Identity → **`fb1bb49`** `merge: sync master (v0.103.0) and reconcile bot identity with group chat`。
4. 任务进行中 `origin/master` 又前进 6 个提交到 **`865d8ce`**（v0.103.1：`fix(chat): shorten transcript file paths` + 验证 + 发布提交）。再次 `git merge origin/master`：无冲突自动合并；重建 renderer dist / Go runtime 二进制，重跑全部验证并刷新本目录证据后，将该合并 commit amend 为**最终提交**（父提交 `fb1bb49` 与 `865d8ce`）。
5. 最终自检：`git merge-base --is-ancestor origin/master HEAD` 通过；工作树仅余未跟踪 `prototypes/brand-exploration/`。

原始记录：`raw/git-sync.txt`、`raw/git-merge.txt`、`raw/scope-audit.txt`。

### 1.2 冲突文件与关键解决方式

原则：**master v0.102.0/v0.103.0/v0.103.1 功能全部保留（Bot Harness Switch、Group Chat、文件路径显示），把 Bot Identity 移植进去**。

| 冲突文件 | 解决方式 |
| --- | --- |
| `desktop/renderer/src/BotSettingsPage.tsx` | 保留 master 的 `buildUpdateInput` / `submitSave`、Harness 切换确认弹窗、`ApiError` 处理、Provider/Model/Permission 字段、`BotHarnessMismatchNotice`、Start fresh / Lifecycle；接入 `BotAvatarPicker`、`resolveBotAvatar`、`legacyAvatarFor`；`buildUpdateInput` 内生成 legacy 镜像并随保存发送 `avatarSprite/avatarAccent` + `avatarShape/avatarColor`；删除旧 `BotAvatarEditor`。 |
| `desktop/renderer/src/DesktopWorkbench.tsx` | 采用 master `onUpdated(bot, session)` + `onChatsChanged={bots.setBotChats}`（Harness 切换新 Home Chat）；在 `onUpdated` 末尾加入 `bots.refreshSilent()`，身份保存或切换后立即刷新侧栏与群成员面。 |
| `desktop/renderer/src/group/BotGroupActivityPanel.tsx` | Worker 行采用 master 结构（master 已移除 worker 头像，不回退）；Needs-you 卡片保留 master v0.103 布局，头像改为新 `BotAvatar`（sprite/accent/name/role/seed、compact、无 `state`）。 |
| `desktop/renderer/src/group/BotGroupTranscript.tsx` | 删除 master 的 `turnAvatarState`（状态不再驱动头像）；保留 v0.103 的 seat/frozen 投影、`ChatFilePath` 行与 `BotGroupFaces large` 头部；回复头部 `BotAvatar` 使用 sprite/accent（18px compact）。 |
| `server/internal/api/bot_group_types.go` | `BotGroupMemberSnapshot` 合并 master 字段（`StoppedThroughSeq` 等）+ `AvatarSprite/AvatarAccent`；`BotGroupTurnSnapshot` 合并 master 新字段（`SessionID`、`OperationID`、`Outcome`、`DurationMs`、`Queue*`、`Paused`、`MemberRemoved`、`Frozen` 等）+ `AvatarSprite/AvatarAccent`。 |
| `server/internal/api/bot_group_store.go` | `BotGroupMember` 合并 master 字段 + `AvatarSprite/AvatarAccent`；成员列统一为 14 列（`... avatar_shape, avatar_color, avatar_sprite, avatar_accent, session_id, stopped_through_seq, joined_at, removed_at`），scan/insert 同步；保留 `updateBotGroupMemberProfile`（active 成员同步）。 |
| `server/internal/api/bot_group_service.go` | 摘要/快照成员同时写入 master 的 `StoppedThroughSeq` 与解析后的 sprite/accent；回合快照同时保留 master 的 `sessionID`/`paused` 与 `memberAvatarIdentity` 身份；保留 `syncBotProfile`（按主机/机器人更新 active 成员）。成员创建路径（建群/加人）按 master 新结构写入 identity。 |
| `server/internal/bot/service.go` | `Options` 同时保留 `AssignAvatar` 与 master `ProviderHarness`；`Update` 保留 master 的 harness switch / archive / createHomeChat / provider 校验 / `UpdateResult`，所有成功路径返回 `resolveBotAvatar(rec)`（harness switch 时身份同样生效/保留）；新增测试 `TestHarnessSwitchPreservesAndUpdatesAvatar`（切换携带身份修改与仅切换两种路径）。 |
| `server/internal/host/bot_handlers.go` | `botUpdateInput` 增加 `AvatarSprite/AvatarAccent`，`bot.update` 与 `bot.updateSwitch` 共用（切换时身份字段不丢）；保留 `handleBotUpdateSwitch` 与旧 `handleBotUpdate` 兼容。 |
| `server/internal/host/bot_handlers_test.go` | 保留 master 的 `TestBotHandlersUpdateKeepsFlatResultAndSwitchReturnsResult`、`TestBotHandlersSwitchRejectsStaleProviderBeforeChanging` 及全部现有测试，并保留 `TestBotHandlersPromptSpriteAvatar`。 |

**自动合并后的语义修正（非文本冲突）**
- `server/internal/api/store.go`：master v0.103.0 已占用 API `schemaVersion = 12`（Group Chat 契约）；Bot Identity 的迁移重编号为 **`schemaVersion = 13` / `schemaV13`**，接在 master v12 之后，迁移链 `v12 → v13` 连续；`store_migration_test.go` 守卫改为 13，测试改为从 v1..v12 升级（`TestSchemaV13AddsMemberAvatarIdentityWithoutRewritingRows`）。
- `server/internal/api/bot_api.go`：确认 harness switch（`MethodBotUpdateSwitch`）成功后同样调用 `s.groups.syncBotProfile(...)`，使“切换 Harness + 修改身份”也同步群成员面与历史回合。
- `desktop/renderer/src/group/GroupWorkerStrip.tsx`（master 新增）：旧 `BotAvatar shape/color/seed` 调用迁移为 sprite/accent/name/role/seed + compact。
- `shared/bot/group-status.ts` / `BotGroupFaces.tsx`：master 的旧 `memberAvatarState` 调用已被新的无状态 `BotGroupFaces` 取代；`memberAvatarState` 已删除且无残留调用。
- `desktop/renderer/e2e/fixture-server.mjs`：合并 master Group Chat 新 fixture 与 Harness Switch 逻辑；切换路径补齐 `avatarSprite/avatarAccent` 拷贝，并用共享 `syncBotIdentityToGroups` 在普通保存与确认切换两条路径同步群成员/回合身份；保留 `botHistories` 等 master 状态。
- `desktop/renderer/e2e/bot-harness.spec.ts`：master 的 `gotoWorkbench` 等待瞬态标签 “Nova, Idle”，而该用例 fixture 的 chat 为 `starting`（正确状态 Working），存在两阶段加载竞态；改为等待 `/^Nova,/` 行（仅测试稳定性修复，不改产品行为与断言意图）。
- `i18n/catalog.ts`：合并双方文案（Sprite/Accent/12 精灵名/Terracotta/Rosewood + Harness Switch + Group Chat + Chat file paths），共 **1818 键、0 重复**。

**保留的 master 功能确认**
- Bot Harness Switch（v0.102.0）：`bot.updateSwitch`、Settings 确认弹窗、Banner、mismatch 提示、provider 校验、Start fresh、`BotSettingsPage.test.tsx`、`BotWorkspace.test.tsx`、`bot-harness.spec.ts` 全部保留并通过；真实 Electron 场景 6 额外端到端验证“切换 Codex + 改精灵 → 确认弹窗 → 新 Home Chat + 身份/群成员面同步”。
- Group Chat（v0.103.0）：单一 Group = 单一 Chat、per-seat 唯一 session、frozen journal、队列/stop/resume/steer 端点、Items/Members/Files 面板；`group-chat-concepts.spec.ts`、`group.spec.ts`、Go API 测试全部保留通过；Electron 检查 Items/Members/Files 面板、Members 面板 24px 精灵、群组删除成员后的 Frozen snapshot / Member removed 显示。
- Chat 文件路径显示（v0.103.1）：`shared/chat/file-path.ts`、`ChatFilePath`、`chat-file-paths.spec.ts` 与 `verification/chat-file-paths/` 保留并通过。

---

## 2. 数据模型与迁移（最终版本）

**Schema 版本**
- Host DB（`host.db`）：**`schemaVersion = 16`**（master v15 → v16 增量新增 `bots.avatar_sprite`、`bots.avatar_accent`，`TEXT NOT NULL DEFAULT ''`）。迁移测试覆盖 v1..v15 → v16，旧行不重写。
- API DB（`api.db`）：**`schemaVersion = 13`**（master v12 Group Chat 契约保持不动；v13 增量新增 `bot_group_members.avatar_sprite`、`bot_group_members.avatar_accent`，默认 `''`）。`TestSchemaV13AddsMemberAvatarIdentityWithoutRewritingRows` 从 v1..v12 升级，旧成员行保持空列、读取时确定性解析；v13 之后新成员可写入 sprite/accent。
- Protocol JSON：`avatarSprite` / `avatarAccent`（`omitempty`）位于 Bot 快照、创建参数、更新参数（`*string` 区分未传）、群成员与群回合快照；JSON 宽松解码，旧 host 忽略未知字段；旧 client 仍发送 `avatarShape/avatarColor` 并保持兼容。

**解析规则（TS `shared/bot/identity.ts` ↔ Go `server/internal/botavatar`，由 `identity-vectors.json` 锁定）**
- FNV-1a 32-bit（basis `2166136261`，prime `16777619`）。
- `resolveBotAvatar`：合法已存 sprite → 已知成员（同名或角色关键词：Yancy/Scout/Nova/Forge/Verity）→ `SPRITE_IDS[fnv1a("sprite|shape|color|id") % 12]`；accent：合法已存 accent → 已存 sprite 的默认 accent → legacy 颜色映射（cobalt/teal/plum/slate 同名；clay/amber→terracotta；rose→rosewood；moss→teal）→ 已知成员 accent → `ACCENT_IDS[fnv1a("accent|shape|color|id") % 6]`。永不为空、不抛错。
- `defaultBotAvatar`（= Go `Default`）：已知成员优先；否则 `"sprite|new|base"`/`"accent|new|base"`（base = id，缺失时 `name|role`）；Go `Options.AssignAvatar` 可注入。
- `legacyAvatarFor`（= Go `LegacyFor`）：把新身份镜像为旧 shape/color 对。
- 写入：新字段校验非法值 400；旧客户端仅 shape/color 时服务端解析并镜像；`bot.updateSwitch` 携带身份字段，切换后保留/更新身份；群成员与历史回合在 Bot 更新（含确认切换）后由 `syncBotProfile` 同步；读取旧行不回写。

---

## 3. 精灵清单（12 个 id，未变）

| id | 字形 | 默认强调色 | full 形态 |
| --- | --- | --- | --- |
| `chevron` | `>` | cobalt | 旗手 chevron + 三角旗 |
| `plus` | `+` | cobalt | diff-add 十字 + 珐琅袖 |
| `query` | `?` | teal | 问号钩 + 航点圆点 |
| `at` | `@` | teal | 螺旋 + 内环 + 强调色尾 |
| `glob` | `*` | plum | 星号射线 + 轮毂 + 火花 |
| `tilde` | `~` | plum | 波浪冠 + 脸 |
| `hash` | `#` | terracotta | 井字块 + 手套 |
| `slash` | `/` | rosewood | 斜杠 + 光标块 |
| `cursor` | `▮` | rosewood | 光标块 + 刻度 + diff 卡 |
| `brace` | `{ }` | slate | 花括号框 + 光标脸 |
| `bang` | `!` | terracotta | 渐细竖杆 + 强调色点 |
| `percent` | `%` | slate | 脸球 + 强调色球 + 斜杠 |

强调色（哑光）：Cobalt `#3D63B8` · Teal `#1F7F77` · Plum `#7A4E93` · Terracotta `#B65A3C` · Rosewood `#A84A5E` · Slate `#4A5568`。
full：viewBox 128（完整身体 + 四肢/道具 + 双胶囊眼；PNG 512×512 透明）；compact：viewBox 64（18–28px 专用简化；PNG 128×128 透明）。无文字/logo/水印/Orca 素材。资产自检：`raw/sprites-check.txt`（12 ids、24 SVG、24 PNG、12+12 组件、0 problems、旧编辑器引用 0、旧状态耦合引用 0）。

---

## 4. 真实 Electron 验证（合并后最终代码树）

**方式**：真实 Electron（`desktop/node_modules/electron`，`ICODE_EMBEDDED=1`）启动真实 `desktop` 主进程 + 新构建的真实 `icode-api` / `icodelet` / `icode-bridge`；隔离 profile `/tmp/icode-electron-verify` 与临时 git 仓库 `/tmp/icode-verify-repo`。假 harness CLI（`tools/fake-harness/`：Pi RPC、Codex app-server、Antigravity ACP 握手、Claude 版本）仅用于确定性状态/harness 标记；真实 bridge adapter 协议被驱动。2560×1440 使用 Electron 全屏（本机 WSLg 对与屏幕同尺寸的窗口化 `setBounds` 会夹到 2559×1439）；1100×700 为应用最小窗口。

**三次启动**：① 旧客户端 payload 创建 8 个 legacy Bot + Launch Room → 退出；用 `node:sqlite` 清空 `bots`/`bot_group_members` 的 sprite/accent 列（模拟升级后旧行）→ ② 录屏主场景 → ③ 重启稳定性、窄窗口与对比图。

**结果**：**60/60 checks passed，EXIT=0**（`raw/electron/results.json`、`run-console.txt`、`script.txt`）。新增/更新的合并相关检查：
- `group-chat-ui-tabs`：Group workspace 保留 v0.103 Items / Members / Files 面板。
- `group-members-panel-24`：Members 面板 24px compact 成员精灵，Nova 更新为 at/rosewood。
- `settings-harness-fields`：Bot Settings 同时保留 Harness / Permission / Provider / Model / Coordinator approvals 字段与 Sprite Picker。
- `switch-room-before` / `harness-switch-dialog` / `harness-switch-identity`：Beacon 从 Pi 切到 Codex 并改精灵 Slash/Slate → 出现 v0.102.0 确认弹窗（“Switch agent to Codex?”、“stops and archives the current chat”、“Switch and start new chat”）→ 确认后新建 Codex Home Chat，API/DB 存储 codex + slash/slate，侧栏 28px、设置头 44px、Switch Room 群成员面（17px）全部同步。
- 其余 54 项原有检查全部保留并通过（迁移、picker、同步、群组 0/1/2/3/5+、状态、眨眼/减少动态、harness 标记、重启稳定、读取不回写、窄侧栏）。

**录屏**：`recording/bot-identity-electron.webm`（VP9 1280×720，10 fps，00:01:10.5，742,257 bytes；字幕 DOM 叠加烧录；无音轨）。`recording/captions.md`：

| 时间 | 场景 | 内容 / 关键结论 |
| --- | --- | --- |
| 00:00 | 场景 1 | 升级迁移：8 个旧 Bot 直接呈现新精灵（Yancy→chevron、Scout→query、Nova→glob、Forge→hash、Verity→cursor、Kestrel→brace、Cinder→percent、Patch→plus） |
| 00:04 | 场景 2 | 合并后 Settings 保留 Harness/Permission/Provider 字段；单一平面 Picker（112px 预览、12 精灵、6 强调色、方向键），At sign + Rosewood |
| 00:08 | 场景 2 · 保存 | 保存后侧栏 28px、群组行 17px 面、群组头部 22px、回复头 18px 全部更新；Members 面板 24px 同步 |
| 00:12 | 场景 3 | New Bot：自动建议默认精灵 → 覆盖 Percent/Slate → 创建后侧栏 28px |
| 00:16 | 场景 3b | v0.103 单一 Group=Chat：New group、Manage members 3→4(+1)→5(+2)→1→3、0/1/5 成员房间；群组括号/头部同步 |
| 00:30 | 场景 4 | 状态 Working / Needs you / Idle / Stopped；Stopped 100% 不透明；眨眼 + Reduce motion |
| 00:42 | 场景 5 | Claude / Codex / Antigravity 24px harness 标记与 Bot 28px 精灵同屏；Dark / Light；Dark Picker |
| 01:04 | 场景 6 | Harness Switch（v0.102.0）+ Group Chat 合并：切换 Codex + Slash/Slate → 确认弹窗 → 新 Home Chat，身份写入与群成员面同步 |

**截图（`screenshots/`，19 张 = 18×2560×1440 + 1×1100×700）**
`01-migration-bots-light`、`02-picker-light`、`03-saved-sync-group-light`、`03b-group-members-light`（Members 面板 24px）、`04-new-bot-picker-light`、`05-group-plus2-light`、`06-group-one-light`、`07-group-states-light`、`08-statuses-light`、`09-needs-you-light`、`10-harness-light`、`11-harness-dark`、`12-picker-dark`、`13-restart-stable-light`、`14-narrow-1100`（1100×700，6 个群组行 + Items 面板 + frozen snapshot）、`15-harness-switch-dialog-light`、`16-harness-switch-synced-light`、`harness-comparison-light`、`harness-comparison-dark`（由 10/11 真实截图裁切放大）。

**工具更新**：`tools/electron-verify.mjs` 新增上述 Group Chat UI / Harness Switch 检查与场景 6、`03b`/`15`/`16` 截图、`db-after` 校验 Beacon codex+slash/slate、窄窗口滚动到最后一个群组行；`tools/check-sprites.mjs` 增加旧编辑器/旧状态耦合引用审计（0 残留）。

---

## 5. 命令与最终结果（全部在合并后的最终代码树重跑）

| 命令 | 结果 | 原始日志 |
| --- | --- | --- |
| `cd server && go test -count=1 ./...` | **exit=0，33 个包 ok** | `raw/go-test.txt` |
| `cd desktop/renderer && npx tsc --noEmit` | **exit=0** | `raw/tsc.txt` |
| `cd mobile && npx tsc --noEmit` | **exit=0** | `raw/mobile-tsc.txt` |
| `cd desktop/renderer && npx vitest run` | **Test Files 203 passed，Tests 1259 passed**，exit=0 | `raw/vitest.txt` |
| `node scripts/check-ui-boundaries.mjs` | **UI boundaries OK**，exit=0 | `raw/ui-boundaries.txt` |
| `cd desktop/renderer && npx playwright test --reporter=list,json` | **116 passed（116 expected / 0 unexpected / 0 flaky）**，172.2s，exit=0 | `raw/playwright/results.json`、`list.txt`、`stderr.txt`、`exit.txt` |
| `node verification/bot-identity/tools/electron-verify.mjs` | **60/60 checks passed，EXIT=0** | `raw/electron/results.json`、`run-console.txt`、`script.txt` |
| `node verification/bot-identity/tools/check-sprites.mjs` | 12 sprites / 24 SVG / 24 PNG / 0 problems / 0 old editor refs / 0 state refs | `raw/sprites-check.json`、`.log`、`raw/usage-audit.txt` |

Playwright 116 条覆盖 master 全量（含 `bot-harness.spec.ts`、`group-chat-concepts.spec.ts`、`group.spec.ts`、`chat-file-paths.spec.ts` 等）与 Bot Identity 2 条新增用例；Go/Vitest 含全部 Bot Identity 单测（`botavatar`、`bot/avatar`、hostdata v16、host handlers、api v13、group identity/sync、identity parity、BotAvatar/Picker/GroupFaces）。

---

## 6. 自检（Step 4）

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 分支 `feature/brand-language-design` | **PASS** | 当前分支 |
| 工作树干净（仅未跟踪 `prototypes/brand-exploration/`） | **PASS**（提交后仅余 `?? prototypes/`） | `raw/scope-audit.txt` |
| `origin/master` 是 HEAD 祖先 | **PASS**（`865d8ce` v0.103.1；`git merge-base --is-ancestor` 通过） | `raw/git-sync.txt` |
| Bot Harness Switch 保留 | **PASS**（master 测试 + Electron 场景 6） | `bot-harness.spec.ts`、`settings-harness-fields`、`harness-switch-*` |
| Group Chat 新架构保留 | **PASS**（master Group Chat 测试 + Electron Items/Members/Files、frozen、无旧模型回退） | `group-chat-concepts.spec.ts`、`group-chat-ui-tabs`、`14-narrow-1100.png` |
| Bot Identity 保留 | **PASS**（60/60 Electron + 单测 + e2e） | §4、§5 |
| API `schemaVersion = 13`、hostdata `16`、迁移测试通过 | **PASS** | `server/internal/api/store.go`、`hostdata/schema.go`、`TestSchemaV13...`、`TestMigrateV16...` |
| 所有命令真实结果已记录 | **PASS** | §5 `raw/*` |
| 无 push / 无合入 master / 无发布 / 无手动改版本号/CHANGELOG | **PASS**（仅本地分支提交；0.103.1 元数据来自合并的 origin/master） | `raw/scope-audit.txt` |
| `prototypes/brand-exploration/` 保留 | **PASS**（未跟踪、未改动） | `git status` |
| 不伪造独立评审 | **PASS（未评审）** | §11 |

---

## 7. 已知缺口与剩余风险

1. **独立评审未进行**：视觉“Bot 更安静”、合并取舍与测试充分性留待独立 reviewer；本报告不替代评审。
2. **无 mp4**：环境无系统 ffmpeg；Playwright ffmpeg 仅支持 VP9/WebM 且无 drawtext/overlay。已提供烧录字幕的 WebM（00:01:10.5）+ `captions.md`；如需 mp4 需带 h264/mp4 的 ffmpeg。
3. **Electron 使用假 harness CLI**：驱动真实 bridge adapter 协议与真实 host/API/DB，但未连接真实模型 Provider；Antigravity 仅验证 ACP 握手与 24px 标记显示，未跑其回合。`verification/chat-file-paths`/`group-chat` 等 master 自带的真实记录未在本机重跑（保留 master 证据）。
4. **master 在任务期间连续前进两次**（`64cbb27` → `865d8ce`）：已合并到 `865d8ce`；若 master 再次前进需重新同步并重跑验证。
5. **`bot-harness.spec.ts` 测试竞态修复**：master 的 `gotoWorkbench` 等待瞬态 “Nova, Idle”（fixture chat 为 starting，正确状态是 Working），会偶发失败；已改为等待 `/^Nova,/` 行。仅测试修改，未改产品行为。
6. **API 层 `bot.updateSwitch` 的群 identity 同步**由 Electron 场景 6（真实 API/host/DB：Beacon 切 Codex + 改 Slash/Slate → Switch Room 面更新）与 service/host 单测共同验证；未单独新增 Go API 级 switch 同步测试（reviewer 可要求补充）。
7. **0 成员群组**：真实 API 允许空房间并已在 Electron 展示；New group 对话框沿用既有“≥2 成员”约束。
8. **New Group 与 Picker**：New Group / Manage members 复用 `BotAvatar` compact 与 `BotGroupFaces`（群组图标由成员派生）；没有群组级 12 色 Sprite Picker。
9. **2560×1440 下 UI 为固定像素**：侧栏较小，已提供 4–6× 放大对比图；未改全局缩放/字体/token。
10. **旧 shape/color 兼容类型保留**（9 处兼容引用：legacy types、identity 镜像、group 类型）；产品源码无旧编辑器/旧状态耦合引用。
11. **平台**：Electron 验证在 WSLg Linux + Electron 45.8.1 完成；Windows/macOS 未跑。

---

## 8. 证据路径（`verification/bot-identity/`）

- `report.md`（本文件）、`coverage.json`（需求 → 检查/测试/截图/录屏时间点）
- `recording/bot-identity-electron.webm` + `recording/captions.md`
- `screenshots/`（19 张：18×2560×1440 + 14-narrow-1100 1100×700；含 `03b`、`15`、`16`、`harness-comparison-*`）
- `raw/`：`go-test.txt`、`tsc.txt`、`mobile-tsc.txt`、`vitest.txt`、`ui-boundaries.txt`、`playwright/{results.json,list.txt,stderr.txt,exit.txt}`、`git-sync.txt`、`git-merge.txt`、`scope-audit.txt`、`sprites-check.{json,log}`、`usage-audit.txt`、`electron/{results.json,script.txt,run-console.txt,main-launch1/2/3.log,seed-legacy.json,legacy-cleared-db.json,after-db.json,restart-db.json,restart-check.json,narrow-check.json,captions.json,crops.json,final-identities.json,video-encode.txt,ffmpeg.txt}`
- 复现工具：`tools/electron-verify.mjs`、`tools/check-sprites.mjs`、`tools/fake-harness/`
- master 证据（未改动）：`verification/bot-harness-switch/`、`verification/group-chat/`、`verification/chat-file-paths/`

## 9. 复现

```sh
# 构建产物（gitignored）
cd server && go build -o ../desktop/runtime/bin/icode-api ./cmd/icode-api && go build -o ../desktop/runtime/bin/icodelet ./cmd/icodelet
cd desktop/renderer && node node_modules/vite/bin/vite.js build
# 验证
cd server && go test -count=1 ./...
cd desktop/renderer && npx tsc --noEmit && npx vitest run && npx playwright test
cd mobile && npx tsc --noEmit
node scripts/check-ui-boundaries.mjs
node verification/bot-identity/tools/check-sprites.mjs
PATH="$HOME/.nvm/versions/node/v24.15.0/bin:$PATH" node verification/bot-identity/tools/electron-verify.mjs
```

独立评审状态：**not_performed**（未评审、未声称通过）。
