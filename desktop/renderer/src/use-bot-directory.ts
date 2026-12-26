import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listHosts } from '@shared/client/api/hosts'
import { listBotChats, listBots } from '@shared/client/api/bots'
import { listBotGroups } from '@shared/client/api/groups'
import { listBotWorkers } from '@shared/client/api/workers'
import type { Bot } from '@shared/client/types/bot'
import type { BotGroupSummary } from '@shared/client/types/group'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { BotWorker } from '@shared/client/types/worker'

export interface BotEntry {
  key: string
  host: Host
  bot: Bot
  chats: Session[]
  workers: BotWorker[]
}

interface BotDirectoryState {
  hosts: Host[]
  botsByHost: Record<string, Bot[]>
  groupsByHost: Record<string, BotGroupSummary[]>
  workspaceRootByHost: Record<string, string>
  chatsByBot: Record<string, Session[]>
  workersByBot: Record<string, BotWorker[]>
  loading: boolean
  error: string | null
}

const POLL_MS = 6_000

function keyFor(hostId: string, botId: string): string {
  return `${hostId}:${botId}`
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message !== '') return cause.message
  return 'Bots could not be loaded.'
}

export interface BotDirectory extends BotDirectoryState {
  entries: BotEntry[]
  /** Room summaries across all hosts, after the Bot rows in the sidebar. */
  groups: BotGroupSummary[]
  refresh: () => Promise<void>
  refreshSilent: () => Promise<void>
  addBot: (hostId: string, bot: Bot) => void
  updateBot: (hostId: string, bot: Bot) => void
  removeBot: (hostId: string, botId: string) => void
  replaceGroup: (summary: BotGroupSummary) => void
  removeGroup: (groupId: string) => void
  setBotChats: (hostId: string, botId: string, chats: Session[]) => void
  setBotWorkers: (hostId: string, botId: string, workers: BotWorker[]) => void
  addSession: (hostId: string, botId: string, session: Session) => void
  updateSession: (hostId: string, botId: string, session: Session) => void
}

/**
 * Host-wide Bot directory for the sidebar. Hosts and bots refresh on a light
 * poll, while Bot chat state refreshes with the same cadence so row statuses
 * track running, waiting, and stopped chats without a second event channel.
 */
export function useBotDirectory(): BotDirectory {
  const [state, setState] = useState<BotDirectoryState>({
    hosts: [],
    botsByHost: {},
    groupsByHost: {},
    workspaceRootByHost: {},
    chatsByBot: {},
    workersByBot: {},
    loading: true,
    error: null,
  })
  const requestRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const load = useCallback(async (silent: boolean): Promise<void> => {
    const request = ++requestRef.current
    if (!silent) setState((current) => ({ ...current, loading: true }))
    try {
      const hostResult = await listHosts()
      if (!mountedRef.current || request !== requestRef.current) return
      const hosts = hostResult.hosts
      setState((current) => ({ ...current, hosts, error: null }))
      const groupHosts = hosts.filter((host) => !host.revoked)
      const groupResults = await Promise.all(groupHosts.map(async (host) => {
        try {
          const result = await listBotGroups(host.id)
          return { hostId: host.id, groups: result.groups }
        } catch {
          return null
        }
      }))
      if (!mountedRef.current || request !== requestRef.current) return
      const loadedGroups = groupResults.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      if (loadedGroups.length > 0) {
        setState((current) => {
          const groupsByHost = { ...current.groupsByHost }
          for (const entry of loadedGroups) groupsByHost[entry.hostId] = entry.groups
          return { ...current, groupsByHost }
        })
      }
      const online = hosts.filter((host) => host.online)
      const botResults = await Promise.all(online.map(async (host) => {
        try {
          const list = await listBots(host.id)
          return { hostId: host.id, bots: list.bots, workspaceRoot: list.workspaceRoot }
        } catch {
          return null
        }
      }))
      if (!mountedRef.current || request !== requestRef.current) return
      const loaded = botResults.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      if (loaded.length > 0) {
        setState((current) => {
          const botsByHost = { ...current.botsByHost }
          const workspaceRootByHost = { ...current.workspaceRootByHost }
          for (const entry of loaded) {
            botsByHost[entry.hostId] = entry.bots
            workspaceRootByHost[entry.hostId] = entry.workspaceRoot
          }
          return { ...current, botsByHost, workspaceRootByHost }
        })
      }
      const chatTargets = loaded.flatMap((entry) => entry.bots.map((bot) => ({
        hostId: entry.hostId,
        botId: bot.id,
      })))
      const chatResults = await Promise.all(chatTargets.map(async (target) => {
        try {
          const result = await listBotChats(target.hostId, target.botId)
          return { key: keyFor(target.hostId, target.botId), sessions: result.sessions }
        } catch {
          return null
        }
      }))
      if (!mountedRef.current || request !== requestRef.current) return
      const workerResults = await Promise.all(chatTargets.map(async (target) => {
        try {
          const result = await listBotWorkers(target.hostId, target.botId)
          return { key: keyFor(target.hostId, target.botId), workers: result.workers }
        } catch {
          return null
        }
      }))
      if (!mountedRef.current || request !== requestRef.current) return
      const loadedChats = chatResults.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      const loadedWorkers = workerResults.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      if (loadedChats.length > 0 || loadedWorkers.length > 0) {
        setState((current) => {
          const chatsByBot = { ...current.chatsByBot }
          for (const entry of loadedChats) chatsByBot[entry.key] = entry.sessions
          const workersByBot = { ...current.workersByBot }
          for (const entry of loadedWorkers) workersByBot[entry.key] = entry.workers
          return { ...current, chatsByBot, workersByBot }
        })
      }
    } catch (cause) {
      if (!mountedRef.current || request !== requestRef.current) return
      setState((current) => ({
        ...current,
        error: errorMessage(cause),
        loading: false,
      }))
      return
    }
    if (mountedRef.current && request === requestRef.current) {
      setState((current) => ({ ...current, loading: false }))
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    await load(false)
  }, [load])

  const refreshSilent = useCallback(async (): Promise<void> => {
    await load(true)
  }, [load])

  useEffect(() => {
    void load(false)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      void load(true)
    }, POLL_MS)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void load(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const addBot = useCallback((hostId: string, bot: Bot): void => {
    setState((current) => {
      const existing = current.botsByHost[hostId] ?? []
      const bots = existing.some((entry) => entry.id === bot.id)
        ? existing.map((entry) => (entry.id === bot.id ? bot : entry))
        : [...existing, bot]
      return {
        ...current,
        botsByHost: { ...current.botsByHost, [hostId]: bots },
        chatsByBot: { ...current.chatsByBot, [keyFor(hostId, bot.id)]: current.chatsByBot[keyFor(hostId, bot.id)] ?? [] },
        workersByBot: { ...current.workersByBot, [keyFor(hostId, bot.id)]: current.workersByBot[keyFor(hostId, bot.id)] ?? [] },
      }
    })
  }, [])

  const updateBot = useCallback((hostId: string, bot: Bot): void => {
    setState((current) => {
      const existing = current.botsByHost[hostId]
      const bots = existing === undefined
        ? [bot]
        : existing.some((entry) => entry.id === bot.id)
          ? existing.map((entry) => (entry.id === bot.id ? bot : entry))
          : [...existing, bot]
      return { ...current, botsByHost: { ...current.botsByHost, [hostId]: bots } }
    })
  }, [])

  const removeBot = useCallback((hostId: string, botId: string): void => {
    setState((current) => {
      const botsByHost = { ...current.botsByHost }
      if (botsByHost[hostId] !== undefined) {
        botsByHost[hostId] = (botsByHost[hostId] ?? []).filter((entry) => entry.id !== botId)
      }
      const chatsByBot = { ...current.chatsByBot }
      delete chatsByBot[keyFor(hostId, botId)]
      const workersByBot = { ...current.workersByBot }
      delete workersByBot[keyFor(hostId, botId)]
      return { ...current, botsByHost, chatsByBot, workersByBot }
    })
  }, [])

  const replaceGroup = useCallback((summary: BotGroupSummary): void => {
    setState((current) => {
      const existing = current.groupsByHost[summary.hostId] ?? []
      const groups = existing.some((entry) => entry.id === summary.id)
        ? existing.map((entry) => (entry.id === summary.id ? summary : entry))
        : [...existing, summary]
      return {
        ...current,
        groupsByHost: { ...current.groupsByHost, [summary.hostId]: groups },
      }
    })
  }, [])

  const removeGroup = useCallback((groupId: string): void => {
    setState((current) => {
      const groupsByHost: Record<string, BotGroupSummary[]> = {}
      let changed = false
      for (const [hostId, groups] of Object.entries(current.groupsByHost)) {
        if (!groups.some((entry) => entry.id === groupId)) {
          groupsByHost[hostId] = groups
          continue
        }
        changed = true
        groupsByHost[hostId] = groups.filter((entry) => entry.id !== groupId)
      }
      return changed ? { ...current, groupsByHost } : current
    })
  }, [])

  const setBotChats = useCallback((hostId: string, botId: string, chats: Session[]): void => {
    setState((current) => ({
      ...current,
      chatsByBot: { ...current.chatsByBot, [keyFor(hostId, botId)]: chats },
    }))
  }, [])

  const setBotWorkers = useCallback((hostId: string, botId: string, workers: BotWorker[]): void => {
    setState((current) => ({
      ...current,
      workersByBot: { ...current.workersByBot, [keyFor(hostId, botId)]: workers },
    }))
  }, [])

  const addSession = useCallback((hostId: string, botId: string, session: Session): void => {
    setState((current) => {
      const key = keyFor(hostId, botId)
      const existing = current.chatsByBot[key] ?? []
      const next = existing.some((entry) => entry.id === session.id)
        ? existing.map((entry) => (entry.id === session.id ? session : entry))
        : [...existing, session]
      return { ...current, chatsByBot: { ...current.chatsByBot, [key]: next } }
    })
  }, [])

  const updateSession = useCallback((hostId: string, botId: string, session: Session): void => {
    setState((current) => {
      const key = keyFor(hostId, botId)
      const existing = current.chatsByBot[key] ?? []
      let found = false
      const next = existing.map((entry) => {
        if (entry.id !== session.id) return entry
        found = true
        return session
      })
      if (!found) next.push(session)
      return { ...current, chatsByBot: { ...current.chatsByBot, [key]: next } }
    })
  }, [])

  const entries = useMemo<BotEntry[]>(() => {
    const out: BotEntry[] = []
    for (const host of state.hosts) {
      for (const bot of state.botsByHost[host.id] ?? []) {
        const key = keyFor(host.id, bot.id)
        out.push({
          key, host, bot,
          chats: state.chatsByBot[key] ?? [],
          workers: state.workersByBot[key] ?? [],
        })
      }
    }
    return out
  }, [state.hosts, state.botsByHost, state.chatsByBot, state.workersByBot])

  const groups = useMemo<BotGroupSummary[]>(() => {
    const out: BotGroupSummary[] = []
    for (const host of state.hosts) {
      out.push(...(state.groupsByHost[host.id] ?? []))
    }
    return out
  }, [state.hosts, state.groupsByHost])

  return {
    ...state,
    entries,
    groups,
    refresh,
    refreshSilent,
    addBot,
    updateBot,
    removeBot,
    replaceGroup,
    removeGroup,
    setBotChats,
    setBotWorkers,
    addSession,
    updateSession,
  }
}
