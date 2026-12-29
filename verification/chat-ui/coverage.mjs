#!/usr/bin/env node
/**
 * Generate machine-readable per-ID coverage from real outputs:
 * Playwright JSON results (raw/e2e-results.json), unit/typecheck/Go/boundary
 * logs, the screenshot manifest, the encoded video timeline and ffprobe data.
 *
 * Reproduce: node verification/chat-ui/coverage.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '..', '..')
const RAW = join(HERE, 'raw')

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function readText(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim()
  } catch {
    return ''
  }
}

const CONCEPT_IDS = [
  ...Array.from({ length: 18 }, (_, index) => `C${String(index + 1).padStart(2, '0')}`),
  ...Array.from({ length: 18 }, (_, index) => `I${String(index + 1).padStart(2, '0')}`),
]

const IMPLEMENTATION = {
  C01: ['shared/chat/view-model.ts', 'shared/chat/use-chat-controller.ts', 'shared/session/chat/ChatSessionPane.tsx'],
  C02: ['shared/session/chat/ChatSessionHeader.tsx', 'shared/chat/view-model.ts', 'desktop/renderer/src/BotWorkspace.tsx', 'shared/workbench/WorkspaceSurface.tsx'],
  C03: ['shared/chat/view-model.ts', 'shared/session/chat/transcript/rows/ChatTurnStatusRow.tsx', 'shared/session/chat/ChatSessionPane.tsx'],
  C04: ['shared/session/chat/transcript/ChatTranscript.tsx', 'shared/session/chat/ChatDisclosure.tsx'],
  C05: ['shared/chat/projection.ts', 'shared/session/chat/transcript/ChatRowView.tsx'],
  C06: ['shared/session/chat/transcript/rows/ChatFileRow.tsx', 'shared/chat/edit-diff.ts', 'shared/session/chat/transcript/tools/DiffBlock.tsx'],
  C07: ['shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx', 'shared/chat/view-model.ts'],
  C08: ['shared/session/chat/work/ChatSubagentGroupRow.tsx', 'shared/chat/projection.ts'],
  C09: ['shared/session/chat/work/ChatBackgroundTaskRow.tsx', 'shared/session/chat/work/ChatBackgroundTasksDock.tsx', 'shared/chat/view-model.ts'],
  C10: ['shared/session/chat/queue/ChatQueueCards.tsx', 'shared/chat/view-model.ts', 'shared/chat/store.ts'],
  C11: ['shared/session/chat/dock/ChatRequestDock.tsx', 'shared/session/chat/dock/ChatRequestReceipt.tsx', 'shared/chat/store.ts'],
  C12: ['shared/chat/view-model.ts', 'shared/session/chat/ChatSessionHeader.tsx'],
  C13: ['shared/session/chat/transcript/rows/ChatCompactionRow.tsx', 'shared/chat/projection.ts', 'shared/chat/view-model.ts', 'shared/chat/store.ts'],
  C14: ['shared/session/chat/composer/ChatContextUsageRing.tsx', 'shared/session/chat/composer/ChatComposer.tsx', 'shared/chat/view-model.ts'],
  C15: ['desktop/renderer/src/BotWorkspace.tsx', 'desktop/renderer/src/bot/BotWorkerStrip.tsx', 'shared/session/chat/ChatSessionPane.tsx'],
  C16: ['shared/workbench/WorkspaceSurface.tsx', 'shared/session/chat/ChatSessionPane.tsx'],
  C17: ['shared/session/chat/composer/ChatComposer.tsx', 'shared/chat/store.ts', 'shared/session/chat/chat.css'],
  C18: ['shared/session/chat/chat.css', 'desktop/renderer/e2e/visual.spec.ts-snapshots', 'desktop/renderer/e2e/wide.spec.ts-snapshots'],
  I01: ['shared/session/chat/ChatDisclosure.tsx', 'shared/chat/projection.ts'],
  I02: ['shared/session/chat/transcript/rows/ChatFileRow.tsx', 'shared/chat/edit-diff.ts'],
  I03: ['shared/session/chat/transcript/rows/ChatTurnDiffRow.tsx', 'shared/chat/view-model.ts'],
  I04: ['shared/session/chat/work/ChatSubagentGroupRow.tsx'],
  I05: ['shared/session/chat/work/ChatBackgroundTaskRow.tsx', 'shared/session/chat/work/ChatBackgroundTasksDock.tsx'],
  I06: ['shared/session/chat/work/ChatBackgroundTasksDock.tsx'],
  I07: ['shared/session/chat/dock/ChatRequestDock.tsx', 'shared/chat/store.ts'],
  I08: ['shared/session/chat/dock/ChatRequestDock.tsx', 'shared/chat/store.ts'],
  I09: ['shared/session/chat/dock/ChatRequestDock.tsx', 'shared/session/chat/dock/ChatRequestReceipt.tsx', 'shared/chat/store.ts'],
  I10: ['shared/session/chat/queue/ChatQueueCards.tsx', 'shared/chat/store.ts'],
  I11: ['shared/session/chat/queue/ChatQueueCards.tsx', 'shared/chat/store.ts'],
  I12: ['shared/session/chat/queue/ChatQueueCards.tsx', 'shared/chat/store.ts'],
  I13: ['shared/session/chat/composer/ChatComposer.tsx', 'shared/chat/store.ts'],
  I14: ['desktop/renderer/src/BotWorkspace.tsx', 'shared/session/chat/ChatSessionPane.tsx', 'shared/workbench/WorkspaceSurface.tsx'],
  I15: ['desktop/renderer/src/BotWorkspace.tsx', 'desktop/renderer/src/bot/BotWorkerStrip.tsx', 'shared/bot/worker-status.ts'],
  I16: ['shared/chat/view-model.ts', 'shared/session/chat/ChatSessionHeader.tsx'],
  I17: ['shared/session/chat/chat.css', 'desktop/renderer/e2e/wide.spec.ts'],
  I18: ['shared/session/chat/transcript/rows/ChatCompactionRow.tsx', 'shared/chat/view-model.ts', 'shared/chat/store.ts'],
}

// ---------------------------------------------------------------------------
// Playwright concept tests (per-ID real UI interactions).
// ---------------------------------------------------------------------------
const e2eResults = readJson(join(RAW, 'e2e-results.json'))
function collectSpecs(suite, out = []) {
  for (const spec of suite.specs ?? []) out.push(spec)
  for (const child of suite.suites ?? []) collectSpecs(child, out)
  return out
}
const specs = (e2eResults.suites ?? []).flatMap((suite) => collectSpecs(suite))
const conceptTests = specs.filter((spec) => (spec.file ?? '').includes('chat-ui-concepts'))

const testsById = new Map(CONCEPT_IDS.map((id) => [id, []]))
for (const spec of conceptTests) {
  const ids = [...String(spec.title ?? '').matchAll(/\[([CI]\d\d)\]/g)].map((match) => match[1])
  const tests = spec.tests ?? []
  const results = tests.flatMap((test) => test.results ?? [])
  const last = results[results.length - 1] ?? {}
  const statuses = results.map((result) => result.status)
  const status = statuses.length === 0
    ? 'MISSING'
    : statuses.every((entry) => entry === 'passed') ? 'PASS' : 'FAIL'
  const entry = {
    title: spec.title,
    file: `desktop/renderer/e2e/${spec.file ?? 'chat-ui-concepts.spec.ts'}`,
    line: spec.line,
    column: spec.column,
    project: tests[0]?.projectName ?? 'desktop',
    expectedStatus: tests[0]?.expectedStatus,
    status,
    resultStatus: last.status ?? 'unknown',
    durationMs: results.reduce((sum, result) => sum + (Number(result.duration) || 0), 0),
  }
  for (const id of ids) {
    if (testsById.has(id)) testsById.get(id).push(entry)
  }
}

// ---------------------------------------------------------------------------
// Screenshots, timeline, ffprobe.
// ---------------------------------------------------------------------------
const manifest = readJson(join(HERE, 'screenshots', 'manifest.json'))
const timeline = readJson(join(HERE, 'timeline.json'))
const probe = readJson(join(RAW, 'ffprobe.json'))
const outputStream = (probe.output?.streams ?? []).find((stream) => stream.codec_type === 'video') ?? {}

const screenshotsById = new Map(CONCEPT_IDS.map((id) => [id, []]))
for (const shot of manifest.screenshots ?? []) {
  for (const id of shot.ids ?? []) {
    if (screenshotsById.has(id)) {
      screenshotsById.get(id).push({
        file: `screenshots/${shot.file}`,
        width: shot.width,
        height: shot.height,
        description: shot.description,
      })
    }
  }
}

function captionIds(caption) {
  return [...new Set([...String(caption ?? '').matchAll(/\b([CI]\d\d)\b/g)].map((match) => match[1]))].sort()
}
const marksById = new Map(CONCEPT_IDS.map((id) => [id, []]))
const captionIdMismatches = []
for (const [index, entry] of (timeline.entries ?? []).entries()) {
  const inCaption = captionIds(entry.caption)
  const declared = [...new Set(entry.ids ?? [])].sort()
  if (inCaption.join(',') !== declared.join(',')) {
    captionIdMismatches.push({ index, caption: entry.caption, declared, inCaption })
    continue
  }
  // Only labelled marks (explicit caption IDs) count as per-ID video evidence.
  if (inCaption.length === 0) continue
  for (const id of inCaption) {
    if (marksById.has(id)) {
      marksById.get(id).push({
        videoSeconds: entry.videoSeconds,
        endVideoSeconds: entry.endVideoSeconds,
        caption: entry.caption,
        captionIds: inCaption,
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Test suite summary logs.
// ---------------------------------------------------------------------------
function parseUnitLog() {
  const text = readText(join(RAW, 'test-unit.txt'))
  const files = text.match(/Test Files\s+(\d+) passed \((\d+)\)/)?.slice(1).map(Number)
  const tests = text.match(/Tests\s+(\d+) passed \((\d+)\)/)?.slice(1).map(Number)
  const tscExit = text.match(/TSC_EXIT=(\d+)/)?.[1]
  const vitestExit = text.match(/VITEST_EXIT=(\d+)/)?.[1]
  return {
    log: 'raw/test-unit.txt',
    typecheckExit: tscExit === undefined ? null : Number(tscExit),
    vitestExit: vitestExit === undefined ? null : Number(vitestExit),
    testFilesPassed: files?.[0] ?? null,
    testFilesTotal: files?.[1] ?? null,
    testsPassed: tests?.[0] ?? null,
    testsTotal: tests?.[1] ?? null,
  }
}
const boundaryText = readText(join(RAW, 'test-boundaries.txt'))
const goText = readText(join(RAW, 'test-go.txt'))
const e2eText = readText(join(RAW, 'e2e.txt'))

const suiteSummary = {
  unit: parseUnitLog(),
  boundaries: {
    log: 'raw/test-boundaries.txt',
    output: boundaryText.trim().replace(/^BOUNDARIES_EXIT=\d+\s*$/m, '').trim(),
    exit: Number(boundaryText.match(/BOUNDARIES_EXIT=(\d+)/)?.[1] ?? -1),
  },
  go: {
    log: 'raw/test-go.txt',
    output: goText.trim(),
    exit: Number(goText.match(/GO_EXIT=(\d+)/)?.[1] ?? -1),
  },
  e2e: {
    log: 'raw/e2e.txt',
    results: 'raw/e2e-results.json',
    stats: e2eResults.stats ?? {},
    listTail: e2eText.trim().split('\n').slice(-3).join('\n'),
    conceptTests: conceptTests.length,
  },
}

// ---------------------------------------------------------------------------
// Per-ID coverage.
// ---------------------------------------------------------------------------
const entries = CONCEPT_IDS.map((id) => {
  const tests = testsById.get(id) ?? []
  const failing = tests.filter((test) => test.status !== 'PASS')
  const marks = marksById.get(id) ?? []
  const captionVerified = marks.length > 0 && marks.every((mark) => mark.captionIds.includes(id))
  const status = tests.length === 0 || marks.length === 0 || !captionVerified
    ? (failing.length > 0 ? 'FAIL' : 'MISSING')
    : failing.length === 0 ? 'PASS' : 'FAIL'
  const firstMark = marks.length > 0
    ? marks.reduce((earliest, mark) => (mark.videoSeconds < earliest.videoSeconds ? mark : earliest), marks[0])
    : null
  return {
    id,
    kind: id.startsWith('C') ? 'concept' : 'interaction',
    status,
    implementation: IMPLEMENTATION[id] ?? [],
    tests,
    captionVerified,
    videoMarkCount: marks.length,
    screenshotCount: (screenshotsById.get(id) ?? []).length,
    screenshots: (screenshotsById.get(id) ?? []).map((shot) => shot.file),
    video: firstMark === null ? null : {
      file: timeline.video,
      seconds: firstMark.videoSeconds,
      timestamp: `${Math.floor(firstMark.videoSeconds / 60)}:${String(Math.floor(firstMark.videoSeconds % 60)).padStart(2, '0')}`,
      caption: firstMark.caption,
      marks,
    },
  }
})

const gaps = [
  {
    id: 'compact-producer',
    title: 'Compact events only come from the Claude adapter',
    detail:
      'In the current runtime, context.compacting / context.compacted / context.compact_failed events are emitted only by the Claude adapter. Other harnesses do not emit them, so the live Compacting state and ChatCompactionRow are exercised with the real Claude CLI (/compact -> real summarization request -> real tokens). No backend changes were made (decision K).',
    evidence: ['raw/e2e-results.json (C13/I18)', 'chat-ui.mp4 (C13/I18)', 'screenshots/09-worktree-compacting-light.png', 'screenshots/10-worktree-compacted-light.png'],
  },
  {
    id: 'context-window-producer',
    title: 'Context window usage is only parseable from the Codex adapter',
    detail:
      'Only the Codex usage event currently provides both used tokens and a model context window (thread/tokenUsage/updated -> usage.updated). Other harnesses (including the Claude adapter) provide no context window data; the composer ring is therefore not rendered for them and no number is hardcoded. C14 is exercised with the real Codex CLI fake app-server emitting last.totalTokens=16000 / modelContextWindow=200000 (8%).',
    evidence: ['raw/e2e-results.json (C14)', 'chat-ui.mp4 (C14)', 'screenshots/11-codex-context-ring-light.png', 'screenshots/15-codex-context-ring-dark.png'],
  },
  {
    id: 'usage-persistence',
    title: 'Hostdata FinishTurn overwrites usage_json, so Codex usage is live-only',
    detail:
      'Discovered during the real Electron recording: hostdata.FinishTurn writes an empty usage value from finishChatTurn, so usage_json is not retained after the turn completes/reloads. The Context usage ring is verified live from real Codex usage in the same view (video + screenshots), but reload/history persistence of the ring is not verified. Backend was intentionally not modified (decision K).',
    evidence: ['chat-ui.mp4 (C14)', 'screenshots/11-codex-context-ring-light.png'],
  },
  {
    id: 'video-resolution',
    title: 'Recording is 1920x1080; 2560x1440 evidence is screenshot-based',
    detail:
      'The environment display/Electron window is 1920x1080, so the real Electron recording (Playwright recordVideo, real mouse/keyboard) is 1920x1080 MP4 H.264, meeting the >=1920x1080 minimum. The preferred 2560x1440 size is covered by real Electron screenshots captured after CDP Emulation.setDeviceMetricsOverride({width:2560,height:1440}) with real page.screenshot and asserted PNG dimensions (15 files, light+dark).',
    evidence: ['raw/ffprobe.json', 'screenshots/manifest.json'],
  },
  {
    id: 'group-chat',
    title: 'Group Chat is explicitly out of scope',
    detail: 'Per the task, Group Chat was not changed or included in this Chat UI concept verification.',
    evidence: ['verification/chat-ui/contract.md'],
  },
  {
    id: 'worker-lifecycle-caption',
    title: 'Worker strip briefly shows Starting before Working',
    detail:
      'A real dispatched worker Session launches asynchronously; the Worker strip shows Fix login (Starting -> Working). The video subtitle for C15/I15 records that transition; C15/I15 screenshots capture the Working state.',
    evidence: ['chat-ui.mp4 (C15/I15)', 'screenshots/12-bot-container-light.png'],
  },
]

const summary = {
  total: entries.length,
  pass: entries.filter((entry) => entry.status === 'PASS').length,
  fail: entries.filter((entry) => entry.status === 'FAIL').length,
  missing: entries.filter((entry) => entry.status === 'MISSING').length,
}

const coverage = {
  generatedAt: new Date().toISOString(),
  branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
  baseCommit: git(['rev-parse', 'HEAD']),
  baseCommitSubject: git(['log', '-1', '--format=%s']),
  workingTreeDirty: git(['status', '--porcelain']) !== '',
  scope: {
    worktreeChat: true,
    botChat: true,
    groupChat: false,
    backendChanges: false,
  },
  summary,
  sources: {
    prototype: 'prototypes/session-chat.html',
    contract: 'verification/chat-ui/contract.md',
    acceptanceMatrix: 'verification/chat-ui/contract.md#6-验收矩阵实现与测试计划c01c18--i01i18',
    recordingScript: 'verification/chat-ui/record.mjs',
    fakeProvider: 'verification/chat-ui/fake-provider.mjs',
    fakeCodex: 'verification/chat-ui/fake-codex.mjs',
    harness: 'verification/chat-ui/harness.mjs',
    encodeScript: 'verification/chat-ui/encode.mjs',
    screenshotsScript: 'verification/chat-ui/screenshots.mjs',
    coverageScript: 'verification/chat-ui/coverage.mjs',
  },
  reproducibleCommands: [
    'node verification/chat-ui/record.mjs',
    'node verification/chat-ui/encode.mjs',
    'node verification/chat-ui/screenshots.mjs',
    'cd desktop/renderer && npx playwright test --reporter=list,json',
    'node verification/chat-ui/coverage.mjs',
  ],
  video: {
    file: timeline.video,
    rawFile: 'raw/chat-ui.webm',
    rawDurationSeconds: timeline.rawDurationSeconds,
    trimStartSeconds: timeline.trimStartSeconds,
    durationSeconds: timeline.outputDurationSeconds,
    subtitles: 'raw/chat-ui.ass',
    ffprobe: 'raw/ffprobe.json',
    codec: outputStream.codec_name ?? null,
    width: outputStream.width ?? null,
    height: outputStream.height ?? null,
    pixelFormat: outputStream.pix_fmt ?? null,
    frameRate: outputStream.r_frame_rate ?? null,
    sizeBytes: Number(probe.output?.format?.size ?? 0),
  },
  screenshots: {
    manifest: 'screenshots/manifest.json',
    count: manifest.screenshots?.length ?? 0,
    viewport: manifest.viewport,
    mode: manifest.mode,
  },
  validations: {
    captionIdMismatches,
    everyIdHasCaptionMark: entries.every((entry) => entry.captionVerified && entry.videoMarkCount > 0),
    summaryMarkIgnored: true,
  },
  testSuites: suiteSummary,
  entries: entries.map((entry) => {
    const shotDetails = new Map((manifest.screenshots ?? []).map((shot) => [`screenshots/${shot.file}`, shot]))
    return {
      ...entry,
      screenshots: entry.screenshots.map((file) => ({
        file,
        width: shotDetails.get(file)?.width ?? null,
        height: shotDetails.get(file)?.height ?? null,
        description: shotDetails.get(file)?.description ?? '',
      })),
    }
  }),
  gaps,
}

writeFileSync(join(HERE, 'coverage.json'), `${JSON.stringify(coverage, null, 2)}\n`)
console.log(JSON.stringify({
  summary,
  e2e: suiteSummary.e2e.stats,
  unit: suiteSummary.unit.testsPassed,
  video: { codec: coverage.video.codec, width: coverage.video.width, height: coverage.video.height, duration: coverage.video.durationSeconds },
  screenshots: coverage.screenshots.count,
  gaps: coverage.gaps.map((gap) => gap.id),
}, null, 2))
