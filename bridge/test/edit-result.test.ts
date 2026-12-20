import { describe, expect, it } from 'vitest'

import {
  claudeToolResultForBlock,
  fileChangesFromClaudeToolResult,
} from '../src/adapters/claude/edit-result'

describe('fileChangesFromClaudeToolResult', () => {
  it('renders a structured Edit patch with real hunk ranges', () => {
    expect(fileChangesFromClaudeToolResult({
      filePath: 'src/a.ts',
      structuredPatch: [{
        oldStart: 2,
        oldLines: 2,
        newStart: 2,
        newLines: 3,
        lines: [' keep', '-before', '+after', '+more'],
      }],
    })).toEqual([{
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: '@@ -2,2 +2,3 @@\n keep\n-before\n+after\n+more',
      additions: 2,
      deletions: 1,
    }])
  })

  it('falls back to written content for a created file and ignores staged output', () => {
    expect(fileChangesFromClaudeToolResult({
      type: 'create',
      filePath: 'src/new.ts',
      content: 'one\ntwo\n',
      structuredPatch: [],
    })).toEqual([{
      path: 'src/new.ts',
      changeKind: 'added',
      diff: '+one\n+two',
      additions: 2,
      deletions: 0,
    }])
    expect(fileChangesFromClaudeToolResult({
      filePath: 'src/a.ts',
      staged: true,
      structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }],
    })).toEqual([])
  })

  it('picks a per-block result only when the message carries one result', () => {
    const message = { tool_use_result: { filePath: 'src/a.ts' } }
    expect(claudeToolResultForBlock(message, 1, 0)).toEqual({ filePath: 'src/a.ts' })
    expect(claudeToolResultForBlock(message, 2, 0)).toBeUndefined()
    expect(claudeToolResultForBlock({ tool_use_result: [{ a: 1 }, { b: 2 }] }, 2, 1)).toEqual({ b: 2 })
  })
})
