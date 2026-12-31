import { useCallback, useEffect, useRef, useState } from 'react'
import { HostEventsController } from '@shared/client/events/host-events-controller'
import { listHosts } from '@shared/client/api/hosts'
import { listRepos } from '@shared/client/api/repos'
import { listSessions } from '@shared/client/api/sessions'
import { listWorktrees } from '@shared/client/api/worktrees'
import { ApiError } from '@shared/client/api/client'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session, SessionState } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'

export interface DesktopData {
  loading: boolean
  error: string | null
  hosts: Host[]
  host: Host | null
  repos: Repo[]
  repo: Repo | null
  worktrees: Worktree[]
  worktree: Worktree | null
  sessions: Session[]
  activeSession: Session | null
  selectSession: (id: string) => void
  selectRepo: (id: string) => void
  selectWorktree: (id: string) => void
  addRepo: (repo: Repo) => void
  addWorktree: (worktree: Worktree) => void
  removeWorktreeLocal: (worktreeId: string) => void
  removeRepoLocal: (repoId: string) => void
  addSession: (session: Session) => void
  replaceSession: (session: Session) => void
  removeSessionLocal: (sessionId: string) => void
  updateSessionState: (sessionId: string, state: SessionState) => void
  refresh: () => void
}

function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'runtime_unavailable' || error.code === 'gateway_timeout') {
      return error.message
    }
    return `${error.status} ${error.code}: ${error.message}`
  }
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * First real-data pass: one online host → its first repo → the first ready
 * worktree → its sessions. Multi-host/repo selection comes after the shell can
 * manage the local host itself.
 *
 * Host events keep the session list and activity live. Structural changes
 * (repos, worktrees, dropped events) fall back to a background refresh.
 */
export function useDesktopData(socketOrigin?: string, eventsReady = true): DesktopData {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [host, setHost] = useState<Host | null>(null)
  const [repos, setRepos] = useState<Repo[]>([])
  const [repo, setRepo] = useState<Repo | null>(null)
  const [worktrees, setWorktrees] = useState<Worktree[]>([])
  const [worktree, setWorktree] = useState<Worktree | null>(null)
  const [sessions, setSessions] = useState<Session[]>([])
  const [sessionId, setSessionId] = useState('')
  const [reload, setReload] = useState(0)
  const worktreeIdRef = useRef('')
  const repoIdRef = useRef('')
  const refreshSilentRef = useRef(false)
  const preferredRepoIdRef = useRef('')
  const preferredWorktreeIdRef = useRef('')
  worktreeIdRef.current = worktree?.id ?? ''
  repoIdRef.current = repo?.id ?? ''

  useEffect(() => {
    let alive = true
    const silent = refreshSilentRef.current
    refreshSilentRef.current = false
    if (!silent) setLoading(true)
    setError(null)

    async function load() {
      try {
        const hostResult = await listHosts()
        if (!alive) return
        setHosts(hostResult.hosts)
        const nextHost = hostResult.hosts.find((entry) => entry.online) ?? hostResult.hosts[0] ?? null
        setHost(nextHost)

        if (!nextHost) {
          setRepos([])
          setRepo(null)
          setWorktrees([])
          setWorktree(null)
          setSessions([])
          setSessionId('')
          return
        }

        const repoResult = await listRepos(nextHost.id)
        if (!alive) return
        setRepos(repoResult.repositories)
        const nextRepo =
          repoResult.repositories.find((entry) => entry.id === preferredRepoIdRef.current)
          ?? repoResult.repositories.find((entry) => entry.available)
          ?? repoResult.repositories[0]
          ?? null
        preferredRepoIdRef.current = nextRepo?.id ?? ''
        setRepo(nextRepo)

        if (!nextRepo) {
          setWorktrees([])
          setWorktree(null)
          setSessions([])
          setSessionId('')
          return
        }

        const worktreeResult = await listWorktrees(nextHost.id, nextRepo.id)
        if (!alive) return
        setWorktrees(worktreeResult.worktrees)
        const nextWorktree =
          worktreeResult.worktrees.find(
            (entry) => entry.id === preferredWorktreeIdRef.current && entry.state === 'ready',
          )
          ?? worktreeResult.worktrees.find((entry) => entry.state === 'ready')
          ?? worktreeResult.worktrees[0]
          ?? null
        preferredWorktreeIdRef.current = nextWorktree?.id ?? ''
        setWorktree(nextWorktree)

        if (!nextWorktree) {
          setSessions([])
          setSessionId('')
          return
        }

        const sessionResult = await listSessions(nextHost.id, nextWorktree.id)
        if (!alive) return
        setSessions(sessionResult.sessions)
        setSessionId((current) => {
          if (current && sessionResult.sessions.some((entry) => entry.id === current)) return current
          return (
            sessionResult.sessions.find((entry) => entry.state === 'live')?.id ??
            sessionResult.sessions[0]?.id ??
            ''
          )
        })
      } catch (cause) {
        if (alive) setError(describeError(cause))
      } finally {
        if (alive) setLoading(false)
      }
    }

    void load()
    return () => {
      alive = false
    }
  }, [reload])

  const refresh = useCallback(() => setReload((value) => value + 1), [])
  const refreshSilent = useCallback(() => {
    refreshSilentRef.current = true
    setReload((value) => value + 1)
  }, [])
  const selectRepo = useCallback((id: string) => {
    preferredRepoIdRef.current = id
    setReload((value) => value + 1)
  }, [])
  const selectWorktree = useCallback((id: string) => {
    preferredWorktreeIdRef.current = id
    setReload((value) => value + 1)
  }, [])
  const addRepo = useCallback((next: Repo) => {
    preferredRepoIdRef.current = next.id
    preferredWorktreeIdRef.current = ''
    setReload((value) => value + 1)
  }, [])
  const removeWorktreeLocal = useCallback((id: string) => {
    setWorktrees((current) => current.filter((entry) => entry.id !== id))
    if (worktree?.id === id) {
      preferredWorktreeIdRef.current = ''
      setWorktree(null)
      setSessions([])
      setSessionId('')
    }
    setReload((value) => value + 1)
  }, [worktree?.id])
  const removeRepoLocal = useCallback((id: string) => {
    setRepos((current) => current.filter((entry) => entry.id !== id))
    if (repo?.id === id) {
      preferredRepoIdRef.current = ''
      preferredWorktreeIdRef.current = ''
      setRepo(null)
      setWorktrees([])
      setWorktree(null)
      setSessions([])
      setSessionId('')
    }
    setReload((value) => value + 1)
  }, [repo?.id])
  const addWorktree = useCallback((next: Worktree) => {
    preferredRepoIdRef.current = next.repoId
    preferredWorktreeIdRef.current = next.id
    if (next.repoId === repoIdRef.current) {
      setWorktrees((current) => {
        const index = current.findIndex((entry) => entry.id === next.id)
        if (index === -1) return [...current, next]
        const copy = current.slice()
        copy[index] = next
        return copy
      })
      setWorktree(next)
      setSessions([])
      setSessionId('')
    }
    setReload((value) => value + 1)
  }, [])
  const addSession = useCallback((session: Session) => {
    setSessions((current) => [session, ...current.filter((entry) => entry.id !== session.id)])
    setSessionId(session.id)
  }, [])
  const updateSessionState = useCallback((id: string, state: SessionState) => {
    setSessions((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, state } : entry)),
    )
  }, [])
  const replaceSession = useCallback((next: Session) => {
    setSessions((current) =>
      current.map((entry) => (entry.id === next.id ? next : entry)),
    )
  }, [])
  const removeSessionLocal = useCallback((id: string) => {
    setSessions((current) => current.filter((entry) => entry.id !== id))
    setSessionId((current) => (current === id ? '' : current))
  }, [])
  useEffect(() => {
    if (!eventsReady || !host) return
    const controller = new HostEventsController({
      hostId: host.id,
      socketOrigin,
      onSync: refreshSilent,
      onEvent: (event) => {
        if (event.kind === 'session.changed' || event.kind === 'session.activity') {
          const session = event.session
          if (session === null || session.worktreeId !== worktreeIdRef.current) return
          setSessions((current) => {
            const index = current.findIndex((entry) => entry.id === session.id)
            if (index === -1) return [session, ...current]
            const next = current.slice()
            next[index] = session
            return next
          })
          if (session.state === 'live') {
            setSessionId((current) => current || session.id)
          }
          return
        }
        if (event.kind === 'session.removed') {
          if (event.removedId === null) return
          const removed = event.removedId
          setSessions((current) => current.filter((entry) => entry.id !== removed))
          setSessionId((current) => (current === removed ? '' : current))
          return
        }
        if (event.kind === 'repo.changed') {
          const changed = event.repo
          if (changed === null) {
            refreshSilent()
            return
          }
          setRepos((current) => {
            const index = current.findIndex((entry) => entry.id === changed.id)
            if (index === -1) return [...current, changed]
            const next = current.slice()
            next[index] = changed
            return next
          })
          if (!repoIdRef.current) {
            preferredRepoIdRef.current = changed.id
            refreshSilent()
          } else if (repoIdRef.current === changed.id) {
            refreshSilent()
          }
          return
        }
        if (event.kind === 'repo.removed') {
          if (event.removedId === null) return
          const removed = event.removedId
          setRepos((current) => current.filter((entry) => entry.id !== removed))
          if (repoIdRef.current === removed) {
            preferredRepoIdRef.current = ''
            preferredWorktreeIdRef.current = ''
            refreshSilent()
          }
          return
        }
        if (event.kind === 'worktree.changed') {
          const changed = event.worktree
          if (changed === null || changed.repoId !== repoIdRef.current) return
          setWorktrees((current) => {
            const index = current.findIndex((entry) => entry.id === changed.id)
            if (index === -1) return [...current, changed]
            const next = current.slice()
            next[index] = changed
            return next
          })
          if (!worktreeIdRef.current && changed.state === 'ready') {
            preferredWorktreeIdRef.current = changed.id
            refreshSilent()
          } else if (changed.id === worktreeIdRef.current) {
            refreshSilent()
          }
          return
        }
        if (event.kind === 'worktree.removed') {
          if (event.removedId === null) return
          const removed = event.removedId
          setWorktrees((current) => current.filter((entry) => entry.id !== removed))
          if (worktreeIdRef.current === removed) {
            preferredWorktreeIdRef.current = ''
            refreshSilent()
          }
          return
        }
        if (event.kind === 'lagged') refreshSilent()
      },
    })
    controller.start()
    return () => controller.dispose()
  }, [eventsReady, host?.id, refreshSilent, socketOrigin])

  const activeSession = sessions.find((entry) => entry.id === sessionId) ?? sessions[0] ?? null

  return {
    loading,
    error,
    hosts,
    host,
    repos,
    repo,
    worktrees,
    worktree,
    sessions,
    activeSession,
    selectSession: setSessionId,
    selectRepo,
    selectWorktree,
    addRepo,
    addWorktree,
    removeWorktreeLocal,
    removeRepoLocal,
    addSession,
    replaceSession,
    removeSessionLocal,
    updateSessionState,
    refresh,
  }
}
