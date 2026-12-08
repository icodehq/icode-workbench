import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Host } from '@shared/client/types/host'
import type { Session, SessionState } from '@shared/client/types/session'
import { MobileDiffScreen } from './MobileDiffScreen'
import { MobileFileScreen } from './MobileFileScreen'
import { MobileHome } from './MobileHome'
import { MobileSession } from './MobileSession'
import {
  historyState,
  parseMobileHistoryState,
  type DiffTarget,
  type FileTarget,
  type MobileView,
  type SessionView,
} from './navigation'
import type { ReviewTab } from './review-model'
import { useMobileFleet } from './use-mobile-fleet'
import { useViewportMetrics } from './use-viewport-metrics'

interface ActiveSession {
  host: Host
  session: Session
}

export function MobileWorkbench() {
  const fleet = useMobileFleet()
  const metrics = useViewportMetrics()
  const [view, setView] = useState<MobileView>({ kind: 'home' })
  const [context, setContext] = useState<ActiveSession | null>(null)
  const fleetRef = useRef(fleet)
  fleetRef.current = fleet

  // Keep the open session in step with events, but never evict it just because
  // a refresh momentarily omitted it.
  useEffect(() => {
    if (context === null) return
    const fresh = fleet.sessionsByHost[context.host.id]
      ?.find((session) => session.id === context.session.id)
    if (fresh !== undefined && fresh !== context.session) {
      setContext({ host: context.host, session: fresh })
    }
  }, [context, fleet.sessionsByHost])

  useEffect(() => {
    try {
      window.history.replaceState(historyState({ kind: 'home' }), '')
    } catch {
      // History is best-effort; the in-app back stack still works.
    }
    const onPop = (event: PopStateEvent): void => {
      const next = parseMobileHistoryState(event.state)
      if (next === null || next.kind === 'home') {
        setView({ kind: 'home' })
        setContext(null)
        return
      }
      const current = fleetRef.current
      const host = current.hosts.find((entry) => entry.id === next.hostId)
      const session = current.sessionsByHost[next.hostId]
        ?.find((entry) => entry.id === next.sessionId)
      if (host === undefined || session === undefined) {
        setView({ kind: 'home' })
        setContext(null)
        return
      }
      setContext({ host, session })
      setView(next)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  function push(next: MobileView): void {
    try {
      window.history.pushState(historyState(next), '')
    } catch {
      // Fall through to local navigation.
    }
    setView(next)
  }

  function replace(next: MobileView): void {
    try {
      window.history.replaceState(historyState(next), '')
    } catch {
      // Local state is still updated below.
    }
    setView(next)
  }

  function openSession(host: Host, session: Session): void {
    fleet.markRead(host.id, session.id)
    setContext({ host, session })
    push({ kind: 'session', hostId: host.id, sessionId: session.id, sheet: null })
  }

  function openSheet(): void {
    if (view.kind !== 'session' || view.sheet !== null) return
    push({ ...view, sheet: 'files' })
  }

  function changeSheetTab(tab: ReviewTab): void {
    if (view.kind !== 'session' || view.sheet === null || view.sheet === tab) return
    replace({ ...view, sheet: tab })
  }

  function closeSheet(): void {
    if (view.kind !== 'session' || view.sheet === null) return
    const entry = parseMobileHistoryState(window.history.state)
    if (entry !== null && entry.kind === 'session' && entry.sheet !== null) {
      window.history.back()
      return
    }
    setView({ ...view, sheet: null })
  }

  function openFile(target: FileTarget): void {
    push({ kind: 'file', ...target })
  }

  function openDiff(target: DiffTarget): void {
    push({ kind: 'diff', ...target })
  }

  function openDiffFromFile(current: Extract<MobileView, { kind: 'file' }>): void {
    if (current.scope === undefined || current.status === undefined) return
    push({
      kind: 'diff',
      hostId: current.hostId,
      sessionId: current.sessionId,
      worktreeId: current.worktreeId,
      path: current.path,
      ...(current.oldPath !== undefined ? { oldPath: current.oldPath } : {}),
      scope: current.scope,
      status: current.status,
      ...(current.conflicted === true ? { conflicted: true } : {}),
      ...(current.revision !== undefined ? { revision: current.revision } : {}),
      returnTab: current.returnTab,
      fromFile: true,
    })
  }

  function back(): void {
    const entry = parseMobileHistoryState(window.history.state)
    if (entry !== null && entry.kind !== 'home') {
      window.history.back()
      return
    }
    if (view.kind === 'file' || view.kind === 'diff') {
      const sheetView: SessionView = {
        kind: 'session',
        hostId: view.hostId,
        sessionId: view.sessionId,
        sheet: view.returnTab,
      }
      setView(sheetView)
      return
    }
    if (view.kind === 'session' && view.sheet !== null) {
      setView({ ...view, sheet: null })
      return
    }
    setView({ kind: 'home' })
    setContext(null)
  }

  function onSessionState(state: SessionState): void {
    if (context === null) return
    fleet.setSessionState(context.host.id, context.session.id, state)
    setContext((current) => current === null
      ? current
      : { ...current, session: { ...current.session, state } })
  }

  function onSessionChange(session: Session): void {
    if (context === null) return
    fleet.patchSession(context.host.id, session)
    setContext((current) => current === null
      ? current
      : { host: current.host, session })
  }

  function onSessionRemoved(): void {
    if (context === null) return
    fleet.removeSession(context.host.id, context.session.id)
    setContext(null)
    setView({ kind: 'home' })
    try {
      window.history.replaceState(historyState({ kind: 'home' }), '')
    } catch {
      // The local view is already home.
    }
  }

  const rootStyle: CSSProperties = {
    paddingTop: 'env(safe-area-inset-top, 0px)',
  }
  if (metrics !== null) {
    rootStyle.height = metrics.height
    rootStyle.top = metrics.top
  }

  const sessionVisible = view.kind !== 'home' && context !== null

  return (
    <div
      className="fixed inset-x-0 top-0 flex h-dvh min-h-0 flex-col overflow-hidden bg-canvas text-ink"
      style={rootStyle}
    >
      {!sessionVisible || context === null ? (
        <MobileHome fleet={fleet} onOpen={openSession} />
      ) : (
        <>
          <div
            className="flex min-h-0 flex-1 flex-col"
            inert={view.kind === 'file' || view.kind === 'diff' ? true : undefined}
          >
            <MobileSession
              host={context.host}
              session={context.session}
              sheetTab={view.kind === 'session' ? view.sheet : null}
              onBack={back}
              onSessionState={onSessionState}
              onSessionChange={onSessionChange}
              onSessionRemoved={onSessionRemoved}
              onOpenSheet={openSheet}
              onSheetTabChange={changeSheetTab}
              onCloseSheet={closeSheet}
              onOpenFile={openFile}
              onOpenDiff={openDiff}
            />
          </div>
          {view.kind === 'file' ? (
            <MobileFileScreen
              hostId={view.hostId}
              worktreeId={view.worktreeId}
              path={view.path}
              {...(view.oldPath !== undefined ? { oldPath: view.oldPath } : {})}
              {...(view.scope !== undefined ? { scope: view.scope } : {})}
              onBack={back}
              onOpenDiff={view.scope !== undefined && view.status !== undefined
                ? () => openDiffFromFile(view)
                : undefined}
            />
          ) : null}
          {view.kind === 'diff' ? (
            <MobileDiffScreen
              hostId={view.hostId}
              worktreeId={view.worktreeId}
              path={view.path}
              {...(view.oldPath !== undefined ? { oldPath: view.oldPath } : {})}
              scope={view.scope}
              status={view.status}
              conflicted={view.conflicted === true}
              {...(view.revision !== undefined ? { revision: view.revision } : {})}
              actionable={view.fromFile !== true}
              onBack={back}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
