import { spawn, type ChildProcess } from 'node:child_process'
import { spawnCommand } from './command'

export interface ChildOptions {
  cwd: string
  env: NodeJS.ProcessEnv
}

export interface CloseChildOptions {
  platform?: NodeJS.Platform
  /** Maximum time to wait for a Windows child tree to exit before child.kill(). */
  killTimeoutMs?: number
  /** Test seam for the Windows taskkill invocation. */
  taskkill?: (pid: number) => Promise<void> | void
}

const defaultWindowsKillTimeoutMs = 5_000
const windowsFallbackGraceMs = 250

export function spawnChild(
  program: string,
  args: readonly string[],
  options: ChildOptions,
): ChildProcess {
  return spawnCommand(program, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  })
}

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (childExited(child)) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = (): void => resolve()
    child.once('exit', done)
    child.once('error', done)
  })
}

function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs))
    timer.unref?.()
    promise.then(() => finish(true))
  })
}

function delay(timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, timeoutMs))
    timer.unref?.()
  })
}

function taskkillWindowsTree(pid: number): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      killer.once('error', () => resolve())
      killer.once('close', () => resolve())
    } catch {
      resolve()
    }
  })
}

async function closeChildWindows(child: ChildProcess, options: CloseChildOptions): Promise<void> {
  const pid = child.pid
  if (pid === undefined) return
  const boundMs = Math.max(0, options.killTimeoutMs ?? defaultWindowsKillTimeoutMs)
  const deadline = Date.now() + boundMs
  const remaining = (): number => Math.max(0, deadline - Date.now())
  const exited = waitForExit(child)
  const runTaskkill = options.taskkill ?? taskkillWindowsTree
  let taskkill: Promise<boolean>
  try {
    taskkill = Promise.resolve(runTaskkill(pid)).then(() => true, () => false)
  } catch {
    taskkill = Promise.resolve(false)
  }
  const first = await Promise.race([
    exited.then(() => 'exited' as const),
    taskkill.then((ok) => (ok ? 'killed' as const : 'failed' as const)),
    delay(remaining()).then(() => 'timeout' as const),
  ])
  if (first === 'exited') return
  if (first === 'killed') {
    if (await waitWithTimeout(exited, remaining())) return
  } else if (first === 'failed') {
    // taskkill could not run; fall back to killing the child directly below.
  }
  try {
    child.kill()
  } catch {
    // Already gone.
  }
  await waitWithTimeout(exited, Math.min(windowsFallbackGraceMs, remaining() + windowsFallbackGraceMs))
}

async function closeChildUnix(child: ChildProcess, graceMs: number): Promise<void> {
  const exited = waitForExit(child)
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM')
    else child.kill('SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // Already gone.
    }
  }
  if (childExited(child)) return
  if (await waitWithTimeout(exited, Math.max(0, graceMs))) return

  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    // Already gone.
  }
  await waitWithTimeout(exited, Math.min(1_000, Math.max(0, graceMs)))
}

export async function closeChild(
  child: ChildProcess,
  graceMs = 2_000,
  options: CloseChildOptions = {},
): Promise<void> {
  if (child.exitCode !== null || child.killed) return
  const platform = options.platform ?? process.platform
  if (platform === 'win32' && child.pid !== undefined) {
    await closeChildWindows(child, options)
    return
  }
  await closeChildUnix(child, graceMs)
}
