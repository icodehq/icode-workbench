import { describe, expect, it } from 'vitest'
import {
  buildShellQuery,
  injectShellConfig,
  isAllowedShellRequest,
  isAllowedShellSocket,
  isAllowedShellTicketBody,
  normalizeShellPath,
  type ShellConfig,
} from './shell-bridge'

const config: ShellConfig = {
  hostId: 'hst_wsl',
  sessionId: 'ses_2',
  worktreeId: 'wt_wsl_fix',
  title: 'Fix checkout race',
  harness: 'claude',
  repoName: 'icode-workbench',
  branch: 'fix/checkout-race',
  theme: 'dark',
  tab: 'changes',
}

describe('shell bridge allowlist', () => {
  it('normalizes /v1 shell paths to /m/v1 and rejects foreign paths', () => {
    expect(normalizeShellPath('/v1/hosts/hst_wsl/worktrees/wt_wsl_fix/files?path=src')).toBe(
      '/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix/files?path=src',
    )
    expect(normalizeShellPath('/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix/file?path=a')).toBe(
      '/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix/file?path=a',
    )
    expect(normalizeShellPath('https://evil.example/v1/hosts')).toBeNull()
    expect(normalizeShellPath('/v1/admin/status')).toBe('/m/v1/admin/status')
    expect(isAllowedShellRequest('GET', '/v1/admin/status', config)).toBe(false)
    expect(normalizeShellPath('//evil.example/v1/hosts')).toBeNull()
  })

  it('allows only read-only routes for the configured worktree', () => {
    const base = '/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix'
    expect(isAllowedShellRequest('GET', `${base}/files?path=src`, config)).toBe(true)
    expect(isAllowedShellRequest('GET', `${base}/file?path=src/a.ts`, config)).toBe(true)
    expect(isAllowedShellRequest('GET', `${base}/file-index?q=a`, config)).toBe(true)
    expect(isAllowedShellRequest('GET', `${base}/file/preview?path=a.png`, config)).toBe(true)
    expect(isAllowedShellRequest('GET', `${base}/file/media?path=a.mp4`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/files/search`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/files/stat`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/git/status`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/git/diff`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/git/log`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/git/fileAtRevision`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', `${base}/git/blame`, config)).toBe(true)
    expect(isAllowedShellRequest('POST', '/m/v1/ws-tickets', config)).toBe(true)
  })

  it('blocks writes, other worktrees, and other hosts', () => {
    const base = '/m/v1/hosts/hst_wsl/worktrees/wt_wsl_fix'
    expect(isAllowedShellRequest('POST', `${base}/files/write`, config)).toBe(false)
    expect(isAllowedShellRequest('POST', `${base}/files/remove`, config)).toBe(false)
    expect(isAllowedShellRequest('POST', `${base}/git/commit`, config)).toBe(false)
    expect(isAllowedShellRequest('POST', `${base}/git/applyPatch`, config)).toBe(false)
    expect(isAllowedShellRequest('GET', '/m/v1/hosts/hst_wsl/worktrees/other/files', config)).toBe(false)
    expect(isAllowedShellRequest('GET', '/m/v1/hosts/other/worktrees/wt_wsl_fix/files', config)).toBe(false)
    expect(isAllowedShellRequest('DELETE', `${base}/files`, config)).toBe(false)
    expect(isAllowedShellRequest('POST', '/v1/hosts/hst_wsl/worktrees/wt_wsl_fix/files/write', config)).toBe(false)
  })

  it('limits socket and ticket requests to the configured session terminal', () => {
    const socket = '/m/v1/hosts/hst_wsl/sessions/ses_2/terminal?ticket=t1'
    expect(isAllowedShellSocket(socket, config)).toBe(true)
    expect(isAllowedShellSocket('/m/v1/hosts/hst_wsl/sessions/ses_2/terminal', config)).toBe(false)
    expect(isAllowedShellSocket('/m/v1/hosts/hst_wsl/sessions/ses_3/terminal?ticket=t1', config)).toBe(false)
    expect(isAllowedShellSocket('/m/v1/hosts/hst_wsl/events?ticket=t1', config)).toBe(false)
    expect(isAllowedShellTicketBody(
      JSON.stringify({ purpose: 'terminal', hostId: 'hst_wsl', sessionId: 'ses_2' }),
      config,
    )).toBe(true)
    expect(isAllowedShellTicketBody(
      JSON.stringify({ purpose: 'events', hostId: 'hst_wsl' }),
      config,
    )).toBe(false)
    expect(isAllowedShellTicketBody(
      JSON.stringify({ purpose: 'terminal', hostId: 'hst_wsl', sessionId: 'ses_3' }),
      config,
    )).toBe(false)
    expect(isAllowedShellTicketBody('not json', config)).toBe(false)
  })
})

describe('shell config injection', () => {
  it('embeds the config safely before any shell bundle code runs', () => {
    const html = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>'
    const injected = injectShellConfig(html, { ...config, title: '</script><script>alert(1)</script>' })
    const marker = 'window.__ICODE_SHELL_CONFIG__='
    const index = injected.indexOf(marker)
    expect(index).toBeGreaterThan(injected.indexOf('<head>'))
    expect(index).toBeLessThan(injected.indexOf('<title>'))
    expect(injected).not.toContain('</script><script>alert(1)')
    expect(injected).toContain('\\u003c/script>')
  })

  it('builds iframe query parameters for the web preview', () => {
    const query = new URLSearchParams(buildShellQuery(config))
    expect(query.get('hostId')).toBe('hst_wsl')
    expect(query.get('sessionId')).toBe('ses_2')
    expect(query.get('worktreeId')).toBe('wt_wsl_fix')
    expect(query.get('tab')).toBe('changes')
    expect(query.get('theme')).toBe('dark')
    const withPaths = new URLSearchParams(buildShellQuery({
      ...config,
      worktreePath: '/work/project',
      sessionCwd: 'src/ui',
    }))
    expect(withPaths.get('worktreePath')).toBe('/work/project')
    expect(withPaths.get('sessionCwd')).toBe('src/ui')
  })
})
