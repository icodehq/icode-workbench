import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import { Ellipsis } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { projectChat, type ChatLiveLine, type ChatRow } from '@shared/chat/projection'
import type { ChatTurn } from '@shared/client/types/chat'
import { AppBar, Button, IconButton, Notice, PressableScale, Screen } from '../../../../src/components/ui'
import {
  fetchSession,
  fetchWorktreeChangeCount,
  markSessionRead,
} from '../../../../src/chat/api'
import { ChatRowView } from '../../../../src/chat/ChatRows'
import { Composer } from '../../../../src/chat/Composer'
import { RequestCard } from '../../../../src/chat/RequestCard'
import { useChatStore } from '../../../../src/chat/useChatStore'
import { subscribeHostSync } from '../../../../src/events/host-events'
import { harnessLabel } from '../../../../src/fleet/display'
import { useInbox, type InboxHostEntry, type WorktreeContext } from '../../../../src/fleet/InboxProvider'
import { useHostCatalog } from '../../../../src/hosts/HostCatalogProvider'
import { useHostConnection } from '../../../../src/hosts/queries'
import { ShellView } from '../../../../src/shell/ShellView'
import type { ShellConfig, ShellKeyEvent } from '../../../../src/shell/shell-bridge'
import { TerminalKeyRail } from '../../../../src/shell/TerminalKeyRail'
import type { PairedHost } from '../../../../src/storage/catalog'
import { useTheme } from '../../../../src/theme/ThemeProvider'
import { spacing } from '../../../../src/theme/tokens'
import { errorMessage } from '../../../../src/transport/errors'
import type { SessionSummary } from '../../../../src/transport/tree'

type SessionTab = 'chat' | 'terminal' | 'changes'

function activeTurnOf(turns: ChatTurn[]): ChatTurn | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (turn !== undefined && (turn.state === 'pending' || turn.state === 'streaming' || turn.state === 'waiting_input')) {
      return turn
    }
  }
  return null
}

function worktreeOf(
  fleetHosts: InboxHostEntry[],
  hostId: string,
  worktreeId: string,
): WorktreeContext | null {
  if (worktreeId === '') return null
  for (const host of fleetHosts) {
    if (host.host.id !== hostId) continue
    for (const repo of host.repos) {
      for (const worktree of repo.worktrees) {
        if (worktree.worktree.id === worktreeId) return worktree.info
      }
    }
  }
  return null
}

export default function SessionScreen() {
  const params = useLocalSearchParams<{ instanceId?: string; hostId?: string; sessionId?: string }>()
  const router = useRouter()
  const { hosts, loading } = useHostCatalog()
  const instanceId = typeof params.instanceId === 'string' ? params.instanceId : ''
  const hostId = typeof params.hostId === 'string' ? params.hostId : ''
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
  const host = hosts.find((entry) => entry.instanceId === instanceId)

  if (loading) {
    return (
      <Screen>
        <AppBar title="Session" onBack={() => router.back()} />
        <View style={styles.center}><ActivityIndicator /></View>
      </Screen>
    )
  }
  if (host === undefined) {
    return (
      <Screen>
        <AppBar title="Session" onBack={() => router.back()} />
        <View style={styles.content}>
          <Notice message="This desktop is no longer paired on this phone." />
        </View>
      </Screen>
    )
  }
  if (hostId === '' || sessionId === '') {
    return (
      <Screen>
        <AppBar title="Session" onBack={() => router.back()} />
        <View style={styles.content}>
          <Notice message="This session link is incomplete." />
        </View>
      </Screen>
    )
  }
  return <SessionChat key={`${host.instanceId}:${hostId}:${sessionId}`} host={host} hostId={hostId} sessionId={sessionId} />
}

function SessionChat({
  host,
  hostId,
  sessionId,
}: {
  host: PairedHost
  hostId: string
  sessionId: string
}) {
  const theme = useTheme()
  const router = useRouter()
  const queryClient = useQueryClient()
  const insets = useSafeAreaInsets()
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  const { setActiveSession, hostName, fleetHosts } = useInbox()
  const connection = useHostConnection(host)
  const { store, state } = useChatStore(connection.client, hostId, sessionId)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [stopping, setStopping] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [tab, setTab] = useState<SessionTab>('chat')
  const [menuOpen, setMenuOpen] = useState(false)
  const [keyEvent, setKeyEvent] = useState<ShellKeyEvent | undefined>(undefined)
  const keySequence = useRef(0)
  const listRef = useRef<FlatList<ChatRow>>(null)
  const atBottomRef = useRef(true)

  const sessionQuery = useQuery<SessionSummary>({
    queryKey: ['session', host.instanceId, hostId, sessionId],
    queryFn: () => fetchSession(connection.client, hostId, sessionId),
    enabled: connection.online,
    retry: false,
  })
  const session = sessionQuery.data
  const worktree = useMemo(
    () => worktreeOf(fleetHosts, hostId, session?.worktreeId ?? ''),
    [fleetHosts, hostId, session?.worktreeId],
  )
  const worktreeId = session?.worktreeId ?? worktree?.id ?? ''

  const changesQuery = useQuery<number>({
    queryKey: ['worktree-changes', host.instanceId, hostId, worktreeId],
    queryFn: () => fetchWorktreeChangeCount(connection.client, hostId, worktreeId),
    enabled: connection.online && worktreeId !== '',
    retry: false,
    staleTime: 5000,
  })
  const changesCount = changesQuery.data ?? 0
  const refetchChanges = changesQuery.refetch

  useEffect(() => {
    if (tab !== 'changes' || !connection.online || worktreeId === '') return
    void refetchChanges()
  }, [tab, connection.online, worktreeId, refetchChanges])

  useEffect(() => {
    if (!connection.online) return
    void store.reload()
  }, [connection.online, store])

  useEffect(() => {
    if (!connection.online) return
    let alive = true
    void markSessionRead(connection.client, hostId, sessionId)
      .then(() => {
        if (alive) void queryClient.invalidateQueries({ queryKey: ['fleet', host.instanceId] })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [connection.online, connection.client, host.instanceId, hostId, sessionId, queryClient])

  const refetchSession = sessionQuery.refetch
  useEffect(() => subscribeHostSync(hostId, () => {
    void store.reload()
    void refetchSession()
  }), [hostId, store, refetchSession])

  useEffect(() => {
    setActiveSession(`${host.instanceId}:${hostId}:${sessionId}`)
    return () => setActiveSession(null)
  }, [host.instanceId, hostId, sessionId, setActiveSession])

  useEffect(() => {
    if (Platform.OS !== 'android') return
    // Edge-to-edge windows no longer resize for the IME, so lift the chat
    // column by the keyboard height. Android reports the height above the
    // bottom navigation inset, so do not subtract the inset again.
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      setKeyboardHeight(event.endCoordinates.height)
    })
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardHeight(0))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])

  const projection = useMemo(
    () => projectChat(
      state,
      worktree?.path === undefined ? {} : { workspaceRoot: worktree.path },
    ),
    [state, worktree?.path],
  )
  const activeTurn = useMemo(() => activeTurnOf(state.turns), [state.turns])
  const lastTurn = state.turns.length > 0 ? state.turns[state.turns.length - 1] : undefined
  const lastTurnId = lastTurn?.turnId ?? ''
  const lastTurnState = lastTurn?.state ?? ''

  useEffect(() => {
    if (!connection.online) return
    if (lastTurnState !== 'completed' && lastTurnState !== 'failed' && lastTurnState !== 'cancelled') return
    let alive = true
    void markSessionRead(connection.client, hostId, sessionId)
      .then(() => {
        if (alive) void queryClient.invalidateQueries({ queryKey: ['fleet', host.instanceId] })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [
    connection.online,
    connection.client,
    host.instanceId,
    hostId,
    sessionId,
    queryClient,
    lastTurnId,
    lastTurnState,
  ])

  const pendingRequests = projection.pendingRequests

  const toggle = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent
    const near = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 90
    if (near !== atBottomRef.current) {
      atBottomRef.current = near
      setAtBottom(near)
    }
  }, [])

  const handleContentSizeChange = useCallback(() => {
    if (atBottomRef.current) listRef.current?.scrollToEnd({ animated: false })
  }, [])

  const jumpToLatest = useCallback(() => {
    atBottomRef.current = true
    setAtBottom(true)
    listRef.current?.scrollToEnd({ animated: true })
  }, [])

  const loadOlder = useCallback(() => {
    if (loadingOlder) return
    setLoadingOlder(true)
    setActionError(null)
    void store.loadOlder()
      .catch((cause: unknown) => {
        setActionError(errorMessage(cause, 'Could not load earlier messages.'))
      })
      .finally(() => setLoadingOlder(false))
  }, [loadingOlder, store])

  async function stop(): Promise<void> {
    if (stopping) return
    setStopping(true)
    setActionError(null)
    try {
      await store.cancelActive()
    } catch (cause) {
      setActionError(errorMessage(cause, 'Could not stop the turn.'))
    } finally {
      setStopping(false)
    }
  }

  const harness = session?.harness ?? ''
  const title = session?.title || (harness !== '' ? harnessLabel(harness) : 'Session')
  const offlineLabel = connection.revoked
    ? 'Device revoked'
    : connection.loading
      ? 'Connecting…'
      : !connection.online
        ? 'Offline'
        : ''
  const subtitle = [harnessLabel(harness), hostName(host.instanceId, hostId), offlineLabel].filter(
    (part) => part !== '' && part !== 'Agent',
  ).join(' · ')
  const activityState = session?.activity?.state
  const titleDotColor = !connection.online
    ? theme.faint
    : session?.state === 'failed'
      ? theme.red
      : session?.state === 'exited'
        ? theme.faint
        : activityState === 'waiting'
          ? theme.orange
          : session?.state === 'live'
            ? theme.green
            : theme.faint

  const sendShellKey = useCallback((data: string) => {
    keySequence.current += 1
    setKeyEvent({ id: keySequence.current, data })
  }, [])

  const shellConfig = useMemo<ShellConfig>(() => ({
    hostId,
    sessionId,
    worktreeId,
    worktreePath: worktree?.path,
    sessionCwd: session?.cwd,
    title: session?.title || title,
    harness,
    repoName: worktree?.repoName ?? '',
    branch: worktree?.branch ?? '',
    theme: theme.dark ? 'dark' : 'light',
    tab: tab === 'changes' ? 'changes' : 'terminal',
    platform: Platform.OS,
  }), [
    hostId,
    sessionId,
    worktreeId,
    session?.title,
    title,
    harness,
    worktree?.path,
    worktree?.repoName,
    worktree?.branch,
    session?.cwd,
    theme.dark,
    tab,
  ])

  if (connection.revoked) {
    return (
      <Screen>
        <AppBar title={title} subtitle={subtitle} titleDotColor={titleDotColor} onBack={() => router.back()} />
        <View style={styles.content}>
          <Notice
            tone="error"
            message="This phone was revoked on the desktop. Pair again with a new QR code to reconnect."
          />
          <View style={styles.actions}>
            <Button title="Pair again" onPress={() => router.replace('/add-host')} />
            <Button title="Back to inbox" variant="secondary" onPress={() => router.replace('/')} />
          </View>
        </View>
      </Screen>
    )
  }
  if (connection.loading) {
    return (
      <Screen>
        <AppBar title={title} subtitle={subtitle} titleDotColor={titleDotColor} onBack={() => router.back()} />
        <View style={styles.center}><ActivityIndicator color={theme.muted} /></View>
      </Screen>
    )
  }
  if (connection.error !== null && !connection.online) {
    return (
      <Screen>
        <AppBar title={title} subtitle={subtitle} titleDotColor={titleDotColor} onBack={() => router.back()} />
        <View style={styles.content}>
          <Notice message={errorMessage(connection.error, 'Unable to reach the desktop.')} />
          <View style={styles.actions}>
            <Button title="Retry" onPress={connection.refresh} />
          </View>
        </View>
      </Screen>
    )
  }

  const emptyContent = state.phase === 'error' ? (
    <View style={styles.emptyBlock}>
      <Notice message={errorMessage(state.error, 'The transcript could not be loaded.')} />
      <Button title="Retry" variant="secondary" onPress={() => void store.reload()} />
    </View>
  ) : state.phase === 'ready' ? (
    <View style={styles.emptyBlock}>
      <Text style={[styles.emptyText, { color: theme.muted }]}>No messages yet. Send one to start.</Text>
    </View>
  ) : (
    <View style={styles.emptyBlock}>
      <ActivityIndicator color={theme.muted} />
    </View>
  )

  const tabs: Array<{ key: SessionTab; label: string; count?: number }> = [
    { key: 'chat', label: 'Chat' },
    { key: 'terminal', label: 'Terminal' },
    { key: 'changes', label: 'Changes', count: changesCount },
  ]

  return (
    <Screen>
      <AppBar
        title={title}
        subtitle={subtitle}
        titleDotColor={titleDotColor}
        onBack={() => router.back()}
        right={(
          <IconButton label="Session actions" onPress={() => setMenuOpen(true)}>
            <Ellipsis size={20} color={theme.muted} />
          </IconButton>
        )}
      />

      <View style={[styles.tabBar, { borderBottomColor: theme.border, backgroundColor: theme.canvas }]}>
        {tabs.map((entry) => {
          const selected = entry.key === tab
          return (
            <PressableScale
              key={entry.key}
              accessibilityRole="button"
              accessibilityLabel={entry.count !== undefined && entry.count > 0 ? `${entry.label}, ${entry.count} changes` : entry.label}
              accessibilityState={{ selected }}
              scaleTo={0.96}
              onPress={() => setTab(entry.key)}
              style={styles.tabButton}
            >
              <View style={styles.tabInner}>
                <Text
                  style={[
                    styles.tabLabel,
                    {
                      color: selected ? theme.text : theme.muted,
                      fontWeight: selected ? '600' : '500',
                    },
                  ]}
                >
                  {entry.label}
                </Text>
                {entry.count !== undefined && entry.count > 0 ? (
                  <Text style={[styles.tabCount, { color: selected ? theme.muted : theme.faint }]}>
                    {entry.count}
                  </Text>
                ) : null}
              </View>
              {selected ? <View style={[styles.tabUnderline, { backgroundColor: theme.text }]} /> : null}
            </PressableScale>
          )
        })}
      </View>

      {actionError !== null ? (
        <View style={styles.banner}><Notice message={actionError} /></View>
      ) : null}

      {tab === 'chat' ? (
        <KeyboardAvoidingView
          style={[
            styles.flex,
            Platform.OS === 'android' && keyboardHeight > 0
              ? { paddingBottom: keyboardHeight }
              : null,
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <FlatList
            ref={listRef}
            data={projection.rows}
            keyExtractor={(row) => row.id}
            renderItem={({ item }) => (
              <ChatRowView row={item} expanded={expanded} onToggle={toggle} />
            )}
            contentContainerStyle={[
              styles.transcript,
              projection.rows.length === 0 ? styles.transcriptEmpty : null,
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={64}
            onContentSizeChange={handleContentSizeChange}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={state.hasMore ? (
              <View style={styles.loadOlder}>
                <Button
                  title="Load earlier messages"
                  variant="secondary"
                  loading={loadingOlder}
                  onPress={loadOlder}
                  style={styles.smallButton}
                />
              </View>
            ) : undefined}
            ListEmptyComponent={emptyContent}
            ListFooterComponent={(
              <View style={styles.footerStack}>
                {pendingRequests.map((request, index) => (
                  <RequestCard
                    key={request.requestId}
                    request={request}
                    position={index + 1}
                    total={pendingRequests.length}
                    onPermission={(decision) => store.respondPermission(request.requestId, decision)}
                    onQuestion={(answers) => store.respondQuestion(request.requestId, answers)}
                  />
                ))}
                <TranscriptFooter
                  liveLine={projection.liveLine}
                  showEmpty={state.phase === 'loading' || state.phase === 'idle'}
                />
              </View>
            )}
          />

          {!atBottom && projection.rows.length > 0 ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Jump to latest"
              scaleTo={0.96}
              onPress={jumpToLatest}
              style={[styles.jumpButton, { backgroundColor: theme.panel, borderColor: theme.border }]}
            >
              <Text style={[styles.jumpText, { color: theme.text }]}>Jump to latest</Text>
            </PressableScale>
          ) : null}

          <Composer
            store={store}
            state={state}
            client={connection.client}
            hostId={hostId}
            sessionId={sessionId}
            worktreeId={worktreeId}
            harness={harness}
          />
        </KeyboardAvoidingView>
      ) : (
        <View
          style={[
            styles.flex,
            Platform.OS === 'android' && keyboardHeight > 0
              ? { paddingBottom: keyboardHeight }
              : null,
          ]}
        >
          <ShellView
            client={connection.client}
            config={shellConfig}
            keyEvent={keyEvent}
          />
          {tab === 'terminal' ? <TerminalKeyRail onKey={sendShellKey} /> : null}
        </View>
      )}

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}
        statusBarTranslucent
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close session actions"
          style={styles.menuScrim}
          onPress={() => setMenuOpen(false)}
        >
          <Pressable
            style={[
              styles.menuSheet,
              {
                backgroundColor: theme.panel,
                borderColor: theme.border,
                paddingBottom: 22 + insets.bottom,
              },
            ]}
            onPress={() => undefined}
          >
            <View style={styles.menuGrabberWrap}>
              <View style={[styles.menuGrabber, { backgroundColor: theme.borderStrong }]} />
            </View>
            {activeTurn !== null ? (
              <MenuItem
                label={stopping ? 'Stopping…' : 'Stop turn'}
                danger
                disabled={stopping}
                onPress={() => {
                  setMenuOpen(false)
                  void stop()
                }}
              />
            ) : null}
            <MenuItem
              label="Reload transcript"
              onPress={() => {
                setMenuOpen(false)
                void store.reload()
                void refetchSession()
              }}
            />
            <MenuItem
              label="Open hosts"
              onPress={() => {
                setMenuOpen(false)
                router.replace('/hosts')
              }}
            />
            <MenuItem
              label="Cancel"
              onPress={() => setMenuOpen(false)}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </Screen>
  )
}

function MenuItem({
  label,
  onPress,
  danger = false,
  disabled = false,
}: {
  label: string
  onPress: () => void
  danger?: boolean
  disabled?: boolean
}) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuItem,
        {
          borderTopColor: theme.border,
          backgroundColor: pressed ? theme.raised : 'transparent',
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Text style={[styles.menuItemText, { color: danger ? theme.red : theme.text }]}>{label}</Text>
    </Pressable>
  )
}

function TranscriptFooter({
  liveLine,
  showEmpty,
}: {
  liveLine: ChatLiveLine | null
  showEmpty: boolean
}) {
  const theme = useTheme()
  if (liveLine === null) return null
  const label = liveLine.label === 'thinking'
    ? 'Thinking…'
    : liveLine.label === 'compacting'
      ? 'Compacting context…'
      : 'Working…'
  return (
    <View style={styles.liveRow}>
      <ActivityIndicator size="small" color={theme.muted} />
      <View style={styles.liveTextWrap}>
        <Text style={[styles.liveText, { color: theme.muted }]}>{label}</Text>
        {liveLine.reasoning !== null && !showEmpty ? (
          <Text style={[styles.liveReasoning, { color: theme.faint }]} numberOfLines={3}>
            {liveLine.reasoning.text}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  content: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  smallButton: {
    minHeight: 36,
    paddingHorizontal: 12,
  },
  banner: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'stretch',
    height: 38,
    paddingHorizontal: 18,
    gap: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabButton: {
    height: 38,
    justifyContent: 'center',
  },
  tabInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tabLabel: {
    fontSize: 12.5,
    lineHeight: 16,
  },
  tabCount: {
    fontSize: 11,
    fontFamily: 'monospace',
    lineHeight: 14,
  },
  tabUnderline: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: -1,
    height: 2,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  transcript: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    gap: 12,
  },
  transcriptEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  footerStack: {
    gap: 12,
  },
  loadOlder: {
    alignItems: 'center',
    paddingBottom: spacing.sm,
  },
  emptyBlock: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 32,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingTop: 4,
  },
  liveTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  liveText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  liveReasoning: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  jumpButton: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 86,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  jumpText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  menuScrim: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
  },
  menuSheet: {
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingBottom: 22,
    paddingHorizontal: 8,
  },
  menuGrabberWrap: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  menuGrabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  menuItem: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  menuItemText: {
    fontSize: 15.5,
    fontWeight: '500',
    textAlign: 'center',
  },
})
