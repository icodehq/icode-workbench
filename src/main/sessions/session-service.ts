import { rename } from 'node:fs/promises'
import { mainT } from '../i18n/main-i18n'
import type { Database } from '../persistence/database'
import type { RepositoryStore } from '../persistence/repository-store'
import type { SessionStore } from '../persistence/session-store'
import type { WorktreeStore } from '../persistence/worktree-store'
import type { GitWorktreeService } from '../worktrees/git-worktree-service'
import { WorktreeHealthService } from '../worktrees/worktree-health'
import type { BranchService } from '../git/branch-service'
import { describeWorktree, samePath } from '../worktrees/worktree-status'
import {
  DEFAULT_APPROVAL_MODE,
  supportsStartWithoutPrompts,
  type ApprovalMode
} from '../../shared/domain/approval-mode'
import { branchNameForSession } from '../../shared/domain/worktree'
import {
  isValidBranchName,
  isValidStartRef,
  type RemoteTrackingRef
} from '../../shared/domain/branch'
import type {
  SessionWorktreeRecord,
  WorktreeSummary
} from '../../shared/domain/worktree'
import type { StoredSession } from '../persistence/rows'
import type { HostGateway } from './host-gateway'
import type { ListSessionsPayload } from '../../shared/host-protocol'
import type { HarnessDetectionResult } from '../harness/harness-detector'
import { makeAppError } from '../../shared/domain/errors'
import type { AppError } from '../../shared/domain/errors'
import type {
  ExecutionTarget,
  RepositoryRecord,
  WorkspaceRecord
} from '../../shared/domain/repository'
import {
  buildWslTerminalArgs,
  hostTargetFor as pathAHostTargetFor,
  isPathATerminal,
  LOCAL_TARGET,
  type PathATerminalOutcome
} from '../wsl/terminal/path-a'
import { resolvedShellCommand } from '../harness/default-shell'
import { SessionServiceError, errorFromHost } from './session-errors'
import { harnessLabel, type HarnessId } from '../../shared/domain/harness'
import type { PluginActivityEvent, TerminalActivityEvent } from '../../shared/domain/activity'
import { wakePlan } from '../../shared/domain/session-sleep'
import {
  newSessionId,
  newWorktreeId,
  parseRepoId,
  parseSessionId,
  parseWorktreeId,
  toPtyIncarnationId,
  type PtyIncarnationId,
  type RepoId,
  type SessionId
} from '../../shared/domain/ids'
import {
  isActiveSessionState,
  normalizeSessionTitle,
  reconcileSessionState,
  type HostObservation,
  type PersistedSessionObservation,
  type ReconciledSessionState,
  type SessionLifecycleState,
  type SessionRole
} from '../../shared/domain/session'
import type { HostSessionStatus } from '../../shared/domain/session'
import type {
  CreateOrAttachPayload,
  HostEvent,
  SessionInfo
} from '../../shared/host-protocol'
import type {
  CreateSessionInput,
  OrphanedHostSession,
  RecoverWorktreeResult,
  RendererSessionEvent,
  SessionListView,
  SessionSummary,
  TerminalAttachPayload
} from '../../shared/schemas/ipc'
import { HostRequestError } from '../host/host-client'
import { withLaunchArgs } from '../harness/launch-command'
import type { WorkspaceTrustService } from '../harness/trust/workspace-trust'


function repositoryRemovingError(repoId: string): AppError {
  return makeAppError(
    'REPOSITORY_REMOVING',
    'This project is still being cleaned up. Try again in a moment.',
    {
      messageKey: 'errors.REPOSITORY_REMOVING',
      context: { repoId }
    }
  )
}

export type SessionServiceDeps = {
  database: Database
  repositories: RepositoryStore
  sessions: SessionStore
  worktrees: WorktreeStore
  gitWorktrees: GitWorktreeService
  branches: Pick<BranchService, 'resolveStartRef'>
  host: HostGateway
  /**
   * Checkout health probe and repair.
   *
   * Optional so tests and embedders keep their current construction; the service
   * builds one from its own stores when the composition root does not share an
   * instance.
   */
  worktreeHealth?: WorktreeHealthService
  /**
   * Seeds the harness's per-folder trust record for a new session worktree.
   *
   * Standard sessions are best-effort: a config that cannot be written must not
   * prevent a session from starting; the harness may then show its normal trust
   * prompt. An unattended session is strict: it would stall at that prompt, so
   * the create/restart fails with WORKSPACE_TRUST_FAILED instead.
   */
  workspaceTrust?: WorkspaceTrustService
  /**
   * Discovery for one harness **on the host that owns the repository**.
   *
   * The target is required rather than optional: a guest repository discovered
   * with Windows PATH evidence would report a Windows shim as an available
   * harness, which is the exact failure W7 exists to prevent.
   */
  detectHarness: (
    harness: HarnessId,
    target: ExecutionTarget
  ) => Promise<HarnessDetectionResult>
  /**
   * Path A: the local WSL terminal.
   *
   * Supplied by the composition root so the service stays free of `wsl.exe`
   * details. Absent means "no Path A", and a WSL terminal is refused rather than
   * served by a local shell.
   */
  resolveWslTerminal?: (
    target: ExecutionTarget,
    guestCwd: string
  ) => Promise<PathATerminalOutcome>
  /**
   * Provider and overlay inputs for a harness launch.
   *
   * Target-aware because `--settings` must name a path the *process that reads
   * it* can open: the same file is a Windows path for a local session and a
   * `/mnt/…` path for a guest one. `env` is handed to the terminal host and
   * merged into the PTY environment.
   */
  launchSpec?: (
    harness: HarnessId,
    target: ExecutionTarget,
    detection?: HarnessDetectionResult | null,
    approvalMode?: ApprovalMode
  ) => { args: string[]; env: Record<string, string> }
  /**
   * Proxy environment for a new PTY.
   *
   * `pathA` is the desktop-Host WSL shell, whose proxy values must be injected
   * guest-side; other WSL sessions receive the guest form directly through the
   * per-session environment. Returns an empty map when no proxy is configured.
   */
  proxyEnv?: (
    target: ExecutionTarget,
    pathA: boolean
  ) => Promise<Record<string, string>>
  /**
   * Best-effort integration setup for one launch. A failure never blocks the
   * session; the harness simply starts without managed status.
   */
  prepareIntegration?: (
    harness: HarnessId,
    target: ExecutionTarget,
    detection: HarnessDetectionResult | null
  ) => Promise<Record<string, string> | null> | Record<string, string> | null | void
  /**
   * Reports the incarnation a session is now bound to, or null when the process
   * is gone. Activity uses this to reject events from a previous process.
   */
  onIncarnation?: (sessionId: string, incarnationId: string | null) => void
  /** Advisory activity snapshot for a session; `null` when nothing is known. */
  activityFor?: (sessionId: string) => SessionSummary['activity']
  /** In-band terminal status from the Host, already gated to the live incarnation. */
  onTerminalStatus?: (event: TerminalActivityEvent) => void
  /** Managed harness-plugin status from the Host, already gated to the live incarnation. */
  onPluginStatus?: (event: PluginActivityEvent) => void
  now?: () => number
  newSessionId?: () => SessionId
}

type Listener = (event: RendererSessionEvent) => void

/** One host identity: local, or a distro registration. Mirrors the pool's key. */
function targetKey(target: ExecutionTarget): string {
  return target.kind === 'wsl'
    ? `wsl:${target.distro.trim().toLowerCase()}\u0000${target.distroId ?? ''}`
    : 'local'
}

const TERMINAL_STATES = new Set<HostSessionStatus>(['exited', 'failed'])

function hostObservation(entry: SessionInfo | undefined): HostObservation {
  if (!entry) return { reachable: true, session: null }
  return {
    reachable: true,
    session: {
      status: entry.status,
      incarnationId: entry.incarnationId as PtyIncarnationId,
      ptyPid: entry.ptyPid,
      exitCode: entry.exitCode,
      stopRequested: entry.stopRequested
    }
  }
}

/**
 * How long a just-created worktree may skip the attach-time re-inspection.
 *
 * The create path already proved the directory, HEAD and Git registration. The
 * first attach immediately afterwards re-runs the same four Git reads and two
 * directory probes; within this window the proof is reused. Reconnect, restart
 * and recovery all fall back to the strict inspection.
 */
const FRESH_CHECKOUT_TTL_MS = 15_000

/** The machine-local part of a Path A launch (the guest cwd is added by argv). */
type PathALaunch = {
  command: string
  args: string[]
  ptyCwd: string
  distro: string
}

type FreshCheckoutGrant = {
  path: string
  branch: string
  verifiedAt: number
  pathALaunch: PathALaunch | null
}

/**
 * What an update install needs to know about sessions.
 *
 * `unaccounted` is the only blocking state: a session the database recorded as
 * active but whose own host cannot prove either way. Historical `unavailable`
 * rows (`history_only` / `host_unreachable_history`) are tombstones, not live
 * processes, and must never block an update.
 */
export type UpdateSessionSnapshot = {
  live: SessionSummary[]
  unaccounted: SessionSummary[]
  liveOrphans: OrphanedHostSession[]
}

export type UpdateSleepResult = {
  slept: number
  failed: number
  unreachable: number
  liveOrphans: number
  stoppedOrphans: number
  /** Actionable detail for the install error; null on a clean result. */
  detail: string | null
}

function describeSessionForUpdate(session: SessionSummary): string {
  const title = session.title.replace(/\s+/gu, ' ').trim()
  return `${title} (${session.id})`
}

function describeOrphanForUpdate(orphan: OrphanedHostSession): string {
  const label = (orphan.command ?? orphan.cwd).replace(/\s+/gu, ' ').trim()
  return `${label} (${orphan.sessionId}, pid ${orphan.ptyPid})`
}

/**
 * Coordinates durable session metadata with the PTY-owning host. The database
 * records observations; the host is the only source of process truth.
 */
export class SessionService {
  private readonly listeners = new Set<Listener>()
  private readonly currentIncarnations = new Map<string, string>()
  private readonly freshCheckouts = new Map<string, FreshCheckoutGrant>()
  /**
   * Which host owns each session the last reconcile saw. An orphan has no
   * persisted row to resolve its target from, so the update's consent-based
   * orphan stop reads it here. Entries are harmless if a later reconcile no
   * longer reports the session: the kill fails and is reported.
   */
  private readonly hostSessionTargets = new Map<string, ExecutionTarget>()
  /** One sweep at a time; a second request is a no-op, not a queue. */
  private sweeping = false
  private readonly now: () => number
  private readonly makeSessionId: () => SessionId
  private disposeHostEvents: (() => void) | null = null

  private readonly worktreeHealth: WorktreeHealthService

  constructor(private readonly deps: SessionServiceDeps) {
    this.now = deps.now ?? Date.now
    this.makeSessionId = deps.newSessionId ?? newSessionId
    this.worktreeHealth =
      deps.worktreeHealth ??
      new WorktreeHealthService({
        worktrees: deps.worktrees,
        repositories: deps.repositories,
        gitWorktrees: deps.gitWorktrees,
        now: this.now
      })
  }

  start(): void {
    if (this.disposeHostEvents) return
    this.disposeHostEvents = this.deps.host.onEvent((event) => this.onHostEvent(event))
  }

  dispose(): void {
    this.disposeHostEvents?.()
    this.disposeHostEvents = null
    this.listeners.clear()
    this.currentIncarnations.clear()
  }

  /** Drops in-memory grants for sessions whose project is being removed. */
  forgetSessions(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) {
      this.freshCheckouts.delete(sessionId)
      this.currentIncarnations.delete(sessionId)
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Whether this session is a **Path A** local WSL terminal.
   *
   * Path A is the *shell* harness on a WSL repository: a terminal whose PTY is the
   * desktop Host's, whose child is `wsl.exe`, and whose guest shell starts in the
   * repository's guest directory. A coding Agent on the same repository is Path B
   * and keeps the managed Host.
   *
   * Derived from persisted rows only — the session's harness and its repository's
   * target — so a reopened session lands on the same path it was created with.
   */
  private isPathATerminal(harness: HarnessId, target: ExecutionTarget): boolean {
    return isPathATerminal(harness, target)
  }

  /**
   * The host that owns a session's PTY.
   *
   * Every terminal operation must use this rather than the repository target: a
   * Path A terminal lives on the **desktop** Host even though its repository is a
   * WSL repository. Using the WSL target for `write`, `resize` or `kill` would
   * send the call to the managed Guest Host, which does not own that PTY.
   */
  private hostTargetFor(harness: HarnessId, target: ExecutionTarget): ExecutionTarget {
    return pathAHostTargetFor(harness, target)
  }

  /**
   * Resolves the Path A launch, or throws a typed error.
   *
   * Every failure here means **no terminal**: there is no fallback to a local
   * shell, because a local shell would be the wrong machine's filesystem.
   */
  private async requirePathATerminal(
    target: ExecutionTarget,
    guestCwd: string
  ): Promise<{ command: string; args: string[]; ptyCwd: string; distro: string }> {
    if (!this.deps.resolveWslTerminal) {
      throw new SessionServiceError(
        makeAppError('WSL_UNAVAILABLE', 'This build cannot open a local WSL terminal.')
      )
    }
    const outcome = await this.deps.resolveWslTerminal(target, guestCwd)
    if (outcome.status === 'ready') {
      return {
        command: outcome.launch.command,
        args: outcome.launch.args,
        ptyCwd: outcome.launch.ptyCwd,
        distro: outcome.launch.distro
      }
    }
    if (outcome.status === 'failed') {
      throw new SessionServiceError(outcome.failure.error)
    }
    throw new SessionServiceError(
      makeAppError('WSL_UNAVAILABLE', 'That repository is not a WSL repository.')
    )
  }

  /** A Path A launch proved during create, valid only for the same checkout. */
  private freshPathALaunch(
    sessionId: string,
    path: string
  ): FreshCheckoutGrant['pathALaunch'] {
    const grant = this.freshCheckouts.get(sessionId)
    if (grant === undefined) return null
    if (this.now() - grant.verifiedAt > FRESH_CHECKOUT_TTL_MS) {
      this.freshCheckouts.delete(sessionId)
      return null
    }
    return grant.path === path ? grant.pathALaunch : null
  }

  /** Drops grants no attach consumed; otherwise they would accumulate forever. */
  private pruneFreshCheckouts(): void {
    const now = this.now()
    for (const [sessionId, grant] of this.freshCheckouts) {
      if (now - grant.verifiedAt > FRESH_CHECKOUT_TTL_MS) {
        this.freshCheckouts.delete(sessionId)
      }
    }
  }

  // ─── Reconciliation ───────────────────────────────────────────────

  /** The owning target for a row, without throwing on a damaged record. */
  /**
   * The host that owns a stored session's PTY.
   *
   * A Path A terminal belongs to the **desktop** host even though its repository
   * targets a distro. Judging it by the distro's host reported a live terminal as
   * `unavailable` as soon as it exited, because the managed Guest Host had never
   * heard of it.
   */
  private targetForKey(row: StoredSession): ExecutionTarget {
    try {
      return this.hostTargetFor(row.harness, this.targetForSession(row))
    } catch {
      return LOCAL_TARGET
    }
  }

  /**
   * One target per host that can own a session: local first, then each distinct
   * WSL registration among registered repositories.
   */
  private distinctTargets(): ExecutionTarget[] {
    const targets: ExecutionTarget[] = [LOCAL_TARGET]
    const seen = new Set<string>()
    for (const repository of this.deps.repositories.list()) {
      const target = repository.executionTarget
      if (target.kind !== 'wsl') continue
      const key = `${target.distro.trim().toLowerCase()}\u0000${target.distroId ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push(target)
    }
    return targets
  }

  async reconcile(): Promise<SessionListView> {
    const rows = this.deps.sessions.listVisible()
    let hostSessions: SessionInfo[] | null = null
    let hostError: AppError | null = null
    /** One result per host, so each session is judged by its own host. */
    const byHostKey = new Map<string, { ok: true; list: ListSessionsPayload } | { ok: false }>()
    let allHostsAnswered = true
    try {
      // Every host that can own a session is asked: the local one, plus each
      // distinct distro a registered repository points at. Asking only the local
      // host would report every WSL session as `unavailable`.
      const targets = this.distinctTargets()
      const results = await Promise.all(
        targets.map((target) =>
          this.deps.host
            .listSessions(target)
            .then((list) => ({ ok: true as const, list }))
            .catch((error: unknown) => ({ ok: false as const, error }))
        )
      )
      // Per host, not all-or-nothing: a session is only "unknown" when *its own*
      // host could not answer. With one host this is exactly the previous
      // behaviour; with several it stops an unreachable local Host from blanking
      // every WSL session's state.
      results.forEach((result, index) => {
        const target = targets[index]!
        byHostKey.set(targetKey(target), result)
        if (result.ok) {
          // Remember the owner for every host-reported session. The update
          // flow needs this to stop a live orphan, which by definition has no
          // persisted row to resolve a target from.
          for (const entry of result.list.sessions) {
            this.hostSessionTargets.set(entry.sessionId, target)
          }
        }
        if (!result.ok && hostError === null) {
          hostError = errorFromHost(result.error, 'Could not query the terminal host.')
        }
      })
      hostSessions = results.flatMap((result) => (result.ok ? result.list.sessions : []))
      allHostsAnswered = results.every((result) => result.ok)
    } catch (error) {
      hostError = errorFromHost(error, 'Could not query the terminal host.')
      hostSessions = null
      allHostsAnswered = false
    }

    const bySessionId = new Map<string, SessionInfo>()
    for (const entry of hostSessions ?? []) bySessionId.set(entry.sessionId, entry)

    // Repair the two safe directions of worktree lifecycle drift. Nothing here
    // deletes: an incomplete worktree is reported, never auto-removed.
    await this.repairWorktreeStates(bySessionId)

    const summaries: SessionSummary[] = []
    const changed: Array<{ id: SessionId; observation: PersistedSessionObservation }> = []

    /**
     * Worktree existence, asked of the host that owns the checkout.
     *
     * `describeWorktree` answers "is it there?" with the local filesystem when it
     * is not told otherwise. For a distro checkout that question is about the
     * wrong machine, and a healthy guest worktree came back as `missing` — which
     * the UI renders as a warning and which disables Restart. Non-local targets
     * are therefore resolved here, once per reconcile, through the same router
     * the worktree service uses everywhere else.
     */
    const worktreeExists = await this.resolveWorktreeExistence(rows)

    for (const row of rows) {
      const entry = bySessionId.get(row.id)
      // A row whose own host failed is unknown; a row whose host answered keeps
      // its state even if another host is down.
      const ownHost = byHostKey.get(targetKey(this.targetForKey(row)))
      // Only this row's own host decides. `allHostsAnswered` is the fallback for a
      // row whose host was not queried at all (e.g. an unregistered repository).
      const reachable = ownHost === undefined ? allHostsAnswered : ownHost.ok
      const observation: HostObservation = reachable
        ? hostObservation(entry)
        : { reachable: false }
      const reconciled = reconcileSessionState(row.observation, observation)
      const summary = this.toSummary(row, reconciled, worktreeExists.get(row.id))
      summaries.push(summary)
      if (entry && (entry.status === 'live' || entry.status === 'starting')) {
        this.currentIncarnations.set(row.id, entry.incarnationId)
      }
      const next = this.observationFor(row, reconciled)
      if (this.observationChanged(row.observation, next)) {
        changed.push({ id: row.id, observation: next })
      }
    }

    if (changed.length > 0) {
      this.deps.database.transaction(() => {
        for (const item of changed) this.deps.sessions.recordObservation(item.id, item.observation)
      })
    }

    const known = new Set(rows.map((row) => String(row.id)))
    const orphans: OrphanedHostSession[] = (hostSessions ?? [])
      .filter((entry) => !known.has(entry.sessionId) && !TERMINAL_STATES.has(entry.status))
      .map((entry) => ({
        sessionId: entry.sessionId,
        incarnationId: entry.incarnationId,
        ptyPid: entry.ptyPid,
        cwd: entry.cwd,
        command: entry.command,
        status: entry.status,
        cols: entry.cols,
        rows: entry.rows
      }))

    if (hostError) {
      // Keep the error observable to callers without pretending it is a verdict
      // on any individual process; summaries already say `unavailable`.
      this.lastHostError = hostError
    } else {
      this.lastHostError = null
    }

    return { sessions: summaries, orphans }
  }

  /** Idempotent across launches: repeated reconciliation converges. */
  private async repairWorktreeStates(bySessionId: Map<string, SessionInfo>): Promise<void> {
    // One row per checkout, even when several sessions share it. Any live
    // attached session proves the checkout is ready; the repair is idempotent.
    const records = this.deps.worktrees.listAll()
    for (const record of records) {
      if (this.deps.repositories.isRemoving(record.repoId)) continue
      const sessionIds = this.deps.worktrees.sessionIdsForWorktree(record.id)
      const hostActive = sessionIds.some((sessionId) => {
        const host = bySessionId.get(sessionId)
        return host !== undefined && (host.status === 'live' || host.status === 'starting')
      })
      if (record.state === 'created' && hostActive) {
        this.deps.worktrees.updateStateById(record.id, 'ready', null, this.now())
        continue
      }
      /**
       * A failed checkout is only a *last attempt* verdict. If the cheap probe
       * now says it is healthy, the failure was transient (a locked index, a
       * spawn that never touched Git) and the state must not keep blocking the
       * session. Repairs themselves stay in the sweep and on open.
       */
      if (record.state === 'failed') {
        const probe = await this.worktreeHealth.probe(record).catch(() => null)
        if (probe?.kind === 'healthy') {
          this.deps.worktrees.updateStateById(
            record.id,
            hostActive ? 'ready' : 'created',
            null,
            this.now()
          )
        }
        continue
      }
      if (record.state !== 'creating') continue
      /**
       * A crash inside create left intent behind. The probe is cheaper than the
       * old six-call inspection and answers the same question: is this checkout
       * usable now? It never deletes or re-creates anything here.
       */
      const probe = await this.worktreeHealth.probe(record, { deep: true }).catch(() => null)
      if (probe?.kind === 'healthy') {
        // Creation completed before the crash; the PTY was never started.
        this.deps.worktrees.updateStateById(
          record.id,
          hostActive ? 'ready' : 'created',
          null,
          this.now()
        )
      }
    }
  }

  private lastHostError: AppError | null = null

  getLastHostError(): AppError | null {
    return this.lastHostError
  }

  async list(repoId?: string): Promise<SessionListView> {
    const view = await this.reconcile()
    if (!repoId) return view
    return {
      sessions: view.sessions.filter((session) => session.repoId === repoId),
      orphans: view.orphans
    }
  }

  /**
   * One reconcile, classified for the update installer.
   *
   * Historical `unavailable` rows are deliberately excluded from `unaccounted`:
   * they are persisted tombstones (`history_only` / `host_unreachable_history`)
   * and counting them made every update fail for users who once lost a host.
   */
  async updateSnapshot(): Promise<UpdateSessionSnapshot> {
    return this.updateCandidates(await this.list())
  }

  private updateCandidates(view: SessionListView): UpdateSessionSnapshot {
    return {
      live: view.sessions.filter((session) => isActiveSessionState(session.state)),
      unaccounted: view.sessions.filter(
        (session) =>
          session.state === 'unavailable' &&
          (session.reason === 'host_unreachable' ||
            session.reason === 'session_not_known')
      ),
      liveOrphans: view.orphans.filter(
        (orphan) => orphan.status === 'starting' || orphan.status === 'live'
      )
    }
  }

  async get(sessionId: string): Promise<SessionSummary> {
    const row = this.requireRow(sessionId)
    const view = await this.reconcile()
    const summary = view.sessions.find((session) => session.id === row.id)
    if (!summary) {
      throw new SessionServiceError(
        makeAppError('SESSION_NOT_FOUND', 'Session metadata is missing.', {
          context: { sessionId }
        })
      )
    }
    return summary
  }

  // ─── Lifecycle ────────────────────────────────────────────────────

  async create(
    input: CreateSessionInput,
    options: {
      role?: SessionRole
      /**
       * Main-process only. Task dispatch pins the exact commit (chain tip or a
       * resolved start-from tip); the renderer can never supply an OID.
       */
      base?: { ref: string | null; oid: string }
    } = {}
  ): Promise<SessionSummary> {
    this.pruneFreshCheckouts()
    const repoId = parseRepoId(input.repoId)
    if (!repoId) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Invalid repository ID.', {
          context: { repoId: input.repoId }
        })
      )
    }
    const repository = this.deps.repositories.findById(repoId)
    if (!repository) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Repository is not registered.', {
          context: { repoId: input.repoId }
        })
      )
    }
    if (repository.removingAt !== undefined && repository.removingAt !== null) {
      throw new SessionServiceError(repositoryRemovingError(repository.id))
    }
    const approvalMode = input.approvalMode ?? DEFAULT_APPROVAL_MODE
    if (approvalMode === 'unattended') {
      if (options.role !== undefined && options.role !== 'interactive') {
        throw new SessionServiceError(
          makeAppError(
            'INVALID_ARGUMENT',
            'Only an interactive session can start without prompts.',
            { context: { role: options.role } }
          )
        )
      }
      if (!supportsStartWithoutPrompts(input.harness)) {
        throw new SessionServiceError(
          makeAppError(
            'INVALID_ARGUMENT',
            `${harnessLabel(input.harness)} does not support starting without prompts.`,
            { context: { harness: input.harness } }
          )
        )
      }
    }
    const workspace = this.deps.repositories.workspaceForRepo(repository.id)
    if (!workspace) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Repository is missing its primary checkout.', {
          context: { repoId: repository.id }
        })
      )
    }

    // The routing authority is the persisted repository record — never the path
    // string. A guest path and a Windows path are both "just strings".
    const target = repository.executionTarget
    // Path A owns its own shell resolution: the distro's login shell is what a
    // terminal must run, and the reference implementation probes nothing for it (`wsl.exe` is the shell).
    const pathA = this.isPathATerminal(input.harness, target)
    /*
     * The WSL host/relay ensure is independent of the worktree. Start it now so
     * its 6-8 guest calls overlap detection, the combined repository read and the
     * worktree script. A failure is swallowed here; `createOrAttach` below
     * reports the authoritative error.
     */
    const hostPrewarm =
      pathA || target.kind === 'local'
        ? null
        : this.deps.host.prewarm(target).catch(() => undefined)
    const detection = pathA ? null : await this.requireHarness(input.harness, target)
    // Resolve the provider before any worktree or session row exists: a broken
    // key or an unreadable selection must not leave a half-created checkout.
    const launchSpec = this.launchSpecFor(input.harness, target, detection, approvalMode)
    // Path A keeps this explicit check before its preflight so a missing
    // workspace is reported before a distro-shell problem. The combined read
    // below repeats it inside the same guest script at no extra spawn.
    if (pathA) await this.requireDirectory(workspace.path, target)

    // Path A is validated **before** any worktree work, so an unavailable distro
    // or a missing guest directory cannot leave a half-created checkout behind.
    // The pre-flight uses the repository root, which must already exist in the
    // guest; the terminal itself will enter the worktree once it is created.
    const pathAPreflight = pathA
      ? await this.requirePathATerminal(target, repository.path)
      : null

    /*
     * The default checkout is the repository's own working directory. It needs
     * no baseline (a terminal in an unborn or mid-rebase repo is useful) and
     * creates no checkout or branch; the session only gains a PTY there.
     */
    if (input.checkout === 'default') {
      return this.createInDefaultCheckout(input, options, {
        repository,
        workspace,
        target,
        pathA,
        pathAPreflight,
        detection,
        launchSpec,
        hostPrewarm
      })
    }

    /*
     * Attaching to an existing worktree skips checkout creation entirely: the
     * worktree, branch, and baseline already exist, and other sessions may be
     * using them. The session only gains a link and a PTY in that directory.
     */
    if (input.worktreeId !== undefined) {
      return this.createInExistingWorktree(input, options, {
        repository,
        workspace,
        target,
        pathA,
        pathAPreflight,
        detection,
        launchSpec,
        hostPrewarm
      })
    }

    // Every new session in a Git repository gets its own checkout. Refuse
    // repositories where a worktree cannot be based on a known commit. On WSL
    // the workspace check and all repository reads share one guest script.
    const gitState = await this.deps.gitWorktrees.inspectForCreate({
      workspacePath: workspace.path,
      primaryRoot: repository.path,
      target
    })
    if (gitState.unborn) {
      throw new SessionServiceError(
        makeAppError('UNBORN_REPOSITORY', 'This repository has no commit yet.', {
          detail: 'Create an initial commit before starting an isolated session.',
          context: { repoId: repository.id }
        })
      )
    }
    if (gitState.inProgressOperation !== null) {
      throw new SessionServiceError(
        makeAppError('GIT_OPERATION_IN_PROGRESS', 'A Git operation is in progress in this repository.', {
          detail: gitState.inProgressOperation,
          context: { repoId: repository.id }
        })
      )
    }
    if (gitState.headOid === null) {
      throw new SessionServiceError(
        makeAppError('WORKTREE_CREATE_FAILED', 'The repository baseline commit could not be read.', {
          context: { repoId: repository.id }
        })
      )
    }

    const sessionId = this.makeSessionId()
    const createdAt = this.now()
    const title = normalizeSessionTitle(
      input.title ?? `${harnessLabel(input.harness)} · ${repository.displayName}`,
      mainT('session.untitled')
    )

    let baseRef = gitState.headRef
    let baseOid = gitState.headOid
    let remoteTracking: RemoteTrackingRef | null = null
    if (options.base) {
      const oid = options.base.oid.trim()
      if (oid.length === 0 || !(await this.commitExists(repository.path, oid, target))) {
        throw new SessionServiceError(
          makeAppError('INVALID_ARGUMENT', 'The requested base commit does not exist.', {
            context: { repoId: repository.id }
          })
        )
      }
      baseRef = options.base.ref
      baseOid = oid
    } else if (input.startFrom !== undefined) {
      if (!isValidStartRef(input.startFrom)) {
        throw new SessionServiceError(
          makeAppError('INVALID_ARGUMENT', 'The start-from ref is not valid.', {
            context: { branch: input.startFrom }
          })
        )
      }
      const resolved = await this.deps.branches.resolveStartRef(
        repository.id,
        input.startFrom,
        { refreshRemote: true }
      )
      if (resolved === null) {
        throw new SessionServiceError(
          makeAppError('START_REF_NOT_FOUND', 'The start-from ref does not exist.', {
            context: { branch: input.startFrom }
          })
        )
      }
      baseRef = resolved.baseRef
      baseOid = resolved.baseOid
      remoteTracking = resolved.remoteTracking
    }

    let branch = branchNameForSession(sessionId)
    if (input.branchName !== undefined) {
      if (!isValidBranchName(input.branchName)) {
        throw new SessionServiceError(
          makeAppError('INVALID_ARGUMENT', 'The branch name is not valid.', {
            context: { branch: input.branchName }
          })
        )
      }
      const checked = await this.deps.gitWorktrees.checkBranchName(
        repository.path,
        input.branchName,
        target
      )
      if (!checked.ok) {
        throw new SessionServiceError(
          makeAppError('INVALID_ARGUMENT', 'Git rejected the branch name.', {
            detail: checked.detail,
            context: { branch: input.branchName }
          })
        )
      }
      if (
        (await this.deps.gitWorktrees.branchExists(repository.path, input.branchName, target)) ||
        this.deps.worktrees.findBranch(input.branchName) !== null
      ) {
        throw new SessionServiceError(
          makeAppError('BRANCH_EXISTS', 'That branch already exists.', {
            context: { branch: input.branchName }
          })
        )
      }
      branch = input.branchName
    }
    // The managed root belongs to the repository's host: a WSL repository's
    // sessions live on the guest filesystem, under the guest worktree root.
    const worktreeRoot = await this.deps.gitWorktrees.worktreeRootFor(target)
    const worktreeId = newWorktreeId()
    const worktreePath = this.deps.gitWorktrees.worktreePathFor(
      repository.id,
      worktreeId,
      worktreeRoot
    )
    const initial: PersistedSessionObservation = {
      lastObservedState: 'starting',
      lastObservedExitCode: null,
      lastObservedError: null,
      lastObservedIncarnationId: null,
      lastObservedAt: createdAt
    }
    const worktree: SessionWorktreeRecord = {
      id: worktreeId,
      sessionId,
      repoId: repository.id,
      path: worktreePath,
      branch,
      baseRef,
      baseOid,
      state: 'creating',
      error: null,
      createdAt,
      updatedAt: createdAt
    }

    // Persist intent before touching Git: a crash may leave an unstarted
    // worktree, but never a running PTY whose checkout is unrecorded.
    this.deps.database.transaction(() => {
      // Authoritative tombstone check: it shares the write transaction with the
      // insert, so a removal that commits after this read either includes the
      // new session in its manifest or sees it here and refuses.
      if (this.deps.repositories.isRemoving(repository.id)) {
        throw new SessionServiceError(repositoryRemovingError(repository.id))
      }
      this.deps.sessions.insert({
        id: sessionId,
        workspaceId: workspace.id,
        harness: input.harness,
        title,
        role: options.role ?? 'interactive',
        approvalMode,
        createdAt,
        lastActiveAt: createdAt,
        observation: initial
      })
      this.deps.worktrees.insert(worktree)
      this.deps.worktrees.insertBranch({
        branch,
        repoId: repository.id,
        worktreeId: worktree.id,
        sessionId,
        taskId: null,
        kind: 'session',
        baseOid: worktree.baseOid,
        createdAt
      })
    })

    const cwd = worktreePath
    // The worktree is now registered in the guest, so the terminal's guest
    // directory is known; only the argv changes, not the validated distro.
    const pathALaunch = pathAPreflight
      ? {
          ...pathAPreflight,
          args: buildWslTerminalArgs(pathAPreflight.distro, worktreePath)
        }
      : null
    /**
     * Provisioning and launching fail for different reasons and must not share
     * one worktree verdict. A Git failure can leave the checkout unusable; a
     * spawn failure says nothing about it. The old single catch marked every
     * failure `failed`, which is what showed a "Git does not recognise this
     * directory" panel for a Host crash.
     */
    try {
      await this.deps.gitWorktrees.create({
        primaryRoot: repository.path,
        path: worktreePath,
        branch,
        baseOid: worktree.baseOid,
        target
      })
    } catch (error) {
      this.freshCheckouts.delete(sessionId)
      const createError = this.withStage(this.startFailure(error), 'worktree-create')
      // A timeout can hide a checkout that was actually created. Give the
      // repair ladder one chance before declaring the workspace unusable.
      const health = await this.worktreeHealth.ensureHealthy(worktree).catch(() => null)
      if (health?.kind !== 'healthy' && health?.kind !== 'repaired') {
        const finalError =
          health?.kind === 'fatal' && health.error.code === 'WORKTREE_UNRECOVERABLE'
            ? health.error
            : createError
        this.deps.worktrees.updateState(sessionId, 'failed', finalError, this.now())
        this.recordFailedStart(sessionId, finalError)
        throw new SessionServiceError(finalError)
      }
    }
    this.deps.worktrees.updateState(sessionId, 'created', null, this.now())

    try {
      // the reference implementation parity: only a branch whose name matches the remote branch adopts
      // its upstream. Generated session branches stay untracked.
      if (remoteTracking !== null && branch === remoteTracking.branch) {
        await this.deps.gitWorktrees.setBranchUpstream({
          primaryRoot: repository.path,
          worktreePath,
          branch,
          upstreamRef: remoteTracking.fullRef,
          target
        })
      }
      // The create path has just proved this checkout. Let the first attach reuse
      // that proof instead of re-running the same guest inspection.
      this.freshCheckouts.set(sessionId, {
        path: worktreePath,
        branch,
        verifiedAt: this.now(),
        pathALaunch
      })
      await this.prepareWorkspaceTrust(
        input.harness,
        target,
        worktreePath,
        approvalMode === 'unattended'
      )

      // The prewarm was started before detection; by now it usually has already
      // finished, so this await is normally free.
      if (hostPrewarm !== null) await hostPrewarm

      /**
       * Two routes, chosen by persisted intent:
       *
       *   Path A — a local WSL terminal: the **desktop** Host spawns `wsl.exe`,
       *            the PTY cwd is machine-local, and the guest shell starts in the
       *            worktree. No relay, no managed Guest Host.
       *   Path B — a coding Agent: the managed Guest Host reached by the W5 relay,
       *            exactly as W7 wired it.
       */
      return await this.launchPty({
        sessionId,
        harness: input.harness,
        cwd,
        target,
        pathA,
        pathALaunch,
        detection,
        launchSpec,
        cols: input.cols,
        rows: input.rows,
        markReady: () =>
          this.deps.worktrees.updateState(sessionId, 'ready', null, this.now())
      })
    } catch (error) {
      // Nothing is deleted, and the checkout keeps its `created` state: the
      // next start attempt reuses it instead of showing a worktree failure.
      this.freshCheckouts.delete(sessionId)
      const appError = this.withStage(this.startFailure(error), 'launch')
      this.recordFailedStart(sessionId, appError)
      throw new SessionServiceError(appError)
    }
  }

  /**
   * Starts a session directly in the repository's primary checkout.
   *
   * The default checkout is shared with the user and any other sessions opened
   * there, so the session row has no worktree link and owns no branch. Removing
   * the session therefore removes only the row; the checkout and its branch are
   * never iCode's to delete. Files and Source Control resolve this session back
   * to the same workspace path.
   */
  private async createInDefaultCheckout(
    input: CreateSessionInput,
    options: {
      role?: SessionRole
      base?: { ref: string | null; oid: string }
    },
    context: {
      repository: RepositoryRecord
      workspace: WorkspaceRecord
      target: ExecutionTarget
      pathA: boolean
      pathAPreflight: PathALaunch | null
      detection: HarnessDetectionResult | null
      launchSpec: { args: string[]; env: Record<string, string> }
      hostPrewarm: Promise<void> | null
    }
  ): Promise<SessionSummary> {
    const {
      repository,
      workspace,
      target,
      pathA,
      pathAPreflight,
      detection,
      launchSpec,
      hostPrewarm
    } = context
    const approvalMode = input.approvalMode ?? DEFAULT_APPROVAL_MODE
    if (
      input.worktreeId !== undefined ||
      input.startFrom !== undefined ||
      input.branchName !== undefined ||
      options.base !== undefined
    ) {
      throw new SessionServiceError(
        makeAppError(
          'INVALID_ARGUMENT',
          'A default-checkout session cannot use a worktree, start-from ref, branch name, or base commit.',
          { context: { repoId: repository.id } }
        )
      )
    }
    if (options.role === 'supervisor') {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'The supervisor session must run in an isolated worktree.', {
          context: { repoId: repository.id }
        })
      )
    }
    await this.requireDirectory(workspace.path, target)

    const sessionId = this.makeSessionId()
    const createdAt = this.now()
    const title = normalizeSessionTitle(
      input.title ?? `${harnessLabel(input.harness)} · ${repository.displayName}`,
      mainT('session.untitled')
    )
    const initial: PersistedSessionObservation = {
      lastObservedState: 'starting',
      lastObservedExitCode: null,
      lastObservedError: null,
      lastObservedIncarnationId: null,
      lastObservedAt: createdAt
    }

    this.deps.database.transaction(() => {
      // Authoritative tombstone check: it shares the write transaction with the
      // insert, so a removal that commits after this read either includes the
      // new session in its manifest or sees it here and refuses.
      if (this.deps.repositories.isRemoving(repository.id)) {
        throw new SessionServiceError(repositoryRemovingError(repository.id))
      }
      this.deps.sessions.insert({
        id: sessionId,
        workspaceId: workspace.id,
        harness: input.harness,
        title,
        role: options.role ?? 'interactive',
        approvalMode,
        createdAt,
        lastActiveAt: createdAt,
        observation: initial
      })
    })

    // Path A already proved the checkout in the guest; only the argv changes,
    // not the validated distro.
    const pathALaunch = pathAPreflight
      ? {
          ...pathAPreflight,
          args: buildWslTerminalArgs(pathAPreflight.distro, workspace.path)
        }
      : null
    try {
      await this.prepareWorkspaceTrust(
        input.harness,
        target,
        workspace.path,
        approvalMode === 'unattended'
      )
      if (hostPrewarm !== null) await hostPrewarm
      return await this.launchPty({
        sessionId,
        harness: input.harness,
        cwd: workspace.path,
        target,
        pathA,
        pathALaunch,
        detection,
        launchSpec,
        cols: input.cols,
        rows: input.rows,
        // There is no worktree whose state can become ready.
        markReady: () => undefined
      })
    } catch (error) {
      // The shared checkout is not this session's to mark failed.
      const appError = this.startFailure(error)
      this.recordFailedStart(sessionId, appError)
      throw new SessionServiceError(appError)
    }
  }

  /**
   * Starts a session in a worktree that already exists.
   *
   * The checkout is shared state: inspection failures refuse the new session,
   * but a failed PTY never marks the worktree failed for the sessions already
   * running in it. Only the new session row records that failure.
   */
  private async createInExistingWorktree(
    input: CreateSessionInput,
    options: {
      role?: SessionRole
      base?: { ref: string | null; oid: string }
    },
    context: {
      repository: RepositoryRecord
      workspace: WorkspaceRecord
      target: ExecutionTarget
      pathA: boolean
      pathAPreflight: PathALaunch | null
      detection: HarnessDetectionResult | null
      launchSpec: { args: string[]; env: Record<string, string> }
      hostPrewarm: Promise<void> | null
    }
  ): Promise<SessionSummary> {
    const {
      repository,
      workspace,
      target,
      pathA,
      pathAPreflight,
      detection,
      launchSpec,
      hostPrewarm
    } = context
    const approvalMode = input.approvalMode ?? DEFAULT_APPROVAL_MODE
    if (
      options.base !== undefined ||
      input.startFrom !== undefined ||
      input.branchName !== undefined
    ) {
      throw new SessionServiceError(
        makeAppError(
          'INVALID_ARGUMENT',
          'A base branch or branch name cannot be combined with an existing worktree.',
          { context: { repoId: repository.id, worktreeId: input.worktreeId ?? '' } }
        )
      )
    }
    const worktreeId = parseWorktreeId(input.worktreeId ?? '')
    if (!worktreeId) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Invalid worktree ID.', {
          context: { worktreeId: input.worktreeId ?? '' }
        })
      )
    }
    const record = this.deps.worktrees.findById(worktreeId)
    if (record === null || String(record.repoId) !== String(repository.id)) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'That worktree does not belong to this repository.', {
          context: { repoId: repository.id, worktreeId }
        })
      )
    }
    if (record.state === 'creating') {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'That worktree is still being created.', {
          context: { worktreeId, path: record.path }
        })
      )
    }
    /**
     * A previous failure is a historical verdict, not a gate. Repair the
     * checkout first; only a checkout the ladder cannot recover refuses the
     * session. When the probe could not answer, the inspection below remains
     * the authority and preserves its specific error.
     */
    const health = await this.worktreeHealth.ensureHealthy(record)
    if (health.kind === 'fatal') {
      throw new SessionServiceError(health.error)
    }
    const inspection = await this.deps.gitWorktrees
      .inspect({
        primaryRoot: repository.path,
        path: record.path,
        branch: record.branch,
        target
      })
      .catch((error: unknown) => {
        throw new SessionServiceError(
          makeAppError('GIT_READ_FAILED', 'The worktree could not be inspected.', {
            detail: error instanceof Error ? error.message : String(error),
            context: { worktreeId, path: record.path }
          })
        )
      })
    if (!inspection.pathExists) {
      throw new SessionServiceError(
        makeAppError('WORKTREE_MISSING', 'The isolated worktree is missing.', {
          detail: 'Restore the worktree from its retained branch before starting another session in it.',
          context: { worktreeId, path: record.path, branch: record.branch }
        })
      )
    }
    if (!inspection.registered) {
      throw new SessionServiceError(
        makeAppError('WORKTREE_INCONSISTENT', 'The worktree directory is not registered with Git.', {
          detail: record.path,
          context: { worktreeId, branch: record.branch }
        })
      )
    }

    const sessionId = this.makeSessionId()
    const createdAt = this.now()
    const title = normalizeSessionTitle(
      input.title ?? `${harnessLabel(input.harness)} · ${repository.displayName}`,
      mainT('session.untitled')
    )
    const initial: PersistedSessionObservation = {
      lastObservedState: 'starting',
      lastObservedExitCode: null,
      lastObservedError: null,
      lastObservedIncarnationId: null,
      lastObservedAt: createdAt
    }

    // The session and its link are one transaction: a crash cannot leave a
    // running PTY whose checkout association is missing.
    this.deps.database.transaction(() => {
      if (this.deps.repositories.isRemoving(repository.id)) {
        throw new SessionServiceError(repositoryRemovingError(repository.id))
      }
      this.deps.sessions.insert({
        id: sessionId,
        workspaceId: workspace.id,
        harness: input.harness,
        title,
        role: options.role ?? 'interactive',
        approvalMode,
        createdAt,
        lastActiveAt: createdAt,
        observation: initial
      })
      this.deps.worktrees.linkSession(sessionId, worktreeId)
    })

    const pathALaunch = pathAPreflight
      ? {
          ...pathAPreflight,
          args: buildWslTerminalArgs(pathAPreflight.distro, record.path)
        }
      : null
    this.freshCheckouts.set(sessionId, {
      path: record.path,
      branch: record.branch,
      verifiedAt: this.now(),
      pathALaunch
    })
    try {
      await this.prepareWorkspaceTrust(
        input.harness,
        target,
        record.path,
        approvalMode === 'unattended'
      )
      if (hostPrewarm !== null) await hostPrewarm
      return await this.launchPty({
        sessionId,
        harness: input.harness,
        cwd: record.path,
        target,
        pathA,
        pathALaunch,
        detection,
        launchSpec,
        cols: input.cols,
        rows: input.rows,
        markReady: () =>
          this.deps.worktrees.updateStateById(worktreeId, 'ready', null, this.now())
      })
    } catch (error) {
      // The shared checkout is not this session's to mark failed.
      this.freshCheckouts.delete(sessionId)
      const appError = this.startFailure(error)
      this.recordFailedStart(sessionId, appError)
      throw new SessionServiceError(appError)
    }
  }

  /**
   * Spawns the PTY for a session whose row is already durable.
   *
   * `markReady` runs after the process is confirmed and before the summary is
   * built, so the returned status reflects a live session in a ready worktree.
   */
  private async launchPty(input: {
    sessionId: SessionId
    harness: HarnessId
    cwd: string
    target: ExecutionTarget
    pathA: boolean
    pathALaunch: PathALaunch | null
    detection: HarnessDetectionResult | null
    launchSpec: { args: string[]; env: Record<string, string> }
    cols: number
    rows: number
    markReady: () => void
  }): Promise<SessionSummary> {
    /**
     * Two routes, chosen by persisted intent:
     *
     *   Path A — a local WSL terminal: the **desktop** Host spawns `wsl.exe`,
     *            the PTY cwd is machine-local, and the guest shell starts in the
     *            worktree. No relay, no managed Guest Host.
     *   Path B — a coding Agent: the managed Guest Host reached by the W5 relay,
     *            exactly as W7 wired it.
     */
    let integrationEnv: Record<string, string> = {}
    if (!input.pathA) {
      try {
        const prepared = await this.deps.prepareIntegration?.(
          input.harness,
          input.target,
          input.detection
        )
        if (prepared) integrationEnv = prepared
      } catch {
        // Integration setup is advisory; the PTY must still start.
      }
    }

    const proxyEnv = (await this.deps.proxyEnv?.(input.target, input.pathA)) ?? {}

    const created = input.pathA
      ? await this.deps.host.createOrAttach(
          {
            sessionId: input.sessionId,
            // A ConPTY cannot start in a Linux path; the guest directory is
            // entered by the child script instead.
            cwd: input.pathALaunch!.ptyCwd,
            command: input.pathALaunch!.command,
            args: input.pathALaunch!.args,
            ...(Object.keys(proxyEnv).length > 0 ? { env: proxyEnv } : {}),
            cols: input.cols,
            rows: input.rows
          },
          // The desktop Host: Path A is deliberately not routed through W5.
          LOCAL_TARGET
        )
      : await this.deps.host.createOrAttach(
          {
            sessionId: input.sessionId,
            cwd: input.cwd,
            command: input.detection!.command!.command,
            args: withLaunchArgs(input.detection!.command!, input.launchSpec.args).args,
            env: { ...input.launchSpec.env, ...integrationEnv, ...proxyEnv },
            cols: input.cols,
            rows: input.rows
          },
          input.target
        )
    this.currentIncarnations.set(input.sessionId, created.incarnationId)
    this.deps.onIncarnation?.(input.sessionId, created.incarnationId)
    const observation: PersistedSessionObservation = {
      lastObservedState: 'live',
      lastObservedExitCode: null,
      lastObservedError: null,
      lastObservedIncarnationId: toPtyIncarnationId(created.incarnationId),
      lastObservedAt: this.now()
    }
    this.deps.sessions.recordObservation(input.sessionId, observation)
    input.markReady()
    const row = this.deps.sessions.findById(sessionIdParse(input.sessionId))!
    const summary = this.toSummary(
      row,
      {
        state: 'live',
        authority: 'host',
        reason: 'host_live',
        incarnationId: toPtyIncarnationId(created.incarnationId),
        exitCode: null,
        error: null
      },
      true
    )
    this.emit({ type: 'state', session: summary })
    return summary
  }

  /** Tags an error with the phase that produced it, for logs and diagnostics. */
  private withStage(error: AppError, stage: 'worktree-create' | 'launch'): AppError {
    return { ...error, context: { ...(error.context ?? {}), stage } }
  }

  private startFailure(error: unknown): AppError {
    if (error instanceof SessionServiceError) return error.appError
    if (error instanceof HostRequestError) {
      return errorFromHost(error, 'The session could not be started.')
    }
    return makeAppError('SPAWN_FAILED', 'The session process could not be started.', {
      detail: error instanceof Error ? error.message : String(error)
    })
  }

  private recordFailedStart(sessionId: SessionId, appError: AppError): void {
    const failed: PersistedSessionObservation = {
      lastObservedState: 'failed',
      lastObservedExitCode: null,
      lastObservedError: appError,
      lastObservedIncarnationId: null,
      lastObservedAt: this.now()
    }
    this.deps.sessions.recordObservation(sessionId, failed)
    this.emit({
      type: 'state',
      session: this.toSummary(this.deps.sessions.findById(sessionId)!, {
        state: 'failed',
        authority: 'persisted',
        reason: 'host_failed',
        incarnationId: null,
        exitCode: null,
        error: appError
      })
    })
  }

  async attach(sessionId: string): Promise<TerminalAttachPayload> {
    return this.attachOrPeek(sessionId, true)
  }

  /** Read a session's snapshot without marking it observed or emitting recovery. */
  async preview(sessionId: string): Promise<TerminalAttachPayload> {
    return this.attachOrPeek(sessionId, false)
  }

  private async attachOrPeek(
    sessionId: string,
    observe: boolean
  ): Promise<TerminalAttachPayload> {
    const row = this.requireRow(sessionId)
    const checkout = await this.resolveCheckout(row, { allowFreshCheckout: true })
    const target = this.targetForSession(row)
    // A Path A terminal lives on the desktop Host with a machine-local cwd; a
    // Linux path here would make the attach fail its own cwd check.
    const pathA = this.isPathATerminal(row.harness, target)
      ? (this.freshPathALaunch(row.id, checkout.path) ??
        (await this.requirePathATerminal(target, checkout.path)))
      : null

    if (observe) this.emitRecovery(sessionId, 'starting')
    let attached: CreateOrAttachPayload
    try {
      attached = await this.deps.host.createOrAttach(
        {
          sessionId,
          cwd: pathA?.ptyCwd ?? checkout.path,
          // attachOnly never spawns, so the command is required by the protocol
          // but not executed. Restart resolves the harness command again.
          command: resolvedShellCommand(),
          cols: attachedDimensions(row).cols,
          rows: attachedDimensions(row).rows,
          attachOnly: true
        },
        pathA ? LOCAL_TARGET : target
      )
    } catch (error) {
      const appError = errorFromHost(error, 'Could not attach to the session.')
      if (appError.code === 'SESSION_NOT_FOUND') {
        this.markUnavailable(row, appError)
        throw new SessionServiceError(
          makeAppError('SESSION_NOT_FOUND', 'The terminal host no longer owns this session.', {
            detail: appError.detail,
            context: { sessionId }
          })
        )
      }
      if (appError.code === 'HOST_UNREACHABLE') {
        this.markUnavailable(row, appError)
      }
      throw new SessionServiceError(appError)
    }

    /**
     * The Host is authoritative for the process, so a disagreement about the
     * working directory must not be presented as consistent.
     *
     * Which directory to expect depends on the route: a Path A terminal's PTY
     * starts in a machine-local directory (a ConPTY cannot chdir to a Linux path)
     * and enters the guest worktree from inside; a Path B PTY *is* the guest
     * process, so its cwd is the worktree itself.
     */
    const expectedCwd = pathA?.ptyCwd ?? checkout.path
    if (pathA === null && checkout.record !== null && !samePath(attached.cwd, expectedCwd)) {
      throw new SessionServiceError(
        makeAppError('WORKTREE_INCONSISTENT', 'The Host process is not running in the recorded worktree.', {
          detail: `${attached.cwd} != ${expectedCwd}`,
          context: { sessionId }
        })
      )
    }
    if (pathA !== null && !samePath(attached.cwd, expectedCwd)) {
      // Path A: the PTY must be the one this route starts, or the terminal is not
      // the WSL terminal iCode claims it is.
      throw new SessionServiceError(
        makeAppError('WORKTREE_INCONSISTENT', 'The WSL terminal is not running in its expected directory.', {
          detail: `${attached.cwd} != ${expectedCwd}`,
          context: { sessionId }
        })
      )
    }

    if (observe) {
      this.currentIncarnations.set(sessionId, attached.incarnationId)
      this.deps.onIncarnation?.(sessionId, attached.incarnationId)
      const observation: PersistedSessionObservation = {
        lastObservedState: attached.status === 'starting' ? 'starting' : attached.status === 'live' ? 'live' : attached.status === 'failed' ? 'failed' : 'exited',
        lastObservedExitCode: attached.exitCode,
        lastObservedError: attached.status === 'failed' ? row.observation.lastObservedError : null,
        lastObservedIncarnationId: toPtyIncarnationId(attached.incarnationId),
        lastObservedAt: this.now()
      }
      this.deps.sessions.recordObservation(sessionIdParse(sessionId), observation)
    }

    return {
      sessionId: attached.sessionId,
      incarnationId: attached.incarnationId,
      cols: attached.snapshot.cols,
      rows: attached.snapshot.rows,
      snapshot: attached.snapshot.data,
      seq: attached.snapshot.seq,
      alternateScreen: attached.snapshot.alternateScreen,
      cursor: attached.snapshot.cursor,
      scrollbackLines: attached.snapshot.scrollbackLines,
      truncated: attached.snapshot.truncated
    }
  }

  async write(sessionId: string, incarnationId: string, data: string): Promise<void> {
    const row = this.requireRow(sessionId)
    this.assertIncarnation(row, incarnationId)
    try {
      await this.deps.host.write(
        sessionId,
        incarnationId,
        data,
        this.hostTargetFor(row.harness, this.targetForSession(row))
      )
    } catch (error) {
      const appError = errorFromHost(error, 'The terminal did not accept input.')
      if (appError.code === 'SESSION_NOT_FOUND') {
        // Could be a stale incarnation or a host that forgot the session.
        if (row.observation.lastObservedIncarnationId !== null &&
            row.observation.lastObservedIncarnationId !== incarnationId) {
          throw new SessionServiceError(
            makeAppError('SESSION_NOT_FOUND', 'This terminal belongs to a previous process.', {
              detail: 'Re-attach to the current incarnation.',
              context: { sessionId }
            })
          )
        }
        this.markUnavailable(row, appError)
      }
      throw new SessionServiceError(appError)
    }
  }

  async resize(
    sessionId: string,
    incarnationId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    const row = this.requireRow(sessionId)
    this.assertIncarnation(row, incarnationId)
    try {
      await this.deps.host.resize(
        sessionId,
        incarnationId,
        cols,
        rows,
        this.hostTargetFor(row.harness, this.targetForSession(row))
      )
    } catch (error) {
      const appError = errorFromHost(error, 'The terminal could not be resized.')
      if (appError.code === 'SESSION_NOT_FOUND') this.markUnavailable(row, appError)
      throw new SessionServiceError(appError)
    }
  }

  async stop(sessionId: string): Promise<void> {
    const row = this.requireRow(sessionId)
    try {
      await this.deps.host.kill(
        sessionId,
        this.hostTargetFor(row.harness, this.targetForSession(row))
      )
    } catch (error) {
      const appError = errorFromHost(error, 'The session could not be stopped.')
      if (appError.code === 'SESSION_NOT_FOUND') {
        // Already gone: idempotent stop, but record the truth.
        this.markUnavailable(row, appError)
        return
      }
      throw new SessionServiceError(appError)
    }
    // Exit truth arrives as a host event; do not invent an exit code here.
  }

  /**
   * Stops a session and confirms the owning host no longer reports it.
   *
   * Repository removal uses this before deleting the session row: a live PTY
   * must never outlive its metadata. The host target is resolved from the row,
   * so a Path A WSL shell is confirmed on the local host that actually owns it.
   * A bounded timeout keeps an unresponsive host from blocking the worker
   * forever; the caller records that as `waiting_host` and retries.
   */
  async stopAndWait(sessionId: string, timeoutMs = 5000): Promise<void> {
    const row = this.requireRow(sessionId)
    const target = this.targetForSession(row)
    const hostTarget = this.hostTargetFor(row.harness, target)
    await this.stop(sessionId)
    await this.waitForStop(sessionId, hostTarget, timeoutMs)
  }

  async restart(
    sessionId: string,
    options: { resume?: boolean } = {}
  ): Promise<SessionSummary> {
    const row = this.requireRow(sessionId)
    this.assertRepoNotRemoving(row)
    const approvalMode = row.approvalMode ?? DEFAULT_APPROVAL_MODE
    // A restart re-validates the checkout and may replace the PTY; the create-time
    // grant must not hide a worktree that changed since.
    this.freshCheckouts.delete(sessionId)
    // Validate the recorded checkout before killing anything: restart must
    // never stop a healthy PTY and then discover there is nowhere to start.
    const checkout = await this.resolveCheckout(row)
    const target = this.targetForSession(row)
    const pathA = this.isPathATerminal(row.harness, target)
      ? await this.requirePathATerminal(target, checkout.path)
      : null
    // Path A re-runs the distro shell, so it resolves no harness: the terminal's
    // shell is decided inside the guest.
    const detection = pathA === null ? await this.requireHarness(row.harness, target) : null
    const hostTarget = pathA === null ? target : LOCAL_TARGET
    const launchSpec = this.launchSpecFor(row.harness, target, detection, approvalMode)
    const launchArgs = [
      ...launchSpec.args,
      ...(options.resume === true ? wakePlan(row.harness, row.resumeToken).args : [])
    ]
    const repository = checkout.record === null
      ? null
      : this.deps.repositories.findById(checkout.record.repoId)
    if (checkout.record !== null && repository === null) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session repository is missing.', { context: { sessionId } })
      )
    }

    // Prepare trust before stopping the old PTY: a strict unattended failure
    // must leave the running session intact rather than producing a dead one.
    await this.prepareWorkspaceTrust(
      row.harness,
      target,
      checkout.path,
      approvalMode === 'unattended'
    )

    let previous: SessionInfo | undefined
    try {
      const list = await this.deps.host.listSessions(hostTarget)
      previous = list.sessions.find((entry) => entry.sessionId === sessionId)
    } catch (error) {
      throw new SessionServiceError(errorFromHost(error, 'Could not query the terminal host.'))
    }

    if (previous && (previous.status === 'live' || previous.status === 'starting')) {
      try {
        await this.deps.host.kill(sessionId, hostTarget)
      } catch (error) {
        throw new SessionServiceError(errorFromHost(error, 'The running session could not be stopped.'))
      }
      await this.waitForStop(sessionId, hostTarget)
    }

    let integrationEnv: Record<string, string> = {}
    if (pathA === null) {
      try {
        const prepared = await this.deps.prepareIntegration?.(row.harness, target, detection)
        if (prepared) integrationEnv = prepared
      } catch {
        // Integration setup is advisory; the PTY must still start.
      }
    }
    const proxyEnv = (await this.deps.proxyEnv?.(target, pathA !== null)) ?? {}

    this.emitRecovery(sessionId, 'starting')
    let created: CreateOrAttachPayload
    try {
      created = await this.deps.host.createOrAttach(
        {
          sessionId,
          cwd: pathA?.ptyCwd ?? checkout.path,
          command: pathA?.command ?? detection!.command!.command,
          args:
            pathA?.args ??
            withLaunchArgs(detection!.command!, launchArgs).args,
          env:
            pathA === null
              ? { ...launchSpec.env, ...integrationEnv, ...proxyEnv }
              : Object.keys(proxyEnv).length > 0
                ? proxyEnv
                : undefined,
          cols: previous?.cols ?? 100,
          rows: previous?.rows ?? 30
        },
        hostTarget
      )
    } catch (error) {
      throw new SessionServiceError(
        error instanceof HostRequestError
          ? errorFromHost(error, 'The session could not be restarted.')
          : makeAppError('SPAWN_FAILED', 'The session process could not be restarted.', {
              detail: error instanceof Error ? error.message : String(error)
            })
      )
    }

    if (created.created === false) {
      // The host still considers the old PTY live.
      throw new SessionServiceError(
        makeAppError('INTERNAL', 'The previous terminal is still running; restart was refused.', {
          context: { sessionId, incarnationId: created.incarnationId }
        })
      )
    }

    this.currentIncarnations.set(sessionId, created.incarnationId)
    this.deps.onIncarnation?.(sessionId, created.incarnationId)
    this.deps.sessions.setSleeping(row.id, null)
    const awakeRow = { ...row, sleepingAt: null }
    const observation: PersistedSessionObservation = {
      lastObservedState: 'live',
      lastObservedExitCode: null,
      lastObservedError: null,
      lastObservedIncarnationId: toPtyIncarnationId(created.incarnationId),
      lastObservedAt: this.now()
    }
    this.deps.sessions.recordObservation(row.id, observation)
    if (checkout.record !== null) {
      this.deps.worktrees.updateState(sessionId, 'ready', null, this.now())
    }
    const summary = this.toSummary(
      { ...awakeRow, observation },
      {
        state: 'live',
        authority: 'host',
        reason: 'host_live',
        incarnationId: toPtyIncarnationId(created.incarnationId),
        exitCode: null,
        error: null
      },
      true
    )
    this.emit({ type: 'state', session: summary })
    return summary
  }

  /**
   * Reopens a non-live session with its harness-native resume command.
   *
   * Restart is deliberately a fresh process; Resume is the explicit
   * continuation path. It requires a captured conversation token and never
   * guesses "the most recent conversation", so it cannot silently reopen an
   * unrelated session. Explicitly slept sessions use Wake instead.
   */
  async resume(sessionId: string): Promise<SessionSummary> {
    const row = this.requireRow(sessionId)
    this.assertRepoNotRemoving(row)
    if (row.sleepingAt !== null) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This session is sleeping. Wake it to resume.', {
          context: { sessionId }
        })
      )
    }
    if (row.resumeToken === null) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This session has no captured conversation to resume.', {
          context: { sessionId }
        })
      )
    }
    if (!wakePlan(row.harness, row.resumeToken).resumesConversation) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This harness cannot resume a conversation.', {
          context: { sessionId, harness: row.harness }
        })
      )
    }
    // A resume must not kill a healthy process. The UI hides Resume on a live
    // session, but the action must hold when a stale client asks anyway.
    if (this.currentIncarnations.has(sessionId)) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This session is still running; stop it before resuming.', {
          context: { sessionId }
        })
      )
    }
    return this.restart(sessionId, { resume: true })
  }

  /**
   * Hibernate a live session: stop the PTY (freeing CPU/memory) and persist the
   * sleep intent. The worktree, branch, title and resume token stay. Wake uses
   * the harness-specific resume command; nothing here pretends the process was
   * suspended.
   */
  async sleep(sessionId: string): Promise<SessionSummary> {
    const row = this.requireRow(sessionId)
    const target = this.targetForSession(row)
    const hostTarget = this.hostTargetFor(row.harness, target)

    let previous: SessionInfo | undefined
    try {
      const list = await this.deps.host.listSessions(hostTarget)
      previous = list.sessions.find((entry) => entry.sessionId === sessionId)
    } catch (error) {
      throw new SessionServiceError(errorFromHost(error, 'Could not query the terminal host.'))
    }
    if (!previous || (previous.status !== 'live' && previous.status !== 'starting')) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Only a live session can be slept.', {
          context: { sessionId }
        })
      )
    }

    try {
      await this.deps.host.kill(sessionId, hostTarget)
    } catch (error) {
      throw new SessionServiceError(
        errorFromHost(error, 'The running session could not be stopped for sleep.')
      )
    }
    await this.waitForStop(sessionId, hostTarget, 10_000)

    const sleepingAt = this.now()
    this.deps.sessions.setSleeping(row.id, sleepingAt)
    this.deps.onIncarnation?.(sessionId, null)
    const observation: PersistedSessionObservation = {
      lastObservedState: 'exited',
      lastObservedExitCode: previous.exitCode ?? null,
      lastObservedError: null,
      lastObservedIncarnationId:
        (previous.incarnationId as PtyIncarnationId | undefined) ??
        row.observation.lastObservedIncarnationId,
      lastObservedAt: sleepingAt
    }
    this.deps.sessions.recordObservation(row.id, observation)
    const summary = this.toSummary({ ...row, sleepingAt, observation }, {
      state: 'exited',
      authority: 'host',
      reason: 'host_exited',
      incarnationId: observation.lastObservedIncarnationId,
      exitCode: observation.lastObservedExitCode,
      error: null
    })
    this.emit({ type: 'state', session: summary })
    return summary
  }

  /**
   * Sleep every live session before an update replaces the terminal host.
   *
   * A session whose own host cannot be queried still blocks the operation:
   * stopping processes we cannot account for is worse than deferring the
   * update. Historical `unavailable` rows do not block; they are records, not
   * processes. A live orphan is stopped only after the user consented to stop
   * live sessions; it cannot be slept (there is no row to resume), and the
   * restart dialog lists it by command so the consent is explicit.
   */
  async sleepLiveSessions(options: { concurrency?: number } = {}): Promise<UpdateSleepResult> {
    const view = await this.list()
    const { live, unaccounted, liveOrphans } = this.updateCandidates(view)
    if (unaccounted.length > 0) {
      // Do not sleep a subset while some processes are unaccounted for.
      return {
        slept: 0,
        failed: unaccounted.length,
        unreachable: unaccounted.length,
        liveOrphans: liveOrphans.length,
        stoppedOrphans: 0,
        detail:
          `${unaccounted.length} session(s) may still be running but their host could not be queried: ` +
          unaccounted.map(describeSessionForUpdate).join('; ')
      }
    }

    let slept = 0
    const failed: SessionSummary[] = []
    const wide = Math.max(1, options.concurrency ?? 4)
    for (let offset = 0; offset < live.length; offset += wide) {
      const batch = live.slice(offset, offset + wide)
      await Promise.all(
        batch.map(async (session) => {
          try {
            await this.sleep(session.id)
            slept += 1
          } catch {
            const current = await this.get(session.id).catch(() => null)
            if (current !== null && isActiveSessionState(current.state)) {
              failed.push(session)
            }
          }
        })
      )
    }

    if (failed.length > 0) {
      return {
        slept,
        failed: failed.length,
        unreachable: 0,
        liveOrphans: liveOrphans.length,
        stoppedOrphans: 0,
        detail:
          `${failed.length} of ${live.length} live session(s) could not be slept: ` +
          failed.map(describeSessionForUpdate).join('; ') +
          (slept > 0 ? ` (${slept} session(s) were already stopped)` : '')
      }
    }

    let stoppedOrphans = 0
    const orphanFailures: OrphanedHostSession[] = []
    for (const orphan of liveOrphans) {
      const target = this.hostSessionTargets.get(orphan.sessionId)
      if (target === undefined) {
        orphanFailures.push(orphan)
        continue
      }
      try {
        await this.deps.host.kill(orphan.sessionId, target)
        stoppedOrphans += 1
      } catch {
        orphanFailures.push(orphan)
      }
    }

    return {
      slept,
      failed: orphanFailures.length,
      unreachable: 0,
      liveOrphans: liveOrphans.length,
      stoppedOrphans,
      detail:
        orphanFailures.length > 0
          ? `${orphanFailures.length} unregistered terminal process(es) could not be stopped: ` +
            orphanFailures.map(describeOrphanForUpdate).join('; ')
          : null
    }
  }

  /** Wake a slept session with the harness resume command for its worktree. */
  async wake(sessionId: string): Promise<SessionSummary> {
    const row = this.requireRow(sessionId)
    this.assertRepoNotRemoving(row)
    if (row.sleepingAt === null) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This session is not sleeping.', {
          context: { sessionId }
        })
      )
    }
    return this.restart(sessionId, { resume: true })
  }

  /**
   * Whether an explicit Resume can continue this session's conversation.
   *
   * A sleeping session resumes through Wake. A live process is not a resume
   * candidate — it is already running. The token requirement is deliberate:
   * unlike Wake, Resume never falls back to `--continue`/`resume --last`,
   * because an explicit action must not pick a conversation the user did not
   * choose.
   */
  private resumable(row: StoredSession, state: SessionLifecycleState): boolean {
    if (state === 'live' || state === 'starting') return false
    if (row.sleepingAt !== null) return false
    return (
      row.resumeToken !== null &&
      wakePlan(row.harness, row.resumeToken).resumesConversation
    )
  }

  /**
   * Explicit recovery: re-create the worktree directory from the retained
   * branch at the recorded path. Only valid when the directory is gone.
   */
  async recoverWorktree(
    sessionId: string,
    options: { keepExistingAsAside?: boolean } = {}
  ): Promise<RecoverWorktreeResult> {
    this.requireRow(sessionId)
    if (options.keepExistingAsAside === true && this.currentIncarnations.has(sessionId)) {
      // Moving a directory out from under a running process is never safe.
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Stop the session before replacing its workspace.', {
          context: { sessionId }
        })
      )
    }
    this.emitRecovery(sessionId, 'checking')
    // Recovery is about to rebuild the checkout; no create-time proof applies.
    this.freshCheckouts.delete(sessionId)
    const record = this.deps.worktrees.findBySession(sessionId)
    if (!record) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'This session runs in the primary checkout and has no worktree.', {
          context: { sessionId }
        })
      )
    }
    const repository = this.deps.repositories.findById(record.repoId)
    if (!repository) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session repository is missing.', { context: { sessionId } })
      )
    }
    // Why: only branches iCode recorded for this worktree may be used to rebuild
    // a checkout; otherwise recovery could resurrect unrelated user work.
    const owned = this.deps.worktrees.findBranch(record.branch)
    if (!owned || owned.worktreeId !== record.id) {
      throw new SessionServiceError(
        makeAppError('BRANCH_NOT_OWNED', 'That branch is not owned by this worktree.', {
          context: { sessionId, worktreeId: record.id, branch: record.branch }
        })
      )
    }
    let preserved: string | null = null
    if (options.keepExistingAsAside === true) {
      const outcome = await this.preserveUnrecoverableCheckout(record, repository)
      if (outcome.alreadyHealthy) {
        // The repair ladder succeeded on its own; replacing the checkout would
        // be a destructive answer to a problem that no longer exists.
        const summary = await this.get(sessionId)
        this.emit({ type: 'state', session: summary })
        return { session: summary, preservedPath: null }
      }
      preserved = outcome.preserved
    }
    this.emitRecovery(sessionId, 'repairing')
    try {
      await this.deps.gitWorktrees.recover({
        primaryRoot: repository.path,
        path: record.path,
        branch: record.branch,
        target: repository.executionTarget
      })
    } catch (error) {
      if (preserved !== null) {
        // Leave the user exactly where they started when recovery cannot finish.
        await rename(preserved, record.path).catch(() => undefined)
      }
      if (error instanceof SessionServiceError && error.appError.code === 'WORKTREE_INCONSISTENT') {
        throw new SessionServiceError(
          makeAppError(
            'WORKTREE_UNRECOVERABLE',
            'The workspace directory cannot be reconnected to Git without removing files.',
            { detail: record.path, context: { sessionId, branch: record.branch } }
          )
        )
      }
      throw error
    }
    // Recovery rebuilds the one shared checkout; every attached session sees it.
    this.deps.worktrees.updateStateById(record.id, 'created', null, this.now())
    const summary = await this.get(sessionId)
    this.emit({ type: 'state', session: summary })
    return { session: summary, preservedPath: preserved }
  }

  /**
   * Moves a checkout Git cannot re-attach aside, preserving every byte.
   *
   * Only an explicitly confirmed recovery may do this. A repairable checkout is
   * refused: the user should retry instead of moving files.
   */
  private async preserveUnrecoverableCheckout(
    record: SessionWorktreeRecord,
    repository: RepositoryRecord
  ): Promise<{ alreadyHealthy: boolean; preserved: string | null }> {
    if (repository.executionTarget.kind !== 'local') {
      throw new SessionServiceError(
        makeAppError(
          'INVALID_ARGUMENT',
          'A fresh workspace can only be created for a local checkout.',
          { context: { worktreeId: record.id, path: record.path } }
        )
      )
    }
    const health = await this.worktreeHealth.ensureHealthy(record, {
      onRepair: () => this.emitRecovery(record.sessionId, 'repairing')
    })
    if (health.kind === 'healthy' || health.kind === 'repaired') {
      return { alreadyHealthy: true, preserved: null }
    }
    if (health.kind === 'unknown') {
      throw new SessionServiceError(
        makeAppError(
          'WORKTREE_REPAIR_FAILED',
          'This workspace can still be repaired. Retry instead of replacing it.',
          { detail: health.detail }
        )
      )
    }
    if (health.kind === 'fatal' && health.error.code !== 'WORKTREE_UNRECOVERABLE') {
      throw new SessionServiceError(health.error)
    }
    const probe = await this.worktreeHealth.probe(record, { deep: true })
    if (probe.kind !== 'unregistered') {
      throw new SessionServiceError(
        makeAppError(
          'WORKTREE_REPAIR_FAILED',
          'This workspace can still be repaired. Retry instead of replacing it.',
          { detail: record.path }
        )
      )
    }
    if (probe.foreign) {
      throw new SessionServiceError(
        makeAppError('WORKTREE_UNRECOVERABLE', 'This workspace belongs to another repository.', {
          detail: probe.adminDir ?? record.path
        })
      )
    }
    // An empty directory is removed and re-added by the normal recovery path;
    // there is nothing to preserve.
    if (!probe.nonEmpty) return { alreadyHealthy: false, preserved: null }
    await this.deps.gitWorktrees.assertManagedPath(
      record.path,
      await this.deps.gitWorktrees.worktreeRootFor(repository.executionTarget)
    )
    const stamp = this.now()
    for (let attempt = 1; attempt <= 50; attempt += 1) {
      const target = `${record.path}.stale-${stamp}${attempt === 1 ? '' : `-${attempt}`}`
      try {
        await rename(record.path, target)
        process.stderr.write(`[icode] preserved unrecoverable workspace at ${target}\n`)
        return { alreadyHealthy: false, preserved: target }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        // The directory vanished between the probe and the rename; there is
        // nothing left to preserve and normal recovery can proceed.
        if (code === 'ENOENT') return { alreadyHealthy: false, preserved: null }
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'EPERM') {
          throw new SessionServiceError(
            makeAppError('WORKTREE_REPAIR_FAILED', 'The old workspace could not be moved aside.', {
              detail: error instanceof Error ? error.message : String(error)
            })
          )
        }
      }
    }
    throw new SessionServiceError(
      makeAppError('WORKTREE_REPAIR_FAILED', 'The old workspace could not be moved aside.', {
        detail: record.path
      })
    )
  }

  /**
   * Background repair sweep, scheduled after the first window has loaded.
   *
   * Every local checkout is probed with filesystem evidence, so the healthy
   * majority costs no Git process. A guest (WSL) probe is deliberately not
   * attempted here: each `wsl.exe` spawn costs more than the repair it might
   * trigger, and the on-open path already repairs a guest checkout.
   */
  async sweepWorktrees(): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    try {
      const touched = new Set<string>()
      const queue = this.deps.worktrees
        .listAll()
        .filter((record) => !this.deps.repositories.isRemoving(record.repoId))
      const worker = async (): Promise<void> => {
        for (;;) {
          const record = queue.shift()
          if (record === undefined) return
          const repository = this.deps.repositories.findById(record.repoId)
          if (repository === null || repository.executionTarget.kind !== 'local') continue
          try {
            const result = await this.worktreeHealth.ensureHealthy(record)
            if (result.kind === 'repaired' || result.kind === 'fatal') touched.add(record.id)
          } catch {
            // One unusable checkout must not abort the sweep.
          }
        }
      }
      // Two concurrent checkouts keep a large profile from serializing on I/O
      // without flooding the main process with Git children.
      await Promise.all([worker(), worker()])
      if (touched.size === 0) return
      const view = await this.list()
      for (const session of view.sessions) {
        if (session.worktree !== null && touched.has(session.worktree.id)) {
          this.emit({ type: 'state', session })
        }
      }
    } finally {
      this.sweeping = false
    }
  }

  // ─── Internals ────────────────────────────────────────────────────

  private async waitForStop(
    sessionId: string,
    target: ExecutionTarget,
    timeoutMs = 3000
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const list = await this.deps.host.listSessions(target)
        const entry = list.sessions.find((item) => item.sessionId === sessionId)
        if (!entry || TERMINAL_STATES.has(entry.status)) return
      } catch (error) {
        throw new SessionServiceError(errorFromHost(error, 'Could not confirm the session stopped.'))
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new SessionServiceError(
      makeAppError('INTERNAL', 'The previous terminal did not stop in time.', {
        detail: 'The action was refused to avoid two PTYs for one session.',
        context: { sessionId }
      })
    )
  }

  private launchSpecFor(
    harness: HarnessId,
    target: ExecutionTarget,
    detection?: HarnessDetectionResult | null,
    approvalMode: ApprovalMode = DEFAULT_APPROVAL_MODE
  ): { args: string[]; env: Record<string, string> } {
    return this.deps.launchSpec?.(harness, target, detection, approvalMode) ?? {
      args: [],
      env: {}
    }
  }

  /**
   * Harness workspace trust for a checkout that is about to run.
   *
   * Standard sessions treat a failure as advisory: some users have read-only or
   * malformed harness configs, and starting with the harness's own prompt is
   * safer than blocking work. Unattended sessions are strict: a prompt would
   * stall them, so the failure is returned and no PTY is started.
   */
  private async prepareWorkspaceTrust(
    harness: HarnessId,
    target: ExecutionTarget,
    worktreePath: string,
    strict = false
  ): Promise<void> {
    try {
      const result = await this.deps.workspaceTrust?.prepare({ harness, target, worktreePath })
      if (strict && result?.status === 'failed') {
        throw new SessionServiceError(
          makeAppError(
            'WORKSPACE_TRUST_FAILED',
            `${harnessLabel(harness)} workspace trust could not be prepared.`,
            {
              detail: result.detail,
              context: { harness }
            }
          )
        )
      }
    } catch (error) {
      if (!strict) return
      if (error instanceof SessionServiceError) throw error
      throw new SessionServiceError(
        makeAppError(
          'WORKSPACE_TRUST_FAILED',
          `${harnessLabel(harness)} workspace trust could not be prepared.`,
          {
            detail: error instanceof Error ? error.message : String(error),
            context: { harness }
          }
        )
      )
    }
  }

  private async requireHarness(
    harness: HarnessId,
    target: ExecutionTarget
  ): Promise<HarnessDetectionResult> {
    const detection = await this.deps.detectHarness(harness, target)
    if (detection.state === 'unavailable') {
      throw new SessionServiceError(
        makeAppError('HARNESS_UNAVAILABLE', `${harnessLabel(harness)} cannot run here.`, {
          detail: detection.message,
          context: {
            harness,
            reason: detection.reason,
            stderr: detection.diagnostics.stderrTail.slice(0, 500)
          }
        })
      )
    }
    if (detection.state === 'detection_failed') {
      throw new SessionServiceError(
        makeAppError(
          'HARNESS_DETECTION_FAILED',
          `${harnessLabel(harness)} could not be verified.`,
          {
            detail: detection.message,
            context: {
              harness,
              reason: detection.reason,
              stderr: detection.diagnostics.stderrTail.slice(0, 500)
            }
          }
        )
      )
    }
    if (!detection.command) {
      throw new SessionServiceError(
        makeAppError('HARNESS_DETECTION_FAILED', `${harnessLabel(harness)} has no launch command.`, {
          context: { harness }
        })
      )
    }
    return detection
  }

  /** Confirms an object exists and peels to a commit in the owning checkout. */
  private async commitExists(
    primaryRoot: string,
    oid: string,
    target: ExecutionTarget
  ): Promise<boolean> {
    const git = await this.deps.gitWorktrees.gitFor(target)
    try {
      await git(primaryRoot, ['cat-file', '-e', `${oid}^{commit}`])
      return true
    } catch {
      return false
    }
  }

  /**
   * Confirms the workspace directory exists **on the host that owns it**.
   *
   * A guest path checked with `statSync` would answer about the controller's
   * filesystem and report a healthy WSL repository as missing.
   */
  private async requireDirectory(path: string, target: ExecutionTarget): Promise<void> {
    const fs = await this.deps.gitWorktrees.hostFsFor(target)
    if (await fs.isDirectory(path)) return
    throw new SessionServiceError(
      makeAppError('CWD_MISSING', 'The session working directory is missing.', {
        detail: path,
        context: { path }
      })
    )
  }

  private requireRow(sessionId: string): StoredSession {
    const parsed = parseSessionId(sessionId)
    if (!parsed) {
      throw new SessionServiceError(
        makeAppError('INVALID_ARGUMENT', 'Invalid session ID.', { context: { sessionId } })
      )
    }
    const row = parsed ? this.deps.sessions.findById(parsed) : null
    if (!row) {
      throw new SessionServiceError(
        makeAppError('SESSION_NOT_FOUND', 'Session is not registered.', { context: { sessionId } })
      )
    }
    return row
  }

  private assertIncarnation(row: StoredSession, incarnationId: string): void {
    if (row.observation.lastObservedIncarnationId !== incarnationId) {
      throw new SessionServiceError(
        makeAppError('SESSION_NOT_FOUND', 'This terminal belongs to a previous process.', {
          detail: 'Re-attach to the current incarnation.',
          context: { sessionId: row.id, incarnationId }
        })
      )
    }
  }

  private markUnavailable(row: StoredSession, error: AppError | null): void {
    const observation: PersistedSessionObservation = {
      lastObservedState: 'unavailable',
      lastObservedExitCode: row.observation.lastObservedExitCode,
      lastObservedError: error,
      // Keep the last known incarnation as history; it is not proof of liveness.
      lastObservedIncarnationId: row.observation.lastObservedIncarnationId,
      lastObservedAt: this.now()
    }
    this.deps.sessions.recordObservation(row.id, observation)
    this.currentIncarnations.delete(row.id)
    this.deps.onIncarnation?.(row.id, null)
    this.emit({
      type: 'state',
      session: this.toSummary({ ...row, observation }, {
        state: 'unavailable',
        authority: error?.code === 'HOST_UNREACHABLE' ? 'unreachable' : 'host',
        reason: error?.code === 'HOST_UNREACHABLE' ? 'host_unreachable' : 'session_not_known',
        incarnationId: null,
        exitCode: null,
        error
      })
    })
  }

  private observationFor(
    row: StoredSession,
    reconciled: ReconciledSessionState
  ): PersistedSessionObservation {
    return {
      lastObservedState: reconciled.state,
      lastObservedExitCode: reconciled.exitCode ?? row.observation.lastObservedExitCode,
      lastObservedError: reconciled.error,
      lastObservedIncarnationId:
        reconciled.incarnationId ?? row.observation.lastObservedIncarnationId,
      lastObservedAt: reconciled.authority === 'host' ? this.now() : row.observation.lastObservedAt
    }
  }

  private observationChanged(
    previous: PersistedSessionObservation,
    next: PersistedSessionObservation
  ): boolean {
    return (
      previous.lastObservedState !== next.lastObservedState ||
      previous.lastObservedExitCode !== next.lastObservedExitCode ||
      previous.lastObservedIncarnationId !== next.lastObservedIncarnationId ||
      previous.lastObservedError?.code !== next.lastObservedError?.code
    )
  }

  private toSummary(
    row: StoredSession,
    reconciled: ReconciledSessionState,
    worktreeExists?: boolean | null
  ): SessionSummary {
    const workspace = this.deps.repositories.findWorkspaceById(row.workspaceId)
    if (!workspace) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session workspace is missing.', {
          context: { sessionId: row.id }
        })
      )
    }
    const repository = this.deps.repositories.findById(workspace.repoId)
    /**
     * A synchronous summary has not asked a remote host whether the checkout
     * exists. Falling back to a local `stat` is correct only for a local
     * repository: for a WSL target it would ask Windows about a Linux path and
     * label a healthy worktree `missing`. `null` means "not checked", which
     * `worktreeSummaryFor` deliberately treats as present; reconciliation and
     * explicit refreshes still supply a real true/false answer.
     */
    const effectiveWorktreeExists =
      worktreeExists !== undefined
        ? worktreeExists
        : repository !== null && repository.executionTarget.kind !== 'local'
          ? null
          : undefined
    return {
      id: row.id,
      repoId: workspace.repoId,
      title: row.title,
      harness: row.harness,
      role: row.role,
      approvalMode: row.approvalMode,
      state: reconciled.state,
      authority: reconciled.authority,
      reason: reconciled.reason,
      incarnationId: reconciled.incarnationId,
      exitCode: reconciled.exitCode,
      error: reconciled.error ?? this.impliedError(reconciled.reason),
      updatedAt: this.now(),
      sleeping: row.sleepingAt !== null,
      resumable: this.resumable(row, reconciled.state),
      worktree: this.worktreeSummaryFor(row, reconciled.state, effectiveWorktreeExists),
      activity: this.activityFor(row, reconciled.state)
    }
  }

  /**
   * Activity is suppressed for terminal or unreachable lifecycle states: an
   * exited process must not keep showing `working` from its last hook.
   */
  private activityFor(
    row: StoredSession,
    state: ReconciledSessionState['state']
  ): SessionSummary['activity'] {
    if (state === 'exited' || state === 'failed' || state === 'unavailable') return null
    return this.deps.activityFor?.(row.id) ?? null
  }

  private worktreeSummaryFor(
    row: StoredSession,
    sessionState: ReconciledSessionState['state'],
    worktreeExists?: boolean | null
  ): WorktreeSummary | null {
    const record = this.deps.worktrees.findBySession(row.id)
    if (!record) return null
    // `undefined` = local, let describeWorktree stat it. `null` = a remote host
    // could not answer, or this synchronous summary did not ask; neither may
    // become a `missing` claim.
    const directoryExists = worktreeExists === null ? true : (worktreeExists ?? undefined)
    return describeWorktree(record, sessionState, directoryExists)
  }

  /**
   * Existence of each worktree that lives on another host.
   *
   * Values: `true`/`false` is the distro's own answer; `null` means the host
   * could not answer (unreachable, or the router refused). Local sessions are
   * absent from the map, so their check stays a plain `statSync` exactly as
   * before.
   *
   * `null` is not "missing": an unreachable distro says nothing about the
   * checkout, and claiming the worktree is gone would disable Restart on a
   * session that is merely offline.
   */
  private async resolveWorktreeExistence(
    rows: StoredSession[]
  ): Promise<Map<string, boolean | null>> {
    const resolved = new Map<string, boolean | null>()
    const pending: Array<Promise<void>> = []
    const fileSystems = new Map<string, Awaited<ReturnType<SessionServiceDeps['gitWorktrees']['hostFsFor']>>>()

    for (const row of rows) {
      const record = this.deps.worktrees.findBySession(row.id)
      if (!record) continue
      const repository = this.deps.repositories.findById(record.repoId)
      if (!repository || repository.executionTarget.kind === 'local') continue

      const key = `${repository.executionTarget.distro}\u0000${repository.executionTarget.distroId ?? ''}`
      resolved.set(row.id, null)
      pending.push(
        (async () => {
          try {
            let fs = fileSystems.get(key)
            if (!fs) {
              fs = await this.deps.gitWorktrees.hostFsFor(repository.executionTarget)
              fileSystems.set(key, fs)
            }
            resolved.set(row.id, await fs.isDirectory(record.path))
          } catch {
            // No answer is not "missing": the null set above stands.
          }
        })()
      )
    }

    await Promise.all(pending)
    return resolved
  }

  /**
   * Sessions with a worktree record run in that checkout. Legacy sessions keep
   * the primary checkout exactly as before; a missing worktree never falls
   * back to it.
   */
  /**
   * The validated checkout for a session: the Work 12 worktree when one exists
   * (directory present and registered with Git) or the primary checkout for a
   * legacy session. Never falls back for a missing worktree.
   */
  async resolveSessionCheckout(
    sessionId: string
  ): Promise<{ path: string; record: SessionWorktreeRecord | null; repoId: RepoId }> {
    // Read-only callers (files, changes) must not move files or spawn Git
    // repairs just to answer a path question.
    return this.resolveCheckout(this.requireRow(sessionId), { repair: false })
  }

  /**
   * The primary workspace behind a session, from persisted rows only.
   *
   * Files and Git call this on every read for a linkless session; a store
   * lookup keeps the hot path off the Host reconciliation in `get()`.
   */
  sessionWorkspaceFor(sessionId: string): { path: string; repoId: RepoId } | null {
    const row = this.deps.sessions.findById(sessionId as SessionId)
    if (!row) return null
    const workspace = this.deps.repositories.findWorkspaceById(row.workspaceId)
    if (!workspace) return null
    return { path: workspace.path, repoId: workspace.repoId }
  }

  /**
   * The execution target a session belongs to, from its repository.
   *
   * Legacy sessions with no worktree row still have a workspace, and the workspace
   * names its repository — so the answer is always persisted data, never a guess
   * about the path.
   */
  /**
   * A session may still have a row during removal cleanup; restart/wake must
   * not create a new PTY for a project that is being unregistered.
   */
  private assertRepoNotRemoving(row: StoredSession): void {
    const workspace = this.deps.repositories.findWorkspaceById(row.workspaceId)
    if (!workspace) return
    const repository = this.deps.repositories.findById(workspace.repoId)
    if (repository?.removingAt !== undefined && repository.removingAt !== null) {
      throw new SessionServiceError(repositoryRemovingError(repository.id))
    }
  }

  private targetForSession(row: StoredSession): ExecutionTarget {
    const workspace = this.deps.repositories.findWorkspaceById(row.workspaceId)
    if (!workspace) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session workspace is missing.', {
          context: { sessionId: row.id }
        })
      )
    }
    const repository = this.deps.repositories.findById(workspace.repoId)
    if (!repository) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session repository is missing.', {
          context: { sessionId: row.id }
        })
      )
    }
    return repository.executionTarget
  }

  private async resolveCheckout(
    row: StoredSession,
    options: { allowFreshCheckout?: boolean; repair?: boolean } = {}
  ): Promise<{ path: string; record: SessionWorktreeRecord | null; repoId: RepoId }> {
    const workspace = this.deps.repositories.findWorkspaceById(row.workspaceId)
    if (!workspace) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session workspace is missing.', {
          context: { sessionId: row.id }
        })
      )
    }
    if (options.allowFreshCheckout === true) this.pruneFreshCheckouts()
    const record = this.deps.worktrees.findBySession(row.id)
    if (!record) return { path: workspace.path, record: null, repoId: workspace.repoId }
    const repository = this.deps.repositories.findById(record.repoId)
    if (!repository) {
      throw new SessionServiceError(
        makeAppError('DB_CORRUPT', 'Session repository is missing.', {
          context: { sessionId: row.id }
        })
      )
    }
    if (options.allowFreshCheckout === true) {
      const grant = this.freshCheckouts.get(row.id)
      if (grant !== undefined) {
        if (
          this.now() - grant.verifiedAt <= FRESH_CHECKOUT_TTL_MS &&
          grant.path === record.path &&
          grant.branch === record.branch
        ) {
          /*
           * The create proof does not make the directory immortal: a checkout
           * deleted inside the window must still be reported as missing, not
           * handed to the host. One existence probe replaces the six-call
           * inspection; a transport failure falls through to the strict path,
           * which answers (or fails) honestly.
           */
          const fs = await this.deps.gitWorktrees.hostFsFor(repository.executionTarget)
          try {
            if (await fs.isDirectory(record.path)) {
              return { path: grant.path, record, repoId: workspace.repoId }
            }
          } catch {
            // Fall through to the full inspection, which owns the error mapping.
          }
        }
        this.freshCheckouts.delete(row.id)
      }
    }
    /**
     * Strict checkouts are repaired before they are used, not refused. `unknown`
     * (a permission or transport failure) is deliberately not a verdict: claiming
     * the checkout is gone would block a healthy session, so the launch attempt
     * answers and a real failure is repaired on the next attempt.
     */
    if (options.repair === false) {
      // Read-only verdict: report the checkout's state without proposing a fix.
      const probe = await this.worktreeHealth.probe(record)
      switch (probe.kind) {
        case 'healthy':
        case 'unknown':
          break
        case 'absent':
          throw new SessionServiceError(
            makeAppError('WORKTREE_MISSING', 'The isolated worktree is missing.', {
              detail: record.path,
              context: { sessionId: row.id, branch: record.branch }
            })
          )
        case 'unregistered':
          throw new SessionServiceError(
            makeAppError('WORKTREE_INCONSISTENT', 'The worktree directory is not registered with Git.', {
              detail: record.path,
              context: { sessionId: row.id, branch: record.branch }
            })
          )
        case 'reindex':
        case 'blocked':
          throw new SessionServiceError(
            makeAppError('WORKTREE_REPAIR_FAILED', 'The workspace needs repair before it can be read.', {
              detail: record.path,
              context: { sessionId: row.id }
            })
          )
      }
      return { path: record.path, record, repoId: workspace.repoId }
    }
    this.emitRecovery(row.id, 'checking')
    const health = await this.worktreeHealth.ensureHealthy(record, {
      onRepair: () => this.emitRecovery(row.id, 'repairing')
    })
    if (health.kind === 'fatal') {
      throw new SessionServiceError(health.error)
    }
    return { path: record.path, record, repoId: workspace.repoId }
  }

  private impliedError(reason: ReconciledSessionState['reason']): AppError | null {
    if (reason === 'host_unreachable') {
      return makeAppError('HOST_UNREACHABLE', 'The terminal host is not reachable.', {
        detail: 'The session state cannot be verified while the host is down.'
      })
    }
    if (reason === 'session_not_known') {
      return makeAppError('SESSION_NOT_FOUND', 'The terminal host no longer owns this session.', {
        detail: 'The process ended while iCode was not connected.'
      })
    }
    return null
  }

  private emitRecovery(
    sessionId: string,
    phase: 'checking' | 'repairing' | 'starting'
  ): void {
    this.emit({ type: 'recovery', sessionId, phase })
  }

  private emit(event: RendererSessionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // a broken listener must not break session handling
      }
    }
  }

  private onHostEvent(event: HostEvent): void {
    if (event.event === 'terminal-status') {
      if (!this.matchesIncarnation(event.sessionId, event.incarnationId)) return
      const parsed = parseSessionId(event.sessionId)
      const row = parsed ? this.deps.sessions.findById(parsed) : null
      // Shell sessions are terminals, not agents; a program run inside one is not
      // the session's own status.
      if (!row || row.harness === 'shell') return
      this.deps.onTerminalStatus?.({
        sessionId: event.sessionId,
        harness: row.harness,
        incarnationId: event.incarnationId,
        source: event.source,
        state: event.state,
        ...(event.kind !== undefined ? { kind: event.kind } : {}),
        ...(event.app !== undefined ? { app: event.app } : {}),
        ...(event.title !== undefined ? { title: event.title } : {}),
        ...(event.message !== undefined ? { message: event.message } : {}),
        seq: event.seq
      })
      return
    }

    if (event.event === 'agent-status') {
      if (!this.matchesIncarnation(event.sessionId, event.incarnationId)) return
      const parsed = parseSessionId(event.sessionId)
      const row = parsed ? this.deps.sessions.findById(parsed) : null
      // Shell sessions are terminals, not agents; a TUI inside one is not the
      // session's own status.
      if (!row || row.harness === 'shell') return
      this.deps.onPluginStatus?.({
        sessionId: event.sessionId,
        harness: row.harness,
        incarnationId: event.incarnationId,
        state: event.payload.state,
        ...(event.payload.kind !== undefined ? { kind: event.payload.kind } : {}),
        ...(event.payload.toolName !== undefined ? { toolName: event.payload.toolName } : {}),
        ...(event.payload.prompt !== undefined ? { prompt: event.payload.prompt } : {}),
        ...(event.payload.message !== undefined ? { message: event.payload.message } : {}),
        ...(event.payload.subagents !== undefined ? { subagents: event.payload.subagents } : {}),
        ...(event.payload.sharedServer === true ? { sharedServer: true as const } : {}),
        sentAt: event.payload.sentAt,
        seq: event.seq
      })
      return
    }

    if (event.event === 'data') {
      if (!this.matchesIncarnation(event.sessionId, event.incarnationId)) return
      this.emit({
        type: 'data',
        sessionId: event.sessionId,
        incarnationId: event.incarnationId,
        seq: event.seq,
        data: event.data
      })
      return
    }

    if (event.event === 'spawned') {
      // Events on one connection are ordered, so the newest spawn is current.
      this.currentIncarnations.set(event.sessionId, event.incarnationId)
      // Bind before the spawn response returns: a fast plugin can report as soon
      // as its TUI starts, and activity must not reject the first event because
      // the persisted observation has not been written yet.
      this.deps.onIncarnation?.(event.sessionId, event.incarnationId)
      return
    }

    if (event.event === 'exit') {
      if (!this.matchesIncarnation(event.sessionId, event.incarnationId)) return
      const parsed = parseSessionId(event.sessionId)
      const row = parsed ? this.deps.sessions.findById(parsed) : null
      if (row) {
        const state = event.exitCode === 0 || event.requested === true ? 'exited' : 'failed'
        const observation: PersistedSessionObservation = {
          lastObservedState: state,
          lastObservedExitCode: event.exitCode,
          lastObservedError:
            state === 'exited' ? null : row.observation.lastObservedError,
          lastObservedIncarnationId: toPtyIncarnationId(event.incarnationId),
          lastObservedAt: this.now()
        }
        this.deps.sessions.recordObservation(row.id, observation)
        this.currentIncarnations.delete(event.sessionId)
        this.deps.onIncarnation?.(event.sessionId, null)
        this.emit({
          type: 'exit',
          sessionId: event.sessionId,
          incarnationId: event.incarnationId,
          exitCode: event.exitCode
        })
        this.emit({
          type: 'state',
          session: this.toSummary({ ...row, observation }, {
            state,
            authority: 'host',
            reason: state === 'exited' ? 'host_exited' : 'host_failed',
            incarnationId: toPtyIncarnationId(event.incarnationId),
            exitCode: event.exitCode,
            error: state === 'exited' ? null : row.observation.lastObservedError
          })
        })
      }
      return
    }

    if (event.event === 'lagged') {
      if (!this.matchesIncarnation(event.sessionId, event.incarnationId)) return
      // The renderer must re-attach for a snapshot. Emit a state event so it can.
      const parsed = parseSessionId(event.sessionId)
      const row = parsed ? this.deps.sessions.findById(parsed) : null
      if (row) {
        const summary = this.toSummary(row, {
          state: isActiveSessionState(row.observation.lastObservedState)
            ? 'live'
            : row.observation.lastObservedState,
          authority: 'host',
          reason: 'host_live',
          incarnationId: toPtyIncarnationId(event.incarnationId),
          exitCode: row.observation.lastObservedExitCode,
          error: null
        })
        this.emit({ type: 'state', session: summary })
      }
    }
  }

  private matchesIncarnation(sessionId: string, incarnationId: string): boolean {
    return this.currentIncarnations.get(sessionId) === incarnationId
  }
}

function sessionIdParse(value: SessionId | string): SessionId {
  const parsed = parseSessionId(String(value))
  if (!parsed) throw new Error(`Invalid session ID: ${String(value)}`)
  return parsed
}

function attachedDimensions(row: StoredSession): { cols: number; rows: number } {
  // Dimensions are not persisted; the host keeps the live size and ignores
  // these values when attachOnly attaches.
  void row
  return { cols: 100, rows: 30 }
}

export { errorFromHost }
export { SessionServiceError }
