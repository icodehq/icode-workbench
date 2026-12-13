import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'

export interface CommandOptions {
  cwd?: string | undefined
  env?: NodeJS.ProcessEnv | undefined
  stdio?: SpawnOptions['stdio'] | undefined
  signal?: AbortSignal | undefined
  windowsHide?: boolean | undefined
  detached?: boolean | undefined
}

interface ResolvedCommand {
  program: string
  prefixArgs: string[]
  env: NodeJS.ProcessEnv
}

const shimTargetPattern = /%[~]?dp0%[^"\r\n]*?\.(?:exe|js|mjs|cjs)/gi
const scriptPattern = /\.(?:js|mjs|cjs)$/i
const interpreterPattern = /^(?:node|cmd|powershell|pwsh|bash|sh)\.exe$/i

/** Returns the raw %dp0%-relative targets an npm-generated .cmd/.bat shim invokes. */
export function shimTargets(text: string): string[] {
  return [...new Set([...text.matchAll(shimTargetPattern)].map((match) => match[0]))]
}

function isWindowsShim(program: string): boolean {
  if (process.platform !== 'win32') return false
  const lower = program.toLowerCase()
  return lower.endsWith('.cmd') || lower.endsWith('.bat')
}

/**
 * Resolves an npm .cmd/.bat shim to the executable or script it launches.
 * npm shims are generated batch files; CreateProcess (and therefore Node's
 * spawn on Windows) cannot run them directly, so we follow the shim instead.
 */
export function resolveWindowsShim(
  program: string,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): ResolvedCommand | null {
  if (platform !== 'win32') return null
  const lower = program.toLowerCase()
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) return null
  let text: string
  try {
    text = readFileSync(program, 'utf8')
  } catch {
    return null
  }
  const directory = dirname(program).replace(/[\\/]+$/, '')
  // The shim's final command line carries the payload last; earlier matches
  // such as an interpreter's node.exe must not win.
  for (const match of shimTargets(text).reverse()) {
    const rest = match.replace(/^%[~]?dp0%/i, '')
    const target = rest.startsWith('\\') || rest.startsWith('/')
      ? directory + rest
      : `${directory}\\${rest}`
    if (!exists(target)) continue
    if (interpreterPattern.test(basename(target))) continue
    if (scriptPattern.test(target)) {
      return {
        program: process.execPath,
        prefixArgs: [target],
        env: process.versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' },
      }
    }
    return { program: target, prefixArgs: [], env: {} }
  }
  return null
}

function quoteWindowsArg(value: string): string {
  if (value === '') return '""'
  if (!/[\s"]/.test(value)) return value
  return `"${value.replaceAll('"', '""')}"`
}

function withTreeKill(child: ChildProcess): ChildProcess {
  const originalKill = child.kill.bind(child)
  let treeKilled = false
  child.kill = ((signal?: NodeJS.Signals | number) => {
    if (!treeKilled && process.platform === 'win32' && child.pid !== undefined) {
      treeKilled = true
      try {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        })
      } catch {
        // Best effort; fall back to the regular kill below.
      }
    }
    return originalKill(signal)
  }) as ChildProcess['kill']
  return child
}

function spawnViaCmd(program: string, args: readonly string[], options: CommandOptions): ChildProcess {
  const comspec = options.env?.ComSpec ?? process.env.ComSpec ?? 'cmd.exe'
  const script = [quoteWindowsArg(program), ...args.map(quoteWindowsArg)].join(' ')
  const child = spawn(comspec, ['/d', '/s', '/c', `"${script}"`], {
    ...spawnOptions(options, {}),
    windowsVerbatimArguments: true,
  })
  return withTreeKill(child)
}

function spawnOptions(options: CommandOptions, extraEnv: NodeJS.ProcessEnv): SpawnOptions {
  const env = options.env === undefined
    ? (Object.keys(extraEnv).length === 0 ? undefined : { ...process.env, ...extraEnv })
    : { ...options.env, ...extraEnv }
  return {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(env === undefined ? {} : { env }),
    stdio: options.stdio ?? ['pipe', 'pipe', 'pipe'],
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    windowsHide: options.windowsHide ?? true,
    ...(options.detached === undefined ? {} : { detached: options.detached }),
  }
}

/**
 * Spawns a command, transparently handling npm .cmd/.bat shims on Windows.
 * Node refuses to spawn batch files without a shell (EINVAL); resolving the
 * shim's real target also keeps process-tree shutdown working.
 */
export function spawnCommand(
  program: string,
  args: readonly string[],
  options: CommandOptions = {},
): ChildProcess {
  if (isWindowsShim(program)) {
    const resolved = resolveWindowsShim(program)
    if (resolved === null) return spawnViaCmd(program, args, options)
    return spawn(resolved.program, [...resolved.prefixArgs, ...args], spawnOptions(options, resolved.env))
  }
  return spawn(program, [...args], spawnOptions(options, {}))
}
