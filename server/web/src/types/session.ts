export type SessionState = 'starting' | 'live' | 'exited' | 'failed' | 'unavailable'

export interface SessionError {
  code: string
  message: string
}

export interface Session {
  id: string
  worktreeId: string
  title: string
  harness: string
  providerId: string
  /** Absent or "default" means the harness's own prompts; "unattended" is explicit. */
  approvalMode?: 'default' | 'unattended'
  state: SessionState
  exitCode: number | null
  exitRequested: boolean
  error: SessionError | null
  resumeAvailable: boolean
  createdAt: string
  updatedAt: string
}
