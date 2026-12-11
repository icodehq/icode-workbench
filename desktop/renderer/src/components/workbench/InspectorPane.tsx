import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Provider } from '@shared/client/types/provider'
import { Badge } from '../ui'
import { CopyIcon, FilesIcon, PanelRightIcon, SessionIcon } from './icons'
import {
  repoPrimaryLabel,
  repoSecondaryLabel,
  sessionPrimaryLabel,
  sessionStateLabel,
  sessionStateTone,
  worktreeKindLabel,
  worktreePrimaryLabel,
  worktreeStateLabel,
  worktreeStateTone,
  type SessionSelection,
  type WorkbenchSelection,
} from './tree-model'
import type { WorktreeTabIdentity } from './workspace-tabs'
import type { OpenDiffInput } from './workspace-tabs'
import { SessionStatusView, type SessionStatusAction, type SessionStatusLabels } from '@shared/session/SessionStatusView'
import type { SessionActionKind } from '@shared/session/session-status'
import type { SessionTabIdentity } from './workspace-tabs'
import { attentionReason, relativeAge } from './attention'
import { FileTree } from './files/FileTree'
import { SearchPanel } from './files/SearchPanel'
import { HistoryPanel, type HistoryFocus } from './files/HistoryPanel'
import { ChangesPanel } from './scm/ChangesPanel'
import { useT } from '../../i18n'

export type InspectorMode = 'files' | 'search' | 'changes' | 'history' | 'context'

interface InspectorPaneProps {
  selection: WorkbenchSelection | null
  providers: Provider[]
  mode: InspectorMode
  onModeChange: (mode: InspectorMode) => void
  onOpenFile: (
    identity: WorktreeTabIdentity,
    path: string,
    options?: { preview?: boolean; line?: number | null },
  ) => void
  onOpenDiff?: (identity: WorktreeTabIdentity, input: OpenDiffInput) => void
  onShowHistory?: (path: string) => void
  historyFocus?: HistoryFocus | null
  scmRefreshKey?: number
  onPathRenamed?: (identity: WorktreeTabIdentity, from: string, to: string) => void
  onPathsRemoved?: (identity: WorktreeTabIdentity, paths: string[]) => void
  onRootsChange?: (roots: string[]) => void
  onSyncReady?: (sync: (() => void) | null) => void
  onFilesChanged?: () => void
  activeFilePath?: string | null
  activeFileIdentity?: WorktreeTabIdentity | null
  drawerState?: 'open' | 'closing'
  isAdmin?: boolean
  onSessionAction?: (
    action: SessionStatusAction,
    identity: SessionTabIdentity,
    title: string,
  ) => void
  pendingSessionId?: string | null
  pendingAction?: SessionActionKind | 'close' | null
  onClose: () => void
}

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  shell: 'Shell',
}

const INSPECTOR_MIN_WIDTH = 300
const INSPECTOR_MAX_WIDTH = 460
const INSPECTOR_WIDTH_KEY = 'icode.web.inspectorWidth'
const DRAWER_MEDIA = '(max-width: 1279.98px)'

type SwipePhase = 'dragging' | 'settling' | 'closing' | 'idle'

interface SwipeState {
  phase: SwipePhase
  offset: number
}

interface SwipeSession {
  startX: number
  startY: number
  lastX: number
  lastAt: number
  velocity: number
  offset: number
  pointerId: number
  dragging: boolean
}

function defaultInspectorWidth(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return INSPECTOR_MIN_WIDTH
  }
  return window.matchMedia('(min-width: 1920px)').matches ? 340 : INSPECTOR_MIN_WIDTH
}

function readInspectorWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(INSPECTOR_WIDTH_KEY))
    if (Number.isFinite(stored) && stored > 0) {
      return Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, stored))
    }
  } catch {
    // Per-browser layout preference only.
  }
  return defaultInspectorWidth()
}

function harnessLabel(id: string): string {
  return HARNESS_LABELS[id] ?? (id || 'Unknown')
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function shortOID(value: string): string {
  return value.length > 12 ? value.slice(0, 12) : value
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      aria-label={t('Copy {label}', { label })}
      title={copied ? t('Copied') : t('Copy {label}', { label })}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        }).catch(() => undefined)
      }}
      className="mt-[1px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
    >
      <CopyIcon />
    </button>
  )
}

function Detail({
  label,
  children,
  copyValue,
  mono = false,
}: {
  label: string
  children: ReactNode
  copyValue?: string
  mono?: boolean
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-0.5">
      <dt className="shrink-0 text-[10.5px] text-muted">{label}</dt>
      <dd className={`flex min-w-0 items-start gap-1.5 text-right text-[11.5px] leading-snug text-ink ${mono ? 'break-all font-mono text-[10.5px]' : ''}`}>
        <span className="min-w-0 break-words">{children}</span>
        {copyValue !== undefined ? <CopyButton value={copyValue} label={label} /> : null}
      </dd>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3.5 last:border-b-0">
      <h3 className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
        {title}
      </h3>
      <dl className="mt-1.5">{children}</dl>
    </section>
  )
}

function Header({
  kind,
  title,
  badge,
}: {
  kind: string
  title: string
  badge?: ReactNode
}) {
  return (
    <div className="border-b border-line px-4 py-3">
      <p className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">{kind}</p>
      <div className="mt-1 flex items-start justify-between gap-2">
        <h2 className="min-w-0 break-words text-[14px] font-medium leading-snug text-ink">{title}</h2>
        {badge}
      </div>
    </div>
  )
}

function SessionBody({
  selection,
  providers,
}: {
  selection: SessionSelection
  providers: Provider[]
}) {
  const t = useT()
  const { session, worktree } = selection
  const provider = providers.find((entry) => entry.id === session.providerId)
  const reason = attentionReason(session)
  const activity = session.activity
  const tool = activity?.toolName ?? null
  const activityLabel =
    activity === undefined
      ? t('No activity reported')
      : activity.state === 'working'
        ? tool !== null ? t('Running {tool}', { tool }) : t('Working')
        : activity.state === 'waiting'
          ? reason?.label ?? t('Waiting for you')
          : activity.state === 'idle'
            ? activity.outcome === 'failed'
              ? t('Finished with errors')
              : activity.outcome === 'completed' ? t('Finished') : t('Idle')
            : t('Unknown')
  const activityTone =
    activity?.state === 'working'
      ? 'bg-blue'
      : activity?.state === 'waiting'
        ? 'bg-warning'
        : activity?.outcome === 'failed'
          ? 'bg-danger'
          : activity?.outcome === 'completed'
            ? 'bg-success'
            : 'bg-muted'

  return (
    <>
      <Header
        kind={t('Session')}
        title={sessionPrimaryLabel(session)}
        badge={<Badge status={sessionStateTone(session.state)} text={sessionStateLabel(session.state)} />}
      />

      <section className="border-b border-line px-4 py-3.5">
        <h3 className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
          {t('Activity')}
        </h3>
        <div className="mt-2 flex items-center gap-2">
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${activityTone}`} />
          <span className="min-w-0 text-[11.5px] font-medium text-ink">{activityLabel}</span>
          {activity !== undefined ? (
            <span className="ml-auto shrink-0 text-[9.5px] tabular-nums text-muted">
              {relativeAge(activity.since)}
            </span>
          ) : null}
        </div>
        {reason !== null && activity?.state === 'waiting' && reason.label !== activityLabel ? (
          <p className="mt-1 text-[10.5px] leading-snug text-warning">{reason.label}</p>
        ) : null}
        {activity?.message !== null && activity?.message !== undefined ? (
          <p className="mt-1 line-clamp-3 text-[10.5px] leading-snug text-muted">
            {activity.message}
          </p>
        ) : null}
      </section>

      <Section title={t('Context')}>
        <Detail label={t('Agent')}>{harnessLabel(session.harness)}</Detail>
        <Detail label={t('Provider')} mono={provider === undefined}>
          {provider === undefined
            ? session.providerId === ''
              ? t('Machine configuration')
              : t('Unavailable provider')
            : `${provider.name} · ${provider.model}`}
        </Detail>
        <Detail label={t('Worktree')}>{worktreeKindLabel(worktree)}</Detail>
        <Detail label={t('Branch')} mono>{worktree.branch || t('Detached')}</Detail>
        <Detail label={t('Path')} mono copyValue={worktree.path}>{worktree.path}</Detail>
      </Section>

      <Section title={t('Timing')}>
        <Detail label={t('Created')}>{formatTime(session.createdAt)}</Detail>
        <Detail label={t('Updated')}>{formatTime(session.updatedAt)}</Detail>
        {session.exitCode !== null ? (
          <Detail label={t('Exit code')}>{String(session.exitCode)}</Detail>
        ) : null}
        <Detail label={t('Resumable')}>{session.resumeAvailable ? t('Yes') : t('No')}</Detail>
      </Section>

      {session.error !== null ? (
        <Section title={t('Error')}>
          <Detail label={t('Code')} mono>{session.error.code}</Detail>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-danger">
            {session.error.message}
          </p>
        </Section>
      ) : null}
    </>
  )
}

export function InspectorPane({
  selection,
  providers,
  mode,
  onModeChange,
  onOpenFile,
  onOpenDiff,
  onShowHistory,
  historyFocus = null,
  scmRefreshKey = 0,
  onPathRenamed,
  onPathsRemoved,
  onRootsChange,
  onSyncReady,
  onFilesChanged,
  activeFilePath = null,
  activeFileIdentity = null,
  drawerState = 'open',
  isAdmin = false,
  onSessionAction,
  pendingSessionId = null,
  pendingAction = null,
  onClose,
}: InspectorPaneProps) {
  const t = useT()
  const sessionLabels: SessionStatusLabels = {
    loading: t('Loading session…'),
    loadFailedTitle: t('Session details could not be loaded.'),
    restartFresh: t('Restart fresh'),
    closeTab: t('Close tab'),
    moreActions: t('More actions'),
    retry: t('Retry'),
    remove: t('Remove…'),
    stop: t('Stop'),
    resume: t('Resume'),
    hostOffline: t('The host is offline.'),
  }
  const identity: WorktreeTabIdentity | null =
    selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
      ? {
          hostId: selection.host.id,
          repoId: selection.repo.id,
          worktreeId: selection.worktree.id,
        }
      : null
  const rootLabel = selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
    ? worktreePrimaryLabel(selection.worktree)
    : undefined
  const filesIdentity = identity ?? activeFileIdentity
  const [width, setWidth] = useState(readInspectorWidth)
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)
  const asideRef = useRef<HTMLElement>(null)
  const swipeSession = useRef<SwipeSession | null>(null)
  const [swipe, setSwipe] = useState<SwipeState | null>(null)

  function drawerWidth(): number {
    return asideRef.current?.getBoundingClientRect().width ?? Math.min(320, window.innerWidth * 0.85)
  }

  function drawerSwipeEnabled(): boolean {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(DRAWER_MEDIA).matches
  }

  function startDrawerSwipe(event: React.PointerEvent<HTMLDivElement>): void {
    if (!drawerSwipeEnabled() || event.button !== 0) return
    if ((event.target as HTMLElement).closest('button')) return
    swipeSession.current = {
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastAt: typeof performance === 'undefined' ? 0 : performance.now(),
      velocity: 0,
      offset: 0,
      pointerId: event.pointerId,
      dragging: false,
    }
  }

  function moveDrawerSwipe(event: React.PointerEvent<HTMLDivElement>): void {
    const session = swipeSession.current
    if (!session || session.pointerId !== event.pointerId) return
    const dx = event.clientX - session.startX
    const dy = event.clientY - session.startY
    if (!session.dragging) {
      if (dx < 0 && Math.abs(dx) > 6) {
        swipeSession.current = null
        return
      }
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        swipeSession.current = null
        return
      }
      if (dx < 8) return
      session.dragging = true
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Pointer capture is best-effort.
      }
    }
    event.preventDefault()
    const now = typeof performance === 'undefined' ? session.lastAt + 1 : performance.now()
    const elapsed = Math.max(1, now - session.lastAt)
    session.velocity = (event.clientX - session.lastX) / elapsed
    session.lastX = event.clientX
    session.lastAt = now
    session.offset = Math.max(0, Math.min(dx, drawerWidth()))
    setSwipe({ phase: 'dragging', offset: session.offset })
  }

  function finishDrawerSwipe(event: React.PointerEvent<HTMLDivElement>): void {
    const session = swipeSession.current
    if (!session) return
    if (session.dragging) {
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        // The pointer may already be gone.
      }
      const idleFor = typeof performance === 'undefined'
        ? Infinity
        : performance.now() - session.lastAt
      const velocity = idleFor > 80 ? 0 : Math.max(0, session.velocity)
      const projected = session.offset + velocity * 220
      if (projected > drawerWidth() * 0.42) {
        const width = drawerWidth()
        setSwipe({ phase: 'closing', offset: width })
        onClose()
      } else {
        setSwipe({ phase: 'settling', offset: 0 })
      }
    }
    swipeSession.current = null
  }

  function cancelDrawerSwipe(): void {
    if (swipeSession.current?.dragging === true) {
      setSwipe({ phase: 'settling', offset: 0 })
    }
    swipeSession.current = null
  }

  useEffect(() => {
    if (drawerState !== 'closing') return
    setSwipe((current) => {
      if (current === null || current.phase === 'closing') return current
      return { phase: 'closing', offset: asideRef.current?.getBoundingClientRect().width ?? drawerWidth() }
    })
  }, [drawerState])

  function clampWidth(next: number): number {
    return Math.min(INSPECTOR_MAX_WIDTH, Math.max(INSPECTOR_MIN_WIDTH, Math.round(next)))
  }

  function commitWidth(next: number): void {
    const clamped = clampWidth(next)
    setWidth(clamped)
    try {
      window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(clamped))
    } catch {
      // Per-browser layout preference only.
    }
  }

  return (
    <aside
      ref={asideRef}
      aria-label={t('Review')}
      data-state={drawerState}
      data-swipe={swipe === null ? undefined : swipe.phase}
      style={{
        '--inspector-width': `${String(width)}px`,
        ...(swipe === null
          ? {}
          : {
              transform: `translateX(${String(swipe.offset)}px)`,
              willChange: swipe.phase === 'dragging' || swipe.phase === 'closing'
                ? 'transform'
                : undefined,
              transition: swipe.phase === 'dragging'
                ? 'none'
                : swipe.phase === 'settling'
                  ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)'
                  : swipe.phase === 'closing'
                    ? 'transform 180ms cubic-bezier(0.32, 0.72, 0, 1)'
                    : undefined,
            }),
      } as CSSProperties}
      onTransitionEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.propertyName === 'transform' &&
          swipe?.phase === 'settling'
        ) {
          setSwipe({ phase: 'idle', offset: 0 })
        }
      }}
      className="inspector-drawer fixed inset-y-0 right-0 z-40 flex h-full w-[320px] max-w-[85vw] flex-col border-l border-line bg-panel shadow-panel xl:relative xl:z-auto xl:w-[var(--inspector-width)] xl:max-w-none xl:shadow-none"
    >
      <div
        role="separator"
        aria-label={t('Resize inspector')}
        aria-orientation="vertical"
        aria-valuemin={INSPECTOR_MIN_WIDTH}
        aria-valuemax={INSPECTOR_MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        title={t('Drag to resize; double-click to reset')}
        className="group absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize items-center justify-center focus-visible:outline-none xl:flex"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { startX: event.clientX, startWidth: width }
        }}
        onPointerMove={(event) => {
          const current = drag.current
          if (current === null) return
          setWidth(clampWidth(current.startWidth + (current.startX - event.clientX)))
        }}
        onPointerUp={(event) => {
          const current = drag.current
          if (current === null) return
          drag.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          commitWidth(current.startWidth + (current.startX - event.clientX))
        }}
        onPointerCancel={() => {
          if (drag.current === null) return
          drag.current = null
          commitWidth(width)
        }}
        onDoubleClick={() => commitWidth(INSPECTOR_MIN_WIDTH)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          const delta = event.key === 'ArrowLeft' ? 16 : -16
          commitWidth(width + delta)
        }}
      >
        <span
          aria-hidden="true"
          className="h-8 w-0.5 rounded-full bg-line transition-colors group-hover:bg-accent/70 group-focus-visible:bg-accent"
        />
      </div>
      <div
        className="flex h-14 shrink-0 select-none items-center justify-between border-b border-line pl-4 pr-2"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={startDrawerSwipe}
        onPointerMove={moveDrawerSwipe}
        onPointerUp={finishDrawerSwipe}
        onPointerCancel={cancelDrawerSwipe}
      >
        <span className="text-[14px] font-medium tracking-[-0.01em] text-ink">
          {t('Review')}
        </span>
        <button
          type="button"
          aria-label={t('Collapse inspector')}
          title={t('Collapse inspector')}
          onClick={onClose}
          className="grid h-7 w-7 place-items-center rounded-[6px] border border-line/70 bg-panel-raised/50 text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 motion-reduce:active:scale-100 xl:hidden"
        >
          <PanelRightIcon className="h-4 w-4" />
        </button>
      </div>

      {selection !== null && selection.kind === 'session' ? (
        <SessionStatusView
          variant="compact"
          session={selection.session}
          fallbackState={selection.session.state}
          title={sessionPrimaryLabel(selection.session)}
          isAdmin={isAdmin}
          hostOffline={!selection.host.online}
          pendingAction={pendingSessionId === selection.session.id ? pendingAction : null}
          labels={sessionLabels}
          context={`${selection.repo.name} / ${selection.worktree.branch || worktreePrimaryLabel(selection.worktree)}`}
          translate={t}
          onAction={(action) => onSessionAction?.(
            action,
            {
              hostId: selection.host.id,
              repoId: selection.repo.id,
              worktreeId: selection.worktree.id,
              sessionId: selection.session.id,
            },
            sessionPrimaryLabel(selection.session),
          )}
        />
      ) : null}

      <div className="shrink-0 px-4 pt-2">
        <div
          role="group"
          aria-label={t('Review')}
          className="flex items-center gap-5"
        >
          {(['changes', 'files', 'history'] as const).map((entry) => {
            const active = entry === (mode === 'search' ? 'files' : mode)
            const label = entry === 'files'
              ? t('Files')
              : entry === 'changes'
                ? t('Changes')
                : t('History')
            return (
              <button
                key={entry}
                type="button"
                aria-pressed={active}
                onClick={() => onModeChange(entry)}
                className={`inspector-segment border-b-2 px-0 pb-2 text-[12.5px] font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  active
                    ? 'border-ink text-ink'
                    : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {mode === 'files' ? (
        filesIdentity === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <FilesIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Select a worktree')}</p>
            <p className="max-w-[26ch] text-[11px] leading-relaxed text-muted">
              {t('Choose a worktree or session to browse its files.')}
            </p>
          </div>
        ) : (
          <FileTree
            key={`${filesIdentity.hostId}:${filesIdentity.repoId}:${filesIdentity.worktreeId}`}
            hostId={filesIdentity.hostId}
            repoId={filesIdentity.repoId}
            worktreeId={filesIdentity.worktreeId}
            rootLabel={rootLabel}
            activePath={activeFilePath}
            onOpenFile={(path, options) => onOpenFile(filesIdentity, path, options)}
            onPathRenamed={onPathRenamed}
            onPathsRemoved={onPathsRemoved}
            onShowHistory={onShowHistory}
            onSearch={() => onModeChange('search')}
            onRootsChange={onRootsChange}
            onSyncReady={onSyncReady}
          />
        )
      ) : mode === 'search' ? (
        filesIdentity === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <FilesIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Select a worktree')}</p>
            <p className="max-w-[26ch] text-[11px] leading-relaxed text-muted">
              {t('Choose a worktree or session to search its files.')}
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-2 text-[10.5px]">
              <button
                type="button"
                onClick={() => onModeChange('files')}
                className="rounded px-1 py-0.5 text-muted transition-colors hover:bg-panel-raised hover:text-ink"
              >
                ← {t('Files')}
              </button>
            </div>
            <SearchPanel
              identity={filesIdentity}
              onOpenFile={(identity, path, line) =>
                onOpenFile(identity, path, { preview: false, line })}
              onFilesChanged={onFilesChanged}
            />
          </div>
        )
      ) : mode === 'changes' ? (
        filesIdentity === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <SessionIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Select a worktree')}</p>
            <p className="max-w-[26ch] text-[11px] leading-relaxed text-muted">
              {t('Choose a worktree or session to review its changes.')}
            </p>
          </div>
        ) : onOpenDiff !== undefined ? (
          <ChangesPanel
            key={`${filesIdentity.hostId}:${filesIdentity.repoId}:${filesIdentity.worktreeId}`}
            identity={filesIdentity}
            branch={
              selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
                ? selection.worktree.branch
                : ''
            }
            refreshKey={scmRefreshKey}
            onOpenDiff={onOpenDiff}
            onOpenFile={(identity, path) => onOpenFile(identity, path, { preview: false })}
            onOpenHistory={() => onModeChange('history')}
            onGitChanged={onFilesChanged}
          />
        ) : null
      ) : mode === 'history' ? (
        filesIdentity === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <SessionIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Select a worktree')}</p>
            <p className="max-w-[26ch] text-[11px] leading-relaxed text-muted">
              {t('Choose a worktree or session to read its commit history.')}
            </p>
          </div>
        ) : onOpenDiff !== undefined ? (
          <HistoryPanel
            key={`${filesIdentity.hostId}:${filesIdentity.repoId}:${filesIdentity.worktreeId}`}
            identity={filesIdentity}
            baseOid={
              selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
                ? selection.worktree.baseOid || null
                : null
            }
            baseRef={
              selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
                ? selection.worktree.baseRef || null
                : null
            }
            focus={historyFocus}
            onOpenDiff={onOpenDiff}
            onGitChanged={onFilesChanged}
          />
        ) : null
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {selection === null ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-panel-raised text-muted">
              <SessionIcon className="h-5 w-5" />
            </span>
            <p className="text-[12px] font-medium text-ink">{t('Nothing selected')}</p>
            <p className="max-w-[26ch] text-[11px] leading-relaxed text-muted">
              {t('Select a host, repository, worktree, or session to inspect it.')}
            </p>
          </div>
        ) : selection.kind === 'session' ? (
          <SessionBody selection={selection} providers={providers} />
        ) : selection.kind === 'worktree' ? (
          <>
            <Header
              kind="Worktree"
              title={worktreePrimaryLabel(selection.worktree)}
              badge={<Badge status={worktreeStateTone(selection.worktree.state)} text={worktreeStateLabel(selection.worktree.state)} />}
            />
            <Section title={t('Details')}>
              <Detail label={t('Branch')} mono>{selection.worktree.branch || t('Detached')}</Detail>
              <Detail label={t('Kind')}>{worktreeKindLabel(selection.worktree)}</Detail>
              <Detail label={t('Base ref')} mono>{selection.worktree.baseRef || '—'}</Detail>
              <Detail label={t('Base OID')} mono copyValue={selection.worktree.baseOid}>
                {selection.worktree.baseOid ? shortOID(selection.worktree.baseOid) : '—'}
              </Detail>
              <Detail label={t('Path')} mono copyValue={selection.worktree.path}>
                {selection.worktree.path}
              </Detail>
              {selection.worktree.locked ? <Detail label={t('Locked')}>{t('Yes')}</Detail> : null}
            </Section>
            <Section title={t('Timing')}>
              <Detail label={t('Created')}>{formatTime(selection.worktree.createdAt)}</Detail>
              <Detail label={t('Updated')}>{formatTime(selection.worktree.updatedAt)}</Detail>
            </Section>
          </>
        ) : selection.kind === 'repo' ? (
          <>
            <Header
              kind={t('Repository')}
              title={repoPrimaryLabel(selection.repo)}
              badge={<Badge status={selection.repo.available ? 'success' : 'warning'} text={selection.repo.available ? t('Available') : t('Unavailable')} />}
            />
            <Section title={t('Details')}>
              {repoSecondaryLabel(selection.repo) ? (
                <Detail label={t('Name')}>{repoSecondaryLabel(selection.repo)}</Detail>
              ) : null}
              <Detail label={t('Branch')} mono>{selection.repo.defaultBranch || '—'}</Detail>
              <Detail label={t('Path')} mono copyValue={selection.repo.path}>
                {selection.repo.path}
              </Detail>
              {selection.repo.preparation !== undefined ? (
                <Detail label={t('Preparation')}>{selection.repo.preparation.state}</Detail>
              ) : null}
              {selection.repo.problem !== undefined ? (
                <Detail label={t('Problem')}>{selection.repo.problem}</Detail>
              ) : null}
            </Section>
            <Section title={t('Timing')}>
              <Detail label={t('Created')}>{formatTime(selection.repo.createdAt)}</Detail>
              <Detail label={t('Updated')}>{formatTime(selection.repo.updatedAt)}</Detail>
            </Section>
          </>
        ) : (
          <>
            <Header
              kind={t('Host')}
              title={selection.host.name}
              badge={<Badge status={selection.host.online ? 'success' : 'default'} text={selection.host.online ? t('Online') : t('Offline')} />}
            />
            <Section title={t('Details')}>
              <Detail label={t('Platform')}>{selection.host.platform || '—'}</Detail>
              <Detail label={t('Arch')}>{selection.host.arch || '—'}</Detail>
              <Detail label={t('Version')} mono>{selection.host.version || '—'}</Detail>
              <Detail label={t('Last seen')}>
                {selection.host.lastSeenAt === null ? '—' : formatTime(selection.host.lastSeenAt)}
              </Detail>
              <Detail label={t('Host ID')} mono copyValue={selection.host.id}>
                {selection.host.id}
              </Detail>
            </Section>
          </>
          )}
        </div>
      )}
    </aside>
  )
}
