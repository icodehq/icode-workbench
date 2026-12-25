import { AntigravityAdapter } from './antigravity'
import { ClaudeAdapter } from './claude'
import { CodexAppServerAdapter } from './codex/app-server'
import { OpencodeAdapter } from './opencode'
import { PiAdapter } from './pi'
import type { AgentAdapter } from './types'

export function createAdapters(): AgentAdapter[] {
  return [
    new AntigravityAdapter(),
    new ClaudeAdapter(),
    new CodexAppServerAdapter(),
    new OpencodeAdapter(),
    new PiAdapter(),
  ]
}

export type { AgentAdapter }
