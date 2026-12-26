import { describe, expect, it } from 'vitest'
import { isBotFileMention, normalizeBotWorkspacePath } from './bot-files'

describe('normalizeBotWorkspacePath', () => {
  it('normalizes dot segments against the workspace root', () => {
    expect(normalizeBotWorkspacePath('notes/report.md')).toBe('notes/report.md')
    expect(normalizeBotWorkspacePath('./notes//report.md')).toBe('notes/report.md')
    expect(normalizeBotWorkspacePath('notes/../plan.md')).toBe('plan.md')
    expect(normalizeBotWorkspacePath('../plan.md', 'notes')).toBe('plan.md')
    expect(normalizeBotWorkspacePath('checklist.md', 'notes')).toBe('notes/checklist.md')
  })

  it('rejects escapes, absolute paths and Windows separators', () => {
    expect(normalizeBotWorkspacePath('../secret.md')).toBeNull()
    expect(normalizeBotWorkspacePath('notes/../../secret.md')).toBeNull()
    expect(normalizeBotWorkspacePath('/etc/passwd')).toBeNull()
    expect(normalizeBotWorkspacePath('C:/secret.md')).toBeNull()
    expect(normalizeBotWorkspacePath('notes\\report.md')).toBeNull()
    expect(normalizeBotWorkspacePath('')).toBeNull()
    expect(normalizeBotWorkspacePath('notes/\0bad')).toBeNull()
  })
})

describe('isBotFileMention', () => {
  it('accepts workspace-relative file paths with a slash and extension', () => {
    expect(isBotFileMention('notes/audit-pagination-rollout.md')).toBe(true)
    expect(isBotFileMention('research/china-private-enterprises-industry/report.md')).toBe(true)
    expect(isBotFileMention('docs/api/v1.2/guide.html')).toBe(true)
  })

  it('leaves commands, branches, bare filenames and URLs alone', () => {
    expect(isBotFileMention('pnpm test --filter session')).toBe(false)
    expect(isBotFileMention('icode/audit-pagination')).toBe(false)
    expect(isBotFileMention('plan.md')).toBe(false)
    expect(isBotFileMention('https://example.com/a.md')).toBe(false)
    expect(isBotFileMention('research/china-private-enterprises-industry/:')).toBe(false)
    expect(isBotFileMention('notes/../secret.md')).toBe(false)
    expect(isBotFileMention('/abs/path.md')).toBe(false)
    expect(isBotFileMention(' notes/report.md')).toBe(false)
  })
})
