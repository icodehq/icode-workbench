import { app, BrowserWindow, Notification, session } from 'electron'
import { accessSync, constants as fsConstants, writeFileSync } from 'node:fs'
import { beginUpdateInstall, prepareWindowForClose } from '../window-close'
import { createUpdateService, type UpdateService } from '../updates/update-service'
import { createReleaseFeed } from '../updates/release-feed'
import {
  createUpdateBackend,
  UPDATE_NET_SESSION_PARTITION
} from '../updates/update-backend'
import { createUpdateJournal, type UpdateJournalEntry } from '../updates/update-journal'
import { createUpdateLogger } from '../updates/update-log'
import type { UpdateLiveSession } from '../../shared/schemas/updates'
import { compareVersions } from '../../shared/domain/update'
import { homedir } from 'node:os'
import { getAppPersistence, closeAppPersistence } from '../persistence'
import { HostSupervisor } from '../host/host-supervisor'
import { SupervisorHostGateway } from '../sessions/host-gateway'
import { SessionService } from '../sessions/session-service'
import {
  createHarnessDetector,
  type HarnessDetector,
  type HarnessDetectionResult
} from '../harness/harness-detector'
import { HARNESS_IDS, type HarnessId } from '../../shared/domain/harness'
import {
  DEFAULT_APPROVAL_MODE,
  startWithoutPromptsArgs,
  type ApprovalMode
} from '../../shared/domain/approval-mode'
import { isProviderHarness } from '../../shared/domain/provider-recipes'
import { IPC_CHANNELS, type WslDistroListPayload } from '../../shared/schemas/ipc'
import { discoverWslDistros } from '../wsl/distros'
import {
  createNetworkProxyRuntime,
  type NetworkProxyRuntime
} from '../network/proxy-runtime'
import { parseRepoId, type SessionId } from '../../shared/domain/ids'
import type { ExecutionTarget } from '../../shared/domain/repository'
import { toWslDistroListPayload } from '../wsl/distro-list'
import { RepositoryRemovalService } from '../repositories/repository-removal-service'
import { ProjectFolderService } from '../repositories/project-folder-service'
import { RepositoryPreparationService } from '../repositories/repository-preparation-service'
import { prepareFirstCommit } from '../repositories/first-commit'
import { SessionRemovalService } from '../sessions/session-removal-service'
import { WorkspaceFilesService } from '../files/workspace-files-service'
import { WorkspaceFilesWatcherService } from '../files/workspace-files-watcher'
import { GitWorkspaceService } from '../git/git-workspace-service'
import { BranchService } from '../git/branch-service'
import { RemoteService } from '../git/remote-service'
import { CloneService } from '../git/clone-service'
import { ClonePersistenceService } from '../git/clone-persistence'
import { CloneSshService } from '../git/clone-ssh'
import { CommitMessageService } from '../ai/commit-message-service'
import { MergeStore } from '../persistence/merge-store'
import { RepoRemovalJobStore } from '../persistence/repo-removal-job-store'
import { MergeService } from '../integration/merge-service'
import { ChainService } from '../integration/chain-service'
import { GitStatusWatcherService } from '../git/status-watcher'
import { createWatchTargetResolvers } from '../watch/target-resolution'
import { WatcherSupervisor } from '../watch/watcher-supervisor'
import { createDisabledWatchClient, type WatchClient } from '../watch/watch-client'
import { TaskStore } from '../tasks/task-store'
import { TaskService } from '../tasks/task-service'
import { TaskDispatcher } from '../tasks/task-dispatcher'
import { TaskScheduler } from '../tasks/task-scheduler'
import { SupervisorStore } from '../persistence/supervisor-store'
import { SupervisorService } from '../supervisor/supervisor-service'
import { AssistantStore } from '../persistence/assistant-store'
import { AssistantPolicy } from '../assistant/assistant-policy'
import { BotStore } from '../persistence/bot-store'
import { GroupStore } from '../persistence/group-store'
import { ItemStore } from '../items/item-store'
import { ItemService } from '../items/item-service'
import { MemoryService } from '../memory/memory-service'
import { migrateLegacyMemory } from '../memory/legacy-memory-migration'
import { PeerMailService } from '../bots/peer-mail-service'
import { BotAutomationService } from '../bots/bot-automation-service'
import { BotAutomationStore } from '../bots/bot-automation-store'
import { PeerMailStore } from '../bots/peer-mail-store'
import { BotMemoryStore } from '../persistence/bot-memory-store'
import { BotService } from '../bots/bot-service'
import { BotSkillService } from '../bots/bot-skills'
import { GroupChatService } from '../bots/group-chat-service'
import { composeGroupTurnPrompt } from '../bots/group-turn-prompt'
import { taskGroupMilestone } from '../bots/group-task-notice'
import { BotRuntimeRegistry } from '../bots/bot-runtime'
import { buildBotTaskPrompt } from '../bots/bot-task-prompt'
import type { TaskRecord } from '../../shared/domain/task'
import { itemStatus } from '../../shared/domain/item'
import { presentWindow } from '../window-present'
import { AGENT_SUBMIT_DELAY_MS, buildAgentPromptPaste } from '../../shared/agent-prompt'
import {
  notificationDestination,
  notificationTaskId
} from '../assistant/notification-destination'
import { AssistantNotifier } from '../assistant/assistant-notifier'
import { PermissionService } from '../permissions/permission-service'
import { ActivityService } from '../activity/activity-service'
import type { ActivityAttentionKind, ActivitySource } from '../../shared/domain/activity'
import { ActivityHookServer } from '../activity/hook-server'
import { mainT } from '../i18n/main-i18n'
import { activitySocketPath as activityEndpoint } from '../activity/endpoint'
import { installClaudeHooks } from '../activity/claude-hooks'
import { ManagedHooksService } from '../activity/managed-hooks-service'
import { managedHookDetectCommands } from '../activity/managed-hooks'
import { ActivityBroadcaster } from '../activity/activity-broadcaster'
import { OpenCodeIntegrationService } from '../integrations/opencode/service'
import {
  installGuestOpenCodeIntegration,
  removeGuestOpenCodeIntegration
} from '../integrations/opencode/guest-installer'
import { openCodePluginApi } from '../../shared/domain/harness'
import { WorktreeStore } from '../persistence/worktree-store'
import { GitWorktreeService } from '../worktrees/git-worktree-service'
import { createGitExecutorRouter, createLocalGitExecutor } from '../git/executor'
import { WslCommandRunner, resolveWslExecutablePath, resolveWslInteropCwd } from '../wsl/exec'
import { profileSocketScope } from '../../host/paths'
import { WslHostLifecycle } from '../wsl/host/lifecycle'
import { createGuestHomeCache } from '../wsl/host/guest-home-cache'
import { createWslHolder, createHolderRecordStore } from '../wsl/host/holder'
import { createWindowsProcessQuery } from '../wsl/host/windows-process'
import { createGuestHostStore } from '../wsl/host/guest-store'
import { WslHostRelay } from '../wsl/relay/endpoint'
import { createTargetValidator } from '../wsl/repository-target'
import { loadWslArtifacts, type WslArtifactLoad } from '../wsl/host/artifact-locating'
import type { HostArtifactManifest } from '../wsl/host/deploy'
import { createGuestHarnessDetector, withGuestLaunchCommand } from '../wsl/harness/guest-harness-detector'
import { createGuestHarnessProbeCache } from '../wsl/harness/guest-harness-probe-cache'
import { createDetectionResultCache } from '../harness/detection-result-cache'
import { LOCAL_TARGET, resolvePathATerminal } from '../wsl/terminal/path-a'
import { toGuestVisiblePath } from '../wsl/guest-visible-path'
import { createWslHostClientPool } from '../sessions/wsl-host-client-pool'
import { createWorkspaceTrust } from '../harness/trust/workspace-trust'
import { findExecutable } from '../harness/find-executable'
import { nativeLaunchSpec, providerLaunchSpec } from '../../shared/provider-launch'
import {
  materializeClaudeProviderOverlay,
  pruneClaudeProviderOverlays
} from '../harness/claude-provider-overlay'
import {
  materializeProviderLaunch,
  pruneProviderRuntime,
  removeProviderRuntime
} from '../providers/provider-materializer'
import { join, dirname } from 'node:path'
import type { AppError } from '../../shared/domain/errors'
import { makeAppError } from '../../shared/domain/errors'
import type { SessionListView } from '../../shared/schemas/ipc'
import { loadAppPreferences, updateAppPreferences } from './preferences'

export type AppRuntime = {
  /** App-wide system/manual/off proxy configuration and effective env. */
  network: NetworkProxyRuntime
  sessions: SessionService
  activity: ActivityService
  activityServer: ActivityHookServer
  /** Managed OpenCode status plugin: setting, install state and launch preparation. */
  integrations: OpenCodeIntegrationService
  /** Managed status hooks for every provider with a supported installer. */
  managedHooks: ManagedHooksService
  removals: RepositoryRemovalService
  sessionRemovals: SessionRemovalService
  /** Worktree-scoped file browsing, editing and search for the tools panel. */
  files: WorkspaceFilesService
  /** Worktree-scoped Git state and stage/commit operations. */
  gitWorkspace: GitWorkspaceService
  /** Local branch refs, name validation, and chain-branch creation. */
  branchRefs: BranchService
  /** Git remotes for a registered repository: list, add, edit, remove, fetch. */
  remotes: RemoteService
  /** Streaming clone into a new project folder. */
  clone: CloneService
  /** SSH status, key generation, access test and host-key trust for a clone. */
  cloneSsh: CloneSshService
  /** Local merge into a target branch, with durable claims and conflicts. */
  merges: MergeService
  /** One-shot AI commit-message drafts from the staged index. */
  commitMessages: CommitMessageService
  /** Watches visible local worktrees and emits coalesced status changes. */
  gitStatusWatcher: GitStatusWatcherService
  /** Watches the visible Files pane's worktree; polling covers unsupported targets. */
  filesWatcher: WorkspaceFilesWatcherService
  /** Add-project inspection and explicit first-commit initialization. */
  projectFolders: ProjectFolderService
  /** Background first-commit work, exposed for retry and startup wiring. */
  repositoryPreparations: RepositoryPreparationService
  /** Subscribe to repository/preparation changes so a window can re-read. */
  onRepoChange: (listener: () => void) => () => void
  /** Subscribe to removal job changes so a window can re-read cleanup state. */
  onRemovalChange: (listener: () => void) => () => void
  /** Durable tasks: creation, cancellation, retry, and the retry history. */
  tasks: TaskService
  /** Due-schedule evaluation. Every occurrence becomes an ordinary task. */
  schedules: TaskScheduler
  /** The queue pump, exposed for the boot sequence and for tests. */
  taskDispatcher: TaskDispatcher
  /** One project-scoped control session and its local control plane. */
  supervisor: SupervisorService
  /** Persistent bot identities and their lazy chat runtimes. */
  bots: BotService
  botRuntimes: BotRuntimeRegistry
  /** Each bot's MEMORY.md and its change history. */
  memoryFiles: MemoryService
  /** Each bot's own skills folder. */
  botSkills: BotSkillService
  /** Recurring prompts that wake a bot's home chat. */
  botAutomations: BotAutomationService
  /** Bot groups, threads, room turns and hand-offs. */
  groupChat: GroupChatService
  /** Owner-facing task conversation: comments, questions, links and snooze. */
  items: ItemService
  /** Claude PermissionRequests from group-task worker sessions. */
  permissions: PermissionService
  /** Subscribe to bot changes so a window can re-read. */
  onBotChange: (listener: () => void) => () => void
  /** Subscribe to task changes so a window can re-read the queue. */
  onTaskChange: (listener: () => void) => () => void
  harness: HarnessDetector
  /**
   * Harnesses for a repository's own execution target.
   *
   * Omit `repoId` for this machine, which is what every pre-W9 caller meant.
   */
  listHarnesses: (input?: { repoId?: string; force?: boolean }) => Promise<HarnessDetectionResult[]>
  /** Drops cached Harness detection after a provider mutation. */
  invalidateHarnessDetection: () => void
  /** Deletes generated launch files after a provider row is removed. */
  removeProviderFiles: (providerId: string) => void
  /** Registered WSL distros, or why they could not be read. */
  listWslDistros: () => Promise<WslDistroListPayload>
  /**
   * A distro's `$HOME`, read inside the distro.
   *
   * The folder picker needs it to start a Windows dialog inside that distro's
   * filesystem; `null` means the distro did not answer, which the picker reports
   * rather than guessing a home directory.
   */
  readGuestHome: (distro: string) => Promise<string | null>
  /** Set when persistence could not be opened; operations surface this error. */
  startupError: AppError | null
  ready: Promise<void>
  /** In-app update checks, downloads and the guarded install sequence. */
  updates: UpdateService
  shutdown: () => Promise<void>
  hostLogPath: () => string
}

let runtime: AppRuntime | null = null

export function getAppRuntime(): AppRuntime | null {
  return runtime
}

/**
 * Main-process composition root. Persistence opens first, then the host is
 * contacted and reconciled. A host failure is reported, not fatal: the app can
 * still list repositories and retry.
 */
export async function startAppRuntime(): Promise<AppRuntime> {
  if (runtime) return runtime

  // Before persistence, Git, or the Host: Chromium needs its proxy config, and
  // every later child process inherits the effective proxy environment.
  // electron-updater checks and downloads in its own partition, so it must be
  // configured from the same policy or a manual proxy covers only the feed.
  const updaterSession = session.fromPartition(UPDATE_NET_SESSION_PARTITION, {
    cache: false
  })
  const network = await createNetworkProxyRuntime({
    directory: app.getPath('userData'),
    session: session.defaultSession,
    extraSessions: [updaterSession]
  })

  const persistence = getAppPersistence()

  // Activity hooks live beside the app's own data, never in the user's Claude
  // config. `--settings` is additive, so the user's hooks keep running.
  const activityDirectory = join(app.getPath('userData'), 'agent-hooks')
  // The endpoint is needed by the guest overlay, so it is resolved first.
  const activitySocketPath = activityEndpoint({ userDataDir: app.getPath('userData') })
  const hooks = installClaudeHooks({
    directory: activityDirectory,
    execPath: process.execPath,
    electronRunAsNode: !process.execPath.endsWith('node'),
    // A WSL Agent's hook runs inside Linux but must reach this Windows process,
    // so the guest overlay starts the same executable through WSL interop.
    guest:
      process.platform === 'win32'
        ? {
            guestExecutablePath: toGuestVisiblePath(process.execPath),
            activitySocket: activitySocketPath
          }
        : undefined
  })
  let taskStoreForActivity: TaskStore | null = null
  const activityBroadcaster = new ActivityBroadcaster({
    isTaskSession: (sessionId) =>
      taskStoreForActivity?.findBySessionId(sessionId as never) != null
  })
  /**
   * Set once the task layer exists. Activity is constructed before tasks (it is
   * a session concern), so the link is a callback rather than a constructor
   * argument — but it is the *only* signal that distinguishes a finished turn
   * from a live process, so it must not be forgotten.
   */
  let onTaskActivity:
    | ((sessionId: string, activity: {
        state: string
        outcome: string | null
        source?: ActivitySource
        attentionKind?: ActivityAttentionKind | null
        message?: string | null
        since?: number
      }) => void)
    | null = null
  let onWorkerQuestion:
    | ((question: { task: TaskRecord; body: string; dedupeKey: string }) => void)
    | null = null
  let assistantNotifier: AssistantNotifier | null = null
  let permissionService: PermissionService | null = null
  /** Read by ActivityService; updated by the integration service below. */
  let pluginActivityEnabled = true
  const activity = new ActivityService({
    isKnownSession: (sessionId) => persistence.sessions.findById(sessionId as never) !== null,
    pluginActivityEnabled: () => pluginActivityEnabled,
    onTransition: (transition) => {
      const row = persistence.sessions.findById(transition.sessionId as never)
      activityBroadcaster.handle(transition, row?.title ?? mainT('notifications.sessionTitle'))
      assistantNotifier?.onChange()
      if (transition.harnessSessionId !== null) {
        persistence.sessions.setResumeToken(
          transition.sessionId as SessionId,
          transition.harnessSessionId
        )
      }
      // A task's completion comes from the harness's own turn-end signal, never
      // from the fact that a terminal was spawned.
      onTaskActivity?.(transition.sessionId, {
        state: transition.next.state,
        outcome: transition.next.outcome,
        source: transition.next.source,
        attentionKind: transition.next.attentionKind,
        message: transition.next.message,
        since: transition.next.since
      })
    },
    currentIncarnation: (sessionId) => {
      const row = persistence.sessions.findById(sessionId as never)
      return row?.observation.lastObservedIncarnationId ?? null
    },
    onRejected: (reason, event) => {
      process.stderr.write(
        `[icode] activity event rejected (${reason}) session=${String(event.sessionId ?? '?')}\n`
      )
    }
  })
  const activityServer = new ActivityHookServer({
    socketPath: activitySocketPath,
    ingest: (event) => activity.ingest(event),
    onPermissionRequest: (event) =>
      permissionService?.request({
        sessionId: event.sessionId,
        toolName: event.toolName,
        input: event.toolInput
      }) ?? null,
    onRejected: (reason, detail) => {
      // A zero-byte connection cannot be the shipped hook: it either sends a
      // frame or exits before connecting. Windows named pipes are world-open,
      // and security software probes them, so this is routine noise rather
      // than a dropped event.
      if (reason === 'empty-payload') return
      process.stderr.write(
        `[icode] activity payload dropped (${reason})${detail ? `: ${detail}` : ''}\n`
      )
    }
  })

  /**
   * One guest command runner for the process. It holds no per-distro state, so a
   * distro restart needs no invalidation.
   */
  const isWindowsHost = process.platform === 'win32'
  const wslRunner = new WslCommandRunner({
    // Guest Git, clone, and the managed Host all cross this gateway. The env is
    // applied guest-side so both proxy spellings and the NAT-rewritten address
    // survive the Windows boundary.
    guestEnvironment: (distro) => network.wslGuestEnvironment(distro)
  })
  /**
   * `$HOME` is stable for a distro registration and is consulted by worktree
   * routing, trust, the relay and the folder picker. One cached probe replaces
   * a fresh `wsl.exe` spawn at each call site.
   */
  const guestHomeCache = createGuestHomeCache(wslRunner)
  const managedHooks = new ManagedHooksService({
    directory: activityDirectory,
    home: app.getPath('home'),
    execPath: process.execPath,
    electronRunAsNode: !process.execPath.endsWith('node'),
    loadEnabled: () => loadAppPreferences(app.getPath('userData')).agentStatusHooksEnabled,
    saveEnabled: (enabled) =>
      updateAppPreferences(app.getPath('userData'), { agentStatusHooksEnabled: enabled }),
    isAvailable: (provider) =>
      managedHookDetectCommands(provider).some((name) => findExecutable(name) !== null),
    runner: wslRunner,
    readGuestHome: (distro) => guestHomeCache.read(distro),
    ...(isWindowsHost
      ? {
          guestExecutablePath: toGuestVisiblePath(process.execPath),
          activitySocket: activitySocketPath
        }
      : {}),
    guestStatePath: join(app.getPath('userData'), 'managed-hooks-guest.json')
  })

  /**
   * Harness workspace trust is prepared for every session, not only Claude.
   * The service owns the per-harness adapters and writes only the record a user
   * would create by accepting a harness's own trust dialog.
   */
  const workspaceTrust = createWorkspaceTrust({
    runner: wslRunner,
    localHome: app.getPath('home'),
    readGuestHome: (distro) => guestHomeCache.read(distro)
  })
  /**
   * Worktree scope for WSL: derived from the profile directory, exactly as the
   * Host relay scope is, so two iCode profiles on one distro never share checkouts.
   */
  const wslProfileScope = (): string => profileSocketScope(app.getPath('userData'))
  /**
   * The W3 tree, read once.
   *
   * Its absence must not block a local-only user, so nothing here throws at
   * startup: the relay is built on first use and reports a typed failure if the
   * tree is missing.
   */
  const wslArtifacts: WslArtifactLoad = isWindowsHost
    ? loadWslArtifacts()
    : {
        ok: false,
        root: '',
        error: makeAppError(
          'WSL_HOST_DEPLOY_FAILED',
          'WSL is only available on Windows.'
        )
      }

  const supervisor = new HostSupervisor(undefined, {
    ICODE_ACTIVITY_SOCKET: activitySocketPath
  })

  /**
   * Built on first WSL use, not at startup.
   *
   * `WslHostRelay` is W5's endpoint (which itself revalidates the target and calls
   * W4's `ensure`), so this composition adds no lifecycle of its own.
   */
  /**
   * One holder instance for the process: the update installer must be able to
   * release holders that were spawned by earlier app runs, not just this relay.
   */
  const wslHolder = createWslHolder({
    store: createHolderRecordStore(join(app.getPath('userData'), 'wsl-host-holders')),
    queryProcess: createWindowsProcessQuery(),
    execPath: process.execPath,
    holderEntryPath: supervisor.hostEntryPath,
    readyDirectory: join(app.getPath('userData'), 'wsl-host-holders', 'spawn')
  })

  let wslRelayInstance: WslHostRelay | null = null
  const buildWslRelay = (manifest: HostArtifactManifest, artifactRoot: string): WslHostRelay =>
    new WslHostRelay({
      runner: wslRunner,
      // W57's validator: the persisted target is re-proved before any Host is used.
      validateTarget: createTargetValidator({ runner: wslRunner }),
      openLifecycle: (hostRoot) =>
        new WslHostLifecycle({
          runner: wslRunner,
          validateTarget: createTargetValidator({ runner: wslRunner }),
          // The Windows holder is W4's; this process may not be able to spawn one
          // (a Linux controller cannot), which W4 reports honestly.
          holder: wslHolder,
          store: createGuestHostStore(join(app.getPath('userData'), 'wsl-guest-hosts')),
          artifactRoot,
          manifest,
          hostRoot
        }),
      store: createGuestHostStore(join(app.getPath('userData'), 'wsl-guest-hosts')),
      artifactRoot,
      manifest,
      profileDir: app.getPath('userData'),
      readGuestHome: (distro, options) => guestHomeCache.read(distro, options ?? {}),
      // The one process the relay needs to know how to start: `wsl.exe`, from an
      // explicit Windows cwd, so an inherited deleted cwd cannot break every bridge.
      bridgeChildDeps: {
        program: resolveWslExecutablePath(),
        cwd: resolveWslInteropCwd(process.env),
        env: process.env
      }
    })

  const wslRelay = {
    start: async (
      target: Parameters<WslHostRelay['start']>[0],
      options?: { signal?: AbortSignal }
    ) => {
      if (!wslArtifacts.ok) {
        return {
          status: 'unavailable' as const,
          error: wslArtifacts.error,
          detail: 'artifacts_missing'
        }
      }
      wslRelayInstance ??= buildWslRelay(wslArtifacts.manifest, wslArtifacts.root)
      return wslRelayInstance.start(target, options)
    }
  }

  const wslHosts = createWslHostClientPool({ relay: wslRelay })
  const host = new SupervisorHostGateway(supervisor, wslHosts)
  const harness = createHarnessDetector()
  /**
   * Discovery is expensive in WSL (shell + login PATH + one lookup + one version
   * probe per harness). The dialog asks for the list and Start asks again; these
   * caches make the second question free for a short while.
   */
  const harnessProbes = createGuestHarnessProbeCache(wslRunner)
  const detectionResults = createDetectionResultCache()
  const worktrees = new WorktreeStore(persistence.database)
  /**
   * Both local Git paths share one executor. Its env provider reads the proxy
   * runtime on every command, so a settings change reaches clone, fetch, push,
   * and the session worktree operations without a restart.
   */
  const localGitExecutor = createLocalGitExecutor({
    envProvider: () => network.gitEnv()
  })
  const gitWorktrees = new GitWorktreeService({
    // Why: session checkouts live on the Linux filesystem, never beside a
    // DrvFs repository where Git operations are an order of magnitude slower.
    worktreeRoot: join(app.getPath('userData'), 'worktrees'),
    localExecutor: localGitExecutor,
    // W6: a WSL repository's Git and worktrees run in its distro. The local root
    // above stays exactly what it was.
    router: createGitExecutorRouter({
      localWorktreeRoot: join(app.getPath('userData'), 'worktrees'),
      runner: wslRunner,
      localExecutor: localGitExecutor,
      guestWorktreeRoot: async (distro) => {
        const home = await guestHomeCache.read(distro)
        return home === null ? null : `${home}/.icode/worktrees/${wslProfileScope()}`
      }
    })
  })
  /**
   * Repository changes are rare and coalesced by the renderer's refresh. An
   * event says only "re-read"; the database remains the source of truth.
   */
  const repoChangeListeners = new Set<() => void>()
  const emitRepoChange = (): void => {
    for (const listener of repoChangeListeners) {
      try {
        listener()
      } catch {
        // A dead window must not stop preparation.
      }
    }
  }
  const repositoryPreparations = new RepositoryPreparationService({
    repositories: persistence.repositories,
    prepare: (repository, isCancelled) =>
      prepareFirstCommit(repository, {
        runner: wslRunner,
        gitWorktrees,
        isCancelled
      }),
    now: Date.now,
    onChange: emitRepoChange
  })
  const projectFolders = new ProjectFolderService({
    runner: wslRunner,
    gitWorktrees,
    repositoryService: persistence.repositoryService,
    preparations: repositoryPreparations,
    validateTarget: createTargetValidator({ runner: wslRunner }),
    localHome: app.getPath('home'),
    readGuestHome: (distro) => guestHomeCache.read(distro)
  })
  // Resume preparation that was interrupted by the previous application exit.
  // Starting is non-blocking; the project rows already exist and the renderer
  // will read their persisted state on first load.
  repositoryPreparations.resume()
  /**
   * A detection answer is about one harness on one distro registration. The
   * registration id is part of the key: a replaced distro with the same name
   * must not inherit the old answer.
   */
  function detectionKey(id: HarnessId, target: Extract<ExecutionTarget, { kind: 'wsl' }>): string {
    return `${target.distro.trim().toLowerCase()}\u0000${target.distroId ?? ''}\u0000${id}`
  }

  function detectionPrefix(target: Extract<ExecutionTarget, { kind: 'wsl' }>): string {
    return `${target.distro.trim().toLowerCase()}\u0000${target.distroId ?? ''}\u0000`
  }

  /**
   * Detects one Harness **for a specific execution target**.
   *
   * This is the only place the distinction lives, because both the session
   * service and the Harness list in the UI must agree. A WSL target is probed
   * inside its own distro: a local `claude` on PATH says nothing about the guest.
   */
  async function detectHarnessForTarget(
    id: HarnessId,
    target: ExecutionTarget,
    options: { force?: boolean } = {}
  ): Promise<HarnessDetectionResult> {
    if (target.kind === 'local') return harness.detectOne(id)
    /**
     * A WSL **terminal** is Path A and needs no probe.
     *
     * W63 removed the guest shell spec precisely because the terminal's shell is
     * resolved inside the distro by `wsl.exe` itself. Reporting `shell` as
     * unavailable here would hide a working terminal; reporting it as available
     * with `wsl.exe` as its command states what will actually run.
     */
    if (id === 'shell') return guestTerminalDetection()

    const key = detectionKey(id, target)
    if (options.force !== true) {
      const cached = detectionResults.get(key)
      if (cached !== null) return cached
    }

    const { snapshot, transient } = await harnessProbes.get(target.distro, {
      ...(options.force === true ? { force: true } : {})
    })
    const { detector, context } = await createGuestHarnessDetector({
      runner: wslRunner,
      distro: target.distro,
      probe: snapshot
    })
    const detection = withGuestLaunchCommand(await detector.detectOne(id), {
      shell: context.shell
    })
    if (!transient && detection.state !== 'detection_failed') {
      detectionResults.set(key, detection)
    }
    return detection
  }

  /** One answer per in-flight provider change; detection is target-independent. */
  function invalidateHarnessDetection(): void {
    detectionResults.invalidate()
    harnessProbes.invalidate()
  }

  function removeProviderFiles(providerId: string): void {
    removeProviderRuntime(app.getPath('userData'), providerId)
  }

  /**
   * The WSL terminal entry shown in the New session dialog.
   *
   * `resolvedPath` is `wsl.exe` because that is the program the desktop Host
   * spawns for Path A; the guest shell behind it is the distro's own login shell.
   */
  function guestTerminalDetection(): HarnessDetectionResult {
    return {
      state: 'available',
      harness: 'shell',
      version: null,
      resolvedPath: resolveWslExecutablePath(process.env, process.platform),
      command: { command: resolveWslExecutablePath(process.env, process.platform), args: [] },
      diagnostics: {
        resolvedPath: resolveWslExecutablePath(process.env, process.platform),
        outcome: 'exited',
        exitCode: 0,
        signal: null,
        stdoutTail: '',
        stderrTail: '',
        durationMs: 0,
        observedAt: Date.now(),
        attempts: 1
        // Deliberately no probe evidence: Path A needs none, and inventing a
        // duration would make the diagnostics panel claim work that never ran.
      }
    }
  }

  /**
   * Provider launch inputs for one harness.
   *
   * The selection is read at launch time so changing it affects the next
   * session without restarting iCode. Provider credentials normally travel in
   * the PTY environment; Claude still receives its keyless hook overlay as a
   * second set of arguments.
   */
  const providerOverlayDirectory = join(activityDirectory, 'providers')
  pruneClaudeProviderOverlays(providerOverlayDirectory, Date.now())
  pruneProviderRuntime(app.getPath('userData'), Date.now())
  function providerLaunchSpecForHarness(
    id: HarnessId,
    target: ExecutionTarget
  ): { args: string[]; env: Record<string, string> } {
    if (!isProviderHarness(id)) return nativeLaunchSpec()
    const provider = persistence.providers.selected(id)
    if (provider === null) {
      if (id !== 'claude') return nativeLaunchSpec()
      if (target.kind !== 'wsl') return { args: hooks.launchArgs, env: {} }
      if (hooks.guestSettingsPath === null) return nativeLaunchSpec()
      return { args: ['--settings', toGuestVisiblePath(hooks.guestSettingsPath)], env: {} }
    }

    if (id !== 'claude') {
      const delivered = materializeProviderLaunch({
        userDataDir: app.getPath('userData'),
        homeDir: homedir(),
        provider,
        target
      })
      return { args: delivered.args, env: delivered.env }
    }

    const spec = providerLaunchSpec(provider)

    const hookArgs =
      target.kind === 'wsl'
        ? hooks.guestSettingsPath === null
          ? []
          : ['--settings', toGuestVisiblePath(hooks.guestSettingsPath)]
        : hooks.launchArgs

    if (Object.keys(spec.claudeEnv).length === 0) {
      return { args: [...spec.args, ...hookArgs], env: spec.env }
    }

    // Fallback only: merge the provider env into the hook overlay, because two
    // `--settings` files replace `env` instead of deep-merging it.
    const basePath =
      target.kind === 'wsl' && hooks.guestSettingsPath !== null
        ? hooks.guestSettingsPath
        : hooks.settingsPath
    const overlayPath = materializeClaudeProviderOverlay({
      baseSettingsPath: basePath,
      directory: providerOverlayDirectory,
      env: spec.claudeEnv
    })
    return {
      args: [
        ...spec.args,
        '--settings',
        target.kind === 'wsl' ? toGuestVisiblePath(overlayPath) : overlayPath
      ],
      env: {}
    }
  }

  /**
   * The plugin loader shape is selected at launch from the probed CLI version.
   * Provider args/env are otherwise untouched; an unknown version leaves the
   * environment alone and the installer reports the integration unsupported.
   */
  function launchSpecForHarness(
    id: HarnessId,
    target: ExecutionTarget,
    detection?: HarnessDetectionResult | null,
    approvalMode: ApprovalMode = DEFAULT_APPROVAL_MODE
  ): { args: string[]; env: Record<string, string> } {
    const spec = providerLaunchSpecForHarness(id, target)
    const approvalArgs = startWithoutPromptsArgs(id, approvalMode)
    const withApproval =
      approvalArgs.length === 0
        ? spec
        : { ...spec, args: [...spec.args, ...approvalArgs] }
    const version = detection?.state === 'available' ? detection.version : null
    if (id !== 'opencode' || version === null) return withApproval
    const api = openCodePluginApi(version)
    if (api === 'unknown') return withApproval
    return {
      ...withApproval,
      env: { ...withApproval.env, ICODE_OPENCODE_PLUGIN_API: api }
    }
  }

  const openCodeIntegrations = new OpenCodeIntegrationService({
    directory: app.getPath('userData'),
    userDataDir: app.getPath('userData'),
    runner: wslRunner,
    installGuest: installGuestOpenCodeIntegration,
    removeGuest: removeGuestOpenCodeIntegration
  })
  pluginActivityEnabled = openCodeIntegrations.getState().enabled
  openCodeIntegrations.subscribe((state) => {
    pluginActivityEnabled = state.enabled
    if (!state.enabled) activity.invalidatePluginActivity()
  })

  // Session creation can start from a remote-tracking ref, so branch
  // resolution and targeted refresh must exist before any session service.
  const remotes = new RemoteService({
    repositories: persistence.repositories,
    gitWorktrees
  })
  const branchRefs = new BranchService({
    repositories: persistence.repositories,
    worktrees,
    gitWorktrees,
    remotes
  })

  const sessions = new SessionService({
    database: persistence.database,
    repositories: persistence.repositories,
    sessions: persistence.sessions,
    worktrees,
    gitWorktrees,
    branches: branchRefs,
    host,
    workspaceTrust,
    /**
     * Path A: a terminal on the desktop Host whose child is `wsl.exe`.
     *
     * The PTY cwd is the app's userData directory — machine-local, because a
     * ConPTY cannot start in a Linux path (the reference implementation's `effectiveCwd: defaultCwd`).
     * The guest directory is entered by the child script.
     */
    resolveWslTerminal: (target, guestCwd) =>
      resolvePathATerminal(target, guestCwd, {
        runner: wslRunner,
        validateTarget: createTargetValidator({ runner: wslRunner }),
        ptyCwd: app.getPath('userData'),
        // Path A's PTY is on Windows, so the proxy values are placed in the
        // guest argv rather than the PTY environment.
        proxyEnv: (distro) => network.guestSessionEnv(distro)
      }),
    // Local discovery is the existing detector, unchanged. A WSL repository is
    // discovered inside its own distro, and its launch command is rewritten to run
    // under that distro's login shell.
    detectHarness: (id, target) => detectHarnessForTarget(id, target),
    /**
     * Claude always receives the hook overlay; a selected provider adds its
     * environment to the same document. Codex and OpenCode receive args/env.
     *
     * A WSL Agent gets its own overlay, because its hook commands must cross into
     * Windows; the file is read through `/mnt/<drive>/…`, since a Windows path is
     * not a path inside the distro.
     */
    launchSpec: (id, target, detection, approvalMode) =>
      launchSpecForHarness(id, target, detection, approvalMode),
    // Path A carries its proxy values in the guest argv built by
    // resolveWslTerminal; putting them in the Windows PTY env would collapse
    // the two spellings and never reach the guest.
    proxyEnv: async (target, pathA) => {
      if (pathA) return {}
      if (target.kind === 'wsl') return network.guestSessionEnv(target.distro)
      return network.localSessionEnv()
    },
    prepareIntegration: async (harness, target, detection) => {
      await managedHooks.prepareForSession(harness, target, detection)
      return openCodeIntegrations.prepareForSession(
        harness,
        target,
        detection?.state === 'available' ? detection.version : null
      )
    },
    onIncarnation: (sessionId, incarnationId) => activity.bindIncarnation(sessionId, incarnationId),
    activityFor: (sessionId) => activity.get(sessionId),
    onTerminalStatus: (event) => activity.ingestTerminal(event),
    onPluginStatus: (event) => activity.ingestPlugin(event)
  })

  let startupError: AppError | null = null
  let reconcile: SessionListView | null = null
  try {
    await activityServer.start()
  } catch (error) {
    // Activity is advisory: a failed listener must not block the workspace.
    process.stderr.write(`[icode] activity listener failed: ${String(error)}\n`)
  }

  try {
    sessions.start()
    reconcile = await sessions.reconcile()
    if (sessions.getLastHostError()) {
      process.stderr.write(
        `[icode] host reconciliation incomplete: ${sessions.getLastHostError()?.message}\n`
      )
    }
  } catch (error) {
    startupError = makeAppError('INTERNAL', 'iCode could not complete startup reconciliation.', {
      detail: error instanceof Error ? error.message : String(error),
      context: { log: supervisor.logPath }
    })
    process.stderr.write(`[icode] startup reconciliation failed: ${String(error)}\n`)
  }
  void reconcile

  let taskStoreForRemoval: TaskStore | null = null
  const sessionRemovals = new SessionRemovalService({
    database: persistence.database,
    sessions: persistence.sessions,
    repositories: persistence.repositories,
    worktrees,
    gitWorktrees,
    host,
    workspaceTrust,
    summarise: (sessionId) => sessions.get(sessionId),
    activeTasksOnChain: (repoId, branch) =>
      taskStoreForRemoval?.countActiveTasksOnChain(repoId, branch) ?? 0,
    activeTasksInWorktree: (worktreePath) =>
      taskStoreForRemoval?.active().filter((task) => task.worktreePath === worktreePath).length ??
      0
  })

  // The repository list asks a distro about its own checkout; without this the
  // only available answer would be a local stat, which is the wrong machine.
  persistence.repositoryService.useHostFs((target) => gitWorktrees.hostFsFor(target))

  const files = new WorkspaceFilesService({
    sessions,
    repositories: persistence.repositories,
    worktrees,
    gitWorktrees,
    runner: wslRunner,
    trashStateFile: join(app.getPath('userData'), 'files-trash.json')
  })
  // Best-effort retention; never blocks startup or a session.
  void files.purgeTrash().catch(() => undefined)

  const gitWorkspace = new GitWorkspaceService({
    repositories: persistence.repositories,
    worktrees,
    gitWorktrees,
    sessions
  })
  const clonePersistence = new ClonePersistenceService({ gitWorktrees })
  const clone = new CloneService({
    gitWorktrees,
    projectFolders,
    runner: wslRunner,
    // A per-user directory is the Windows ACL boundary; the attempt inside it
    // is 0700/0600 and lives only while the clone does.
    credentialRoot: join(app.getPath('userData'), 'clone-auth'),
    persistence: clonePersistence
  })
  const cloneSsh = new CloneSshService({ gitWorktrees, runner: wslRunner })
  const commitMessages = new CommitMessageService({
    sessions,
    gitWorkspace,
    detectHarness: detectHarnessForTarget,
    wslRunner
  })
  /*
   * Watchers exist only for local targets. A guest checkout is owned by the
   * distro: its DrvFs spelling is not a reliable watch on this side, and the
   * renderer already polls every two seconds when a watch target is absent.
   * The resolver gates on the persisted execution target before any guest
   * call, so a WSL session never spends a `wslpath` or a guest `git rev-parse`
   * just to be told to poll.
   */
  const watchTargetResolvers = createWatchTargetResolvers({
    worktrees,
    sessions,
    repositories: persistence.repositories,
    gitWorkspace
  })

  /*
   * The physical watchers run in a dedicated, non-detached child. The main
   * process never imports chokidar or parcel, so a crawl or a native watcher
   * crash cannot stall the window; a failed child leaves both panes on their
   * polling fallback.
   */
  const watcherEntryPath = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'watch', 'index.js')
    : join(app.getAppPath(), 'out', 'watch', 'index.js')
  const watcherSupervisor =
    process.env.ICODE_WATCH_CHILD === '0'
      ? null
      : new WatcherSupervisor({
          entryPath: watcherEntryPath,
          logPath: join(app.getPath('userData'), 'logs', 'watcher.log')
        })
  const watchClient: WatchClient = watcherSupervisor ?? createDisabledWatchClient()

  const gitStatusWatcher = new GitStatusWatcherService({
    resolveTarget: watchTargetResolvers.resolveGitWatchTarget,
    client: watchClient
  })

  const filesWatcher = new WorkspaceFilesWatcherService({
    resolveTarget: watchTargetResolvers.resolveFilesWatchTarget,
    client: watchClient
  })

  /*
   * The watch perf probe reads main-process truth through the inspector. It is
   * env-gated so the product surface is absent in normal runs.
   */
  if (process.env.ICODE_WATCH_PERF === '1') {
    ;(globalThis as unknown as Record<string, unknown>).__icodeWatchStats = () => ({
      files: filesWatcher.stats(),
      git: gitStatusWatcher.stats(),
      watcherChild: watcherSupervisor?.stats() ?? null
    })
  }

  /**
   * The Harness list for one execution target.
   *
   * Detection is per target, not per app: a WSL repository's Agents live inside
   * the distro, so showing this machine's probes would be a confident wrong
   * answer — and would offer an Agent that the guest cannot run.
   */
  async function listHarnesses(
    input: { repoId?: string; force?: boolean } = {}
  ): Promise<HarnessDetectionResult[]> {
    let target: ExecutionTarget = { kind: 'local' }
    if (input.repoId !== undefined) {
      const repoId = parseRepoId(input.repoId)
      const repository = repoId === null ? null : persistence.repositories.findById(repoId)
      if (!repository) {
        throw makeAppError('INVALID_ARGUMENT', 'That repository is not registered.', {
          context: { repoId: input.repoId }
        })
      }
      target = repository.executionTarget
    }
    if (input.force === true && target.kind === 'wsl') {
      detectionResults.invalidate(detectionPrefix(target))
      harnessProbes.invalidate(target.distro)
    }
    return Promise.all(
      HARNESS_IDS.map((id) =>
        detectHarnessForTarget(id, target, {
          ...(input.force === true ? { force: true } : {})
        })
      )
    )
  }

  /**
   * Task composition.
   *
   * The store is the durable half; the service owns lifecycle rules; the
   * dispatcher owns the queue. They are separate objects because they fail
   * independently: a dispatch failure must not corrupt a task record, and a
   * schedule tick must be able to create a task without being able to start it.
   */
  const taskStore = new TaskStore(persistence.database)
  taskStoreForRemoval = taskStore
  const mergeStore = new MergeStore(persistence.database)
  const chainService = new ChainService({
    repositories: persistence.repositories,
    tasks: taskStore,
    gitWorktrees,
    branches: branchRefs
  })
  taskStoreForActivity = taskStore
  let supervisorService: SupervisorService | null = null

  /**
   * Host-confirmed session facts for task display.
   *
   * Updated from the same reconciled list the renderer sees, so a task never
   * claims "live" on the strength of a persisted row.
   */
  const sessionFacts = new Map<string, { state: string; exitCode: number | null }>()
  const refreshSessionFacts = async (): Promise<void> => {
    const view = await sessions.list().catch(() => null)
    if (!view) return
    sessionFacts.clear()
    for (const entry of view.sessions) {
      sessionFacts.set(entry.id, { state: entry.state, exitCode: entry.exitCode })
    }
  }

  const sessionWorktreePath = (sessionId: string): string | null => {
    const row = persistence.sessions.findById(sessionId as never)
    const worktree = row ? worktrees.findBySession(row.id) : null
    return worktree?.path ?? null
  }

  let composeTaskPrompt: ((task: TaskRecord) => Promise<string>) | null = null

  const taskDispatcher = new TaskDispatcher({
    tasks: taskStore,
    sessions,
    now: () => Date.now(),
    onChange: () => emitTaskChange(),
    isSessionLive: (sessionId) => {
      const facts = sessionFacts.get(sessionId)
      return facts?.state === 'live' || facts?.state === 'starting'
    },
    sessionState: (sessionId) => sessionFacts.get(sessionId) ?? null,
    sessionWorktree: sessionWorktreePath,
    activity,
    onWorkerQuestion: (question) => onWorkerQuestion?.(question),
    composePrompt: (task) =>
      composeTaskPrompt === null ? Promise.resolve(task.prompt) : composeTaskPrompt(task),
    resolveTaskBase: (task) => chainService.resolveTaskBase(task)
  })

  const mergeService = new MergeService({
    database: persistence.database,
    repositories: persistence.repositories,
    worktrees,
    merges: mergeStore,
    tasks: taskStore,
    gitWorktrees,
    gitWorkspace,
    now: () => Date.now(),
    newId: () => `merge_${globalThis.crypto.randomUUID()}`,
    onChanged: () => {
      taskDispatcher.kick()
      emitTaskChange()
    }
  })

  const taskService = new TaskService({
    tasks: taskStore,
    repositories: persistence.repositories,
    sessions,
    now: () => Date.now(),
    newId: () => `task_${globalThis.crypto.randomUUID()}`,
    isSessionLive: (sessionId) => {
      const facts = sessionFacts.get(sessionId)
      return facts?.state === 'live' || facts?.state === 'starting'
    },
    // The existing session-scoped listing, reached through the task's own
    // session. No second diff implementation exists.
    listChanges: async (sessionId) => {
      const result = await gitWorkspace.sessionChanges(sessionId)
      return result.status === 'available'
        ? {
            status: 'available',
            files: result.files.map((file) => ({
              path: file.path,
              oldPath: file.oldPath,
              status: file.status,
              origin: file.origin,
              additions: file.additions,
              deletions: file.deletions,
              binary: file.binary,
              symlink: file.symlink
            })),
            baselineOid: result.baselineOid,
            listTruncated: result.listTruncated
          }
        : { status: 'unavailable', reason: result.reason, detail: result.detail }
    },
    onQueueChanged: () => {
      taskDispatcher.kick()
      emitTaskChange()
    },
    merges: mergeStore
  })

  onTaskActivity = (sessionId, activityState) => {
    taskDispatcher.onActivity(sessionId, activityState)
  }

  const taskScheduler = new TaskScheduler({
    tasks: taskStore,
    taskService,
    now: () => Date.now(),
    newOccurrenceId: () => `occ_${globalThis.crypto.randomUUID()}`,
    newScheduleId: () => `sch_${globalThis.crypto.randomUUID()}`,
    onChange: () => emitTaskChange()
  })

  const supervisorStore = new SupervisorStore(persistence.database)
  supervisorService = new SupervisorService({
    userDataDir: app.getPath('userData'),
    execPath: process.execPath,
    now: () => Date.now(),
    store: supervisorStore,
    sessions,
    tasks: taskService,
    taskStore,
    repositories: persistence.repositories,
    gitWorkspace,
    workspaceFiles: files,
    listHarnesses,
    activity,
    onError: (error) => {
      // `String(error)` prefixes the message with "Error:", which made routine
      // control-plane diagnostics look like application failures.
      process.stderr.write(
        `[icode] supervisor: ${error instanceof Error ? error.message : String(error)}\n`
      )
    },
    onRejected: (reason, detail) => {
      // A zero-byte control connection is an external pipe probe or a client
      // that was interrupted before it wrote; neither is a supervisor failure.
      if (reason === 'empty-payload') return
      process.stderr.write(
        `[icode] supervisor: a control request was rejected (${reason})${detail ? `: ${detail}` : ''}\n`
      )
    }
  })
  await supervisorService.start().catch((error) => {
    process.stderr.write(`[icode] supervisor control plane failed to start: ${String(error)}\n`)
  })

  const assistantStore = new AssistantStore(persistence.database)
  const assistantPolicy = new AssistantPolicy({ tasks: taskStore, now: () => Date.now() })
  const newAssistantId = (prefix: string): string =>
    `${prefix}_${globalThis.crypto.randomUUID()}`
  permissionService = new PermissionService({
    tasks: taskStore,
    now: () => Date.now(),
    newId: newAssistantId
  })

  const botStore = new BotStore(persistence.database)
  const groupStore = new GroupStore(persistence.database)
  const itemStore = new ItemStore(persistence.database)
  // Assigned once the task-change fan-out exists; item writes then refresh the
  // same listeners the task queue already uses.
  let notifyItemChange: () => void = () => undefined
  let answerItemQuestion: (notice: {
    task: TaskRecord
    question: { id: string; authorKind: string; authorBotId: string | null; body: string }
    answer: { id: string; body: string }
  }) => void = () => undefined
  const itemService = new ItemService({
    tasks: taskStore,
    items: itemStore,
    now: () => Date.now(),
    newId: newAssistantId,
    onChange: () => notifyItemChange(),
    onAnswer: (notice) => answerItemQuestion(notice)
  })
  onWorkerQuestion = ({ task, body, dedupeKey }) => {
    try {
      itemService.askWorker(task.id, body, dedupeKey)
    } catch (error) {
      process.stderr.write(`[icode] worker question: ${String(error)}\n`)
    }
  }
  const memoryFiles = new MemoryService({ dataDir: app.getPath('userData') })
  const botSkills = new BotSkillService(app.getPath('userData'))
  memoryFiles.useMigration(
    migrateLegacyMemory({
      bots: botStore,
      legacy: new BotMemoryStore(persistence.database),
      files: memoryFiles,
      now: () => Date.now()
    }).catch((error: unknown) => {
      process.stderr.write(`[icode] bot memory migration: ${String(error)}\n`)
    })
  )
  const botService = new BotService({
    database: persistence.database,
    assistants: assistantStore,
    bots: botStore,
    groups: groupStore,
    dataDir: app.getPath('userData'),
    tasks: taskStore,
    newId: newAssistantId,
    now: () => Date.now()
  })
  let peerMailService: PeerMailService | null = null
  const peerMailPort = {
    send: (input: { fromBotId: string; to: string; body: string; depth?: number }) => {
      if (peerMailService === null) throw new Error('Bot mail is not ready.')
      return peerMailService.send(input)
    }
  }
  const botRuntimes = new BotRuntimeRegistry({
    bots: botStore,
    botService,
    memoryFiles,
    peerMail: peerMailPort,
    groups: groupStore,
    items: itemService,
    store: assistantStore,
    tasks: taskService,
    taskStore,
    repositories: persistence.repositories,
    sessions,
    supervisors: supervisorService!,
    gitWorkspace,
    policy: assistantPolicy,
    listHarnesses,
    detectHarness: detectHarnessForTarget,
    listWslDistros: async () =>
      toWslDistroListPayload(await discoverWslDistros({ runner: wslRunner })),
    readGuestHome: (distro) => guestHomeCache.read(distro),
    wslRunner,
    workspaceTrust,
    userDataDir: app.getPath('userData'),
    newId: newAssistantId,
    now: () => Date.now(),
    onError: (error) => {
      process.stderr.write(`[icode] bot runtime: ${String(error)}\n`)
    }
  })
  botService.setStatusProvider((botId) => botRuntimes.statusFor(botId))
  const peerMail = new PeerMailService({
    store: new PeerMailStore(persistence.database),
    botInfo: (botId) => {
      const bot = botStore.findById(botId)
      return bot === null
        ? null
        : {
            id: bot.id,
            name: bot.name,
            paused: bot.pausedAt !== null,
            archived: bot.archivedAt !== null
          }
    },
    findBotByName: (name) => {
      const bot = botStore.findByName(name)
      return bot === null
        ? null
        : {
            id: bot.id,
            name: bot.name,
            paused: bot.pausedAt !== null,
            archived: bot.archivedAt !== null
          }
    },
    deliver: async (botId, prompt) => {
      const runtime = botRuntimes.ensure(botId)
      const { runId } = await runtime.service.send({ text: prompt, role: 'system' })
      const completion = await runtime.waitForRun(runId)
      const answer =
        [...completion.messages]
          .reverse()
          .find(
            (message) =>
              message.role === 'assistant' &&
              message.kind !== 'error' &&
              message.kind !== 'status'
          )?.body ?? null
      return { answer }
    },
    now: () => Date.now(),
    newId: newAssistantId,
    onError: (error) => {
      process.stderr.write(`[icode] bot mail: ${String(error)}\n`)
    }
  })
  peerMailService = peerMail
  peerMail.start()
  const botAutomations = new BotAutomationService({
    store: new BotAutomationStore(persistence.database),
    botInfo: (botId) => {
      const bot = botStore.findById(botId)
      return bot === null
        ? null
        : { id: bot.id, paused: bot.pausedAt !== null, archived: bot.archivedAt !== null }
    },
    deliver: async (botId, prompt) => {
      await botRuntimes.ensure(botId).service.send({ text: prompt, role: 'system' })
    },
    now: () => Date.now(),
    newId: newAssistantId,
    onError: (error) => {
      process.stderr.write(`[icode] bot automation: ${String(error)}\n`)
    }
  })
  botAutomations.start()
  const groupChat = new GroupChatService({
    store: groupStore,
    botInfo: (botId) => {
      const bot = botService.getBot(botId)
      return bot === null
        ? null
        : {
            id: bot.id,
            name: bot.name,
            paused: bot.pausedAt !== null,
            archived: bot.archivedAt !== null
          }
    },
    runtime: botRuntimes,
    composeTurnPrompt: composeGroupTurnPrompt,
    now: () => Date.now(),
    newId: newAssistantId,
    onEvent: (event) => {
      // A read only changes the reader's watermark, not bot activity.
      if (event.type !== 'read') emitBotChange()
    },
    onDeleteGroup: (groupId, threadIds) => {
      taskStore.clearGroup(groupId)
      assistantStore.archiveRoomThreadsForGroupThreads(threadIds, Date.now())
    },
    onError: (error) => {
      process.stderr.write(`[icode] group chat: ${String(error)}\n`)
    }
  })
  answerItemQuestion = ({ task, question, answer }) => {
    if (
      task.groupId !== null &&
      task.groupThreadId !== null &&
      question.authorBotId !== null
    ) {
      try {
        groupChat.wakeFromItem({
          groupId: task.groupId,
          threadId: task.groupThreadId,
          botId: question.authorBotId,
          taskId: task.id,
          answerId: answer.id,
          question: question.body,
          answer: answer.body
        })
      } catch (error) {
        process.stderr.write(`[icode] item answer wake: ${String(error)}\n`)
      }
    }
    if (
      question.authorKind === 'system' &&
      task.sessionId !== null &&
      task.status === 'waiting'
    ) {
      void deliverWorkerAnswer(task.sessionId, answer.body)
    }
  }

  async function deliverWorkerAnswer(sessionId: string, text: string): Promise<void> {
    try {
      const session = await sessions.get(sessionId)
      if (session.state !== 'live' || !session.incarnationId) return
      await sessions.write(sessionId, session.incarnationId, buildAgentPromptPaste(text))
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, AGENT_SUBMIT_DELAY_MS)
        timer.unref?.()
      })
      await sessions.write(sessionId, session.incarnationId, '\r')
    } catch (error) {
      process.stderr.write(`[icode] item answer delivery: ${String(error)}\n`)
    }
  }
  composeTaskPrompt = async (task) => {
    if (task.botId === null) return task.prompt
    const bot = botService.getBot(task.botId)
    if (bot === null) return task.prompt
    const memory = await memoryFiles.promptMemory(bot.id)
    return buildBotTaskPrompt({
      bot,
      memory,
      prompt: task.prompt,
      acceptanceCriteria: task.acceptanceCriteria
    })
  }
  assistantNotifier = new AssistantNotifier({
    serviceForBot: (botId) => {
      try {
        return botRuntimes.ensure(botId).service
      } catch {
        return null
      }
    },
    taskStore,
    repositories: persistence.repositories,
    settingsForBot: (botId) => botService.settingsFor(botId),
    now: () => Date.now(),
    isWindowFocused: () => BrowserWindow.getFocusedWindow() !== null,
    onOsNotify: ({ title, body, messageId, botId }) => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        const window = BrowserWindow.getAllWindows().find((entry) => !entry.isDestroyed())
        if (window) presentWindow(window)
        // The message card is persisted, so the destination is resolved at
        // click time against the current task rather than the notify-time need.
        const message = assistantStore.getMessage(messageId)
        const taskId = message === null ? null : notificationTaskId(message.card)
        const task = taskId === null ? null : taskStore.findById(taskId)
        const destination = notificationDestination(message?.notificationKind ?? null, task)
        let service
        try {
          service = botRuntimes.ensure(botId).service
        } catch {
          // The bot was archived; the message and its task are still durable.
          return
        }
        if (destination.kind === 'assistant' || message === null) {
          service.focus(messageId)
          return
        }
        // The user is acting on the task, not reading the card. Acknowledge the
        // message so the bot's badge clears without emitting a competing focus.
        service.markNotificationRead(messageId)
        if (window !== undefined && !window.webContents.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.sessionEvent, {
            type: 'notification-focus',
            destination
          })
        }
      })
      notification.show()
    }
  })

  /**
   * Task-change notification.
   *
   * The renderer re-reads the list on this rather than polling: a task changes
   * because main observed something, so main is the one that knows.
   */
  /**
   * Keeps the task layer's view of session liveness current.
   *
   * Facts come from the same events the renderer sees, and are applied BEFORE
   * the dispatcher looks at them, so a task never acts on a stale state.
   */
  const trackSessionFacts = (payload: {
    type?: string
    sessionId?: string
    exitCode?: number
    session?: { id: string; state: string; exitCode: number | null }
  }): void => {
    if (payload.type === 'state' && payload.session) {
      sessionFacts.set(payload.session.id, {
        state: payload.session.state,
        exitCode: payload.session.exitCode
      })
      return
    }
    if (payload.type === 'exit' && payload.sessionId) {
      // The event carries the code the process actually exited with. Defaulting
      // it to 0 here would turn every crash into a clean finish — the exact
      // false completion the task layer must never record.
      const code = (payload as { exitCode?: unknown }).exitCode
      sessionFacts.set(payload.sessionId, {
        state: 'exited',
        exitCode: typeof code === 'number' && Number.isInteger(code) ? code : null
      })
    }
  }

  const botListeners = new Set<() => void>()
  const emitBotChange = (): void => {
    for (const listener of botListeners) {
      try {
        listener()
      } catch {
        // A dead window must not stop a bot.
      }
    }
  }
  botService.subscribe(() => emitBotChange())
  botRuntimes.subscribe(() => emitBotChange())

  /**
   * Posts bot-task milestones into the group room that requested the work.
   *
   * The room is a conversation, not an event log, so only approval, start,
   * review, change request and failure get a line. Dedupe keys make every
   * queue pass idempotent, and the thread the task came from wins over the
   * group's default thread.
   */
  const groupNoticesPosted = new Set<string>()
  const syncGroupTaskNotices = (): void => {
    // Include older attempts: "changes requested" lives on the predecessor,
    // which a successor hides from the default (latest-attempt) listing.
    for (const task of taskStore.list({ includeAttempts: true, limit: 500 })) {
      if (task.groupId === null || task.botId === null || task.archivedAt !== null) continue
      const group = groupStore.findGroup(task.groupId)
      if (group === null) continue
      const name = botService.getBot(task.botId)?.name ?? 'A bot'
      const milestone = taskGroupMilestone(task, name)
      if (milestone === null || groupNoticesPosted.has(milestone.key)) continue
      const threads = groupStore.listThreads(group.id)
      const requested =
        task.groupThreadId === null ? null : groupStore.findThread(task.groupThreadId)
      const thread =
        requested !== null && requested.groupId === group.id
          ? requested
          : (threads.find((entry) => entry.isDefault) ?? threads[0])
      if (thread === undefined) continue
      try {
        groupChat.postSystemMessage({
          groupId: group.id,
          threadId: thread.id,
          body: milestone.body,
          dedupeKey: milestone.key,
          taskId: task.id,
          card: {
            type: 'task',
            taskId: task.id,
            repoId: task.repoId,
            title: task.title,
            status: task.status,
            approval: task.approval
          }
        })
        groupNoticesPosted.add(milestone.key)
      } catch {
        // A room notice must never break the queue.
      }
    }
  }

  /**
   * A bot's closed work leaves a dated line in memory/journal/YYYY-MM.md, so
   * finished items stay findable after MEMORY.md moves on. Both a done item and
   * a canceled one are closes; the file write dedupes by date and task.
   */
  const journalWrites = new Set<string>()
  const syncBotJournals = (): void => {
    for (const task of taskStore.list({ includeAttempts: true, limit: 500 })) {
      if (task.botId === null) continue
      const status = itemStatus(task)
      if (status !== 'done' && status !== 'canceled') continue
      const key = `task:${task.id}`
      const writeKey = `${task.botId}:${key}:${status}`
      if (journalWrites.has(writeKey)) continue
      journalWrites.add(writeKey)
      void memoryFiles
        .appendJournal(task.botId, {
          key,
          status,
          title: task.title,
          at: task.updatedAt
        })
        .then(() => undefined)
        .catch((error: unknown) => {
          journalWrites.delete(writeKey)
          process.stderr.write(`[icode] bot journal: ${String(error)}\n`)
        })
    }
  }

  /**
   * Keeps every bot's MEMORY.md at its index cap without a model: the oldest
   * facts move to memory/archive.md and Undo can put them back. Runs once at
   * startup and every six hours.
   */
  const tidyBotMemory = async (): Promise<void> => {
    for (const bot of botService.listSummaries()) {
      try {
        const loaded = await memoryFiles.promptLines(bot.id)
        if (loaded.omitted > 0) await memoryFiles.tidyUp(bot.id)
      } catch (error) {
        process.stderr.write(`[icode] bot memory tidy-up: ${String(error)}\n`)
      }
    }
  }
  const tidyTimer = setInterval(() => void tidyBotMemory(), 6 * 60 * 60 * 1000)
  tidyTimer.unref?.()
  void tidyBotMemory()

  // Backfill closes that predate the journal; the file write dedupes.
  syncBotJournals()

  const taskListeners = new Set<() => void>()
  const emitTaskChange = (): void => {
    supervisorService?.notifyTaskChange()
    assistantNotifier?.onChange()
    syncGroupTaskNotices()
    syncBotJournals()
    for (const listener of taskListeners) {
      try {
        listener()
      } catch {
        // A dead window must not stop the queue.
      }
    }
  }
  notifyItemChange = emitTaskChange

  const removalListeners = new Set<() => void>()
  const emitRemovalChange = (): void => {
    for (const listener of removalListeners) {
      try {
        listener()
      } catch {
        // A dead window must not stop cleanup.
      }
    }
  }
  const removals = new RepositoryRemovalService({
    database: persistence.database,
    repositories: persistence.repositories,
    sessions: persistence.sessions,
    worktrees,
    merges: mergeStore,
    sessionService: sessions,
    repositoryService: persistence.repositoryService,
    mergeService,
    gitWorktrees,
    jobs: new RepoRemovalJobStore(persistence.database),
    uiState: persistence.uiState,
    gitStatusWatcher,
    filesWatcher,
    workspaceFiles: files,
    preparations: repositoryPreparations,
    now: () => Date.now(),
    onTasksPurged: () => {
      taskDispatcher.kick()
      emitTaskChange()
    },
    onRepoChanged: emitRepoChange,
    onChanged: emitRemovalChange
  })

  let shutdownPromise: Promise<void> | null = null
  let taskArchiveTimer: NodeJS.Timeout | null = null

  /**
   * Test/mirror seam: an explicitly supplied feed base overrides both the
   * release check and electron-updater's channel. Only http(s) is accepted.
   * Production leaves the variable unset and reads the public GitHub feed.
   */
  const updateFeedBaseUrl = (() => {
    const raw = process.env.ICODE_UPDATE_FEED_BASE_URL?.trim()
    if (raw === undefined || raw.length === 0) return null
    try {
      const url = new URL(raw)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      return url.toString().replace(/\/+$/u, '')
    } catch {
      return null
    }
  })()
  const updateLogger = createUpdateLogger(
    join(app.getPath('userData'), 'logs', 'update.log')
  )
  if (updateFeedBaseUrl !== null) {
    updateLogger.warn(`using override update feed: ${updateFeedBaseUrl}`)
  }

  /**
   * A successful install changes app.getVersion(), so a journal entry that no
   * longer matches proves the previous attempt did not finish. Keep old entries
   * out of the banner after a week; the file is still on disk for diagnostics.
   */
  const updateJournal = createUpdateJournal(join(app.getPath('userData'), 'updates'))
  const journalEntry = updateJournal.read()
  let interruptedInstall: UpdateJournalEntry | null = null
  if (journalEntry !== null) {
    // Equal means the install landed. Older means the target was superseded
    // (for example by a manual install); neither is an interrupted update.
    const comparison = compareVersions(journalEntry.toVersion, app.getVersion())
    if (comparison !== null && comparison <= 0) {
      updateLogger.info(`update to ${journalEntry.toVersion} completed`)
      updateJournal.clear()
    } else if (Date.now() - journalEntry.startedAt < 7 * 24 * 60 * 60 * 1000) {
      interruptedInstall = journalEntry
    } else {
      updateJournal.clear()
    }
  }

  const updates = createUpdateService({
    currentVersion: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    appImage: process.env.APPIMAGE,
    feed: createReleaseFeed({
      fetch: (url, init) => network.fetch(url, init),
      platform: process.platform,
      arch: process.arch,
      feedBaseUrl: updateFeedBaseUrl
    }),
    backend: createUpdateBackend({
      feedBaseUrl: updateFeedBaseUrl,
      logger: updateLogger
    }),
    logger: updateLogger,
    journal: updateJournal,
    interruptedInstall,
    preferences: {
      load: () => loadAppPreferences(app.getPath('userData')),
      update: (patch) => updateAppPreferences(app.getPath('userData'), patch)
    },
    sessions: {
      listLive: async () => {
        const snapshot = await sessions.updateSnapshot()
        // Historical unavailable rows are not processes and must not block an
        // update. Only a session that may still be running but whose own host
        // cannot prove it does.
        if (snapshot.unaccounted.length > 0) {
          throw makeAppError(
            'UPDATE_INSTALL_FAILED',
            'Could not inspect running sessions.',
            {
              detail: snapshot.unaccounted
                .map((entry) => `${entry.title} (${entry.id}): ${entry.reason}`)
                .join('; '),
              messageKey: 'updates.error.installFailed'
            }
          )
        }
        return [
          ...snapshot.live.map((entry): UpdateLiveSession => ({
            id: entry.id,
            title: entry.title
          })),
          // A live orphan has no row to resume. Listing it here makes the
          // restart dialog's consent explicit before sleepAllLive kills it.
          ...snapshot.liveOrphans.map((orphan): UpdateLiveSession => ({
            id: orphan.sessionId,
            title: `Unregistered terminal: ${orphan.command ?? orphan.cwd} (${orphan.cwd})`
          }))
        ]
      },
      sleepAllLive: async () => {
        const result = await sessions.sleepLiveSessions()
        return {
          slept: result.slept,
          failed: result.failed,
          detail: result.detail
        }
      }
    },
    windows: {
      prepareForClose: async () => {
        const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed())
        if (windows.length === 0) return 'unavailable'
        for (const window of windows) {
          const result = await prepareWindowForClose(window)
          if (result !== 'ready' && result !== 'unavailable') return result
        }
        return 'ready'
      },
      beginInstall: () => {
        beginUpdateInstall()
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.destroy()
        }
      }
    },
    background: {
      quiesce: () => {
        taskDispatcher.stop()
        taskScheduler.stop()
        assistantNotifier?.stop()
      },
      resume: () => {
        taskDispatcher.start()
        taskScheduler.start()
        void assistantNotifier?.start()
      }
    },
    stopTerminalHosts: async () => {
      // The detached Host executes the app binary and must exit before the
      // installer replaces it. WSL holders are Windows iCode.exe wrappers too.
      await supervisor.shutdown()
      const guestHosts = await wslHosts.stopAll()
      if (guestHosts.failed > 0) {
        console.warn(`[updates] ${guestHosts.failed} WSL guest host(s) did not stop.`)
      }
      const holders = await wslHolder.releaseAll()
      if (holders.failed.length > 0) {
        throw makeAppError(
          'WSL_HOST_STOP_FAILED',
          'The Windows WSL lifetime holder could not be stopped.',
          { detail: holders.failed.map((record) => record.distro).join(', ') }
        )
      }
    },
    shutdownRuntime,
    preflightInstall: () => {
      // An AppImage in a root-owned or read-only location cannot be replaced by
      // the updater; fail before any session or host is touched. electron-updater
      // unlinks the old file and moves the new one into its directory, so both
      // the file and the directory must be writable.
      const appImage = process.env.APPIMAGE
      if (process.platform !== 'linux' || appImage === undefined) return null
      const directory = dirname(appImage)
      try {
        accessSync(appImage, fsConstants.W_OK)
        accessSync(directory, fsConstants.W_OK)
        return null
      } catch {
        return makeAppError(
          'UPDATE_INSTALL_FAILED',
          'The AppImage cannot be updated in place.',
          {
            detail:
              `${appImage} or its directory ${directory} is not writable. ` +
              'Download the new AppImage from the release page.',
            messageKey: 'updates.error.installFailed'
          }
        )
      }
    },
    relaunchAfterFailure: () => {
      app.relaunch()
      app.exit(1)
    }
  })

  /**
   * The single graceful teardown path.
   *
   * Normal quit deliberately leaves the detached Host and WSL holders running;
   * only the update installer calls `stopTerminalHosts` first. The update
   * service stops its timers here but keeps its downloaded installer usable for
   * the immediately following `quitAndInstall`.
   */
  async function shutdownRuntime(): Promise<void> {
    if (shutdownPromise) return shutdownPromise
    shutdownPromise = (async () => {
      updates.dispose()
      if (taskArchiveTimer !== null) clearInterval(taskArchiveTimer)
      taskArchiveTimer = null
      // Stop scheduling new cleanup stages; the persisted job resumes next boot.
      removals.stop()
      // Stop in-flight clones and remove their partial destinations.
      clone.cancelAll()
      assistantNotifier?.stop()
      peerMail.stop()
      botAutomations.stop()
      clearInterval(tidyTimer)
      botRuntimes.stopAll()
      taskScheduler.stop()
      taskDispatcher.stop()
      await supervisorService?.stop().catch(() => undefined)
      await gitStatusWatcher.stopAll().catch(() => undefined)
      await filesWatcher.stopAll().catch(() => undefined)
      await watcherSupervisor?.shutdown().catch(() => undefined)
      await activityServer.stop().catch(() => undefined)
      sessions.dispose()
      // Do not stop the detached host: live sessions must survive app exit.
      host.disconnect()
      closeAppPersistence()
    })()
    return shutdownPromise
  }

  const api: AppRuntime = {
    onTaskChange: (listener: () => void) => {
      taskListeners.add(listener)
      return () => taskListeners.delete(listener)
    },
    network,
    sessions,
    activity,
    activityServer,
    integrations: openCodeIntegrations,
    managedHooks,
    removals,
    sessionRemovals,
    files,
    gitWorkspace,
    branchRefs,
    remotes,
    clone,
    cloneSsh,
    merges: mergeService,
    commitMessages,
    gitStatusWatcher,
    filesWatcher,
    projectFolders,
    repositoryPreparations,
    onRepoChange: (listener) => {
      repoChangeListeners.add(listener)
      return () => repoChangeListeners.delete(listener)
    },
    onRemovalChange: (listener) => {
      removalListeners.add(listener)
      return () => removalListeners.delete(listener)
    },
    tasks: taskService,
    schedules: taskScheduler,
    taskDispatcher,
    supervisor: supervisorService!,
    bots: botService,
    botRuntimes,
    memoryFiles,
    botSkills,
    botAutomations,
    groupChat,
    items: itemService,
    permissions: permissionService!,
    onBotChange: (listener) => {
      botListeners.add(listener)
      return () => botListeners.delete(listener)
    },
    harness,
    listHarnesses,
    invalidateHarnessDetection,
    removeProviderFiles,
    listWslDistros: async () => toWslDistroListPayload(await discoverWslDistros({ runner: wslRunner })),
    readGuestHome: (distro) => guestHomeCache.read(distro),
    startupError,
    ready: Promise.resolve(),
    updates,
    shutdown: shutdownRuntime,
    hostLogPath: () => supervisor.logPath
  }

  /**
   * Boot order: learn the current session states, recover interrupted tasks,
   * then let the pump and the scheduler take over. Recovery must precede the
   * first pump or a task could be dispatched twice — once by recovery's
   * re-queue and once by a pump that still believed it was running.
   */
  void (async () => {
    await refreshSessionFacts().catch(() => undefined)
    // Facts first, dispatcher second: `subscribe` runs listeners in insertion
    // order, so the dispatcher never reads a state this handler has not applied.
    sessions.subscribe((payload) => {
      trackSessionFacts(payload as never)
      assistantNotifier?.onChange()
    })
    // Resume removal before merge reconciliation and the task pump: a
    // tombstoned repo's sessions must be stopped before either acts on them.
    removals.resume()
    await mergeService.reconcileInterrupted().catch(() => undefined)
    taskDispatcher.start()
    const recovered = await taskDispatcher.recover().catch(() => ({ requeued: 0, interrupted: 0 }))
    if (recovered.interrupted > 0 || recovered.requeued > 0) emitTaskChange()
    taskScheduler.start()
    // Reversible retention: reviewed completions and cancellations leave the
    // working list after a week; review-pending and failed work stay put.
    taskService.archiveStale(7)
    taskArchiveTimer = setInterval(() => {
      taskService.archiveStale(7)
    }, 6 * 60 * 60 * 1000)
    taskArchiveTimer.unref?.()
    // Managed status is advisory: probe and install in the background, never
    // delaying the window or a session. A later launch re-syncs with its own
    // detection, so an OpenCode upgrade is handled without an app restart.
    void detectHarnessForTarget('opencode', LOCAL_TARGET)
      .then((detection) =>
        openCodeIntegrations.refresh(
          detection.state === 'available' ? detection.version : null
        )
      )
      .catch(() => undefined)
    // Provider hooks are user-global files; reconcile them only after startup
    // so a slow disk or a config parse error cannot delay the window.
    setImmediate(() => {
      try {
        managedHooks.refresh()
      } catch {
        // Status in Settings reports failures; startup stays available.
      }
    })
    void assistantNotifier?.start()
    // A schedule may have come due while the app was closed; the first tick
    // applies the age rule, so a long outage cannot replay every missed run.
    void taskScheduler.tick()
    // The proxy runtime exists before this block runs, so the feed inherits it.
    updates.start()

    /**
     * Test-only packaged-update harness.
     *
     * Inert unless an E2E run arms it. The target version lets the relaunched
     * build report success (and quit) instead of starting another update cycle.
     */
    if (app.isPackaged && process.env.ICODE_UPDATE_E2E === '1') {
      const target = process.env.ICODE_UPDATE_E2E_TARGET
      const resultPath = process.env.ICODE_UPDATE_E2E_RESULT
      const writeResult = (value: string): void => {
        if (resultPath === undefined || resultPath.length === 0) return
        try {
          writeFileSync(resultPath, value, 'utf8')
        } catch {
          // The test's console/log fallback is enough.
        }
      }
      if (target !== undefined && target !== '' && app.getVersion() === target) {
        updateLogger.info(`E2E: reached ${target}`)
        writeResult(target)
        setTimeout(() => app.quit(), 1_000).unref?.()
      } else {
        const delay = Number(process.env.ICODE_UPDATE_E2E_DELAY_MS ?? 8_000)
        const timer = setTimeout(() => {
          void (async () => {
            updateLogger.info('E2E: checking for an update')
            await updates.check()
            if (updates.getState().phase !== 'available') {
              writeResult(`error:check:${updates.getState().phase}`)
              app.exit(2)
              return
            }
            await updates.download()
            if (updates.getState().phase !== 'ready') {
              writeResult(`error:download:${updates.getState().phase}`)
              app.exit(2)
              return
            }
            const outcome = await updates.install({ stopLiveSessions: true })
            updateLogger.info('E2E: install outcome', outcome)
            if (outcome.status === 'blocked') {
              writeResult(`error:install:${outcome.error.detail ?? outcome.error.message}`)
              app.exit(2)
            }
          })().catch((error: unknown) => {
            updateLogger.error('E2E: update failed', error)
            writeResult(`error:${error instanceof Error ? error.message : String(error)}`)
            app.exit(2)
          })
        }, Number.isFinite(delay) ? delay : 8_000)
        timer.unref?.()
      }
    }
  })()

  runtime = api
  // `will-quit` runs after every window has closed. A cancelled window-close
  // (the unsaved Files prompt) must not tear down persistence while the window
  // is still on screen, which `before-quit` would do on macOS Cmd+Q.
  app.on('will-quit', () => {
    void api.shutdown()
  })
  return api
}

/** Compatibility modes and tests must not touch the user's database. */
export function resetAppRuntimeForTests(): void {
  runtime = null
}
