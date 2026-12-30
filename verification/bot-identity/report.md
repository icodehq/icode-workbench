# Bot 身份系统（Direction A · Prompt Sprites）验证报告

- Worktree：`feature/brand-language-design`，基准提交 `c9cec3d`（任务开始时的 `origin/master`，v0.101.0）。
- 范围：只做 Direction A（Prompt Sprites）；未 commit / push / merge master / release；工作区有 `prototypes/brand-exploration/`（探索产物，未改动）与本次改动。
- 独立评审：**未进行**（未伪造“评审通过”；材料全部留待后续独立评审，见 §11）。

---

## 1. 第一步：origin/master 同步结果（含需要决策的新冲突）

| 时间点 | 操作 | 结果 |
| --- | --- | --- |
| 任务开始（未改任何产品代码前） | `git fetch origin` → `git rev-parse --short HEAD` / `origin/master` → `git merge --ff-only origin/master` | 分支 `feature/brand-language-design`；HEAD = origin/master = `c9cec3d`（0 ahead / 0 behind）；输出 `Already up to date.`；`prototypes/brand-exploration/` 完整（REPORT.md、index.html、shots.html、assets/、screenshots/、src/、tools/、raw/） |
| 任务结束前复查 | `git fetch origin` | `origin/master` 前进到 `484aa55`（4 个提交，0 ahead / 4 behind）：`484aa55 chore(release): v0.102.0`、`c6aacd3`、`64b7ec5`、`ff3db46 feat(bot): add harness switch flow` |
| 任务结束前复查 | `git merge --ff-only origin/master` | **Aborting**：本地未提交修改会被覆盖：`bot.spec.ts`、`fixture-server.mjs`、`BotSettingsPage.tsx`、`BotWorkspace.tsx`、`DesktopWorkbench.tsx`、`i18n/catalog.ts`、`api/bot_api.go`、`bot/service.go`、`host/bot_handlers.go`、`host/bot_handlers_test.go`、`protocol/bots.go`、`client/types/bot.ts` |

**处理**：按任务指示“如果出现需要做决定的冲突，停下来并汇报”，未强制合并、未 stash、未 commit（commit 被任务禁止）。当前构建、测试、Electron 验证与录屏全部基于 `c9cec3d` + Direction A 工作区改动。`origin/master` 新增的 `feat(bot): add harness switch flow` 与本次修改文件大面积重叠，整合需要解决冲突并重跑全部验证，需用户决策（见 §10）。

原始记录：`raw/git-sync.log`、`raw/git-merge.log`。

---

## 2. 改动摘要

共 **44 个 tracked 文件修改（+1259 / −494）** + 新文件；**无依赖清单/lockfile 变更**（`package.json`、`pnpm-lock`、`go.mod`、`go.sum` 等 0 变更，见 `raw/scope-audit.log`）。

**共享层（`shared/`）**
- 新增 `shared/bot/sprites/`：12 个精灵 × full/compact 原创 SVG（`svg/`）、512×512 full + 128×128 compact 透明 PNG（`png/`）、生成组件 `generated.tsx`、`README.md`、生成工具 `tools/generate.mjs` / `preview.mjs`。
- 新增 `shared/bot/identity.ts`：精灵/强调色目录、hex 值、label、FNV-1a 32-bit、`resolveBotAvatar` / `defaultBotAvatar` / `legacyAvatarFor` / `knownCrewIdentity`；`shared/bot/identity-vectors.json` 作为 TS ↔ Go 跨语言一致性 fixture。
- 重写 `shared/bot/BotAvatar.tsx`：`BotAvatar`（full/compact，`data-sprite`/`data-accent`/`data-variant`，`--sprite-accent`、`--sprite-blink-delay`，不接受状态 prop/class）、`BotAvatarPicker`（单一平面 112px 预览 + 12 精灵 radio + 6 强调色 radio，roving tabIndex + 方向键/Home/End）。
- 重写 `shared/bot/BotGroupFaces.tsx`：`{ }` brace SVG + 最多 3 个 compact 成员精灵 + 等宽 `+N`，`is-empty`、`group-faces-lg`。
- `shared/bot/bot.css`：删除旧状态样式与 `.is-stopped` 透明度；胶囊眼 `bot-sprite-blink`（5.8s）并在 `html[data-motion='reduced']` 下关闭；picker/预览样式。`shared/bot/group.css`：群组标识与 17/22px 规格。
- 状态解耦：`shared/bot/bot-status.ts`、`shared/bot/group-status.ts` 移除 `BotAvatarState`/`avatarState`/`memberAvatarState`。
- 类型：`shared/client/types/bot.ts`（保留 legacy `BotAvatarShape`/`BotAvatarColor` 类型用于兼容，新增 `avatarSprite`/`avatarAccent`；删除旧 shape/color 选项常量）、`group.ts`、`shared/session/chat/composer/room.ts`、`ComposerPicker.tsx`。
- 测试：`shared/bot/identity.test.ts`（12 用例）、`shared/bot/BotAvatar.test.tsx`（15 用例）、更新 `bot-status.test.ts`。

**服务端（Go）**
- 新增 `server/internal/botavatar/`（`botavatar.go` + `botavatar_test.go`）：与 TS 完全镜像的 id/accent/FNV-1a/Resolve/Default/LegacyFor；读取 `shared/bot/identity-vectors.json` 做跨语言 parity。
- Host DB：`schema.go` 版本 16，`schemaV16` 为 `bots` 增量新增 `avatar_sprite`、`avatar_accent`（`TEXT NOT NULL DEFAULT ''`）；`store.go`、`types.go`、`bots.go` 读写；测试覆盖 v1..v15 升级不重写旧行。
- API DB：`store.go` 版本 12，`schemaV12` 为 `bot_group_members` 增量新增 `avatar_sprite`、`avatar_accent`；`bot_group_store.go` 读写与 `updateBotGroupMemberProfile`；`store_migration_test.go` 更新并新增 v12 迁移测试。
- Protocol：`protocol/bots.go` 的 `BotSnapshot`、`BotCreateParams`、`BotUpdateParams` 增加 `avatarSprite`/`avatarAccent`（`omitempty`，JSON 宽松解码，旧 host 忽略未知字段）。
- Host：`hostdata`/`host/bot_handlers.go` 透传；`bot/service.go` 在 List/Get 读取解析，Create/Update 校验 sprite/accent（非法值报错 `unknown avatar sprite/accent`）、默认分配、legacy 镜像、可注入 `Options.AssignAvatar`（测试用）。
- API 群组：成员/回合快照携带 sprite/accent；`syncBotProfile` 在 Bot 身份更新后同步群成员行与历史回合（`bot_api.go handleBotUpdate` 调用）；快照解析旧成员行 legacy 字段。
- 测试：`botavatar_test.go`（6）、`bot/avatar_test.go`（6）、`hostdata/bots_test.go`（2）、`host/bot_handlers_test.go`（1）、`api/bot_group_test.go`（2）、`api/store_migration_test.go`（1）。

**桌面渲染层**
- 替换全部 Bot 头像调用点：`BotSidebar.tsx`（28px compact 行 + 群组 `BotGroupFaces`）、`BotWorkspace.tsx`（40px full 空态、24px compact 头部）、`BotSettingsPage.tsx`（44px full 头部 + compact Picker，保存写 sprite/accent + legacy 镜像）、`NewBotDialog.tsx`（输入名称自动建议默认精灵，可手动覆盖）、`NewGroupDialog.tsx`、`group/BotGroupMembersDialog.tsx`、`BotGroupMembersPanel.tsx`、`BotGroupActivityPanel.tsx`、`BotGroupReplyPicker.tsx`、`CoordinatorPicker.tsx`、`BotGroupTranscript.tsx`、`group-composer-room.tsx`。
- `DesktopWorkbench.tsx`：保存 Bot 设置后 `refreshSilent()` 立即刷新侧栏群组/成员面。
- i18n：移除旧 Shape/Color 标签，新增 `Sprite`/`Accent`/`Avatar sprite`/`Avatar accent`、12 精灵中文名与 `Terracotta`/`Rosewood` 等。

**E2E**
- `e2e/fixture-server.mjs`：Bot/群成员/群回合持久化 sprite/accent；PATCH Bot 身份时同步群成员与历史回合（与真实 API 行为一致）。
- `e2e/bot.spec.ts` 新增“renders prompt sprites, picks sprite + accent in the flat picker, and syncs rows, header and new bots”；`e2e/group.spec.ts` 增加群组标识断言与“edits a bot sprite in settings and syncs the sidebar row, group mark and reply head”。

**验证工具与证据（非产品代码）**
- `verification/bot-identity/tools/electron-verify.mjs`、`tools/check-sprites.mjs`、`tools/fake-harness/*`（仅隔离验证用的假 harness CLI，不进入产品代码/依赖）。

---

## 3. 精灵清单（12 个 id）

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

- 6 个哑光强调色：Cobalt `#3D63B8` · Teal `#1F7F77` · Plum `#7A4E93` · Terracotta `#B65A3C` · Rosewood `#A84A5E` · Slate `#4A5568`（不含语义状态色）。
- full：`viewBox 0 0 128 128`，完整身体 + 四肢/道具 + 两只胶囊眼；PNG 512×512 透明。
- compact：`viewBox 0 0 64 64`，为 18–28px 单独简化（核心字形 + 双胶囊眼，去掉四肢/道具，不是缩放）；PNG 128×128 透明。
- 墨色 `#23262D`、纸白 `#FFFFFF`、无渐变/阴影/白色贴纸光晕；无 `<text>`/`<image>`/`<script>`/外链/logo/水印；未使用 Orca 或第三方素材。
- 资产自检：`raw/sprites-check.log`（12 ids、24 SVG、24 PNG、12+12 生成组件、0 problems）、`raw/scope-audit.log`。

---

## 4. 数据模型与迁移规则

**新增字段（全部增量、默认空串，非破坏）**
- Host DB（`host.db`，`PRAGMA user_version` 16）：`bots.avatar_sprite`、`bots.avatar_accent`。
- API DB（`api.db`，`PRAGMA user_version` 12）：`bot_group_members.avatar_sprite`、`bot_group_members.avatar_accent`。
- 协议 JSON：`avatarSprite`、`avatarAccent`（`omitempty`）出现在 Bot 快照、创建参数、更新参数（`*string` 区分“未传”）、群成员与群回合快照。

**身份解析（TS `shared/bot/identity.ts` 与 Go `server/internal/botavatar` 完全镜像，由 `identity-vectors.json` 锁定）**
- 哈希：FNV-1a 32-bit（UTF-8，basis `2166136261`，prime `16777619`）。
- `resolveBotAvatar(id, name, role, sprite, accent, shape, color)`：
  1. sprite：合法的已存 `sprite` → 同名/角色已知成员（Yancy→chevron/cobalt、Scout→query/teal、Nova→glob/plum、Forge→hash/terracotta、Verity→cursor/rosewood）→ `SPRITE_IDS[fnv1a("sprite|" + shape + "|" + color + "|" + id) % 12]`。
  2. accent：合法的已存 `accent` → 若存在合法已存 sprite 则取该 sprite 默认强调色 → legacy 颜色映射（cobalt/teal/plum/slate 同名，clay/amber→terracotta，rose→rosewood，moss→teal）→ 已知成员 accent → `ACCENT_IDS[fnv1a("accent|" + shape + "|" + color + "|" + id) % 6]`。
  - 角色关键词（举例）：coordinator/lead/manager/chief/“chief of staff”→Yancy；scout/recon/research/investigate/researcher→Scout；idea/creative/design/brainstorm→Nova；build/builder/implement/engineer/dev→Forge；review/verify/verifier/qa/audit→Verity。
  - 永不为空、不抛错：未知/非法 id 确定性回退到哈希或默认成员。
- `defaultBotAvatar(name, role, id)`（= Go `Default`）：已知成员直接返回；否则 `base = id（缺失时 "name|role"）`，sprite/accent 分别用 `"sprite|new|" + base`、`"accent|new|" + base` 哈希。Go 侧 `Options.AssignAvatar` 可注入（测试）。
- `legacyAvatarFor(sprite, accent)`（= Go `LegacyFor`）：把新身份镜像为合法的旧 `shape`/`color` 对，写入/随发送回旧 host 与旧 client。

**写入/兼容行为**
- 新客户端创建/更新 Bot：同时发送 `avatarSprite`/`avatarAccent` 与镜像 `avatarShape`/`avatarColor`；服务端校验新字段（非法值 400），存储并返回解析后的身份。
- 旧客户端（只发 shape/color）：服务端接受，按 `Resolve` 解析并镜像，行为不变。
- 旧 host（不认识新字段）：忽略未知 JSON 字段；旧客户端仍可读 shape/color 镜像。
- 旧数据（`avatar_sprite=''` / `avatar_accent=''`）：读取时确定性解析，**不回写**（Electron 重启后查询 `host.db` 仍为空串；`restart-no-rewrite`）。v16/v12 真实迁移测试从 v1..v15 / v1..v11 逐级升级，旧行字段不变。
- 群组：创建/加入成员时解析并存储成员身份；Bot 更新后 API `syncBotProfile` 更新活跃成员的 `avatar_sprite/accent`，历史回合快照经由成员身份解析同步更新（无需重开群聊）。
- 新建默认：New Bot 对话框按名称/角色自动建议 `defaultBotAvatar(name, role, 建议 id)`，用户可覆盖；未传 avatar 的 API 创建得到服务端确定性默认（Electron `newbot-default`：Beacon → cursor/rosewood）。

**Electron 迁移验证（真实 host.db/api.db）**：以旧客户端 payload 创建 8 个 legacy Bot + 1 个 legacy 群组，退出后把 `bots` 与 `bot_group_members` 的 sprite/accent 列清空（模拟升级后旧行），重启后的结果：

| 旧 Bot（shape/color） | 解析结果 | 依据 |
| --- | --- | --- |
| Yancy (orb/ink, Chief of Staff) | chevron/cobalt | 已知成员 + 默认 accent |
| Scout (squircle/teal, Researcher) | query/teal | 已知成员 / 角色 |
| Nova (drop/plum, Design lead) | glob/plum | 已知成员 |
| Forge (hex/clay, Builder) | hash/terracotta | 已知成员 + clay→terracotta |
| Verity (capsule/rose, Reviewer) | cursor/rosewood | 已知成员 + rose→rosewood |
| Kestrel (squircle/cobalt, 无角色) | brace/cobalt | 哈希 |
| Cinder (ghost/clay, 无角色) | percent/terracotta | 哈希 + clay→terracotta |
| Patch (cloud/teal, Maintainer) | plus/teal | 哈希 |

8 个全部与 TS `resolveBotAvatar` 一致；Launch Room 旧成员行解析为 glob/query/hash 三个面；`raw/electron/legacy-cleared-db.json`、`after-db.json`、`restart-db.json`、`restart-check.json` 留档。

---

## 5. 交互与视觉要点

- **Picker**：单一平面卡片（无嵌套弹层/下拉）：左侧 128px 框内 112px full 预览，右侧 12 精灵 radio（6×2）+ 6 强调色 radio；`role="radiogroup"` + `role="radio"`、`aria-checked`、roving `tabIndex`，方向键/Home/End 可切换并保持焦点；选中精灵使用当前强调色渲染。复用于 Bot Settings 与 New Bot；New Group 使用同一 `BotAvatar` compact 渲染成员面（群组无独立精灵可选）。
- **尺寸**：侧栏 Bot 行 28px compact（svg 28）；群组行 19px 胶囊（内 17px art）；群组头部 24px 胶囊（内 22px art）；回复头 18px compact；成员/活动/回复选择 20–24px compact；Bot workspace 头部 24px compact；空态 40px full；picker 预览 112px full。
- **群组标识**：`{` + 最多 3 个 compact 精灵 + `}` + 等宽 `+N`；0 成员只显示空括号（`is-empty`）。行内 28px 版本 / 头部 22px 大版本；窄侧栏（1100×700）下 0/1/2/3/5+ 行均不溢出。
- **状态解耦**：删除 `BotAvatarState`、`avatarState`、`memberAvatarState`、`turnAvatarState` 与 `.is-stopped` 透明度/灰化/眼睛变形；状态只由 `.bot-dot`（data-tone）+ 文案（Working / Needs you / Idle / Stopped）表达；Stopped 头像 `opacity: 1`、无 filter/transform、无状态 class。
- **眨眼**：仅 `.bot-sprite-eye` 的 `bot-sprite-blink`（5.8s，短暂收窄）；`html[data-motion='reduced']` 下 `animation: none`（真实 Electron 中通过 Settings → Reduce motion 验证，恢复 Full animations 后重新启用）。
- **信息层级**：Bot 精灵（墨线 + 纸白 + 单一哑光强调色、无光晕/无填色底）在 28px 下安静于全彩 harness 标记（Claude 橙色放射、Codex 蓝紫渐变、Antigravity 彩虹渐变）；状态色只出现在小圆点与文字。light/dark 均通过真实界面 + 放大对比图检查（自评，见 §10 独立评审）。

---

## 6. 命令与真实结果

| 命令 | 结果 | 原始日志 |
| --- | --- | --- |
| `cd server && go test -count=1 ./...` | **exit=0**，33 个包 `ok` | `raw/go-test.log` |
| `cd desktop/renderer && npx tsc --noEmit` | **exit=0** | `raw/tsc.log` |
| mobile 类型检查 | **exit=0** | `raw/mobile-tsc.log` |
| `cd desktop/renderer && npx vitest run` | **Test Files 193 passed，Tests 1128 passed**，exit=0 | `raw/vitest.log` |
| `node scripts/check-ui-boundaries.mjs` | **UI boundaries OK**，exit=0 | `raw/ui-boundaries.log` |
| `cd desktop/renderer && npx playwright test` | **101 expected，0 unexpected，0 flaky，0 skipped**（176.9s），exit=0 | `raw/playwright/results.json`、`raw/playwright/stderr.log` |
| `node verification/bot-identity/tools/electron-verify.mjs` | **54/54 checks passed，EXIT=0**（3 次 Electron 启动，隔离 profile `/tmp/icode-electron-verify`） | `raw/electron/results.json`、`run-console.log`、`script.log` |
| `node verification/bot-identity/tools/check-sprites.mjs` | 12 sprites / 24 SVG / 24 PNG / 0 problems | `raw/sprites-check.json`、`.log` |

说明：
- Go 与 Vitest 全量覆盖 server/renderer/shared 所有测试（含本次新增的 botavatar、bot/avatar、hostdata migration v16、host handlers、api migration v12、group identity/sync、identity parity、BotAvatar/Picker/GroupFaces 等）。
- Playwright 全量 101 条（含本次新增 Bot picker/同步与 Group 同步 2 条）。
- Electron 验证细节见 §7；构建产物（`desktop/runtime/bin/*`、`desktop/renderer/dist`、`bridge/dist`）为当前工作区源码构建（构建产物被 gitignore，不在 diff 中）。

---

## 7. 真实 Electron 验证与录屏

**方式**：真实 Electron（`desktop/node_modules/electron`，`ICODE_EMBEDDED=1`）启动真实 `desktop` 主进程，内嵌真实编译的 `icode-api`、`icodelet`、`icode-bridge`；使用全新隔离 profile `/tmp/icode-electron-verify` 与临时 git 仓库 `/tmp/icode-verify-repo`，不触碰本机真实用户数据。PATH 前置 `verification/bot-identity/tools/fake-harness/` 下的假 harness CLI（Pi RPC / Codex app-server / Antigravity ACP 握手 / Claude 版本），仅用于产生确定性的 Working / Needs you / Idle / Stopped 状态与 harness 标记；真实 bridge adapter 协议代码被完整驱动。2560×1440 目标通过 Electron 全屏达到精确 2560×1440（本机 WSLg 对与屏幕同尺寸的窗口化 setBounds 会夹到 2559×1439）；1100×700 为应用最小窗口。

**三次启动**
1. Launch 1：旧客户端 payload 创建 8 个 legacy Bot（shape/color）+ Launch Room（Nova/Scout/Forge）；退出。
2. 用 `node:sqlite` 清空 `host.db` 的 `bots` 与 `api.db` 的 `bot_group_members` 的 sprite/accent 列（模拟升级后的旧行；`raw/electron/legacy-cleared-db.json`），重启进入 Launch 2（录屏主场景）。
3. Launch 3：同 profile 重启验证身份稳定、旧行未被回写、窄窗口与对比图渲染。

**录屏**：`recording/bot-identity-electron.webm`（VP9，1280×720，10 fps，**00:59**，598 KB，无音轨；真实 Electron 页面 CDP screencast 60+ 帧实时采样）。字幕由验证工具注入真实页面 DOM 底部条烧录；每场景标题 + 关键结论。时间轴（`recording/captions.md`、`raw/electron/captions.json`）：

| 时间 | 场景 | 内容 / 关键结论 |
| --- | --- | --- |
| 00:00 | 场景 1 | 升级迁移：旧 Bot 列表直接呈现新精灵（Yancy→chevron、Scout→query、Nova→glob、Forge→hash、Verity→cursor、Kestrel→brace、Cinder→percent、Patch→plus；群组括号内 3 个旧成员面） |
| 00:04 | 场景 2 | 编辑 Nova：打开单一平面 Picker（112px 预览、12 精灵、6 强调色、无嵌套弹层）；方向键 Glob→Tilde；点击 At sign + Rosewood |
| 00:08 | 场景 2 · 保存 | Save changes → 侧栏 28px、群组行 17px 面、群组头部 22px、回复头 18px 全部更新（at/rosewood） |
| 00:11 | 场景 3 | New Bot：输入 Relay/Builder 自动建议默认精灵 → 覆盖为 Percent/Slate → Create bot → 侧栏 28px |
| 00:15 | 场景 3b | Group `{ }`：New group（Pair Room，2 面）；Manage members 增删：3→4(+1)→5(+2)→1→3；API 创建 0 成员 Empty Room、5 成员 Crew Room、1 成员 Solo Room |
| 00:30 | 场景 4 | 状态：Nova Idle、Scout Working（假 harness 保持）、Verity Needs you（Codex ask 权限请求）、Forge Stopped（停止 home chat）→ 打开 Verity 显示权限卡片与 24px workspace 头部；Stopped 头像 100% 不透明；之后 Settings 验证 Reduce motion 关闭眨眼 |
| 00:42 | 场景 5 | Projects 树显示 Claude / Codex / Antigravity 24px harness 标记，与 Bot 列表同屏；切 Dark 再切回 Light；Dark 下打开 Nova 的 Picker；层级结论 |

**截图（`screenshots/`，真实 Electron）**

| 文件 | 尺寸 | 内容 |
| --- | --- | --- |
| `01-migration-bots-light.png` | 2560×1440 | 迁移后侧栏：8 个 legacy Bot + Launch Room 旧成员面 |
| `02-picker-light.png` | 2560×1440 | Bot Settings：单一平面 Picker（112px 预览、12 精灵、6 强调色） |
| `03-saved-sync-group-light.png` | 2560×1440 | 保存后群组视图：标题 22px 面、回复头 18px、更新后的 Nova 面 |
| `04-new-bot-picker-light.png` | 2560×1440 | New Bot 对话框：自动建议后覆盖 Percent/Slate |
| `05-group-plus2-light.png` | 2560×1440 | Launch Room 5 成员：3 面 + `+2`；Pair Room 2 面 |
| `06-group-one-light.png` | 2560×1440 | Launch Room 1 成员：1 面、无 `+N` |
| `07-group-states-light.png` | 2560×1440 | 群组状态总览（滚动到群组行）：0/1/2/3/5+ 与 `+N` |
| `08-statuses-light.png` | 2560×1440 | 侧栏状态：Working / Needs you / Idle / Stopped（stopped 清晰） |
| `09-needs-you-light.png` | 2560×1440 | Verity 权限请求（Run command? / Run the checkout tests?）+ 24px workspace 头部 |
| `10-harness-light.png` | 2560×1440 | light：Bot 列表 + Projects 树 Claude/Codex/Antigravity 标记 + 群组回复头 |
| `11-harness-dark.png` | 2560×1440 | dark：同上 |
| `12-picker-dark.png` | 2560×1440 | dark：Picker（at/rosewood） |
| `13-restart-stable-light.png` | 2560×1440 | 重启后身份稳定 |
| `harness-comparison-light.png` | 2560×1440 | 由 10 号真实截图裁切放大的对比审阅图（Bot 28px vs harness 24px） |
| `harness-comparison-dark.png` | 2560×1440 | 由 11 号真实截图裁切放大 |
| `14-narrow-1100.png` | 1100×700 | 应用最小窗口：5 个群组行全部可见不溢出（0/1/2/3/5+）、回复头 18px、harness 标记 |

**54 项 Electron 断言**（`raw/electron/results.json`）：迁移 8×API/DOM + 群组迁移面、picker 单层/键盘/选择、保存后 28/17/18/22 同步与 API 持久化、New Bot picker/创建/存储/默认、Group 2/4/5/1/3/0/1 API 断言、状态 idle/working/needs/stopped + stopped 清晰 + 无 `.is-stopped`、workspace 头部 24px、眨眼/减少动态、harness 标记 24px、dark picker、webm 输出、DB 持久化、重启稳定、读取不回写、窄侧栏不溢出。

---

## 8. 逐项自检（PASS / FAIL）

| 自检项 | 结果 | 证据 |
| --- | --- | --- |
| 第一步 origin/master 合并记录在案 | **PASS（任务开始，up-to-date） / 需决策（结束时 origin 前进到 484aa55，未强制合并）** | `raw/git-sync.log` |
| ≥12 精灵，每个 full+compact 原创 SVG，无文字/水印 | **PASS**（12 ids / 24 SVG / 24 PNG / 0 problems） | `raw/sprites-check.log` |
| 18/28/112px 与 light/dark 拍摄清晰可读，Bot 不抢过 harness | **PASS（自评；独立评审待做）** | `screenshots/harness-comparison-*.png`、`10/11-harness-*.png` |
| 无旧 Shape×Color 头像用法残留 | **PASS**（`BotAvatarEditor`/常量/状态耦合 0 引用） | `raw/usage-audit.log` |
| Picker 单一平面单层 | **PASS**（18 radio、无 dialog/listbox、112px full 预览） | `raw/electron/results.json` |
| legacy 确定性迁移、新 Bot 默认、非法回退、重启稳定 | **PASS**（Go/TS/fixture + Electron；非法值回退在单元/Go 测试） | §4、§6 |
| Group `{ }`（0/1/2/3/5+、+N、28/22px、窄侧栏） | **PASS** | `05/06/07/14` 截图 + `BotGroupFaces` 测试 + Electron |
| 状态解耦、stopped 100%、无呼号贴片 | **PASS** | `08/09` 截图、`stopped-crisp`、`no-is-stopped`、`usage-audit` |
| Go / tsc / Vitest / boundaries / Playwright / 真实 Electron 结果真实记录 | **PASS** | §6 日志 |
| 无无关产品代码/依赖改动 | **PASS**（无依赖清单变更；44 文件均属 Bot 身份/群组同步/相关 UI、i18n、fixture 与测试） | `raw/scope-audit.log` |
| 未 commit / push / merge master / release | **PASS**（HEAD 仍为 `c9cec3d`，0 commits） | `raw/scope-audit.log` |
| 录屏与截图来自最终 worktree；coverage 完整 | **PASS** | `recording/`、`screenshots/`、`coverage.json` |
| 不伪造独立评审，材料留待独立评审 | **PASS（独立评审未进行）** | §11 |

---

## 9. 已知缺口与限制

1. **origin/master 新提交未整合**（见 §1）：`484aa55`（v0.102.0）包含 `feat(bot): add harness switch flow`，与本次未提交改动重叠，需用户决定整合时机/方式并重跑验证。
2. **无 mp4**：环境无系统 ffmpeg；Playwright 自带 ffmpeg 仅启用 `libvpx-vp9` + `webm/image2pipe`，无 h264/mp4 编码器与 drawtext/overlay 滤镜。已提供带烧录字幕的 VP9 WebM（00:59）+ `captions.md`（时间轴）；如需 mp4 需在带完整 ffmpeg 的环境转码。
3. **Electron 使用假 harness**：Pi/Codex/Antigravity/Claude CLI 为验证专用桩（`tools/fake-harness/`），驱动真实 bridge adapter 协议但未连真实模型/Provider；Antigravity 仅验证 ACP 握手与 24px harness 标记显示，未跑 Antigravity 回合。
4. **非法 sprite id 回退** 仅在 TS/Go 单元测试验证，真实 Electron 未注入非法行；服务端写入非法值返回 400 由 Go 测试覆盖。
5. **旧 host / 旧 client** 通过 Go 测试（旧客户端 payload、协议宽松解码、`avatarShape/avatarColor` 镜像）验证，未用真实旧版本二进制跑 Electron。
6. **独立视觉评审未做**：“Bot 更安静”为自评；提供 light/dark 真实截图与 4–6× 放大对比图，可直接复核。
7. **0 成员群组**：真实 API 允许创建空房间并已在 Electron 验证；New group 对话框沿用既有“≥2 成员”约束，UI 不能新建 0 成员群组。
8. **New Group 与 Picker**：New Group / Manage members 复用 `BotAvatar` compact 与 `BotGroupFaces` 渲染成员面；群组图标由成员派生，因此没有群组级 12 色 Sprite Picker。若期望 New Group 也嵌入完整 Sprite Picker，需要确认（语义上群组没有单个可挑选的精灵）。
9. **2560×1440 下应用 UI 为固定像素**：侧栏在 2560 宽截图中较小；已用放大对比图辅助审阅。未改动全局缩放/字体/token（超出范围）。
10. **Windows/macOS 未跑**：Electron 验证在 WSLg Linux + Electron 45.8.1 上完成。

---

## 10. 需要用户决定的问题

1. **是否现在整合 origin/master（484aa55 / v0.102.0 + harness switch flow）？** 若整合：需要解决与 12 个重叠文件的冲突（BotSettingsPage/BotWorkspace/DesktopWorkbench/i18n/bot service/host handlers/protocol/API/tests/fixture），然后重跑 Go/tsc/Vitest/boundaries/Playwright/Electron 与录屏；按任务约束不能 commit，建议先允许提交或另开分支处理。
2. **New Group 是否需要精灵选择器**，或保持当前“群组标识由成员精灵派生”的设计（仅成员面复用 BotAvatar）。
3. **mp4 是否必需**：如必需，请提供带 h264/mp4 编码器的 ffmpeg 环境（本机仅有 Playwright 精简 ffmpeg）。
4. **0 成员群组入口**：是否允许 New group 创建 0 成员房间（当前仅 API/数据可为 0，UI 要求 ≥2）。
5. **是否安排独立评审**：视觉“Bot 更安静”与迁移/兼容规则可交独立评审；本报告未替代评审。

---

## 11. 独立评审材料（尚未评审）

- 规则与数据：§4、`shared/bot/identity.ts`、`shared/bot/identity-vectors.json`、`server/internal/botavatar/`、`raw/electron/legacy-cleared-db.json`、`after-db.json`、`restart-db.json`。
- 视觉：`screenshots/harness-comparison-light.png`、`-dark.png`（真实 2560×1440 截图裁切放大）、`10/11-harness-*.png`、`02/04/12-picker-*.png`、`05/06/07/14` 群组图、`08/09` 状态图。
- 录屏：`recording/bot-identity-electron.webm`（00:59，场景 1–5 带字幕）+ `recording/captions.md`。
- 测试结果：`raw/go-test.log`、`tsc.log`、`mobile-tsc.log`、`vitest.log`、`ui-boundaries.log`、`playwright/results.json`、`electron/results.json`、`electron/script.log`、`electron/run-console.log`。
- 复现：`node verification/bot-identity/tools/check-sprites.mjs`；`PATH="$HOME/.nvm/versions/node/v24.15.0/bin:$PATH" node verification/bot-identity/tools/electron-verify.mjs`（需先存在 `desktop/runtime/bin/{icode-api,icodelet,icode-bridge.mjs}`、`desktop/renderer/dist` 与 Electron 二进制；本次均已构建）。
- 机器可读矩阵：`coverage.json`（需求 → 测试/截图/录屏时间点）。

独立评审状态：**not_performed**（未评审、未声称通过）。
