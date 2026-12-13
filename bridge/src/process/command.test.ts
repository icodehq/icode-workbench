import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveWindowsShim, shimTargets, spawnCommand } from './command'

const claudeShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*
`

const codexShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`

const opencodeShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*
`

const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'icode-command-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function forwardSlashes(path: string): string {
  return path.replaceAll('\\', '/')
}

function run(program: string, args: readonly string[]): Promise<{ stdout: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawnCommand(program, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ stdout, code }))
  })
}

describe('shimTargets', () => {
  it('finds the native executable behind an npm shim', () => {
    expect(shimTargets(claudeShim)).toEqual([
      '%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
    ])
    expect(shimTargets(opencodeShim)).toEqual([
      '%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe',
    ])
  })

  it('lists the interpreter and the script for a node shim', () => {
    expect(shimTargets(codexShim)).toEqual([
      '%dp0%\\node.exe',
      '%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js',
    ])
  })
})

describe('resolveWindowsShim', () => {
  it('resolves a native executable target', () => {
    const directory = temporaryDirectory()
    const shim = join(directory, 'claude.cmd')
    writeFileSync(shim, claudeShim)
    const target = join(directory, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, '')

    const resolved = resolveWindowsShim(
      shim,
      'win32',
      (path) => forwardSlashes(path) === forwardSlashes(target),
    )
    expect(resolved === null ? null : forwardSlashes(resolved.program)).toBe(forwardSlashes(target))
    expect(resolved?.prefixArgs).toEqual([])
    expect(resolved?.env).toEqual({})
  })

  it('resolves a script target and skips the node.exe interpreter', () => {
    const directory = temporaryDirectory()
    const shim = join(directory, 'codex.cmd')
    writeFileSync(shim, codexShim)
    const target = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, '')

    const resolved = resolveWindowsShim(
      shim,
      'win32',
      (path) => forwardSlashes(path) === forwardSlashes(target),
    )
    expect(resolved?.program).toBe(process.execPath)
    expect(resolved?.prefixArgs.map(forwardSlashes)).toEqual([forwardSlashes(target)])
  })

  it('ignores non-Windows platforms', () => {
    expect(resolveWindowsShim('C:\\tools\\claude.cmd', 'linux')).toBeNull()
  })
})

describe.skipIf(process.platform !== 'win32')('spawnCommand on Windows', () => {
  it('runs the script behind a .cmd shim with untouched arguments', async () => {
    const directory = temporaryDirectory()
    const script = join(directory, 'target.mjs')
    writeFileSync(script, 'process.stdout.write(process.argv.slice(2).join("|"))\n')
    const shim = join(directory, 'run.cmd')
    writeFileSync(shim, `@echo off\r\n"%dp0%\\target.mjs" %*\r\n`)

    const result = await run(shim, ['one two', 'plain'])
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('one two|plain')
  })

  it('falls back to cmd.exe when a shim has no resolvable target', async () => {
    const directory = temporaryDirectory()
    const shim = join(directory, 'echo-args.cmd')
    writeFileSync(shim, '@echo off\r\necho [%~1] [%~2]\r\n')

    const result = await run(shim, ['one two', 'plain'])
    expect(result.code).toBe(0)
    expect(result.stdout.trim()).toBe('[one two] [plain]')
  })
})
