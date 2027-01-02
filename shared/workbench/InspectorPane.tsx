import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Provider } from '@shared/client/types/provider'
import { Badge } from '@shared/ui'
import { CopyIcon, FilesIcon, SessionIcon } from '@shared/workbench/icons'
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
import { attentionReason, relativeAge } from './attention'
import type { FileTreeSync } from './files/file-tree-sync'
import type { FileImportController } from './files/file-import-controller'
import type { HistoryFocus } from './files/HistoryPanel'
import { useT } from '@shared/i18n'

// Inspector panels are code-split and only fetched when their tab is first
// visited. The shell and context panes stay in the initial bundle.
const FileTree = lazy(() => import('./files/FileTree').then((module) => ({ default: module.FileTree })))
const SearchPanel = lazy(() => import('./files/SearchPanel').then((module) => ({ default: module.SearchPanel })))
const HistoryPanel = lazy(() => import('./files/HistoryPanel').then((module) => ({ default: module.HistoryPanel })))
const ChangesPanel = lazy(() => import('./scm/ChangesPanel').then((module) => ({ default: module.ChangesPanel })))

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
  onReviewAll?: (identity: WorktreeTabIdentity) => void
  onShowHistory?: (path: string) => void
  historyFocus?: HistoryFocus | null
  onPathRenamed?: (identity: WorktreeTabIdentity, from: string, to: string) => void
  onPathsRemoved?: (identity: WorktreeTabIdentity, paths: string[]) => void
  onRootsChange?: (roots: string[]) => void
  onSyncReady?: (sync: FileTreeSync | null) => void
  onFilesChanged?: () => void
  localHostId?: string | null
  onRevealInOs?: (absolutePath: string) => void
  importController?: FileImportController
  onOpenTerminal?: (identity: WorktreeTabIdentity, cwd: string) => void
  activeFilePath?: string | null
  activeFileIdentity?: WorktreeTabIdentity | null
  drawerState?: 'open' | 'closing'
  onClose: () => void
}

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  antigravity: 'Antigravity',
  shell: 'Shell',
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const INSPECTOR_TABS = ['changes', 'files', 'history'] as const
type InspectorTab = (typeof INSPECTOR_TABS)[number]

const INSPECTOR_MIN_WIDTH = 300
const INSPECTOR_MAX_WIDTH = 512
const INSPECTOR_WIDTH_KEY = 'icode.web.inspectorWidth'
const DRAWER_MEDIA = '(max-width: 1279.98px)'

type InspectorPanel = 'files' | 'search' | 'changes' | 'history'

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
  // 2K displays get a wider default column; stored widths still win.
  return window.matchMedia('(min-width: 1920px)').matches ? 384 : 320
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
      className="ic-inspector-copy-button mt-[1px] inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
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
    <div className="ic-inspector-detail flex items-start justify-between gap-3 py-0.5">
      <dt className="ic-inspector-detail-label shrink-0 text-[10.5px] text-muted">{label}</dt>
      <dd className={`ic-inspector-detail-value flex min-w-0 items-start gap-1.5 text-right text-[11.5px] leading-snug text-ink ${mono ? 'break-all font-mono text-[10.5px]' : ''}`}>
        <span className="min-w-0 break-words">{children}</span>
        {copyValue !== undefined ? <CopyButton value={copyValue} label={label} /> : null}
      </dd>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ic-inspector-section border-b border-line px-4 py-3.5 last:border-b-0">
      <h3 className="ic-inspector-section-title text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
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
    <div className="ic-inspector-header border-b border-line px-4 py-3">
      <p className="ic-inspector-kicker text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">{kind}</p>
      <div className="mt-1 flex items-start justify-between gap-2">
        <h2 className="ic-inspector-title min-w-0 break-words text-[14px] font-medium leading-snug text-ink">{title}</h2>
        {badge}
      </div>
    </div>
  )
}

function InspectorPanelLoading() {
  return (
    <div
      className="ic-inspector-loading flex flex-1 flex-col gap-2 p-3"
      aria-busy="true"
      aria-label="Loading…"
    >
      {[0, 1, 2, 3, 4].map((row) => (
        <div
          key={row}
          className="ic-inspector-skeleton-row h-7 animate-pulse rounded bg-panel-raised/60 motion-reduce:animate-none"
        />
      ))}
    </div>
  )
}

function InspectorEmptyState({
  icon,
  title,
  body,
}: {
  icon: ReactNode
  title: string
  body: string
}) {
  return (
    <div
      className="inspector-pane ic-inspector-empty flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-14 text-center"
      data-active="true"
    >
      <span
        aria-hidden="true"
        className="ic-inspector-empty-icon flex h-10 w-10 items-center justify-center rounded-xl border border-line/60 bg-panel-raised/60 text-muted"
      >
        {icon}
      </span>
      <div>
        <p className="ic-inspector-empty-title text-[12px] font-medium text-ink">{title}</p>
        <p className="ic-inspector-empty-body mt-1 max-w-[26ch] text-[11px] leading-relaxed text-muted">{body}</p>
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
        ? activity.workingMode === 'monitoring'
          ? t('Monitoring background tasks')
          : tool !== null ? t('Running {tool}', { tool }) : t('Working')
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

      <section className="ic-inspector-section border-b border-line px-4 py-3.5">
        <h3 className="ic-inspector-section-title text-[9.5px] font-semibold uppercase tracking-[0.12em] text-muted">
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
        {session.harness === 'shell' ? null : (
          <Detail label={t('Provider')} mono={provider === undefined}>
            {provider === undefined
              ? session.providerId === ''
                ? t('Machine configuration')
                : t('Unavailable provider')
              : `${provider.name} · ${provider.model}`}
          </Detail>
        )}
        {session.cwd !== undefined && session.cwd !== '' ? (
          <Detail label={t('Folder')} mono>{session.cwd}</Detail>
        ) : null}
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
  onReviewAll,
  onShowHistory,
  historyFocus = null,
  onPathRenamed,
  onPathsRemoved,
  onRootsChange,
  onSyncReady,
  onFilesChanged,
  localHostId = null,
  onRevealInOs,
  importController,
  onOpenTerminal,
  activeFilePath = null,
  activeFileIdentity = null,
  drawerState = 'open',
  onClose,
}: InspectorPaneProps) {
  const t = useT()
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
  const rootPath = selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
    ? selection.worktree.path
    : undefined
  const filesIdentity = identity ?? activeFileIdentity
  const [width, setWidth] = useState(readInspectorWidth)
  const [resizing, setResizing] = useState(false)
  const [searchScope, setSearchScope] = useState<string | null>(null)
  const [tabIndicator, setTabIndicator] = useState<{ left: number; width: number } | null>(null)
  const drag = useRef<{ startX: number; startWidth: number } | null>(null)
  const asideRef = useRef<HTMLElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const swipeSession = useRef<SwipeSession | null>(null)
  const [swipe, setSwipe] = useState<SwipeState | null>(null)

  useEffect(() => {
    setSearchScope(null)
  }, [filesIdentity?.hostId, filesIdentity?.repoId, filesIdentity?.worktreeId])

  const activeTab: InspectorTab | null =
    mode === 'search' ? 'files' : mode === 'changes' || mode === 'files' || mode === 'history' ? mode : null
  const activePanel: InspectorPanel | null =
    mode === 'files'
      ? 'files'
      : mode === 'search'
        ? 'search'
        : mode === 'changes'
          ? 'changes'
          : mode === 'history'
            ? 'history'
            : null
  const identityKey = filesIdentity === null
    ? ''
    : `${filesIdentity.hostId}:${filesIdentity.repoId}:${filesIdentity.worktreeId}`
  const [visitedPanels, setVisitedPanels] = useState<ReadonlySet<InspectorPanel>>(
    () => new Set(activePanel === null ? [] : [activePanel]),
  )
  const visitedIdentityRef = useRef(identityKey)
  useEffect(() => {
    if (visitedIdentityRef.current !== identityKey) {
      visitedIdentityRef.current = identityKey
      setVisitedPanels(new Set(activePanel === null ? [] : [activePanel]))
      return
    }
    if (activePanel !== null) {
      setVisitedPanels((current) =>
        current.has(activePanel) ? current : new Set(current).add(activePanel))
    }
  }, [activePanel, identityKey])
  const panelMounted = (panel: InspectorPanel): boolean =>
    (visitedIdentityRef.current === identityKey && visitedPanels.has(panel)) ||
    activePanel === panel

  useIsomorphicLayoutEffect(() => {
    const container = tabsRef.current
    if (container === null || activeTab === null) {
      setTabIndicator(null)
      return
    }
    const measure = (): void => {
      const target = container.querySelector<HTMLElement>('[data-inspector-tab][aria-pressed="true"]')
      if (target === null) {
        setTabIndicator(null)
        return
      }
      const left = target.offsetLeft
      const nextWidth = target.offsetWidth
      setTabIndicator((current) =>
        current !== null && current.left === left && current.width === nextWidth
          ? current
          : { left, width: nextWidth })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(container)
    window.addEventListener('resize', measure)
    if (typeof document !== 'undefined' && document.fonts?.ready !== undefined) {
      void document.fonts.ready.then(measure).catch(() => undefined)
    }
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeTab, t])

  function selectInspectorTab(tab: InspectorTab): void {
    setSearchScope(null)
    onModeChange(tab)
  }

  function moveTabFocus(event: ReactKeyboardEvent<HTMLButtonElement>, tab: InspectorTab): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = INSPECTOR_TABS.indexOf(tab)
    const next = event.key === 'Home'
      ? INSPECTOR_TABS[0]
      : event.key === 'End'
        ? INSPECTOR_TABS[INSPECTOR_TABS.length - 1]
        : INSPECTOR_TABS[(index + (event.key === 'ArrowRight' ? 1 : -1) + INSPECTOR_TABS.length) % INSPECTOR_TABS.length]
    if (next === undefined) return
    selectInspectorTab(next)
    const target = tabsRef.current?.querySelector<HTMLElement>(`[data-inspector-tab="${next}"]`)
    target?.focus()
  }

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
      aria-label={t('Inspector')}
      data-state={drawerState}
      data-swipe={swipe === null ? undefined : swipe.phase}
      data-resizing={resizing ? 'true' : undefined}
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
      className="ic-inspector inspector-drawer fixed inset-y-0 right-0 z-40 flex h-full w-[340px] max-w-[88vw] flex-col border-l border-line bg-panel shadow-panel xl:relative xl:z-auto xl:w-[var(--inspector-width)] xl:max-w-none xl:shadow-none"
    >
      <div
        role="separator"
        aria-label={t('Resize inspector')}
        aria-orientation="vertical"
        aria-valuemin={INSPECTOR_MIN_WIDTH}
        aria-valuemax={INSPECTOR_MAX_WIDTH}
        aria-valuenow={width}
        aria-valuetext={`${String(width)}px`}
        tabIndex={0}
        title={t('Drag to resize; double-click to reset')}
        className="group absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize items-center justify-center focus-visible:outline-none xl:flex"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { startX: event.clientX, startWidth: width }
          setResizing(true)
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
          setResizing(false)
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          commitWidth(current.startWidth + (current.startX - event.clientX))
        }}
        onPointerCancel={() => {
          if (drag.current === null) return
          drag.current = null
          setResizing(false)
          commitWidth(width)
        }}
        onLostPointerCapture={() => {
          if (drag.current === null) return
          drag.current = null
          setResizing(false)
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
          className={`rounded-full transition-[height,width,background-color] duration-200 ease-out ${
            resizing
              ? 'h-12 w-1 bg-accent'
              : 'h-8 w-0.5 bg-line group-hover:bg-accent/70 group-focus-visible:bg-accent'
          }`}
        />
      </div>
      <div
        className="ic-inspector-top shrink-0 px-3 pt-1.5"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={startDrawerSwipe}
        onPointerMove={moveDrawerSwipe}
        onPointerUp={finishDrawerSwipe}
        onPointerCancel={cancelDrawerSwipe}
      >
        <div
          ref={tabsRef}
          role="group"
          aria-label={t('Inspector')}
          className="ic-inspector-tabs relative flex items-center gap-5"
        >
          {INSPECTOR_TABS.map((entry) => {
            const active = entry === activeTab
            const label = entry === 'files'
              ? t('Files')
              : entry === 'changes'
                ? t('Changes')
                : t('History')
            return (
              <button
                key={entry}
                type="button"
                data-inspector-tab={entry}
                aria-pressed={active}
                onClick={() => selectInspectorTab(entry)}
                onKeyDown={(event) => moveTabFocus(event, entry)}
                className={`inspector-segment ic-inspector-tab inline-flex items-center rounded-sm px-0.5 font-medium transition-[color,opacity] duration-150 ease-out active:opacity-60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  active ? 'text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            )
          })}
          {tabIndicator !== null && activeTab !== null ? (
            <span
              aria-hidden="true"
              className="inspector-tab-indicator pointer-events-none absolute bottom-0 left-0 h-[2px] rounded-full bg-ink"
              style={{
                width: `${String(tabIndicator.width)}px`,
                transform: `translateX(${String(tabIndicator.left)}px)`,
              }}
            />
          ) : null}
        </div>
      </div>

      {filesIdentity !== null ? (
        <>
          {panelMounted('files') ? (
            <div
              key="files"
              className={mode === 'files' ? 'inspector-pane ic-inspector-pane flex min-h-0 flex-1 flex-col' : 'hidden'}
              data-active={mode === 'files' ? 'true' : undefined}
            >
              <Suspense fallback={<InspectorPanelLoading />}>
                <FileTree
                  key={`${identityKey}:files`}
                  hostId={filesIdentity.hostId}
                  repoId={filesIdentity.repoId}
                  worktreeId={filesIdentity.worktreeId}
                  rootLabel={rootLabel}
                  rootPath={rootPath}
                  localHostId={localHostId}
                  activePath={activeFilePath}
                  visible={mode === 'files'}
                  onOpenFile={(path, options) => onOpenFile(filesIdentity, path, options)}
                  onPathRenamed={onPathRenamed}
                  onPathsRemoved={onPathsRemoved}
                  onShowHistory={onShowHistory}
                  onSearch={(scopePath) => {
                    setSearchScope(scopePath ?? null)
                    onModeChange('search')
                  }}
                  onRootsChange={onRootsChange}
                  onSyncReady={onSyncReady}
                  onRevealInOs={
                    onRevealInOs !== undefined &&
                    localHostId !== null &&
                    filesIdentity.hostId === localHostId
                      ? onRevealInOs
                      : undefined
                  }
                  importController={importController}
                  onOpenTerminal={onOpenTerminal === undefined
                    ? undefined
                    : (cwd) => onOpenTerminal(filesIdentity, cwd)}
                />
              </Suspense>
            </div>
          ) : null}

          {panelMounted('search') ? (
            <div
              key="search"
              className={mode === 'search' ? 'inspector-pane ic-inspector-pane flex min-h-0 flex-1 flex-col' : 'hidden'}
              data-active={mode === 'search' ? 'true' : undefined}
            >
              <div className="ic-inspector-context-bar flex shrink-0 items-center gap-2 border-b border-line px-2 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => onModeChange('files')}
                  className="rounded px-1 py-0.5 text-muted transition-colors hover:bg-panel-raised hover:text-ink"
                >
                  ← {t('Files')}
                </button>
              </div>
              <Suspense fallback={<InspectorPanelLoading />}>
                <SearchPanel
                  key={`${identityKey}:search`}
                  identity={filesIdentity}
                  scopePath={searchScope}
                  onClearScope={() => setSearchScope(null)}
                  onOpenFile={(identity, path, line) =>
                    onOpenFile(identity, path, { preview: false, line })}
                  onFilesChanged={onFilesChanged}
                />
              </Suspense>
            </div>
          ) : null}

          {onOpenDiff !== undefined && panelMounted('changes') ? (
            <div
              key="changes"
              className={mode === 'changes' ? 'inspector-pane ic-inspector-pane flex min-h-0 flex-1 flex-col' : 'hidden'}
              data-active={mode === 'changes' ? 'true' : undefined}
            >
              <Suspense fallback={<InspectorPanelLoading />}>
                <ChangesPanel
                  key={`${identityKey}:changes`}
                  identity={filesIdentity}
                  branch={
                    selection !== null && (selection.kind === 'session' || selection.kind === 'worktree')
                      ? selection.worktree.branch
                      : ''
                  }
                  onOpenDiff={onOpenDiff}
                  onOpenFile={(identity, path) => onOpenFile(identity, path, { preview: false })}
                  onOpenHistory={() => onModeChange('history')}
                  onReviewAll={onReviewAll}
                  onGitChanged={onFilesChanged}
                  activeSessionId={selection !== null && selection.kind === 'session' ? selection.session.id : null}
                />
              </Suspense>
            </div>
          ) : null}

          {onOpenDiff !== undefined && panelMounted('history') ? (
            <div
              key="history"
              className={mode === 'history' ? 'inspector-pane ic-inspector-pane flex min-h-0 flex-1 flex-col' : 'hidden'}
              data-active={mode === 'history' ? 'true' : undefined}
            >
              <Suspense fallback={<InspectorPanelLoading />}>
                <HistoryPanel
                  key={`${identityKey}:history`}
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
              </Suspense>
            </div>
          ) : null}
        </>
      ) : null}

      {filesIdentity === null && mode === 'files' ? (
        <InspectorEmptyState
          icon={<FilesIcon className="h-4 w-4" />}
          title={t('Select a worktree')}
          body={t('Choose a worktree or session to browse its files.')}
        />
      ) : null}
      {filesIdentity === null && mode === 'search' ? (
        <InspectorEmptyState
          icon={<FilesIcon className="h-4 w-4" />}
          title={t('Select a worktree')}
          body={t('Choose a worktree or session to search its files.')}
        />
      ) : null}
      {filesIdentity === null && mode === 'changes' ? (
        <InspectorEmptyState
          icon={<SessionIcon className="h-4 w-4" />}
          title={t('Select a worktree')}
          body={t('Choose a worktree or session to review its changes.')}
        />
      ) : null}
      {filesIdentity === null && mode === 'history' ? (
        <InspectorEmptyState
          icon={<SessionIcon className="h-4 w-4" />}
          title={t('Select a worktree')}
          body={t('Choose a worktree or session to read its commit history.')}
        />
      ) : null}

      {mode === 'context' ? (
        <div
          className={`ic-inspector-context ${selection === null ? '' : 'inspector-pane '}min-h-0 flex-1 overflow-y-auto`}
          data-active={selection === null ? undefined : 'true'}
        >
          {selection === null ? (
          <InspectorEmptyState
            icon={<SessionIcon className="h-4 w-4" />}
            title={t('Nothing selected')}
            body={t('Select a host, repository, worktree, or session to inspect it.')}
          />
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
      ) : null}
    </aside>
  )
}
