# Chat 文件路径显示修复验证报告

- 分支：`feature/diff-banner-shorten`
- 历史提交：`74fa1a7`（checkpoint）、`d250bb4`（上次 merge）、`18ec4d7`（上次最终提交）
- 最新基线：`origin/master` `64cbb27`（chore(release): v0.103.0，含 v0.102.0 Bot Harness Switch 与 v0.103.0 Group Chat 单一 Group = 单一 Chat 架构），已合入当前分支
- 本次 merge commit：`adcce5a`（`merge: sync origin/master into feature/diff-banner-shorten`）
- 最终验证提交：本报告所在提交（`merge: sync master and refresh chat file path verification`，hash 见 `git log -1`）
- 验证日期：2026-12-30
- 范围：Worktree Chat / Bot Chat / Group Chat 的共享 transcript 行（`ChatFileRow`、`ChatTurnDiffRow`、`ChatToolRow`）以及移动端 `ChatRows` 对 projection 显示字段的复用；未改后端/路由/版本号/CHANGELOG。

## 0. 合并最新 master 与冲突解决

- 合并方式：`git merge origin/master`（未 rebase），HEAD 从 `18ec4d7` 前进到 merge commit `adcce5a`，`origin/master`（`64cbb27`）为祖先。
- 冲突文件与解决方式：
  - `shared/chat/projection.ts`：保留 master 新增的 `scopedChatStateForTurn()` 与 `projectChatTurn()`（Group Chat 按 turn 投影），同时保留本分支的 `ProjectChatOptions` / `workspaceRoot`；为 `projectChatTurn()` 增加 `workspaceRoot` 选项并传给 `projectChat()`，保证 Group Chat 复用同一 raw/display 路径规则。
  - `desktop/renderer/playwright.config.ts`：合并两侧 `testMatch`，同时包含 `chat-file-paths` 与 master 的 `group-chat-concepts`，保留 master 的端口环境变量支持。
- 无产品决策冲突；已实现的路径显示规则、raw 路径保留与去重逻辑未改变。
- Group Chat 新 UI 适配（非冲突、按任务要求接线）：`shared/group/group-view-model.ts` 的 `projectGroupTurn(turn, seat, now, workspaceRoot?)`；`BotGroupTranscript` 传 `group.workspacePath`；`GroupSeatRegistry` 将 root 传给 seat `useChatController` 与 `GroupSeatBridges`；`BotGroupWorkspace` 将 `group.workspacePath` 传给 group seats 与 `ChatSubagentView`。Group Chat 成员 turn 的 file/tool 行经 `ChatRowView` 使用 `ChatFilePath` 的同一显示逻辑；新增 `group-view-model.test.ts` 与 `BotGroupTranscript.test.tsx` 覆盖。
- `verification/chat-ui/fake-provider.mjs`：保留并确认本分支扩展仍然必要——`verification/chat-file-paths/{scenario,record,screenshots}.mjs` 依赖其中的 `FILE_PATHS_LONG_DIR` 与 `file-paths` / `file-paths-tool` 场景；与 master 兼容，仅为 additive（常量 + 两个 scenario + 对应 continuation），未改既有场景，不影响旧 chat-ui 证据；master 的 Group Chat 使用独立 `verification/group-chat/fake-provider.mjs`。

## 1. 改动摘要

- 新增 `shared/chat/file-path.ts`：`describeChatPath()`、`shortenDirectory()`、`splitDisplayPath()`、`workspaceRelativePath()`、`chatPathAccessibleLabel()`、`chatPathTooltip()`。
  - 统一 `/` 展示；处理 POSIX、Windows 盘符/反斜杠、UNC、尾斜杠、`.`/`..`、前缀相似但非子目录（`/repo` vs `/repo-other`）。
  - `matchKey` 用于绝对/相对重复事件匹配，避免同一文件显示两行。
- `shared/chat/projection.ts`：
  - **保留原始 `path` / `oldPath`**（provider 原样，绝对路径不再被覆盖）。
  - 新增展示字段 `displayPath` / `displayOldPath`、`outsideWorkspace` / `oldPathOutsideWorkspace`、`absolutePath` / `absoluteOldPath`。
  - 去重改用规范化后的 `matchKey`；`ChatToolRow` 在 `title === path` 的路径型目标上增加 `displayPath` / `outsideWorkspace` / `absolutePath`，command/URL/query/pattern 不设置这些字段，保持原样。
  - `projectChat` / `projectSubagentChat` 接受 `{ workspaceRoot }`。
- `shared/session/chat/transcript/ChatFilePath.tsx`：统一路径展示组件。
  - 目录 `.chat-path-dir`（muted）+ 文件名 `.chat-path-name`（primary）；空间不足只对目录做中间省略（ResizeObserver + 等宽字体测量），文件名始终 `flex: 0 0 auto`。
  - `title` 同时包含展示路径与完整绝对路径；`aria-label` 同时包含可读路径与完整绝对路径；`data-raw-path` / `data-full-path` / `data-display-path` / `data-outside-workspace` 保留可测试的原始信息。
  - 工作区外显示 `~/...` 或 `…/tail`，并渲染 `outside` 标记（title/aria `Outside workspace`）。
- 三处行组件统一接入：`ChatFileRow`、`ChatTurnDiffRow`、`ChatToolRow`。
  - 点击行展开/收起 diff 保持不变；`+N −N` 与 chevron 固定右侧；rename old/new 两边使用同一组件与规则。
- root 来源接线：
  - Worktree Chat：`WorkspaceSurface` 传 `tab.worktreePath` → `ChatSessionPane` → `useChatController` → `buildChatViewModel` → `projectChat`。
  - Bot Chat：`BotWorkspace` 传 `bot.workspacePath`。
  - 子代理 transcript：`ChatSessionPane` → `ChatSubagentView` → `projectSubagentChat`。
  - Group Chat：`BotGroupTranscript` 将 `group.workspacePath` 传入 `projectGroupTurn`；group seat controller 与子代理视图同样接收该 root；成员 turn 的 file/tool 行通过共享 `ChatRowView` 使用 `ChatFilePath`。
  - 移动端：`projectChat(state, { workspaceRoot: worktree?.path })`，`ChatRows` 使用 `displayPath` / `displayOldPath` / `absolutePath`。
- `shared/terminal/links/file-link-paths.ts`：导出既有 `inferHomePath()` 供 `~/` 推断复用（逻辑不变）。
- i18n：`catalog.ts` 增加 `Outside workspace` / `outside`。

## 2. 显示规则

| 场景 | 展示 |
|---|---|
| 工作区内绝对路径 | 转为工作区相对路径，例如 `shared/session/chat/transcript/rows/ChatFileRow.tsx` |
| 长相对路径 / 窄宽度 | 目录做中间省略（`shared/…/rows/`），文件名完整可见；不整条末尾截断 |
| rename | `old.ts → new.ts`，两侧均按目录/文件名规则格式化，旧路径 muted + 删除线 |
| 工作区外（home 下） | `~/...` + `outside` 标记，完整绝对路径保留在 tooltip/aria |
| 工作区外（非 home） | `…/父目录/文件名`（保留尾部 3 段）+ `outside` 标记 |
| root 缺失 | 绝对路径回退为尾部 3 段 `…/.../file.ts`；相对路径原样显示 |
| `ChatToolRow` | 仅当目标本身是路径（`title === path`）时格式化；command / URL / query / pattern 保持原样 |
| tooltip / aria | tooltip：`展示路径\n完整绝对路径`；aria：`Show diff: <展示路径> (<绝对路径>)`（rename 两侧都列出） |

## 3. raw / display 路径设计与 root 来源

- **raw 路径保留**：`ChatFileDiff.path`、`ChatFileRow.path`、`ChatToolRow.path` 仍是 provider 原始值（绝对路径保持绝对）；`oldPath` 同理；diff 内容与 provider payload 未改。
- **display 字段**：`displayPath` / `displayOldPath` 是渲染用路径；`absolutePath` / `absoluteOldPath` 是规范化绝对路径（原本相对路径会基于 root 解析）；`outsideWorkspace` 仅在“已有 root 且路径确实在 root 外”时为 true。
- **去重**：`FileChangeProjection.matchKey`：工作区内 `rel:<relative>`（Windows 忽略大小写），外部/无 root 绝对路径 `abs:<comparisonKey>`，相对/绝对事件在同 root 下可匹配。
- **root 来源**：
  - Worktree：`tab.worktreePath`（来自树中的 Worktree selection，`openSessionTab` 写入）。
  - Bot：`bot.workspacePath`。
  - 移动端：`worktree?.path`。
  - root 缺失（例如历史/未解析 worktree）时不报错，走 fallback 展示。

## 4. 实际执行的命令与结果

> 环境说明：worktree 初始无 `node_modules`；离线 `pnpm install --offline --frozen-lockfile` 因 store 缺包失败且在线安装网络不可用，因此从本机同 lockfile 的已安装 worktree 只读复制 `node_modules`（未修改来源 worktree），使用本机 Linux Node `v24.21.0`（`/home/olive/.icode/host/f0914a6e1c8e/v24.21.0-node-pty-1.1.0-linux-x64-glibc2.35/node/bin/node`）执行验证。未以缺依赖为由跳过任何检查。

| 命令 | 结果 | 原始输出 |
|---|---|---|
| `cd server && go test -count=1 ./...` | 34 个包（32 `ok` + 2 no-test `?`），0 `FAIL`，`GO_EXIT=0` | `raw/test-go.txt` |
| `cd desktop/renderer && node node_modules/typescript/bin/tsc --noEmit` | `TSC_EXIT=0` | `raw/test-tsc.txt` |
| `cd desktop/renderer && node node_modules/vitest/vitest.mjs run` | `Test Files 201 passed (201)`，`Tests 1232 passed (1232)`，`VITEST_EXIT=0` | `raw/test-vitest.txt` |
| `node scripts/check-ui-boundaries.mjs` | `UI boundaries OK`，`BOUNDARIES_EXIT=0` | `raw/test-boundaries.txt` |
| `cd desktop/renderer && node node_modules/@playwright/test/cli.js test --reporter=list,json` | `114 passed (3.5m)`，`E2E_EXIT=0`；JSON：expected=114, unexpected=0, skipped=0, flaky=0, durationMs=209224.905；包含 `chat-file-paths`(2)、`bot-harness`(5)、`group-chat-concepts`(8)、`bot`(11)、`group`(8) 等 | `raw/e2e.txt`、`raw/e2e-results.json` |
| `cd desktop/renderer && node node_modules/@playwright/test/cli.js test e2e/chat-file-paths.spec.ts --reporter=list` | `2 passed (4.8s)`，`PATHS_E2E_EXIT=0` | `raw/e2e-paths.txt` |
| `cd mobile && node node_modules/typescript/bin/tsc --noEmit` | `MOBILE_TSC_EXIT=0` | `raw/test-mobile-tsc.txt` |
| `cd mobile && node node_modules/vitest/vitest.mjs run` | `Test Files 12 passed (12)`，`Tests 45 passed (45)`，`MOBILE_VITEST_EXIT=0` | `raw/test-mobile-vitest.txt` |
| `git diff --check` | `DIFF_CHECK_EXIT=0` | `raw/git-diff-check.txt` |
| `node verification/chat-file-paths/screenshots.mjs` | `SHOTS_EXIT=0`，5 张截图、7 组行数据断言通过 | `raw/electron-screenshots.txt`、`raw/electron-summary.json` |
| `node verification/chat-file-paths/record.mjs` + `encode.mjs` | `RECORD_EXIT=0`，`ENCODE_EXIT=0`，成片 24.48s（ffprobe） | `raw/electron-record.txt`、`raw/electron-encode.txt` |

补充：真实运行物已从当前 worktree 源码重新构建：`server/cmd/icode-api`、`server/cmd/icodelet`（Go 1.26.3）到 `desktop/runtime/bin/`；`bridge/scripts/build.mjs` 生成 `icode-bridge.mjs`；`desktop/renderer` 执行 `vite build` 生成 `dist/`（均被 `.gitignore` 忽略）。

## 5. 真实 Electron 验证

- 启动方式：真实 `desktop/main.cjs`（Electron）+ 内嵌真实 Go API/host + 真实 bridge bundle；隔离临时 profile 与临时 `host.db`（根目录在 `/home/olive/.cache/icode-chat-file-paths-*`，运行结束删除，不触碰本机真实用户数据）；真实 Claude Code CLI + 确定性本地 provider。
- Worktree root 为临时 repo（位于 `/home/olive` 下），因此工作区外路径可验证 `~/...` 显示。
- 主场景（真实 CLI → bridge → host → store → UI）：
  - Provider 让 Claude CLI 以绝对路径执行 `Read <repo>/src/active.ts`、`Write <repo>/.../deeply-nested-.../ChatFileRow.tsx`、`Edit <repo>/app.ts`；真实 `file.changed` payload 带绝对 `path`。
  - 在隔离 `host.db` 同一 turn 追加 `rename`（old/new 绝对路径）与 `outside`（`<root>/outside/notes/plan.md`，位于 home 下且在 repo 外）两条 `file.changed` 记录，用于覆盖 CLI 不产生的 rename oldPath 与工作区外场景。
  - live turn 通过真实 UI 输入 `Read the active source file [[scenario:file-paths-tool]]`，实时 store 合并 tool payload，验证 `ChatToolRow` 的 `Read src/active.ts`。
- DOM 断言（均在真实页面 `evaluate` 中读取实际计算样式/几何）：
  - 长路径行：`data-raw-path` / `data-full-path` 均为原始绝对路径；`displayPath` 为相对路径；目录文本包含 `…`；`title` 含相对+绝对路径；`aria-label` 含相对+绝对路径；目录与文件名颜色不同（muted vs primary）；文件名宽度 >20px 且位于 stats 左侧；stats 位于 chevron 左侧；chevron 不超出 row 且 row 不超出 viewport。
  - 2560×1440 light/dark：长目录 `packages/workbench/client/src/…/deeply-nested-directory-segment-alpha/.../deeply-nested-directory-segment-gamma/`，文件名 `ChatFileRow.tsx` 完整可见；`app.ts` 无目录；rename 旧/新路径均格式化；outside 行 `~/.../outside/notes/plan.md` + `outside` badge。
  - 960×900 light/dark（应用 `body { min-width: 960px }` 的最小支持桌面宽度）：长目录进一步缩短为 `packages/…/deeply-nested-directory-segment-beta/deeply-nested-directory-segment-gamma/`，文件名完整，stats/chevron 固定右侧。
  - 展开/收起：点击长路径行 `aria-expanded` false→true→false，diff 行可见。
  - 工具行：live `Read` 显示 `src/ active.ts`，`data-raw-path`/`title`/`aria-label` 含绝对路径。
- 证据：
  - 截图（实测 PNG 尺寸，见 `screenshots/manifest.json`）：
    - `screenshots/01-paths-expanded-light-2560x1440.png`
    - `screenshots/02-paths-dark-2560x1440.png`
    - `screenshots/03-tool-path-light-2560x1440.png`
    - `screenshots/04-paths-narrow-light-960x900.png`
    - `screenshots/05-paths-narrow-dark-960x900.png`
  - 录屏：`chat-file-paths.mp4`（H.264/yuv420p，1920×1080，25fps，24.48s，582,308 bytes，5 条中文字幕，MD5 见下）；原始 `raw/recording.webm`（VP9，35.80s）；时间线与 ffprobe 见 `raw/timeline.json`、`raw/video-timeline.json`、`raw/ffprobe.json`、`raw/captions.ass`。
  - MD5：`chat-file-paths.mp4` `eae99536ceb041bcab967517213c4908`；`raw/recording.webm` `2ed17b2bc701e5ad07d31888c487b995`；截图 `01`…`05` 分别为 `62d07c4274b70ea34cdc1823c3619abe`、`f2ece097746592ad176cabcf707e3c86`、`2824015e821987b9470c75807aa5f10f`、`a058c015e689fd6d0ab0fa5d15d1ea24`、`89c47e5136a1d7bbada42fbb2399e15d`。
  - 本次合并后已从最终代码树重新构建 Go runtime/bin bridge/renderer dist，并重跑全部验证与 Electron 截图/录屏；`raw/`、`screenshots/`、`chat-file-paths.mp4`、`raw/recording.webm` 均为合并后最终代码树产物。
  - DOM 汇总：`raw/electron-summary.json`（7 组行断言、截图清单、检查项）。

## 6. 已知限制 / 后续项

- **未加 hover 打开文件按钮**：当前 `ChatSessionPane` / `ChatTranscript` 没有现成的 open-file 回调，按任务要求不新增后端/路由，记录为 follow-up；行主交互保持展开/收起 diff。
- **Electron 中 rename/outside 行由隔离临时 `host.db` 注入**：真实 CLI 的 Write/Edit tool result 不产生 rename `oldPath`，为了覆盖 UI 规则在同一真实 session/turn 中追加了 DB 行；长路径绝对编辑与 ChatToolRow 路径均来自真实 CLI → bridge → host 链路。
- **历史回放 tool payload 为既有后端行为**：`hostdata.AppendItem` 对 `tool:*` item key 的 upsert 会用 `tool.completed` payload 覆盖 `tool.started` payload，历史回放时 `name/input` 可能丢失（本次未改后端）；因此 Electron 中 `ChatToolRow` 路径格式化在 live turn 验证，历史 fixture 中通过直接 `tool.started` payload 验证。建议后续修复 host 合并策略或在 history 读取时合并 tool payload。
- **窄宽度**：真实桌面应用 `body { min-width: 960px }`，Electron 窄宽度证据采用 960×900（最小支持宽度）；520px 断点由 Playwright fixture（`e2e/chat-file-paths.spec.ts`）覆盖，组件测量逻辑在真实 Chromium 中生效。
- **home 推断**：`~/` 仅识别 `/home/<user>`、`/Users/<user>`、`/root`、`C:/Users/<user>`；其它工作区外路径使用 `…/tail` 加 outside 标记。
- **目录省略宽度**：依赖真实布局（ResizeObserver + 等宽字体测量）；happy-dom 无布局，单元测试用 `maxDirectoryChars` 覆盖纯函数与 DOM 结构，真实布局由 Playwright 与 Electron 覆盖。
- **Group Chat root**：Group Chat 使用 `group.workspacePath` 作为显示 root；同机成员共享 room workspace 时路径可相对化，远程成员自有 workspace 的绝对路径不在该 root 下时按工作区外 `~/...`/`…/tail` + outside 标记显示（未新增按成员 workspace 的 root 查询）。

## 7. 证据文件

- `verification/chat-file-paths/raw/`: `test-go.txt`、`test-tsc.txt`、`test-vitest.txt`、`test-boundaries.txt`、`test-mobile-tsc.txt`、`test-mobile-vitest.txt`、`e2e.txt`、`e2e-results.json`、`git-diff-check.txt`、`electron-screenshots.txt`、`electron-record.txt`、`electron-encode.txt`、`electron-summary.json`、`recording.webm`、`timeline.json`、`video-timeline.json`、`captions.ass`、`ffprobe.json`、`e2e-paths.txt`。
- `verification/chat-file-paths/screenshots/`: 5 张 PNG + `manifest.json`。
- `verification/chat-file-paths/chat-file-paths.mp4`。
- 验证脚本：`scenario.mjs`、`screenshots.mjs`、`record.mjs`、`encode.mjs`；provider 场景扩展在 `verification/chat-ui/fake-provider.mjs`（additive：`file-paths`、`file-paths-tool`）。
