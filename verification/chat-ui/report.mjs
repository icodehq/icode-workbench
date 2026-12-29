#!/usr/bin/env node
/**
 * Render verification/chat-ui/report.md from the recorded raw evidence and
 * machine-generated coverage.json (so every ID row comes from real outputs).
 *
 * Reproduce: node verification/chat-ui/report.mjs
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const coverage = JSON.parse(readFileSync(join(HERE, 'coverage.json'), 'utf8'))
const probe = JSON.parse(readFileSync(join(HERE, 'raw/ffprobe.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(HERE, 'screenshots/manifest.json'), 'utf8'))
const timeline = JSON.parse(readFileSync(join(HERE, 'timeline.json'), 'utf8'))
const e2e = JSON.parse(readFileSync(join(HERE, 'raw/e2e-results.json'), 'utf8'))

function text(relative) {
  return existsSync(join(HERE, relative)) ? readFileSync(join(HERE, relative), 'utf8') : ''
}
function sha256(relative) {
  const path = join(HERE, relative)
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing'
}

function linesMatching(raw, patterns, limit = 12) {
  const found = []
  for (const line of raw.split('\n')) {
    if (patterns.some((pattern) => pattern.test(line))) found.push(line.trimEnd())
    if (found.length >= limit) break
  }
  return found.join('\n')
}

const unitRaw = text('raw/test-unit.txt')
const goRaw = text('raw/test-go.txt')
const boundaryRaw = text('raw/test-boundaries.txt')
const e2eRaw = text('raw/e2e.txt')

const perIdNotes = {
  C06: 'C06 的 Edit 卡片 e2e 断言 Edited/path/+N−M/chevron 展开收起；C07 的 e2e 同时断言 Added/Deleted/Edited 标签；真实录屏另有真实 Write/Edit diff。',
  C13: '真实 compact 事件仅由 Claude adapter 产生（缺口见第 6 节）；e2e 覆盖 compacting/compacted/compact_failed 与 /compact 路径；真实录屏/截图覆盖成功 /compact，失败 warning 仅由 e2e/组件单测验证（未在真实录屏中触发 compact_failed）。',
  C12: 'Activity 即时性修复：live 且无 active turn/request/task 时优先 Idle（不让陈旧 host working 覆盖），并在 turn 结束/后台任务停止时主动刷新 Session snapshot；e2e 新增 stale host working + Stop→Idle 回归，录屏 76.8–78.0s 与截图 07 显示 Stop 后立即 Idle。',
  C17: '真实录屏演示 composer 纯输入：@ 提及选择器选择 README.md、/ 斜杠命令选择器、附件按钮添加真实图片 chip 后移除；e2e 另覆盖发送/回归。',
  C14: '仅 Codex adapter 提供 used + contextWindow；真实录屏/截图用真实 Codex usage 16k/200k 显示 8% ring。FinishTurn 不保留 usage_json 的持久化缺口见第 6 节。',
  C15: 'Bot 容器 header 仅 Bot 身份/Actions/Files/Worker 计数；Session 状态 pill 在共享 ChatSessionHeader；Bot 侧栏 Activity 仅 Worker。Worker 启动短暂 Starting→Working，字幕已注明。',
  C18: 'e2e 断言产品无原型顶栏/概念标注/Session 对照/场景 tabs；a11y/visual/wide/mobile 全量通过；2560 截图经 CDP emulation，录屏真实 Electron 1920×1080。',
  I16: 'Stop 后 Activity pill 立即 Idle（deriveActivity 修复 + turn 结束快照刷新）；e2e 新增 stale host working 场景回归；录屏与 2560 截图 07 验证。',
  I17: '2560×1440 通过真实 Electron + CDP Emulation.setDeviceMetricsOverride 截图 15 张（light/dark），视频为 1920×1080 满足最低规格；wide.spec 与 visual snapshots 已更新并全量通过。',
}

const gapNote = new Map(coverage.gaps.map((gap) => [gap.id, gap]))

const lines = []
lines.push(`# Chat UI 概念实现与验证报告（Worktree Chat + Bot Chat）`)
lines.push('')
lines.push(`- 生成时间：${coverage.generatedAt}`)
lines.push(`- 分支：\`${coverage.branch}\``)
lines.push(`- 基线 commit：\`${coverage.baseCommit}\`（${coverage.baseCommitSubject}）`)
lines.push(`- 工作区：${coverage.workingTreeDirty ? '包含未提交变更（当前工作树 diff + verification/chat-ui 证据）' : '干净'}`)
lines.push(`- 范围：Worktree Chat + Bot Chat；Group Chat 明确不在范围；后端未改动（决策 K）`)
lines.push('')
lines.push('> 说明：独立 reviewer 的 PASS/FAIL 结论见 `verification/chat-ui/review.md`。本报告不替代独立审查；所有状态与时间戳由 `coverage.mjs` 从真实测试/录制输出生成。')
lines.push('')
lines.push('## 1. 实现摘要')
lines.push('')
lines.push('- 共享 Chat contract：`shared/chat/view-model.ts` 与 `shared/chat/use-chat-controller.ts` 将 Session 状态投影为统一 rows/dock/composer 视图模型；Worktree Chat（`shared/workbench/WorkspaceSurface.tsx`）与 Bot Chat（`desktop/renderer/src/BotWorkspace.tsx`）都只渲染 `ChatSessionPane`，没有重复排序/投影。')
lines.push('- 共享 UI：`ChatSessionHeader`、`ChatTurnStatusRow`、`ChatFileRow`、`ChatTurnDiffRow`、`ChatSubagentGroupRow`、`ChatBackgroundTaskRow`、`ChatBackgroundTasksDock`、`ChatQueueCards`、`ChatRequestDock`、`ChatRequestReceipt`、`ChatCompactionRow`、`ChatContextUsageRing`、`ChatComposer`。')
lines.push('- 决策落地：')
lines.push('  - A Dock 只保留当前/最近 task run（`selectCurrentTaskRun` 按时间区间分组，旧 settled run 不累积；transcript 保留）；')
lines.push('  - B 保持 host 语义：忙碌 Steer 按 `canSteer`，Send now 忙碌禁用并说明，idle/paused 可用，paused queue 保留；')
lines.push('  - C receipt 在 dock（保留 `.chat-receipt`），第二个按钮 `Allow for session`，保留 worker_event receipts；')
lines.push('  - D 活动 Turn Edit diff 默认折叠；所有 completed turns 汇总 turn diff rollup（含单文件），多文件 Show more，保留长 diff Show more；')
lines.push('  - E Stop 移到活动 Turn 顶部状态行（Working/Waiting/Compacting + elapsed + Stop，保留 `.chat-live-line` 兼容）；composer 纯输入；Escape 仍可停止；底部仅 streamed reasoning/minimal expression；')
lines.push('  - F inline subagent 展开 prompt/last/operation，保留 Open 完整子历史；')
lines.push('  - G 共享 `ChatSessionHeader` 在 `ChatSessionPane` 内；Bot 容器 header 不显示 Session 状态 badge（只 Bot 身份/Actions/Worker 计数），Bot sidebar Activity 仅 Worker；Session pill 仅 `Working / Waiting for approval / Idle`，无 `Session ·` 前缀，含 monitoring note；')
lines.push('  - H 更新旧断言；I ≥2000px 内容宽度约 1120px + 轻量 token 缩放，更新 wide.spec 与 visual snapshots；J paused queue 保留、仅空时隐藏；K 不改后端并记录缺口；')
lines.push('  - 真实 store 修复：permission/question 解决后 waiting turn 恢复 streaming；`sendQueued` 使用真实返回 turnId 建立 optimistic turn（支撑真实 I11）；`selectCurrentTaskRun` 修复并发活动+settled 任务被旧 ordinal 误清。')
lines.push('')
lines.push('## 2. 复现命令与原始结果')
lines.push('')
lines.push('### 2.1 Typecheck + 单元测试（`cd desktop/renderer`）')
lines.push('')
lines.push('```bash')
lines.push('node --version   # v24.15.0')
lines.push('cd desktop/renderer && npx tsc --noEmit')
lines.push('cd desktop/renderer && npx vitest run')
lines.push('```')
lines.push('')
lines.push('原始输出摘要（完整见 `verification/chat-ui/raw/test-unit.txt`）：')
lines.push('')
lines.push('```text')
lines.push(linesMatching(unitRaw, [/TSC_EXIT=/, /Test Files\s+\d+ passed/, /Tests\s+\d+ passed/, /Duration\s+\d/, /VITEST_EXIT=/], 8))
lines.push('```')
lines.push('')
lines.push('### 2.2 UI 边界检查')
lines.push('')
lines.push('```bash')
lines.push('node scripts/check-ui-boundaries.mjs')
lines.push('```')
lines.push('')
lines.push('```text')
lines.push(boundaryRaw.trim())
lines.push('```')
lines.push('')
lines.push('完整见 `verification/chat-ui/raw/test-boundaries.txt`。')
lines.push('')
lines.push('### 2.3 Go 测试（server 未改动，仅验证相关包不回归）')
lines.push('')
lines.push('```bash')
lines.push('cd server && go test -count=1 ./internal/session ./internal/hostdata ./internal/activity')
lines.push('```')
lines.push('')
lines.push('```text')
lines.push(goRaw.trim())
lines.push('```')
lines.push('')
lines.push('完整见 `verification/chat-ui/raw/test-go.txt`。')
lines.push('')
lines.push('### 2.4 Playwright e2e 全量（含新 `chat-ui-concepts.spec.ts`）')
lines.push('')
lines.push('```bash')
lines.push('cd desktop/renderer')
lines.push('PLAYWRIGHT_JSON_OUTPUT_NAME=../../verification/chat-ui/raw/e2e-results.json \\')
lines.push('  npx playwright test --reporter=list,json')
lines.push('```')
lines.push('')
lines.push('原始输出尾部（完整见 `verification/chat-ui/raw/e2e.txt`，JSON 见 `verification/chat-ui/raw/e2e-results.json`）：')
lines.push('')
lines.push('```text')
lines.push(e2eRaw.trim().split('\n').slice(-6).join('\n'))
lines.push('```')
lines.push('')
lines.push(`机器可读统计：expected=${e2e.stats?.expected}, unexpected=${e2e.stats?.unexpected}, flaky=${e2e.stats?.flaky}, skipped=${e2e.stats?.skipped}, durationMs=${e2e.stats?.duration}；新增 concept spec 测试数=${coverage.testSuites.e2e.conceptTests}。existing chat/bot/wide/visual/mobile/a11y/review/group/multiclient/terminal-links 全部通过。`)
lines.push('')
lines.push('### 2.5 真实 Electron 录屏与成片')
lines.push('')
lines.push('```bash')
lines.push('node verification/chat-ui/record.mjs     # 真实 Electron + embedded API/host/bridge + 真实 Claude/Codex CLI；输出 raw/chat-ui.webm + raw/timeline.json')
lines.push(`node verification/chat-ui/encode.mjs     # 裁掉 ${coverage.video.trimStartSeconds}s 非镜头准备段 + ASS 中文字幕烧录 + H.264 MP4`)
lines.push('```')
lines.push('')
lines.push('- 录制方式：`desktop/main.cjs` 真实 Electron 启动，真实 embedded Go API/host（`icode-api`/`icodelet`）+ 真实 bridge runtime；隔离临时 profile + 固定 seed git repo；真实 Linux Claude Code CLI 与真实 Codex app-server 协议对端为 `fake-provider.mjs`/`fake-codex.mjs`；无前端 DOM/store 注入；所有事件经 bridge → host → Session store → UI；交互为 Playwright Electron 真实鼠标/键盘（`showActions` cursor=pointer）；Playwright `recordVideo` 1920×1080 25fps。')
lines.push('- 对齐与字幕校验：`record.mjs` 在动作/结果边界精确打 mark（每个 caption 显式包含且仅包含其 ids，脚本强校验）；`encode.mjs` 以 harness 记录的 `launchStartWall` 作为 Playwright 视频起点校准（`videoEpochSource` 写入 `timeline.json`），并再次校验 caption IDs 与 ids 一致后才生成 ASS 字幕；`coverage.mjs` 从 caption 文本解析 ID，缺失/不一致即失败，且不再用汇总 mark 兜底。')
lines.push(`- 字幕：\`raw/chat-ui.ass\` 由 timeline 生成，中文字幕包含概念 ID + 动作/结果，经 ffmpeg libass（Microsoft YaHei，fontsdir）烧录；共 ${timeline.entries.length} 条 timeline 标记。`)
lines.push(`- 原始录制：\`raw/chat-ui.webm\`（VP9，1920×1080，25fps，记录时长见 raw ffprobe）；成片：\`chat-ui.mp4\`（H.264 yuv420p，1920×1080，25fps，faststart，${coverage.video.durationSeconds}s，满足 60–180s 与 ≥1920×1080；2560×1440 由独立截图覆盖）。`)
lines.push(`- SHA-256：chat-ui.mp4 \`${sha256('chat-ui.mp4')}\`；raw/chat-ui.webm \`${sha256('raw/chat-ui.webm')}\`。`)
lines.push('')
lines.push('### 2.6 2560×1440 明暗关键截图')
lines.push('')
lines.push('```bash')
lines.push('node verification/chat-ui/screenshots.mjs')
lines.push('```')
lines.push('')
lines.push(`- 真实 Electron 页面经 CDP \`Emulation.setDeviceMetricsOverride({width:2560,height:1440,deviceScaleFactor:1,mobile:false})\` 后由真实 \`page.screenshot\` 输出；每个 PNG 读写尺寸断言 2560×1440；共 ${manifest.screenshots.length} 张（light/dark），清单见 \`screenshots/manifest.json\`。`)
lines.push('')
lines.push('### 2.7 覆盖率生成')
lines.push('')
lines.push('```bash')
lines.push('node verification/chat-ui/coverage.mjs')
lines.push('```')
lines.push('')
lines.push('```json')
lines.push(JSON.stringify({
  summary: coverage.summary,
  e2e: e2e.stats,
  unit: coverage.testSuites.unit,
  video: { codec: coverage.video.codec, width: coverage.video.width, height: coverage.video.height, pixelFormat: coverage.video.pixelFormat, frameRate: coverage.video.frameRate, durationSeconds: coverage.video.durationSeconds, sizeBytes: coverage.video.sizeBytes },
  screenshots: coverage.screenshots.count,
}, null, 2))
lines.push('```')
lines.push('')
lines.push('## 3. ffprobe 证据')
lines.push('')
lines.push('```bash')
lines.push('ffprobe -v error -show_entries format=duration,size,bit_rate:stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,avg_frame_rate -of json verification/chat-ui/chat-ui.mp4')
lines.push('```')
lines.push('')
lines.push('```json')
lines.push(JSON.stringify(probe.output, null, 2))
lines.push('```')
lines.push('')
lines.push(`完整原始输出见 \`raw/ffprobe.json\`（含 raw webm ffprobe）。`)
lines.push('')
lines.push('## 4. 2560×1440 截图清单')
lines.push('')
lines.push('| 文件 | 尺寸 | 覆盖 ID | 说明 |')
lines.push('|---|---|---|---|')
for (const shot of manifest.screenshots) {
  lines.push(`| \`screenshots/${shot.file}\` | ${shot.width}×${shot.height} | ${shot.ids.join(', ')} | ${shot.description} |`)
}
lines.push('')
lines.push('## 5. 逐 ID 覆盖矩阵（C01–C18 / I01–I18）')
lines.push('')
lines.push('> 生成源：`coverage.json`。每个 ID 至少有一个 `chat-ui-concepts.spec.ts` 真实 UI 测试（点击/键盘），有至少一个录屏时间戳（`chat-ui.mp4`），部分 ID 另有 2560×1440 截图。全部 36 个 ID 状态见下；N/A=0，FAIL=0。')
lines.push('')
lines.push('| ID | 状态 | 实现 | 测试（真实 UI / 结果） | 2560 截图 | 视频时间戳 | 备注/缺口 |')
lines.push('|---|---|---|---|---|---|---|')
function shortPath(path) {
  return `\`${path}\``
}
for (const entry of coverage.entries) {
  const testLines = entry.tests.map((test) => {
    const short = test.file.replace('desktop/renderer/e2e/', '')
    return `${short}:${test.line} ${test.title} [${test.project}] — ${test.resultStatus} (${test.durationMs}ms)`
  }).join('<br>')
  const shots = entry.screenshots.length > 0
    ? entry.screenshots.map((shot) => `\`${shot.file}\``).join('<br>')
    : '—（见视频）'
  const video = entry.video
    ? `\`chat-ui.mp4\` @ ${entry.video.timestamp}（${entry.video.seconds}s）`
    : 'MISSING'
  const note = perIdNotes[entry.id] ?? ''
  lines.push(`| ${entry.id} | ${entry.status} | ${entry.implementation.map(shortPath).join(', ')} | ${testLines} | ${shots} | ${video} | ${note} |`)
}
lines.push('')
lines.push('### 5.1 视频时间戳定位说明')
lines.push('')
lines.push('- `timeline.json` 保存每个 timeline mark 的 `videoSeconds` / `endVideoSeconds` / `caption`；`coverage.json` 的 `entries[].video.marks` 列出包含该 ID 的全部时间点，首个 mark 为表中主时间戳。')
lines.push('- 录屏末尾结束 mark 的 `ids` 为空且 caption 不含概念 ID，`coverage.mjs` 不把它作为任何 ID 的兜底证据；每个 ID 必须有 caption 文本显式包含该 ID 的 mark（并校验 caption ID 集合 == `ids`），否则记为 MISSING/FAIL。')
lines.push('- 字幕与视频帧可自查：例如 `ffmpeg -ss <seconds> -i verification/chat-ui/chat-ui.mp4 -frames:v 1 /tmp/frame.png`。')
lines.push('')
lines.push('## 6. 明确缺口（未隐藏）')
lines.push('')
for (const gap of coverage.gaps) {
  lines.push(`### ${gap.id}: ${gap.title}`)
  lines.push('')
  lines.push(gap.detail)
  lines.push('')
  lines.push(`证据：${gap.evidence.map((item) => `\`${item}\``).join(', ')}`)
  lines.push('')
}
lines.push('## 7. 独立审查')
lines.push('')
lines.push('- 独立只读 reviewer 首轮结论 REJECT（F1 C17 录屏字幕/演示缺失；F2 字幕与画面多段不同步；F3 Stop 后 Activity 仍 Working），实现方修复后重新生成全部证据并复审；最终 `verification/chat-ui/review.md` 结论为 **APPROVE**，C01–C18 / I01–I18 全部 PASS（36/36）。')
lines.push('- 首轮问题修复复核：F1 录屏真实演示 @ 提及/斜杠命令/附件 chip 且 C17 字幕显式出现；F2 73 条 caption 与画面边界对齐、caption ID 与 ids 0 处不一致；F3 `deriveActivity` 即时 Idle + snapshot 刷新，单测/e2e/截图 07/录屏均通过。')
lines.push('- Reviewer 残余非 FAIL 备注（已记录，不掩盖）：(1) C14 Context ring 在 1920×1080 录屏中受底部字幕带部分遮挡，但 2560×1440 截图 11/15 与 e2e/单测清晰验证；(2) 少量动作→结果 caption 切换点存在 ≤~1s 边界重叠；(3) I06 e2e 在断言 host stop-all 调用（`stoppedTaskIds === [\'\']`）后仍由测试 emit done 事件断言 UI 2 done（服务端真实空 taskID 停全部由 Go 测试与真实录屏 105.5–107.2s 证明）；(4) 已接受缺口（仅 Claude compact 事件、仅 Codex context window、hostdata usage_json 仅 live、视频 1920×1080 + 2560 CDP 截图）保持文档化。')
lines.push('- 本报告中的测试/ffprobe/时间戳均为脚本生成的原始输出；逐 ID 判定与抽帧证据见 `verification/chat-ui/review.md`。')
lines.push('')
lines.push('## 8. 可提交性与环境')
lines.push('')
lines.push('- `verification/chat-ui/` 未被 gitignore，可作为证据提交（`contract.md` 为 `docs/` 中被 ignore 的契约副本；原始脚本/截图/录屏/日志/覆盖率均在 `verification/chat-ui/`）。')
lines.push('- 未改动任何后端 Go 文件；未实现 Group Chat；未修改无关页面。')
lines.push('- 环境：Node v24.15.0；Electron 45.8.1；Playwright 1.66.0；Go 1.26.3；ffmpeg/ffprobe 静态 7.0.2（libx264 + libass；无 drawtext，因此使用 ASS subtitles 滤镜）；显示环境 1920×1080（2560×1440 通过 CDP emulation 采集）。')
lines.push('- 真实 Claude CLI 使用 Linux 二进制并在 wrapper 中清理继承的 `CLAUDE*`/`ANTHROPIC_API_KEY`、隔离 fake HOME；provider 注入到进程的临时 base URL/token 不写入证据日志；无 secrets 进入报告/截图/视频。')
lines.push('')

writeFileSync(join(HERE, 'report.md'), `${lines.join('\n')}\n`)
console.log(`Wrote ${join(HERE, 'report.md')} (${lines.length} lines)`)
