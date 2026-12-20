import { describe, expect, it } from 'vitest'

import { deriveEditToolChanges, fileChangesFromEventPayload } from './edit-diff'

describe('deriveEditToolChanges', () => {
  it('builds a line diff from a Claude Edit call', () => {
    const changes = deriveEditToolChanges('Edit', {
      file_path: 'src/a.ts',
      old_string: 'one\ntwo\nthree',
      new_string: 'one\nTWO\nthree',
    })
    expect(changes).toEqual([{
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: ' one\n-two\n+TWO\n three',
      additions: 1,
      deletions: 1,
    }])
  })

  it('shows a created Write as additions and an updated Write as edited', () => {
    expect(deriveEditToolChanges(
      'Write',
      { file_path: 'src/new.ts', content: 'a\nb' },
      { resultText: 'File created successfully at: src/new.ts' },
    )).toEqual([{
      path: 'src/new.ts',
      changeKind: 'added',
      diff: '+a\n+b',
      additions: 2,
      deletions: 0,
    }])
    expect(deriveEditToolChanges(
      'Write',
      { filePath: 'src/old.ts', content: 'next' },
      { resultText: 'The file was updated' },
    )[0]).toMatchObject({ changeKind: 'edited', additions: 1, deletions: 0 })
  })

  it('combines MultiEdit snippets with a visible gap', () => {
    const changes = deriveEditToolChanges('MultiEdit', {
      file_path: 'src/a.ts',
      edits: [
        { old_string: 'a', new_string: 'A' },
        { old_string: 'b\nc', new_string: 'b\nC' },
      ],
    })
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ path: 'src/a.ts', additions: 2, deletions: 2 })
    expect(changes[0]?.diff).toBe('-a\n+A\n⋯\n b\n-c\n+C')
  })

  it('supports OpenCode edit and write input keys', () => {
    expect(deriveEditToolChanges('edit', {
      filePath: 'src/a.ts',
      oldString: 'before',
      newString: 'approved',
      replaceAll: false,
    })).toEqual([{
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: '-before\n+approved',
      additions: 1,
      deletions: 1,
    }])
    expect(deriveEditToolChanges('write', {
      filePath: 'src/b.ts',
      content: 'one\ntwo',
    })).toMatchObject([{ path: 'src/b.ts', additions: 2, diff: '+one\n+two' }])
  })

  it('supports Pi edit edits[] and write inputs', () => {
    expect(deriveEditToolChanges('edit', {
      path: 'src/a.ts',
      edits: [
        { oldText: 'a', newText: 'A' },
        { oldText: 'b', newText: 'B' },
      ],
    })).toEqual([{
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: '-a\n+A\n⋯\n-b\n+B',
      additions: 2,
      deletions: 2,
    }])
    expect(deriveEditToolChanges('write', {
      path: 'src/b.ts',
      content: 'one\ntwo',
    })).toMatchObject([{ path: 'src/b.ts', additions: 2, diff: '+one\n+two' }])
  })

  it('parses unified patch input', () => {
    const changes = deriveEditToolChanges('apply_patch', {
      patch: [
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,2 +1,2 @@',
        '-old',
        '+new',
        ' same',
        '--- /dev/null',
        '+++ b/src/new.ts',
        '@@ -0,0 +1,1 @@',
        '+created',
      ].join('\n'),
    })
    expect(changes).toEqual([
      {
        path: 'src/a.ts',
        changeKind: 'edited',
        diff: '@@ -1,2 +1,2 @@\n-old\n+new\n same',
        additions: 1,
        deletions: 1,
      },
      {
        path: 'src/new.ts',
        changeKind: 'added',
        diff: '@@ -0,0 +1,1 @@\n+created',
        additions: 1,
        deletions: 0,
      },
    ])
  })
})

describe('fileChangesFromEventPayload', () => {
  it('expands Codex multi-file changes', () => {
    const changes = fileChangesFromEventPayload({
      toolCallId: 'fc1',
      changes: [
        {
          path: 'C:\\w\\a.txt',
          kind: { type: 'update', move_path: null },
          diff: '@@ -1 +1 @@\n-Original A\n+Updated A\n',
        },
        { path: '/w/new.txt', kind: { type: 'add' }, diff: 'one\r\ntwo\r\n' },
        { path: '/w/old.txt', kind: { type: 'delete' }, diff: 'gone' },
        {
          path: '/w/from.txt',
          kind: { type: 'update', move_path: '/w/to.txt' },
          diff: '@@ -2 +2 @@\n-x\n+y\n',
        },
      ],
    })
    expect(changes).toEqual([
      {
        path: 'C:\\w\\a.txt',
        changeKind: 'edited',
        diff: '@@ -1 +1 @@\n-Original A\n+Updated A',
        additions: 1,
        deletions: 1,
      },
      {
        path: '/w/new.txt',
        changeKind: 'added',
        diff: '+one\n+two',
        additions: 2,
        deletions: 0,
      },
      {
        path: '/w/old.txt',
        changeKind: 'deleted',
        diff: '-gone',
        additions: 0,
        deletions: 1,
      },
      {
        path: '/w/to.txt',
        oldPath: '/w/from.txt',
        changeKind: 'renamed',
        diff: '@@ -2 +2 @@\n-x\n+y',
        additions: 1,
        deletions: 1,
      },
    ])
  })

  it('preserves explicit counts and supports path-only events', () => {
    expect(fileChangesFromEventPayload({
      path: 'CHANGELOG.md',
      diff: '--- a/CHANGELOG.md\n+++ b/CHANGELOG.md',
      additions: 12,
      deletions: 4,
      changeKind: 'edited',
    })).toEqual([{
      path: 'CHANGELOG.md',
      changeKind: 'edited',
      diff: '--- a/CHANGELOG.md\n+++ b/CHANGELOG.md',
      additions: 12,
      deletions: 4,
    }])
    expect(fileChangesFromEventPayload({ path: 'src/a.ts' })).toEqual([{
      path: 'src/a.ts',
      changeKind: 'edited',
      diff: '',
      additions: 0,
      deletions: 0,
    }])
  })
})
