import { describe, expect, it } from 'vitest'
import {
  isCloneableRemoteInput,
  isSshCloneInput,
  isValidCloneName,
  joinCloneDestination,
  suggestedCloneName,
} from '@shared/workbench/actions/clone-input'

describe('clone input helpers', () => {
  it('accepts the Electron URL allowlist', () => {
    for (const value of [
      'https://github.com/org/repo.git',
      'http://example.com/repo',
      'ssh://git@example.com/org/repo.git',
      'git@github.com:org/repo.git',
      'git+ssh://git@example.com/repo',
      'file:///tmp/repo.git',
      '/home/u/repo',
      'C:\\src\\repo',
      '\\\\server\\share\\repo',
    ]) {
      expect(isCloneableRemoteInput(value), value).toBe(true)
    }
  })

  it('rejects unsafe or unknown inputs', () => {
    for (const value of [
      '',
      ' repo',
      '-repo',
      'ftp://example.com/repo',
      'ext::sh -c bad',
      'https://',
      'https://example.com/***',
      'https://example.com/%2A%2A%2A',
      'https://example.com/\nrepo',
    ]) {
      expect(isCloneableRemoteInput(value), value).toBe(false)
    }
  })

  it('infers a clone name from every input shape', () => {
    expect(suggestedCloneName('https://github.com/org/repo.git')).toBe('repo')
    expect(suggestedCloneName('https://github.com/org/repo/')).toBe('repo')
    expect(suggestedCloneName('git@github.com:org/repo.git')).toBe('repo')
    expect(suggestedCloneName('/home/u/projects/repo.git')).toBe('repo')
    expect(suggestedCloneName('')).toBe('')
  })

  it('validates folder names', () => {
    expect(isValidCloneName('repo')).toBe(true)
    for (const name of ['', ' repo', 'a/b', '..', 'con', 'name.', 'name ']) {
      expect(isValidCloneName(name), name).toBe(false)
    }
  })

  it('detects SSH inputs and joins destinations', () => {
    expect(isSshCloneInput('git@github.com:org/repo.git')).toBe(true)
    expect(isSshCloneInput('ssh://git@example.com/repo')).toBe(true)
    expect(isSshCloneInput('https://github.com/org/repo')).toBe(false)
    expect(joinCloneDestination('/home/u/src', 'repo')).toBe('/home/u/src/repo')
    expect(joinCloneDestination('C:\\src\\', 'repo')).toBe('C:\\src\\repo')
  })
})
