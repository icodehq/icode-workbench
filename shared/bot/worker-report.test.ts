import { describe, expect, it } from 'vitest'
import { parseWorkerReportPrompt } from './worker-report'

describe('parseWorkerReportPrompt', () => {
  it('extracts metadata and the report from a completed worker wake', () => {
    const parsed = parseWorkerReportPrompt([
      '[Worker report]',
      'Worker: wrk_1 — Fix login',
      'Repo: host_1/iCode · branch icode/wt_1',
      'Worktree: /work/wt_1',
      'Status: completed',
      '',
      'Changed the redirect.',
      '',
      '```ts',
      'const ok = true',
      '```',
      '',
      'Use `$ICODE_CLI_COMMAND worker read wrk_1` for details, `$ICODE_CLI_COMMAND worker send wrk_1 --prompt "..."` to follow up, or `$ICODE_CLI_COMMAND worker stop wrk_1` to stop it.',
    ].join('\n'))
    expect(parsed).toEqual({
      workerId: 'wrk_1',
      title: 'Fix login',
      repo: 'host_1/iCode',
      branch: 'icode/wt_1',
      status: 'completed',
      report: 'Changed the redirect.\n\n```ts\nconst ok = true\n```',
    })
  })

  it('parses waiting and failed reports', () => {
    const waiting = parseWorkerReportPrompt([
      '[Worker needs input]',
      'Worker: wrk_2 — Review PR',
      'Repo: host_2/Project · branch icode/wt_2',
      'Worktree: /work/wt_2',
      'Status: waiting (permission)',
      '',
      'The worker is paused until a person responds in its session.',
    ].join('\n'))
    expect(waiting.status).toBe('waiting')
    expect(waiting.waitReason).toBe('permission')
    expect(waiting.report).toContain('paused until a person responds')

    const failed = parseWorkerReportPrompt([
      '[Worker report]',
      'Worker: wrk_3 — Broken build',
      'Repo: host_1/iCode · branch ?',
      'Worktree: /work/wt_3',
      'Status: failed',
      'Error: tests failed',
      '',
      'Partial progress.',
    ].join('\n'))
    expect(failed).toMatchObject({
      workerId: 'wrk_3', title: 'Broken build', status: 'failed', error: 'tests failed', branch: '',
      report: 'Partial progress.',
    })
  })

  it('falls back to a generic report when the prompt is not in wake format', () => {
    const parsed = parseWorkerReportPrompt('Something unexpected')
    expect(parsed.workerId).toBe('')
    expect(parsed.status).toBe('completed')
    expect(parsed.report).toBe('')
  })
  it('parses duration and changed-file stats from a completed report', () => {
    const parsed = parseWorkerReportPrompt([
      '[Worker report]',
      'Worker: wrk_4 — Fix login',
      'Repo: host_1/iCode · branch icode/wt_4',
      'Worktree: /work/wt_4',
      'Status: completed',
      'Duration: 8m 32s',
      'Changes: 2 files +86 -12',
      '',
      'Finished.',
    ].join('\n'))
    expect(parsed.durationMs).toBe(512000)
    expect(parsed.filesChanged).toBe(2)
    expect(parsed.additions).toBe(86)
    expect(parsed.deletions).toBe(12)
  })

})
