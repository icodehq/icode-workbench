import { useQueryClient } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { ChevronRight, Folder, GitBranch } from 'lucide-react-native'
import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import {
  AppBar,
  Button,
  EmptyState,
  Notice,
  Pill,
  PressableScale,
  Screen,
  StatusDot,
  Surface,
} from '../../src/components/ui'
import { impactHaptic } from '../../src/haptics'
import { markSessionRead } from '../../src/chat/api'
import { useHostCatalog } from '../../src/hosts/HostCatalogProvider'
import { useHostConnection, useInstanceTree } from '../../src/hosts/queries'
import type { PairedHost } from '../../src/storage/catalog'
import { useTheme } from '../../src/theme/ThemeProvider'
import { spacing } from '../../src/theme/tokens'
import { errorMessage } from '../../src/transport/errors'
import type { HostNode, SessionSummary } from '../../src/transport/tree'

export default function HostDetailScreen() {
  const { instanceId } = useLocalSearchParams<{ instanceId?: string }>()
  const router = useRouter()
  const { hosts, loading } = useHostCatalog()
  const id = typeof instanceId === 'string' ? instanceId : ''
  const host = hosts.find((entry) => entry.instanceId === id)

  if (loading) {
    return (
      <Screen>
        <AppBar title="Host" onBack={() => router.back()} />
        <View style={styles.center}><ActivityIndicator /></View>
      </Screen>
    )
  }
  if (host === undefined) {
    return (
      <Screen>
        <AppBar title="Host" onBack={() => router.back()} />
        <View style={styles.content}>
          <EmptyState
            title="Host not found"
            body="This desktop is no longer paired on this phone."
            action={<Button title="Back to hosts" onPress={() => router.replace('/hosts')} />}
          />
        </View>
      </Screen>
    )
  }
  return <HostDetail host={host} />
}

function HostDetail({ host }: { host: PairedHost }) {
  const theme = useTheme()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { removeHost, markConnected } = useHostCatalog()
  const connection = useHostConnection(host)
  const tree = useInstanceTree(host, connection.client, connection.online)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    if (connection.online) void markConnected(host.instanceId)
  }, [connection.online, host.instanceId, markConnected])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      connection.refresh()
      await tree.refetch()
      await queryClient.invalidateQueries({ queryKey: ['instance', host.instanceId, 'me'] })
    } finally {
      setRefreshing(false)
    }
  }, [connection, host.instanceId, queryClient, tree])

  function confirmForget(): void {
    Alert.alert(
      `Remove ${host.name}?`,
      'This removes the pairing from this phone. You can pair again with a new QR code from the desktop.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            impactHaptic()
            void removeHost(host.instanceId).then(() => router.replace('/hosts'))
          },
        },
      ],
    )
  }

  const openSession = useCallback((hostId: string, session: SessionSummary): void => {
    if (session.harness === 'shell' || session.kind === 'terminal') return
    void markSessionRead(connection.client, hostId, session.id).catch(() => undefined)
    router.push({
      pathname: '/session/[instanceId]/[hostId]/[sessionId]',
      params: { instanceId: host.instanceId, hostId, sessionId: session.id },
    })
  }, [connection.client, host.instanceId, router])

  const endpoint = host.endpoints[0]?.url ?? ''
  return (
    <Screen>
      <AppBar
        title={host.name}
        subtitle={endpoint}
        onBack={() => router.back()}
        right={(
          <Button
            title="Refresh"
            variant="ghost"
            loading={refreshing}
            onPress={() => void onRefresh()}
            hitSlop={4}
            style={{ minHeight: 36, paddingHorizontal: 12 }}
          />
        )}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={(
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            tintColor={theme.muted}
            colors={[theme.muted]}
            progressBackgroundColor={theme.panel}
          />
        )}
      >
        <View style={styles.connectionRow}>
          <StatusDot color={connection.online ? theme.green : connection.revoked ? theme.red : theme.faint} />
          <Text style={[styles.connectionText, { color: theme.muted }]}>
            {connection.online
              ? `Online${connection.me?.name ? ` · ${connection.me.name}` : ''}`
              : connection.revoked
                ? 'Device revoked on the desktop'
                : connection.loading
                  ? 'Connecting…'
                  : 'Offline'}
          </Text>
          <Text style={[styles.fingerprint, { color: theme.faint }]} numberOfLines={1}>
            {host.fingerprint.slice(0, 19)}…
          </Text>
        </View>

        {connection.revoked ? (
          <>
            <Notice
              tone="error"
              message="This phone was revoked on the desktop. Pair again with a new QR code to reconnect."
            />
            <View style={styles.actions}>
              <Button title="Pair again" onPress={() => router.replace('/add-host')} />
              <Button title="Remove from phone" variant="danger" onPress={confirmForget} />
            </View>
          </>
        ) : connection.error !== null && !connection.online && !connection.loading ? (
          <>
            <Notice message={errorMessage(connection.error, 'Unable to reach the desktop.')} />
            <View style={styles.actions}>
              <Button title="Retry" onPress={connection.refresh} />
            </View>
          </>
        ) : connection.loading ? (
          <View style={styles.center}><ActivityIndicator color={theme.muted} /></View>
        ) : tree.isLoading ? (
          <View style={styles.center}><ActivityIndicator color={theme.muted} /></View>
        ) : tree.error !== null ? (
          <>
            <Notice message={errorMessage(tree.error, 'Could not load hosts.')} />
            <View style={styles.actions}>
              <Button title="Retry" onPress={() => void tree.refetch()} />
            </View>
          </>
        ) : (
          <View style={styles.list}>
            {(tree.data ?? []).length === 0 ? (
              <EmptyState
                title="No hosts connected"
                body="Start iCode on the desktop and connect at least one host (for example this PC or a WSL distro)."
              />
            ) : (
              (tree.data ?? []).map((node) => (
                <HostTreeCard key={node.host.id} node={node} onOpenSession={openSession} />
              ))
            )}
          </View>
        )}

        {connection.online ? (
          <Button
            title="Remove this desktop from this phone"
            variant="danger"
            onPress={confirmForget}
            style={{ marginTop: spacing.md }}
          />
        ) : null}
      </ScrollView>
    </Screen>
  )
}

function HostTreeCard({
  node,
  onOpenSession,
}: {
  node: HostNode
  onOpenSession: (hostId: string, session: SessionSummary) => void
}) {
  const theme = useTheme()
  return (
    <Surface padded={false}>
      <View style={styles.hostHeader}>
        <StatusDot color={node.host.online ? theme.green : theme.faint} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.hostName, { color: theme.text }]} numberOfLines={1}>{node.host.name}</Text>
          <Text style={[styles.hostMeta, { color: theme.muted }]} numberOfLines={1}>
            {[node.host.platform, node.host.arch, node.host.online ? '' : 'offline'].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {!node.host.online ? <Pill label="Offline" /> : null}
      </View>
      {node.error !== undefined ? (
        <View style={styles.inlineNotice}><Notice message={node.error} /></View>
      ) : null}
      {node.host.online && node.repos.length === 0 && node.error === undefined ? (
        <Text style={[styles.noRepos, { color: theme.muted }]}>No repositories on this host.</Text>
      ) : null}
      {node.repos.map((repoNode) => (
        <View key={repoNode.repo.id} style={[styles.repo, { borderTopColor: theme.border }]}>
          <View style={styles.repoHeader}>
            <Folder size={15} color={theme.muted} />
            <Text style={[styles.repoName, { color: theme.text }]} numberOfLines={1}>{repoNode.repo.name}</Text>
            {!repoNode.repo.available ? <Pill label="Unavailable" /> : null}
          </View>
          <Text style={[styles.repoPath, { color: theme.faint }]} numberOfLines={1}>{repoNode.repo.path}</Text>
          {repoNode.error !== undefined ? (
            <View style={styles.inlineNotice}><Notice message={repoNode.error} /></View>
          ) : null}
          {repoNode.worktrees.map((worktreeNode) => (
            <View key={worktreeNode.worktree.id} style={[styles.worktree, { borderTopColor: theme.border }]}>
              <View style={styles.worktreeHeader}>
                <GitBranch size={14} color={theme.faint} />
                <Text style={[styles.worktreeBranch, { color: theme.text }]} numberOfLines={1}>
                  {worktreeNode.worktree.branch || worktreeNode.worktree.path}
                </Text>
                {worktreeNode.worktree.kind === 'primary' ? <Pill label="primary" /> : null}
                {worktreeNode.worktree.state !== 'ready' ? (
                  <Pill label={worktreeNode.worktree.state} tone="orange" />
                ) : null}
              </View>
              {worktreeNode.sessions.length === 0 ? (
                <Text style={[styles.noSessions, { color: theme.faint }]}>No sessions</Text>
              ) : (
                worktreeNode.sessions.map((session) => {
                  const chat = session.harness !== 'shell' && session.kind !== 'terminal'
                  const row = (
                    <View style={styles.sessionRow}>
                      <View style={[styles.harnessBadge, { backgroundColor: theme.raised, borderColor: theme.border }]}>
                        <Text style={[styles.harnessText, { color: theme.muted }]}>
                          {(session.harness || '?').slice(0, 1).toUpperCase()}
                        </Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>
                          {session.title || session.harness}
                        </Text>
                        <Text style={[styles.sessionMeta, { color: theme.muted }]} numberOfLines={1}>
                          {session.harness}{session.activity?.state && session.activity.state !== 'unknown' ? ` · ${session.activity.state}` : ''}
                        </Text>
                      </View>
                      <Pill
                        label={session.state}
                        tone={session.state === 'live' ? 'green' : session.state === 'failed' ? 'red' : session.state === 'starting' ? 'orange' : 'muted'}
                      />
                      {chat ? <ChevronRight size={15} color={theme.faint} /> : null}
                    </View>
                  )
                  if (!chat) return <View key={session.id}>{row}</View>
                  return (
                    <PressableScale
                      key={session.id}
                      accessibilityRole="button"
                      accessibilityLabel={`Open ${session.title || session.harness}`}
                      scaleTo={0.99}
                      onPress={() => onOpenSession(node.host.id, session)}
                    >
                      {row}
                    </PressableScale>
                  )
                })
              )}
            </View>
          ))}
        </View>
      ))}
    </Surface>
  )
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    paddingVertical: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: spacing.lg,
    paddingBottom: 40,
    gap: spacing.md,
  },
  connectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 2,
  },
  connectionText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  fingerprint: {
    marginLeft: 'auto',
    fontSize: 10.5,
    fontFamily: 'monospace',
    maxWidth: 132,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  list: {
    gap: spacing.md,
  },
  hostHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: 14,
  },
  hostName: {
    fontSize: 15.5,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  hostMeta: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
  },
  inlineNotice: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  noRepos: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    fontSize: 12.5,
  },
  repo: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  repoHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingLeft: 4,
  },
  repoName: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  repoPath: {
    marginTop: 3,
    paddingLeft: 27,
    fontSize: 11,
    fontFamily: 'monospace',
  },
  worktree: {
    marginTop: spacing.sm,
    marginLeft: 9,
    paddingLeft: 10,
    paddingTop: spacing.sm,
    borderLeftWidth: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  worktreeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingBottom: 4,
  },
  worktreeBranch: {
    flex: 1,
    minWidth: 0,
    fontSize: 12.5,
    fontFamily: 'monospace',
  },
  noSessions: {
    paddingLeft: 21,
    paddingVertical: 6,
    fontSize: 11.5,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 7,
    paddingLeft: 4,
    minHeight: 44,
  },
  harnessBadge: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  harnessText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'monospace',
  },
  sessionTitle: {
    fontSize: 13,
    fontWeight: '500',
  },
  sessionMeta: {
    marginTop: 1,
    fontSize: 11,
  },
})
